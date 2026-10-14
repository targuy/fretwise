"""H12 uses independent RAM and flash; no test communicates with a device."""

from __future__ import annotations

import json
import shutil
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_finish, scene_repair, scene_witness
from fretwise.rig_research import scene_persistence as module
from tests.test_rig_scene_finish import _advance as _finish_advance
from tests.test_rig_scene_finish import _journal as _finish_journal
from tests.test_rig_scene_finish import _plan as _finish_plan
from tests.test_rig_scene_finish import _start as _finish_start
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_witness import _reader


@pytest.fixture(autouse=True)
def _no_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    for target in (module, scene_finish, scene_repair, scene_witness):
        monkeypatch.setattr(target, "SETTLE_INTERVAL_SECONDS", 0)


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    finish_path, finish_plan = _finish_plan(tmp_path)
    reader = _reader(finish_plan)
    result = _finish_start(finish_path, finish_plan, reader)
    for action in ("on", "off_again"):
        result = _finish_advance(finish_path, finish_plan, result, reader, action)
    assert result["state"] == "complete"
    destination = deepcopy(reader.current)
    selected = next(
        _d(row)
        for row in cast(list[object], destination["library"])
        if _d(row)["id"] != module._rig(destination)["id"]
    )
    module._rig(destination).update(selected)
    scene_finish._amp(destination).update(On=True, Gain=0.1)
    _d(_d(destination["snapshot"])["footswitch"])["LastScene"] = -1
    destination_paths = (tmp_path / "destination-1.json", tmp_path / "destination-2.json")
    for destination_path in destination_paths:
        _pin(destination_path, destination)
    methods_path = tmp_path / "rigs-meta.json"
    _pin(
        methods_path,
        {"x-methods": deepcopy(module.METHODS), "properties": {"dirty": {"type": "boolean"}}},
    )
    plan = module.prepare_scene_persistence_plan(
        parent_finish_journal=_finish_journal(finish_path, finish_plan),
        destination_backup=destination_paths,
        method_metadata=methods_path,
    )
    path = tmp_path / "persistence-plan.json"
    _seal(path, plan)
    return path, plan


def _journal(path: Path, plan: dict[str, object]) -> Path:
    return path.parent / "persistence-journals" / str(plan["reviewHash"]) / "journal.json"


def _authorize(plan: dict[str, object], **changes: object) -> module.ScenePersistenceAuthorization:
    values: dict[str, object] = {
        "review_hash": plan["reviewHash"],
        "scope": "scene_save_reload",
        "save_scratch_confirmed": True,
        "two_loads_confirmed": True,
        "operator": "Synthetic operator",
    }
    values.update(changes)
    return module.ScenePersistenceAuthorization(**values)  # type: ignore[arg-type]


@dataclass
class FlashDevice:
    """Native calls emulate storage separately from the loaded, previously modified RAM."""

    current: dict[str, object]
    destination: dict[str, object]
    stored_scratch: dict[str, object]
    journal: Path
    mode: str = "fixture"
    calls: list[dict[str, object]] = field(default_factory=list)
    reads: int = 0
    fail_after: int | None = None
    fail_before: int | None = None
    bad_reply: object = True
    bad_reply_at: int | None = None
    fail_read: int | None = None
    save_does_nothing: bool = False
    reset_indicators: bool = False
    transient_reads: int = 0
    transient_remaining: int = 0

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        if self.reads == self.fail_read:
            raise TimeoutError("Private failure details")
        result = deepcopy(self.current)
        _d(result["snapshot"])["cpuPercent"] = float(self.reads % 100)
        if self.transient_remaining:
            self.transient_remaining -= 1
            _d(result["chainProperties"])["ModuleType6"] = 0
        return result

    def invoke_operation(self, operation: dict[str, object]) -> object:
        journal = json.loads(self.journal.read_bytes())
        assert journal["state"] == "unknown"
        assert journal["pending"] == {"index": len(self.calls), "operation": operation}
        assert journal["save"] + journal["loads"] == len(self.calls) + 1
        self.calls.append(deepcopy(operation))
        if len(self.calls) == self.fail_before:
            raise OSError("Disconnected before dispatch")
        if operation["method"] == "saveRig":
            assert operation["arguments"] == []
            if not self.save_does_nothing:
                self.stored_scratch = deepcopy(self.current)
        else:
            assert operation["method"] == "loadRigConfirm"
            rig_id, empty = cast(list[object], operation["arguments"])
            assert empty == ""
            assert rig_id in {
                module._rig(self.destination)["id"],
                module._rig(self.stored_scratch)["id"],
            }
            self.current = deepcopy(
                self.destination
                if rig_id == module._rig(self.destination)["id"]
                else self.stored_scratch
            )
            if self.reset_indicators:
                self.current["dirty"] = len(self.calls) == 3
                fs = _d(_d(self.current["snapshot"])["footswitch"])
                fs["LastScene"] = -1
                for index in range(1, 11):
                    fs[f"SceneActive{index}"] = False
                    fs[f"FootSwitchOn{index}"] = True
            self.transient_remaining = self.transient_reads
        if len(self.calls) == self.fail_after:
            raise TimeoutError("Effect occurred but reply lost")
        return self.bad_reply if len(self.calls) == self.bad_reply_at else True


