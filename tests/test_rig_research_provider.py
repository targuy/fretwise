"""Provider research tests use synthetic credentials and mocked transport exclusively."""

import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from threading import Event
from typing import cast

import pytest

from fretwise.rig_ai import providers, settings
from fretwise.rig_ai.errors import RigAIError
from fretwise.rig_research import research_provider as module
from fretwise.rig_research.dossier import DossierError, decode_document, write_document
from fretwise.rig_research.resources import content_hash
from tests.test_rig_research_workflow import dossier as dossier

_KEY = "sk-synthetic-test-private-0123456789"
_MODEL = "fixture-model"


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _l(value: object) -> list[object]:
    return cast(list[object], value)


@pytest.fixture(autouse=True)
def fake_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    def configured(*, provider_override: str | None = None) -> tuple[str, str, str, bool]:
        assert provider_override == "openai"
        return "openai", _MODEL, _KEY, True

    monkeypatch.setattr(module, "generation_settings", configured)
    monkeypatch.setattr(providers, "generation_settings", configured)
    monkeypatch.setattr(
        providers, "_request", lambda *args: pytest.fail("Unmocked provider request")
    )


def _body(dossier: dict[str, object]) -> dict[str, object]:
    reference = _d(_d(dossier["context"])["reference"])
    scope = {key: reference[key] for key in ("songKey", "version", "part")}
    scope["passage"] = None
    return {
        "claims": [
            {
                "id": "proposed-delay",
                "text": "Délai court à essayer.",
                "scope": scope,
                "status": "to_test",
                "rationale": "Piste proposée.",
                "evidence": [
                    {
                        "url": "https://example.invalid/native",
                        "scope": scope,
                        "locator": None,
                        "excerpt": None,
                        "rationale": None,
                        "scopeMatch": "unknown",
                    }
                ],
                "contradicts": [],
            }
        ],
        "limitations": ["Synthetic response; no real provider or listening."],
    }


def _reply(dossier: dict[str, object]) -> dict[str, object]:
    return {
        "status": "completed",
        "id": "resp-fixture",
        "model": "fixture-resolved",
        "usage": {"input_tokens": 1000, "output_tokens": 200},
        "output": [
            {
                "type": "web_search_call",
                "status": "completed",
                "action": {
                    "sources": [{"url": "https://example.invalid/native", "title": "Native result"}]
                },
            },
            {
                "type": "message",
                "role": "assistant",
                "status": "completed",
                "content": [{"type": "output_text", "text": json.dumps(_body(dossier))}],
            },
        ],
    }


def _set_text(reply: dict[str, object], text: str) -> None:
    message = _d(_l(reply["output"])[1])
    _d(_l(message["content"])[0])["text"] = text


