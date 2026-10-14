"""Independent fake-only checks for the remaining, previously approved return load."""

from __future__ import annotations

import json
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event
from typing import cast

import pytest

from fretwise.rig_research import qualification
from fretwise.rig_research.qualification import QualificationRefused
from fretwise.rig_research.resources import content_hash
from tests.test_rig_qualification import (
    SOURCE_ID,
    TARGET_ID,
    TARGET_NAME,
    fake_for,
    make_plan,
    make_state,
    run_plan,
)


@dataclass
class ReturnTransport:
    """Expose reads and one GUID selection, asserting write-ahead evidence first."""

    journal_path: Path
    previous_path: Path
    previous_bytes: bytes
    current: str = TARGET_ID
    calls: list[str] = field(default_factory=list)
    reads: int = 0
    mutate: Callable[[int, dict[str, object]], None] | None = None
    fail_load: BaseException | None = None

    def read_state(self) -> dict[str, object]:
        """Return a detached observation or inject a specific offline fault."""
        self.reads += 1
        state = make_state() if self.current == SOURCE_ID else make_state(TARGET_ID, TARGET_NAME)
        if self.mutate:
            self.mutate(self.reads, state)
        return state

    def load_rig(self, rig_id: str) -> None:
        """Assert the return was journaled durably before its single simulated effect."""
        stored = json.loads(self.journal_path.read_bytes())
        assert stored["state"] == "unknown"
        assert stored["pending"]["sequence"] == 2
        assert stored["pending"]["arguments"] == [SOURCE_ID, ""]
        assert stored["totalLoadCalls"] == 2
        assert len(stored["previousLoadCalls"]) == 1
        assert len(stored["loadCalls"]) == 1
        assert self.previous_path.read_bytes() == self.previous_bytes
        assert rig_id == SOURCE_ID and self.calls == []
        self.calls.append(rig_id)
        self.current = rig_id
        if self.fail_load:
            raise self.fail_load


@dataclass
class ReturnCase:
    """Hold an interrupted outbound attempt and independent passive reconciliation."""

    path: Path
    plan: dict[str, object]
    previous_path: Path
    previous: dict[str, object]
    reconciliation: tuple[Path, Path]
    fake: ReturnTransport


def make_case(tmp_path: Path) -> ReturnCase:
    """Create only synthetic files and an initial uncertain, single outbound load."""
    path, plan = make_plan(tmp_path)
    outbound = fake_for(tmp_path, plan)

    def fail_second_scratch(count: int, state: dict[str, object]) -> None:
        if count == 4:
            raise TimeoutError("Synthetic transition between snapshot and chain")

    outbound.mutate = fail_second_scratch
    previous = run_plan(path, plan, outbound)
    assert previous["state"] == "unknown" and outbound.calls == [TARGET_ID]
    reconciliation = (tmp_path / "reconciliation-1.json", tmp_path / "reconciliation-2.json")
    for file in reconciliation:
        file.write_text(json.dumps(make_state(TARGET_ID, TARGET_NAME)), encoding="utf-8")
    previous_path = outbound.journal_path
    fake = ReturnTransport(
        tmp_path / "returns" / f"{plan['reviewHash']}-return" / "journal.json",
        previous_path,
        previous_path.read_bytes(),
    )
    return ReturnCase(path, plan, previous_path, previous, reconciliation, fake)


def run_return(case: ReturnCase, **overrides: object) -> dict[str, object]:
    """Invoke the remaining-return entry point with explicit synthetic consent."""
    kwargs: dict[str, object] = {
        "journal_root": case.path.parent / "returns",
        "confirm_review_hash": case.plan["reviewHash"],
        "confirm_previous_journal_hash": content_hash(case.previous),
        "return_authorized": True,
        "transport": case.fake,
        "max_observations": 6,
        "poll_interval_s": 0,
    }
    kwargs.update(overrides)
    return qualification.execute_remaining_return(
        case.path, case.previous_path, case.reconciliation, **kwargs,
    )


