"""Only the unattempted second load may follow an explicit stable reconciliation."""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research.qualification import QualificationRefused, execute_remaining_return
from fretwise.rig_research.resources import content_hash
from tests.test_rig_qualification import (
    SOURCE_ID,
    TARGET_ID,
    TARGET_NAME,
    FakeTransport,
    fake_for,
    make_plan,
    make_state,
    run_plan,
)


@dataclass
class ReturnCase:
    """One unknown first load and two independent local reconciliation captures."""

    path: Path
    plan: dict[str, object]
    previous_path: Path
    previous_hash: str
    previous_bytes: bytes
    reconciliation_paths: tuple[Path, Path]
    fake: FakeTransport


def make_return_case(tmp_path: Path) -> ReturnCase:
    """Create an uncertain outbound effect without ever using an actual instrument."""
    path, plan = make_plan(tmp_path)
    first = fake_for(tmp_path, plan)

    def interrupt_scratch_capture(count: int, _state: dict[str, object]) -> None:
        if count == 4:
            raise TimeoutError("Interrupted scratch capture")

    first.mutate = interrupt_scratch_capture
    result = run_plan(path, plan, first)
    assert result["state"] == "unknown" and first.calls == [TARGET_ID]
    paths = (tmp_path / "reconciled-1.json", tmp_path / "reconciled-2.json")
    state = make_state(TARGET_ID, TARGET_NAME)
    for location in paths:
        location.write_text(json.dumps(state), encoding="utf-8")
    fake = FakeTransport(
        make_state(),
        state,
        tmp_path / "returns" / f"{plan['reviewHash']}-return" / "journal.json",
        current=TARGET_ID,
    )
    return ReturnCase(
        path,
        plan,
        first.journal_path,
        content_hash(result),
        first.journal_path.read_bytes(),
        paths,
        fake,
    )


def run_return(
    case: ReturnCase, *, max_observations: int = 12, timeout_s: float = 8.0
) -> dict[str, object]:
    """Explicitly consume the one remaining authorized source load."""
    return execute_remaining_return(
        case.path,
        case.previous_path,
        case.reconciliation_paths,
        journal_root=case.path.parent / "returns",
        confirm_review_hash=str(case.plan["reviewHash"]),
        confirm_previous_journal_hash=case.previous_hash,
        return_authorized=True,
        transport=case.fake,
        max_observations=max_observations,
        timeout_s=timeout_s,
        poll_interval_s=0,
    )


def test_return_consumes_only_second_call_and_preserves_initial_journal(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)
    result = run_return(case)
    assert result["state"] == "completed", result["lastError"]
    assert case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 4
    assert result["totalLoadCalls"] == 2
    assert cast(list[dict[str, object]], result["loadCalls"])[0]["sequence"] == 2
    assert case.previous_path.read_bytes() == case.previous_bytes
    assert result["sourceRestored"] is True
    for key in (
        "nativeReady",
        "hardwareGesturesQualified",
        "persistenceQualified",
        "audioQualified",
    ):
        assert result[key] is False


@pytest.mark.parametrize("authorized", [False, None, 1, "true"])
def test_remaining_return_requires_literal_authorization(
    tmp_path: Path, authorized: object
) -> None:
    case = make_return_case(tmp_path)
    with pytest.raises(QualificationRefused, match="Autorisation explicite"):
        execute_remaining_return(
            case.path,
            case.previous_path,
            case.reconciliation_paths,
            journal_root=tmp_path / "returns",
            confirm_review_hash=str(case.plan["reviewHash"]),
            confirm_previous_journal_hash=case.previous_hash,
            return_authorized=cast(bool, authorized),
            transport=case.fake,
        )
    assert case.fake.calls == [] and case.fake.reads == 0


def test_asynchronous_source_identity_with_old_chain_is_observed_until_stable(
    tmp_path: Path,
) -> None:
    case = make_return_case(tmp_path)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count == 3:
            cast(dict[str, object], state["chainProperties"])["ModuleType6"] = 0

    case.fake.mutate = mutate
    result = run_return(case)
    assert result["state"] == "completed", result["lastError"]
    assert case.fake.calls == [SOURCE_ID] and case.fake.reads == 5
    raw = json.loads((case.fake.journal_path.parent / "source-after-1.json").read_text())
    assert raw["chainProperties"]["ModuleType6"] == 0
    records = cast(list[dict[str, object]], result["observations"])
    assert str(records[2]["diagnostic"]).startswith("publication_incomplete:")
    assert records[3]["matchedSource"] is records[4]["matchedSource"] is True


