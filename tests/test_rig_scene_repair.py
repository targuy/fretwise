"""Two-property-call repair tested with independent native RAM behavior only."""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_repair as module
from tests.test_rig_scene_qualification import _d, _pin, _seal, _state


def _original() -> dict[str, object]:
    original = _state(True)
    fs = _d(_d(original["snapshot"])["footswitch"])
    for index in (1, 2, 7, 8):
        fs.update(
            {
                f"Module{index}": "Unassigned",
                f"Operation{index}": "",
                f"ModeNew{index}": 0,
                f"UserFootSwitchText{index}": "",
                f"FootSwitchText{index}": "",
                f"FootSwitchColour{index}": -1,
                f"FootSwitchOn{index}": False,
                f"SceneNumberOfStates{index}": 1,
                f"SceneState{index}": 0,
                f"SceneDoubleSwitch{index}": 0,
                f"ScenePathSwitch{index}": 0,
                f"SceneExtAmp{index}": 0,
                f"SceneMIDIOut{index}": "",
                f"SceneActive{index}": False,
            }
        )
        for slot in range(1, 15):
            fs.update(
                {
                    f"Scene{index}_{slot}_Mode": 0,
                    f"Scene{index}_{slot}_Effect": "Amp" if slot == 6 else "Empty Slot",
                    f"Scene{index}Slot{slot}Preset": "No Preset" if slot == 6 else "",
                }
            )
    return original


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    current_dir = tmp_path / "current"
    current_dir.mkdir()
    original = _original()
    baseline = deepcopy(original)
    baseline["dirty"] = True
    _d(_d(_d(baseline["snapshot"])["blocks"])["Amp"])["On"] = False
    _d(_d(baseline["snapshot"])["footswitch"]).update(
        {
            "UserFootSwitchText1": "FW QA OFF",
            "UserFootSwitchText2": "FW QA ON",
            "Scene1_6_Mode": 2,
            "Scene2_6_Mode": 1,
        }
    )
    fs_meta: dict[str, object] = {}
    for index in (1, 2, 7, 8):
        fs_meta[f"UserFootSwitchText{index}"] = {"type": "string"}
        fs_meta[f"Scene{index}_6_Mode"] = {"type": "integer", "minimum": 0, "maximum": 2}
    for index in (7, 8):
        fs_meta[f"ModeNew{index}"] = {
            "type": "integer",
            "minimum": 0,
            "maximum": 2,
            "x-options": {"strings": ["Toggle", "Hold", "Scene"]},
        }
        fs_meta[f"FootSwitchText{index}"] = {"type": "string"}
        fs_meta[f"FootSwitchColour{index}"] = {"type": "integer", "minimum": -1, "maximum": 13}
    plan: dict[str, object] = {
        "schemaVersion": module.PLAN_SCHEMA,
        "mode": "fixture",
        "software": module.software_hashes(),
        "baseline": [_pin(current_dir / f"state-{i}.json", baseline) for i in (1, 2)],
        "originalScratch": [_pin(tmp_path / f"original-{i}.json", original) for i in (1, 2)],
        "metadata": {
            "device": _d(original["snapshot"])["device"],
            "amp": _pin(
                tmp_path / "amp-meta.json",
                {"properties": {"On": {"type": "boolean", "default": True}}},
            ),
            "footswitch": _pin(tmp_path / "fs-meta.json", {"properties": fs_meta}),
        },
        "target": {"module": "Amp", "path": "/Evil/Engine/Patch/Amp", "slot": 6},
        "mapping": dict(module.MAPPING),
        "operations": [
            {"path": "/Evil/Engine/Patch/Amp", "values": {"On": True}},
            {
                "path": "/Evil/Engine/FootSwitch",
                "values": {
                    "UserFootSwitchText1": "",
                    "UserFootSwitchText2": "",
                    "Scene1_6_Mode": 0,
                    "Scene2_6_Mode": 0,
                    "ModeNew7": 2,
                    "ModeNew8": 2,
                    "UserFootSwitchText7": "FW QA OFF",
                    "UserFootSwitchText8": "FW QA ON",
                    "Scene7_6_Mode": 2,
                    "Scene8_6_Mode": 1,
                },
            },
        ],
        "publication": dict(module.PUBLICATION),
        "budgets": dict(module.BUDGETS),
    }
    path = tmp_path / "repair-plan.json"
    _seal(path, plan)
    return path, plan


def _journal(path: Path, plan: dict[str, object]) -> Path:
    return path.parent / "journals" / str(plan["reviewHash"]) / "journal.json"


@dataclass
class FakeRepairDevice:
    """Simulate independent native changes and delayed label/color publication."""

    current: dict[str, object]
    journal: Path
    mode: str = "fixture"
    calls: list[dict[str, object]] = field(default_factory=list)
    reads: int = 0
    fail_after: int | None = None
    fail_read: int | None = None
    partial: bool = False
    publication_delay: int = 0
    publication_pending: bool = False
    drift_read: int | None = None

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        if self.reads == self.fail_read:
            raise TimeoutError("Private diagnostic must never be copied")
        if self.publication_pending:
            if self.publication_delay == 0:
                _d(_d(self.current["snapshot"])["footswitch"]).update(
                    {
                        "FootSwitchText7": "FW QA OFF",
                        "FootSwitchText8": "FW QA ON",
                        "FootSwitchColour7": 1,
                        "FootSwitchColour8": 1,
                    }
                )
                self.publication_pending = False
            else:
                self.publication_delay -= 1
        if self.reads == self.drift_read:
            _d(_d(_d(self.current["snapshot"])["blocks"])["Amp"])["Gain"] = 0.99
        raw = deepcopy(self.current)
        _d(raw["snapshot"])["cpuPercent"] = float(self.reads)
        return raw

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        journal = json.loads(self.journal.read_bytes())
        assert journal["state"] == "unknown" and journal["pending"] is not None
        assert journal["puts"] == len(self.calls) + 1
        self.calls.append({"path": path, "values": deepcopy(values)})
        if path == "/Evil/Engine/Patch/Amp":
            assert values == {"On": True} and type(values["On"]) is bool
            _d(_d(_d(self.current["snapshot"])["blocks"])["Amp"]).update(values)
        else:
            assert path == "/Evil/Engine/FootSwitch" and len(values) == 10
            fs = _d(_d(self.current["snapshot"])["footswitch"])
            for key, value in values.items():
                fs[key] = value
                if self.partial:
                    break
            if not self.partial:
                self.publication_pending = True
        if len(self.calls) == self.fail_after:
            raise TimeoutError("Native effect occurred, response lost")


