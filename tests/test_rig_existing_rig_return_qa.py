"""Adversarial one-return checks built from a genuinely stopped fixture parent."""

from __future__ import annotations

import json
import socket
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import CoreClient, CoreWriteClient
from fretwise.rig_research import existing_rig_return as module
from fretwise.rig_research import existing_rig_trial as prior
from tests.test_rig_existing_rig_trial import SOURCE, _fake, _plan, _start, _states
from tests.test_rig_scene_qualification import _d, _pin, _seal


@pytest.fixture(autouse=True)
def _offline(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("No real network or device permitted in QA")

    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    monkeypatch.setattr(CoreClient, "_get", forbidden)
    monkeypatch.setattr(CoreWriteClient, "invoke", forbidden)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(prior, "SETTLE_INTERVAL_SECONDS", 0)


@dataclass
class ReturnDevice:
    """Independent current/returned RAM with durable-attempt checks."""

    journal: Path
    current: dict[str, object]
    expected: dict[str, object]
    mode: str = "fixture"
    reads: int = 0
    calls: list[str] = field(default_factory=list)
    lose_ack: bool = False
    wrong_return: bool = False

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        record = json.loads(self.journal.read_bytes())
        assert record["reads"] == self.reads
        assert record["events"][-1]["kind"] == "read_attempt"
        return deepcopy(self.current)

    def load_rig(self, rig_id: str) -> None:
        record = json.loads(self.journal.read_bytes())
        assert record["loads"] == 1 and record["pending"] is True
        assert record["events"][-1]["kind"] == "load_attempt"
        assert record["parentLoads"] == 0 and record["outwardJourneyProven"] is False
        assert not self.calls and rig_id == SOURCE["id"]
        self.calls.append(rig_id)
        self.current = deepcopy(self.expected)
        if self.wrong_return:
            _d(_d(self.current["snapshot"])["footswitch"])["LastScene"] = 9
        if self.lose_ack:
            raise TimeoutError("Effect happened; acknowledgement lost")


def _case(tmp_path: Path) -> tuple[Path, dict[str, object], ReturnDevice, Path]:
    original = tmp_path / "original"
    original.mkdir()
    parent_path, parent_plan = _plan(original)
    parent_device = _fake(parent_path, parent_plan)
    parent_device.current = _states()[1]
    stopped = _start(parent_path, parent_plan, parent_device)
    assert stopped["state"] == "unknown" and stopped["loads"] == 0
    assert parent_device.reads == 1 and not parent_device.calls
    record, compiled, _ = prior._read(parent_device.journal)
    observed = _d(json.loads((parent_device.journal.parent / "capture-00.json").read_bytes()))
    recon = tmp_path / "reconciliation"
    recon.mkdir()
    current_paths = (recon / "current-1.json", recon / "current-2.json")
    after = prior._date(cast(list[dict[str, object]], record["events"])[-1]["at"])
    for i, path in enumerate(current_paths, 1):
        current = deepcopy(observed)
        _d(current["snapshot"])["capturedAt"] = (after + timedelta(seconds=i)).isoformat()
        _pin(path, current)
    expected_paths = tuple(
        Path(str(row["path"])) for row in cast(list[dict[str, object]], parent_plan["baseline"])
    )
    plan = module.prepare_return(
        current_paths, cast(tuple[Path, Path], expected_paths), parent_device.journal
    )
    plan_path = tmp_path / "return-plan.json"
    _seal(plan_path, plan)
    device = ReturnDevice(
        tmp_path / "returns" / str(plan["reviewHash"]) / "journal.json",
        observed,
        compiled.source,
    )
    return plan_path, plan, device, parent_device.journal


def _auth(plan: dict[str, object]) -> module.ReturnAuthorization:
    return module.ReturnAuthorization(
        review_hash=str(plan["reviewHash"]),
        scope="existing_rig_return_only",
        one_load_confirmed=True,
        operator="Offline QA",
    )


def _execute(path: Path, plan: dict[str, object], device: ReturnDevice) -> dict[str, object]:
    return module.execute_return(
        path,
        journal_root=path.parent / "returns",
        authorization=_auth(plan),
        listening_report=prior.ExistingRigListeningReport(True, True, "Qualitative report"),
        transport=device,
    )


def test_one_return_never_promotes_unknown_parent_or_creates_outward_journey(
    tmp_path: Path,
) -> None:
    path, plan, device, parent = _case(tmp_path)
    parent_bytes = parent.read_bytes()
    result = _execute(path, plan, device)
    assert result["state"] == "returned_verified" and result["sourceReturned"] is True
    assert result["loads"] == 1 and result["reads"] == 4
    assert device.calls == [SOURCE["id"]]
    assert result["parentLoads"] == 0 and result["outwardJourneyProven"] is False
    assert all(
        result[k] is False
        for k in (
            "nativeReady",
            "hardwareQualified",
            "persistenceQualified",
            "audioQualified",
        )
    )
    assert parent.read_bytes() == parent_bytes
    assert prior._read(parent)[0]["state"] == "unknown"


def test_copied_parent_observation_does_not_become_fresh_reconciliation(tmp_path: Path) -> None:
    path, plan, _, parent = _case(tmp_path)
    first = cast(list[dict[str, object]], plan["current"])[0]
    target = Path(str(first["path"]))
    target.write_bytes((parent.parent / "capture-00.json").read_bytes())
    first.update(prior._file_pin(target))
    _seal(path, plan)
    assert module.validate_return_plan(plan)
    assert not (parent.parent / ".existing-rig-return.started.json").exists()


def test_original_capture_path_cannot_be_reused_even_with_declared_fresh_timestamp(
    tmp_path: Path,
) -> None:
    path, plan, _, parent = _case(tmp_path)
    current = cast(list[dict[str, object]], plan["current"])
    current[0] = prior._file_pin(parent.parent / "capture-00.json")
    _seal(path, plan)
    assert module.validate_return_plan(plan)


@pytest.mark.parametrize("use_original", [False, True])
def test_declared_parent_observation_plus_later_confirmation_is_honest_and_usable(
    tmp_path: Path,
    use_original: bool,
) -> None:
    path, plan, device, parent = _case(tmp_path)
    parent_bytes = parent.read_bytes()
    current = cast(list[dict[str, object]], plan["current"])
    original = parent.parent / "capture-00.json"
    first = original if use_original else Path(str(current[0]["path"]))
    if not use_original:
        first.write_bytes(original.read_bytes())
    expected = cast(list[dict[str, object]], plan["expectedReturn"])
    plan = module.prepare_return(
        (first, Path(str(current[1]["path"]))),
        (Path(str(expected[0]["path"])), Path(str(expected[1]["path"]))),
        parent,
    )
    assert plan["currentEvidence"] == "parent_observation_plus_confirmation"
    assert not module.validate_return_plan(plan)
    _seal(path, plan)
    device.journal = path.parent / "returns" / str(plan["reviewHash"]) / "journal.json"
    result = _execute(path, plan, device)
    assert result["state"] == "returned_verified" and result["loads"] == 1
    assert result["parentLoads"] == 0 and result["outwardJourneyProven"] is False
    assert parent.read_bytes() == parent_bytes


def test_fresh_capture_cannot_be_labelled_as_exact_parent_observation(tmp_path: Path) -> None:
    path, plan, device, parent = _case(tmp_path)
    assert plan["currentEvidence"] == "two_post_parent_captures"
    plan["currentEvidence"] = "parent_observation_plus_confirmation"
    _seal(path, plan)
    assert module.validate_return_plan(plan)
    with pytest.raises(ValueError):
        _execute(path, plan, device)
    assert device.reads == 0 and device.calls == []
    assert not (parent.parent / ".existing-rig-return.started.json").exists()


@pytest.mark.parametrize("change", ["parameters", "footswitch", "source_guid"])
def test_two_stable_destination_captures_must_match_original_source(
    tmp_path: Path,
    change: str,
) -> None:
    path, plan, _, _ = _case(tmp_path)
    replacement = tmp_path / "wrong-destination"
    replacement.mkdir()
    pairs = cast(list[dict[str, object]], plan["expectedReturn"])
    for i, descriptor in enumerate(pairs):
        value = json.loads(Path(str(descriptor["path"])).read_bytes())
        snap = _d(value["snapshot"])
        if change == "parameters":
            _d(_d(snap["blocks"])["Amp"])["Gain"] = 0.314
        elif change == "footswitch":
            _d(snap["footswitch"])["LastScene"] = 8
        else:
            _d(snap["rig"])["id"] = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
        pairs[i] = _pin(replacement / f"state-{i}.json", value)
    _seal(path, plan)
    assert module.validate_return_plan(plan)


@pytest.mark.parametrize("fault", ["old_scope", "parent_hash", "numeric_agreement"])
def test_prior_or_ambiguous_consent_has_no_transport_or_reservation_effect(
    tmp_path: Path,
    fault: str,
) -> None:
    path, plan, device, parent = _case(tmp_path)
    consent = _auth(plan)
    values = dict(
        review_hash=consent.review_hash,
        scope=consent.scope,
        one_load_confirmed=consent.one_load_confirmed,
        operator=consent.operator,
    )
    if fault == "old_scope":
        values["scope"] = "existing_rig_audition"
    elif fault == "parent_hash":
        values["review_hash"] = json.loads(parent.read_bytes())["reviewHash"]
    else:
        values["one_load_confirmed"] = 1
    with pytest.raises(ValueError):
        module.execute_return(
            path,
            journal_root=path.parent / "returns",
            authorization=module.ReturnAuthorization(**values),  # type: ignore[arg-type]
            listening_report=prior.ExistingRigListeningReport(True, True, ""),
            transport=device,
        )
    assert device.calls == [] and device.reads == 0
    assert not (parent.parent / ".existing-rig-return.started.json").exists()


def test_lost_return_ack_cannot_be_replayed_from_copied_plan_or_other_root(tmp_path: Path) -> None:
    path, plan, device, parent = _case(tmp_path)
    parent_bytes = parent.read_bytes()
    device.lose_ack = True
    result = _execute(path, plan, device)
    assert result["state"] == "unknown" and result["pending"] is True
    assert device.calls == [SOURCE["id"]] and device.reads == 2
    copied = path.parent / "copied-plan.json"
    copied.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        module.execute_return(
            copied,
            journal_root=path.parent / "other-root",
            authorization=_auth(plan),
            listening_report=prior.ExistingRigListeningReport(True, True, ""),
            transport=device,
        )
    assert device.calls == [SOURCE["id"]] and parent.read_bytes() == parent_bytes


def test_source_guid_with_wrong_native_state_never_qualifies_return(tmp_path: Path) -> None:
    path, plan, device, parent = _case(tmp_path)
    parent_bytes = parent.read_bytes()
    device.wrong_return = True
    result = _execute(path, plan, device)
    assert result["state"] == "unknown" and result["sourceReturned"] is False
    assert result["reads"] == 14 and result["loads"] == 1
    assert device.calls == [SOURCE["id"]] and parent.read_bytes() == parent_bytes


def test_parent_changed_during_guard_prevents_return(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan, device, parent = _case(tmp_path)
    original = device.read_state

    def changed_parent() -> dict[str, object]:
        value = original()
        if device.reads == 2:
            parent.write_bytes(parent.read_bytes() + b" ")
        return value

    monkeypatch.setattr(device, "read_state", changed_parent)
    result = _execute(path, plan, device)
    assert result["state"] == "unknown" and result["loads"] == 0
    assert device.calls == [] and device.reads == 2


def test_capture_replaced_before_pinning_prevents_return(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan, device, _ = _case(tmp_path)
    original = module.write_document

    def corrupted(file: Path, value: dict[str, object]) -> None:
        original(file, value)
        if file.name == "capture-00.json":
            changed = deepcopy(value)
            _d(_d(changed["snapshot"])["footswitch"])["LastScene"] = 9
            file.write_text(json.dumps(changed), encoding="utf-8")

    monkeypatch.setattr(module, "write_document", corrupted)
    result = _execute(path, plan, device)
    assert result["state"] == "unknown" and result["loads"] == 0
    assert device.calls == [] and device.reads == 1


def test_new_plan_cannot_redirect_operation_back_to_already_loaded_rig(tmp_path: Path) -> None:
    path, plan, _, _ = _case(tmp_path)
    _d(plan["operation"])["arguments"] = [_d(plan["source"])["id"], ""]
    _seal(path, plan)
    assert module.validate_return_plan(plan)


@pytest.mark.parametrize("scenario", ["load_attempted", "source_observed"])
def test_other_genuine_unknown_parent_cannot_authorize_this_return(
    tmp_path: Path,
    scenario: str,
) -> None:
    path, plan, _, _ = _case(tmp_path)
    other = tmp_path / "different-parent"
    other.mkdir()
    parent_path, parent_plan = _plan(other)
    fake = _fake(parent_path, parent_plan)
    if scenario == "load_attempted":
        fake.fail_load = 1
    else:
        _d(_d(_d(fake.current["snapshot"])["blocks"])["Amp"])["Gain"] = 0.123
    record = _start(parent_path, parent_plan, fake)
    assert record["state"] == "unknown"
    prior._read(fake.journal)
    plan["parentJournal"] = prior._file_pin(fake.journal)
    _seal(path, plan)
    assert module.validate_return_plan(plan)
    assert not (fake.journal.parent / ".existing-rig-return.started.json").exists()
