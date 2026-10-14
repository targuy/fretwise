"""Research evidence remains scoped, declarative and distinct from fetched URLs."""

from __future__ import annotations

import copy

# These fixtures exercise deliberately heterogeneous and invalid JSON at the public boundary.
from typing import Any

import pytest

from fretwise.rig_research.evidence import (
    EvidenceError,
    empty_evidence,
    provider_evidence,
    summarize_evidence,
    validate_evidence_document,
)


def _reference() -> dict[str, Any]:
    return {
        "songKey": "qa__reference", "artist": "QA", "title": "Reference",
        "version": "Studio 2001", "part": "Rhythm guitar", "referenceUrl": None,
    }


def _scope() -> dict[str, Any]:
    return {
        "songKey": "qa__reference", "version": "Studio 2001",
        "part": "Rhythm guitar", "passage": None,
    }


@pytest.fixture
def evidence() -> dict[str, Any]:
    return {
        "schemaVersion": "research.evidence.v1",
        "reference": _reference(),
        "sources": [{
            "id": "source-1", "url": "https://example.org/original-interview",
            "title": "Synthetic interview", "author": "QA fixture",
            "publishedAt": None, "consultedAt": "2026-10-14T08:00:00Z",
            "acquisition": "accessed", "originId": "interview-1",
        }],
        "claims": [{
            "id": "claim-1", "text": "The reference rhythm guitar used a clean amplifier.",
            "scope": _scope(), "status": "documented", "rationale": "Declared fixture review",
            "evidence": [{
                "sourceId": "source-1", "locator": "Interview, answer 4",
                "excerpt": "The rhythm guitar used a clean amplifier.",
                "rationale": "This passage addresses the selected recording and guitar part.",
                "assessment": "supports", "scopeMatch": "exact", "scope": _scope(),
                "verifiedBy": "human", "verificationRef": "review:synthetic-fixture",
            }],
            "contradicts": [],
        }],
        "calls": [], "limitations": [],
    }


def test_complete_declared_evidence_validates_without_changing_content(
    evidence: dict[str, Any],
) -> None:
    before = copy.deepcopy(evidence)
    assert validate_evidence_document(evidence) == []
    assert evidence == before


@pytest.mark.parametrize("section,field,value", [
    ("claim", "evidence", []),
    ("source", "acquisition", "returned"),
    ("source", "acquisition", "cited"),
    ("source", "consultedAt", None),
    ("support", "locator", None),
    ("support", "rationale", ""),
    ("support", "assessment", "unassessed"),
    ("support", "scopeMatch", "unknown"),
    ("support", "verifiedBy", "none"),
    ("support", "verificationRef", None),
])
def test_url_or_incomplete_review_cannot_certify_a_documented_claim(
    evidence: dict[str, Any], section: str, field: str, value: object,
) -> None:
    target = {
        "claim": evidence["claims"][0],
        "source": evidence["sources"][0],
        "support": evidence["claims"][0]["evidence"][0],
    }[section]
    target[field] = value
    assert validate_evidence_document(evidence)


@pytest.mark.parametrize("field,value", [
    ("songKey", "qa__other-song"), ("version", "Live 2005"),
    ("part", "Lead guitar"),
])
def test_exact_label_cannot_hide_evidence_from_another_song_version_or_part(
    evidence: dict[str, Any], field: str, value: str,
) -> None:
    evidence["claims"][0]["evidence"][0]["scope"][field] = value
    errors = validate_evidence_document(evidence)
    assert errors
    assert any("scope" in error.lower() or "portée" in error.lower() for error in errors)


def test_source_with_unassessed_relation_remains_unknown(evidence: dict[str, Any]) -> None:
    claim = evidence["claims"][0]
    claim["status"] = "unknown"
    support = claim["evidence"][0]
    support.update({"assessment": "unassessed", "scopeMatch": "unknown",
                    "verifiedBy": "none", "verificationRef": None})
    assert validate_evidence_document(evidence) == []
    assert claim["status"] == "unknown"


def test_self_declared_observation_cannot_claim_unimplemented_hardware_proof(
    evidence: dict[str, Any],
) -> None:
    evidence["claims"][0]["status"] = "observed"
    assert validate_evidence_document(evidence)


def test_claim_scope_from_other_recording_cannot_document_current_reference(
    evidence: dict[str, Any],
) -> None:
    claim = evidence["claims"][0]
    claim["scope"]["version"] = "Live 2005"
    claim["evidence"][0]["scope"]["version"] = "Live 2005"
    assert validate_evidence_document(evidence)


def test_reciprocal_contradictions_remain_distinct_claims(evidence: dict[str, Any]) -> None:
    first = evidence["claims"][0]
    second = copy.deepcopy(first)
    first.update({"status": "contradicted", "contradicts": ["claim-2"]})
    second.update({"id": "claim-2", "text": "The reference guitar used a fuzz pedal.",
                   "status": "contradicted", "contradicts": ["claim-1"], "evidence": []})
    evidence["claims"].append(second)
    before = copy.deepcopy(evidence)
    assert validate_evidence_document(evidence) == []
    assert evidence == before
    assert summarize_evidence(evidence)["claimCount"] == 2


