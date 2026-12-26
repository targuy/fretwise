"""Load-only qualification safety using synthetic plans and an in-memory instrument."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.snapshot import SNAPSHOT_SCHEMA_VERSION
from fretwise.rig_research.qualification import (
    PLAN_VERSION,
    STATE_VERSION,
    QualificationRefused,
    execute_load_only,
)
from fretwise.rig_research.resources import content_hash

SOURCE_ID = "f24f2325-51ce-4790-acfc-1d65379fa9b1"
TARGET_ID = "1ae29be3-1685-4dfd-a7c6-ab310896e55a"
SOURCE_NAME = "Synthetic source"
TARGET_NAME = "#FW - SCRATCH"
CATALOG_HASH = "c" * 64


def make_state(rig_id: str = SOURCE_ID, name: str = SOURCE_NAME) -> dict[str, object]:
    """Return a complete, synthetic observation with one occupied slot."""
    chain = [
        {
            "slot": slot,
            "moduleType": 1 if slot == 6 else 0,
            "module": "Amp" if slot == 6 else "Empty Slot",
        }
        for slot in range(1, 15)
    ]
    return {
        "schemaVersion": STATE_VERSION,
        "snapshot": {
            "schemaVersion": SNAPSHOT_SCHEMA_VERSION,
            "capturedAt": "2026-10-14T04:55:53+00:00",
            "device": {"appVersion": "5.2", "deviceName": "Synthetic Core", "product": "HV01"},
            "rig": {"id": rig_id, "name": name, "programChange": 0},
            "chain": chain,
            "blocks": {"Amp": {"On": True, "Gain": 0.3}},
            "rigSettings": {"Tempo": 120.0},
            "footswitch": {"ModeNew1": 0},
            "cpuPercent": 4.0,
            "unresolvedModules": [],
        },
        "catalogHash": CATALOG_HASH,
        "dialogOpen": False,
        "dirty": False,
        "chainProperties": {
            **{f"ModuleType{slot}": 1 if slot == 6 else 0 for slot in range(1, 15)},
            "Routing": 0,
            "Tails": False,
        },
        "library": [{"id": SOURCE_ID, "name": SOURCE_NAME}, {"id": TARGET_ID, "name": TARGET_NAME}],
    }


def seal_plan(path: Path, plan: dict[str, object]) -> str:
    """Save a synthetic review with its canonical hash after a deliberate test edit."""
    plan["reviewHash"] = content_hash(
        {key: value for key, value in plan.items() if key != "reviewHash"}
    )
    path.write_text(json.dumps(plan, ensure_ascii=False), encoding="utf-8")
    return str(plan["reviewHash"])


def make_plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    """Create a complete synthetic review and its exact local source snapshot."""
    backup = tmp_path / "backup.json"
    snapshot = cast(dict[str, object], make_state()["snapshot"])
    raw = json.dumps(snapshot, ensure_ascii=False).encode("utf-8")
    backup.write_bytes(raw)
    first: dict[str, object] = {
        "kind": "load_only",
        "httpMethod": "POST",
        "endpoint": "/api/v1/object-method/Evil/API/Rigs/loadRigConfirm",
        "transport": "CoreWriteClient.invoke",
        "path": "/Evil/API/Rigs",
        "method": "loadRigConfirm",
        "arguments": [TARGET_ID, ""],
        "payload": {"arguments": [TARGET_ID, ""]},
        "sourceProof": "Synthetic source",
    }
    second = {key: value for key, value in first.items() if key != "sourceProof"}
    second.update(arguments=[SOURCE_ID, ""], payload={"arguments": [SOURCE_ID, ""]})
    plan: dict[str, object] = {
        "schemaVersion": PLAN_VERSION,
        "status": "prepared-not-authorized-not-executed",
        "summary": "Two synthetic loads only",
        "device": {"firmware": "5.2", "name": "Synthetic Core", "product": "HV01"},
        "catalogHash": CATALOG_HASH,
        "sourceRig": {"id": SOURCE_ID, "name": SOURCE_NAME},
        "targetRig": {"id": TARGET_ID, "name": TARGET_NAME},
        "currentBackup": {
            "path": str(backup),
            "capturedAt": snapshot["capturedAt"],
            "fileSha256": hashlib.sha256(raw).hexdigest(),
            "documentSha256": content_hash(snapshot),
            "doubleReadCoherent": True,
            "observableStateComplete": True,
            "nativeRestoreQualified": False,
        },
        "observedGuards": {
            "dirty": False,
            "dirtyMeta": {"type": "boolean"},
            "dialogOpen": False,
            "loadedIdMatchesSource": True,
            "unsavedStateFullyKnown": False,
        },
        "risk": {
            "sourceSavedContentsProven": False,
            "reason": "Dirty incomplete",
            "source": "Synthetic documentation",
            "requiredBeforeLoad": "Human confirmation",
        },
        "authorizationScope": {
            "maxLoadRigCalls": 2,
            "parameterWrites": 0,
            "saveCalls": 0,
            "discardCalls": 0,
            "createDeleteCalls": 0,
            "presetMutationCalls": 0,
            "midiMessages": 0,
            "allowedMethod": {"path": "/Evil/API/Rigs", "method": "loadRigConfirm"},
        },
        "preconditions": ["Human saved source", "Library has both exact identities"],
        "steps": [
            first,
            {"kind": "read_only", "assert": "Scratch", "action": "Capture"},
            second,
            {"kind": "read_only", "assert": "Source", "action": "Compare"},
        ],
        "onUncertainResponse": "Stop without replay",
        "qualificationAfterThisProcedure": {
            "scratchContentObserved": "Only if captured",
            "nativeReady": False,
            "sceneGestures": "unknown",
            "persistence": "unknown",
            "audio": "unknown",
            "reason": "Two loads do not qualify scenes",
        },
        "methodMetadata": {
            "argumentsMeta": [{"type": "string"}, {"type": "string"}],
            "resultMeta": {"type": "boolean"},
        },
    }
    path = tmp_path / "plan.json"
    seal_plan(path, plan)
    return path, plan


@dataclass
class FakeTransport:
    """In-memory rig selection; assert journal durability before acknowledging any load."""

    source: dict[str, object]
    target: dict[str, object]
    journal_path: Path
    fail_load: int | None = None
    mutate: Callable[[int, dict[str, object]], None] | None = None
    current: str = SOURCE_ID
    calls: list[str] = field(default_factory=list)
    reads: int = 0

    def read_state(self) -> dict[str, object]:
        """Copy state and optionally inject an independently timed observation fault."""
        self.reads += 1
        state = deepcopy(self.source if self.current == SOURCE_ID else self.target)
        if self.mutate:
            self.mutate(self.reads, state)
        return state

    def load_rig(self, rig_id: str) -> None:
        """Emulate only selection, including an optional lost response after the effect."""
        journal = json.loads(self.journal_path.read_text(encoding="utf-8"))
        assert journal["state"] == "unknown"
        assert journal["pending"]["arguments"] == [rig_id, ""]
        assert len(journal["loadCalls"]) == len(self.calls) + 1
        self.calls.append(rig_id)
        self.current = rig_id
        if len(self.calls) == self.fail_load:
            raise TimeoutError("Response lost after possible effect")


def fake_for(tmp_path: Path, plan: dict[str, object]) -> FakeTransport:
    """Create an adapter tied to this review's default test journal directory."""
    return FakeTransport(
        make_state(),
        make_state(TARGET_ID, TARGET_NAME),
        tmp_path / "journal" / str(plan["reviewHash"]) / "journal.json",
    )