def test_two_matching_observations_must_be_consecutive(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count in {3, 5}:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["rigSettings"])["Tempo"] = 90.0

    case.fake.mutate = mutate
    result = run_return(case)
    assert result["state"] == "completed" and case.fake.reads == 7
    assert case.fake.calls == [SOURCE_ID]


def test_source_content_never_settles_respects_observation_limit(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count > 2:
            cast(dict[str, object], state["chainProperties"])["Routing"] = 1

    case.fake.mutate = mutate
    result = run_return(case, max_observations=3)
    assert result["state"] == "unknown" and result["sourceRestored"] is False
    assert case.fake.calls == [SOURCE_ID] and case.fake.reads == 5
    assert result["totalLoadCalls"] == 2


def test_deadline_stops_observation_without_new_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = make_return_case(tmp_path)
    times = iter([0.0, 2.0])
    monkeypatch.setattr("fretwise.rig_research.qualification.time.monotonic", lambda: next(times))
    result = run_return(case, timeout_s=1.0)
    assert result["state"] == "unknown" and case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 2


@pytest.mark.parametrize(
    "field,value",
    [("dirty", True), ("dirty", None), ("dialogOpen", True), ("catalogHash", "e" * 64)],
)
def test_unsafe_postload_guard_stops_without_polling(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    case = make_return_case(tmp_path)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count > 2:
            state[field] = value

    case.fake.mutate = mutate
    result = run_return(case)
    assert result["state"] == "unknown" and case.fake.reads == 3
    assert case.fake.calls == [SOURCE_ID]
    assert (case.fake.journal_path.parent / "source-after-1.json").is_file()


def test_unsafe_postload_other_guid_stops_immediately(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count > 2:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["rig"])["id"] = "99999999-9999-4999-8999-999999999999"

    case.fake.mutate = mutate
    result = run_return(case)
    assert result["state"] == "unknown" and case.fake.reads == 3
    assert case.fake.calls == [SOURCE_ID]


def test_scratch_drift_since_reconciliation_refuses_remaining_call(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)
    snapshot = cast(dict[str, object], case.fake.target["snapshot"])
    cast(dict[str, object], snapshot["rig"])["programChange"] = 8
    result = run_return(case)
    assert result["state"] == "refused" and case.fake.calls == []


@pytest.mark.parametrize("which", ["journal", "reconciliation", "source_observation", "plan"])
def test_evidence_substitution_during_fresh_reads_prevents_load(tmp_path: Path, which: str) -> None:
    case = make_return_case(tmp_path)
    target = {
        "journal": case.previous_path,
        "reconciliation": case.reconciliation_paths[0],
        "source_observation": case.previous_path.parent / "source-before-1.json",
        "plan": case.path,
    }[which]

    def mutate(count: int, _state: dict[str, object]) -> None:
        if count == 2:
            target.write_bytes(target.read_bytes() + b" ")

    case.fake.mutate = mutate
    result = run_return(case)
    assert result["state"] == "refused" and case.fake.calls == []
    assert "modifiée" in str(result["lastError"])


def test_lost_return_response_is_terminal_even_with_other_journal_root(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)
    case.fake.fail_load = 1
    result = run_return(case)
    assert result["state"] == "unknown" and case.fake.calls == [SOURCE_ID]
    reads = case.fake.reads
    with pytest.raises(QualificationRefused, match="déjà réservé"):
        execute_remaining_return(
            case.path,
            case.previous_path,
            case.reconciliation_paths,
            journal_root=tmp_path / "another-root",
            confirm_review_hash=str(case.plan["reviewHash"]),
            confirm_previous_journal_hash=case.previous_hash,
            return_authorized=True,
            transport=case.fake,
        )
    assert case.fake.calls == [SOURCE_ID] and case.fake.reads == reads
    assert case.previous_path.read_bytes() == case.previous_bytes


def test_original_with_second_attempt_cannot_authorize_third_call(tmp_path: Path) -> None:
    case = make_return_case(tmp_path)
    original = json.loads(case.previous_path.read_text())
    second = deepcopy(original["loadCalls"][0])
    second.update(sequence=2, arguments=[SOURCE_ID, ""])
    original["loadCalls"].append(second)
    case.previous_path.write_text(json.dumps(original), encoding="utf-8")
    case.previous_hash = content_hash(original)
    with pytest.raises(QualificationRefused, match="Une seule tentative"):
        run_return(case)
    assert case.fake.calls == [] and case.fake.reads == 0
