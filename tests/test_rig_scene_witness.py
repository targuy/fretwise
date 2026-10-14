"""Independent human-gesture model; witness transport exposes reads only."""

from __future__ import annotations

import hashlib
import json
import shutil
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_qualification as trial
from fretwise.rig_research import scene_witness as module
from tests.test_rig_scene_qualification import FakeSceneDevice, _auth, _d, _pin, _seal
from tests.test_rig_scene_qualification import _plan as _trial_plan


class _Configured(FakeSceneDevice):
    """Emulate the actual publication shape after the one historical configure PUT."""

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        super().set_properties(path, values)
        if len(self.calls) == 4:
            self.current["dirty"] = True
            _d(_d(self.current["snapshot"])["footswitch"]).update(
                {
                    "FootSwitchText1": "FW QA OFF",
                    "FootSwitchText2": "FW QA ON",
                    "FootSwitchColour1": 1,
                    "FootSwitchColour2": 1,
                }
            )


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    """Make a genuine synthetic unknown trial and its separately reviewed witness plan."""
    old_dir = tmp_path / "old"
    old_dir.mkdir()
    old_path, old_plan = _trial_plan(old_dir)
    backups = _d(old_plan["backups"])
    for name in ("source", "scratch"):
        for i, pin in enumerate(cast(list[dict[str, object]], backups[name])):
            path = Path(str(pin["path"]))
            state = json.loads(path.read_bytes())
            state["snapshot"]["footswitch"].update(
                {
                    "FootSwitchOn1": False,
                    "FootSwitchOn2": False,
                    "FootSwitchColour1": -1,
                    "FootSwitchColour2": -1,
                }
            )
            cast(list[object], backups[name])[i] = _pin(path, state)
    metadata = _d(old_plan["metadata"])
    meta_path = old_dir / "fs-meta.json"
    meta = json.loads(meta_path.read_bytes())
    meta["properties"]["LastScene"] = {"type": "integer", "minimum": -1, "maximum": 9}
    for key in module.ENVELOPE:
        if key != "LastScene":
            meta["properties"][key] = {"type": "boolean"}
    metadata["footswitch"] = _pin(meta_path, meta)
    _seal(old_path, old_plan)
    source = json.loads((old_dir / "source-1.json").read_bytes())
    scratch = json.loads((old_dir / "scratch-1.json").read_bytes())
    journal = old_dir / "journals" / str(old_plan["reviewHash"]) / "journal.json"
    fake = _Configured(journal, source=source, scratch=scratch, current=deepcopy(source))
    record = trial.start_scene_trial(
        old_path, journal_root=old_dir / "journals", authorization=_auth(old_plan), transport=fake
    )
    assert record["state"] == "unknown" and record["pending"] == {"step": "configure", "index": 3}
    plan: dict[str, object] = {
        "schemaVersion": module.PLAN_SCHEMA,
        "mode": "fixture",
        "priorReviewHash": record["reviewHash"],
        "priorAuthorizationHash": module._hash(record["authorization"]),
        "software": module.software_hashes(),
        "oldUnknownJournal": {
            "path": str(journal),
            "fileSha256": hashlib.sha256(journal.read_bytes()).hexdigest(),
            "documentSha256": module._hash(record),
        },
        "baseline": [_pin(tmp_path / f"baseline-{i}.json", fake.current) for i in (1, 2)],
        "sourceBackup": deepcopy(backups["source"]),
        "metadata": deepcopy(metadata),
        "target": deepcopy(old_plan["target"]),
        "access": deepcopy(old_plan["access"]),
        "sequence": deepcopy(module.SEQUENCE),
        "envelope": deepcopy(module.ENVELOPE),
        "budgets": dict(module.BUDGETS),
    }
    path = tmp_path / "witness-plan.json"
    _seal(path, plan)
    return path, plan


def _authorize(plan: dict[str, object], **changes: object) -> module.SceneWitnessAuthorization:
    values: dict[str, object] = {
        "prior_review_hash": plan["priorReviewHash"],
        "scope": "scene_human_witness",
        "physical_labels_confirmed": True,
        "three_short_presses_confirmed": True,
        "operator": "Synthetic operator",
    }
    values.update(changes)
    return module.SceneWitnessAuthorization(**values)  # type: ignore[arg-type]


@dataclass
class ReadOnlyDevice:
    """Only native interface is read_state; tests emulate physical presses by changing RAM."""

    current: dict[str, object]
    mode: str = "fixture"
    reads: int = 0
    fail_at: int | None = None

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        if self.reads == self.fail_at:
            raise TimeoutError("Read lost; sensitive details never persisted")
        result = deepcopy(self.current)
        _d(result["snapshot"])["cpuPercent"] = float(self.reads)
        return result


def _reader(plan: dict[str, object]) -> ReadOnlyDevice:
    pin = cast(list[dict[str, object]], plan["baseline"])[0]
    return ReadOnlyDevice(json.loads(Path(str(pin["path"])).read_bytes()))


def _start(path: Path, plan: dict[str, object], reader: ReadOnlyDevice) -> dict[str, object]:
    return module.start_scene_witness(
        path,
        journal_root=path.parent / "witness-journals",
        authorization=_authorize(plan),
        reader=reader,
    )


def _journal(path: Path, plan: dict[str, object]) -> Path:
    return path.parent / "witness-journals" / str(plan["reviewHash"]) / "journal.json"


def _report(action: str) -> trial.SceneHumanObservation:
    return trial.SceneHumanObservation(
        action, "A", "left", "middle", "FW QA OFF", "FW QA ON", True, "Synthetic operator"
    )


