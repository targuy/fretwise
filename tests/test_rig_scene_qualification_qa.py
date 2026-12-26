"""Independent adversarial scene-trial checks; synthetic transport and consent only."""

from __future__ import annotations

import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from threading import Event
from typing import cast

import pytest

from fretwise.rig_research import scene_qualification as module
from fretwise.rig_research.resources import content_hash
from tests.test_rig_scene_qualification import (
    FakeSceneDevice,
    _advance,
    _auth,
    _d,
    _fake,
    _gestures,
    _pin,
    _plan,
    _seal,
    _start,
)


def _token(record: dict[str, object]) -> str:
    return str(_d(record["challenge"])["token"])


def _reseal_journal(path: Path, record: dict[str, object]) -> None:
    record["journalHash"] = content_hash({k: v for k, v in record.items() if k != "journalHash"})
    path.write_text(json.dumps(record), encoding="utf-8")


def _ready(tmp_path: Path) -> tuple[FakeSceneDevice, dict[str, object]]:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    record = _gestures(fake, _start(path, plan, fake))
    assert record["state"] == "awaiting_restore"
    return fake, record


def test_checkpoint_copy_cannot_continue_under_an_independent_directory(tmp_path: Path) -> None:
    fake, record = _ready(tmp_path)
    clone = tmp_path / "copied-trial"
    shutil.copytree(fake.journal.parent, clone)
    before = (fake.reads, deepcopy(fake.calls))
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(
            clone / "journal.json", checkpoint_token=_token(record), transport=fake,
        )
    assert (fake.reads, fake.calls) == before


@pytest.mark.parametrize("target", ["backup", "plan", "metadata", "editor"])
def test_evidence_change_during_guard_read_blocks_next_mutation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def mutate_after_guard() -> dict[str, object]:
        result = original()
        if fake.reads == 2:
            if target == "plan":
                path.write_bytes(path.read_bytes() + b" ")
            else:
                file = tmp_path / {
                    "backup": "source-1.json", "metadata": "amp-meta.json", "editor": "editor.js",
                }[target]
                file.write_bytes(file.read_bytes() + b" ")
        return result

    monkeypatch.setattr(fake, "read_state", mutate_after_guard)
    record = _start(path, plan, fake)
    assert record["state"] == "unknown"
    assert fake.calls == []


@pytest.mark.parametrize("fault", ["authorization", "missing_attempt", "false_observation", "kind"])
def test_rehashed_semantically_forged_journal_cannot_authorize_restoration(
    tmp_path: Path, fault: str,
) -> None:
    fake, record = _ready(tmp_path)
    events = cast(list[dict[str, object]], record["events"])
    if fault == "authorization":
        _d(record["authorization"])["experimental_scene_changes_confirmed"] = False
    elif fault == "missing_attempt":
        remove = next(i for i, row in enumerate(events) if row["kind"] == "attempt")
        events.pop(remove)
        for i, event in enumerate(events):
            event["sequence"] = i
        _d(record["counts"])["loads"] = 0
    elif fault == "false_observation":
        observation = next(
            _d(row["data"]) for row in events
            if row["kind"] == "observation" and _d(row["data"])["label"] == "human:off"
        )
        filename = fake.journal.parent / str(observation["file"])
        state = json.loads(filename.read_bytes())
        state["snapshot"]["blocks"]["Amp"]["On"] = True
        filename.write_text(json.dumps(state), encoding="utf-8")
        observation["hash"] = content_hash(state)
        observation["stableHash"] = module._stable(state)
    else:
        events.insert(0, {"sequence": 0, "kind": "bypass_all_guards", "data": {}, "at": "now"})
        for i, event in enumerate(events):
            event["sequence"] = i
    _reseal_journal(fake.journal, record)
    before = (fake.reads, deepcopy(fake.calls))
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(fake.journal, checkpoint_token=_token(record), transport=fake)
    assert (fake.reads, fake.calls) == before


