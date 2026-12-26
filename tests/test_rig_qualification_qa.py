"""Independent adversarial checks for the narrowly approved two-load protocol."""

from __future__ import annotations

import json
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import DeviceWriteTransport
from fretwise.rig_research import qualification
from fretwise.rig_research.qualification import CoreLoadOnlyTransport, QualificationRefused
from tests.test_rig_qualification import SOURCE_ID, TARGET_ID, fake_for, make_plan, run_plan

_GUID = "10000000-0000-4000-8000-000000000001"


class AckClient:
    """A fake exposes invocation only, making unrelated mutations unavailable."""

    def __init__(self, acknowledgement: object) -> None:
        self.acknowledgement = acknowledgement
        self.calls: list[tuple[str, str, list[object]]] = []

    def invoke(self, path: str, method: str, arguments: list[object]) -> object:
        """Record the sole request and return the explicitly chosen acknowledgement."""
        self.calls.append((path, method, arguments))
        return self.acknowledgement


@pytest.mark.parametrize("acknowledgement", [False, None, 0, 1, "true", {}, []])
def test_native_load_requires_explicit_true_acknowledgement(acknowledgement: object) -> None:
    client = AckClient(acknowledgement)
    adapter = CoreLoadOnlyTransport(cast(DeviceWriteTransport, client))
    with pytest.raises(QualificationRefused):
        adapter.load_rig(_GUID)
    assert client.calls == [("/Evil/API/Rigs", "loadRigConfirm", [_GUID, ""])]


def test_native_load_exposes_only_exact_guid_and_empty_confirmation_argument() -> None:
    client = AckClient(True)
    adapter = CoreLoadOnlyTransport(cast(DeviceWriteTransport, client))
    adapter.load_rig(_GUID)
    assert client.calls == [("/Evil/API/Rigs", "loadRigConfirm", [_GUID, ""])]


@pytest.mark.parametrize("identifier", ["", "../source", "not-a-guid", "{" + _GUID + "}"])
def test_native_load_rejects_noncanonical_identifier_before_invocation(identifier: str) -> None:
    client = AckClient(True)
    with pytest.raises(QualificationRefused):
        CoreLoadOnlyTransport(cast(DeviceWriteTransport, client)).load_rig(identifier)
    assert client.calls == []


@pytest.mark.parametrize("first_read", [1, 5])
@pytest.mark.parametrize("fault", ["missing_source", "missing_scratch", "renamed", "duplicate"])
def test_library_drift_blocks_first_or_return_load(
    tmp_path: Path, first_read: int, fault: str,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count < first_read:
            return
        library = cast(list[dict[str, object]], state["library"])
        if fault == "missing_source":
            state["library"] = [row for row in library if row["id"] != SOURCE_ID]
        elif fault == "missing_scratch":
            state["library"] = [row for row in library if row["id"] != TARGET_ID]
        elif fault == "renamed":
            library[1]["name"] = "A different scratch"
        else:
            library.append(dict(library[1]))

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    assert result["state"] == ("refused" if first_read == 1 else "unknown")
    assert fake.calls == ([] if first_read == 1 else [TARGET_ID])
    assert result["sourceRestored"] is False


@pytest.mark.parametrize("fault", ["program_change", "gain", "assignment", "routing"])
def test_stable_scratch_change_with_dirty_false_stops_return(
    tmp_path: Path, fault: str,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count < 5:
            return
        assert state["dirty"] is False
        snapshot = cast(dict[str, object], state["snapshot"])
        if fault == "program_change":
            cast(dict[str, object], snapshot["rig"])["programChange"] = 99
        elif fault == "gain":
            cast(dict[str, object], snapshot["blocks"])["Amp"] = {"Gain": 0.8, "On": True}
        elif fault == "assignment":
            cast(dict[str, object], snapshot["footswitch"])["ModeNew1"] = 2
        else:
            cast(dict[str, object], state["chainProperties"])["Routing"] = 1

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == [TARGET_ID]
    assert result["sourceRestored"] is False


@pytest.mark.parametrize("failed_read", range(1, 9))
def test_read_failure_at_every_checkpoint_cannot_trigger_compensation(
    tmp_path: Path, failed_read: int,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)

    def mutate(count: int, state: dict[str, object]) -> None:
        if count == failed_read:
            raise TimeoutError("Synthetic read failure")

    fake.mutate = mutate
    result = run_plan(path, plan, fake)
    expected = [] if failed_read < 3 else [TARGET_ID] if failed_read < 7 else [TARGET_ID, SOURCE_ID]
    assert fake.calls == expected
    assert result["state"] == ("unknown" if expected else "refused")
    assert result["sourceRestored"] is False
    prior_reads = fake.reads
    with pytest.raises(QualificationRefused):
        run_plan(path, plan, fake)
    assert fake.calls == expected and fake.reads == prior_reads


def test_process_interruption_after_effect_leaves_durable_unknown_and_no_replay(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    original = fake.load_rig

    def load_then_crash(identifier: str) -> None:
        original(identifier)
        raise KeyboardInterrupt

    monkeypatch.setattr(fake, "load_rig", load_then_crash)
    with pytest.raises(KeyboardInterrupt):
        run_plan(path, plan, fake)
    stored = json.loads(fake.journal_path.read_bytes())
    assert stored["state"] == "unknown"
    assert stored["pending"]["arguments"] == [TARGET_ID, ""]
    with pytest.raises(QualificationRefused):
        run_plan(path, plan, fake)
    assert fake.calls == [TARGET_ID]


def test_snapshot_disk_failure_after_outbound_load_stops_return(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = make_plan(tmp_path)
    fake = fake_for(tmp_path, plan)
    original = qualification._persist

    def fail_scratch(path: Path, document: dict[str, object]) -> None:
        if path.name == "scratch-1.json":
            raise OSError("Synthetic full disk")
        original(path, document)

    monkeypatch.setattr(qualification, "_persist", fail_scratch)
    result = run_plan(path, plan, fake)
    assert result["state"] == "unknown" and fake.calls == [TARGET_ID]
    assert result["sourceRestored"] is False
    assert json.loads(fake.journal_path.read_bytes())["pending"]["arguments"] == [TARGET_ID, ""]
