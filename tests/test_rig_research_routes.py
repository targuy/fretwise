"""Research API keeps authorization, bounded input and immutable dossier identities."""

from __future__ import annotations

import copy
import io
import json
import zipfile
from pathlib import Path

# API tests exercise heterogeneous and intentionally malformed JSON payloads.
from typing import Any
from urllib.parse import quote

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fretwise.auth.models import User
from fretwise.rig_research import dossier
from fretwise.web import app as web_app
from fretwise.web import rig_research_routes as routes
from tests.test_rig_research_context import _GPIF

API = "/api/devices/headrush/research"
PARAMS = {
    "filename": "synthetic.gp", "artist": "QA", "title": "Reference",
    "version": "Studio 2001", "part": "Lead guitar", "track_id": "42",
}


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("Refused requests must not parse, read or write dossier storage")


@pytest.fixture
def raw_score() -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("Content/score.gpif", _GPIF)
    return buffer.getvalue()


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    app = FastAPI()
    app.state.multiuser = True
    monkeypatch.setattr(web_app, "current_request_user", lambda: User("qa-admin", is_admin=True))
    routes.register_research_routes(app, web_app._require_admin, lambda: tmp_path / "research")
    return TestClient(app)


def _extract(client: TestClient, raw_score: bytes, **overrides: str) -> dict[str, Any]:
    response = client.post(f"{API}/context", params={**PARAMS, **overrides}, content=raw_score)
    assert response.status_code == 200, response.text
    return response.json()


def _snapshot(root: Path) -> dict[str, bytes]:
    return {str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*")
            if path.is_file()}


@pytest.mark.parametrize("user,status", [(None, 401), (User("ordinary-user"), 403)])
@pytest.mark.parametrize("method,path", [
    ("GET", "/headrush-research"),
    ("GET", "/headrush-research.js"),
    ("GET", "/headrush-research.css"),
    ("POST", f"{API}/context"),
    ("GET", f"{API}/{'f' * 64}"),
    ("POST", f"{API}/{'f' * 64}/evidence"),
])
def test_real_multiuser_guard_blocks_before_body_or_storage(
    monkeypatch: pytest.MonkeyPatch, user: User | None, status: int, method: str, path: str,
) -> None:
    app = FastAPI()
    app.state.multiuser = True
    monkeypatch.setattr(web_app, "current_request_user", lambda: user)
    monkeypatch.setattr(routes, "_body", _forbidden)
    routes.register_research_routes(app, web_app._require_admin, _forbidden)
    response = TestClient(app).request(method, path, content=b"malformed input")
    assert response.status_code == status, response.text


@pytest.mark.parametrize("query", [
    [("filename", "a.gp"), ("artist", "QA"), ("title", "Reference"), ("scenes", "[]")],
    [("filename", "a.gp"), ("artist", "QA"), ("artist", "Other"), ("title", "Reference")],
    [("filename", "a.gp"), ("artist", " "), ("title", "Reference")],
    [("filename", "a.gp"), ("artist", "QA"), ("title", "")],
    [("filename", "a.gp"), ("artist", "QA"), ("title", "x" * 2049)],
])
def test_invalid_query_is_refused_before_reading_upload(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
    query: list[tuple[str, str]],
) -> None:
    monkeypatch.setattr(routes, "_body", _forbidden)
    response = client.post(f"{API}/context", params=query, content=b"irrelevant")
    assert response.status_code == 422, response.text
    assert _snapshot(tmp_path) == {}


@pytest.mark.parametrize("path,limit", [
    (f"{API}/context", "MAX_SOURCE_BYTES"),
    (f"{API}/{'f' * 64}/evidence", "MAX_DOCUMENT_BYTES"),
])
def test_request_body_budget_returns_413_before_storage(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, path: str, limit: str,
) -> None:
    monkeypatch.setattr(routes, limit, 8)
    monkeypatch.setattr(routes, "ResearchStore", _forbidden)
    response = client.post(path, params=PARAMS, content=b"123456789")
    assert response.status_code == 413, response.text
    assert _snapshot(tmp_path) == {}


@pytest.mark.parametrize("filename", [
    "../../escape.gp", "..\\escape.gp", "C:\\escape.gp", "NUL.gp", "score.gpif", "score.xml",
])
def test_upload_filename_cannot_select_arbitrary_paths_or_unsupported_formats(
    client: TestClient, tmp_path: Path, raw_score: bytes, filename: str,
) -> None:
    response = client.post(f"{API}/context", params={**PARAMS, "filename": filename},
                           content=raw_score)
    assert response.status_code == 422, response.text
    assert _snapshot(tmp_path) == {}


def test_malformed_score_is_reported_without_persistence(
    client: TestClient, tmp_path: Path,
) -> None:
    response = client.post(f"{API}/context", params=PARAMS, content=b"PK\x03\x04")
    assert response.status_code == 422, response.text
    assert _snapshot(tmp_path) == {}