def test_declared_residual_scene_delta_cannot_be_cleaned_implicitly_by_reload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    _d(plan["derived"])["gesture_off"] = [{
        "scope": "footswitch", "property": "LastScene", "before": -1, "after": 1,
        "basis": "hypothesis",
    }]
    _seal(path, plan)
    fake = _fake(tmp_path, plan)
    original = fake.press

    def set_declared_residue(action: str) -> None:
        original(action)
        if action == "off":
            _d(_d(fake.current["snapshot"])["footswitch"])["LastScene"] = 1

    monkeypatch.setattr(fake, "press", set_declared_residue)
    errors = module.validate_scene_trial_plan(plan)
    if errors:
        assert fake.reads == 0 and fake.calls == []
        return
    record = _gestures(fake, _start(path, plan, fake))
    assert record["state"] == "awaiting_restore"
    result = module.restore_scene_trial(
        fake.journal, checkpoint_token=_token(record), transport=fake,
    )
    assert result["state"] == "unknown" and result["sourceReturned"] is False
    assert len([row for row in fake.calls if "load" in row]) == 1


@pytest.mark.parametrize("failed_read", [1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16])
def test_read_failure_stops_configuration_at_exact_checkpoint_without_compensation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failed_read: int,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def fail() -> dict[str, object]:
        result = original()
        if fake.reads == failed_read:
            raise TimeoutError("Synthetic read uncertainty")
        return result

    monkeypatch.setattr(fake, "read_state", fail)
    result = _start(path, plan, fake)
    expected_calls = (failed_read - 1) // 4 + (1 if (failed_read - 1) % 4 >= 2 else 0)
    assert result["state"] == "unknown" and len(fake.calls) == expected_calls
    assert fake.reads == failed_read
    before = deepcopy(fake.calls)
    with pytest.raises(module.SceneTrialRefused):
        module.start_scene_trial(
            path, journal_root=tmp_path / "other-root", authorization=_auth(plan), transport=fake,
        )
    assert fake.calls == before


