"""Workbench integration preserves references and never turns proposals into device writes."""

from __future__ import annotations

import copy
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

# API fixtures carry heterogeneous musical contracts and adverse JSON payloads.
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fretwise.auth.models import User
from fretwise.rig_ai.errors import RigAIError
from fretwise.rig_ai.providers import ResearchGenerationResult
from fretwise.rig_research import research_provider
from fretwise.rig_research.dossier import DossierError
from fretwise.rig_research.history import content_hash
from fretwise.rig_research.workbench import Workbench
from fretwise.web import app as web_app
from fretwise.web import rig_workbench_routes as routes
from tests.test_devices_headrush_core import FakeWriteTransport, _plan_and_catalog
from tests.test_rig_research_context import _write_gp
from tests.test_rig_research_workflow import _result

API = "/api/devices/headrush/workbench"


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("No parsing, storage or provider/device access before authorization")


@pytest.fixture
def setup(tmp_path: Path) -> dict[str, Any]:
    _, catalog = _plan_and_catalog(FakeWriteTransport())
    root = tmp_path / "research"
    workbench = Workbench(root, catalog)
    score = _write_gp(tmp_path / "synthetic.gp")
    dossier, _ = workbench.dossiers.extract(
        score.read_bytes(), score.name, artist="QA", title="Reference", version="Studio 2001",
        part="Lead guitar", track_id=42,
    )
    resource = workbench.resources()
    brief = workbench.template(str(dossier["id"]))
    brief["player"].update({"guitar": "QA guitar", "pickups": "Bridge", "monitoring": "FRFR"})
    return {"workbench": workbench, "root": root, "catalog": catalog, "dossier": dossier,
            "resource": resource, "brief": brief}


