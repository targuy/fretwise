"""One human scene observation; fake native reads only, no hardware or network."""

from __future__ import annotations

import hashlib
import json
import shutil
from copy import deepcopy
from dataclasses import asdict
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import existing_scene_observation as module
from tests.test_rig_scene_qualification import _d, _pin, _seal, _state

MODULES = [
    "Empty Slot",
    "Amp",
    "Cab",
    "Neural Amp Modeler",
    "Cab 2",
    "Neural Amp Modeler 2",
    "IR (1024)",
]


def _baseline() -> dict[str, object]:
    state = _state()
    snap, fs = _d(state["snapshot"]), module._fs(state)
    snap["rig"] = {**module.RIG, "programChange": None}
    snap["device"] = {
        "appVersion": "5.2.0.2a405ee",
        "product": "HV01",
        "deviceName": "Fixture Core",
    }
    snap["capturedAt"] = "2026-10-19T18:00:00+00:00"
    state["library"] = [dict(module.RIG)]
    state["dirty"] = True
    state["catalogHash"] = hashlib.sha256("\n".join(MODULES).encode()).hexdigest()
    placements = {
        2: "Neural Amp Modeler 2",
        3: "IR (1024)",
        6: "Amp",
        7: "Cab",
        8: "Neural Amp Modeler",
        9: "Cab 2",
    }
    rows = [
        {
            "slot": i,
            "module": placements.get(i, "Empty Slot"),
            "moduleType": MODULES.index(placements.get(i, "Empty Slot")),
        }
        for i in range(1, 15)
    ]
    snap["chain"] = rows
    chain = _d(state["chainProperties"])
    for row in rows:
        chain[f"ModuleType{row['slot']}"] = row["moduleType"]
        i, name = row["slot"], row["module"]
        fs[f"Scene6_{i}_Mode"] = module.MODES[cast(int, i) - 1]
        fs[f"Scene6_{i}_Effect"] = name
        fs[f"Scene6Slot{i}Preset"] = "No Preset" if name != "Empty Slot" else ""
    snap["blocks"] = {
        "Amp": {"On": False, "Gain": 0.42, "PresetName": "Fixture Amp"},
        "Cab": {"On": False, "PresetName": "Fixture Cab"},
        "Neural_Amp_Modeler": {"On": False, "LoadedClone": "fixture1.nam", "LightMode": True},
        "Cab_2": {"On": False, "PresetName": "Fixture Cab2"},
        "Neural_Amp_Modeler_2": {"On": True, "LoadedClone": "fixture2.nam", "LightMode": True},
        "IR_(1024)": {"On": True, "FileName": "fixture.wav"},
    }
    for i in range(1, 11):
        fs.update(
            {
                f"SceneState{i}": 0,
                f"FootswitchHeld{i}": False,
                f"SceneActive{i}": False,
                f"FootSwitchOn{i}": i == 10,
            }
        )
    fs.update(
        ModeNew6=2,
        SceneNumberOfStates6=1,
        SceneDoubleSwitch6=0,
        ScenePathSwitch6=0,
        SceneExtAmp6=0,
        SceneMIDIOut6="",
        FootSwitchText6=module.LABEL,
        UserFootSwitchText6=module.LABEL,
    )
    return state


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    folder = tmp_path / "evidence"
    folder.mkdir()
    baseline = _baseline()
    pair = folder / "before.json", folder / "after.json"
    _pin(pair[0], baseline)
    _d(baseline["snapshot"])["capturedAt"] = "2026-10-19T18:00:01+00:00"
    _pin(pair[1], baseline)
    fs_meta = {
        key: {"type": "boolean"}
        for key in [*module.INDICATORS, *(f"FootswitchHeld{i}" for i in range(1, 11))]
    }
    fs_meta.update(
        {
            key: {"type": "integer"}
            for key in ("LastScene", "LastSceneState", "ModeNew6", "SceneNumberOfStates6")
        }
    )
    metadata = {key: folder / (key + "-meta.json") for key in ("footswitch", "nam", "nam2")}
    for key, path in metadata.items():
        _pin(path, {"properties": fs_meta if key == "footswitch" else {"On": {"type": "boolean"}}})
    plan = module.prepare_existing_scene_observation(pair, metadata=metadata, mode="fixture")
    path = tmp_path / "plan.json"
    _seal(path, plan)
    return path, plan


def _auth(plan: dict[str, object]) -> module.ExistingSceneAuthorization:
    return module.ExistingSceneAuthorization(
        str(plan["reviewHash"]),
        "existing_scene_single_observation",
        "Fixture operator",
        True,
        True,
        True,
        True,
    )


def _report() -> module.ScenePressReport:
    return module.ScenePressReport(module.LABEL, 1, True, True, True)


