"""Independent failure and provenance checks for one existing-scene observation."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from threading import Event
from typing import cast

import pytest

from fretwise.rig_research import existing_scene_observation as module
from tests.test_rig_existing_scene_observation import (
    FakeCore,
    _auth,
    _fake,
    _finish,
    _plan,
    _report,
    _start,
)


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _capture(path: Path) -> dict[str, object]:
    return _d(json.loads(path.read_bytes()))


@pytest.mark.parametrize(
    "block,field,value",
    [
        ("Neural_Amp_Modeler", "LoadedClone", "different.nam"),
        ("Neural_Amp_Modeler", "LightMode", False),
        ("Neural_Amp_Modeler_2", "LoadedClone", "different-kept-model.nam"),
        ("Neural_Amp_Modeler_2", "On", False),
        ("IR_(1024)", "FileName", "different-cab.wav"),
        ("IR_(1024)", "On", False),
        ("Amp", "Gain", 0.43),
        ("Cab_2", "On", False),
        ("Amp", "On", 0),
    ],
)
def test_target_or_kept_parameter_drift_is_not_hidden_by_correct_scene_indicators(
    tmp_path: Path,
    block: str,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    _d(module._blocks(fake.current)[block])[field] = value
    result = _finish(fake, paused)
    assert result["state"] == "unknown"
    assert fake.reads == 3  # The first divergent capture stops the remaining read.
    assert result["parametersObserved"] is False
    assert result["sceneAttributionCorroborated"] is False
    assert all(result[key] is False for key in module._FLAGS)
    raw = _capture(fake.journal.parent / "capture-02.json")
    assert type(_d(module._blocks(raw)[block])[field]) is type(value)
    assert _d(module._blocks(raw)[block])[field] == value


@pytest.mark.parametrize("phase", ["before", "after"])
def test_dirty_integer_is_never_coerced_to_boolean(tmp_path: Path, phase: str) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    if phase == "before":
        fake.current["dirty"] = 0
        result = _start(path, plan, fake)
        assert fake.reads == 1
    else:
        paused = _start(path, plan, fake)
        fake.human_press()
        fake.current["dirty"] = 0
        result = _finish(fake, paused)
        assert fake.reads == 3
    assert result["state"] == "unknown" and result["persistenceQualified"] is False


def test_missing_native_held_field_is_not_release_confirmation(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    del module._fs(fake.current)["FootswitchHeld6"]
    module._fs(fake.current)["FootSwitchHeld6"] = False  # Wrong casing is not an alias.
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 3


@pytest.mark.parametrize("field", ["LastScene", "FootSwitchOn1"])
def test_admissible_but_different_post_indicators_do_not_form_a_stable_pair(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    field: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    original = fake.read_state

    def differing() -> dict[str, object]:
        raw = original()
        if fake.reads == 4:
            module._fs(raw)[field] = -1 if field == "LastScene" else True
        return raw

    monkeypatch.setattr(fake, "read_state", differing)
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 4
    assert result["sceneAttributionCorroborated"] is False
    assert (fake.journal.parent / "capture-03.json").exists()


@pytest.mark.parametrize("proof", ["plan", "baseline", "metadata"])
def test_postchallenge_pin_drift_is_terminal_even_when_original_bytes_are_restored(
    tmp_path: Path,
    proof: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    targets = {
        "plan": path,
        "baseline": Path(str(_d(plan["baseline"][0])["path"])),
        "metadata": Path(str(_d(_d(plan["metadata"])["nam"])["path"])),
    }
    target = targets[proof]
    original = target.read_bytes()
    checkpoint_bytes = fake.journal.read_bytes()
    target.write_bytes(original + b" ")
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 2
    assert any(event["kind"] == "report" for event in result["events"])
    target.write_bytes(original)
    # Even a rollback of both the changed proof and the old awaiting journal
    # cannot remove the independent durable claim for this reported gesture.
    fake.journal.write_bytes(checkpoint_bytes)
    fake.human_press()
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 2


def test_resealed_unknown_journal_field_is_refused_before_post_gets(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    forged = deepcopy(paused)
    forged["ignoredQualification"] = "hardware-ready"
    module._persist(fake.journal, forged)
    (fake.journal.parent / "checkpoint.json").write_bytes(fake.journal.read_bytes())
    with pytest.raises(ValueError):
        module._read(fake.journal)
    assert fake.reads == 2


def test_capture_substitution_after_write_is_terminal(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    original = module.write_document

    def substituted(target: Path, value: dict[str, object]) -> None:
        original(target, value)
        if target.name == "capture-02.json":
            forged = deepcopy(value)
            _d(module._blocks(forged)["Amp"])["Gain"] = 0.99
            target.write_text(json.dumps(forged), encoding="utf-8")

    monkeypatch.setattr(module, "write_document", substituted)
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 3
    assert result["parametersObserved"] is False
    assert not (fake.journal.parent / "capture-03.json").exists()


def test_failed_write_ahead_prevents_even_the_first_post_read(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    original = module._persist
    failed = False

    def failing(target: Path, record: dict[str, object]) -> None:
        nonlocal failed
        events = record["events"]
        if (
            not failed
            and record["state"] == "observing_after"
            and events[-1]["kind"] == "read_attempt"
        ):
            failed = True
            raise OSError("Synthetic durable-write failure before GET")
        original(target, record)

    monkeypatch.setattr(module, "_persist", failing)
    result = _finish(fake, paused)
    assert failed and result["state"] == "unknown" and fake.reads == 2
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 2


def test_concurrent_report_cannot_spend_second_capture_budget(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    entered, release = Event(), Event()
    original = fake.read_state

    def held() -> dict[str, object]:
        if fake.reads == 2:
            entered.set()
            assert release.wait(timeout=5)
        return original()

    monkeypatch.setattr(fake, "read_state", held)
    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(_finish, fake, paused)
        try:
            assert entered.wait(timeout=5)
            second = executor.submit(_finish, fake, paused)
            with pytest.raises(ValueError):
                second.result(timeout=5)
        finally:
            release.set()
        result = first.result(timeout=5)
    assert result["state"] == "complete" and fake.reads == 4
    assert result["gestures"] == 1


def test_fake_cannot_self_declare_hardware_mode(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    plan["reviewHash"] = module._seal(plan, "reviewHash")
    path.write_text(json.dumps(plan), encoding="utf-8")
    fake = _fake(path, plan)
    fake.mode = "hardware"
    with pytest.raises(ValueError):
        module.start_existing_scene_observation(
            path,
            journal_root=tmp_path / "journals",
            authorization=_auth(plan),
            reader=fake,
        )
    assert fake.reads == 0
    assert not (tmp_path / "evidence" / ".existing-scene6-observation.started.json").exists()


@pytest.mark.parametrize("phase", ["awaiting_human", "complete"])
def test_native_reader_is_disarmed_outside_guarded_phases(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    phase: str,
) -> None:
    path, plan = _plan(tmp_path)
    # Exercise the real boundary with fake GETs while retaining truthful fixture provenance.
    monkeypatch.setattr(module.CoreExistingSceneReader, "mode", "fixture")
    client = FakeCore()
    reader = module.CoreExistingSceneReader(client)
    paused = module.start_existing_scene_observation(
        path,
        journal_root=tmp_path / "journals",
        authorization=_auth(plan),
        reader=reader,
    )
    journal = tmp_path / "journals" / str(plan["reviewHash"]) / "journal.json"
    assert paused["state"] == "awaiting_human"
    if phase == "complete":
        for block, value in module.EXPECTED_ON.items():
            _d(module._blocks(client.current)[block])["On"] = value
        module._fs(client.current)["LastScene"] = 5
        result = module.finish_existing_scene_observation(
            journal,
            challenge_token=str(_d(paused["challenge"])["token"]),
            report=_report(),
            reader=reader,
        )
        assert result["state"] == "complete" and result["mode"] == "fixture"
        assert all(result[key] is False for key in module._FLAGS)
    before_calls, before_bytes = len(client.calls), journal.read_bytes()
    with pytest.raises(ValueError):
        reader.read_state()
    assert len(client.calls) == before_calls
    assert journal.read_bytes() == before_bytes


def test_multiple_press_report_preserves_declared_count_without_claiming_one_gesture(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    report = replace(_report(), press_count=3, notes="Several presses, final button unknown")
    result = _finish(fake, paused, report)
    assert result["state"] == "unknown" and fake.reads == 2
    assert result["reportedPressCount"] == 3
    assert result["gestures"] != 1
    assert any(
        event["kind"] == "report" and event["data"]["notes"] == report.notes
        for event in result["events"]
    )
    assert all(result[key] is False for key in module._FLAGS)
