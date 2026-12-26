"""Repaired assignment witness checks with real synthetic repair journals, no device I/O."""

from __future__ import annotations

import hashlib
import json
import shutil
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_repair as repair
from fretwise.rig_research import scene_witness as module
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_repair import _apply, _fake
from tests.test_rig_scene_repair import _journal as _repair_journal
from tests.test_rig_scene_repair import _plan as _repair_plan
from tests.test_rig_scene_witness import ReadOnlyDevice, _authorize, _journal, _reader, _start


@pytest.fixture(autouse=True)
def _no_artificial_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(repair, "SETTLE_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)


def _existing_pin(path: Path) -> dict[str, object]:
    raw = path.read_bytes()
    return {
        "path": str(path),
        "fileSha256": hashlib.sha256(raw).hexdigest(),
        "documentSha256": module._hash(json.loads(raw)),
    }


def _plan(tmp_path: Path, *, publication_delay: int = 0) -> tuple[Path, dict[str, object]]:
    directory = tmp_path / "repair"
    directory.mkdir()
    repair_path, repair_plan = _repair_plan(directory)
    for group in ("originalScratch", "baseline"):
        for index, pin in enumerate(cast(list[dict[str, object]], repair_plan[group])):
            capture_path = Path(str(pin["path"]))
            capture = json.loads(capture_path.read_bytes())
            for key in module.REPAIRED_ENVELOPE:
                if key != "LastScene":
                    capture["snapshot"]["footswitch"].setdefault(key, False)
            cast(list[object], repair_plan[group])[index] = _pin(capture_path, capture)
    meta = _d(repair_plan["metadata"])
    meta_path = Path(str(_d(meta["footswitch"])["path"]))
    payload = json.loads(meta_path.read_bytes())
    payload["properties"]["LastScene"] = {"type": "integer", "minimum": -1, "maximum": 9}
    for key in module.REPAIRED_ENVELOPE:
        if key != "LastScene":
            payload["properties"][key] = {"type": "boolean"}
    meta["footswitch"] = _pin(meta_path, payload)
    _seal(repair_path, repair_plan)
    fake = _fake(repair_path, repair_plan)
    fake.publication_delay = publication_delay
    record = _apply(repair_path, repair_plan, fake)
    assert record["state"] == "verified"
    parent = _repair_journal(repair_path, repair_plan)
    captures = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], record["events"])
        if event["kind"] == "capture" and _d(event["data"])["label"] == "after:1"
    ]
    plan: dict[str, object] = {
        "schemaVersion": module.REPAIRED_PLAN_SCHEMA,
        "mode": "fixture",
        "software": module.software_hashes(),
        "priorReviewHash": record["reviewHash"],
        "priorAuthorizationHash": module._hash(record["authorization"]),
        "verifiedRepairJournal": _existing_pin(parent),
        "baseline": [_existing_pin(parent.parent / str(row["file"])) for row in captures[-2:]],
        "metadata": deepcopy(repair_plan["metadata"]),
        "target": deepcopy(repair_plan["target"]),
        "access": {
            "bank": "A",
            "offButton": "2",
            "onButton": "3",
            "offLabel": "FW QA OFF",
            "onLabel": "FW QA ON",
            "tempoReservation": "unchanged",
            "tunerReservation": "unchanged",
        },
        "sequence": deepcopy(module.SEQUENCE),
        "envelope": deepcopy(module.REPAIRED_ENVELOPE),
        "budgets": dict(module.BUDGETS),
    }
    path = tmp_path / "repaired-witness-plan.json"
    _seal(path, plan)
    return path, plan


def _report(action: str) -> module.SceneHumanObservation:
    return module.SceneHumanObservation(
        action, "A", "2", "3", "FW QA OFF", "FW QA ON", True, "Synthetic operator"
    )


def _advance(
    path: Path,
    plan: dict[str, object],
    record: dict[str, object],
    reader: ReadOnlyDevice,
    action: str,
) -> dict[str, object]:
    index = 8 if action == "on" else 7
    snap = _d(reader.current["snapshot"])
    fs = _d(snap["footswitch"])
    _d(_d(snap["blocks"])["Amp"])["On"] = fs[f"Scene{index}_6_Mode"] == 1
    fs.update(
        {
            "LastScene": index - 1,
            "SceneActive7": index == 7,
            "SceneActive8": index == 8,
            "FootSwitchOn7": index == 7,
            "FootSwitchOn8": index == 8,
        }
    )
    return module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report(action),
        reader=reader,
    )


def _parent(plan: dict[str, object]) -> Path:
    return Path(str(_d(plan["verifiedRepairJournal"])["path"]))


def test_three_new_authorized_presses_only_read_and_preserve_verified_repair(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path, publication_delay=2)
    original = _parent(plan).read_bytes()
    reader = _reader(plan)
    assert module.validate_scene_witness_plan(plan) == []
    result = _start(path, plan, reader)
    assert result["state"] == "awaiting_off"
    for action in ("off", "on", "off_again"):
        result = _advance(path, plan, result, reader, action)
    assert result["state"] == "complete" and result["gestures"] == 3
    assert result["nativeReady"] is result["hardwareQualified"] is False
    assert reader.reads == 8 and reader.current["dirty"] is True
    assert _parent(plan).read_bytes() == original
    assert module._read(_journal(path, plan))[0] == result
    assert any(
        delta["path"].endswith("LastScene") and delta["after"] == 6
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "observed"
        for delta in cast(list[dict[str, object]], _d(event["data"])["deltas"])
    )


