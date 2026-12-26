"""Offline manual research imports cannot manufacture documentary verification."""

from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import research_workflow as module
from fretwise.rig_research.dossier import assemble_dossier
from fretwise.rig_research.guitar_pro import build_song_context
from fretwise.rig_research.history import ArtifactStore, compare_dependencies
from fretwise.rig_research.research_workflow import (
    ResearchWorkflowError,
    build_research_request,
    import_research_result,
    research_source_id,
    validate_research_request,
    validate_research_result,
)
from fretwise.rig_research.resources import content_hash
from tests.test_rig_research_context import _write_gp


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _l(value: object) -> list[object]:
    return cast(list[object], value)


@pytest.fixture
def dossier(tmp_path: Path) -> dict[str, object]:
    context = build_song_context(
        _write_gp(tmp_path / "synthetic.gp"),
        artist="QA",
        title="Title",
        version="Studio",
        part="Lead",
        track_id=42,
    )
    return assemble_dossier(context)


def _result(dossier: dict[str, object], request: dict[str, object]) -> dict[str, object]:
    reference = deepcopy(_d(_d(dossier["context"])["reference"]))
    scope = {key: reference[key] for key in ("songKey", "version", "part")}
    scope["passage"] = "solo"
    url = "https://example.invalid/interview"
    return {
        "schemaVersion": "rig.research.result.v1",
        "requestHash": request["requestHash"],
        "dependencyHash": request["dependencyHash"],
        "reference": reference,
        "calls": [
            {
                "id": "search-1",
                "moduleId": "documentary_research",
                "provider": "declared",
                "model": "offline-example",
                "operation": "generation",
                "createdAt": "2026-10-14T12:00:00Z",
                "webSearch": True,
                "searchCount": 1,
                "inputTokens": 300,
                "outputTokens": 100,
                "sources": [{"url": url, "title": "Declared interview"}],
            }
        ],
        "claims": [
            {
                "id": "hypothesis",
                "text": "Un délai court pourrait convenir.",
                "scope": scope,
                "status": "inferred",
                "rationale": "Proposition à écouter.",
                "evidence": [
                    {
                        "sourceId": research_source_id(url),
                        "scope": deepcopy(scope),
                        "locator": "Paragraph 2",
                        "excerpt": "A short delay",
                        "rationale": "Lien suggéré, non vérifié.",
                        "assessment": "unassessed",
                        "scopeMatch": "unknown",
                        "verifiedBy": "none",
                        "verificationRef": None,
                    }
                ],
                "contradicts": [],
            }
        ],
        "limitations": ["Exemple synthétique, aucun appel externe exécuté."],
    }


def test_packet_cache_key_reuses_identical_inputs_and_includes_modular_prompts(
    dossier: dict[str, object],
    tmp_path: Path,
) -> None:
    first = build_research_request(dossier)
    second = build_research_request(deepcopy(dossier))
    assert first == second and validate_research_request(first) == []
    assert len(_l(first["modules"])) == 3
    assert first["budget"] == {"maxTokens": 12000, "maxSearches": 3, "maxRepairs": 1}
    assert (
        _d(_d(_l(first["modules"])[0])["input"])["selection"] == _d(dossier["context"])["selection"]
    )
    store = ArtifactStore(tmp_path / "artifacts", {"research-request": validate_research_request})
    one = store.save("research-request", first)
    assert one == store.save("research-request", second)


def test_new_evidence_invalidates_request_but_retains_old_variant(
    dossier: dict[str, object],
) -> None:
    before = build_research_request(dossier)
    evidence = deepcopy(_d(dossier["evidence"]))
    _l(evidence["limitations"]).append("Nouvelle inconnue")
    variant = assemble_dossier(_d(dossier["context"]), evidence)
    after = build_research_request(variant)
    assert before["requestHash"] != after["requestHash"]
    comparison = compare_dependencies(
        cast(dict[str, str], before["dependencies"]), cast(dict[str, str], after["dependencies"])
    )
    assert comparison["changed"] == ["evidence"]
    assert comparison["documentaryReviewRequired"] is True
    assert comparison["audioImprovementProven"] is False
    with pytest.raises(ResearchWorkflowError, match="périmée"):
        import_research_result(variant, before, _result(dossier, before))


def test_import_keeps_sources_unverified_and_retains_declared_call_provenance(
    dossier: dict[str, object],
) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    before = deepcopy((dossier, request, result))
    assert validate_research_result(result) == []
    updated = import_research_result(dossier, request, result)
    assert updated["id"] != dossier["id"]
    evidence = _d(updated["evidence"])
    source = _d(_l(evidence["sources"])[0])
    claim = _d(_l(evidence["claims"])[0])
    call = _d(_l(evidence["calls"])[0])
    assert source["acquisition"] == "returned"
    assert source["consultedAt"] is source["originId"] is None
    assert claim["status"] == "inferred"
    assert _d(_l(claim["evidence"])[0])["verifiedBy"] == "none"
    assert call["promptHash"] == request["requestHash"]
    assert call["sourceIds"] == [source["id"]]
    assert "400 jetons" in str(evidence["limitations"])
    assert (dossier, request, result) == before
    assert updated == import_research_result(dossier, request, result)


