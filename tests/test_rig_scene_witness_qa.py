"""Adversarial offline checks for the read-only human scene witness."""

from __future__ import annotations

import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
from threading import Event
from typing import cast

import pytest

from fretwise.rig_research import scene_witness as module
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_witness import (
    _advance,
    _authorize,
    _journal,
    _plan,
    _reader,
    _report,
    _start,
)


def _old_path(plan: dict[str, object]) -> Path:
    return Path(str(_d(plan["oldUnknownJournal"])["path"]))


def _repoint_old(path: Path, plan: dict[str, object], old: dict[str, object]) -> None:
    old["journalHash"] = module._seal(old, "journalHash")
    plan["oldUnknownJournal"] = _pin(_old_path(plan), old)
    _seal(path, plan)


@pytest.mark.parametrize("fault", ["no_events", "authorization", "counts", "reservation"])
def test_resealed_old_unknown_needs_full_original_audit(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    old = json.loads(_old_path(plan).read_bytes())
    if fault == "no_events":
        old["events"] = []
    elif fault == "authorization":
        old["authorization"]["source_saved_confirmed"] = False
    elif fault == "counts":
        old["events"] = [event for event in old["events"] if event["kind"] != "attempt"]
        for index, event in enumerate(old["events"]):
            event["sequence"] = index
    else:
        old["reservationHash"] = "f" * 64
    _repoint_old(path, plan, old)
    reader = _reader(plan)
    assert module.validate_scene_witness_plan(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_copied_old_journal_is_not_provenance_for_new_campaign(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    original = _old_path(plan)
    copied = tmp_path / "old-journal-copy"
    shutil.copytree(original.parent, copied)
    copy_path = copied / "journal.json"
    plan["oldUnknownJournal"] = _pin(copy_path, json.loads(copy_path.read_bytes()))
    _seal(path, plan)
    assert module.validate_scene_witness_plan(plan)


def test_old_capture_corruption_blocks_new_campaign_before_reads(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    old_path = _old_path(plan)
    old = json.loads(old_path.read_bytes())
    capture = next(event["data"] for event in old["events"] if event["kind"] == "capture")
    captured_path = old_path.parent / capture["file"]
    captured_path.write_bytes(captured_path.read_bytes() + b" ")
    # Canonical capture hash alone would still pass. Its decoded contents must fail too.
    captured = json.loads(captured_path.read_bytes())
    captured["dirty"] = True
    captured_path.write_text(json.dumps(captured), encoding="utf-8")
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_same_approved_three_gestures_cannot_restart_from_copied_plan(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    _start(path, plan, reader)
    copied = tmp_path / "copied-plan"
    copied.mkdir()
    copy_path = copied / path.name
    copy_path.write_bytes(path.read_bytes())
    before = reader.reads
    with pytest.raises(ValueError):
        module.start_scene_witness(
            copy_path,
            journal_root=copied / "journals",
            authorization=_authorize(plan),
            reader=reader,
        )
    assert reader.reads == before


@pytest.mark.parametrize("field,value", [("offButton", "right"), ("bank", "B")])
def test_remaining_authorized_gestures_cannot_change_access(
    tmp_path: Path, field: str, value: str
) -> None:
    path, plan = _plan(tmp_path)
    _d(plan["access"])[field] = value
    _seal(path, plan)
    assert module.validate_scene_witness_plan(plan)


@pytest.mark.parametrize(
    "section,field,value",
    [
        ("footswitch", "LastScene", True),
        ("footswitch", "LastScene", 0.0),
        ("footswitch", "LastScene", "0"),
        ("footswitch", "LastScene", -2),
        ("footswitch", "LastScene", 2),
        ("footswitch", "SceneActive1", 1),
        ("footswitch", "SceneActive2", "false"),
        ("footswitch", "FootSwitchOn1", None),
        ("footswitch", "FootSwitchOn2", 0),
        ("footswitch", "LastSceneState", 1),
        ("footswitch", "SceneState1", 1),
        ("footswitch", "SceneNumberOfStates2", 2),
        ("footswitch", "FootSwitchColour1", 2),
        ("footswitch", "UserFootSwitchText2", "new"),
        ("amp", "On", 0),
        ("amp", "Gain", 0.9),
        ("state", "dialogOpen", True),
        ("state", "dirty", False),
        ("state", "catalogHash", "0" * 64),
    ],
)
def test_outlier_stops_immediately_and_keeps_raw_capture(
    tmp_path: Path, section: str, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    old_bytes = _old_path(plan).read_bytes()
    reader = _reader(plan)
    record = _start(path, plan, reader)
    snap = _d(reader.current["snapshot"])
    amp = _d(_d(snap["blocks"])["Amp"])
    amp["On"] = False
    target = {"footswitch": _d(snap["footswitch"]), "amp": amp, "state": reader.current}[section]
    target[field] = value
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["challenge"] is None
    assert reader.reads == 3
    assert result["gestures"] == 1 and result["nativeReady"] is False
    assert result["hardwareQualified"] is False
    capture = json.loads((_journal(path, plan).parent / "capture-02.json").read_bytes())
    targets = {
        "footswitch": capture["snapshot"]["footswitch"],
        "amp": capture["snapshot"]["blocks"]["Amp"],
        "state": capture,
    }
    assert targets[section][field] == value
    assert _old_path(plan).read_bytes() == old_bytes
    assert module._read(_journal(path, plan))[0] == result


def test_every_unstable_indicator_capture_is_kept_and_no_challenge_is_issued(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    snap = _d(reader.current["snapshot"])
    _d(_d(snap["blocks"])["Amp"])["On"] = False
    original = reader.read_state

    def alternate() -> dict[str, object]:
        _d(snap["footswitch"])["LastScene"] = reader.reads % 2
        return original()

    monkeypatch.setattr(reader, "read_state", alternate)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["readCount"] == 14
    assert result["gestures"] == 1 and result["challenge"] is None
    captures = [
        event
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "capture"
    ]
    assert len(captures) == 14
    for event in captures:
        data = _d(event["data"])
        raw = json.loads((_journal(path, plan).parent / str(data["file"])).read_bytes())
        assert data["hash"] == module._hash(raw)
    assert module._read(_journal(path, plan))[0] == result


def test_allowed_intermediate_indicators_are_recorded_without_claiming_their_meaning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = reader.read_state
    sequence = [(-1, True), (0, False), (0, False)]

    def settling() -> dict[str, object]:
        last_scene, on = sequence.pop(0)
        snap = _d(reader.current["snapshot"])
        _d(snap["footswitch"])["LastScene"] = last_scene
        _d(_d(snap["blocks"])["Amp"])["On"] = on
        return original()

    monkeypatch.setattr(reader, "read_state", settling)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "awaiting_on" and result["readCount"] == 5
    assert result["nativeReady"] is result["hardwareQualified"] is False
    assert module._read(_journal(path, plan))[0] == result


def test_raw_off_then_out_of_envelope_then_good_cannot_be_accepted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = reader.read_state
    snap = _d(reader.current["snapshot"])
    _d(_d(snap["blocks"])["Amp"])["On"] = False

    def one_outlier() -> dict[str, object]:
        _d(snap["footswitch"])["LastScene"] = 2 if reader.reads == 3 else 0
        return original()

    monkeypatch.setattr(reader, "read_state", one_outlier)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and reader.reads == 4


@pytest.mark.parametrize("fault", ["report", "deltas", "state", "counter", "challenge"])
def test_resealed_witness_journal_cannot_invent_success(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _advance(path, plan, _start(path, plan, reader), reader, "off")
    events = cast(list[dict[str, object]], record["events"])
    if fault == "report":
        event = next(event for event in events if event["kind"] == "report")
        _d(event["data"])["action"] = "on"
    elif fault == "deltas":
        event = next(event for event in events if event["kind"] == "capture")
        _d(event["data"])["deltas"] = [{"path": "imaginary", "before": 0, "after": 1}]
    elif fault == "state":
        record["state"] = "complete"
    elif fault == "counter":
        record["gestures"] = False
    else:
        _d(record["challenge"])["action"] = "off_again"
        _d(record["challenge"])["token"] = module._seal(_d(record["challenge"]), "token")
    record["journalHash"] = module._seal(record, "journalHash")
    _journal(path, plan).write_text(json.dumps(record), encoding="utf-8")
    before = reader.reads
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            _journal(path, plan),
            checkpoint_token=str(_d(record["challenge"])["token"]),
            human_report=_report("on"),
            reader=reader,
        )
    assert reader.reads == before


def test_old_unknown_changed_during_read_consumes_challenge_without_replay(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = reader.read_state
    old_path = _old_path(plan)

    def changed_evidence() -> dict[str, object]:
        result = original()
        old_path.write_bytes(old_path.read_bytes() + b" ")
        return result

    monkeypatch.setattr(reader, "read_state", changed_evidence)
    result = _advance(path, plan, record, reader, "off")
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1


def test_concurrent_same_checkpoint_has_only_one_observer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    _d(_d(_d(reader.current["snapshot"])["blocks"])["Amp"])["On"] = False
    entered, release = Event(), Event()
    original = reader.read_state

    def blocking() -> dict[str, object]:
        entered.set()
        assert release.wait(5)
        return original()

    monkeypatch.setattr(reader, "read_state", blocking)
    token = str(_d(record["challenge"])["token"])

    def observe() -> dict[str, object]:
        return module.observe_scene_witness(
            _journal(path, plan), checkpoint_token=token, human_report=_report("off"), reader=reader
        )

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(observe)
        assert entered.wait(5)
        try:
            with pytest.raises(ValueError):
                observe()
        finally:
            release.set()
        result = future.result(timeout=5)
    assert result["state"] == "awaiting_on" and result["gestures"] == 1
    assert reader.reads == 4


def test_interrupted_read_cannot_reuse_human_challenge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = reader.read_state

    def interrupted() -> dict[str, object]:
        original()
        raise KeyboardInterrupt("Interrupted passive observation")

    monkeypatch.setattr(reader, "read_state", interrupted)
    with pytest.raises(KeyboardInterrupt):
        _advance(path, plan, record, reader, "off")
    stored = json.loads(_journal(path, plan).read_bytes())
    assert stored["state"] == "unknown" and stored["challenge"] is None
    assert stored["readCount"] == reader.reads == 3
    assert module._read(_journal(path, plan))[0] == stored
    with pytest.raises(ValueError):
        _advance(path, plan, record, reader, "off")
    assert reader.reads == 3


def test_wrong_physical_report_never_consumes_an_observation(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    report = asdict(_report("off"))
    report["off_label"] = "Next Rig"
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            _journal(path, plan),
            checkpoint_token=str(_d(record["challenge"])["token"]),
            human_report=module.SceneHumanObservation(**report),
            reader=reader,
        )
    assert reader.reads == 2


def test_reader_mode_mismatch_blocks_before_start_read(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    reader.mode = "hardware"
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


@pytest.mark.parametrize("field", ["priorReviewHash", "priorAuthorizationHash"])
def test_another_prior_consent_cannot_authorize_remaining_gestures(
    tmp_path: Path, field: str
) -> None:
    path, plan = _plan(tmp_path)
    plan[field] = "f" * 64
    _seal(path, plan)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


def test_prior_authorization_argument_cannot_reference_new_plan(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    with pytest.raises(ValueError):
        module.start_scene_witness(
            path,
            journal_root=tmp_path / "journal",
            authorization=_authorize(plan, prior_review_hash=plan["reviewHash"]),
            reader=reader,
        )
    assert reader.reads == 0


def test_indicator_values_do_not_substitute_for_observed_amp_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    fs = _d(_d(reader.current["snapshot"])["footswitch"])
    fs.update(LastScene=0, SceneActive1=True, FootSwitchOn1=True)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["readCount"] == 14
    assert result["nativeReady"] is result["hardwareQualified"] is False


def test_allowed_indicator_combinations_are_measurements_without_assumed_meaning(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    snap = _d(reader.current["snapshot"])
    _d(_d(snap["blocks"])["Amp"])["On"] = False
    _d(snap["footswitch"]).update(
        LastScene=1,
        SceneActive1=True,
        SceneActive2=True,
        FootSwitchOn1=False,
        FootSwitchOn2=True,
    )
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "awaiting_on" and result["readCount"] == 4
    assert result["nativeReady"] is result["hardwareQualified"] is False
    stored = json.loads((_journal(path, plan).parent / "capture-03.json").read_bytes())
    assert stored["snapshot"]["footswitch"]["SceneActive1"] is True
    assert stored["snapshot"]["footswitch"]["SceneActive2"] is True
    assert module._read(_journal(path, plan))[0] == result


def test_original_trial_marker_change_during_observation_blocks_next_challenge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    old = json.loads(_old_path(plan).read_bytes())
    marker = Path(old["planPath"]).parent / f".scene-trial-{old['reviewHash']}.started.json"
    original = reader.read_state

    def changed_reservation() -> dict[str, object]:
        result = original()
        marker.write_bytes(marker.read_bytes() + b" ")
        return result

    monkeypatch.setattr(reader, "read_state", changed_reservation)
    result = _advance(path, plan, record, reader, "off")
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["gestures"] == 1
