"""A complete bounded audition against independent native behavior, without network."""

from __future__ import annotations

import hashlib
import json
import shutil
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import existing_rig_trial as module
from tests.test_rig_scene_qualification import _d, _pin, _seal, _state

SOURCE = {"id": "804a2c3a-abb1-4a65-b3af-0af080edb022", "name": "Source non-FW"}
TARGET = {"id": "f24f2325-51ce-4790-acfc-1d65379fa9b1", "name": "#FW - Existing target"}


def _states() -> tuple[dict[str, object], dict[str, object]]:
    source = _state()
    _d(_d(source["snapshot"])["rig"]).update(SOURCE)
    source["library"] = [dict(SOURCE), dict(TARGET)]
    _d(source["snapshot"])["capturedAt"] = "2026-10-15T17:00:00+00:00"
    target = deepcopy(source)
    _d(_d(target["snapshot"])["rig"]).update(TARGET)
    _d(_d(_d(target["snapshot"])["blocks"])["Amp"])["Gain"] = 0.72
    _d(_d(target["snapshot"])["footswitch"])["LastScene"] = 4
    return source, target


def _plan(tmp_path: Path) -> tuple[Path, dict[str, object]]:
    baseline = tmp_path / "baseline"
    baseline.mkdir()
    source, _ = _states()
    first, second = baseline / "state-1.json", baseline / "state-2.json"
    _pin(first, source)
    _d(source["snapshot"])["capturedAt"] = "2026-10-15T17:00:01+00:00"
    _pin(second, source)
    meta = tmp_path / "rigs-meta.json"
    _pin(
        meta,
        {
            "x-methods": {
                "loadRigConfirm": {
                    "argumentsMeta": [{"type": "string"}, {"type": "string"}],
                    "resultMeta": {"type": "boolean"},
                }
            }
        },
    )
    plan = module.prepare_existing_rig_trial(
        (first, second), target=dict(TARGET), rigs_metadata=meta, mode="fixture"
    )
    path = tmp_path / "plan.json"
    _seal(path, plan)
    return path, plan


@dataclass
class FakeTrialDevice:
    """Independent saved rigs, delayed publication, and failures after real effects."""

    journal: Path
    mode: str = "fixture"
    current: dict[str, object] = field(default_factory=lambda: _states()[0])
    calls: list[str] = field(default_factory=list)
    reads: int = 0
    fail_read: int | None = None
    fail_load: int | None = None
    delay: int = 0
    remaining_delay: int = 0
    scheduled: dict[str, object] | None = None
    drift_return: bool = False
    drift_guard: bool = False

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        journal = json.loads(self.journal.read_bytes())
        assert journal["reads"] == self.reads
        assert journal["events"][-1]["kind"] == "read_attempt"
        if self.reads == self.fail_read:
            raise TimeoutError("Synthetic read failure")
        if self.scheduled is not None:
            if self.remaining_delay == 0:
                self.current, self.scheduled = self.scheduled, None
            else:
                self.remaining_delay -= 1
        if self.drift_guard and self.reads == 5:
            _d(_d(self.current["snapshot"])["footswitch"])["LastScene"] = 5
        result = deepcopy(self.current)
        _d(result["snapshot"])["cpuPercent"] = float(self.reads)
        return result

    def load_rig(self, rig_id: str) -> None:
        record = json.loads(self.journal.read_bytes())
        assert record["loads"] == len(self.calls) + 1
        assert record["events"][-1]["kind"] == "load_attempt"
        assert record["state"] == "unknown"
        assert record["pending"] == len(self.calls)
        assert rig_id == (TARGET if not self.calls else SOURCE)["id"]
        self.calls.append(rig_id)
        self.scheduled = deepcopy(_states()[0 if rig_id == SOURCE["id"] else 1])
        if self.drift_return and rig_id == SOURCE["id"]:
            _d(_d(_d(self.scheduled["snapshot"])["blocks"])["Amp"])["Gain"] = 0.99
        self.remaining_delay = self.delay
        if len(self.calls) == self.fail_load:
            raise TimeoutError("Effect occurred; response lost")


def _fake(path: Path, plan: dict[str, object]) -> FakeTrialDevice:
    return FakeTrialDevice(path.parent / "journals" / str(plan["reviewHash"]) / "journal.json")


