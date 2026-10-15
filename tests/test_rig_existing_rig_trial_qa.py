"""Independent adversarial checks for the bounded existing-rig audition."""

from __future__ import annotations

import json
import socket
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import CoreClient, CoreWriteClient
from fretwise.rig_research import existing_rig_trial as module
from tests.test_rig_existing_rig_trial import (
    SOURCE,
    TARGET,
    FakeCoreClient,
    _auth,
    _fake,
    _finish,
    _hardware,
    _plan,
    _start,
)
from tests.test_rig_scene_qualification import _d, _seal


@pytest.fixture(autouse=True)
def _offline_and_fast(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("Real network/device call forbidden in QA")

    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    monkeypatch.setattr(CoreClient, "_get", forbidden)
    monkeypatch.setattr(CoreWriteClient, "invoke", forbidden)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)


def test_capture_changed_before_first_pin_cannot_authorize_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = module.write_document

    def corrupt_after_write(file: Path, value: dict[str, object]) -> None:
        original(file, value)
        if file.name == "capture-00.json":
            changed = deepcopy(value)
            _d(_d(_d(changed["snapshot"])["blocks"])["Amp"])["Gain"] = 0.99
            file.write_text(json.dumps(changed), encoding="utf-8")

    monkeypatch.setattr(module, "write_document", corrupt_after_write)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown"
    assert fake.calls == [] and fake.reads == 1
    assert (fake.journal.parent / "capture-00.json").exists()
    with pytest.raises(ValueError):
        module._read(fake.journal)


@pytest.mark.parametrize("stage,expected_calls", [("load_attempt", 0), ("load_ack", 1)])
def test_journal_write_failure_never_retries_uncertain_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stage: str,
    expected_calls: int,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = module._persist
    failed = False

    def fail_once(file: Path, record: dict[str, object]) -> None:
        nonlocal failed
        events = cast(list[dict[str, object]], record["events"])
        if not failed and events and events[-1]["kind"] == stage:
            failed = True
            raise OSError("Synthetic disk failure")
        original(file, record)

    monkeypatch.setattr(module, "_persist", fail_once)
    result = _start(path, plan, fake)
    assert failed and result["state"] == "unknown"
    assert len(fake.calls) == expected_calls and fake.reads == 2
    assert result["loads"] == 1 and result["pending"] == 0
    assert result["sourceReturned"] is False
    module._read(fake.journal)
    with pytest.raises(ValueError):
        _start(path, plan, fake)
    assert len(fake.calls) == expected_calls