@pytest.fixture
def client(setup: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> TestClient:
    app = FastAPI()
    app.state.multiuser = True
    monkeypatch.setattr(web_app, "current_request_user", lambda: User("qa-admin", is_admin=True))
    routes.register_workbench_routes(app, web_app._require_admin, lambda: setup["root"],
                                     lambda: setup["catalog"])
    return TestClient(app)


def _design(client: TestClient, setup: dict[str, Any], **extra: object) -> dict[str, Any]:
    response = client.post(f"{API}/design", json={
        "dossierId": setup["dossier"]["id"], "resourceId": setup["resource"]["id"],
        "brief": setup["brief"], "parentId": None, **extra,
    })
    assert response.status_code == 200, response.text
    return response.json()


def _snapshot(root: Path) -> dict[str, bytes]:
    return {str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*")
            if path.is_file()}


def _evaluation(design: dict[str, Any]) -> dict[str, Any]:
    document = design["document"]
    reference = document["reference"]
    return {
        "schemaVersion": "rig.evaluation.v1", "designId": design["id"],
        "candidateId": document["candidates"][0]["id"],
        "conditions": {
            "guitar": "QA guitar", "pickups": "Bridge", "monitoring": "FRFR",
            "referenceKey": reference["songKey"], "referenceVersion": reference["version"],
            "referencePart": reference["part"], "levelMatched": True,
            "deviceRigId": "synthetic-no-device",
        },
        "observations": [{"passageId": document["brief"]["passages"][0]["id"],
                          "criterion": "Attack", "result": "unknown", "notes": "Synthetic report",
                          "recordingRef": None}],
        "preferred": False, "notes": "No real listening", "createdAt": "2026-10-14T12:00:00Z",
    }


@pytest.mark.parametrize("user,status", [(None, 401), (User("ordinary"), 403)])
@pytest.mark.parametrize("method,path", [
    ("GET", "/headrush-workbench"), ("GET", "/headrush-workbench.js"),
    ("GET", f"{API}/artifacts/{'a' * 64}"), ("GET", f"{API}/history/design"),
    ("POST", f"{API}/resources"), ("POST", f"{API}/design"),
    ("POST", f"{API}/research-run"),
])
def test_real_admin_guard_runs_before_body_and_store(
    monkeypatch: pytest.MonkeyPatch, user: User | None, status: int, method: str, path: str,
) -> None:
    app = FastAPI()
    app.state.multiuser = True
    monkeypatch.setattr(web_app, "current_request_user", lambda: user)
    monkeypatch.setattr(routes, "_body", _forbidden)
    monkeypatch.setattr(routes, "Workbench", _forbidden)
    routes.register_workbench_routes(app, web_app._require_admin, _forbidden, _forbidden)
    response = TestClient(app).request(method, path, content=b"invalid JSON")
    assert response.status_code == status, response.text


def test_candidate_preview_is_reproducible_and_never_hardware_ready(
    client: TestClient, setup: dict[str, Any],
) -> None:
    first = _design(client, setup)
    before = _snapshot(setup["root"])
    assert _design(client, setup) == first
    assert _snapshot(setup["root"]) == before
    for candidate in first["document"]["candidates"]:
        assert candidate["hardwareReady"] is False
        assert candidate["comparison"]["audioSimilarity"] is None
        assert candidate["configurations"]
        for config in candidate["configurations"]:
            assert config["plan"]["nativeReady"] is False
            assert config["plan"]["hardwareVerified"] is False
            assert config["plan"]["nativeOperations"] == []
    loaded = client.get(f"{API}/artifacts/{first['id']}")
    assert loaded.status_code == 200 and loaded.json() == first
    assert loaded.headers["cache-control"] == "no-store"
    history = client.get(f"{API}/history/design")
    assert [row["id"] for row in history.json()["records"]] == [first["id"]]


def test_qualification_export_is_preparation_without_native_authorization(
    client: TestClient, setup: dict[str, Any],
) -> None:
    design = _design(client, setup)
    candidate = design["document"]["candidates"][0]
    response = client.post(f"{API}/qualification", json={
        "designId": design["id"], "candidateId": candidate["id"],
        "configurationId": candidate["configurations"][0]["id"],
    })
    assert response.status_code == 200, response.text
    request = response.json()
    assert request["testRigName"] == "#FW - QA - Performance"
    assert request["authorizationReady"] is False and request["hardwareVerified"] is False
    assert request["targetRigId"] is None and request["backup"] is None
    assert request["plan"]["nativeReady"] is False and request["missing"]


@pytest.mark.parametrize("action", ["apply", "push", "loadRig", "saveRig", "delete"])
def test_workbench_exposes_no_hardware_operation(
    client: TestClient, setup: dict[str, Any], action: str,
) -> None:
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/{action}", json={"confirm": True, "token": "x"})
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


@pytest.mark.parametrize("extra", [{"apply": True}, {"profile": {"environment": "hardware"}},
                                  {"provider": "unrequested"}])
def test_unknown_action_fields_are_never_ignored_or_forwarded(
    client: TestClient, setup: dict[str, Any], extra: dict[str, object],
) -> None:
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/design", json={
        "dossierId": setup["dossier"]["id"], "resourceId": setup["resource"]["id"],
        "brief": setup["brief"], "parentId": None, **extra,
    })
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


@pytest.mark.parametrize("raw", [b'{"document":null,"document":{}}', b'{"document":NaN}', b'[]'])
def test_raw_json_duplicates_or_invalid_values_fail_without_saved_artifact(
    client: TestClient, setup: dict[str, Any], raw: bytes,
) -> None:
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/resources", content=raw)
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