class FakeReader:
    mode = "fixture"

    def __init__(self, journal: Path) -> None:
        self.journal = journal
        self.current = _baseline()
        self.reads = 0
        self.fail_at: int | None = None

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        record = json.loads(self.journal.read_bytes())
        assert record["reads"] == self.reads
        assert record["events"][-1]["kind"] == "read_attempt"
        if self.reads == self.fail_at:
            raise TimeoutError("Synthetic transport loss")
        return deepcopy(self.current)

    def human_press(self, *, attributed: bool = True) -> None:
        for key, value in module.EXPECTED_ON.items():
            _d(module._blocks(self.current)[key])["On"] = value
        module._fs(self.current).update(LastScene=5 if attributed else -1, SceneActive6=True)


def _fake(path: Path, plan: dict[str, object]) -> FakeReader:
    return FakeReader(path.parent / "journals" / str(plan["reviewHash"]) / "journal.json")


def _start(path: Path, plan: dict[str, object], fake: FakeReader) -> dict[str, object]:
    return module.start_existing_scene_observation(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), reader=fake
    )


def _finish(
    fake: FakeReader, paused: dict[str, object], report: module.ScenePressReport | None = None
) -> dict[str, object]:
    return module.finish_existing_scene_observation(
        fake.journal,
        challenge_token=str(_d(paused["challenge"])["token"]),
        report=report or _report(),
        reader=fake,
    )