def _fake(path: Path, plan: dict[str, object]) -> FakeRepairDevice:
    pin = cast(list[dict[str, object]], plan["baseline"])[0]
    return FakeRepairDevice(json.loads(Path(str(pin["path"])).read_bytes()), _journal(path, plan))


def _auth(plan: dict[str, object], **changes: object) -> module.SceneRepairAuthorization:
    values: dict[str, object] = {
        "review_hash": plan["reviewHash"],
        "scope": "scene_ram_repair",
        "two_puts_confirmed": True,
        "operator": "Synthetic operator",
    }
    values.update(changes)
    return module.SceneRepairAuthorization(**values)  # type: ignore[arg-type]


def _apply(path: Path, plan: dict[str, object], fake: FakeRepairDevice) -> dict[str, object]:
    return module.apply_scene_repair(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=fake
    )


def test_exact_two_put_repair_verifies_configuration_without_mapping_claim(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    assert module.validate_scene_repair_plan(plan) == []
    originals = {path: path.read_bytes() for path in tmp_path.glob("original-*.json")}
    result = _apply(path, plan, fake)
    assert result["state"] == "verified" and result["puts"] == result["completed"] == 2
    assert result["reads"] == 8 and fake.calls == plan["operations"]
    assert result["configurationVerified"] is True
    assert (
        result["physicalMappingQualified"]
        is result["nativeReady"]
        is result["hardwareQualified"]
        is False
    )
    assert all(result[key] == 0 for key in ("gestures", "loads", "save", "discard", "compensation"))
    assert fake.current["dirty"] is True
    assert all(path.read_bytes() == raw for path, raw in originals.items())


@pytest.mark.parametrize(
    "field,value",
    [("scope", "scene_ram_trial"), ("review_hash", "f" * 64), ("two_puts_confirmed", 1)],
)
def test_new_exact_consent_required_before_any_read(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    with pytest.raises(ValueError):
        module.apply_scene_repair(
            path,
            journal_root=tmp_path / "journals",
            authorization=_auth(plan, **{field: value}),
            transport=fake,
        )
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize(
    "fault", ["slot", "mapping", "publication", "puts", "save", "payload", "extra", "original"]
)
def test_expanded_or_unproved_plan_refused(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    if fault == "slot":
        _d(plan["target"])["slot"] = True
    elif fault == "mapping":
        _d(plan["mapping"])["basis"] = "qualified"
    elif fault == "publication":
        _d(plan["publication"])["SceneActive7"] = True
    elif fault in ("puts", "save"):
        _d(plan["budgets"])[fault] = 3
    elif fault == "payload":
        _d(_d(cast(list[object], plan["operations"])[0])["values"])["On"] = 1
    elif fault == "extra":
        plan["compensate"] = True
    else:
        original = _original()
        _d(_d(original["snapshot"])["footswitch"])["ModeNew7"] = 2
        plan["originalScratch"] = [_pin(tmp_path / f"original-{i}.json", original) for i in (1, 2)]
    _seal(path, plan)
    fake = _fake(path, plan)
    assert module.validate_scene_repair_plan(plan)
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize("operation", [1, 2])
def test_lost_write_response_terminal_unknown_without_replay(
    tmp_path: Path, operation: int
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_after = operation
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == operation
    before = (fake.reads, deepcopy(fake.calls))
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert (fake.reads, fake.calls) == before


def test_delayed_publication_is_recorded_then_verified(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.publication_delay = 3
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = _apply(path, plan, fake)
    assert result["state"] == "verified" and len(fake.calls) == 2 and fake.reads == 11
    captures = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], result["events"])
        if event["kind"] == "capture" and _d(event["data"])["label"] == "after:1"
    ]
    assert captures[0]["differences"] and captures[-1]["differences"] == []


def test_silent_partial_put_times_out_without_compensation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.partial = True
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["completed"] == 1
    assert len(fake.calls) == 2 and fake.reads == 18


def test_second_guard_rejects_unrelated_gain_before_footswitch_put(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.drift_read = 5
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == 1
    assert result["failure"] == {"stage": "guard", "index": 1, "reason": "not_proven"}


def test_core_adapter_constructor_no_io_and_only_two_exact_calls(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    fake = _fake(path, plan)
    fake.mode = "hardware"
    adapter = module.CoreSceneRepairTransport(fake, fake, plan)
    assert fake.reads == 0 and fake.calls == []
    assert not any(hasattr(adapter, name) for name in ("invoke", "load_rig", "save", "discard"))
    with pytest.raises(ValueError):
        adapter.set_properties("/Evil/Engine/Patch/Amp", {"On": False})
    result = module.apply_scene_repair(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=adapter
    )
    assert result["state"] == "verified" and len(fake.calls) == 2
    with pytest.raises(ValueError):
        adapter.set_properties("/Evil/Engine/Patch/Amp", {"On": True})