def test_body_budget_rejects_before_catalog_or_store(
    client: TestClient, setup: dict[str, Any], monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = _snapshot(setup["root"])
    monkeypatch.setattr(routes, "MAX_DOCUMENT_BYTES", 8)
    monkeypatch.setattr(routes, "Workbench", _forbidden)
    response = client.post(f"{API}/resources", content=b"123456789")
    assert response.status_code == 413
    assert _snapshot(setup["root"]) == before


def test_foreign_resource_catalog_cannot_be_imported(
    client: TestClient, setup: dict[str, Any]
) -> None:
    resource = copy.deepcopy(setup["resource"]["document"])
    resource["catalogHash"] = "f" * 64
    response = client.post(f"{API}/resources", json={"document": resource, "parentId": None})
    assert response.status_code == 422


@pytest.mark.parametrize("mutation", ["version", "part", "passage", "candidate"])
def test_listening_must_match_exact_reference_candidate_and_passage(
    client: TestClient, setup: dict[str, Any], mutation: str,
) -> None:
    design = _design(client, setup)
    report = _evaluation(design)
    if mutation in ("version", "part"):
        field = "referenceVersion" if mutation == "version" else "referencePart"
        report["conditions"][field] = "other"
    elif mutation == "passage":
        report["observations"][0]["passageId"] = "absent"
    else:
        report["candidateId"] = "absent"
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/evaluation", json={"document": report, "parentId": None})
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


def test_listening_summary_keeps_declared_level_and_no_fidelity_score(
    client: TestClient, setup: dict[str, Any],
) -> None:
    report = _evaluation(_design(client, setup))
    report["conditions"]["levelMatched"] = False
    response = client.post(f"{API}/evaluation", json={"document": report, "parentId": None})
    assert response.status_code == 200, response.text
    summary = client.post(f"{API}/listening", json={"evaluationIds": [response.json()["id"]]})
    assert summary.status_code == 200, summary.text
    assert summary.json()["audioFidelityScore"] is None
    assert summary.json()["hardwareVerified"] is False
    assert summary.json()["comparisonGroups"][0]["levelMatchingReported"] is False


def test_resource_reference_in_performance_is_not_replaced_implicitly(
    client: TestClient, setup: dict[str, Any],
) -> None:
    design = _design(client, setup)
    intent = copy.deepcopy(design["document"]["candidates"][0]["configurations"][0]["performance"])
    intent["resourceSnapshotHash"] = "f" * 64
    response = client.post(f"{API}/performance", json={
        "resourceId": setup["resource"]["id"], "intent": intent, "parentId": None,
    })
    assert response.status_code == 422, response.text


def test_untrusted_text_stays_json_data_without_execution(
    client: TestClient, setup: dict[str, Any],
) -> None:
    marker = '<img src=x onerror="window.workbenchInjected=true">'
    setup["brief"]["passages"][0]["intent"] = marker
    record = _design(client, setup)
    response = client.get(f"{API}/artifacts/{record['id']}")
    assert response.headers["content-type"].startswith("application/json")
    assert response.json()["document"]["brief"]["passages"][0]["intent"] == marker


@pytest.mark.parametrize("mutation", ["plan_extra", "plan_token", "simulation"])
def test_corrupt_derived_performance_cannot_be_saved_as_valid_design(
    setup: dict[str, Any], mutation: str,
) -> None:
    workbench = setup["workbench"]
    record = workbench.design(setup["dossier"]["id"], setup["resource"]["id"], setup["brief"])
    document = copy.deepcopy(record["document"])
    config = document["candidates"][0]["configurations"][0]
    if mutation == "plan_extra":
        config["plan"]["ignoredWrite"] = True
        config["plan"]["token"] = content_hash({key: value for key, value in config["plan"].items()
                                                if key != "token"})
    elif mutation == "plan_token":
        config["plan"]["token"] = "f" * 64
    else:
        config["simulation"]["hardwareVerified"] = True
    with pytest.raises(DossierError):
        workbench.artifacts.save("design", document)


def test_unselected_dossier_does_not_get_an_implicit_part(setup: dict[str, Any]) -> None:
    workbench = setup["workbench"]
    source = setup["root"].parent / "synthetic.gp"
    document, _ = workbench.dossiers.extract(source.read_bytes(), source.name,
                                            artist="QA", title="Reference")
    with pytest.raises(DossierError):
        workbench.template(document["id"])


def _research_request(client: TestClient, setup: dict[str, Any]) -> dict[str, Any]:
    response = client.post(f"{API}/research-request", json={"dossierId": setup["dossier"]["id"]})
    assert response.status_code == 200, response.text
    return response.json()


def test_manual_research_import_preserves_old_dossier_and_declared_usage(
    client: TestClient, setup: dict[str, Any],
) -> None:
    packet = _research_request(client, setup)
    assert _research_request(client, setup) == packet
    original_files = _snapshot(setup["root"])
    result = _result(setup["dossier"], packet)
    response = client.post(f"{API}/research-import", json={
        "dossierId": setup["dossier"]["id"], "request": packet, "result": result,
    })
    assert response.status_code == 200, response.text
    imported = response.json()
    assert imported["id"] != setup["dossier"]["id"]
    assert imported["context"] == setup["dossier"]["context"]
    assert imported["evidence"]["claims"][0]["status"] == "inferred"
    assert imported["evidence"]["claims"][0]["evidence"][0]["verifiedBy"] == "none"
    assert imported["evidence"]["sources"][0]["acquisition"] == "returned"
    assert imported["evidence"]["sources"][0]["consultedAt"] is None
    for filename, contents in original_files.items():
        assert (setup["root"] / filename).read_bytes() == contents
    records = client.get(f"{API}/history/research-run").json()["records"]
    assert len(records) == 1
    stored = client.get(f"{API}/artifacts/{records[0]['id']}").json()["document"]
    assert stored == {"request": packet, "result": result,
                      "dossierId": setup["dossier"]["id"], "resultDossierId": imported["id"]}
    assert stored["result"]["calls"][0]["inputTokens"] == 300
    repeated = client.post(f"{API}/research-import", json={
        "dossierId": setup["dossier"]["id"], "request": packet, "result": result,
    })
    assert repeated.status_code == 200
    assert repeated.json() == imported


@pytest.mark.parametrize("mutation", [
    "reference", "request_hash", "budget", "documented", "verified_source", "hidden_write",
])
def test_manual_research_rejection_leaves_all_artifacts_unchanged(
    client: TestClient, setup: dict[str, Any], mutation: str,
) -> None:
    packet = _research_request(client, setup)
    result = _result(setup["dossier"], packet)
    if mutation == "reference":
        result["reference"]["version"] = "Another recording"
    elif mutation == "request_hash":
        result["requestHash"] = "f" * 64
    elif mutation == "budget":
        result["calls"][0]["inputTokens"] = 12000
    elif mutation == "documented":
        result["claims"][0]["status"] = "documented"
    elif mutation == "verified_source":
        result["claims"][0]["evidence"][0]["verifiedBy"] = "human"
    else:
        result["apply"] = True
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/research-import", json={
        "dossierId": setup["dossier"]["id"], "request": packet, "result": result,
    })
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