def test_multitrack_api_requires_explicit_selection_and_reuses_exact_dossier(
    client: TestClient, tmp_path: Path, raw_score: bytes, monkeypatch: pytest.MonkeyPatch,
) -> None:
    inventory = client.post(f"{API}/context", content=raw_score,
                            params={key: value for key, value in PARAMS.items()
                                    if key != "track_id"})
    assert inventory.status_code == 200, inventory.text
    assert inventory.json()["dossier"]["context"]["selection"]["sourceTrackId"] is None
    assert inventory.json()["dossier"]["context"]["readiness"]["status"] == "needs_selection"
    selected = _extract(client, raw_score)
    document = selected["dossier"]
    assert selected["cached"] is False
    assert document["context"]["selection"]["sourceTrackId"] == 42
    assert document["context"]["selection"]["omittedTrackIds"] == [17]
    assert document["context"]["readiness"]["performanceReady"] is False
    assert document["evidence"]["claims"] == []
    assert document["evidence"]["calls"] == []
    assert client.get(f"{API}/{document['id']}").json() == document
    before = _snapshot(tmp_path)
    monkeypatch.setattr(dossier, "build_song_context", _forbidden)
    repeated = _extract(client, raw_score)
    assert repeated == {"dossier": document, "cached": True}
    assert _snapshot(tmp_path) == before


def test_evidence_import_creates_immutable_variant_and_keeps_previous_bytes(
    client: TestClient, tmp_path: Path, raw_score: bytes,
) -> None:
    first = _extract(client, raw_score)["dossier"]
    original_path = tmp_path / "research" / f"{first['id']}.json"
    original_bytes = original_path.read_bytes()
    evidence = copy.deepcopy(first["evidence"])
    evidence["limitations"].append("Synthetic QA note: reference listening still pending")
    response = client.post(f"{API}/{first['id']}/evidence", json=evidence)
    assert response.status_code == 200, response.text
    second = response.json()
    assert second["id"] != first["id"]
    assert second["context"] == first["context"]
    assert second["evidence"] == evidence
    assert original_path.read_bytes() == original_bytes
    assert client.get(f"{API}/{first['id']}").json() == first
    assert client.get(f"{API}/{second['id']}").json() == second
    assert _extract(client, raw_score)["dossier"] == first


@pytest.mark.parametrize("raw", [
    b'{"sources":[],"sources":[]}',
    b'{"reference":{"version":"studio","version":"live"}}',
    b'{"sources":NaN}', b'{"sources":Infinity}', b"[]", b"null", b"{",
])
def test_untrusted_evidence_json_refuses_duplicates_and_invalid_values_without_writes(
    client: TestClient, tmp_path: Path, raw_score: bytes, raw: bytes,
) -> None:
    document = _extract(client, raw_score)["dossier"]
    before = _snapshot(tmp_path)
    response = client.post(f"{API}/{document['id']}/evidence", content=raw,
                           headers={"Content-Type": "application/json"})
    assert response.status_code == 422, response.text
    assert _snapshot(tmp_path) == before


def test_other_recording_evidence_cannot_be_attached_to_existing_context(
    client: TestClient, tmp_path: Path, raw_score: bytes,
) -> None:
    document = _extract(client, raw_score)["dossier"]
    evidence = copy.deepcopy(document["evidence"])
    evidence["reference"]["version"] = "Live 2005"
    before = _snapshot(tmp_path)
    response = client.post(f"{API}/{document['id']}/evidence", json=evidence)
    assert response.status_code == 422, response.text
    assert _snapshot(tmp_path) == before


@pytest.mark.parametrize("identifier", ["..\\secret", "A" * 64, "f" * 63])
def test_dossier_identifiers_are_not_filesystem_paths(
    client: TestClient, tmp_path: Path, identifier: str,
) -> None:
    response = client.get(f"{API}/{quote(identifier, safe='')}")
    assert response.status_code == 422, response.text
    assert _snapshot(tmp_path) == {}


def test_missing_and_tampered_dossiers_cannot_be_loaded_as_valid(
    client: TestClient, tmp_path: Path, raw_score: bytes,
) -> None:
    assert client.get(f"{API}/{'f' * 64}").status_code == 404
    document = _extract(client, raw_score)["dossier"]
    path = tmp_path / "research" / f"{document['id']}.json"
    document["context"]["reference"]["version"] = "Untrusted replacement"
    path.write_text(json.dumps(document), encoding="utf-8")
    before = path.read_bytes()
    response = client.get(f"{API}/{document['id']}")
    assert response.status_code == 422, response.text
    assert path.read_bytes() == before


def test_untrusted_reference_text_is_returned_as_json_without_html_interpolation(
    client: TestClient, raw_score: bytes,
) -> None:
    marker = '<img src=x onerror="window.qaInjected=true">'
    document = _extract(client, raw_score, artist=marker)["dossier"]
    response = client.get(f"{API}/{document['id']}")
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["context"]["reference"]["artist"] == marker
    page = client.get("/headrush-research", params={"dossier": document["id"]})
    assert page.status_code == 200
    assert marker not in page.text