def test_remaining_return_performs_only_global_call_two_and_preserves_old_evidence(
    tmp_path: Path,
) -> None:
    case = make_case(tmp_path)
    old_files = {file: file.read_bytes() for file in case.previous_path.parent.iterdir()}
    result = run_return(case)
    assert result["state"] == "completed", result["lastError"]
    assert case.fake.calls == [SOURCE_ID]
    assert result["totalLoadCalls"] == 2
    assert result["sourceRestored"] is True and result["pending"] is None
    assert [row["sequence"] for row in result["loadCalls"]] == [2]
    for flag in (
        "nativeReady", "hardwareGesturesQualified", "persistenceQualified", "audioQualified",
    ):
        assert result[flag] is False
    assert all(path.read_bytes() == original for path, original in old_files.items())


@pytest.mark.parametrize("consent", [False, None, 0, 1, "true"])
def test_remaining_return_requires_explicit_true_consent(tmp_path: Path, consent: object) -> None:
    case = make_case(tmp_path)
    with pytest.raises(QualificationRefused):
        run_return(case, return_authorized=consent)
    assert case.fake.reads == 0 and case.fake.calls == []


@pytest.mark.parametrize(
    "fault",
    ["state", "call_target", "call_method", "call_sequence", "second_call", "pending",
     "saved", "restored", "qualified", "embedded_plan", "unknown_field"],
)
def test_forged_previous_journal_cannot_authorize_return_even_with_confirmed_hash(
    tmp_path: Path, fault: str,
) -> None:
    case = make_case(tmp_path)
    prior = case.previous
    calls = cast(list[dict[str, object]], prior["loadCalls"])
    if fault == "state":
        prior["state"] = "completed"
    elif fault == "call_target":
        calls[0]["arguments"] = [SOURCE_ID, ""]
    elif fault == "call_method":
        calls[0]["method"] = "saveRig"
    elif fault == "call_sequence":
        calls[0]["sequence"] = True
    elif fault == "second_call":
        calls.append({**calls[0], "sequence": 2, "arguments": [SOURCE_ID, ""]})
    elif fault == "pending":
        prior["pending"] = None
    elif fault == "saved":
        prior["sourceSavedConfirmed"] = 1
    elif fault == "restored":
        prior["sourceRestored"] = True
    elif fault == "qualified":
        prior["nativeReady"] = True
    elif fault == "embedded_plan":
        cast(dict[str, object], prior["plan"])["summary"] = "Changed"
    else:
        prior["retryAllowed"] = True
    case.previous_path.write_text(json.dumps(prior), encoding="utf-8")
    with pytest.raises(QualificationRefused):
        run_return(case)
    assert case.fake.reads == 0 and case.fake.calls == []


def test_return_does_not_bypass_original_stop_for_edited_scratch_with_dirty_false(
    tmp_path: Path,
) -> None:
    path, plan = make_plan(tmp_path)
    outbound = fake_for(tmp_path, plan)

    def change_scratch(count: int, state: dict[str, object]) -> None:
        if count >= 5:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["blocks"])["Amp"] = {"On": True, "Gain": 0.9}

    outbound.mutate = change_scratch
    previous = run_plan(path, plan, outbound)
    assert previous["state"] == "unknown" and previous["scratchObserved"] is True
    assert previous["pending"] is None and outbound.calls == [TARGET_ID]
    reconciliation = (tmp_path / "changed-scratch-1.json", tmp_path / "changed-scratch-2.json")
    scratch = make_state(TARGET_ID, TARGET_NAME)
    change_scratch(5, scratch)
    for file in reconciliation:
        file.write_text(json.dumps(scratch), encoding="utf-8")
    fake = ReturnTransport(
        tmp_path / "returns" / f"{plan['reviewHash']}-return" / "journal.json",
        outbound.journal_path,
        outbound.journal_path.read_bytes(),
    )

    def same_changed_scratch(count: int, state: dict[str, object]) -> None:
        if count <= 2:
            state.clear()
            state.update(deepcopy(scratch))

    fake.mutate = same_changed_scratch
    case = ReturnCase(path, plan, outbound.journal_path, previous, reconciliation, fake)
    with pytest.raises(QualificationRefused):
        run_return(case)
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize("field", ["confirm_review_hash", "confirm_previous_journal_hash"])
def test_confirmation_for_different_plan_or_journal_blocks_transport(
    tmp_path: Path, field: str,
) -> None:
    case = make_case(tmp_path)
    with pytest.raises(QualificationRefused):
        run_return(case, **{field: "f" * 64})
    assert case.fake.reads == 0 and case.fake.calls == []


