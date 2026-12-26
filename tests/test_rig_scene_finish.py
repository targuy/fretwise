"""Two remaining physical reports observed with no mutating transport interface."""

from __future__ import annotations

import shutil
from copy import deepcopy
from datetime import datetime, timedelta
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_finish as module
from fretwise.rig_research import scene_repair, scene_witness
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_repaired_witness import _existing_pin, _report
from tests.test_rig_scene_repaired_witness import _plan as _repaired_plan
from tests.test_rig_scene_witness import ReadOnlyDevice, _reader
from tests.test_rig_scene_witness import _journal as _prior_journal
from tests.test_rig_scene_witness import _start as _prior_start


@pytest.fixture(autouse=True)
def _without_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    for target in (module, scene_repair, scene_witness):
        monkeypatch.setattr(target, "SETTLE_INTERVAL_SECONDS", 0)


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    parent_path, parent_plan = _repaired_plan(tmp_path)
    reader = _reader(parent_plan)
    started = _prior_start(parent_path, parent_plan, reader)
    assert started["state"] == "awaiting_off"
    reader.current["dirty"] = False
    _d(_d(_d(reader.current["snapshot"])["blocks"])["Amp"])["On"] = False
    _d(_d(reader.current["snapshot"])["footswitch"]).update(LastScene=6, SceneActive7=True)
    parent = _prior_journal(parent_path, parent_plan)
    stopped = scene_witness.observe_scene_witness(
        parent,
        checkpoint_token=str(_d(started["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert stopped["state"] == "unknown" and stopped["readCount"] == 3
    reconciliation = tmp_path / "reconciliation"
    reconciliation.mkdir()
    timestamp = datetime.fromisoformat(str(_d(reader.current["snapshot"])["capturedAt"]))
    baselines = []
    for i in (1, 2):
        capture = deepcopy(reader.current)
        _d(capture["snapshot"])["capturedAt"] = (timestamp + timedelta(seconds=i)).isoformat()
        baselines.append(_pin(reconciliation / f"state-{i}.json", capture))
    plan: dict[str, object] = {
        "schemaVersion": module.PLAN_SCHEMA,
        "mode": "fixture",
        "software": module.software_hashes(),
        "parentUnknownJournal": _existing_pin(parent),
        "parentReviewHash": stopped["reviewHash"],
        "parentAuthorizationHash": module._hash(stopped["authorization"]),
        **{
            key: deepcopy(parent_plan[key])
            for key in ("verifiedRepairJournal", "metadata", "target", "access")
        },
        "baseline": baselines,
        "sequence": deepcopy(module.SEQUENCE),
        "envelope": deepcopy(module.ENVELOPE),
        "budgets": dict(module.BUDGETS),
    }
    path = tmp_path / "finish-plan.json"
    _seal(path, plan)
    return path, plan


def _authorize(plan: dict[str, object], **changes: object) -> module.SceneFinishAuthorization:
    values: dict[str, object] = {
        "review_hash": plan["reviewHash"],
        "parent_review_hash": plan["parentReviewHash"],
        "scope": "scene_finish_witness",
        "physical_labels_confirmed": True,
        "two_short_presses_confirmed": True,
        "operator": "Synthetic operator",
    }
    values.update(changes)
    return module.SceneFinishAuthorization(**values)  # type: ignore[arg-type]


def _journal(path: Path, plan: dict[str, object]) -> Path:
    return path.parent / "finish-journals" / str(plan["reviewHash"]) / "journal.json"


def _start(path: Path, plan: dict[str, object], reader: ReadOnlyDevice) -> dict[str, object]:
    return module.start_scene_finish(
        path,
        journal_root=path.parent / "finish-journals",
        authorization=_authorize(plan),
        reader=reader,
    )


def _advance(
    path: Path,
    plan: dict[str, object],
    record: dict[str, object],
    reader: ReadOnlyDevice,
    action: str,
    *,
    dirty: bool = False,
) -> dict[str, object]:
    snap = _d(reader.current["snapshot"])
    reader.current["dirty"] = dirty
    _d(_d(snap["blocks"])["Amp"])["On"] = action == "on"
    _d(snap["footswitch"]).update(
        LastScene=7 if action == "on" else 6,
        SceneActive7=action != "on",
        SceneActive8=action == "on",
    )
    return module.observe_scene_finish(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report(action),
        reader=reader,
    )


def test_two_remaining_reports_complete_without_mutations_or_promoting_parent(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    old = Path(str(_d(plan["parentUnknownJournal"])["path"]))
    old_bytes = old.read_bytes()
    reader = _reader(plan)
    assert module.validate_scene_finish_plan(plan) == []
    assert not any(hasattr(reader, method) for method in ("set_properties", "invoke", "load_rig"))
    result = _start(path, plan, reader)
    assert result["state"] == "awaiting_on" and result["gestures"] == 0
    result = _advance(path, plan, result, reader, "on", dirty=True)
    assert result["state"] == "awaiting_off_again" and result["gestures"] == 1
    result = _advance(path, plan, result, reader, "off_again", dirty=False)
    assert result["state"] == "complete" and result["gestures"] == result["nextStep"] == 2
    assert result["readCount"] == reader.reads == 6
    assert (
        result["nativeReady"]
        is result["hardwareQualified"]
        is result["persistenceQualified"]
        is False
    )
    assert module._read(_journal(path, plan))[0] == result
    assert old.read_bytes() == old_bytes
    changes = [
        delta
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "observed"
        for delta in cast(list[dict[str, object]], _d(event["data"])["deltas"])
    ]
    assert any(change["path"] == "state.dirty" and change["after"] is True for change in changes)
    assert any(change["path"] == "state.dirty" and change["after"] is False for change in changes)


@pytest.mark.parametrize(
    "field,value",
    [
        ("review_hash", "f" * 64),
        ("parent_review_hash", "a" * 64),
        ("scope", "scene_human_witness"),
        ("physical_labels_confirmed", False),
        ("two_short_presses_confirmed", 1),
    ],
)
def test_new_consent_required_before_reservation_or_reads(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    before = {item: item.read_bytes() for item in tmp_path.rglob("*.json")}
    with pytest.raises(ValueError):
        module.start_scene_finish(
            path,
            journal_root=path.parent / "finish-journals",
            authorization=_authorize(plan, **{field: value}),
            reader=reader,
        )
    assert reader.reads == 0
    assert {item: item.read_bytes() for item in tmp_path.rglob("*.json")} == before


@pytest.mark.parametrize(
    "field,value",
    [
        ("dirty", 1),
        ("LastScene", 0),
        ("LastScene", True),
        ("SceneActive7", 1),
        ("SceneState7", 1),
        ("ModeNew7", 0),
        ("FootSwitchColour7", 2),
    ],
)
def test_outside_envelope_stops_without_more_reads_or_next_gesture(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    result = _start(path, plan, reader)
    target = (
        reader.current if field == "dirty" else _d(_d(reader.current["snapshot"])["footswitch"])
    )
    target[field] = value
    _d(_d(_d(reader.current["snapshot"])["blocks"])["Amp"])["On"] = True
    token = str(_d(result["challenge"])["token"])
    result = module.observe_scene_finish(
        _journal(path, plan),
        checkpoint_token=token,
        human_report=_report("on"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1 and reader.reads == 3
    assert (_journal(path, plan).parent / "capture-02.json").exists()
    with pytest.raises(ValueError):
        module.observe_scene_finish(
            _journal(path, plan),
            checkpoint_token=token,
            human_report=_report("on"),
            reader=reader,
        )
    assert reader.reads == 3


def test_parent_anchored_claim_blocks_copied_plan_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    _start(path, plan, reader)
    copied = tmp_path / "copy.json"
    shutil.copyfile(path, copied)
    with pytest.raises(ValueError):
        module.start_scene_finish(
            copied,
            journal_root=tmp_path / "other-journals",
            authorization=_authorize(plan),
            reader=reader,
        )
    assert reader.reads == 2


def test_failed_read_consumes_report_and_checkpoint(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    started = _start(path, plan, reader)
    reader.fail_at = 4
    result = _advance(path, plan, started, reader, "on")
    assert result["state"] == "unknown" and result["gestures"] == 1 and result["readCount"] == 4
    assert module._read(_journal(path, plan))[0] == result
    with pytest.raises(ValueError):
        _advance(path, plan, started, reader, "on")
    assert reader.reads == 4


def test_initial_dirty_change_is_rejected_even_though_postgesture_dirty_is_observable(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    reader.current["dirty"] = True
    result = _start(path, plan, reader)
    assert result["state"] == "unknown" and result["gestures"] == 0 and reader.reads == 1


def test_reconciliation_needs_two_distinct_exact_files(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["baseline"] = [cast(list[object], plan["baseline"])[0]] * 2
    _seal(path, plan)
    assert module.validate_scene_finish_plan(plan)


def test_mutated_baseline_during_second_read_cannot_publish_challenge(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    original = reader.read_state
    baseline = Path(str(cast(list[dict[str, object]], plan["baseline"])[0]["path"]))

    def changed() -> dict[str, object]:
        result = original()
        if reader.reads == 2:
            baseline.write_bytes(baseline.read_bytes() + b" ")
        return result

    monkeypatch.setattr(reader, "read_state", changed)
    result = _start(path, plan, reader)
    assert result["state"] == "unknown" and result["challenge"] is None and reader.reads == 2
