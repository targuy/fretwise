"""Immutable artifact lineage and declared listening retain scope and uncertainty."""

from __future__ import annotations

import copy
import json
from pathlib import Path

# Tests intentionally alter nested JSON contracts and persisted envelopes.
from typing import Any

import pytest

from fretwise.rig_research import history
from fretwise.rig_research.dossier import DossierError
from fretwise.rig_research.history import (
    ArtifactStore,
    compare_dependencies,
    content_hash,
    summarize_evaluations,
    validate_evaluation,
)


def _validator(value: object) -> list[str]:
    if (not isinstance(value, dict) or set(value) != {"text"}
            or not isinstance(value["text"], str)):
        return ["document.text doit être le seul champ et contenir un texte"]
    return []


@pytest.fixture
def store(tmp_path: Path) -> ArtifactStore:
    return ArtifactStore(tmp_path, {"design": _validator, "other": _validator})


def _evaluation() -> dict[str, Any]:
    return {
        "schemaVersion": "rig.evaluation.v1", "designId": "a" * 64, "candidateId": "reference",
        "conditions": {
            "guitar": "Synthetic guitar", "pickups": "Bridge", "monitoring": "Headphones",
            "referenceKey": "qa__reference", "referenceVersion": "Studio 2001",
            "referencePart": "Lead guitar",
            "levelMatched": True, "deviceRigId": "fixture-rig-1",
        },
        "observations": [
            {"passageId": "solo", "criterion": "Attack", "result": "better",
             "notes": "Declared preference only", "recordingRef": None},
            {"passageId": "verse", "criterion": "Clarity", "result": "worse",
             "notes": "Synthetic regression report", "recordingRef": "local:take-1"},
        ],
        "preferred": True, "notes": "Synthetic listening fixture, no real listening performed",
        "createdAt": "2026-10-14T10:00:00+02:00",
    }


def test_variant_preserves_parent_bytes_and_does_not_alias_input(store: ArtifactStore) -> None:
    source: dict[str, object] = {"text": "First"}
    first = store.save("design", source, dependencies={"evidence": "1" * 64})
    first_path = store.root / f"{first['id']}.json"
    before = first_path.read_bytes()
    source["text"] = "Changed after save"
    assert first["document"] == {"text": "First"}
    second = store.save("design", {"text": "Revised"}, parent_id=str(first["id"]),
                        dependencies={"evidence": "2" * 64})
    assert second["id"] != first["id"] and second["parentId"] == first["id"]
    assert first_path.read_bytes() == before
    assert store.load(str(first["id"])) == first
    assert store.load(str(second["id"])) == second
    assert len(store.list_records(kind="design")) == 2


def test_identical_document_reuses_same_artifact_without_rewrite(store: ArtifactStore) -> None:
    first = store.save("design", {"text": "same"})
    path = store.root / f"{first['id']}.json"
    before = path.stat().st_mtime_ns
    assert store.save("design", {"text": "same"}) == first
    assert path.stat().st_mtime_ns == before


@pytest.mark.parametrize("mutation", ["unknown", "wrong_id", "unknown_kind", "bad_dependency"])
def test_corrupt_stored_envelope_is_refused_and_never_replaced(
    store: ArtifactStore, mutation: str,
) -> None:
    record = store.save("design", {"text": "preserve"})
    path = store.root / f"{record['id']}.json"
    broken = copy.deepcopy(record)
    if mutation == "unknown":
        broken["ignoredScenes"] = []
    elif mutation == "wrong_id":
        broken["id"] = "f" * 64
    elif mutation == "unknown_kind":
        broken["kind"] = "arbitrary"
    else:
        broken["dependencies"] = {"context": "not a hash"}
    path.write_text(json.dumps(broken), encoding="utf-8")
    before = path.read_bytes()
    with pytest.raises(DossierError):
        store.load(str(record["id"]))
    with pytest.raises(DossierError):
        store.save("design", {"text": "preserve"})
    assert path.read_bytes() == before


def test_filename_and_envelope_identity_must_match(store: ArtifactStore) -> None:
    record = store.save("design", {"text": "exact"})
    alias = store.root / f"{'f' * 64}.json"
    alias.write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(DossierError, match="Identité"):
        store.load("f" * 64)


def test_parent_must_exist_and_keep_same_kind_at_save_and_load(store: ArtifactStore) -> None:
    first = store.save("other", {"text": "parent"})
    with pytest.raises(DossierError, match="type"):
        store.save("design", {"text": "child"}, parent_id=str(first["id"]))
    payload = {"kind": "design", "parentId": first["id"], "dependencies": {},
               "document": {"text": "forged child"}}
    identifier = content_hash(payload)
    (store.root / f"{identifier}.json").write_text(
        json.dumps({"id": identifier, **payload}), encoding="utf-8",
    )
    with pytest.raises(DossierError, match="type"):
        store.load(identifier)
    parent = store.save("design", {"text": "valid parent"})
    child = store.save("design", {"text": "valid child"}, parent_id=str(parent["id"]))
    (store.root / f"{parent['id']}.json").unlink()
    with pytest.raises(DossierError, match="Parent"):
        store.load(str(child["id"]))