def test_complete_observes_four_targets_but_only_two_real_changes(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    assert len(cast(list[object], plan["effectiveChanges"])) == 2
    fake = _fake(path, plan)
    before = path.read_bytes()
    paused = _start(path, plan, fake)
    assert paused["state"] == "awaiting_human" and paused["reads"] == 2
    module._read(fake.journal)
    fake.human_press()
    result = _finish(fake, paused)
    assert result["state"] == "complete" and result["reads"] == 4
    assert result["gestures"] == 1 and result["parametersObserved"] is True
    assert result["sceneAttributionCorroborated"] is True
    assert all(result[key] is False for key in module._FLAGS)
    assert path.read_bytes() == before
    assert _d(module._blocks(fake.current)["Neural_Amp_Modeler_2"])["On"] is True
    assert _d(module._blocks(fake.current)["IR_(1024)"])["On"] is True
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 4


def test_unknown_attribution_is_not_false_parameter_failure(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press(attributed=False)
    result = _finish(fake, paused)
    assert result["state"] == "complete" and result["parametersObserved"] is True
    assert result["sceneAttributionCorroborated"] is False


def test_dirty_can_vary_in_both_pairs_without_proving_save(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def varying() -> dict[str, object]:
        raw = original()
        raw["dirty"] = fake.reads % 2 == 0
        return raw

    monkeypatch.setattr(fake, "read_state", varying)
    paused = _start(path, plan, fake)
    fake.human_press()
    result = _finish(fake, paused)
    assert result["state"] == "complete" and result["persistenceQualified"] is False
    assert [
        json.loads((fake.journal.parent / f"capture-{i:02d}.json").read_bytes())["dirty"]
        for i in range(4)
    ] == [False, True, False, True]


@pytest.mark.parametrize(
    "field,value",
    [
        ("backup_confirmed", False),
        ("one_press_confirmed", 1),
        ("low_volume_confirmed", False),
        ("physical_label_confirmed", False),
        ("scope", "scene_finish_witness"),
        ("review_hash", "f" * 64),
    ],
)
def test_invalid_authorization_never_reserves_or_reads(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    auth = module.ExistingSceneAuthorization(**{**asdict(_auth(plan)), field: value})  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        module.start_existing_scene_observation(
            path, journal_root=tmp_path / "journals", authorization=auth, reader=fake
        )
    assert fake.reads == 0
    assert not (tmp_path / "evidence" / ".existing-scene6-observation.started.json").exists()


@pytest.mark.parametrize("number", range(1, 5))
def test_any_read_error_is_terminal_without_retry(tmp_path: Path, number: int) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_at = number
    result = _start(path, plan, fake)
    if number > 2:
        fake.human_press()
        result = _finish(fake, result)
    assert result["state"] == "unknown" and fake.reads == number
    with pytest.raises(ValueError):
        _start(path, plan, fake)


@pytest.mark.parametrize(
    "field,value",
    [
        ("label", "SCENE 8"),
        ("press_count", 2),
        ("press_count", True),
        ("released", False),
        ("short_press", False),
        ("low_volume", False),
    ],
)
def test_invalid_report_kept_raw_without_post_reads(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    report = module.ScenePressReport(**{**asdict(_report()), field: value})  # type: ignore[arg-type]
    result = _finish(fake, paused, report)
    assert result["state"] == "unknown" and fake.reads == 2
    assert any(
        event["kind"] == "report" and _d(event["data"])[field] == value
        for event in cast(list[dict[str, object]], result["events"])
    )
    assert result["reportedPressCount"] == (
        value
        if field == "press_count" and type(value) is int
        else None
        if field == "press_count"
        else 1
    )


@pytest.mark.parametrize(
    "key,value",
    [
        ("LastScene", 7),
        ("LastScene", True),
        ("LastSceneState", 1),
        ("SceneState6", 1),
        ("FootswitchHeld6", True),
        ("SceneActive6", 1),
        ("Scene6Slot8Preset", "unreviewed.nam"),
        ("ModeNew6", 0),
    ],
)
def test_wrong_native_scene_or_indicator_refused(tmp_path: Path, key: str, value: object) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    module._fs(fake.current)[key] = value
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 3
    assert (fake.journal.parent / "capture-02.json").exists()


def test_post_indicators_must_be_stable_even_when_both_values_are_boolean(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    fake.human_press()
    original = fake.read_state

    def changing() -> dict[str, object]:
        raw = original()
        module._fs(raw)["SceneActive10"] = fake.reads == 4
        return raw

    monkeypatch.setattr(fake, "read_state", changing)
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 4


def test_no_replay_from_copied_plan_or_checkpoint(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    copied_plan = tmp_path / "copied-plan.json"
    copied_plan.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        module.start_existing_scene_observation(
            copied_plan, journal_root=tmp_path / "other", authorization=_auth(plan), reader=fake
        )
    copied = tmp_path / "copied-journal"
    shutil.copytree(fake.journal.parent, copied)
    with pytest.raises(ValueError):
        module.finish_existing_scene_observation(
            copied / "journal.json",
            challenge_token=str(_d(paused["challenge"])["token"]),
            report=_report(),
            reader=fake,
        )
    assert fake.reads == 2


def test_deadline_checked_after_raw_capture_is_preserved(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    now = [0.0]
    monkeypatch.setattr(module.time, "monotonic", lambda: now[0])
    original = fake.read_state

    def slow() -> dict[str, object]:
        raw = original()
        now[0] = 61
        return raw

    monkeypatch.setattr(fake, "read_state", slow)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and fake.reads == 1
    assert (fake.journal.parent / "capture-00.json").exists()


class FakeCore(CoreClient):
    def __init__(self) -> None:
        super().__init__(host="127.0.0.1", timeout=4)
        self.current = _baseline()
        self.calls: list[str] = []
        self.fail: str | None = None

    def properties(self, path: str) -> dict[str, object]:
        self.calls.append(path)
        if path == self.fail:
            raise TimeoutError("Synthetic native GET failure")
        snap = _d(self.current["snapshot"])
        rig, device = _d(snap["rig"]), _d(snap["device"])
        responses = {
            "/Evil/Gui": {"AppVersion": device["appVersion"], "DeviceName": device["deviceName"]},
            "/Evil/API/Rigs": {
                "product": device["product"],
                "loadedID": rig["id"],
                "loadedName": rig["name"],
                "loadedProgMIDICC": rig["programChange"],
                "AllRigIds": [rig["id"]],
                "AllRigNames": [rig["name"]],
                "dirty": self.current["dirty"],
            },
            "/Evil/API/Blocks": {"ModuleTypes": MODULES},
            "/Evil/Engine/Patch/Chain": self.current["chainProperties"],
            "/Evil/Engine/CPUMeter": {"CPUTimeSmoothed": 0.01},
            "/Evil/Engine/Patch/Rig": snap["rigSettings"],
            "/Evil/Engine/FootSwitch": snap["footswitch"],
            "/Evil/API/RigSaveDialog": {"displayDialog": False},
            **{
                "/Evil/Engine/Patch/" + key: value
                for key, value in module._blocks(self.current).items()
            },
        }
        return deepcopy(_d(responses[path]))


def test_readonly_adapter_has_no_mutation_capability_or_constructor_io() -> None:
    client = FakeCore()
    reader = module.CoreExistingSceneReader(client)
    assert client.calls == []
    assert not any(
        hasattr(reader, name) for name in ("invoke", "load_rig", "set_properties", "save")
    )
    with pytest.raises(ValueError):
        reader.read_state()
    assert client.calls == []
    with pytest.raises(ValueError):
        module.CoreExistingSceneReader(CoreClient(host="127.0.0.1", timeout=5))


def test_native_get_budget_and_swallowed_failure_are_terminal(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    client = FakeCore()
    client.fail = "/Evil/Engine/Patch/Neural_Amp_Modeler_2"
    result = module.start_existing_scene_observation(
        path,
        journal_root=tmp_path / "journals",
        authorization=_auth(plan),
        reader=module.CoreExistingSceneReader(client),
    )
    assert result["state"] == "unknown" and result["readRequests"] == len(client.calls)
    assert client.calls[-1] == client.fail


def test_native_readonly_getter_runs_two_phases_and_counts_every_get(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    client = FakeCore()
    adapter = module.CoreExistingSceneReader(client)
    paused = module.start_existing_scene_observation(
        path,
        journal_root=tmp_path / "journals",
        authorization=_auth(plan),
        reader=adapter,
    )
    assert paused["state"] == "awaiting_human"
    before_count = len(client.calls)
    with pytest.raises(ValueError):
        adapter.read_state()
    assert len(client.calls) == before_count
    for key, value in module.EXPECTED_ON.items():
        _d(module._blocks(client.current)[key])["On"] = value
    module._fs(client.current)["LastScene"] = 5
    result = module.finish_existing_scene_observation(
        tmp_path / "journals" / str(plan["reviewHash"]) / "journal.json",
        challenge_token=str(_d(paused["challenge"])["token"]),
        report=_report(),
        reader=module.CoreExistingSceneReader(client),
    )
    assert result["state"] == "complete"
    assert result["readRequests"] == len(client.calls) == 72


def test_request_budget_is_global_across_human_pause(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    client = FakeCore()

    class VerboseReader(module.CoreExistingSceneReader):
        def read_state(self) -> dict[str, object]:
            for _ in range(26):
                self._properties("/Evil/Gui")
            return super().read_state()

    paused = module.start_existing_scene_observation(
        path,
        journal_root=tmp_path / "journals",
        authorization=_auth(plan),
        reader=VerboseReader(client),
    )
    assert paused["state"] == "awaiting_human" and paused["readRequests"] == 88
    for key, value in module.EXPECTED_ON.items():
        _d(module._blocks(client.current)[key])["On"] = value
    module._fs(client.current)["LastScene"] = 5
    result = module.finish_existing_scene_observation(
        tmp_path / "journals" / str(plan["reviewHash"]) / "journal.json",
        challenge_token=str(_d(paused["challenge"])["token"]),
        report=_report(),
        reader=VerboseReader(client),
    )
    assert result["state"] == "unknown" and result["reads"] == 3
    assert result["readRequests"] == len(client.calls) == 104


def test_wrong_token_does_not_consume_the_valid_report(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    with pytest.raises(ValueError):
        module.finish_existing_scene_observation(
            fake.journal, challenge_token="obsolete", report=_report(), reader=fake
        )
    fake.human_press()
    assert _finish(fake, paused)["state"] == "complete"


def test_rehashed_checkpoint_cannot_hide_invalid_baseline_capture(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    capture_path = fake.journal.parent / "capture-00.json"
    raw = json.loads(capture_path.read_bytes())
    _d(module._blocks(raw)["Neural_Amp_Modeler_2"])["LoadedClone"] = "different.nam"
    capture_path.write_text(json.dumps(raw))
    for event in cast(list[dict[str, object]], paused["events"]):
        if event["kind"] == "capture" and _d(event["data"])["file"] == capture_path.name:
            _d(event["data"])["hash"] = module._hash(raw)
    module._persist(fake.journal, paused)
    (fake.journal.parent / "checkpoint.json").write_bytes(fake.journal.read_bytes())
    assert _finish(fake, paused)["state"] == "unknown"
    assert fake.reads == 2


def test_duplicate_visible_label_refused_before_challenge(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    module._fs(fake.current)["FootSwitchText5"] = module.LABEL
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and result["challenge"] is None
    assert result["diagnostic"] == {
        "exceptionClass": "SceneTrialRefused",
        "phase": "observing_before",
        "lastEvent": "capture",
        "capturesAttempted": 1,
        "requestsAttempted": 0,
    }


def test_extra_journal_field_rejected_even_after_checkpoint_resealed(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    paused["saveAuthorized"] = True
    module._persist(fake.journal, paused)
    (fake.journal.parent / "checkpoint.json").write_bytes(fake.journal.read_bytes())
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 2


def test_changed_proof_after_challenge_consumes_report_even_if_proof_restored(
    tmp_path: Path,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    proof = Path(str(_d(cast(list[object], plan["baseline"])[0])["path"]))
    original = proof.read_bytes()
    proof.write_bytes(original + b" ")
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and fake.reads == 2
    assert any(event["kind"] == "report" for event in result["events"])
    proof.write_bytes(original)
    with pytest.raises(ValueError):
        _finish(fake, paused)
    # Even restoring the exact old checkpoint cannot renew the consumed report.
    fake.journal.write_bytes((fake.journal.parent / "checkpoint.json").read_bytes())
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 2