def _advance(
    path: Path,
    plan: dict[str, object],
    record: dict[str, object],
    reader: ReadOnlyDevice,
    action: str,
) -> dict[str, object]:
    # Human action only, derived independently from the configured scene mode.
    index = 2 if action == "on" else 1
    snap = _d(reader.current["snapshot"])
    fs = _d(snap["footswitch"])
    _d(_d(snap["blocks"])["Amp"])["On"] = fs[f"Scene{index}_6_Mode"] == 1
    fs.update(
        {
            "LastScene": index - 1,
            "SceneActive1": index == 1,
            "SceneActive2": index == 2,
            "FootSwitchOn1": index == 1,
            "FootSwitchOn2": index == 2,
        }
    )
    return module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report(action),
        reader=reader,
    )


def test_three_human_actions_read_only_complete_without_promoting_old_unknown(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    old_path = Path(str(_d(plan["oldUnknownJournal"])["path"]))
    old_bytes = old_path.read_bytes()
    reader = _reader(plan)
    assert not any(
        hasattr(reader, name) for name in ("invoke", "set_properties", "load_rig", "save")
    )
    assert module.validate_scene_witness_plan(plan) == []
    record = _start(path, plan, reader)
    assert record["state"] == "awaiting_off" and reader.reads == 2
    for action in ("off", "on", "off_again"):
        record = _advance(path, plan, record, reader, action)
    assert record["state"] == "complete" and record["nextStep"] == record["gestures"] == 3
    assert record["nativeReady"] is False and record["hardwareQualified"] is False
    assert old_path.read_bytes() == old_bytes
    assert module._read(_journal(path, plan))[0] == record
    assert reader.current["dirty"] is True
    observed = [
        event
        for event in cast(list[dict[str, object]], record["events"])
        if event["kind"] == "observed"
    ]
    assert len(observed) == 4
    assert any(
        delta["path"].endswith("LastScene")
        for delta in cast(list[dict[str, object]], _d(observed[1]["data"])["deltas"])
    )


@pytest.mark.parametrize(
    "field,value",
    [
        ("scope", "scene_ram_trial"),
        ("physical_labels_confirmed", False),
        ("three_short_presses_confirmed", 1),
        ("prior_review_hash", "f" * 64),
    ],
)
def test_consent_rejected_before_device_reads(tmp_path: Path, field: str, value: object) -> None:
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
    "fault", ["envelope", "sequence", "budget", "software", "same_baseline", "old_promoted"]
)
def test_changed_contract_or_missing_evidence_is_refused(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    if fault == "envelope":
        _d(plan["envelope"])["Gain"] = {"type": "number"}
    elif fault == "sequence":
        cast(list[object], plan["sequence"]).reverse()
        _d(cast(list[object], plan["sequence"])[0])["On"] = True
    elif fault == "budget":
        _d(plan["budgets"])["puts"] = 1
    elif fault == "software":
        _d(plan["software"])["scene_witness.py"] = "f" * 64
    elif fault == "same_baseline":
        plan["baseline"] = [cast(list[object], plan["baseline"])[0]] * 2
    else:
        old_path = Path(str(_d(plan["oldUnknownJournal"])["path"]))
        old = json.loads(old_path.read_bytes())
        old["state"] = "returned_verified"
        old["journalHash"] = module._seal(old, "journalHash")
        plan["oldUnknownJournal"] = _pin(old_path, old)
    _seal(path, plan)
    reader = _reader(plan)
    assert module.validate_scene_witness_plan(plan)
    with pytest.raises(ValueError):
        _start(path, plan, reader)
    assert reader.reads == 0


@pytest.mark.parametrize(
    "fault", ["gain", "dirty", "color", "label", "last_scene", "state", "type_bool"]
)
def test_unreviewed_delta_stops_without_next_challenge(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    snap = _d(reader.current["snapshot"])
    fs = _d(snap["footswitch"])
    _d(_d(snap["blocks"])["Amp"])["On"] = False
    if fault == "gain":
        _d(_d(snap["blocks"])["Amp"])["Gain"] = 0.9
    elif fault == "dirty":
        reader.current["dirty"] = False
    else:
        key, value = {
            "color": ("FootSwitchColour1", 2),
            "label": ("FootSwitchText1", "wrong"),
            "last_scene": ("LastScene", 2),
            "state": ("SceneState1", 1),
            "type_bool": ("LastScene", False),
        }[fault]
        fs[key] = value
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["challenge"] is None and result["gestures"] == 1
    assert reader.reads == 3
    before = reader.reads
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            _journal(path, plan), checkpoint_token="old", human_report=_report("off"), reader=reader
        )
    assert reader.reads == before


def test_lost_read_has_durable_budget_and_terminal_unknown(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    reader.fail_at = 3
    result = _advance(path, plan, record, reader, "off")
    assert result["state"] == "unknown" and result["readCount"] == 3
    assert "sensitive" not in json.dumps(result)
    assert module._read(_journal(path, plan))[0] == result


def test_no_effect_cannot_pass_on_human_ack_and_reads_are_bounded(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = module.observe_scene_witness(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("off"),
        reader=reader,
    )
    assert result["state"] == "unknown" and result["readCount"] == 14
    assert module._read(_journal(path, plan))[0] == result


def test_copied_journal_and_consumed_challenge_are_refused(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    token = str(_d(record["challenge"])["token"])
    clone = tmp_path / "copy"
    shutil.copytree(_journal(path, plan).parent, clone)
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            clone / "journal.json",
            checkpoint_token=token,
            human_report=_report("off"),
            reader=reader,
        )
    assert reader.reads == 2
    record = _advance(path, plan, record, reader, "off")
    reads = reader.reads
    with pytest.raises(ValueError):
        module.observe_scene_witness(
            _journal(path, plan), checkpoint_token=token, human_report=_report("on"), reader=reader
        )
    assert reader.reads == reads and record["state"] == "awaiting_on"