def test_old_research_request_cannot_be_reused_on_new_evidence(
    client: TestClient, setup: dict[str, Any],
) -> None:
    packet = _research_request(client, setup)
    result = _result(setup["dossier"], packet)
    first = client.post(f"{API}/research-import", json={
        "dossierId": setup["dossier"]["id"], "request": packet, "result": result,
    })
    assert first.status_code == 200
    before = _snapshot(setup["root"])
    second = client.post(f"{API}/research-import", json={
        "dossierId": first.json()["id"], "request": packet, "result": result,
    })
    assert second.status_code == 422, second.text
    assert _snapshot(setup["root"]) == before


@pytest.mark.parametrize("provider", [None, "", "OpenAI", "anthropic", True, [], {}])
def test_research_provider_must_be_explicit_exact_openai_before_dispatch(
    client: TestClient, setup: dict[str, Any], provider: object,
) -> None:
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/research-run", json={
        "dossierId": setup["dossier"]["id"], "provider": provider,
    })
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


@pytest.mark.parametrize("field", ["apiKey", "endpoint", "model", "force", "retry", "webSearch"])
def test_research_route_refuses_credentials_configuration_and_retry_overrides(
    client: TestClient, setup: dict[str, Any], field: str,
) -> None:
    before = _snapshot(setup["root"])
    response = client.post(f"{API}/research-run", json={
        "dossierId": setup["dossier"]["id"], "provider": "openai", field: "untrusted-value",
    })
    assert response.status_code == 422, response.text
    assert _snapshot(setup["root"]) == before


