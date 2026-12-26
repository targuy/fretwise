"""H10/H11/H17 rehearsal: full preconditions, durable uncertainty and no blind replay."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path

# Fixtures include heterogeneous native values and intentionally malformed documents.
from typing import Any

import pytest

from fretwise.rig_research import execution
from fretwise.rig_research.execution import (
    ExecutionError,
    ExecutionRefused,
    execute_prepared,
    load_execution,
    prepare_execution,
    reconcile_execution,
)
from fretwise.rig_research.performance import compile_performance, performance_hash
from fretwise.rig_research.resources import resources_from_catalog
from tests.test_devices_headrush_core import FakeWriteTransport, _plan_and_catalog


def _hash(value: object) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    separators=(",", ":"), allow_nan=False).encode()).hexdigest()


def _state() -> dict[str, Any]:
    return {
        "rig": {"id": "fixture-rig", "name": "#FW - QA - Performance"},
        "dialogOpen": False,
        "identity": {"product": "fixture", "appVersion": "synthetic-only"},
        "properties": {
            "/Evil/Engine/Patch/Amp": {"Enabled": False, "Gain": 0.25},
            "/Evil/Engine/FootSwitch": {"SyntheticAssignment": "base", "Mode": "fixture"},
        },
        "presets": {"fixture-base": {"hash": "a" * 64}},
        "assets": {"fixture-ir": {"hash": "b" * 64}},
    }


def _plan(before: dict[str, Any]) -> dict[str, Any]:
    _, catalog = _plan_and_catalog(FakeWriteTransport())
    resources = resources_from_catalog(catalog)
    intent = {
        "schemaVersion": "performance.intent.v1", "id": "qa-execution",
        "resourceSnapshotHash": performance_hash(resources),
        "instances": [{"id": "amp", "module": "Amp", "slot": 6, "assetIds": []}],
        "controls": [{"id": "enabled", "instanceId": "amp", "kind": "bypass",
                      "owner": "fixed", "values": [False, True], "effects": []}],
        "layout": {"mode": "fixture", "banks": ["A"], "buttons": [1], "reserved": []},
        "initial": {"values": {"enabled": True}, "sceneId": None, "bank": "A", "groupStates": {}},
        "scenes": [], "groups": [], "passages": [], "assignments": [],
    }
    operations = [
        {"commandId": "instance:amp", "path": "/Evil/Engine/Patch/Amp",
         "property": "Gain", "value": 0.5, "scope": "rig"},
        {"commandId": "layout", "path": "/Evil/Engine/FootSwitch",
         "property": "SyntheticAssignment", "value": "verse", "scope": "rig"},
        {"commandId": "initial", "path": "/Evil/Engine/Patch/Amp",
         "property": "Enabled", "value": True, "scope": "rig"},
    ]
    for operation in operations:
        operation["readback"] = {key: operation[key] for key in ("path", "property", "value")}
    profile = {
        "schemaVersion": "device.performance.profile.v1", "id": "qa-fixture",
        "environment": "fixture", "intentHash": performance_hash(intent),
        "resourceSnapshotHash": performance_hash(resources), "deviceId": "headrush-core",
        "contractHash": resources["catalogHash"], **intent["layout"],
        "capabilities": ["bypass"], "evidenceIds": ["synthetic-fixture-only"],
        "mappings": [{"commandId": operation["commandId"],
                      "operations": [{key: value for key, value in operation.items()
                                      if key != "commandId"}]} for operation in operations],
    }
    return compile_performance(intent, profile=profile, observed_state=before, resources=resources,
                               qualification_verifier=lambda document: document == profile)


class FakeExecutionTransport:
    """Deterministic native-property emulator; no device client or network exists."""

    mode = "simulation"
    persistence_qualified = True

    def __init__(self, before: dict[str, Any]) -> None:
        self.state = copy.deepcopy(before)
        self.saved: dict[str, Any] | None = None
        self.mutations: list[str] = []
        self.reads = 0
        self.saves = 0
        self.reloads = 0
        self.fail_mutation: int | None = None
        self.fail_read: int | None = None
        self.fail_save = False
        self.reject_save = False
        self.fail_reload = False
        self.corrupt_reload = False
        self.crash_mutation = False

    def read_state(self) -> dict[str, Any]:
        self.reads += 1
        if self.reads == self.fail_read:
            raise OSError("Synthetic lost read response")
        return copy.deepcopy(self.state)

    def mutate(self, operation: dict[str, Any]) -> None:
        self.mutations.append(operation["id"])
        self.state["properties"][operation["path"]][operation["property"]] = operation["value"]
        if self.crash_mutation:
            raise KeyboardInterrupt("Synthetic process interruption after mutation")
        if len(self.mutations) == self.fail_mutation:
            raise OSError("Synthetic response lost after mutation took effect")

    def save(self) -> bool:
        self.saves += 1
        self.saved = copy.deepcopy(self.state)
        if self.fail_save:
            raise OSError("Synthetic response lost after save")
        return not self.reject_save

    def reload(self) -> dict[str, Any]:
        self.reloads += 1
        if self.fail_reload:
            raise OSError("Synthetic reload unavailable")
        assert self.saved is not None
        self.state = copy.deepcopy(self.saved)
        if self.corrupt_reload:
            self.state["properties"]["/Evil/Engine/Patch/Amp"]["Enabled"] = False
        return copy.deepcopy(self.state)


def _prepare(
    tmp_path: Path, persist: bool = False,
) -> tuple[dict[str, Any], FakeExecutionTransport]:
    before = _state()
    record = prepare_execution(_plan(before), before, journal_root=tmp_path, persist=persist)
    return record, FakeExecutionTransport(before)


def _execute(root: Path, record: dict[str, Any], fake: FakeExecutionTransport) -> dict[str, Any]:
    return execute_prepared(root, record["id"], fake, confirm=True,
                            confirm_token=record["confirmationToken"], write_enabled=True)


@pytest.mark.parametrize("persist,expected", [(False, "readback_verified"), (True, "persisted")])
def test_rehearsal_proves_readback_and_reload_separately_without_hardware_claim(
    tmp_path: Path, persist: bool, expected: str,
) -> None:
    record, fake = _prepare(tmp_path, persist=persist)
    backup = tmp_path / f"{record['id']}.backup.json"
    original_backup = backup.read_bytes()
    result = _execute(tmp_path, record, fake)
    assert result["state"] == expected
    assert result["mode"] == "simulation" and result["hardwareVerified"] is False
    assert result["persistenceVerified"] is persist
    assert result["completedOperations"] == ["op-0001", "op-0002", "op-0003"]
    assert fake.saves == fake.reloads == int(persist)
    assert fake.state == record["plan"]["nativeExpectedState"]
    assert backup.read_bytes() == original_backup
    assert load_execution(tmp_path, record["id"]) == result
    with pytest.raises(ExecutionRefused, match="rejeu"):
        _execute(tmp_path, record, fake)


@pytest.mark.parametrize("confirm,token,enabled", [
    (False, "correct", True), (True, None, True), (True, "stale", True), (True, "correct", False),
])
def test_consent_gates_refuse_before_any_observation_or_mutation(
    tmp_path: Path, confirm: bool, token: str | None, enabled: bool,
) -> None:
    record, fake = _prepare(tmp_path)
    with pytest.raises(ExecutionRefused):
        execute_prepared(tmp_path, record["id"], fake, confirm=confirm, write_enabled=enabled,
                         confirm_token=record["confirmationToken"] if token == "correct" else token)
    assert fake.reads == 0 and fake.mutations == []


@pytest.mark.parametrize("scope", ["gain", "assignment", "preset", "asset", "identity", "rig"])
def test_full_observed_state_drift_invalidates_review_before_first_mutation(
    tmp_path: Path, scope: str,
) -> None:
    record, fake = _prepare(tmp_path)
    if scope == "gain":
        fake.state["properties"]["/Evil/Engine/Patch/Amp"]["Gain"] = 0.9
    elif scope == "assignment":
        fake.state["properties"]["/Evil/Engine/FootSwitch"]["SyntheticAssignment"] = "other"
    elif scope == "rig":
        fake.state["rig"]["id"] = "other-rig"
    else:
        key = {"preset": "presets", "asset": "assets", "identity": "identity"}[scope]
        fake.state[key] = {"changed": True}
    with pytest.raises(ExecutionRefused, match="État différent"):
        _execute(tmp_path, record, fake)
    assert fake.mutations == []
    assert load_execution(tmp_path, record["id"])["state"] == "prepared"


@pytest.mark.parametrize("field,value", [("dialogOpen", True), ("dialogOpen", None),
                                          ("rig", {"id": "handmade", "name": "Personal"})])
def test_unresolved_dialog_or_non_fretwise_target_is_never_mutated(
    tmp_path: Path, field: str, value: object,
) -> None:
    record, fake = _prepare(tmp_path)
    fake.state[field] = value
    with pytest.raises(ExecutionRefused):
        _execute(tmp_path, record, fake)
    assert fake.mutations == []


@pytest.mark.parametrize("mutation", [1, 2, 3])
def test_lost_response_after_each_mutation_is_durable_unknown_and_never_replayed(
    tmp_path: Path, mutation: int,
) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    fake.fail_mutation = mutation
    result = _execute(tmp_path, record, fake)
    assert result["state"] == "unknown" and result["pendingOperation"] == f"op-{mutation:04d}"
    assert result["completedOperations"] == ["op-0001", "op-0002"][:mutation - 1]
    assert fake.saves == fake.reloads == 0
    assert result["persistenceVerified"] is False and result["hardwareVerified"] is False
    calls = len(fake.mutations)
    with pytest.raises(ExecutionRefused, match="rejeu"):
        _execute(tmp_path, record, fake)
    assert len(fake.mutations) == calls
    observed = reconcile_execution(tmp_path, record["id"], fake)
    assert observed["state"] == "unknown"
    assert observed["reconciliation"]["matchesExpected"] is (mutation == 3)
    assert fake.saves == fake.reloads == 0 and len(fake.mutations) == calls


def test_reconciliation_records_changed_target_or_dialog_without_mutating_it(
    tmp_path: Path,
) -> None:
    record, fake = _prepare(tmp_path)
    fake.fail_mutation = 1
    _execute(tmp_path, record, fake)
    fake.state["rig"] = {"id": "another-rig", "name": "Personal rig"}
    fake.state["dialogOpen"] = True
    result = reconcile_execution(tmp_path, record["id"], fake)
    assert result["state"] == "unknown"
    assert result["reconciliation"]["observedState"]["rig"]["id"] == "another-rig"
    assert result["reconciliation"]["matchesExpected"] is False
    assert fake.mutations == ["op-0001"]


@pytest.mark.parametrize("read_number", [3, 5, 7])
def test_readback_failure_after_each_operation_prevents_save_and_retry(
    tmp_path: Path, read_number: int,
) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    fake.fail_read = read_number
    result = _execute(tmp_path, record, fake)
    assert result["state"] == "unknown"
    assert result["pendingOperation"] == f"op-{(read_number - 1) // 2:04d}"
    assert fake.saves == 0
    with pytest.raises(ExecutionRefused):
        _execute(tmp_path, record, fake)


@pytest.mark.parametrize("read_number", [4, 6, 8])
def test_precondition_read_failure_between_mutations_stops_remaining_work(
    tmp_path: Path, read_number: int,
) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    fake.fail_read = read_number
    result = _execute(tmp_path, record, fake)
    assert result["state"] == "unknown"
    assert len(fake.mutations) == (read_number - 2) // 2
    assert fake.saves == fake.reloads == 0


@pytest.mark.parametrize("value", [float("nan"), float("inf"), True])
def test_nonfinite_or_wrong_type_readback_cannot_be_promoted_to_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, value: object,
) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    original = fake.mutate

    def mutate_and_corrupt(operation: dict[str, Any]) -> None:
        original(operation)
        fake.state["properties"]["/Evil/Engine/Patch/Amp"]["Gain"] = value

    monkeypatch.setattr(fake, "mutate", mutate_and_corrupt)
    result = _execute(tmp_path, record, fake)
    assert result["state"] == "unknown" and result["completedOperations"] == []
    assert fake.mutations == ["op-0001"] and fake.saves == 0


def test_indirect_unplanned_preset_change_is_visible_and_stops_execution(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    original = fake.mutate

    def mutate_and_change_shared_preset(operation: dict[str, Any]) -> None:
        original(operation)
        fake.state["presets"]["fixture-base"]["hash"] = "f" * 64

    monkeypatch.setattr(fake, "mutate", mutate_and_change_shared_preset)
    result = _execute(tmp_path, record, fake)
    assert result["state"] == "unknown" and result["completedOperations"] == []
    assert fake.mutations == ["op-0001"] and fake.saves == 0


@pytest.mark.parametrize("failure", ["fail_save", "reject_save", "fail_reload", "corrupt_reload"])
def test_save_acknowledgement_alone_never_proves_persistence(
    tmp_path: Path, failure: str,
) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    setattr(fake, failure, True)
    result = _execute(tmp_path, record, fake)
    assert result["state"] == "unknown" and result["persistenceVerified"] is False
    assert not any(event["state"] == "persisted" for event in result["events"])


def test_persistence_must_be_qualified_before_any_mutation(tmp_path: Path) -> None:
    record, fake = _prepare(tmp_path, persist=True)
    fake.persistence_qualified = False
    with pytest.raises(ExecutionRefused, match="qualifié"):
        _execute(tmp_path, record, fake)
    assert fake.reads == 0 and fake.mutations == []


def test_actual_hardware_transport_is_not_admitted_by_the_rehearsal(tmp_path: Path) -> None:
    record, fake = _prepare(tmp_path)
    fake.mode = "hardware"
    with pytest.raises(ExecutionRefused, match="matériel"):
        _execute(tmp_path, record, fake)
    assert fake.reads == 0 and fake.mutations == []


def test_process_interruption_leaves_started_journal_that_cannot_replay(tmp_path: Path) -> None:
    record, fake = _prepare(tmp_path)
    fake.crash_mutation = True
    with pytest.raises(KeyboardInterrupt):
        _execute(tmp_path, record, fake)
    stored = load_execution(tmp_path, record["id"])
    assert stored["state"] == "started" and stored["pendingOperation"] == "op-0001"
    with pytest.raises(ExecutionRefused):
        _execute(tmp_path, record, fake)
    assert fake.mutations == ["op-0001"]


def test_journal_write_failure_after_mutation_cannot_erase_uncertainty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    record, fake = _prepare(tmp_path)
    original = execution._persist

    def fail_after_readback(root: Path, value: dict[str, Any]) -> None:
        if value["completedOperations"]:
            raise OSError("Synthetic disk full after mutation")
        original(root, value)

    monkeypatch.setattr(execution, "_persist", fail_after_readback)
    with pytest.raises(ExecutionError, match="incertain"):
        _execute(tmp_path, record, fake)
    assert load_execution(tmp_path, record["id"])["state"] == "started"
    with pytest.raises(ExecutionRefused):
        _execute(tmp_path, record, fake)
    assert fake.mutations == ["op-0001"]


@pytest.mark.parametrize("target", ["backup", "journal", "plan"])
def test_altered_backup_journal_or_plan_is_refused_without_mutation(
    tmp_path: Path, target: str,
) -> None:
    record, fake = _prepare(tmp_path)
    suffix = ".backup.json" if target == "backup" else ".json"
    path = tmp_path / f"{record['id']}{suffix}"
    document = json.loads(path.read_bytes())
    if target == "backup":
        document["properties"]["/Evil/Engine/Patch/Amp"]["Gain"] = 0.9
    elif target == "journal":
        document["persistRequested"] = True
    else:
        document["plan"]["preview"]["assignments"].append("unreviewed")
    path.write_text(json.dumps(document), encoding="utf-8")
    with pytest.raises(ExecutionError):
        _execute(tmp_path, record, fake)
    assert fake.reads == 0 and fake.mutations == []


def test_new_plan_or_save_choice_requires_its_own_confirmation(tmp_path: Path) -> None:
    first, fake = _prepare(tmp_path)
    second = prepare_execution(first["plan"], _state(), journal_root=tmp_path, persist=True)
    with pytest.raises(ExecutionRefused, match="Jeton"):
        execute_prepared(tmp_path, second["id"], fake, confirm=True, write_enabled=True,
                         confirm_token=first["confirmationToken"])
    assert fake.mutations == []


@pytest.mark.parametrize("mutation", ["unknown", "outside", "readback", "uncompiled", "nan"])
def test_untrusted_plan_cannot_hide_an_operation_or_unknown_result(
    tmp_path: Path, mutation: str,
) -> None:
    before = _state()
    plan = _plan(before)
    if mutation == "unknown":
        plan["executeArbitrary"] = True
    elif mutation == "outside":
        plan["nativeOperations"][0]["path"] = "/Evil/Engine/Settings/Midi"
    elif mutation == "readback":
        plan["nativeOperations"][0]["readback"]["value"] = False
    elif mutation == "uncompiled":
        plan["nativeExpectedState"]["presets"] = {"silentlyChanged": True}
    else:
        plan["nativeOperations"][0]["value"] = float("nan")
    if mutation != "nan":
        plan["token"] = _hash({key: value for key, value in plan.items() if key != "token"})
    with pytest.raises(ExecutionError):
        prepare_execution(plan, before, journal_root=tmp_path)
    assert list(tmp_path.iterdir()) == []


def test_exclusive_journal_lock_prevents_competing_attempt(tmp_path: Path) -> None:
    record, fake = _prepare(tmp_path)
    lock = tmp_path / ".execution.lock"
    lock.write_text("existing attempt", encoding="utf-8")
    with pytest.raises(ExecutionRefused, match="cours"):
        _execute(tmp_path, record, fake)
    assert lock.read_text(encoding="utf-8") == "existing attempt"
    assert fake.mutations == []


@pytest.mark.parametrize("mutation", [
    "prepared_completed", "pending_type", "persisted_early", "wrong_event_state",
    "no_events", "no_timezone", "false_persistence", "false_reconciliation",
])
def test_rehashed_inconsistent_journal_cannot_replay_or_claim_success(
    tmp_path: Path, mutation: str,
) -> None:
    record, fake = _prepare(tmp_path)
    path = tmp_path / f"{record['id']}.json"
    document = json.loads(path.read_bytes())
    if mutation == "prepared_completed":
        document["completedOperations"] = ["op-0001"]
    elif mutation == "pending_type":
        document["pendingOperation"] = ["op-0001"]
    elif mutation == "persisted_early":
        document["state"] = "persisted"
        document["persistenceVerified"] = True
        document["events"].append({"state": "persisted", "operation": None,
                                   "at": "2026-10-14T12:00:00Z"})
    elif mutation == "wrong_event_state":
        document["events"][0]["state"] = "unknown"
    elif mutation == "no_events":
        document["events"] = []
    elif mutation == "no_timezone":
        document["events"][0]["at"] = "2026-10-14T12:00:00"
    elif mutation == "false_persistence":
        document["persistenceVerified"] = True
    else:
        document["reconciliation"] = {"observedState": _state(), "matchesExpected": True}
    document["journalHash"] = _hash({key: value for key, value in document.items()
                                      if key != "journalHash"})
    path.write_text(json.dumps(document), encoding="utf-8")
    with pytest.raises(ExecutionError):
        _execute(tmp_path, record, fake)
    assert fake.reads == 0 and fake.mutations == []


@pytest.mark.parametrize("identifier", [None, True, 1, [], {}, "../outside"])
def test_invalid_journal_identifier_fails_as_domain_error(
    tmp_path: Path, identifier: Any,
) -> None:
    with pytest.raises(ExecutionError):
        load_execution(tmp_path, identifier)
