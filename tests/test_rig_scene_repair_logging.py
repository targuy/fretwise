"""Failure diagnostics retain exception provenance without altering repair execution."""

from __future__ import annotations

import json
import logging
from copy import deepcopy
from pathlib import Path

import pytest

from fretwise.rig_research import scene_repair as module
from tests.test_rig_scene_repair import _apply, _fake, _journal, _plan


@pytest.mark.parametrize("failed_operation", [0, 1, 2], ids=["guard", "amp_put", "footswitch_put"])
def test_original_exception_and_cause_logged_without_replay(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failed_operation: int,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    initial = RuntimeError("Synthetic transport boundary failed")
    cause = OSError("Synthetic underlying transport failure")

    def fail_read() -> dict[str, object]:
        fake.reads += 1
        raise initial from cause

    original_write = fake.set_properties

    def fail_write(target: str, values: dict[str, object]) -> None:
        original_write(target, values)
        if len(fake.calls) == failed_operation:
            raise initial from cause

    if failed_operation == 0:
        monkeypatch.setattr(fake, "read_state", fail_read)
    else:
        monkeypatch.setattr(fake, "set_properties", fail_write)
    with caplog.at_level(logging.ERROR, logger=module.__name__):
        result = _apply(path, plan, fake)

    assert result["state"] == "unknown" and result["configurationVerified"] is False
    assert result["puts"] == len(fake.calls) == failed_operation
    assert result["completed"] == max(0, failed_operation - 1)
    assert result["reads"] == (1 if failed_operation == 0 else 2 if failed_operation == 1 else 6)
    if failed_operation == 0:
        assert not list(_journal(path, plan).parent.glob("capture-*.json"))
    records = [record for record in caplog.records if record.name == module.__name__]
    assert len(records) == 1
    event = records[0]
    assert event.exc_info is not None and event.exc_info[1] is initial
    assert event.exc_info[1].__cause__ is cause
    assert event.exc_info[2] is not None
    assert "RuntimeError: Synthetic transport boundary failed" in caplog.text
    assert "OSError: Synthetic underlying transport failure" in caplog.text
    assert "direct cause" in caplog.text
    assert ("fail_read" if failed_operation == 0 else "fail_write") in caplog.text
    assert "FW QA" not in caplog.text
    assert "UserFootSwitchText" not in caplog.text
    assert "Synthetic transport" not in json.dumps(result)
    assert all(result[key] == 0 for key in ("loads", "gestures", "save", "discard", "compensation"))

    journal_before = _journal(path, plan).read_bytes()
    native_before = fake.reads, deepcopy(fake.calls)
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert (fake.reads, fake.calls) == native_before
    assert _journal(path, plan).read_bytes() == journal_before


def test_logging_failure_cannot_prevent_terminal_proof(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)

    def fail_read() -> dict[str, object]:
        fake.reads += 1
        raise OSError("Synthetic read failure")

    def fail_log(*args: object, **kwargs: object) -> None:
        raise RuntimeError("Synthetic logging handler failure")

    monkeypatch.setattr(fake, "read_state", fail_read)
    monkeypatch.setattr(module.logger, "exception", fail_log)
    with pytest.raises(RuntimeError, match="logging handler failure"):
        _apply(path, plan, fake)
    raw = _journal(path, plan).read_bytes()
    result = json.loads(raw)
    assert result["state"] == "unknown"
    assert result["failure"] == {"stage": "guard", "index": 0, "reason": "not_proven"}
    assert result["events"][-1]["kind"] == "unknown"
    assert result["puts"] == result["completed"] == 0
    assert result["pending"] is None and fake.reads == 1 and fake.calls == []
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert _journal(path, plan).read_bytes() == raw
    assert fake.reads == 1 and fake.calls == []
