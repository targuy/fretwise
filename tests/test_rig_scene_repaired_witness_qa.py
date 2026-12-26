"""Independent provenance and checkpoint adversaries for the repaired scene witness."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_repair as repair
from fretwise.rig_research import scene_witness as module
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_repaired_witness import _advance, _parent, _plan, _report
from tests.test_rig_scene_witness import _authorize, _journal, _reader, _start


@pytest.fixture(autouse=True)
def _no_simulated_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(repair, "SETTLE_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)


def _rewrite_parent(path: Path, plan: dict[str, object], parent: dict[str, object]) -> None:
    parent["journalHash"] = module._seal(parent, "journalHash")
    plan["verifiedRepairJournal"] = _pin(_parent(plan), parent)
    _seal(path, plan)


@pytest.mark.parametrize(
    "fault",
    ["payload", "index", "read_order", "guard_hash", "post_hash", "completed_bool", "trailer"],
)
def test_resealed_parent_requires_exact_payload_order_and_every_readback(
    tmp_path: Path, fault: str
) -> None:
    path, plan = _plan(tmp_path)
    parent = json.loads(_parent(plan).read_bytes())
    events = parent["events"]
    if fault in ("payload", "index"):
        second_put = [event for event in events if event["kind"] == "put_attempt"][1]
        if fault == "payload":
            second_put["data"]["operation"]["values"]["ModeNew8"] = 1
        else:
            second_put["data"]["index"] = 0
    elif fault == "read_order":
        event = next(event for event in events if event["kind"] == "read_attempt")
        event["data"] = "after:0"
    elif fault == "guard_hash":
        next(event for event in events if event["kind"] == "guard_verified")["data"][
            "stableHash"
        ] = "a" * 64
    elif fault == "post_hash":
        next(event for event in events if event["kind"] == "post_verified")["data"][
            "stableHash"
        ] = "b" * 64
    elif fault == "completed_bool":
        next(event for event in events if event["kind"] == "completed")["data"] = False
    else:
        events.append({"sequence": len(events), "kind": "unknown", "data": None, "at": "later"})
    _rewrite_parent(path, plan, parent)
    reader = _reader(plan)
    assert module.validate_scene_witness_plan(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_matching_recomputed_capture_hash_cannot_hide_bad_parent_guard(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    parent_path = _parent(plan)
    parent = json.loads(parent_path.read_bytes())
    event = next(event for event in parent["events"] if event["kind"] == "capture")
    capture_path = parent_path.parent / event["data"]["file"]
    capture = json.loads(capture_path.read_bytes())
    capture["snapshot"]["blocks"]["Amp"]["Gain"] = 0.95
    capture_path.write_text(json.dumps(capture), encoding="utf-8")
    event["data"]["hash"] = module._hash(capture)
    baseline = repair._compile_repair(parent["plan"]).baseline
    event["data"]["differences"] = module._diff(baseline, capture)
    _rewrite_parent(path, plan, parent)
    assert module.validate_scene_witness_plan(plan)


def test_parent_outlier_in_transient_publication_cannot_be_hidden_by_final_pair(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path, publication_delay=2)
    parent_path = _parent(plan)
    parent = json.loads(parent_path.read_bytes())
    event = next(
        event
        for event in parent["events"]
        if event["kind"] == "capture" and event["data"]["label"] == "after:1"
    )
    capture_path = parent_path.parent / event["data"]["file"]
    capture = json.loads(capture_path.read_bytes())
    capture["snapshot"]["footswitch"]["FootSwitchColour7"] = 2
    capture_path.write_text(json.dumps(capture), encoding="utf-8")
    event["data"]["hash"] = module._hash(capture)
    expected = repair._compile_repair(parent["plan"]).expected[1]
    event["data"]["differences"] = module._diff(expected, capture)
    _rewrite_parent(path, plan, parent)
    assert module.validate_scene_witness_plan(plan)


@pytest.mark.parametrize("fault", ["swapped", "old_pair", "duplicate"])
def test_only_exact_last_parent_capture_pair_is_a_baseline(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path, publication_delay=2)
    baseline = cast(list[dict[str, object]], plan["baseline"])
    if fault == "swapped":
        baseline.reverse()
    elif fault == "duplicate":
        baseline[1] = deepcopy(baseline[0])
    else:
        parent_path = _parent(plan)
        parent = json.loads(parent_path.read_bytes())
        captures = [
            event["data"]
            for event in parent["events"]
            if event["kind"] == "capture" and event["data"]["label"] == "after:0"
        ]
        for index, row in enumerate(captures[-2:]):
            capture_path = parent_path.parent / row["file"]
            baseline[index] = _pin(capture_path, json.loads(capture_path.read_bytes()))
    _seal(path, plan)
    assert module.validate_scene_witness_plan(plan)


@pytest.mark.parametrize("field", ["priorReviewHash", "priorAuthorizationHash"])
def test_repaired_gestures_never_recycle_another_consent(tmp_path: Path, field: str) -> None:
    path, plan = _plan(tmp_path)
    plan[field] = "9" * 64
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


@pytest.mark.parametrize("fault", ["journalDirectory", "authorization", "planPath"])
def test_parent_reservation_resealed_alone_cannot_rebind_campaign(
    tmp_path: Path, fault: str
) -> None:
    path, plan = _plan(tmp_path)
    parent = json.loads(_parent(plan).read_bytes())
    compiled = repair._compile_repair(parent["plan"])
    marker_path = compiled.anchor / ".scene-repair.started.json"
    marker = json.loads(marker_path.read_bytes())
    if fault == "authorization":
        marker["authorization"]["operator"] = "Different operator"
    else:
        marker[fault] = str(tmp_path / "other-location")
    marker["reservationHash"] = module._seal(marker, "reservationHash")
    marker_path.write_text(json.dumps(marker), encoding="utf-8")
    assert module.validate_scene_witness_plan(plan)


@pytest.mark.parametrize(
    "key,value", [("physical_labels_confirmed", 1), ("three_short_presses_confirmed", 1)]
)
def test_integer_is_not_physical_or_gesture_consent(tmp_path: Path, key: str, value: int) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        module.start_scene_witness(
            path,
            journal_root=tmp_path / "journal",
            authorization=_authorize(plan, **{key: value}),
            reader=reader,
        )
    assert reader.reads == 0


def test_bank_hypothesis_does_not_replace_wrong_human_report(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    wrong = module.SceneHumanObservation(
        "off", "B", "2", "3", "FW QA OFF", "FW QA ON", True, "Synthetic operator"
    )
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            _journal(path, plan),
            checkpoint_token=str(_d(record["challenge"])["token"]),
            human_report=wrong,
            reader=reader,
        )
    assert reader.reads == 2


@pytest.mark.parametrize(
    "field,value",
    [
        ("FootSwitchOn1", 1),
        ("SceneActive2", "true"),
        ("LastScene", 7.0),
        ("SceneNumberOfStates8", 2),
        ("SceneState8", 1),
        ("FootSwitchOn8", 1),
    ],
)
def test_only_strict_new_indicator_domain_is_observed(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    result = _start(path, plan, reader)
    snap = _d(reader.current["snapshot"])
    _d(snap["footswitch"])[field] = value
    _d(_d(snap["blocks"])["Amp"])["On"] = False
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(result["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1 and reader.reads == 3
    assert result["nativeReady"] is result["hardwareQualified"] is False


def test_post_repair_read_drift_prevents_first_human_challenge(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    _d(_d(_d(reader.current["snapshot"])["blocks"])["Amp"])["On"] = False
    result = _start(path, plan, reader)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 0 and reader.reads == 1


def test_parent_marker_drift_during_press_observation_is_terminal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    parent = json.loads(_parent(plan).read_bytes())
    marker = repair._compile_repair(parent["plan"]).anchor / ".scene-repair.started.json"
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = reader.read_state

    def drift() -> dict[str, object]:
        observed = original()
        marker.write_bytes(marker.read_bytes() + b" ")
        return observed

    monkeypatch.setattr(reader, "read_state", drift)
    result = _advance(path, plan, record, reader, "off")
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1


def test_complete_repaired_observation_never_qualifies_hardware_or_persistence(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    parent_bytes = _parent(plan).read_bytes()
    reader = _reader(plan)
    record = _start(path, plan, reader)
    for action in ("off", "on", "off_again"):
        record = _advance(path, plan, record, reader, action)
    assert record["state"] == "complete" and record["gestures"] == 3
    assert record["nativeReady"] is record["hardwareQualified"] is False
    assert reader.current["dirty"] is True
    assert _parent(plan).read_bytes() == parent_bytes
    reads = reader.reads
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            _journal(path, plan),
            checkpoint_token="consumed",
            human_report=_report("off"),
            reader=reader,
        )
    assert reader.reads == reads


def test_other_assignment_indicators_are_recorded_without_assumed_scene_semantics(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    snap = _d(reader.current["snapshot"])
    _d(_d(snap["blocks"])["Amp"])["On"] = False
    _d(snap["footswitch"]).update(
        LastScene=6,
        SceneActive1=True,
        SceneActive2=True,
        SceneActive9=True,
        SceneActive10=True,
        FootSwitchOn1=True,
        FootSwitchOn10=True,
    )
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "awaiting_on" and result["gestures"] == 1
    assert result["nativeReady"] is result["hardwareQualified"] is False
    observed = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "observed" and _d(event["data"])["action"] == "off"
    ][0]
    deltas = {
        str(delta["path"]): delta["after"]
        for delta in cast(list[dict[str, object]], observed["deltas"])
    }
    assert deltas["state.snapshot.footswitch.SceneActive1"] is True
    assert deltas["state.snapshot.footswitch.SceneActive10"] is True
    assert deltas["state.snapshot.footswitch.FootSwitchOn10"] is True
    assert module._read(_journal(path, plan))[0] == result