def run_plan(path: Path, plan: dict[str, object], fake: FakeTransport) -> dict[str, object]:
    """Execute with the synthetic consent and the fake transport only."""
    return execute_load_only(
        path,
        journal_root=path.parent / "journal",
        confirm_review_hash=str(plan["reviewHash"]),
        source_saved_confirmed=True,
        transport=fake,
    )


def test_round_trip_records_two_exact_calls_and_never_qualifies_performance(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    result = run_plan(path, plan, fake)
    assert result["state"] == "completed", result["lastError"]
    assert fake.calls == [TARGET_ID, SOURCE_ID]
    assert fake.reads == 8
    assert result["sourceRestored"] is True
    assert result["scratchObserved"] is True
    assert result["pending"] is None
    for key in (
        "nativeReady",
        "hardwareGesturesQualified",
        "persistenceQualified",
        "audioQualified",
    ):
        assert result[key] is False
    assert json.loads(fake.journal_path.read_text(encoding="utf-8")) == result
    assert len(list(fake.journal_path.parent.glob("*-*.json"))) == 8


@pytest.mark.parametrize("saved", [False, None, 1])
def test_saved_confirmation_requires_explicit_true(tmp_path: Path, saved: object) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    with pytest.raises(QualificationRefused, match="Confirmation humaine"):
        execute_load_only(
            path,
            journal_root=tmp_path / "journal",
            confirm_review_hash=str(plan["reviewHash"]),
            source_saved_confirmed=cast(bool, saved),
            transport=fake,
        )
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize(
    "fault",
    [
        "wrong_confirmation",
        "modified_plan",
        "extra_field",
        "backup_bytes",
        "extra_method",
        "same_guid",
        "wrong_target",
    ],
)
def test_review_rejection_never_contacts_transport(tmp_path: Path, fault: str) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    confirmation = str(plan["reviewHash"])
    if fault == "wrong_confirmation":
        confirmation = "0" * 64
    elif fault == "backup_bytes":
        (tmp_path / "backup.json").write_text("{}", encoding="utf-8")
    else:
        if fault in {"modified_plan", "extra_field"}:
            plan["extra"] = "ignored?"
        elif fault == "extra_method":
            cast(dict[str, object], plan["authorizationScope"])["saveCalls"] = 1
        elif fault == "same_guid":
            cast(dict[str, object], plan["targetRig"])["id"] = SOURCE_ID
        else:
            cast(dict[str, object], plan["targetRig"])["name"] = "Other scratch"
        updated = seal_plan(path, plan)
        if fault != "modified_plan":
            confirmation = updated
    with pytest.raises(ValueError):
        execute_load_only(
            path,
            journal_root=tmp_path / "journal",
            confirm_review_hash=confirmation,
            source_saved_confirmed=True,
            transport=fake,
        )
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize("failed_call", [1, 2])
def test_uncertain_response_is_terminal_without_retry_or_compensation(
    tmp_path: Path,
    failed_call: int,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    fake.fail_load = failed_call
    result = run_plan(path, plan, fake)
    assert result["state"] == "unknown"
    assert len(fake.calls) == failed_call
    assert result["sourceRestored"] is False
    assert cast(dict[str, object], result["pending"])["sequence"] == failed_call
    previous_reads = fake.reads
    with pytest.raises(QualificationRefused, match="déjà commencé"):
        run_plan(path, plan, fake)
    assert len(fake.calls) == failed_call and fake.reads == previous_reads


def test_started_directory_after_crash_is_nonreplayable(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    fake.journal_path.parent.mkdir(parents=True)
    with pytest.raises(QualificationRefused, match="déjà commencé"):
        run_plan(path, plan, fake)
    assert not fake.calls and not fake.reads


def test_other_journal_directory_cannot_replay_the_same_review(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    fake.fail_load = 1
    assert run_plan(path, plan, fake)["state"] == "unknown"
    reads = fake.reads
    with pytest.raises(QualificationRefused, match="déjà commencé"):
        execute_load_only(
            path,
            journal_root=tmp_path / "different-journal",
            confirm_review_hash=str(plan["reviewHash"]),
            source_saved_confirmed=True,
            transport=fake,
        )
    assert fake.calls == [TARGET_ID] and fake.reads == reads


@pytest.mark.parametrize(
    "field,value",
    [
        ("dirty", True),
        ("dirty", None),
        ("dialogOpen", True),
        ("dialogOpen", None),
        ("catalogHash", "b" * 64),
    ],
)
def test_unsafe_initial_guard_stops_before_first_load(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    fake.source[field] = value
    result = run_plan(path, plan, fake)
    assert result["state"] == "refused" and not fake.calls


@pytest.mark.parametrize(
    "fault", ["firmware", "gain", "missing_block", "missing_slot", "unresolved"]
)
def test_source_drift_or_incomplete_capture_stops_without_load(tmp_path: Path, fault: str) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    snap = cast(dict[str, object], fake.source["snapshot"])
    if fault == "firmware":
        cast(dict[str, object], snap["device"])["appVersion"] = "other"
    elif fault == "gain":
        cast(dict[str, object], snap["blocks"])["Amp"] = {"On": True, "Gain": 0.4}
    elif fault == "missing_block":
        snap["blocks"] = {}
    elif fault == "missing_slot":
        cast(dict[str, object], fake.source["chainProperties"]).pop("ModuleType14")
    else:
        snap["unresolvedModules"] = ["Amp"]
    result = run_plan(path, plan, fake)
    assert result["state"] == "refused" and not fake.calls


@pytest.mark.parametrize("field", ["dirty", "dialogOpen"])
def test_scratch_unsafe_stops_after_only_outbound_load(tmp_path: Path, field: str) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    fake.target[field] = True
    result = run_plan(path, plan, fake)
    assert result["state"] == "unknown"
    assert fake.calls == [TARGET_ID]


def test_stable_scratch_edit_between_observation_pairs_blocks_return(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count >= 5:
            snapshot = cast(dict[str, object], state["snapshot"])
            cast(dict[str, object], snapshot["rig"])["programChange"] = 3

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    assert result["state"] == "unknown"
    assert fake.calls == [TARGET_ID]
    assert "Scratch modifié" in str(result["lastError"])


def test_return_compares_routing_not_present_in_old_snapshot(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count >= 7:
            cast(dict[str, object], state["chainProperties"])["Routing"] = 1

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == [TARGET_ID, SOURCE_ID]
    assert result["sourceRestored"] is False


def test_cpu_and_capture_time_are_volatile_not_content_changes(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        snapshot = cast(dict[str, object], state["snapshot"])
        snapshot["cpuPercent"] = float(count)
        snapshot["capturedAt"] = f"2026-10-14T04:56:0{count}+00:00"

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    assert result["state"] == "completed", result["lastError"]


def test_initial_observation_pair_must_be_stable(tmp_path: Path) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        cast(dict[str, object], state["chainProperties"])["Routing"] = count

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    assert result["state"] == "refused" and not fake.calls


def test_journal_failure_before_call_never_invokes_transport(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def fail_fsync(_descriptor: int) -> None:
        raise OSError("Disk unavailable")

    monkeypatch.setattr("fretwise.rig_research.qualification.os.fsync", fail_fsync)
    with pytest.raises(OSError, match="Disk unavailable"):
        run_plan(path, plan, fake)
    assert not fake.calls and not fake.reads