@pytest.mark.parametrize("fault", ["gain", "routing", "effect_type", "tempo", "other_switch"])
def test_untargeted_state_drift_after_human_press_stops_further_actions(
    tmp_path: Path, fault: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    record = _advance(fake, _start(path, plan, fake), "access")
    fake.press("off")
    state = fake.current
    if fault == "gain":
        _d(_d(_d(state["snapshot"])["blocks"])["Amp"])["Gain"] = 0.9
    elif fault == "routing":
        _d(state["chainProperties"])["Routing"] = 1
    elif fault == "effect_type":
        _d(state["chainProperties"])["EffectType4"] = 3
    elif fault == "tempo":
        _d(_d(state["snapshot"])["rigSettings"])["Tempo"] = 130.0
    else:
        _d(_d(state["snapshot"])["footswitch"])["Operation10"] = "Different"
    result = module.advance_scene_trial(
        fake.journal, checkpoint_token=_token(record),
        human_observation=module.SceneHumanObservation(
            "off", "A", "left", "middle", "FW QA OFF", "FW QA ON", True, "Synthetic operator",
        ), transport=fake,
    )
    assert result["state"] == "unknown" and result["trialObservationComplete"] is False
    assert len(fake.calls) == 4
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(fake.journal, checkpoint_token=_token(record), transport=fake)
    assert len(fake.calls) == 4


def test_unknown_reconciliation_does_not_mutate_or_promote_original_journal(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    fake.fail_at = 2
    result = _start(path, plan, fake)
    assert result["state"] == "unknown"
    original_bytes = fake.journal.read_bytes()
    before_calls = deepcopy(fake.calls)
    reconciliation = module.reconcile_scene_trial(fake.journal, transport=fake)
    assert reconciliation["state"] == "unknown" and reconciliation["nativeReady"] is False
    assert reconciliation["automaticRetryAllowed"] is False
    assert fake.calls == before_calls and fake.journal.read_bytes() == original_bytes


@pytest.mark.parametrize("side", ["source", "scratch"])
def test_same_backup_file_cannot_prove_two_independent_observations(
    tmp_path: Path, side: str,
) -> None:
    path, plan = _plan(tmp_path)
    backups = cast(list[dict[str, object]], _d(plan["backups"])[side])
    backups[1] = deepcopy(backups[0])
    _seal(path, plan)
    assert module.validate_scene_trial_plan(plan)


@pytest.mark.parametrize(
    ("field", "value"),
    [("SceneNumberOfStates1", True), ("SceneState1", False),
     ("Scene1_6_Mode", False), ("ModeNew1", False)],
)
def test_scene_integer_fields_reject_boolean_even_with_resealed_backup(
    tmp_path: Path, field: str, value: object,
) -> None:
    path, plan = _plan(tmp_path)
    backups = cast(list[dict[str, object]], _d(plan["backups"])["scratch"])
    for i, pin in enumerate(backups):
        file = Path(str(pin["path"]))
        state = json.loads(file.read_bytes())
        state["snapshot"]["footswitch"][field] = value
        backups[i] = _pin(file, state)
    _seal(path, plan)
    assert module.validate_scene_trial_plan(plan)


def test_partial_footswitch_put_without_exception_still_requires_full_readback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.set_properties

    def silent_partial(target: str, values: dict[str, object]) -> None:
        if target == "/Evil/Engine/FootSwitch":
            fake._reserved({"path": target, "values": deepcopy(values)})
            _d(_d(fake.current["snapshot"])["footswitch"])["ModeNew1"] = 2
            return
        original(target, values)

    monkeypatch.setattr(fake, "set_properties", silent_partial)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == 4
    assert result["challenge"] is None and result["nativeReady"] is False


def test_process_interruption_after_mutation_leaves_uncertain_durable_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.set_properties

    def interrupt_after_effect(target: str, values: dict[str, object]) -> None:
        original(target, values)
        raise KeyboardInterrupt

    monkeypatch.setattr(fake, "set_properties", interrupt_after_effect)
    with pytest.raises(KeyboardInterrupt):
        _start(path, plan, fake)
    stored = json.loads(fake.journal.read_bytes())
    assert stored["state"] == "unknown" and stored["pending"]["step"] == "bypass_off"
    assert len(fake.calls) == 2
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(fake.journal, checkpoint_token="stale", transport=fake)
    with pytest.raises(module.SceneTrialRefused):
        module.start_scene_trial(
            path, journal_root=tmp_path / "other-root", authorization=_auth(plan), transport=fake,
        )
    assert len(fake.calls) == 2


def test_concurrent_restore_cannot_consume_checkpoint_twice(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake, record = _ready(tmp_path)
    entered, release = Event(), Event()
    original = fake.read_state
    initial_reads = fake.reads

    def blocking_read() -> dict[str, object]:
        result = original()
        if fake.reads == initial_reads + 1:
            entered.set()
            assert release.wait(10), "Synthetic synchronization timed out"
        return result

    monkeypatch.setattr(fake, "read_state", blocking_read)
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(
            module.restore_scene_trial, fake.journal,
            checkpoint_token=_token(record), transport=fake,
        )
        try:
            assert entered.wait(10), "First restore did not reach its guarded read"
            with pytest.raises(module.SceneTrialRefused):
                module.restore_scene_trial(
                    fake.journal, checkpoint_token=_token(record), transport=fake,
                )
        finally:
            release.set()
        result = first.result(timeout=10)
    assert result["state"] == "returned_verified"
    assert len(fake.calls) == 8


def test_interrupted_restore_guard_cannot_reuse_checkpoint_after_partial_capture(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake, record = _ready(tmp_path)
    original = fake.read_state
    interrupted_read = fake.reads + 2

    def crash_second_guard_read() -> dict[str, object]:
        result = original()
        if fake.reads == interrupted_read:
            raise KeyboardInterrupt
        return result

    monkeypatch.setattr(fake, "read_state", crash_second_guard_read)
    with pytest.raises(KeyboardInterrupt):
        module.restore_scene_trial(
            fake.journal, checkpoint_token=_token(record), transport=fake,
        )
    monkeypatch.setattr(fake, "read_state", original)
    before = (fake.reads, deepcopy(fake.calls))
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(
            fake.journal, checkpoint_token=_token(record), transport=fake,
        )
    assert (fake.reads, fake.calls) == before


def test_incoherent_raw_read_is_preserved_even_when_it_cannot_validate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def incoherent() -> dict[str, object]:
        state = original()
        if fake.reads == 2:
            _d(state["chainProperties"])["ModuleType6"] = 0
        return state

    monkeypatch.setattr(fake, "read_state", incoherent)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == []
    raw_documents = [
        json.loads(file.read_bytes()) for file in fake.journal.parent.glob("*.json")
        if file != fake.journal
    ]
    assert any(
        isinstance(document, dict)
        and isinstance(document.get("chainProperties"), dict)
        and document["chainProperties"].get("ModuleType6") == 0
        for document in raw_documents
    )
