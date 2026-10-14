"""Adversarial offline checks for the two remaining human scene observations."""

from __future__ import annotations

import json
import shutil
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_finish as module
from fretwise.rig_research import scene_repair as repair
from fretwise.rig_research import scene_witness as prior
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_repaired_witness import _existing_pin, _report
from tests.test_rig_scene_repaired_witness import _plan as _parent_plan
from tests.test_rig_scene_witness import ReadOnlyDevice, _reader
from tests.test_rig_scene_witness import _journal as _parent_journal
from tests.test_rig_scene_witness import _start as _start_parent


@pytest.fixture(autouse=True)
def _no_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    for source in (module, prior, repair):
        monkeypatch.setattr(source, "SETTLE_INTERVAL_SECONDS", 0)


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    directory = tmp_path / "parent"
    directory.mkdir()
    parent_path, parent_plan = _parent_plan(directory)
    reader = _reader(parent_plan)
    record = _start_parent(parent_path, parent_plan, reader)
    reader.current["dirty"] = False
    module._amp(reader.current)["On"] = False
    _d(_d(reader.current["snapshot"])["footswitch"]).update(LastScene=6, SceneActive7=True)
    parent = _parent_journal(parent_path, parent_plan)
    record = prior.observe_scene_witness(
        parent,
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert record["state"] == "unknown" and record["readCount"] == 3
    reconciliation = tmp_path / "reconciliation"
    reconciliation.mkdir()
    baseline = []
    for index in range(2):
        state = deepcopy(reader.current)
        _d(state["snapshot"])["capturedAt"] = f"2031-01-01T10:00:0{index + 1}+00:00"
        baseline.append(_pin(reconciliation / f"state-{index + 1}.json", state))
    plan: dict[str, object] = {
        "schemaVersion": module.PLAN_SCHEMA,
        "mode": "fixture",
        "software": module.software_hashes(),
        "parentUnknownJournal": _existing_pin(parent),
        "parentReviewHash": record["reviewHash"],
        "parentAuthorizationHash": module._hash(record["authorization"]),
        "baseline": baseline,
        "sequence": deepcopy(module.SEQUENCE),
        "envelope": deepcopy(module.ENVELOPE),
        "budgets": dict(module.BUDGETS),
        **{
            key: deepcopy(parent_plan[key])
            for key in ("verifiedRepairJournal", "metadata", "target", "access")
        },
    }
    path = tmp_path / "finish-plan.json"
    _seal(path, plan)
    return path, plan


def _auth(plan: dict[str, object], **changes: object) -> module.SceneFinishAuthorization:
    result = module.SceneFinishAuthorization(
        review_hash=str(plan["reviewHash"]),
        parent_review_hash=str(plan["parentReviewHash"]),
        scope="scene_finish_witness",
        physical_labels_confirmed=True,
        two_short_presses_confirmed=True,
        operator="Synthetic QA operator",
    )
    return replace(result, **changes)


def _start(path: Path, plan: dict[str, object], reader: ReadOnlyDevice) -> dict[str, object]:
    return module.start_scene_finish(
        path,
        journal_root=path.parent / "finish-journals",
        authorization=_auth(plan),
        reader=reader,
    )


def _journal(path: Path, plan: dict[str, object]) -> Path:
    return path.parent / "finish-journals" / str(plan["reviewHash"]) / "journal.json"


def _parent(plan: dict[str, object]) -> Path:
    return Path(str(_d(plan["parentUnknownJournal"])["path"]))


def _observe(
    path: Path,
    plan: dict[str, object],
    record: dict[str, object],
    reader: ReadOnlyDevice,
    action: str = "on",
) -> dict[str, object]:
    return module.observe_scene_finish(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report(action),
        reader=reader,
    )


def _write_record(path: Path, record: dict[str, object]) -> None:
    record["journalHash"] = module._seal(record, "journalHash")
    path.write_text(json.dumps(record, sort_keys=True), encoding="utf-8")


@pytest.mark.parametrize(
    "field,value",
    [
        ("review_hash", "0" * 64),
        ("parent_review_hash", "0" * 64),
        ("scope", "scene_human_witness"),
        ("physical_labels_confirmed", False),
        ("two_short_presses_confirmed", False),
        ("physical_labels_confirmed", 1),
        ("two_short_presses_confirmed", 1),
    ],
)
def test_exact_new_consent_required_before_read_or_reservation(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        module.start_scene_finish(
            path,
            journal_root=tmp_path / "journals",
            authorization=_auth(plan, **{field: value}),
            reader=reader,
        )
    assert reader.reads == 0
    assert not (_parent(plan).parent / ".scene-finish.started.json").exists()


@pytest.mark.parametrize(
    "field,value",
    [
        ("gestures", 0),
        ("gestures", True),
        ("nextStep", 1),
        ("readCount", 4),
        ("state", "complete"),
        ("nativeReady", True),
        ("hardwareQualified", True),
    ],
)
def test_resealed_parent_summary_cannot_replace_exact_first_off_proof(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    parent_path = _parent(plan)
    parent = json.loads(parent_path.read_bytes())
    parent[field] = value
    _write_record(parent_path, parent)
    plan["parentUnknownJournal"] = _existing_pin(parent_path)
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


@pytest.mark.parametrize("fault", ["old_off", "three_gestures", "save", "dirty_enum", "bank_b"])
def test_resealed_plan_cannot_expand_actions_or_change_access(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    if fault == "old_off":
        plan["sequence"] = [{"action": "off", "On": False}, {"action": "on", "On": True}]
    elif fault == "three_gestures":
        _d(plan["budgets"])["gestures"] = 3
    elif fault == "save":
        _d(plan["budgets"])["save"] = 1
    elif fault == "dirty_enum":
        _d(_d(plan["envelope"])["dirty"])["basis"] = "saved"
    else:
        _d(plan["access"])["bank"] = "B"
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_reconciliation_cannot_reuse_parent_capture_as_fresh_proof(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    cast(list[object], plan["baseline"])[0] = _existing_pin(
        _parent(plan).parent / "capture-02.json"
    )
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_fixture_parent_cannot_be_promoted_to_hardware(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    reader = _reader(plan)
    reader.mode = "hardware"
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


@pytest.mark.parametrize("fault", ["same_plan", "copied_plan", "changed_plan"])
def test_unique_parent_reservation_prevents_new_budget(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    reader.fail_at = 1
    assert _start(path, plan, reader)["state"] == "unknown"
    if fault == "copied_plan":
        copied = tmp_path / "copied-plan.json"
        shutil.copyfile(path, copied)
        path = copied
    elif fault == "changed_plan":
        baselines = cast(list[dict[str, object]], plan["baseline"])
        state = json.loads(Path(str(baselines[1]["path"])).read_bytes())
        _d(state["snapshot"])["capturedAt"] = "2031-01-01T10:00:03+00:00"
        baselines[1] = _pin(tmp_path / "new-reconciliation.json", state)
        _seal(path, plan)
    fresh = _reader(plan)
    with pytest.raises(ValueError):
        module.start_scene_finish(
            path,
            journal_root=tmp_path / "other-journals",
            authorization=_auth(plan),
            reader=fresh,
        )
    assert fresh.reads == 0


@pytest.mark.parametrize(
    "field,value",
    [
        ("dirty", 0),
        ("dirty", 1),
        ("dirty", None),
        ("On", 1),
        ("LastScene", True),
        ("LastScene", 0),
        ("LastScene", 8),
        ("SceneActive1", 1),
        ("FootSwitchOn10", 0),
        ("SceneActive7", "true"),
        ("SceneState7", 99),
        ("LastSceneState", 99),
        ("FootSwitchText7", "other"),
    ],
)
def test_outlier_is_captured_then_terminal_without_automatic_admission(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    module._amp(reader.current)["On"] = True
    if field == "dirty":
        reader.current[field] = value
    elif field == "On":
        module._amp(reader.current)[field] = value
    else:
        _d(_d(reader.current["snapshot"])["footswitch"])[field] = value
    result = _observe(path, plan, record, reader)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1 and reader.reads == 3
    assert (_journal(path, plan).parent / "capture-02.json").exists()
    before = reader.reads
    with pytest.raises(ValueError):
        _observe(path, plan, record, reader)
    assert reader.reads == before


def test_dirty_changes_and_other_scene_indicators_are_measured_without_save_claim(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    parent_before = _parent(plan).read_bytes()
    reader = _reader(plan)
    record = _start(path, plan, reader)
    assert record["state"] == "awaiting_on" and reader.reads == 2
    fs = _d(_d(reader.current["snapshot"])["footswitch"])
    for action, on, dirty in [("on", True, True), ("off_again", False, False)]:
        module._amp(reader.current)["On"] = on
        reader.current["dirty"] = dirty
        fs.update(LastScene=7 if on else 6, SceneActive1=on, FootSwitchOn10=not on)
        record = _observe(path, plan, record, reader, action)
    assert record["state"] == "complete" and record["gestures"] == 2 and reader.reads == 6
    assert record["challenge"] is None
    assert all(
        record[key] is False for key in ("nativeReady", "hardwareQualified", "persistenceQualified")
    )
    assert module._read(_journal(path, plan))[0] == record
    assert _parent(plan).read_bytes() == parent_before
    observed = [
        event
        for event in cast(list[dict[str, object]], record["events"])
        if event["kind"] == "observed"
    ]
    assert any(
        delta["path"] == "state.dirty"
        for event in observed
        for delta in cast(list[dict[str, object]], _d(event["data"])["deltas"])
    )
    with pytest.raises(ValueError):
        module.observe_scene_finish(
            _journal(path, plan),
            checkpoint_token="no third gesture",
            human_report=_report("on"),
            reader=reader,
        )
    assert reader.reads == 6


def test_interrupted_read_consumes_human_report_and_checkpoint_forever(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)

    def interrupted(_reader: ReadOnlyDevice) -> dict[str, object]:
        raise KeyboardInterrupt("Synthetic interruption after human report")

    monkeypatch.setattr(ReadOnlyDevice, "read_state", interrupted)
    with pytest.raises(KeyboardInterrupt):
        _observe(path, plan, record, reader)
    terminal = json.loads(_journal(path, plan).read_bytes())
    assert terminal["state"] == "unknown" and terminal["gestures"] == 1
    assert terminal["readCount"] == 3 and terminal["challenge"] is None
    with pytest.raises(ValueError):
        _observe(path, plan, record, reader)


def test_pinned_parent_drift_during_read_blocks_next_challenge(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = ReadOnlyDevice.read_state

    def drifting(device: ReadOnlyDevice) -> dict[str, object]:
        result = original(device)
        _parent(plan).write_bytes(_parent(plan).read_bytes() + b"\n")
        return result

    monkeypatch.setattr(ReadOnlyDevice, "read_state", drifting)
    module._amp(reader.current)["On"] = True
    result = _observe(path, plan, record, reader)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1 and reader.reads == 3
    assert (_journal(path, plan).parent / "capture-02.json").exists()


def test_alternating_allowed_states_exhaust_exact_read_budget_without_second_gesture(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = ReadOnlyDevice.read_state

    def alternating(device: ReadOnlyDevice) -> dict[str, object]:
        result = original(device)
        module._amp(result)["On"] = True
        result["dirty"] = bool(device.reads % 2)
        return result

    monkeypatch.setattr(ReadOnlyDevice, "read_state", alternating)
    result = _observe(path, plan, record, reader)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1 and result["readCount"] == 14 and reader.reads == 14
    assert len(list(_journal(path, plan).parent.glob("capture-*.json"))) == 14


@pytest.mark.parametrize("field", ["nativeReady", "hardwareQualified", "persistenceQualified"])
def test_resealed_read_only_journal_cannot_claim_qualification(tmp_path: Path, field: str) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    record[field] = True
    _write_record(_journal(path, plan), record)
    with pytest.raises(ValueError):
        _observe(path, plan, record, reader)
    assert reader.reads == 2


@pytest.mark.parametrize("fail_at", [2, 4])
def test_one_fresh_capture_is_insufficient_for_initial_or_after_press(
    tmp_path: Path,
    fail_at: int,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    reader.fail_at = fail_at
    result = _start(path, plan, reader)
    if fail_at == 4:
        module._amp(reader.current)["On"] = True
        result = _observe(path, plan, result, reader)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["readCount"] == fail_at
    assert result["gestures"] == (0 if fail_at == 2 else 1)


@pytest.mark.parametrize("action", ["off", "off_again"])
def test_initial_off_cannot_be_replayed_or_last_off_skipped_ahead(
    tmp_path: Path,
    action: str,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    with pytest.raises(ValueError):
        _observe(path, plan, record, reader, action)
    assert reader.reads == 2
    assert json.loads(_journal(path, plan).read_bytes())["gestures"] == 0


def test_concurrent_same_checkpoint_cannot_consume_two_reports(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    module._amp(reader.current)["On"] = True
    original = ReadOnlyDevice.read_state
    rejected: list[bool] = []

    def concurrent(device: ReadOnlyDevice) -> dict[str, object]:
        with pytest.raises(ValueError):
            _observe(path, plan, record, reader)
        rejected.append(True)
        return original(device)

    monkeypatch.setattr(ReadOnlyDevice, "read_state", concurrent)
    result = _observe(path, plan, record, reader)
    assert rejected == [True, True]
    assert result["state"] == "awaiting_off_again" and result["gestures"] == 1
    assert reader.reads == 4
    with pytest.raises(ValueError):
        _observe(path, plan, record, reader)
    assert reader.reads == 4


def test_successful_second_read_after_deadline_is_not_accepted(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    module._amp(reader.current)["On"] = True
    original = ReadOnlyDevice.read_state
    clock = [0.0]

    def slow(device: ReadOnlyDevice) -> dict[str, object]:
        result = original(device)
        clock[0] += 4.1
        return result

    monkeypatch.setattr(ReadOnlyDevice, "read_state", slow)
    monkeypatch.setattr(module.time, "monotonic", lambda: clock[0])
    result = _observe(path, plan, record, reader)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert reader.reads == 4 and result["gestures"] == 1


@pytest.mark.parametrize("field", ["journalDirectory", "planPath", "authorization"])
def test_resealed_marker_cannot_relocate_or_change_consent(tmp_path: Path, field: str) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    marker_path = _parent(plan).parent / ".scene-finish.started.json"
    marker = json.loads(marker_path.read_bytes())
    if field == "authorization":
        marker[field]["scope"] = "scene_human_witness"
    else:
        marker[field] = str(tmp_path / "other-location")
    marker["reservationHash"] = module._seal(marker, "reservationHash")
    marker_path.write_text(json.dumps(marker), encoding="utf-8")
    with pytest.raises(ValueError):
        _observe(path, plan, record, reader)
    assert reader.reads == 2


def test_copied_journal_cannot_continue_in_other_directory(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    copied = tmp_path / "copied-campaign"
    shutil.copytree(_journal(path, plan).parent, copied)
    with pytest.raises(ValueError):
        module.observe_scene_finish(
            copied / "journal.json",
            checkpoint_token=str(_d(record["challenge"])["token"]),
            human_report=_report("on"),
            reader=reader,
        )
    assert reader.reads == 2


@pytest.mark.parametrize("fault", ["same_path", "same_time", "reverse", "no_timezone", "before"])
def test_reconciliation_requires_two_independent_chronological_captures(
    tmp_path: Path,
    fault: str,
) -> None:
    path, plan = _plan(tmp_path)
    baseline = cast(list[dict[str, object]], plan["baseline"])
    if fault == "same_path":
        baseline[1] = deepcopy(baseline[0])
    elif fault == "reverse":
        baseline.reverse()
    else:
        target = Path(str(baseline[1]["path"]))
        state = json.loads(target.read_bytes())
        _d(state["snapshot"])["capturedAt"] = {
            "same_time": "2031-01-01T10:00:01+00:00",
            "no_timezone": "2031-01-01T10:00:02",
            "before": "2000-01-01T10:00:02+00:00",
        }[fault]
        baseline[1] = _pin(target, state)
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_copied_parent_cannot_supply_new_reservation_anchor(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    old_parent = _parent(plan)
    copied = tmp_path / "copied-parent"
    shutil.copytree(old_parent.parent, copied)
    plan["parentUnknownJournal"] = _existing_pin(copied / "journal.json")
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_hardware_reader_cannot_upgrade_fixture_campaign(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    reader.mode = "hardware"
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0
    assert not (_parent(plan).parent / ".scene-finish.started.json").exists()