@pytest.mark.parametrize("target", ["source_snapshot", "initial_marker", "same_reconciliation"])
def test_unbound_local_evidence_refuses_before_any_fresh_read(tmp_path: Path, target: str) -> None:
    case = make_case(tmp_path)
    if target == "source_snapshot":
        file = case.previous_path.parent / "source-before-1.json"
        state = json.loads(file.read_bytes())
        state["snapshot"]["blocks"]["Amp"]["Gain"] = 0.9
        file.write_text(json.dumps(state), encoding="utf-8")
    elif target == "initial_marker":
        marker = tmp_path / f".load-only-{case.plan['reviewHash']}.started.json"
        value = json.loads(marker.read_bytes())
        value["journalDirectory"] = str(tmp_path / "different")
        marker.write_text(json.dumps(value), encoding="utf-8")
    else:
        case.reconciliation = (case.reconciliation[0], case.reconciliation[0])
    with pytest.raises(QualificationRefused):
        run_return(case)
    assert case.fake.reads == 0 and case.fake.calls == []


@pytest.mark.parametrize("fault", ["one_source", "divergent_gain", "dirty", "dialog", "raw_chain"])
def test_bad_passive_reconciliation_blocks_all_transport_access(tmp_path: Path, fault: str) -> None:
    case = make_case(tmp_path)
    state = make_state(TARGET_ID, TARGET_NAME)
    snapshot = cast(dict[str, object], state["snapshot"])
    if fault == "one_source":
        state = make_state()
    elif fault == "divergent_gain":
        cast(dict[str, object], snapshot["blocks"])["Amp"] = {"Gain": 0.9, "On": True}
    elif fault == "dirty":
        state["dirty"] = True
    elif fault == "dialog":
        state["dialogOpen"] = None
    else:
        cast(dict[str, object], state["chainProperties"])["ModuleType6"] = 0
    case.reconciliation[1].write_text(json.dumps(state), encoding="utf-8")
    with pytest.raises(QualificationRefused):
        run_return(case)
    assert case.fake.reads == 0 and case.fake.calls == []


@pytest.mark.parametrize("fault", ["gain", "assignment", "routing", "program_change"])
def test_stable_fresh_scratch_change_with_dirty_false_blocks_remaining_return(
    tmp_path: Path, fault: str,
) -> None:
    case = make_case(tmp_path)

    def change(count: int, state: dict[str, object]) -> None:
        snapshot = cast(dict[str, object], state["snapshot"])
        if fault == "gain":
            cast(dict[str, object], snapshot["blocks"])["Amp"] = {"Gain": 0.9, "On": True}
        elif fault == "assignment":
            cast(dict[str, object], snapshot["footswitch"])["ModeNew1"] = 2
        elif fault == "program_change":
            cast(dict[str, object], snapshot["rig"])["programChange"] = 100
        else:
            cast(dict[str, object], state["chainProperties"])["Routing"] = 1

    case.fake.mutate = change
    result = run_return(case)
    assert result["state"] == "refused" and case.fake.calls == []
    assert result["sourceRestored"] is False


@pytest.mark.parametrize(
    "fault", ["dirty", "dialog", "other_rig", "firmware", "catalog", "library"],
)
def test_guard_failure_after_return_effect_stops_without_polling_through_it(
    tmp_path: Path, fault: str,
) -> None:
    case = make_case(tmp_path)

    def change(count: int, state: dict[str, object]) -> None:
        if count <= 2:
            return
        snapshot = cast(dict[str, object], state["snapshot"])
        if fault == "dirty":
            state["dirty"] = True
        elif fault == "dialog":
            state["dialogOpen"] = None
        elif fault == "other_rig":
            cast(dict[str, object], snapshot["rig"])["id"] = "10000000-0000-4000-8000-000000000001"
        elif fault == "firmware":
            cast(dict[str, object], snapshot["device"])["appVersion"] = "different"
        elif fault == "catalog":
            state["catalogHash"] = "f" * 64
        else:
            cast(list[dict[str, object]], state["library"])[0]["name"] = "Changed source"

    case.fake.mutate = change
    result = run_return(case)
    assert result["state"] == "unknown" and case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 3
    assert result["sourceRestored"] is False