def test_one_paid_boundary_has_durable_receipt_and_complete_cache(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "store"
    calls = []

    def request(provider: str, key: str, payload: dict[str, object]) -> dict[str, object]:
        calls.append(payload)
        assert provider == "openai" and key == _KEY
        files = list((root / "provider-runs").glob("*.json"))
        assert len(files) == 1
        record = decode_document(files[0].read_bytes())
        assert record["status"] == "started" and record["callCount"] is None
        assert _KEY not in files[0].read_text(encoding="utf-8")
        assert payload["max_tool_calls"] == 3 and payload["max_output_tokens"] == 6000
        assert payload["store"] is False
        return _reply(dossier)

    monkeypatch.setattr(providers, "_request", request)
    before = deepcopy(dossier)
    result = module.run_research(dossier, store_root=root)
    assert result["status"] == "completed" and result["cacheHit"] is False
    record = _d(result["record"])
    assert record["callCount"] == 1
    assert record["responseModel"] == "fixture-resolved" and record["model"] == _MODEL
    assert _d(record["usage"])["inputTokens"] == 1000
    cached = module.run_research(dossier, store_root=root)
    assert cached["status"] == "cached" and cached["dossier"] == result["dossier"]
    assert len(calls) == 1 and dossier == before
    assert all(_KEY not in path.read_text(encoding="utf-8") for path in root.rglob("*.json"))
    evidence = _d(_d(result["dossier"])["evidence"])
    assert _d(_l(evidence["claims"])[0])["status"] == "to_test"
    assert _d(_l(evidence["sources"])[0])["acquisition"] == "returned"


@pytest.mark.parametrize(
    "error",
    [
        RigAIError("provider_timeout", "safe", 504),
        RuntimeError("synthetic secret " + _KEY),
    ],
)
def test_unknown_response_never_replays_or_leaks_exception(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    error: Exception,
) -> None:
    calls = []

    def lost(*args: object) -> dict[str, object]:
        calls.append(True)
        raise error

    monkeypatch.setattr(providers, "_request", lost)
    first = module.run_research(dossier, store_root=tmp_path / "store")
    second = module.run_research(dossier, store_root=tmp_path / "store")
    assert first["status"] == second["status"] == "unknown"
    assert first["dossier"] is second["dossier"] is None
    assert first["automaticRetryAllowed"] is False and len(calls) == 1
    assert _KEY not in json.dumps(first) and _KEY not in json.dumps(second)


def test_concurrent_same_input_does_not_make_second_request(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    entered, release = Event(), Event()
    calls = []

    def delayed(*args: object) -> dict[str, object]:
        calls.append(True)
        entered.set()
        assert release.wait(5)
        return _reply(dossier)

    monkeypatch.setattr(providers, "_request", delayed)
    root = tmp_path / "store"
    with ThreadPoolExecutor(max_workers=1) as executor:
        pending = executor.submit(module.run_research, dossier, store_root=root)
        try:
            assert entered.wait(5)
            second = module.run_research(dossier, store_root=root)
            assert second["status"] == "unknown" and second["cacheHit"] is True
        finally:
            release.set()
        assert pending.result()["status"] == "completed"
    assert len(calls) == 1


def test_missing_token_telemetry_remains_null_and_unknown(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = _reply(dossier)
    del reply["usage"]
    monkeypatch.setattr(providers, "_request", lambda *args: reply)
    result = module.run_research(dossier, store_root=tmp_path / "store")
    assert result["status"] == "completed"
    usage = _d(_d(result["record"])["usage"])
    assert usage["inputTokens"] is usage["outputTokens"] is None
    evidence = _d(_d(result["dossier"])["evidence"])
    assert "Total jetons inconnu" in str(evidence["limitations"])
    call = _d(_l(evidence["calls"])[0])
    assert call["provider"] == "openai" and call["model"] == _MODEL


@pytest.mark.parametrize(
    "attack", ["documented", "forged_metadata", "invented_source", "duplicates"]
)
def test_model_contract_failure_is_recorded_without_repair_or_promotion(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    attack: str,
) -> None:
    reply, body = _reply(dossier), _body(dossier)
    claim = _d(_l(body["claims"])[0])
    if attack == "documented":
        claim["status"] = "documented"
    elif attack == "forged_metadata":
        body["provider"] = "untrusted"
    elif attack == "invented_source":
        _d(_l(claim["evidence"])[0])["url"] = "https://example.invalid/invented"
    text = json.dumps(body)
    if attack == "duplicates":
        text = text.replace('"claims":', '"claims": [], "claims":', 1)
    _set_text(reply, text)
    calls = []

    def request(*args: object) -> dict[str, object]:
        calls.append(True)
        return reply

    monkeypatch.setattr(providers, "_request", request)
    result = module.run_research(dossier, store_root=tmp_path / "store")
    assert result["status"] == "refused" and result["dossier"] is None
    assert module.run_research(dossier, store_root=tmp_path / "store")["status"] == "refused"
    assert len(calls) == 1


def test_reported_total_budget_is_checked_without_concealing_actual_usage(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = _reply(dossier)
    reply["usage"] = {"input_tokens": 11999, "output_tokens": 200}
    monkeypatch.setattr(providers, "_request", lambda *args: reply)
    result = module.run_research(dossier, store_root=tmp_path / "store")
    assert result["status"] == "refused"
    usage = _d(_d(result["record"])["usage"])
    assert usage["inputTokens"] == 11999 and usage["outputTokens"] == 200
    assert usage["totalBudgetEnforcement"] == "provider_reported_after_call"
    diagnostic = _d(result["diagnostics"])
    assert diagnostic["codes"] == ["total_token_budget_exceeded"]
    assert _d(diagnostic["budget"])["reportedTotalTokens"] == 12199
    assert _d(diagnostic["budget"])["tokenOverrunMinimum"] == 199


def test_offline_diagnosis_reports_both_limits_without_changing_receipt_or_retrying(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply = _reply(dossier)
    reply["usage"] = {"input_tokens": 17106, "output_tokens": 2652}
    action = _d(_d(_l(reply["output"])[0])["action"])
    _l(action["sources"]).extend(
        {"url": f"https://example.invalid/source-{index}", "title": "Synthetic"}
        for index in range(36)
    )
    monkeypatch.setattr(providers, "_request", lambda *args: reply)
    root = tmp_path / "store"
    result = module.run_research(dossier, store_root=root)
    assert result["status"] == "refused" and result["dossier"] is None
    path = next((root / "provider-runs").glob("*.json"))
    before = path.read_bytes()
    record = decode_document(before)
    original = deepcopy(record)
    monkeypatch.setattr(providers, "_request", lambda *args: pytest.fail("No retry allowed"))
    monkeypatch.setattr(
        module, "generation_settings", lambda **kwargs: pytest.fail("Offline means no credentials")
    )
    diagnostic = module.diagnose_research_run(record)
    assert record == original and path.read_bytes() == before
    assert diagnostic == result["diagnostics"]
    assert diagnostic["receiptHash"] == record["recordHash"]
    assert diagnostic["codes"] == ["total_token_budget_exceeded", "source_limit_exceeded"]
    budget = _d(diagnostic["budget"])
    assert budget["reportedTotalTokens"] == 19758
    assert budget["knownTokenMinimum"] == 19758 and budget["tokenOverrunMinimum"] == 7758
    assert budget["tokenLimit"] == 12000 and budget["tokenStatus"] == "exceeded"
    assert budget["searchCalls"] == 1 and budget["hardTotalCostCap"] is False
    contract = _d(diagnostic["contract"])
    assert contract["sourceCount"] == 37 and contract["sourceLimit"] == 32
    assert contract["claimCount"] == 1 and contract["validation"] == "not_fully_evaluated"
    assert diagnostic["automaticRetryAllowed"] is False
    assert len(list(root.glob("*.json"))) == 1


@pytest.mark.parametrize(
    "input_tokens,minimum,status", [(None, 200, "unknown"), (13000, 13000, "exceeded")]
)
def test_diagnostic_preserves_unknown_counts_and_known_minimum(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    input_tokens: int | None,
    minimum: int,
    status: str,
) -> None:
    reply = _reply(dossier)
    reply["usage"] = {
        "input_tokens": input_tokens,
        "output_tokens": 200 if input_tokens is None else None,
    }
    monkeypatch.setattr(providers, "_request", lambda *args: reply)
    result = module.run_research(dossier, store_root=tmp_path / "store")
    diagnostic = _d(result["diagnostics"])
    budget = _d(diagnostic["budget"])
    assert budget["reportedTotalTokens"] is None
    assert budget["knownTokenMinimum"] == minimum and budget["tokenStatus"] == status


def test_diagnostic_contract_failure_is_not_a_budget_failure_or_raw_model_error(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply, body = _reply(dossier), _body(dossier)
    _d(_l(body["claims"])[0])["status"] = "documented"
    _set_text(reply, json.dumps(body))
    monkeypatch.setattr(providers, "_request", lambda *args: reply)
    result = module.run_research(dossier, store_root=tmp_path / "store")
    diagnostic = _d(result["diagnostics"])
    assert diagnostic["codes"] == ["result_contract_refused"]
    assert _d(diagnostic["budget"])["tokenStatus"] == "within_reported"
    assert _d(diagnostic["contract"])["validation"] == "refused"
    assert "documented" not in json.dumps(diagnostic)
    record = deepcopy(_d(result["record"]))
    _d(record["usage"])["inputTokens"] = 0
    with pytest.raises(DossierError, match="altérée"):
        module.diagnose_research_run(record)


@pytest.mark.parametrize("concealed_by_duplicate", [False, True])
def test_encoded_secret_reflection_is_rejected_before_any_response_persistence(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    concealed_by_duplicate: bool,
) -> None:
    reply = _reply(dossier)
    encoded = "".join(f"\\u{ord(c):04x}" for c in _KEY)
    extra = ',"limitations":[]' if concealed_by_duplicate else ""
    _set_text(reply, '{"claims":[],"limitations":["' + encoded + '"]' + extra + "}")
    monkeypatch.setattr(providers, "_request", lambda *args: reply)
    root = tmp_path / "store"
    result = module.run_research(dossier, store_root=root)
    assert result["status"] == "refused"
    assert _d(result["record"])["responseText"] is None
    assert all(_KEY not in path.read_text(encoding="utf-8") for path in root.rglob("*.json"))


def test_key_drift_refuses_before_transport_without_storing_private_signature(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        providers,
        "generation_settings",
        lambda **kwargs: ("openai", _MODEL, "sk-different-synthetic-key-123456", True),
    )
    result = module.run_research(dossier, store_root=tmp_path / "store")
    assert result["status"] == "refused"
    record = _d(result["record"])
    assert record["errorCode"] == "settings_changed" and record["callCount"] == 0
    signature = providers._settings_signature("openai", _MODEL, _KEY, True)
    assert signature not in json.dumps(record)


@pytest.mark.parametrize("field", ["model", "promptHash", "requestHash"])
def test_resealed_cache_cannot_replace_bound_model_prompt_or_request(
    dossier: dict[str, object],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    field: str,
) -> None:
    monkeypatch.setattr(providers, "_request", lambda *args: _reply(dossier))
    root = tmp_path / "store"
    module.run_research(dossier, store_root=root)
    path = next((root / "provider-runs").glob("*.json"))
    record = decode_document(path.read_bytes())
    record[field] = "f" * 64
    record["recordHash"] = content_hash({k: v for k, v in record.items() if k != "recordHash"})
    write_document(path, record)
    monkeypatch.setattr(providers, "_request", lambda *args: pytest.fail("Cache replay forbidden"))
    with pytest.raises(DossierError, match="incohérent"):
        module.run_research(dossier, store_root=root)


def test_explicit_override_does_not_change_manual_preferences(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("FRETWISE_CONFIG_DIR", str(tmp_path / "settings"))
    monkeypatch.setenv("FRETWISE_RIG_AI_SECRETS_FILE", str(tmp_path / "private.json"))
    monkeypatch.setenv("OPENAI_API_KEY", _KEY)
    assert settings.get_settings()["mode"] == "manual"
    provider, model, key, search = settings.generation_settings(provider_override="openai")
    assert provider == "openai" and key == _KEY and search is True and model
    assert settings.get_settings()["mode"] == "manual"
    assert not (tmp_path / "settings").exists()
    with pytest.raises(RigAIError, match="Mode manuel"):
        settings.generation_settings()


def test_other_provider_requires_new_explicit_contract(
    dossier: dict[str, object], tmp_path: Path
) -> None:
    with pytest.raises(DossierError, match="OpenAI"):
        module.run_research(dossier, store_root=tmp_path / "store", provider="anthropic")
    assert not (tmp_path / "store").exists()