def _fake(path: Path, plan: dict[str, object]) -> FlashDevice:
    compiled = module._compile(plan)
    stored = deepcopy(compiled.scratch)
    _d(_d(stored["snapshot"])["footswitch"])["ModeNew7"] = 0
    return FlashDevice(
        deepcopy(compiled.scratch), deepcopy(compiled.destination), stored, _journal(path, plan)
    )


def _run(path: Path, plan: dict[str, object], fake: FlashDevice) -> dict[str, object]:
    return module.run_scene_persistence(
        path,
        journal_root=path.parent / "persistence-journals",
        authorization=_authorize(plan),
        transport=fake,
    )


def _with_alternate(path: Path, plan: dict[str, object]) -> dict[str, object]:
    """Pin two independently stored complete destination pairs differing only at empty slot 4."""
    destination_paths = tuple(
        Path(str(pin["path"])) for pin in cast(list[dict[str, object]], plan["destinationBackup"])
    )
    alternative_paths = (path.parent / "alternate-1.json", path.parent / "alternate-2.json")
    for primary_path, alternate_path in zip(destination_paths, alternative_paths, strict=True):
        state = json.loads(primary_path.read_bytes())
        state["chainProperties"]["EffectType4"] = 0
        _pin(primary_path, state)
        state["chainProperties"]["EffectType4"] = 3
        _pin(alternate_path, state)
    reviewed = module.prepare_scene_persistence_plan(
        parent_finish_journal=Path(str(_d(plan["parentFinishJournal"])["path"])),
        destination_backup=cast(tuple[Path, Path], destination_paths),
        method_metadata=Path(str(_d(plan["methodMetadata"])["path"])),
        destination_alternates=(alternative_paths,),
    )
    _seal(path, reviewed)
    return reviewed