@pytest.fixture
def provider_fixture(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    state: dict[str, Any] = {"calls": 0, "failure": None, "entered": None, "release": None}
    monkeypatch.setattr(research_provider, "generation_settings", lambda **kwargs: (
        "openai", "synthetic-model", "synthetic-private-key-only", True,
    ))

    def generate(
        prompt: str, *, provider: str, expected_model: str, expected_settings_signature: str,
    ) -> ResearchGenerationResult:
        assert provider == "openai" and expected_model == "synthetic-model"
        assert len(expected_settings_signature) == 64
        assert "synthetic-private-key-only" not in prompt
        state["calls"] += 1
        if state["entered"] is not None:
            state["entered"].set()
            assert state["release"].wait(timeout=5), "Fake provider not released by concurrent test"
        if state["failure"] is not None:
            raise state["failure"]
        text = state.get("text", json.dumps({"claims": [], "limitations": ["Synthetic QA only"]}))
        return ResearchGenerationResult(
            text=text, provider=provider, model=expected_model,
            sources=[{"url": "https://example.invalid/interview", "title": "Synthetic source"}],
            web_search=True, search_calls=1, input_tokens=100, output_tokens=100,
            response_id="synthetic-response", response_model="synthetic-model-snapshot",
        )

    monkeypatch.setattr(research_provider, "generate_research", generate)
    return state


def _provider_post(client: TestClient, setup: dict[str, Any]) -> Any:
    return client.post(f"{API}/research-run", json={
        "dossierId": setup["dossier"]["id"], "provider": "openai",
    })


def test_provider_success_cached_without_second_call_or_verified_evidence(
    client: TestClient, setup: dict[str, Any], provider_fixture: dict[str, Any],
) -> None:
    original = _snapshot(setup["root"])
    response = _provider_post(client, setup)
    assert response.status_code == 200, response.text
    completed = response.json()
    assert completed["status"] == "completed" and completed["cacheHit"] is False
    assert completed["automaticRetryAllowed"] is False
    assert completed["record"]["usage"]["source"] == "provider_reported"
    assert completed["record"]["responseModel"] == "synthetic-model-snapshot"
    assert completed["dossier"]["evidence"]["claims"] == []
    source = completed["dossier"]["evidence"]["sources"][0]
    assert source["acquisition"] == "returned" and source["consultedAt"] is None
    for filename, contents in original.items():
        assert (setup["root"] / filename).read_bytes() == contents
    cached = _provider_post(client, setup)
    assert cached.status_code == 200, cached.text
    assert cached.json()["status"] == "cached" and cached.json()["cacheHit"] is True
    assert cached.json()["dossier"] == completed["dossier"]
    assert cached.json()["record"] == completed["record"]
    assert provider_fixture["calls"] == 1
    assert response.headers["cache-control"] == "no-store"
    assert "synthetic-private-key-only" not in response.text
    assert all(b"synthetic-private-key-only" not in data
               for data in _snapshot(setup["root"]).values())


@pytest.mark.parametrize("failure", ["timeout", "unknown_exception", "invalid_result", "promotion"])
def test_provider_uncertain_or_refused_response_never_replays_automatically(
    client: TestClient, setup: dict[str, Any], provider_fixture: dict[str, Any], failure: str,
) -> None:
    if failure == "timeout":
        provider_fixture["failure"] = RigAIError("provider_timeout", "Synthetic timeout", 504)
    elif failure == "unknown_exception":
        provider_fixture["failure"] = RuntimeError("synthetic-private-key-only")
    elif failure == "invalid_result":
        provider_fixture["text"] = '{"claims": [], "claims": [], "limitations": []}'
    else:
        provider_fixture["text"] = json.dumps({"claims": [], "limitations": [],
                                               "hardwareVerified": True})
    first = _provider_post(client, setup)
    assert first.status_code == 200, first.text
    result = first.json()
    expected = "unknown" if failure in {"timeout", "unknown_exception"} else "refused"
    assert result["status"] == expected and result["dossier"] is None
    assert result["automaticRetryAllowed"] is False
    second = _provider_post(client, setup)
    assert second.status_code == 200, second.text
    assert second.json()["status"] == expected and second.json()["cacheHit"] is True
    assert provider_fixture["calls"] == 1
    assert "synthetic-private-key-only" not in first.text + second.text
    assert all(b"synthetic-private-key-only" not in data
               for data in _snapshot(setup["root"]).values())


def test_provider_concurrent_request_observes_receipt_without_duplicate_call(
    client: TestClient, setup: dict[str, Any], provider_fixture: dict[str, Any],
) -> None:
    entered, release = Event(), Event()
    provider_fixture.update({"entered": entered, "release": release})
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(_provider_post, client, setup)
        try:
            assert entered.wait(timeout=5), "First request did not reach fake provider"
            second = _provider_post(client, setup)
            assert second.status_code == 200, second.text
            assert second.json()["status"] == "unknown"
            assert second.json()["cacheHit"] is True
            assert second.json()["automaticRetryAllowed"] is False
        finally:
            release.set()
        result = first.result(timeout=5)
    assert result.status_code == 200 and result.json()["status"] == "completed"
    assert provider_fixture["calls"] == 1


def test_provider_cache_still_requires_admin_before_any_cached_read(
    client: TestClient, setup: dict[str, Any], provider_fixture: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert _provider_post(client, setup).status_code == 200
    monkeypatch.setattr(web_app, "current_request_user", lambda: None)
    monkeypatch.setattr(routes, "_body", _forbidden)
    monkeypatch.setattr(routes, "Workbench", _forbidden)
    response = _provider_post(client, setup)
    assert response.status_code == 401
    assert provider_fixture["calls"] == 1


def test_provider_configuration_error_has_sanitized_explicit_status(
    client: TestClient, setup: dict[str, Any], provider_fixture: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable(**kwargs: object) -> None:
        raise RigAIError("key_missing", "Configurez la clé du fournisseur sélectionné.", 409)

    monkeypatch.setattr(research_provider, "generation_settings", unavailable)
    before = _snapshot(setup["root"])
    response = _provider_post(client, setup)
    assert response.status_code == 409, response.text
    assert "key_missing" in response.text
    assert provider_fixture["calls"] == 0
    assert _snapshot(setup["root"]) == before


@pytest.mark.parametrize("field,value", [("model", "another-model"), ("promptHash", "f" * 64)])
def test_resealed_cache_cannot_claim_different_model_or_prompt(
    client: TestClient, setup: dict[str, Any], provider_fixture: dict[str, Any],
    field: str, value: str,
) -> None:
    response = _provider_post(client, setup)
    assert response.status_code == 200 and response.json()["status"] == "completed"
    record = response.json()["record"]
    record[field] = value
    record["recordHash"] = content_hash({key: item for key, item in record.items()
                                          if key != "recordHash"})
    path = setup["root"] / "provider-runs" / f"{record['cacheKey']}.json"
    path.write_text(json.dumps(record), encoding="utf-8")
    before = path.read_bytes()
    second = _provider_post(client, setup)
    assert second.status_code == 422, second.text
    assert path.read_bytes() == before and provider_fixture["calls"] == 1


def test_reopened_listening_preserves_preferences_and_filters_other_designs(
    client: TestClient, setup: dict[str, Any],
) -> None:
    design = _design(client, setup)
    report = _evaluation(design)
    report["preferred"] = True
    report["observations"][0].update({"result": "better", "recordingRef": "local-take-001"})
    stored = client.post(f"{API}/evaluation", json={"document": report, "parentId": None})
    assert stored.status_code == 200, stored.text
    setup["brief"]["player"]["guitar"] = "Different guitar for another variant"
    other = _design(client, setup, parentId=design["id"])
    assert other["id"] != design["id"]
    second = client.post(f"{API}/evaluation", json={
        "document": _evaluation(other), "parentId": None,
    })
    assert second.status_code == 200, second.text

    reopened = Workbench(setup["root"], setup["catalog"])
    result = reopened.evaluations(design["id"])
    assert [row["id"] for row in result["records"]] == [stored.json()["id"]]
    assert result["records"][0]["document"] == report
    via_route = client.post(f"{API}/evaluations", json={"designId": design["id"]})
    assert via_route.status_code == 200 and via_route.json() == result
    assert result["summary"]["audioFidelityScore"] is None
    assert result["summary"]["hardwareVerified"] is False