def test_other_version_cannot_disprove_target_recording(evidence: dict[str, Any]) -> None:
    claim = evidence["claims"][0]
    claim["status"] = "contradicted"
    support = claim["evidence"][0]
    support.update({"assessment": "contradicts", "scopeMatch": "mismatch"})
    support["scope"]["version"] = "Live 2005"
    assert validate_evidence_document(evidence)
    claim["status"] = "unknown"
    assert validate_evidence_document(evidence) == []


def test_three_copies_keep_one_known_origin_and_unknown_independence_visible(
    evidence: dict[str, Any],
) -> None:
    source = evidence["sources"][0]
    evidence["claims"] = []
    evidence["sources"] = [
        {**source, "id": f"copy-{index}", "url": f"https://example.org/copy-{index}"}
        for index in range(3)
    ]
    evidence["sources"].append({
        **source, "id": "unknown-origin", "url": "https://example.org/unrelated",
        "originId": None,
    })
    summary = summarize_evidence(evidence)
    assert summary["sourceCount"] == 4
    assert summary["knownOriginIds"] == ["interview-1"]
    assert summary["unknownOriginSourceCount"] == 1
    assert "corroborations" not in summary


@pytest.mark.parametrize("section,field,value", [
    ("root", "autoApply", True),
    ("reference", "exactRecordingVerified", True),
    ("source", "trusted", True),
    ("claim", "fidelityPercent", 100),
    ("support", "execute", "saveRig"),
])
def test_unknown_evidence_fields_are_refused_at_each_level(
    evidence: dict[str, Any], section: str, field: str, value: object,
) -> None:
    target = {
        "root": evidence, "reference": evidence["reference"],
        "source": evidence["sources"][0], "claim": evidence["claims"][0],
        "support": evidence["claims"][0]["evidence"][0],
    }[section]
    target[field] = value
    errors = validate_evidence_document(evidence)
    assert any(field in error for error in errors)


@pytest.mark.parametrize("kind", ["source-duplicate", "claim-duplicate", "missing-source",
                                  "missing-contradiction", "self-contradiction"])
def test_evidence_identity_and_references_are_not_silently_repaired(
    evidence: dict[str, Any], kind: str,
) -> None:
    if kind == "source-duplicate":
        evidence["sources"].append(copy.deepcopy(evidence["sources"][0]))
    elif kind == "claim-duplicate":
        evidence["claims"].append(copy.deepcopy(evidence["claims"][0]))
    elif kind == "missing-source":
        evidence["claims"][0]["evidence"][0]["sourceId"] = "missing"
    else:
        evidence["claims"][0]["contradicts"] = [
            "missing" if kind == "missing-contradiction" else "claim-1"
        ]
    before = copy.deepcopy(evidence)
    assert validate_evidence_document(evidence)
    assert evidence == before


def test_provider_bootstrap_records_consultation_limits_and_does_not_invent_claims() -> None:
    document = provider_evidence(
        _reference(), provider="openai", model="offline-fixture",
        sources=[{"url": "https://example.org/result", "title": "Returned result"}],
        web_search=True, prompt_hash="a" * 64, created_at="2026-10-14T08:00:00Z",
    )
    assert validate_evidence_document(document) == []
    assert document["claims"] == []
    sources = document["sources"]
    assert isinstance(sources, list) and len(sources) == 1
    assert sources[0]["acquisition"] == "returned"
    assert sources[0]["consultedAt"] is None
    assert sources[0]["originId"] is None
    calls = document["calls"]
    assert isinstance(calls, list) and len(calls) == 1
    assert calls[0]["provider"] == "openai"
    assert calls[0]["model"] == "offline-fixture"
    assert calls[0]["promptHash"] == "a" * 64
    assert calls[0]["sourceIds"] == [sources[0]["id"]]


def test_empty_evidence_expresses_absence_without_claiming_research_occurred() -> None:
    document = empty_evidence(_reference())
    assert validate_evidence_document(document) == []
    assert document["sources"] == document["claims"] == document["calls"] == []


def test_evidence_reference_requires_consistent_canonical_song_identity() -> None:
    reference = {**_reference(), "songKey": "qa__another-song"}
    with pytest.raises(EvidenceError):
        empty_evidence(reference)


@pytest.mark.parametrize("url", ["javascript:alert(1)", "file:///secret", "not a URL"])
def test_source_urls_cannot_be_executable_or_local(
    evidence: dict[str, Any], url: str,
) -> None:
    evidence["sources"][0]["url"] = url
    assert validate_evidence_document(evidence)
    with pytest.raises(EvidenceError):
        summarize_evidence(evidence)