def test_save_then_observed_departure_and_reload_proves_only_simulated_persistence(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    parent = Path(str(_d(plan["parentFinishJournal"])["path"]))
    parent_bytes = parent.read_bytes()
    result = _run(path, plan, fake)
    assert result["state"] == "complete"
    assert result["save"] == 1 and result["loads"] == 2 and result["completed"] == 3
    assert fake.calls == plan["operations"] and fake.reads == result["reads"] == 12
    assert result["simulationPersistenceVerified"] is True
    assert result["persistenceAfterReloadObserved"] is False
    assert all(
        result[key] is False
        for key in (
            "nativeReady",
            "hardwareQualified",
            "persistenceQualified",
            "audioQualified",
            "powerCycleQualified",
        )
    )
    assert all(result[key] == 0 for key in ("puts", "discard", "gestures", "compensation"))
    assert scene_finish._amp(fake.current)["On"] is False
    assert parent.read_bytes() == parent_bytes


def test_true_save_reply_without_flash_effect_cannot_prove_persistence(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.save_does_nothing = True
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and result["completed"] == 2
    assert len(fake.calls) == 3 and result["reads"] == 22
    assert result["simulationPersistenceVerified"] is False


@pytest.mark.parametrize(
    "field,value",
    [
        ("review_hash", "f" * 64),
        ("scope", "scene_finish_witness"),
        ("save_scratch_confirmed", False),
        ("two_loads_confirmed", 1),
    ],
)
def test_exact_new_save_and_both_load_consents_required_before_reads(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    with pytest.raises(ValueError):
        module.run_scene_persistence(
            path,
            journal_root=tmp_path / "journals",
            authorization=_authorize(plan, **{field: value}),
            transport=fake,
        )
    assert fake.calls == [] and fake.reads == 0


@pytest.mark.parametrize("operation", [1, 2, 3])
@pytest.mark.parametrize("failure", ["before", "after"])
def test_each_uncertain_mutation_is_terminal_without_further_actions_or_replay(
    tmp_path: Path, operation: int, failure: str
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    setattr(fake, f"fail_{failure}", operation)
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == operation
    assert result["completed"] == operation - 1
    assert _d(result["pending"])["index"] == operation - 1
    previous = (fake.reads, deepcopy(fake.calls))
    with pytest.raises(ValueError):
        _run(path, plan, fake)
    assert (fake.reads, fake.calls) == previous


@pytest.mark.parametrize("reply", [False, 1, "true", None])
@pytest.mark.parametrize("operation", [1, 2, 3])
def test_acknowledgements_are_strict_boolean_true(
    tmp_path: Path, reply: object, operation: int
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.bad_reply, fake.bad_reply_at = reply, operation
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == operation
    assert result["completed"] == operation - 1


@pytest.mark.parametrize("read", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
def test_each_read_failure_stops_with_durable_budget_without_any_retry(
    tmp_path: Path, read: int
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_read = read
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == fake.reads == read
    assert len(fake.calls) == (0 if read <= 2 else 1 if read <= 6 else 2 if read <= 10 else 3)


@pytest.mark.parametrize("fault", ["dirty", "gain", "dialog", "identity", "raw_chain", "scene"])
def test_fresh_full_guard_prevents_save_on_changed_state(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    if fault in ("dirty", "dialog"):
        fake.current["dirty" if fault == "dirty" else "dialogOpen"] = True
    elif fault == "gain":
        scene_finish._amp(fake.current)["Gain"] = 0.9
    elif fault == "identity":
        module._rig(fake.current)["id"] = "11111111-1111-4111-8111-111111111111"
    elif fault == "raw_chain":
        _d(fake.current["chainProperties"])["EffectType4"] = 3
    else:
        _d(_d(fake.current["snapshot"])["footswitch"])["ModeNew7"] = 0
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == [] and fake.reads == 2


def test_reload_transient_indicators_and_dirty_are_recorded_without_becoming_configuration(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.reset_indicators = True
    result = _run(path, plan, fake)
    assert result["state"] == "complete" and result["simulationPersistenceVerified"] is True
    assert fake.current["dirty"] is True
    deltas = [
        delta
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "capture"
        for delta in cast(list[dict[str, object]], _d(event["data"])["differences"])
    ]
    assert any(delta["path"] == "state.dirty" for delta in deltas)
    assert any(delta["path"].endswith("FootSwitchOn10") for delta in deltas)


def test_known_identity_partial_chain_publication_can_settle_with_all_raw_captures_retained(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.transient_reads = 2
    result = _run(path, plan, fake)
    assert result["state"] == "complete" and result["reads"] == 16
    assert len(list(fake.journal.parent.glob("capture-*.json"))) == 16


def test_dirty_destination_readback_never_authorizes_return_load(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.destination["dirty"] = True
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and result["save"] == result["loads"] == 1
    assert result["completed"] == 2 and len(fake.calls) == 2 and fake.reads == 10


def test_metadata_wrong_save_contract_refused_before_transport(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    metadata = Path(str(_d(plan["methodMetadata"])["path"]))
    document = json.loads(metadata.read_bytes())
    document["x-methods"]["saveRig"]["argumentsMeta"] = [{"type": "string"}]
    plan["methodMetadata"] = _pin(metadata, document)
    _seal(path, plan)
    assert module.validate_scene_persistence_plan(plan)


def test_resealed_incomplete_parent_and_copied_parent_are_refused(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    original = Path(str(_d(plan["parentFinishJournal"])["path"]))
    copy = tmp_path / "copied-parent"
    shutil.copytree(original.parent, copy)
    plan["parentFinishJournal"] = module._file_pin(copy / "journal.json")
    _seal(path, plan)
    assert module.validate_scene_persistence_plan(plan)
    parent = json.loads(original.read_bytes())
    parent["events"] = []
    parent["journalHash"] = module._seal(parent, "journalHash")
    plan["parentFinishJournal"] = _pin(original, parent)
    _seal(path, plan)
    assert module.validate_scene_persistence_plan(plan)


def test_reservation_blocks_copied_plan_and_different_journal_root(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    assert _run(path, plan, fake)["state"] == "complete"
    copy = tmp_path / "copied-plan.json"
    copy.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        module.run_scene_persistence(
            copy,
            journal_root=tmp_path / "other-journals",
            authorization=_authorize(plan),
            transport=fake,
        )
    assert len(fake.calls) == 3


@pytest.mark.parametrize("after_effect", [False, True])
def test_disk_failure_does_not_issue_next_native_effect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, after_effect: bool
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    persist = module._persist

    def fail(target: Path, record: dict[str, object]) -> None:
        if bool(fake.calls) == after_effect:
            raise OSError("Disk unavailable")
        persist(target, record)

    monkeypatch.setattr(module, "_persist", fail)
    with pytest.raises(OSError):
        _run(path, plan, fake)
    assert len(fake.calls) == int(after_effect)
    previous = len(fake.calls)
    with pytest.raises(ValueError):
        _run(path, plan, fake)
    assert len(fake.calls) == previous


def test_metadata_pin_changed_during_guard_stops_before_save(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state
    meta = Path(str(_d(plan["methodMetadata"])["path"]))

    def changed() -> dict[str, object]:
        raw = original()
        meta.write_bytes(meta.read_bytes() + b" ")
        return raw

    monkeypatch.setattr(fake, "read_state", changed)
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == [] and fake.reads == 1


def test_adapter_constructor_no_io_and_order_consumed_on_lost_response(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    compiled = module._compile(plan)
    compiled.plan["mode"] = "hardware"
    fake = _fake(path, plan)
    fake.mode = "hardware"
    monkeypatch.setattr(module, "_compile", lambda _value: compiled)
    calls: list[dict[str, object]] = []

    class Writer:
        def invoke(self, path: str, method: str, arguments: list[object]) -> object:
            calls.append({"path": path, "method": method, "arguments": arguments})
            raise TimeoutError("Uncertain effect")

    adapter = module.CoreScenePersistenceTransport(fake, Writer(), compiled.plan)
    assert fake.reads == 0 and calls == []
    assert not any(
        hasattr(adapter, name) for name in ("set_properties", "save", "load_rig", "discard")
    )
    with pytest.raises(ValueError):
        adapter.invoke_operation(compiled.operations[1])
    with pytest.raises(TimeoutError):
        adapter.invoke_operation(compiled.operations[0])
    with pytest.raises(ValueError):
        adapter.invoke_operation(compiled.operations[0])
    with pytest.raises(ValueError):
        adapter.invoke_operation(compiled.operations[1])
    assert calls == [compiled.operations[0]]


def test_observed_complete_destination_alternate_is_compared_without_ignoring_raw_chain(
    tmp_path: Path,
) -> None:
    path, initial = _plan(tmp_path)
    plan = _with_alternate(path, initial)
    fake = _fake(path, plan)
    _d(fake.destination["chainProperties"])["EffectType4"] = 3
    result = _run(path, plan, fake)
    assert result["state"] == "complete" and len(fake.calls) == 3
    observed = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "post_verified" and _d(event["data"])["index"] == 1
    ][0]
    assert observed["projectionHash"] == module._hash(
        module._project(fake.destination, after_reload=True)
    )
    assert any(
        delta["path"] == "state.chainProperties.EffectType4" and delta["after"] == 3
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "capture"
        for delta in cast(list[dict[str, object]], _d(event["data"])["differences"])
    )


def test_destination_alternate_with_any_other_configuration_difference_is_refused(
    tmp_path: Path,
) -> None:
    path, initial = _plan(tmp_path)
    plan = _with_alternate(path, initial)
    pair = cast(list[list[dict[str, object]]], plan["destinationAlternates"])[0]
    for index, pin in enumerate(pair):
        target = Path(str(pin["path"]))
        state = json.loads(target.read_bytes())
        scene_finish._amp(state)["Gain"] = 0.8
        pair[index] = _pin(target, state)
    _seal(path, plan)
    assert module.validate_scene_persistence_plan(plan)


def test_alternating_two_known_destination_states_is_not_one_stable_pair(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, initial = _plan(tmp_path)
    plan = _with_alternate(path, initial)
    fake = _fake(path, plan)
    original = fake.read_state

    def unstable() -> dict[str, object]:
        state = original()
        if len(fake.calls) == 2:
            _d(state["chainProperties"])["EffectType4"] = 3 if fake.reads % 2 else 0
        return state

    monkeypatch.setattr(fake, "read_state", unstable)
    result = _run(path, plan, fake)
    assert result["state"] == "unknown" and result["loads"] == result["save"] == 1
    assert result["completed"] == 1 and fake.reads == 18