@pytest.mark.parametrize("error", [TimeoutError("Synthetic lost response"), KeyboardInterrupt()])
def test_uncertain_return_cannot_replay_even_under_another_journal_root(
    tmp_path: Path, error: BaseException,
) -> None:
    case = make_case(tmp_path)
    case.fake.fail_load = error
    if isinstance(error, KeyboardInterrupt):
        with pytest.raises(KeyboardInterrupt):
            run_return(case)
    else:
        result = run_return(case)
        assert result["state"] == "unknown"
    journal = json.loads(case.fake.journal_path.read_bytes())
    assert journal["state"] == "unknown" and journal["pending"]["sequence"] == 2
    reads = case.fake.reads
    with pytest.raises(QualificationRefused):
        run_return(case, journal_root=tmp_path / "alternate-return")
    assert case.fake.calls == [SOURCE_ID] and case.fake.reads == reads
    assert case.previous_path.read_bytes() == case.fake.previous_bytes


@pytest.mark.parametrize("target", ["previous_journal", "source_snapshot", "reconciliation"])
def test_evidence_substitution_during_fresh_observation_blocks_return(
    tmp_path: Path, target: str,
) -> None:
    case = make_case(tmp_path)

    def replace_evidence(count: int, state: dict[str, object]) -> None:
        if count != 2:
            return
        if target == "previous_journal":
            document = deepcopy(case.previous)
            document["lastError"] = "Substituted while observing"
            case.previous_path.write_text(json.dumps(document), encoding="utf-8")
        elif target == "source_snapshot":
            file = case.previous_path.parent / "source-before-1.json"
            source = json.loads(file.read_bytes())
            source["snapshot"]["blocks"]["Amp"]["Gain"] = 0.9
            file.write_text(json.dumps(source), encoding="utf-8")
        else:
            scratch = make_state(TARGET_ID, TARGET_NAME)
            cast(dict[str, object], scratch["chainProperties"])["Routing"] = 1
            case.reconciliation[0].write_text(json.dumps(scratch), encoding="utf-8")

    case.fake.mutate = replace_evidence
    result = run_return(case)
    assert result["state"] == "refused" and case.fake.calls == []
    assert result["sourceRestored"] is False


def test_return_publication_may_settle_through_read_only_samples_before_exact_match(
    tmp_path: Path,
) -> None:
    case = make_case(tmp_path)

    def transitional(count: int, state: dict[str, object]) -> None:
        if count == 3:
            # Source identity is published before chain contents finish transitioning.
            cast(dict[str, object], state["chainProperties"])["ModuleType6"] = 0
        elif count == 4:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["blocks"])["Amp"] = {"On": True, "Gain": 0.9}

    case.fake.mutate = transitional
    result = run_return(case)
    assert result["state"] == "completed" and case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 6
    observations = cast(list[dict[str, object]], result["observations"])
    failed = observations[2]
    assert str(failed["diagnostic"]).startswith("publication_incomplete:")
    raw = json.loads((case.fake.journal_path.parent / str(failed["file"])).read_bytes())
    assert raw["chainProperties"]["ModuleType6"] == 0
    assert content_hash(raw) == failed["hash"]
    assert [row["matchedSource"] for row in observations[2:]] == [False, False, True, True]


def test_scratch_identity_may_remain_transiently_but_never_counts_as_restoration(
    tmp_path: Path,
) -> None:
    case = make_case(tmp_path)

    def lagging_identity(count: int, state: dict[str, object]) -> None:
        if count in (3, 4):
            state.clear()
            state.update(make_state(TARGET_ID, TARGET_NAME))

    case.fake.mutate = lagging_identity
    result = run_return(case)
    assert result["state"] == "completed" and case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 6
    observations = cast(list[dict[str, object]], result["observations"])
    assert [row["matchedSource"] for row in observations[2:]] == [False, False, True, True]


def test_scratch_forever_exhausts_budget_and_keeps_restoration_unknown(tmp_path: Path) -> None:
    case = make_case(tmp_path)

    def scratch_only(count: int, state: dict[str, object]) -> None:
        state.clear()
        state.update(make_state(TARGET_ID, TARGET_NAME))

    case.fake.mutate = scratch_only
    result = run_return(case, max_observations=3)
    assert result["state"] == "unknown" and result["sourceRestored"] is False
    assert case.fake.calls == [SOURCE_ID] and case.fake.reads == 5