@pytest.mark.parametrize("field", ["documented", "observed", "contradicted"])
def test_model_import_cannot_claim_documentary_or_observed_truth(
    dossier: dict[str, object],
    field: str,
) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    _d(_l(result["claims"])[0])["status"] = field
    with pytest.raises(ResearchWorkflowError, match="promotion documentaire"):
        import_research_result(dossier, request, result)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("assessment", "supports"),
        ("assessment", "contradicts"),
        ("verifiedBy", "human"),
        ("verifiedBy", "tool"),
        ("verificationRef", "invented"),
    ],
)
def test_model_cannot_forge_support_verification(
    dossier: dict[str, object],
    field: str,
    value: str,
) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    _d(_l(_d(_l(result["claims"])[0])["evidence"])[0])[field] = value
    assert "vérification" in validate_research_result(result)[0]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("inputTokens", True),
        ("outputTokens", -1),
        ("searchCount", 4),
        ("webSearch", False),
        ("moduleId", "invented"),
        ("operation", "repair"),
    ],
)
def test_call_shape_and_declared_budget_are_strict(
    dossier: dict[str, object],
    field: str,
    value: object,
) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    _d(_l(result["calls"])[0])[field] = value
    assert validate_research_result(result)


def test_budgets_are_global_and_repair_does_not_reset_usage(dossier: dict[str, object]) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    original = _d(_l(result["calls"])[0])
    repair = {**deepcopy(original), "id": "repair", "operation": "repair", "inputTokens": 12000}
    _l(result["calls"]).append(repair)
    assert "Budget global" in validate_research_result(result)[0]
    repair["inputTokens"] = 100
    assert validate_research_result(result) == []
    _l(result["calls"]).append({**repair, "id": "repair-again"})
    assert "Budget global" in validate_research_result(result)[0]


@pytest.mark.parametrize("field", ["nativeCommands", "hardwareVerified", "apiKey"])
def test_extra_result_fields_rejected(dossier: dict[str, object], field: str) -> None:
    result = _result(dossier, build_research_request(dossier))
    result[field] = True
    assert validate_research_result(result)


def test_sources_cannot_assert_access_or_hide_duplicate_url(dossier: dict[str, object]) -> None:
    result = _result(dossier, build_research_request(dossier))
    sources = _l(_d(_l(result["calls"])[0])["sources"])
    _d(sources[0])["acquisition"] = "accessed"
    assert validate_research_result(result)
    del _d(sources[0])["acquisition"]
    sources.append(deepcopy(sources[0]))
    assert "répétée" in validate_research_result(result)[0]


def test_source_and_claim_references_must_resolve(dossier: dict[str, object]) -> None:
    result = _result(dossier, build_research_request(dossier))
    claim = _d(_l(result["claims"])[0])
    _d(_l(claim["evidence"])[0])["sourceId"] = "invented"
    assert "sourceId" in validate_research_result(result)[0]
    claim["evidence"] = []
    claim["contradicts"] = ["absent"]
    assert "référence absente" in validate_research_result(result)[0]


def test_conflicting_hypotheses_remain_visible_without_resolving_truth(
    dossier: dict[str, object],
) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    opposite = deepcopy(_d(_l(result["claims"])[0]))
    opposite.update({"id": "other", "text": "Pas de délai", "contradicts": ["hypothesis"]})
    _l(result["claims"]).append(opposite)
    updated = import_research_result(dossier, request, result)
    claims = [_d(item) for item in _l(_d(updated["evidence"])["claims"])]
    assert claims[1]["contradicts"] == [claims[0]["id"]]
    assert all(claim["status"] == "inferred" for claim in claims)


def test_existing_human_verification_is_preserved_without_promoting_new_claim(
    dossier: dict[str, object],
) -> None:
    request = build_research_request(dossier)
    sample = _result(dossier, request)
    result = import_research_result(dossier, request, sample)
    evidence = _d(result["evidence"])
    source = _d(_l(evidence["sources"])[0])
    source.update({"acquisition": "accessed", "consultedAt": "2026-10-14T13:00:00Z"})
    claim = _d(_l(evidence["claims"])[0])
    claim["status"] = "documented"
    _d(_l(claim["evidence"])[0]).update(
        {
            "assessment": "supports",
            "scopeMatch": "exact",
            "verifiedBy": "human",
            "verificationRef": "human:review",
        }
    )
    verified = assemble_dossier(_d(dossier["context"]), evidence)
    request = build_research_request(verified)
    imported = import_research_result(verified, request, _result(verified, request))
    final = _d(imported["evidence"])
    assert len(_l(final["sources"])) == 1
    assert _l(final["sources"])[0] == source
    assert _l(final["claims"])[0] == claim
    assert _d(_l(final["claims"])[1])["status"] == "inferred"


@pytest.mark.parametrize("field", ["requestHash", "dependencyHash"])
def test_result_cannot_be_reused_under_another_request(
    dossier: dict[str, object],
    field: str,
) -> None:
    request = build_research_request(dossier)
    result = _result(dossier, request)
    result[field] = "0" * 64
    with pytest.raises(ResearchWorkflowError, match="autre requête"):
        import_research_result(dossier, request, result)


def test_request_prompt_or_budget_tampering_fails_even_after_rehash(
    dossier: dict[str, object],
) -> None:
    request = build_research_request(dossier)
    _d(request["budget"])["maxTokens"] = 99999
    request["requestHash"] = content_hash({k: v for k, v in request.items() if k != "requestHash"})
    assert "Requête modifiée" in validate_research_request(request)[0]


def test_packet_size_limit_never_silently_truncates_context(
    dossier: dict[str, object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = deepcopy(dossier)
    monkeypatch.setattr(module, "MAX_REQUEST_BYTES", 10)
    with pytest.raises(ResearchWorkflowError, match="volumineux"):
        build_research_request(dossier)
    assert dossier == before
