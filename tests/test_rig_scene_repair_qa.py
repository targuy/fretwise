"""Offline adversarial checks for the explicitly authorized two-PUT scene repair."""

from __future__ import annotations

import hashlib
import json
import shutil
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_repair as module
from tests.test_rig_scene_qualification import _d, _pin, _seal
from tests.test_rig_scene_repair import _apply, _auth, _fake, _journal, _plan


@pytest.mark.parametrize(
    "field,value",
    [("two_puts_confirmed", False), ("scope", "scene_human_witness"), ("operator", " ")],
)
def test_missing_authorization_does_not_read_write_or_reserve(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    before = {str(item): item.read_bytes() for item in tmp_path.rglob("*.json")}
    with pytest.raises(ValueError):
        module.apply_scene_repair(
            path,
            journal_root=tmp_path / "journals",
            authorization=_auth(plan, **{field: value}),
            transport=fake,
        )
    assert fake.reads == 0 and fake.calls == []
    assert {str(item): item.read_bytes() for item in tmp_path.rglob("*.json")} == before


@pytest.mark.parametrize(
    "field,value",
    [
        ("UserFootSwitchText1", "original user label"),
        ("UserFootSwitchText2", "prior"),
        ("Scene1_6_Mode", 1),
        ("Scene2_6_Mode", 2),
        ("Scene1_6_Mode", False),
    ],
)
def test_cleanup_values_must_be_proven_by_neutral_original_backup(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    pins = cast(list[dict[str, object]], plan["originalScratch"])
    for index, pin in enumerate(pins):
        backup = Path(str(pin["path"]))
        state = json.loads(backup.read_bytes())
        state["snapshot"]["footswitch"][field] = value
        pins[index] = _pin(backup, state)
    _seal(path, plan)
    assert module.validate_scene_repair_plan(plan)
    fake = _fake(path, plan)
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize("group", ["baseline", "originalScratch"])
def test_one_capture_cannot_be_presented_as_two(tmp_path: Path, group: str) -> None:
    path, plan = _plan(tmp_path)
    plan[group] = [cast(list[object], plan[group])[0]] * 2
    _seal(path, plan)
    assert module.validate_scene_repair_plan(plan)


@pytest.mark.parametrize("fault", ["extra", "missing", "bool_integer", "wrong_index", "order"])
def test_resealed_payload_cannot_expand_or_change_exact_two_calls(
    tmp_path: Path, fault: str
) -> None:
    path, plan = _plan(tmp_path)
    operations = cast(list[dict[str, object]], plan["operations"])
    values = _d(operations[1]["values"])
    if fault == "extra":
        values["Module10"] = "Unassigned"
    elif fault == "missing":
        del values["Scene1_6_Mode"]
    elif fault == "bool_integer":
        values["Scene1_6_Mode"] = False
    elif fault == "wrong_index":
        values["ModeNew9"] = values.pop("ModeNew8")
    else:
        operations.reverse()
    _seal(path, plan)
    fake = _fake(path, plan)
    assert module.validate_scene_repair_plan(plan)
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert fake.reads == 0 and fake.calls == []


@pytest.mark.parametrize(
    "maximum", [None, True, "2", 10**1000], ids=["null", "bool", "string", "huge"]
)
def test_invalid_native_bounds_return_validation_errors_without_overflow(
    tmp_path: Path, maximum: object
) -> None:
    path, plan = _plan(tmp_path)
    metadata = _d(plan["metadata"])
    target = Path(str(_d(metadata["footswitch"])["path"]))
    document = json.loads(target.read_bytes())
    document["properties"]["ModeNew7"]["maximum"] = maximum
    raw = json.dumps(document, sort_keys=True, separators=(",", ":")).encode()
    target.write_bytes(raw)
    metadata["footswitch"] = {
        "path": str(target),
        "fileSha256": hashlib.sha256(raw).hexdigest(),
        "documentSha256": hashlib.sha256(raw).hexdigest(),
    }
    _seal(path, plan)
    assert module.validate_scene_repair_plan(plan)


@pytest.mark.parametrize("read", range(1, 9))
def test_every_read_failure_has_durable_attempt_and_no_later_write(
    tmp_path: Path, read: int
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_read = read
    result = _apply(path, plan, fake)
    expected_calls = 0 if read <= 2 else 1 if read <= 6 else 2
    assert result["state"] == "unknown" and result["reads"] == read
    assert result["puts"] == len(fake.calls) == expected_calls
    assert result["configurationVerified"] is False
    assert all(
        result[field] == 0 for field in ("loads", "gestures", "save", "discard", "compensation")
    )
    assert "Private diagnostic" not in json.dumps(result)
    journal_bytes = _journal(path, plan).read_bytes()
    before = fake.reads, deepcopy(fake.calls)
    with pytest.raises(ValueError):
        module.apply_scene_repair(
            path,
            journal_root=tmp_path / "another-journal-directory",
            authorization=_auth(plan),
            transport=fake,
        )
    assert (fake.reads, fake.calls) == before
    assert _journal(path, plan).read_bytes() == journal_bytes


@pytest.mark.parametrize(
    "fault",
    ["effect_type", "pc", "library", "footswitch", "device", "dialog", "dirty"],
)
def test_complete_second_guard_stops_before_footswitch_write_on_any_drift(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def drift() -> dict[str, object]:
        if fake.reads == 4:
            snapshot = _d(fake.current["snapshot"])
            if fault == "effect_type":
                _d(fake.current["chainProperties"])["EffectType4"] = 3
            elif fault == "pc":
                _d(snapshot["rig"])["programChange"] = 100
            elif fault == "library":
                cast(list[object], fake.current["library"]).pop()
            elif fault == "footswitch":
                _d(snapshot["footswitch"])["SceneNumberOfStates7"] = 2
            elif fault == "device":
                _d(snapshot["device"])["appVersion"] = "other-version"
            elif fault == "dialog":
                fake.current["dialogOpen"] = True
            else:
                fake.current["dirty"] = False
        return original()

    monkeypatch.setattr(fake, "read_state", drift)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and len(fake.calls) == 1
    assert result["failure"] == {"stage": "guard", "index": 1, "reason": "not_proven"}
    assert fake.reads == 6
    assert (_journal(path, plan).parent / "capture-05.json").exists()


def test_transient_unreviewed_publication_stops_even_if_later_state_could_be_valid(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def outlier() -> dict[str, object]:
        result = original()
        if fake.reads == 7:
            _d(_d(result["snapshot"])["footswitch"])["FootSwitchColour7"] = 2
        return result

    monkeypatch.setattr(fake, "read_state", outlier)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["completed"] == 1
    assert len(fake.calls) == 2 and fake.reads == 7
    captured = json.loads((_journal(path, plan).parent / "capture-06.json").read_bytes())
    assert captured["snapshot"]["footswitch"]["FootSwitchColour7"] == 2


def test_unstable_native_display_never_claims_configuration_verified(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def oscillating() -> dict[str, object]:
        result = original()
        if fake.reads >= 7:
            _d(_d(result["snapshot"])["footswitch"])["FootSwitchColour7"] = (
                1 if fake.reads % 2 else -1
            )
        return result

    monkeypatch.setattr(fake, "read_state", oscillating)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["completed"] == 1
    assert fake.reads == 18 and len(fake.calls) == 2
    captures = list(_journal(path, plan).parent.glob("capture-*.json"))
    assert len(captures) == 18


def test_plan_copy_cannot_create_another_two_put_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_after = 1
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown"
    copied_dir = tmp_path / "copy"
    copied_dir.mkdir()
    copied = copied_dir / path.name
    shutil.copyfile(path, copied)
    before = fake.reads, deepcopy(fake.calls)
    with pytest.raises(ValueError):
        module.apply_scene_repair(
            copied,
            journal_root=copied_dir / "journals",
            authorization=_auth(plan),
            transport=fake,
        )
    assert (fake.reads, fake.calls) == before


@pytest.mark.parametrize("target_name", ["plan", "original", "metadata", "reservation"])
def test_local_evidence_changed_during_guard_prevents_first_put(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target_name: str
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state
    target = {
        "plan": path,
        "original": Path(str(cast(list[dict[str, object]], plan["originalScratch"])[0]["path"])),
        "metadata": Path(str(_d(_d(plan["metadata"])["footswitch"])["path"])),
        "reservation": tmp_path / "current" / ".scene-repair.started.json",
    }[target_name]

    def mutate_proof() -> dict[str, object]:
        result = original()
        if fake.reads == 2:
            target.write_bytes(target.read_bytes() + b" ")
        return result

    monkeypatch.setattr(fake, "read_state", mutate_proof)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["puts"] == 0
    assert fake.calls == [] and fake.reads == 2


def test_interrupt_after_first_native_effect_never_sends_second_put_or_replays(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.set_properties

    def interrupted(path: str, values: dict[str, object]) -> None:
        original(path, values)
        raise KeyboardInterrupt("After native mutation")

    monkeypatch.setattr(fake, "set_properties", interrupted)
    with pytest.raises(KeyboardInterrupt):
        _apply(path, plan, fake)
    record = json.loads(_journal(path, plan).read_bytes())
    assert record["state"] == "unknown" and record["puts"] == 1
    assert record["completed"] == 0 and len(fake.calls) == 1
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert len(fake.calls) == 1 and fake.reads == 2


def test_adapter_constructs_no_client_and_forbids_nonexact_scope_before_io(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    fake = _fake(path, plan)
    fake.mode = "hardware"
    adapter = module.CoreSceneRepairTransport(fake, fake, plan)
    assert fake.reads == 0 and fake.calls == []
    assert not any(hasattr(adapter, name) for name in ("invoke", "load_rig", "save", "discard"))
    operation = cast(list[dict[str, object]], plan["operations"])[1]
    for target, values in [
        ("/Evil/Engine/FootSwitch", _d(operation["values"])),
        ("/Evil/Engine/Patch/Amp", {"On": 1}),
        ("/Evil/API/Rigs", {"loadedID": "other"}),
        ("/Evil/Engine/Patch/Amp", {"On": True, "Gain": 0.5}),
    ]:
        with pytest.raises(ValueError):
            adapter.set_properties(target, values)
    assert fake.reads == 0 and fake.calls == []


def test_zero_uncertainty_flags_cannot_be_inferred_from_fixture_success(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    record = _apply(path, plan, fake)
    assert record["configurationVerified"] is True
    assert record["physicalMappingQualified"] is False
    assert record["nativeReady"] is False
    assert record["hardwareQualified"] is False
    assert all(record[key] == 0 for key in ("gestures", "loads", "save", "discard", "compensation"))
    assert fake.current["dirty"] is True
