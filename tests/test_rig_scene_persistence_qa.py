"""Focused H12 adversarial boundaries; independent fake RAM/flash, no Core I/O."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_finish, scene_repair, scene_witness
from fretwise.rig_research import scene_persistence as module
from tests.test_rig_scene_persistence import (
    _authorize,
    _fake,
    _journal,
    _plan,
    _run,
    _with_alternate,
)
from tests.test_rig_scene_qualification import _d, _pin, _seal


@pytest.fixture(autouse=True)
def _no_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    for target in (module, scene_finish, scene_repair, scene_witness):
        monkeypatch.setattr(target, "SETTLE_INTERVAL_SECONDS", 0)


def test_every_effect_has_exact_durable_pending_and_completed_prefix(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.invoke_operation
    seen: list[int] = []

    def checked(operation: dict[str, object]) -> object:
        record = json.loads(_journal(path, plan).read_bytes())
        index = len(fake.calls)
        assert record["journalHash"] == module._seal(record, "journalHash")
        assert record["pending"] == {"index": index, "operation": operation}
        assert record["state"] == "unknown" and record["completed"] == index
        assert record["events"][-1]["kind"] == "invoke_attempt"
        assert record["events"][-1]["data"] == record["pending"]
        assert record["save"] == 1 and record["loads"] == index
        assert record["persistenceAfterReloadObserved"] is False
        seen.append(index)
        return original(operation)

    monkeypatch.setattr(fake, "invoke_operation", checked)
    result = _run(path, plan, fake)
    assert seen == [0, 1, 2] and result["state"] == "complete"
    assert result["simulationPersistenceVerified"] is True
    assert result["persistenceAfterReloadObserved"] is False


@pytest.mark.parametrize("index", [1, 2])
def test_failed_pending_write_prevents_corresponding_load_and_all_following_effects(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    index: int,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = module._persist
    failed = False

    def disk_failure(target: Path, record: dict[str, object]) -> None:
        nonlocal failed
        events = cast(list[dict[str, object]], record["events"])
        if not failed and events and events[-1]["kind"] == "invoke_attempt":
            if _d(record["pending"])["index"] == index:
                failed = True
                raise OSError("Synthetic pending write failure")
        original(target, record)

    monkeypatch.setattr(module, "_persist", disk_failure)
    result = _run(path, plan, fake)
    assert failed and result["state"] == "unknown"
    assert len(fake.calls) == index and result["completed"] == index
    assert _d(result["pending"])["index"] == index
    assert result["persistenceAfterReloadObserved"] is False
    previous = (fake.reads, deepcopy(fake.calls))
    with pytest.raises(ValueError):
        module.run_scene_persistence(
            path,
            journal_root=tmp_path / "new-root",
            authorization=_authorize(plan),
            transport=fake,
        )
    assert (fake.reads, fake.calls) == previous


def test_interruption_after_real_fake_save_keeps_pending_and_forbids_departure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.invoke_operation

    def interrupted(operation: dict[str, object]) -> object:
        original(operation)
        raise KeyboardInterrupt("Synthetic interruption after flash write")

    monkeypatch.setattr(fake, "invoke_operation", interrupted)
    with pytest.raises(KeyboardInterrupt):
        _run(path, plan, fake)
    record = json.loads(_journal(path, plan).read_bytes())
    assert record["state"] == "unknown" and record["save"] == 1 and record["loads"] == 0
    assert record["completed"] == 0 and _d(record["pending"])["index"] == 0
    assert fake.stored_scratch == fake.current
    assert not any(event["kind"] == "acknowledged" for event in record["events"])
    with pytest.raises(ValueError):
        _run(path, plan, fake)
    assert len(fake.calls) == 1


@pytest.mark.parametrize("source", ["plan", "parent", "metadata"])
def test_pin_changed_after_durable_pending_stops_before_next_effect(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    source: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    target = (
        path
        if source == "plan"
        else Path(
            str(_d(plan["parentFinishJournal" if source == "parent" else "methodMetadata"])["path"])
        )
    )
    original = module._persist
    changed = False

    def drift(output: Path, record: dict[str, object]) -> None:
        nonlocal changed
        original(output, record)
        events = cast(list[dict[str, object]], record["events"])
        if not changed and events and events[-1]["kind"] == "invoke_attempt":
            if _d(record["pending"])["index"] == 1:
                target.write_bytes(target.read_bytes() + b"\n")
                changed = True

    monkeypatch.setattr(module, "_persist", drift)
    result = _run(path, plan, fake)
    assert changed and result["state"] == "unknown"
    assert len(fake.calls) == 1 and result["completed"] == 1
    assert _d(result["pending"])["index"] == 1
    assert result["persistenceAfterReloadObserved"] is False


@pytest.mark.parametrize("field", ["dirty", "gain", "scene_assignment"])
def test_first_load_requires_fresh_exact_guard_even_after_verified_save(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    field: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def transient_guard_drift() -> dict[str, object]:
        raw = original()
        if fake.reads == 5:
            if field == "dirty":
                raw["dirty"] = True
            elif field == "gain":
                scene_finish._amp(raw)["Gain"] = 0.91
            else:
                _d(_d(raw["snapshot"])["footswitch"])["ModeNew8"] = 0
        return raw

    monkeypatch.setattr(fake, "read_state", transient_guard_drift)
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == 1
    assert result["completed"] == 1 and fake.reads == 6
    assert _d(result["failure"])["stage"] == "guard"
    assert result["simulationPersistenceVerified"] is False


def test_late_destination_pair_does_not_authorize_return_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state
    clock = [0.0]

    def slow() -> dict[str, object]:
        raw = original()
        if len(fake.calls) == 2:
            clock[0] += 4.1
        return raw

    monkeypatch.setattr(fake, "read_state", slow)
    monkeypatch.setattr(module.time, "monotonic", lambda: clock[0])
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == 2
    assert result["completed"] == 1 and fake.reads == 8
    assert _d(result["pending"])["index"] == 1
    assert module._rig(fake.current)["id"] == module._rig(fake.destination)["id"]


def test_failed_complete_record_cannot_leave_positive_persistence_flags(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = module._persist
    failed = False

    def fail_complete(target: Path, record: dict[str, object]) -> None:
        nonlocal failed
        if not failed and record["state"] == "complete":
            failed = True
            raise OSError("Synthetic final commit failure")
        original(target, record)

    monkeypatch.setattr(module, "_persist", fail_complete)
    result = _run(path, plan, fake)
    on_disk = json.loads(_journal(path, plan).read_bytes())
    assert failed and result["state"] == on_disk["state"] == "unknown"
    assert len(fake.calls) == 3 and result["completed"] == 3
    assert result["persistenceAfterReloadObserved"] is False
    assert result["simulationPersistenceVerified"] is False


def test_transport_label_cannot_promote_fixture_parent_to_hardware(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.mode = "hardware"
    with pytest.raises(ValueError):
        _run(path, plan, fake)
    assert fake.reads == 0 and fake.calls == []
    parent = Path(str(_d(plan["parentFinishJournal"])["path"]))
    assert not (parent.parent / ".scene-persistence.started.json").exists()


def test_destination_alternate_third_effect_value_is_not_admitted(tmp_path: Path) -> None:
    path, initial = _plan(tmp_path)
    plan = _with_alternate(path, initial)
    pair = cast(list[list[dict[str, object]]], plan["destinationAlternates"])[0]
    for index, pin in enumerate(pair):
        target = Path(str(pin["path"]))
        state = json.loads(target.read_bytes())
        _d(state["chainProperties"])["EffectType4"] = 2
        pair[index] = _pin(target, state)
    _seal(path, plan)
    assert module.validate_scene_persistence_plan(plan)


@pytest.mark.parametrize("fault", ["occupied", "contradictory_name"])
def test_destination_alternate_requires_empty_slot_in_both_native_and_snapshot_proofs(
    tmp_path: Path,
    fault: str,
) -> None:
    path, initial = _plan(tmp_path)
    plan = _with_alternate(path, initial)
    pairs = [cast(list[dict[str, object]], plan["destinationBackup"])]
    pairs.extend(cast(list[list[dict[str, object]]], plan["destinationAlternates"]))
    for pair in pairs:
        for index, pin in enumerate(pair):
            target = Path(str(pin["path"]))
            state = json.loads(target.read_bytes())
            snapshot = _d(state["snapshot"])
            row = next(
                row for row in cast(list[dict[str, object]], snapshot["chain"]) if row["slot"] == 4
            )
            row["module"] = "QA Occupied"
            if fault == "occupied":
                row["moduleType"] = 2
                _d(snapshot["blocks"])["QA_Occupied"] = {"On": True}
                _d(state["chainProperties"])["ModuleType4"] = 2
            module._state(
                state
            )  # Structurally valid snapshots still need the narrow empty-slot gate.
            pair[index] = _pin(target, state)
    _seal(path, plan)
    assert module.validate_scene_persistence_plan(plan)


def test_destination_alternate_never_weakens_final_scratch_configuration_match(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, initial = _plan(tmp_path)
    plan = _with_alternate(path, initial)
    fake = _fake(path, plan)
    original = fake.invoke_operation

    def different_scratch(operation: dict[str, object]) -> object:
        result = original(operation)
        if len(fake.calls) == 3:
            _d(fake.current["chainProperties"])["EffectType4"] = 3
        return result

    monkeypatch.setattr(fake, "invoke_operation", different_scratch)
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and result["completed"] == 2
    assert len(fake.calls) == 3 and fake.reads == 22
    assert result["persistenceAfterReloadObserved"] is False
    assert result["simulationPersistenceVerified"] is False