@pytest.mark.parametrize(
    "field,value",
    [
        ("prior_review_hash", "9" * 64),
        ("scope", "scene_ram_repair"),
        ("physical_labels_confirmed", False),
        ("three_short_presses_confirmed", False),
    ],
)
def test_repair_consent_alone_or_old_v2_cannot_authorize_new_gestures(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        module.start_scene_witness(
            path,
            journal_root=tmp_path / "journals",
            authorization=_authorize(plan, **{field: value}),
            reader=reader,
        )
    assert reader.reads == 0


@pytest.mark.parametrize(
    "field,value",
    [
        ("bank", "B"),
        ("offButton", "1"),
        ("onButton", "5"),
        ("onButton", "2"),
    ],
)
def test_api_mapping_hypothesis_cannot_replace_confirmed_central_access(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    _d(plan["access"])[field] = value
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


@pytest.mark.parametrize(
    "field,value",
    [
        ("LastScene", 0),
        ("LastScene", True),
        ("SceneActive7", 1),
        ("SceneActive1", 1),
        ("SceneState7", 1),
        ("FootSwitchColour7", 2),
        ("Scene1_6_Mode", 2),
    ],
)
def test_only_new_indicator_hypothesis_is_admissible(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    result = _start(path, plan, reader)
    _d(_d(reader.current["snapshot"])["footswitch"])[field] = value
    # No simulation helper may erase the intentionally adversarial indicator.
    _d(_d(_d(reader.current["snapshot"])["blocks"])["Amp"])["On"] = False
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(result["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1 and reader.reads == 3


@pytest.mark.parametrize(
    "fault",
    [
        "unknown",
        "no_events",
        "extra_put",
        "missing_capture",
        "bad_differences",
        "consent",
        "reservation",
        "counter",
        "promoted_mapping",
    ],
)
def test_resealed_repair_summary_cannot_substitute_for_ordered_native_proofs(
    tmp_path: Path, fault: str
) -> None:
    path, plan = _plan(tmp_path)
    parent = _parent(plan)
    record = json.loads(parent.read_bytes())
    if fault == "unknown":
        record["state"] = "unknown"
    elif fault == "no_events":
        record["events"] = []
    elif fault == "extra_put":
        record["events"].insert(0, {"kind": "put_attempt", "data": {}, "at": "now"})
        for index, event in enumerate(record["events"]):
            event["sequence"] = index
    elif fault == "missing_capture":
        record["events"] = [row for row in record["events"] if row["sequence"] != 1]
        for index, event in enumerate(record["events"]):
            event["sequence"] = index
    elif fault == "bad_differences":
        next(row for row in record["events"] if row["kind"] == "capture")["data"]["differences"] = [
            1
        ]
    elif fault == "consent":
        record["authorization"]["two_puts_confirmed"] = False
    elif fault == "reservation":
        record["reservationHash"] = "a" * 64
    elif fault == "promoted_mapping":
        record["physicalMappingQualified"] = True
    else:
        record["reads"] = False
    record["journalHash"] = module._seal(record, "journalHash")
    plan["verifiedRepairJournal"] = _pin(parent, record)
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_copied_repair_journal_cannot_create_another_gesture_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    copied = tmp_path / "copied"
    shutil.copytree(_parent(plan).parent, copied)
    plan["verifiedRepairJournal"] = _existing_pin(copied / "journal.json")
    _seal(path, plan)
    assert module.validate_scene_witness_plan(plan)


def test_exact_final_repair_capture_files_required_not_equal_copies(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    for index, pin in enumerate(cast(list[dict[str, object]], plan["baseline"])):
        copy_path = tmp_path / f"copied-baseline-{index}.json"
        copy_path.write_bytes(Path(str(pin["path"])).read_bytes())
        cast(list[object], plan["baseline"])[index] = _existing_pin(copy_path)
    _seal(path, plan)
    assert module.validate_scene_witness_plan(plan)


def test_copied_witness_plan_cannot_repeat_three_gestures(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    _start(path, plan, reader)
    copy_path = tmp_path / "copied-plan.json"
    copy_path.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        _start(copy_path, plan, reader)
    assert reader.reads == 2


def test_parent_capture_change_during_read_stops_before_next_challenge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    result = _start(path, plan, reader)
    read = reader.read_state
    parent_capture = _parent(plan).parent / "capture-00.json"

    def altered_proof() -> dict[str, object]:
        raw = read()
        parent_capture.write_bytes(parent_capture.read_bytes() + b" ")
        return raw

    monkeypatch.setattr(reader, "read_state", altered_proof)
    result = _advance(path, plan, result, reader, "off")
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1


def test_read_only_gestures_never_accept_a_write_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    _d(plan["budgets"])["puts"] = 1
    _seal(path, plan)
    assert module.validate_scene_witness_plan(plan)


def test_other_boolean_indicators_are_recorded_without_meaning_or_qualification(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    result = _start(path, plan, reader)
    _d(_d(reader.current["snapshot"])["footswitch"]).update(SceneActive1=True, FootSwitchOn10=True)
    result = _advance(path, plan, result, reader, "off")
    assert result["state"] == "awaiting_on"
    assert result["nativeReady"] is result["hardwareQualified"] is False
    observed = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "observed"
    ][-1]
    paths = [delta["path"] for delta in cast(list[dict[str, object]], observed["deltas"])]
    assert "state.snapshot.footswitch.SceneActive1" in paths
    assert "state.snapshot.footswitch.FootSwitchOn10" in paths
    assert module._read(_journal(path, plan))[0] == result