@pytest.mark.parametrize("change", ["parameter", "rig_settings", "device", "library"])
def test_full_target_drift_during_listening_stops_before_return(
    tmp_path: Path,
    change: str,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    snap = _d(fake.current["snapshot"])
    if change == "parameter":
        _d(_d(snap["blocks"])["Amp"])["Gain"] = 0.123
    elif change == "rig_settings":
        _d(snap["rigSettings"])["QAExtraSetting"] = True
    elif change == "device":
        _d(snap["device"])["appVersion"] = "other-firmware"
    else:
        cast(list[object], fake.current["library"]).append(
            {"id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "name": "Unexpected rig"}
        )
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and result["sourceReturned"] is False
    assert fake.calls == [TARGET["id"]] and fake.reads == 5
    assert (fake.journal.parent / "capture-04.json").exists()
    module._read(fake.journal)


def test_third_rig_after_load_stops_on_first_capture_without_compensation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    original = fake.read_state

    def different_rig() -> dict[str, object]:
        value = original()
        if fake.reads == 3:
            _d(_d(value["snapshot"])["rig"]).update(
                id="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", name="Unexpected rig"
            )
        return value

    monkeypatch.setattr(fake, "read_state", different_rig)
    result = _start(path, plan, fake)
    assert result["state"] == "unknown" and result["checkpoint"] is None
    assert fake.calls == [TARGET["id"]] and fake.reads == 3
    assert (fake.journal.parent / "capture-02.json").exists()
    module._read(fake.journal)


def test_wrong_footswitch_state_on_return_never_counts_as_restored_source(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    original = fake.read_state

    def source_wrong_assignment() -> dict[str, object]:
        value = original()
        if fake.reads >= 7:
            _d(_d(value["snapshot"])["footswitch"])["LastScene"] = 8
        return value

    monkeypatch.setattr(fake, "read_state", source_wrong_assignment)
    result = _finish(fake, paused)
    assert result["state"] == "unknown" and result["sourceReturned"] is False
    assert result["completed"] == 1 and result["reads"] == 18
    assert fake.calls == [TARGET["id"], SOURCE["id"]]
    module._read(fake.journal)


def test_competing_finish_cannot_consume_checkpoint_twice(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    before = fake.journal.read_bytes()
    with module._lock(fake.journal), pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.journal.read_bytes() == before
    assert fake.reads == 4 and fake.calls == [TARGET["id"]]
    final = _finish(fake, paused)
    assert final["state"] == "returned_verified"
    assert fake.calls == [TARGET["id"], SOURCE["id"]]
    with pytest.raises(ValueError):
        _finish(fake, paused)
    assert fake.reads == 8 and len(fake.calls) == 2


@pytest.mark.parametrize(
    "report",
    [
        module.ExistingRigListeningReport(False, True, "Still listening"),
        module.ExistingRigListeningReport(1, True, "Numeric confirmation"),  # type: ignore[arg-type]
        module.ExistingRigListeningReport(True, 1, "Numeric unchanged"),  # type: ignore[arg-type]
        module.ExistingRigListeningReport(True, True, "x" * 4001),
    ],
)
def test_unaccepted_report_is_preserved_without_automatic_return(
    tmp_path: Path,
    report: module.ExistingRigListeningReport,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    result = module.finish_existing_rig_trial(
        fake.journal,
        checkpoint_token=str(_d(paused["checkpoint"])["token"]),
        human_report=report,
        transport=fake,
    )
    reports = [
        row for row in cast(list[dict[str, object]], result["events"]) if row["kind"] == "report"
    ]
    assert _d(reports[0]["data"])["notes"] == report.notes
    assert result["state"] == "unknown" and result["checkpoint"] is None
    assert fake.reads == 4 and fake.calls == [TARGET["id"]]
    module._read(fake.journal)


def test_invalid_checkpoint_token_leaves_pause_unconsumed(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    paused = _start(path, plan, fake)
    before = fake.journal.read_bytes()
    with pytest.raises(ValueError):
        module.finish_existing_rig_trial(
            fake.journal,
            checkpoint_token="wrong",
            human_report=module.ExistingRigListeningReport(True, True, ""),
            transport=fake,
        )
    assert before == fake.journal.read_bytes()
    assert fake.calls == [TARGET["id"]] and fake.reads == 4
    assert _finish(fake, paused)["state"] == "returned_verified"


@pytest.mark.parametrize("change", ["host", "base_url", "timeout", "bool_timeout"])
def test_writer_must_match_read_device_and_have_bounded_timeout(
    tmp_path: Path,
    change: str,
) -> None:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    reader, writer = FakeCoreClient(), FakeCoreClient()
    if change == "host":
        writer.host = "different-core.invalid"
    elif change == "base_url":
        writer.base_url = "http://different-core.invalid/api/v1"
    elif change == "timeout":
        writer.timeout = 5
    else:
        writer.timeout = True
    with pytest.raises(ValueError):
        module.CoreExistingRigTrialTransport(reader, writer, plan)
    assert not reader.gets and not writer.gets and not writer.loads


@pytest.mark.parametrize("field,value", [("host", "other.invalid"), ("timeout", 8)])
def test_connection_changed_after_guards_prevents_first_native_load(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    field: str,
    value: object,
) -> None:
    path, plan, client, adapter = _hardware(tmp_path)
    original = client.properties

    def changed_connection(key: str) -> dict[str, object]:
        result = original(key)
        if len(client.gets) == 26:
            setattr(client, field, value)
        return result

    monkeypatch.setattr(client, "properties", changed_connection)
    result = module.start_existing_rig_trial(
        path, journal_root=path.parent / "journals", authorization=_auth(plan), transport=adapter
    )
    assert result["state"] == "unknown" and client.loads == []
    assert len(client.gets) == result["readRequests"] == 26
    assert client.journal is not None
    module._read(client.journal)