def test_lineage_read_is_bounded(store: ArtifactStore, monkeypatch: pytest.MonkeyPatch) -> None:
    parent = store.save("design", {"text": "root"})
    child = store.save("design", {"text": "child"}, parent_id=str(parent["id"]))
    monkeypatch.setattr(history, "MAX_LINEAGE_DEPTH", 1)
    with pytest.raises(DossierError, match="profonde"):
        store.load(str(child["id"]))


@pytest.mark.parametrize("identifier", ["../private", "..\\private", "A" * 64, None, True])
def test_arbitrary_identifier_is_not_a_path(store: ArtifactStore, identifier: Any) -> None:
    with pytest.raises(DossierError):
        store.load(identifier)


@pytest.mark.parametrize("raw", [b'{"id":1,"id":2}', b'{"id":NaN}', b'[]'])
def test_ambiguous_disk_json_never_enters_artifact_history(
    store: ArtifactStore, raw: bytes,
) -> None:
    identifier = "a" * 64
    (store.root / f"{identifier}.json").write_bytes(raw)
    with pytest.raises(DossierError):
        store.load(identifier)


@pytest.mark.parametrize("limit", [True, 2.5, 0, 101])
def test_history_limit_requires_bounded_integer(store: ArtifactStore, limit: Any) -> None:
    with pytest.raises(DossierError):
        store.list_records(kind="design", limit=limit)


def test_symbolic_artifact_is_refused_before_reading_target(
    store: ArtifactStore, monkeypatch: pytest.MonkeyPatch,
) -> None:
    record = store.save("design", {"text": "linked"})
    path = store.root / f"{record['id']}.json"
    original = Path.is_symlink
    monkeypatch.setattr(Path, "is_symlink", lambda self: self == path or original(self))
    with pytest.raises(DossierError, match="symbolique"):
        store.load(str(record["id"]))


@pytest.mark.parametrize("field", ["context", "resources", "player", "brief", "producer",
                                   "extractorVersion"])
def test_changed_dependency_invalidates_related_reviews_without_audio_claim(field: str) -> None:
    result = compare_dependencies({field: "a" * 64}, {field: "b" * 64})
    assert result["changed"] == [field]
    assert result["designReviewRequired"] and result["listeningReviewRequired"]
    assert result["hardwarePreviewInvalidated"]
    assert result["audioImprovementProven"] is False and result["previousVariantPreserved"] is True


def test_better_documentary_source_does_not_become_audio_improvement() -> None:
    result = compare_dependencies({"evidence": "a" * 64}, {"evidence": "b" * 64})
    assert result["documentaryReviewRequired"] is True
    assert result["designReviewRequired"] is False and result["listeningReviewRequired"] is False
    assert result["hardwarePreviewInvalidated"] is False
    assert result["audioImprovementProven"] is False


def test_listening_preserves_regression_and_scope_without_fidelity_score() -> None:
    evaluation = _evaluation()
    before = copy.deepcopy(evaluation)
    assert validate_evaluation(evaluation) == []
    summary = summarize_evaluations([evaluation])
    assert summary["hardwareVerified"] is False and summary["audioFidelityScore"] is None
    assert summary["evidenceLevel"] == "user_reported"
    group = summary["comparisonGroups"][0]
    assert group["levelMatchingReported"] is True
    assert group["regressions"][0]["passageId"] == "verse"
    assert group["regressions"][0]["designId"] == evaluation["designId"]
    assert evaluation == before


@pytest.mark.parametrize("field,value", [
    ("guitar", "Different guitar"), ("pickups", "Neck"), ("monitoring", "FRFR"),
    ("referenceVersion", "Live 2005"), ("referencePart", "Rhythm guitar"),
    ("levelMatched", False),
])
def test_changed_listening_conditions_do_not_merge_comparisons(field: str, value: object) -> None:
    first, second = _evaluation(), _evaluation()
    second["conditions"][field] = value
    summary = summarize_evaluations([first, second])
    assert len(summary["comparisonGroups"]) == 2


def test_different_candidate_rigs_compare_but_keep_each_identity() -> None:
    first, second = _evaluation(), _evaluation()
    second["designId"] = "b" * 64
    second["conditions"]["deviceRigId"] = "fixture-rig-2"
    summary = summarize_evaluations([first, second])
    assert len(summary["comparisonGroups"]) == 1
    group = summary["comparisonGroups"][0]
    assert group["deviceRigIds"] == ["fixture-rig-1", "fixture-rig-2"]
    assert group["designIds"] == ["a" * 64, "b" * 64]
    assert "deviceRigId" not in group["conditions"]
    assert {row["deviceRigId"] for row in group["regressions"]} == set(group["deviceRigIds"])


@pytest.mark.parametrize("mutation", ["score", "naive_date", "unknown_result", "duplicate", "type"])
def test_invalid_or_invented_evaluation_fields_are_rejected(mutation: str) -> None:
    evaluation = _evaluation()
    if mutation == "score":
        evaluation["audioFidelityScore"] = 94
    elif mutation == "naive_date":
        evaluation["createdAt"] = "2026-10-14T10:00:00"
    elif mutation == "unknown_result":
        evaluation["observations"][0]["result"] = "historically_verified"
    elif mutation == "duplicate":
        evaluation["observations"].append(copy.deepcopy(evaluation["observations"][0]))
    else:
        evaluation["conditions"]["levelMatched"] = "yes"
    assert validate_evaluation(evaluation)
    with pytest.raises(DossierError):
        summarize_evaluations([evaluation])
