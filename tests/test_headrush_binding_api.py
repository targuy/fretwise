"""H01/P0 integration: refused manual/API candidates preserve persisted user data."""

from __future__ import annotations

import json
from pathlib import Path

# Binding fixtures intentionally carry arbitrary JSON to exercise the API boundary.
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fretwise.devices.headrush_core.catalog import load_catalog
from fretwise.rig_ai import GenerationResult
from fretwise.web import device_routes, rig_ai_routes

ROOT = Path(__file__).resolve().parents[1]
SONG = {"artist": "QA Contract", "title": "Preserved rig"}


def _binding() -> dict[str, Any]:
    return {
        "schemaVersion": "fretwise.device.binding.v1",
        "device": {"deviceId": "headrush-core", "appVersion": "5.1.0.2a63755"},
        "rig": {"name": "#FW - QA Contract - Preserved rig", "programChange": 7},
        "song": dict(SONG),
        "blocks": [{"module": "Amp", "params": {"GainA": 42}}],
    }


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    catalog = load_catalog(ROOT / "data/devices/headrush-core/catalog/5.1.0.2a63755.json")
    monkeypatch.setattr(device_routes, "_store_dir", lambda: tmp_path)
    monkeypatch.setattr(device_routes, "_BUNDLED_DIR", tmp_path / "empty-bundle")
    monkeypatch.setattr(device_routes, "_load_headrush_catalog", lambda: catalog)

    def forbidden_external_call(*args: object, **kwargs: object) -> None:
        raise AssertionError("Contract tests must not access an instrument or provider")

    monkeypatch.setattr(device_routes, "make_read_client", forbidden_external_call)
    monkeypatch.setattr(device_routes, "make_write_client", forbidden_external_call)
    monkeypatch.setattr(rig_ai_routes, "generate", forbidden_external_call)
    monkeypatch.setattr(rig_ai_routes, "repair", forbidden_external_call)
    app = FastAPI()
    device_routes.register_device_routes(app, lambda app: None)
    return TestClient(app)


@pytest.fixture
def existing_files(client: TestClient, tmp_path: Path) -> dict[Path, bytes]:
    """Keep real bytes, formatting and unrelated fields visible to regression checks."""
    rig = device_routes._rig_file(**SONG)
    rig.parent.mkdir(parents=True)
    rig.write_text(json.dumps(_binding(), indent=3) + "\n", encoding="utf-8")
    bindings = tmp_path / "bindings.json"
    bindings.write_text(
        '{"schemaVersion":"fretwise.device.bindings.v1","rigs":[],"privateNote":"keep"}\n',
        encoding="utf-8",
    )
    other = rig.parent / "another__song.json"
    other.write_text('{"privateUserDocument":true}\n', encoding="utf-8")
    return {path: path.read_bytes() for path in (rig, bindings, other)}


def _assert_preserved(originals: dict[Path, bytes]) -> None:
    for path, contents in originals.items():
        assert path.read_bytes() == contents, path
    rig_dir = device_routes._rig_file(**SONG).parent
    assert not list(rig_dir.glob(".rig-*.tmp"))


@pytest.mark.parametrize("field", ["scenes", "hardwareAssign", "passages", "unknownOption"])
@pytest.mark.parametrize("as_text", [False, True])
def test_manual_import_refuses_unknown_intent_without_saving(
    client: TestClient, existing_files: dict[Path, bytes], field: str, as_text: bool,
) -> None:
    candidate = {**_binding(), field: []}
    response = client.post("/api/devices/headrush/ingest", json={
        **SONG, "response": json.dumps(candidate) if as_text else candidate, "save": True,
    })
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "rig_refused"
    assert field in response.json()["detail"]
    _assert_preserved(existing_files)


@pytest.mark.parametrize("malformed", [
    {"blocks": "not a list"},
    {"blocks": [{"module": "Amp", "slot": 6}]},
    {"blocks": [{"module": "Amp", "params": []}]},
    {"rig": ["not an object"]},
])
def test_malformed_import_returns_refusal_instead_of_partial_save_or_server_error(
    client: TestClient, existing_files: dict[Path, bytes], malformed: dict[str, object],
) -> None:
    response = client.post("/api/devices/headrush/ingest", json={
        **SONG, "response": {**_binding(), **malformed}, "save": True,
    })
    assert response.status_code in (400, 422), response.text
    _assert_preserved(existing_files)


