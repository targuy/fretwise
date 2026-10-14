"""Scene RAM trials use independent in-memory device behavior and synthetic consent."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_qualification as module
from fretwise.rig_research.resources import content_hash
from tests.test_rig_qualification import SOURCE_ID, TARGET_ID, TARGET_NAME, make_state


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _pin(path: Path, value: object) -> dict[str, object]:
    raw = json.dumps(value, ensure_ascii=False).encode()
    path.write_bytes(raw)
    return {
        "path": str(path),
        "fileSha256": hashlib.sha256(raw).hexdigest(),
        "documentSha256": content_hash(value),
    }


def _state(scratch: bool = False) -> dict[str, object]:
    result = make_state(TARGET_ID, TARGET_NAME) if scratch else make_state()
    fs: dict[str, object] = {
        "ModeNew1": 0,
        "ModeNew2": 0,
        "UserFootSwitchText1": "",
        "UserFootSwitchText2": "",
        "LastScene": -1,
        "LastSceneState": 0,
        "Module10": "Tempo",
        "Operation10": "Tap",
        "FootSwitchText1": "",
        "FootSwitchText2": "",
    }
    for i in (1, 2):
        fs.update(
            {
                f"SceneNumberOfStates{i}": 1,
                f"SceneState{i}": 0,
                f"SceneDoubleSwitch{i}": 0,
                f"ScenePathSwitch{i}": 0,
                f"SceneExtAmp{i}": 0,
                f"SceneMIDIOut{i}": "",
                f"SceneActive{i}": False,
            }
        )
        for slot in range(1, 15):
            fs.update(
                {
                    f"Scene{i}_{slot}_Mode": 0,
                    f"Scene{i}_{slot}_Effect": "Amp" if slot == 6 else "Empty Slot",
                    f"Scene{i}Slot{slot}Preset": "No Preset" if slot == 6 else "",
                }
            )
    _d(result["snapshot"])["footswitch"] = fs
    return result


def _seal(path: Path, plan: dict[str, object]) -> None:
    plan["reviewHash"] = content_hash({k: v for k, v in plan.items() if k != "reviewHash"})
    path.write_text(json.dumps(plan), encoding="utf-8")


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    meta: dict[str, object] = {}
    for i in (1, 2):
        meta[f"ModeNew{i}"] = {
            "type": "integer",
            "minimum": 0,
            "maximum": 2,
            "x-options": {"strings": ["Toggle", "Hold", "Scene"]},
        }
        meta[f"UserFootSwitchText{i}"] = {"type": "string"}
        meta[f"Scene{i}_6_Mode"] = {"type": "integer", "minimum": 0, "maximum": 2}
    bundle = tmp_path / "editor.js"
    bundle.write_text('e[e["NO CHANGE"]=0]="NO CHANGE",e[e.ON=1]="ON",e[e.OFF=2]="OFF"')
    plan: dict[str, object] = {
        "schemaVersion": module.PLAN_SCHEMA,
        "mode": "fixture",
        "ready": True,
        "target": {"module": "Amp", "slot": 6, "path": "/Evil/Engine/Patch/Amp"},
        "access": {
            "bank": "A",
            "offButton": "left",
            "onButton": "middle",
            "offLabel": "FW QA OFF",
            "onLabel": "FW QA ON",
            "tempoReservation": "right",
            "tunerReservation": "separate",
        },
        "backups": {
            name: [_pin(tmp_path / f"{name}-{i}.json", _state(name == "scratch")) for i in (1, 2)]
            for name in ("source", "scratch")
        },
        "metadata": {
            "device": _d(_state()["snapshot"])["device"],
            "amp": _pin(tmp_path / "amp-meta.json", {"properties": {"On": {"type": "boolean"}}}),
            "footswitch": _pin(tmp_path / "fs-meta.json", {"properties": meta}),
        },
        "editorBundle": {
            "path": str(bundle),
            "fileSha256": hashlib.sha256(bundle.read_bytes()).hexdigest(),
        },
        "derived": {step: [] for step in module._STEPS},
        "returnStrategy": "inverse_reload",
        "budgets": dict(module._BUDGET),
    }
    path = tmp_path / "plan.json"
    _seal(path, plan)
    return path, plan


@dataclass
class FakeSceneDevice:
    """Independent device model; no compiled expected state is used as its output."""

    journal: Path
    mode: str = "fixture"
    source: dict[str, object] = field(default_factory=_state)
    scratch: dict[str, object] = field(default_factory=lambda: _state(True))
    current: dict[str, object] = field(default_factory=_state)
    calls: list[dict[str, object]] = field(default_factory=list)
    reads: int = 0
    fail_at: int | None = None
    partial_put: bool = False
    derived_dirty: bool = False
    actual_modes_reversed: bool = False
    unexpected_gain: bool = False
    read_failure: bool = False
    acknowledgement: object = True

    def _reserved(self, operation: dict[str, object]) -> None:
        record = json.loads(self.journal.read_text())
        assert record["state"] == "unknown" and record["pending"] is not None
        self.calls.append(operation)

    def _maybe_fail(self) -> None:
        if len(self.calls) == self.fail_at:
            raise TimeoutError("Lost after an effect; private details must not be logged")

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        if self.read_failure:
            raise OSError("Read failed")
        out = deepcopy(self.current)
        _d(out["snapshot"])["cpuPercent"] = float(self.reads % 100)
        return out

    def load_rig(self, rig_id: str) -> bool:
        self._reserved({"load": rig_id})
        assert rig_id in {SOURCE_ID, TARGET_ID}
        self.current = deepcopy(self.source if rig_id == SOURCE_ID else self.scratch)
        self._maybe_fail()
        return cast(bool, self.acknowledgement)

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        self._reserved({"path": path, "values": deepcopy(values)})
        assert _d(_d(self.current["snapshot"])["rig"])["id"] == TARGET_ID
        if path == "/Evil/Engine/Patch/Amp":
            assert set(values) == {"On"} and type(values["On"]) is bool
            _d(_d(_d(self.current["snapshot"])["blocks"])["Amp"]).update(values)
        else:
            assert path == "/Evil/Engine/FootSwitch" and len(values) == 6
            fs = _d(_d(self.current["snapshot"])["footswitch"])
            for key, value in values.items():
                fs[key] = value
                if self.partial_put:
                    raise TimeoutError("Only first property applied")
        if self.derived_dirty:
            self.current["dirty"] = True
        if self.unexpected_gain:
            _d(_d(_d(self.current["snapshot"])["blocks"])["Amp"])["Gain"] = 0.9
        self._maybe_fail()

    def press(self, action: str) -> None:
        record = json.loads(self.journal.read_text())
        assert record["state"] == "awaiting_" + action
        assert record["challenge"]["action"] == action
        if action == "access":
            return
        fs = _d(_d(self.current["snapshot"])["footswitch"])
        index = 2 if action == "on" else 1
        mode = fs[f"Scene{index}_6_Mode"]
        expected = mode == (2 if self.actual_modes_reversed else 1)
        _d(_d(_d(self.current["snapshot"])["blocks"])["Amp"])["On"] = expected


def _fake(tmp_path: Path, plan: dict[str, object]) -> FakeSceneDevice:
    return FakeSceneDevice(tmp_path / "journals" / str(plan["reviewHash"]) / "journal.json")


def _auth(plan: dict[str, object], **changes: object) -> module.SceneTrialAuthorization:
    args: dict[str, object] = {
        "review_hash": plan["reviewHash"],
        "scope": "scene_ram_trial",
        "source_saved_confirmed": True,
        "scratch_saved_confirmed": True,
        "experimental_scene_changes_confirmed": True,
        "operator": "Synthetic operator",
    }
    args.update(changes)
    return module.SceneTrialAuthorization(**args)  # type: ignore[arg-type]


def _start(path: Path, plan: dict[str, object], fake: FakeSceneDevice) -> dict[str, object]:
    return module.start_scene_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=fake
    )


def _advance(fake: FakeSceneDevice, record: dict[str, object], action: str) -> dict[str, object]:
    fake.press(action)
    return module.advance_scene_trial(
        fake.journal,
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_observation=module.SceneHumanObservation(
            action, "A", "left", "middle", "FW QA OFF", "FW QA ON", True, "Synthetic operator"
        ),
        transport=fake,
    )


def _gestures(fake: FakeSceneDevice, record: dict[str, object]) -> dict[str, object]:
    for action in ("access", "off", "on", "off_again"):
        record = _advance(fake, record, action)
    return record


def test_complete_fixture_trial_pauses_for_real_reports_and_restores_exactly(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    assert module.validate_scene_trial_plan(plan) == []
    record = _start(path, plan, fake)
    assert record["state"] == "awaiting_access" and len(fake.calls) == 4
    record = _gestures(fake, record)
    assert record["state"] == "awaiting_restore"
    assert _d(_d(_d(fake.current["snapshot"])["blocks"])["Amp"])["On"] is False
    result = module.restore_scene_trial(
        fake.journal, checkpoint_token=str(_d(record["challenge"])["token"]), transport=fake
    )
    assert result["state"] == "returned_verified", result["lastError"]
    assert result["counts"] == {"loads": 3, "puts": 5, "gestures": 3}
    assert result["trialObservationComplete"] is True and result["sourceReturned"] is True
    assert result["nativeReady"] is False and result["mode"] == "fixture"
    assert result["scratchReloadVerified"] is True
    assert fake.calls[4] == {"path": "/Evil/Engine/Patch/Amp", "values": {"On": True}}
    assert module._read_trial(fake.journal)[0] == result
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(fake.journal, checkpoint_token="invalid", transport=fake)


@pytest.mark.parametrize(
    "field,value",
    [
        ("scope", "load_only"),
        ("source_saved_confirmed", False),
        ("scratch_saved_confirmed", 1),
        ("experimental_scene_changes_confirmed", None),
        ("review_hash", "f" * 64),
    ],
)
def test_scene_consent_is_separate_and_strict_before_io(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    with pytest.raises(module.SceneTrialRefused):
        module.start_scene_trial(
            path,
            journal_root=tmp_path / "journals",
            authorization=_auth(plan, **{field: value}),
            transport=fake,
        )
    assert not fake.calls and fake.reads == 0


@pytest.mark.parametrize(
    "fault",
    [
        "not_ready",
        "extra",
        "discard",
        "save",
        "metadata",
        "amp_slot",
        "nonneutral",
        "missing_delta",
        "wildcard",
        "backup",
    ],
)
def test_incomplete_or_expanded_plan_refused_before_io(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    if fault == "not_ready":
        plan["ready"] = False
    elif fault == "extra":
        plan["nativeReady"] = True
    elif fault == "discard":
        plan["returnStrategy"] = "discard_empty_reload"
    elif fault == "save":
        _d(plan["budgets"])["save"] = 1
    elif fault == "metadata":
        _d(_d(plan["metadata"])["device"])["appVersion"] = "old"
    elif fault == "amp_slot":
        _d(plan["target"])["slot"] = True
    elif fault == "missing_delta":
        _d(plan["derived"]).pop("configure")
    elif fault == "wildcard":
        _d(plan["derived"])["configure"] = [
            {"scope": "footswitch", "property": "*", "before": 0, "after": 1, "basis": "hypothesis"}
        ]
    elif fault == "backup":
        (tmp_path / "scratch-1.json").write_text("{}")
    else:
        for i in (1, 2):
            state = _state(True)
            _d(_d(state["snapshot"])["footswitch"])["Scene1_2_Mode"] = 1
            cast(list, _d(plan["backups"])["scratch"])[i - 1] = _pin(
                tmp_path / f"scratch-{i}.json", state
            )
    _seal(path, plan)
    fake = _fake(tmp_path, plan)
    assert module.validate_scene_trial_plan(plan)
    with pytest.raises(ValueError):
        _start(path, plan, fake)
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize("fail_at", range(1, 9))
def test_each_lost_mutation_response_is_terminal_without_inverse_or_replay(
    tmp_path: Path, fail_at: int
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    fake.fail_at = fail_at
    record = _start(path, plan, fake)
    if fail_at > 4:
        record = _gestures(fake, record)
        record = module.restore_scene_trial(
            fake.journal, checkpoint_token=str(_d(record["challenge"])["token"]), transport=fake
        )
    assert record["state"] == "unknown" and len(fake.calls) == fail_at
    assert "private details" not in json.dumps(record)
    before = deepcopy(fake.calls)
    with pytest.raises(module.SceneTrialRefused):
        _start(path, plan, fake)
    with pytest.raises(module.SceneTrialRefused):
        module.restore_scene_trial(fake.journal, checkpoint_token="invalid", transport=fake)
    reconciled = module.reconcile_scene_trial(fake.journal, transport=fake)
    assert reconciled["state"] == "unknown" and reconciled["automaticRetryAllowed"] is False
    assert fake.calls == before


def test_partial_six_property_put_remains_unknown_and_never_applies_inverse(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    fake.partial_put = True
    record = _start(path, plan, fake)
    assert record["state"] == "unknown" and len(fake.calls) == 4
    fs = _d(_d(fake.current["snapshot"])["footswitch"])
    assert fs["ModeNew1"] == 2 and fs["ModeNew2"] == 0


def test_acknowledging_gesture_without_device_effect_does_not_qualify(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    record = _advance(fake, _start(path, plan, fake), "access")
    fake.actual_modes_reversed = True
    record = _advance(fake, record, "off")
    assert record["state"] == "unknown" and record["trialObservationComplete"] is False
    assert len(fake.calls) == 4


def test_declared_dirty_delta_is_compared_but_blocks_return_without_discard(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    _d(plan["derived"])["bypass_off"] = [
        {
            "scope": "dirty",
            "property": "dirty",
            "before": False,
            "after": True,
            "basis": "hypothesis",
        }
    ]
    _seal(path, plan)
    fake = _fake(tmp_path, plan)
    fake.derived_dirty = True
    record = _gestures(fake, _start(path, plan, fake))
    record = module.restore_scene_trial(
        fake.journal, checkpoint_token=str(_d(record["challenge"])["token"]), transport=fake
    )
    assert (
        record["state"] == "unknown"
        and record["lastError"] == "restoration_dirty_or_dialog_no_discard_authorized"
    )
    assert record["counts"] == {"loads": 1, "puts": 5, "gestures": 3}
    assert _d(_d(_d(fake.current["snapshot"])["blocks"])["Amp"])["On"] is True


def test_complete_state_diff_catches_gain_outside_target(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    fake.unexpected_gain = True
    record = _start(path, plan, fake)
    assert record["state"] == "unknown" and len(fake.calls) == 2


def test_replayed_or_wrong_human_challenge_cannot_advance(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    record = _start(path, plan, fake)
    old = str(_d(record["challenge"])["token"])
    record = _advance(fake, record, "access")
    reads = fake.reads
    with pytest.raises(module.SceneTrialRefused):
        module.advance_scene_trial(
            fake.journal,
            checkpoint_token=old,
            human_observation=module.SceneHumanObservation(
                "off", "A", "left", "middle", "FW QA OFF", "FW QA ON", True, "Operator"
            ),
            transport=fake,
        )
    assert fake.reads == reads and record["state"] == "awaiting_off"


def test_modified_backup_between_checkpoints_cannot_mutate_or_advance(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    record = _start(path, plan, fake)
    (tmp_path / "scratch-1.json").write_text("{}")
    with pytest.raises(module.SceneTrialRefused):
        _advance(fake, record, "access")
    assert len(fake.calls) == 4


def test_hardware_adapter_cannot_pass_a_fixture_plan(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    fake.mode = "hardware"
    with pytest.raises(module.SceneTrialRefused):
        _start(path, plan, fake)
    assert fake.reads == 0


def test_fsync_failure_before_attempt_never_calls_device(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)

    def fail(fd: int) -> None:
        raise OSError("No durable journal")

    monkeypatch.setattr(module.os, "fsync", fail)
    with pytest.raises(OSError):
        _start(path, plan, fake)
    assert fake.calls == [] and fake.reads == 0


def test_native_metadata_extra_fields_are_preserved_and_admitted(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    _d(plan["metadata"])["amp"] = _pin(
        tmp_path / "amp-meta.json",
        {"properties": {"On": {"type": "boolean", "default": True}}, "native": "retained"},
    )
    _seal(path, plan)
    assert module.validate_scene_trial_plan(plan) == []


def test_load_settles_after_raw_chain_publication_and_retains_every_capture(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def transient() -> dict[str, object]:
        raw = original()
        if fake.reads in (3, 4):
            _d(raw["chainProperties"])["ModuleType6"] = 0
        return raw

    monkeypatch.setattr(fake, "read_state", transient)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    record = _start(path, plan, fake)
    assert record["state"] == "awaiting_access"
    events = cast(list[dict[str, object]], record["events"])
    captures = [
        _d(event["data"])
        for event in events
        if event["kind"] == "capture" and _d(event["data"])["label"] == "after:load_scratch"
    ]
    assert len(captures) == 4
    raw = json.loads((fake.journal.parent / str(captures[0]["file"])).read_bytes())
    assert raw["chainProperties"]["ModuleType6"] == 0
    assert raw["snapshot"]["chain"][5]["moduleType"] != 0
    assert module._read_trial(fake.journal)[0] == record


@pytest.mark.parametrize("fault", ["dirty", "dialog", "identity", "firmware", "never_settles"])
def test_post_load_settling_is_bounded_and_stops_dangerous_identity_or_guards(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    fault: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def faulty() -> dict[str, object]:
        raw = original()
        if fake.reads > 2:
            if fault == "dirty":
                raw["dirty"] = True
            elif fault == "dialog":
                raw["dialogOpen"] = True
            elif fault == "identity":
                _d(_d(raw["snapshot"])["rig"])["id"] = "third-rig"
            elif fault == "firmware":
                _d(_d(raw["snapshot"])["device"])["appVersion"] = "unexpected"
            else:
                _d(raw["chainProperties"])["EffectType4"] = 3
        return raw

    monkeypatch.setattr(fake, "read_state", faulty)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    record = _start(path, plan, fake)
    assert record["state"] == "unknown" and len(fake.calls) == 1
    assert fake.reads == (14 if fault == "never_settles" else 3)
    assert module._read_trial(fake.journal)[0] == record


def test_second_unstable_guard_read_is_also_retained(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def unstable() -> dict[str, object]:
        raw = original()
        if fake.reads == 2:
            _d(_d(_d(raw["snapshot"])["blocks"])["Amp"])["Gain"] = 0.8
        return raw

    monkeypatch.setattr(fake, "read_state", unstable)
    record = _start(path, plan, fake)
    assert record["state"] == "unknown" and fake.calls == []
    events = cast(list[dict[str, object]], record["events"])
    assert len([item for item in events if item["kind"] == "capture"]) == 2
    assert module._read_trial(fake.journal)[0] == record


def test_load_read_timeout_does_not_restart_settling_or_repeat_mutation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(tmp_path, plan)
    original = fake.read_state

    def failed() -> dict[str, object]:
        raw = original()
        if fake.reads == 4:
            raise TimeoutError("Read response lost")
        return raw

    monkeypatch.setattr(fake, "read_state", failed)
    record = _start(path, plan, fake)
    assert record["state"] == "unknown" and fake.reads == 4 and len(fake.calls) == 1
    assert module._read_trial(fake.journal)[0] == record