def _auth(plan: dict[str, object], **overrides: object) -> module.ExistingRigTrialAuthorization:
    values: dict[str, object] = {
        "review_hash": plan["reviewHash"],
        "scope": "existing_rig_audition",
        "two_loads_confirmed": True,
        "source_saved_confirmed": True,
        "operator": "Synthetic operator",
    }
    values.update(overrides)
    return module.ExistingRigTrialAuthorization(**values)  # type: ignore[arg-type]


def _start(path: Path, plan: dict[str, object], fake: FakeTrialDevice) -> dict[str, object]:
    return module.start_existing_rig_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=fake
    )


def _finish(fake: FakeTrialDevice, result: dict[str, object]) -> dict[str, object]:
    return module.finish_existing_rig_trial(
        fake.journal,
        checkpoint_token=str(_d(result["checkpoint"])["token"]),
        human_report=module.ExistingRigListeningReport(True, True, "Qualitative listening only"),
        transport=fake,
    )


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)


def test_complete_two_load_audition_pauses_and_returns_exact_source(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    pins = {
        Path(str(row["path"])): Path(str(row["path"])).read_bytes()
        for row in cast(list[dict[str, object]], plan["baseline"])
    }
    paused = _start(path, plan, fake)
    assert paused["state"] == "awaiting_listening" and paused["reads"] == 4
    assert paused["loads"] == 1 and fake.calls == [TARGET["id"]]
    module._read(fake.journal)
    result = _finish(fake, paused)
    assert result["state"] == "returned_verified"
    assert result["reads"] == 8 and result["loads"] == result["completed"] == 2
    assert result["sourceReturned"] is True and result["readRequests"] == 0
    assert all(
        result[key] is False
        for key in ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified")
    )
    module._read(fake.journal)
    assert all(file.read_bytes() == raw for file, raw in pins.items())
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.calls == [TARGET["id"], SOURCE["id"]]


@pytest.mark.parametrize(
    "key,value",
    [
        ("source_saved_confirmed", False),
        ("two_loads_confirmed", 1),
        ("review_hash", "f" * 64),
        ("scope", "load_only"),
    ],
)
def test_consent_is_exact_and_dirty_false_does_not_prove_saved(
    tmp_path: Path,
    key: str,
    value: object,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    with pytest.raises(ValueError):
        module.start_existing_rig_trial(
            path,
            journal_root=tmp_path / "journals",
            authorization=_auth(plan, **{key: value}),
            transport=fake,
        )
    assert fake.calls == [] and fake.reads == 0


@pytest.mark.parametrize(
    "fault",
    [
        "same_guid",
        "unknown_guid",
        "same_name",
        "method",
        "software",
        "budget",
        "extra",
        "device",
        "operations",
    ],
)
def test_invalid_or_expanded_plan_refused(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    if fault == "same_guid":
        _d(plan["target"])["id"] = SOURCE["id"]
    elif fault == "unknown_guid":
        _d(plan["target"])["id"] = "11111111-1111-4111-8111-111111111111"
    elif fault == "same_name":
        _d(plan["target"])["name"] = SOURCE["name"]
    elif fault == "method":
        meta = Path(str(_d(_d(plan["metadata"])["rigs"])["path"]))
        _d(plan["metadata"])["rigs"] = _pin(
            meta,
            {
                "x-methods": {
                    "loadRigConfirm": {
                        "argumentsMeta": [{"type": "string"}],
                        "resultMeta": {"type": "boolean"},
                    }
                }
            },
        )
    elif fault == "software":
        _d(plan["software"])["client.py"] = "f" * 64
    elif fault == "budget":
        _d(plan["budgets"])["save"] = 1
    elif fault == "extra":
        plan["autoReturn"] = True
    elif fault == "device":
        _d(_d(plan["metadata"])["device"])["appVersion"] = "other"
    else:
        _d(cast(list[object], plan["operations"])[0])["method"] = "saveRig"
    _seal(path, plan)
    assert module.validate_existing_rig_trial_plan(plan)


@pytest.mark.parametrize("which", [1, 2])
def test_lost_load_response_terminal_without_replay(tmp_path: Path, which: int) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_load = which
    result = _start(path, plan, fake)
    if which == 2:
        result = _finish(fake, result)
    assert result["state"] == "unknown" and result["loads"] == which
    assert len(fake.calls) == which and result["reads"] == (2 if which == 1 else 6)
    module._read(fake.journal)
    with pytest.raises(ValueError):
        _start(path, plan, fake)
    with pytest.raises(ValueError):
        module.finish_existing_rig_trial(
            fake.journal,
            checkpoint_token="obsolete",
            human_report=module.ExistingRigListeningReport(True, True, ""),
            transport=fake,
        )
    assert len(fake.calls) == which


@pytest.mark.parametrize("read", range(1, 9))
def test_any_capture_error_stops_without_followup_load(tmp_path: Path, read: int) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_read = read
    result = _start(path, plan, fake)
    if read > 4:
        result = _finish(fake, result)
    assert result["state"] == "unknown" and fake.reads == read
    assert len(fake.calls) == (0 if read < 3 else 1 if read < 7 else 2)
    assert not (fake.journal.parent / f"capture-{read - 1:02d}.json").exists()
    module._read(fake.journal)


def test_delayed_publication_settles_only_after_load_and_within_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.delay = 10
    paused = _start(path, plan, fake)
    result = _finish(fake, paused)
    assert result["state"] == "returned_verified" and result["reads"] == 28
    module._read(fake.journal)


def test_target_never_arrives_stops_at_12_without_return(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.delay = 11
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == 14
    assert fake.calls == [TARGET["id"]]


def test_full_target_guard_detects_last_scene_change_without_return(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    result = _start(path, plan, fake)
    fake.drift_guard = True
    result = _finish(fake, result)
    assert result["state"] == "unknown" and fake.calls == [TARGET["id"]]
    assert (fake.journal.parent / "capture-04.json").exists()


def test_source_parameter_drift_is_not_hidden_by_load_success(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.drift_return = True
    result = _finish(fake, _start(path, plan, fake))
    assert result["state"] == "unknown" and result["sourceReturned"] is False
    assert result["reads"] == 18 and len(fake.calls) == 2
    module._read(fake.journal)


def test_copy_plan_or_checkpoint_cannot_open_second_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    copy = tmp_path / "copied-plan.json"
    copy.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        module.start_existing_rig_trial(
            copy, journal_root=tmp_path / "other", authorization=_auth(plan), transport=fake
        )
    copied = tmp_path / "copied-journal"
    shutil.copytree(fake.journal.parent, copied)
    with pytest.raises(ValueError):
        module.finish_existing_rig_trial(
            copied / "journal.json",
            checkpoint_token=str(_d(paused["checkpoint"])["token"]),
            human_report=module.ExistingRigListeningReport(True, True, ""),
            transport=fake,
        )
    assert fake.calls == [TARGET["id"]] and fake.reads == 4


@pytest.mark.parametrize("field", ["authorization", "counts", "capture", "event", "flag"])
def test_resealed_forged_checkpoint_refused(tmp_path: Path, field: str) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    if field == "authorization":
        _d(paused["authorization"])["source_saved_confirmed"] = False
    elif field == "counts":
        paused["loads"] = 0
    elif field == "capture":
        capture = fake.journal.parent / "capture-03.json"
        value = json.loads(capture.read_bytes())
        value["dirty"] = True
        capture.write_text(json.dumps(value))
        for event in cast(list[dict[str, object]], paused["events"]):
            if event["kind"] == "capture" and _d(event["data"])["file"] == capture.name:
                _d(event["data"])["hash"] = module._hash(value)
    elif field == "event":
        events = cast(list[dict[str, object]], paused["events"])
        events[:] = [event for event in events if event["kind"] != "load_ack"]
        for i, event in enumerate(events):
            event["sequence"] = i
    else:
        paused["hardwareQualified"] = True
    module._persist(fake.journal, paused)
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 4 and fake.calls == [TARGET["id"]]


def test_rejected_human_report_remains_durable_and_terminal(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    result = module.finish_existing_rig_trial(
        fake.journal,
        checkpoint_token=str(_d(paused["checkpoint"])["token"]),
        human_report=module.ExistingRigListeningReport(True, False, "Changed knob"),
        transport=fake,
    )
    assert result["state"] == "unknown" and fake.reads == 4
    assert any(
        event["kind"] == "report" and _d(event["data"])["notes"] == "Changed knob"
        for event in cast(list[dict[str, object]], result["events"])
    )
    module._read(fake.journal)


def test_adapter_constructor_does_not_read_and_exposes_no_property_mutator(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)

    class Writer:
        host = "127.0.0.1"
        base_url = "http://127.0.0.1/api/v1"
        timeout = 4.0

        def invoke(self, path: str, method: str, arguments: list[object]) -> object:
            raise AssertionError("No native call allowed")

    adapter = module.CoreExistingRigTrialTransport(
        CoreClient(host="127.0.0.1", timeout=4), Writer(), plan
    )
    assert not any(hasattr(adapter, key) for key in ("invoke", "set_properties", "save", "discard"))
    with pytest.raises(ValueError):
        adapter.load_rig(TARGET["id"])
    with pytest.raises(ValueError):
        module.CoreExistingRigTrialTransport(
            CoreClient(host="127.0.0.1", timeout=5), Writer(), plan
        )


class FakeCoreClient(CoreClient):
    """Native object responses only; neither urllib nor any socket is used."""

    def __init__(self) -> None:
        super().__init__(host="127.0.0.1", timeout=4)
        self.current = _states()[0]
        self.gets: list[str] = []
        self.loads: list[str] = []
        self.ack: object = True
        self.fail_at: str | None = None
        self.journal: Path | None = None

    def properties(self, path: str) -> dict[str, object]:
        self.gets.append(path)
        if self.journal is not None:
            record = json.loads(self.journal.read_bytes())
            assert record["readRequests"] == len(self.gets)
            assert record["events"][-1]["kind"] == "get_attempt"
        if path == self.fail_at:
            raise TimeoutError("Synthetic native GET timeout")
        snap = _d(self.current["snapshot"])
        rig, device = _d(snap["rig"]), _d(snap["device"])
        responses = {
            "/Evil/Gui": {"AppVersion": device["appVersion"], "DeviceName": device["deviceName"]},
            "/Evil/API/Rigs": {
                "product": device["product"],
                "loadedID": rig["id"],
                "loadedName": rig["name"],
                "loadedProgMIDICC": rig["programChange"],
                "AllRigIds": [SOURCE["id"], TARGET["id"]],
                "AllRigNames": [SOURCE["name"], TARGET["name"]],
                "dirty": False,
            },
            "/Evil/API/Blocks": {"ModuleTypes": ["Empty Slot", "Amp"]},
            "/Evil/Engine/Patch/Chain": self.current["chainProperties"],
            "/Evil/Engine/Patch/Amp": _d(snap["blocks"])["Amp"],
            "/Evil/Engine/CPUMeter": {"CPUTimeSmoothed": 0.01},
            "/Evil/Engine/Patch/Rig": snap["rigSettings"],
            "/Evil/Engine/FootSwitch": snap["footswitch"],
            "/Evil/API/RigSaveDialog": {"displayDialog": False},
        }
        return deepcopy(_d(responses[path]))

    def invoke(self, path: str, method: str, arguments: list[object]) -> object:
        assert path == "/Evil/API/Rigs" and method == "loadRigConfirm" and arguments[1] == ""
        self.loads.append(str(arguments[0]))
        self.current = _states()[0 if arguments[0] == SOURCE["id"] else 1]
        return self.ack


def _hardware(
    tmp_path: Path,
) -> tuple[Path, dict[str, object], FakeCoreClient, module.CoreExistingRigTrialTransport]:
    path, plan = _plan(tmp_path)
    for descriptor in cast(list[dict[str, object]], plan["baseline"]):
        source_path = Path(str(descriptor["path"]))
        value = json.loads(source_path.read_bytes())
        value["catalogHash"] = hashlib.sha256(b"Empty Slot\nAmp").hexdigest()
        descriptor.update(_pin(source_path, value))
    plan["mode"] = "hardware"
    _seal(path, plan)
    client = FakeCoreClient()
    adapter = module.CoreExistingRigTrialTransport(client, client, plan)
    client.journal = path.parent / "journals" / str(plan["reviewHash"]) / "journal.json"
    return path, plan, client, adapter


def test_production_adapter_counts_every_get_and_returns_with_new_adapter(tmp_path: Path) -> None:
    path, plan, client, adapter = _hardware(tmp_path)
    paused = module.start_existing_rig_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=adapter
    )
    assert paused["state"] == "awaiting_listening"
    assert paused["readRequests"] == len(client.gets) == 52
    assert client.journal is not None
    new_adapter = module.CoreExistingRigTrialTransport(client, client, plan)
    result = module.finish_existing_rig_trial(
        client.journal,
        checkpoint_token=str(_d(paused["checkpoint"])["token"]),
        human_report=module.ExistingRigListeningReport(True, True, ""),
        transport=new_adapter,
    )
    assert result["state"] == "returned_verified"
    assert result["readRequests"] == len(client.gets) == 104
    assert client.loads == [TARGET["id"], SOURCE["id"]]
    module._read(client.journal)


def test_swallowed_block_get_error_stops_all_further_gets(tmp_path: Path) -> None:
    path, plan, client, adapter = _hardware(tmp_path)
    client.fail_at = "/Evil/Engine/Patch/Amp"
    result = module.start_existing_rig_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=adapter
    )
    assert result["state"] == "unknown" and result["loads"] == 0
    assert client.gets[-1] == client.fail_at and len(client.gets) == 5
    assert result["readRequests"] == 5 and result["reads"] == 1
    assert client.journal is not None
    module._read(client.journal)


@pytest.mark.parametrize("ack", [False, None, 1, "true", {"result": True}])
def test_native_ack_must_be_exact_true_after_one_consumed_load(tmp_path: Path, ack: object) -> None:
    path, plan, client, adapter = _hardware(tmp_path)
    client.ack = ack
    result = module.start_existing_rig_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=adapter
    )
    assert result["state"] == "unknown" and result["loads"] == 1
    assert len(client.gets) == 26 and client.loads == [TARGET["id"]]
    with pytest.raises(ValueError):
        adapter.load_rig(SOURCE["id"])


def test_settling_deadline_is_checked_after_capture_before_success(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    clock = [0.0]
    monkeypatch.setattr(module.time, "monotonic", lambda: clock[0])
    original = fake.read_state

    def slow() -> dict[str, object]:
        state = original()
        if fake.reads == 4:
            clock[0] = 9.0
        return state

    monkeypatch.setattr(fake, "read_state", slow)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == 4
    assert (fake.journal.parent / "capture-03.json").exists()
    assert fake.calls == [TARGET["id"]]


def test_proof_changed_during_guard_prevents_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def changed() -> dict[str, object]:
        state = original()
        if fake.reads == 2:
            path.write_bytes(path.read_bytes() + b" ")
        return state

    monkeypatch.setattr(fake, "read_state", changed)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == []
    assert (fake.journal.parent / "capture-01.json").exists()


def test_capture_changed_before_pin_admission_prevents_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    write = module.write_document

    def changed(file: Path, value: object) -> None:
        write(file, value)
        if file.name == "capture-01.json":
            tampered = json.loads(file.read_bytes())
            tampered["dirty"] = True
            write(file, tampered)

    monkeypatch.setattr(module, "write_document", changed)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == []
    assert result["reads"] == 2


@pytest.mark.parametrize(
    "field,value",
    [("host", "127.0.0.2"), ("base_url", "http://127.0.0.2/api/v1"), ("timeout", 3.0)],
)
def test_writer_different_from_reader_refused_without_io(
    tmp_path: Path, field: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    reader, writer = FakeCoreClient(), FakeCoreClient()
    setattr(writer, field, value)
    with pytest.raises(ValueError):
        module.CoreExistingRigTrialTransport(reader, writer, plan)
    assert reader.gets == writer.gets == writer.loads == []


def test_endpoint_change_after_guard_prevents_first_load(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, reader, _ = _hardware(tmp_path)
    writer = FakeCoreClient()
    adapter = module.CoreExistingRigTrialTransport(reader, writer, plan)
    original = reader.properties

    def changed(url: str) -> dict[str, object]:
        value = original(url)
        if len(reader.gets) == 26:
            writer.host = "127.0.0.2"
        return value

    monkeypatch.setattr(reader, "properties", changed)
    result = module.start_existing_rig_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=adapter
    )
    assert result["state"] == "unknown" and writer.loads == []