@pytest.mark.parametrize("duplicate", [
    '"blocks":[{"module":"Amp","params":{"GainA":42,"GainA":62}}]',
    '"blocks":[{"module":"Amp"}],"scenes":[],"scenes":[{"id":"solo"}]',
])
def test_raw_http_import_refuses_duplicate_keys_before_request_json_discards_them(
    client: TestClient, existing_files: dict[Path, bytes], duplicate: str,
) -> None:
    raw = (
        '{"artist":"QA Contract","title":"Preserved rig","save":true,"response":{'
        + duplicate + "}}"
    )
    response = client.post(
        "/api/devices/headrush/ingest", content=raw,
        headers={"Content-Type": "application/json"},
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "rig_refused"
    _assert_preserved(existing_files)


def test_valid_manual_import_still_saves_rig_without_changing_bindings(
    client: TestClient, existing_files: dict[Path, bytes],
) -> None:
    candidate = _binding()
    candidate["blocks"][0]["params"]["GainA"] = 62
    response = client.post("/api/devices/headrush/ingest", json={
        **SONG, "response": candidate, "save": True,
    })
    assert response.status_code == 200, response.text
    target = device_routes._rig_file(**SONG)
    assert response.json()["saved"] == target.name
    assert json.loads(target.read_text("utf-8"))["blocks"][0]["params"]["GainA"] == 62
    _assert_preserved({p: b for p, b in existing_files.items() if p != target})


@pytest.mark.parametrize("invalid_kind", ["duplicate", "unsupported-scenes"])
def test_invalid_stored_rig_is_visible_and_does_not_fall_back_to_bundled_copy(
    client: TestClient, existing_files: dict[Path, bytes], invalid_kind: str,
) -> None:
    target = device_routes._rig_file(**SONG)
    bundled = device_routes._BUNDLED_DIR / "rigs" / target.name
    bundled.parent.mkdir(parents=True)
    bundled.write_text(json.dumps(_binding()), encoding="utf-8")
    if invalid_kind == "duplicate":
        text = json.dumps(_binding()).replace('"GainA": 42', '"GainA": 42, "GainA": 62')
    else:
        text = json.dumps({**_binding(), "scenes": [{"id": "solo"}]})
    target.write_text(text, encoding="utf-8")
    originals = {**existing_files, target: target.read_bytes(), bundled: bundled.read_bytes()}
    response = client.get("/api/devices/headrush/rig", params=SONG)
    assert response.status_code == 422, response.text
    error = response.json()["detail"]
    assert error["code"] == "stored_rig_invalid"
    assert error["source"] == "store"
    assert error["errors"]
    _assert_preserved(originals)


@pytest.mark.parametrize("field,block_field", [
    ("scenes", False), ("hardwareAssign", False), ("passages", False),
    ("slot", True), ("preset", True),
])
def test_generation_refuses_intent_instead_of_repairing_away_unsupported_features(
    client: TestClient,
    existing_files: dict[Path, bytes],
    monkeypatch: pytest.MonkeyPatch,
    field: str,
    block_field: bool,
) -> None:
    """A valid chain after deleting scenes cannot satisfy the original proposal."""
    candidate = _binding()
    target = candidate["blocks"][0] if block_field else candidate
    target[field] = 9 if field == "slot" else [{"id": "solo"}]
    unsupported = GenerationResult(
        text=json.dumps(candidate), provider="openai", model="offline-test",
        sources=[], web_search=False,
    )
    stripped = GenerationResult(
        text=json.dumps(_binding()), provider="openai", model="offline-test",
        sources=[], web_search=False,
    )
    repair_calls: list[str] = []
    monkeypatch.setattr(rig_ai_routes, "generate", lambda prompt: unsupported)

    def repair(prompt: str, previous: GenerationResult) -> GenerationResult:
        repair_calls.append(prompt)
        return stripped

    monkeypatch.setattr(rig_ai_routes, "repair", repair)
    response = client.post("/api/devices/headrush/generate", json=SONG)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "rig_refused"
    assert repair_calls == []
    _assert_preserved(existing_files)