def test_unrelated_library_addition_stops_postload_observation_immediately(tmp_path: Path) -> None:
    case = make_case(tmp_path)

    def changed_library(count: int, state: dict[str, object]) -> None:
        if count > 2:
            cast(list[dict[str, object]], state["library"]).append({
                "id": "10000000-0000-4000-8000-000000000001", "name": "Unexpected rig",
            })

    case.fake.mutate = changed_library
    result = run_return(case)
    assert result["state"] == "unknown" and case.fake.calls == [SOURCE_ID]
    assert result["sourceRestored"] is False and case.fake.reads == 3


def test_two_matching_source_samples_must_be_consecutive(tmp_path: Path) -> None:
    case = make_case(tmp_path)

    def intermittent(count: int, state: dict[str, object]) -> None:
        if count == 4:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["footswitch"])["ModeNew1"] = 2

    case.fake.mutate = intermittent
    result = run_return(case)
    assert result["state"] == "completed" and case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 6
    observations = cast(list[dict[str, object]], result["observations"])
    assert [row["matchedSource"] for row in observations[2:]] == [True, False, True, True]


def test_unsettled_source_exhausts_exact_observation_budget_without_retry(tmp_path: Path) -> None:
    case = make_case(tmp_path)

    def never_settle(count: int, state: dict[str, object]) -> None:
        if count > 2:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["blocks"])["Amp"] = {"On": True, "Gain": 0.9}

    case.fake.mutate = never_settle
    result = run_return(case, max_observations=5)
    assert result["state"] == "unknown" and case.fake.calls == [SOURCE_ID]
    assert case.fake.reads == 7
    assert result["sourceRestored"] is False and result["pending"] is not None
    assert case.previous_path.read_bytes() == case.fake.previous_bytes


@pytest.mark.parametrize("failed_read", [1, 2, 3, 4])
def test_network_failure_at_every_return_checkpoint_stops_without_extra_load(
    tmp_path: Path, failed_read: int,
) -> None:
    case = make_case(tmp_path)

    def fail(count: int, state: dict[str, object]) -> None:
        if count == failed_read:
            raise TimeoutError("Synthetic observation timeout")

    case.fake.mutate = fail
    result = run_return(case)
    assert case.fake.calls == ([] if failed_read <= 2 else [SOURCE_ID])
    assert case.fake.reads == failed_read
    assert result["state"] == ("refused" if failed_read <= 2 else "unknown")
    assert result["sourceRestored"] is False


@pytest.mark.parametrize(
    ("parameter", "value"),
    [("max_observations", True), ("max_observations", 1), ("max_observations", 41),
     ("timeout_s", 0), ("timeout_s", float("nan")), ("timeout_s", float("inf")),
     ("poll_interval_s", -0.1), ("poll_interval_s", float("nan"))],
)
def test_invalid_polling_limits_refuse_before_transport(
    tmp_path: Path, parameter: str, value: object,
) -> None:
    case = make_case(tmp_path)
    with pytest.raises(QualificationRefused):
        run_return(case, **{parameter: value})
    assert case.fake.reads == 0 and case.fake.calls == []


def test_concurrent_return_cannot_consume_authorization_twice(tmp_path: Path) -> None:
    case = make_case(tmp_path)
    entered, release = Event(), Event()

    def wait_first_read(count: int, state: dict[str, object]) -> None:
        if count == 1:
            entered.set()
            assert release.wait(10), "Synthetic test synchronization timed out"

    case.fake.mutate = wait_first_read
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(run_return, case)
        try:
            assert entered.wait(10), "First return did not reach its reserved read"
            with pytest.raises(QualificationRefused):
                run_return(case, journal_root=tmp_path / "concurrent-return")
            assert case.fake.reads == 1 and case.fake.calls == []
        finally:
            release.set()
        result = first.result(timeout=10)
    assert result["state"] == "completed" and case.fake.calls == [SOURCE_ID]


@pytest.mark.parametrize("filename", ["scratch-fresh-2.json", "source-after-1.json"])
def test_local_snapshot_write_failure_cannot_trigger_additional_mutation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, filename: str,
) -> None:
    case = make_case(tmp_path)
    original = qualification._persist

    def fail_write(path: Path, document: dict[str, object]) -> None:
        if path.name == filename:
            raise OSError("Synthetic full disk")
        original(path, document)

    monkeypatch.setattr(qualification, "_persist", fail_write)
    result = run_return(case)
    expected = [] if filename.startswith("scratch") else [SOURCE_ID]
    assert case.fake.calls == expected
    assert result["state"] == ("unknown" if expected else "refused")
    assert result["sourceRestored"] is False
