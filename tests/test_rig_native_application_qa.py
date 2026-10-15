"""Independent failure-boundary checks for the strictly limited RAM application."""

from __future__ import annotations

import hashlib
import json
import socket
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import CoreClient, CoreWriteClient
from fretwise.rig_research import native_application as module
from fretwise.rig_research.resources import content_hash
from tests.test_rig_native_application import _adapter, _apply, _fake, _plan
from tests.test_rig_scene_qualification import _d


@pytest.fixture(autouse=True)
def _no_real_device(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("QA cannot access device or network")

    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    monkeypatch.setattr(CoreClient, "_get", forbidden)
    monkeypatch.setattr(CoreWriteClient, "invoke", forbidden)
    monkeypatch.setattr(CoreWriteClient, "set_properties", forbidden)
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)


def test_concurrent_applications_can_spend_only_one_durable_reservation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    first, second = _fake(path, plan), _fake(path, plan)
    gate = Barrier(2)

    def execute(fake: object) -> object:
        gate.wait(timeout=10)
        try:
            return _apply(path, plan, fake)  # type: ignore[arg-type]
        except ValueError as exc:
            return exc

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(execute, [first, second]))
    successes = [value for value in results if isinstance(value, dict)]
    assert len(successes) == 1 and successes[0]["state"] == "configuration_simulated"
    assert sum(isinstance(value, ValueError) for value in results) == 1
    assert len(first.calls) + len(second.calls) == 1
    assert first.reads + second.reads == 4


@pytest.mark.parametrize("event", ["put_attempt", "put_ack"])
def test_journal_write_failure_never_causes_retry_or_false_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, event: str
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    persist = module._persist
    failed = False

    def failing(journal: Path, record: dict[str, object]) -> None:
        nonlocal failed
        events = cast(list[dict[str, object]], record["events"])
        if events and events[-1]["kind"] == event and not failed:
            failed = True
            raise OSError("Synthetic durable-journal failure")
        persist(journal, record)

    monkeypatch.setattr(module, "_persist", failing)
    result = _apply(path, plan, fake)
    assert failed and result["state"] == "unknown"
    assert result["pending"] is True and result["applied"] is False
    assert result["configurationObserved"] is False and result["simulationVerified"] is False
    assert fake.reads == 2 and len(fake.calls) == int(event == "put_ack")
    assert json.loads(fake.journal.read_bytes())["state"] == "unknown"
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert len(fake.calls) == int(event == "put_ack")


def test_capture_replaced_before_admission_stops_before_any_put(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    write = module.write_document

    def replace(file: Path, value: dict[str, object]) -> None:
        write(file, value)
        if file.name == "capture-00.json":
            changed = deepcopy(value)
            module._fs(changed)["LastScene"] = 99
            file.write_text(json.dumps(changed), encoding="utf-8")

    monkeypatch.setattr(module, "write_document", replace)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["puts"] == 0
    assert fake.reads == 1 and fake.calls == []


@pytest.mark.parametrize("proof", ["plan", "admission", "reservation"])
def test_dependency_replaced_during_last_guard_refuses_mutation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, proof: str
) -> None:
    path, plan, case = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    anchor = cast(tuple[Path, Path], case["observations"])[0].parent
    target = {
        "plan": path,
        "admission": cast(Path, case["admissions"]),
        "reservation": anchor / ".native-application.started.json",
    }[proof]
    read = fake.read_state

    def changed() -> dict[str, object]:
        value = read()
        if fake.reads == 2:
            target.write_bytes(target.read_bytes() + b" ")
        return value

    monkeypatch.setattr(fake, "read_state", changed)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["puts"] == 0
    assert fake.reads == 2 and fake.calls == []


def test_noop_cannot_assert_existing_configuration_after_live_parameter_drift(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch, neutral=False)
    assert plan["operation"] is None
    fake = _fake(path, plan)
    amp = _d(_d(_d(fake.current["snapshot"])["blocks"])["Amp"])
    amp["On"] = not cast(bool, amp["On"])
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["puts"] == 0
    assert result["simulationVerified"] is False and result["configurationObserved"] is False
    assert fake.reads == 1 and fake.calls == []


@pytest.mark.parametrize("field", ["amp_on", "other_scene", "last_scene", "device"])
def test_post_put_drift_outside_reviewed_publication_stops_at_first_observation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, field: str
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    read = fake.read_state

    def changed() -> dict[str, object]:
        value = read()
        if fake.reads == 3:
            snap = _d(value["snapshot"])
            if field == "amp_on":
                amp = _d(_d(snap["blocks"])["Amp"])
                amp["On"] = not cast(bool, amp["On"])
            elif field == "other_scene":
                fs = module._fs(value)
                fs["SceneActive10"] = not cast(bool, fs["SceneActive10"])
            elif field == "last_scene":
                module._fs(value)["LastScene"] = 99
            else:
                _d(snap["device"])["appVersion"] = "unreviewed-firmware"
        return value

    monkeypatch.setattr(fake, "read_state", changed)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["pending"] is True
    assert fake.reads == 3 and len(fake.calls) == 1
    assert result["configurationObserved"] is False and result["simulationVerified"] is False


@pytest.mark.parametrize("property_name,value", [("Scene8_3_Mode", True), ("FootSwitchColour7", 2)])
def test_publication_does_not_admit_equal_numeric_bool_or_unreviewed_colour(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    property_name: str,
    value: object,
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    read = fake.read_state

    def changed() -> dict[str, object]:
        result = read()
        if fake.reads == 3:
            module._fs(result)[property_name] = value
        return result

    monkeypatch.setattr(fake, "read_state", changed)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and fake.reads == 3 and len(fake.calls) == 1


@pytest.mark.parametrize(
    "field,value",
    [
        ("host", "other-device"),
        ("base_url", "http://127.0.0.1/other"),
        ("timeout", 8),
        ("timeout", True),
    ],
)
def test_native_boundary_requires_same_endpoint_and_bounded_typed_timeout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, field: str, value: object
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    client, _ = _adapter(path, plan, monkeypatch)
    writer = SimpleNamespace(
        host=client.host,
        base_url=client.base_url,
        timeout=client.timeout,
        set_properties=client.set_properties,
    )
    setattr(writer, field, value)
    with pytest.raises(ValueError):
        module.CoreNativeApplicationTransport(client, writer, plan)
    assert client.gets == [] and client.puts == []


def test_writer_endpoint_changed_after_final_guard_cannot_receive_put(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    client, _ = _adapter(path, plan, monkeypatch)
    writer = SimpleNamespace(
        host=client.host,
        base_url=client.base_url,
        timeout=client.timeout,
        set_properties=client.set_properties,
    )
    adapter = module.CoreNativeApplicationTransport(client, writer, plan)
    persist = module._persist

    def changed(journal: Path, record: dict[str, object]) -> None:
        persist(journal, record)
        events = cast(list[dict[str, object]], record["events"])
        if events and events[-1]["kind"] == "put_attempt":
            writer.host = "different-device"

    monkeypatch.setattr(module, "_persist", changed)
    result = _apply(path, plan, adapter)
    assert result["state"] == "unknown" and result["pending"] is True
    assert result["reads"] == 2 and result["readRequests"] == len(client.gets) == 26
    assert client.puts == []


def test_native_noop_has_no_write_capability_even_after_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch, neutral=False)
    client, adapter = _adapter(path, plan, monkeypatch)
    result = _apply(path, plan, adapter)
    assert result["state"] == "asserted_existing" and result["puts"] == 0
    assert result["simulationVerified"] is True
    assert result["applied"] is False and result["configurationObserved"] is False
    with pytest.raises(ValueError):
        adapter.set_properties("/Evil/Engine/FootSwitch", dict(module.FIELDS))
    assert client.puts == [] and len(client.gets) == 26


def test_archived_full_catalog_with_nonempty_enums_round_trips_as_strict_json() -> None:
    path = (
        Path(__file__).resolve().parents[1]
        / "data/devices/headrush-core/catalog/5.1.0.2a63755.json"
    )
    original = path.read_bytes()
    document = json.loads(original)
    assert any(param.get("options") for block in document["blocks"] for param in block["params"])
    rebuilt = module._catalog(document).to_json()
    assert content_hash(rebuilt) == content_hash(document)
    assert rebuilt == document
    assert path.read_bytes() == original


def test_large_plan_stays_pinned_through_one_put_without_oversized_journal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    inputs = deepcopy(_d(plan["inputs"]))
    blocks = cast(list[dict[str, object]], _d(inputs["catalog"])["blocks"])
    cast(list[dict[str, object]], blocks[0]["params"]).append(
        {
            "name": "UnusedLargeEnum",
            "type": "integer",
            "minimum": 0,
            "maximum": 0,
            "default": 0,
            "options": ["x" * (2 * 1024 * 1024)],
        }
    )
    plan = module._derive(inputs).plan
    raw = json.dumps(plan, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    assert 2 * 1024 * 1024 < len(raw) < module.MAX_BYTES
    path.write_bytes(raw)
    fake = _fake(path, plan)
    result = _apply(path, plan, fake)
    assert result["state"] == "configuration_simulated" and result["puts"] == 1
    assert fake.reads == 4 and len(fake.calls) == 1
    journal_bytes = fake.journal.read_bytes()
    assert len(journal_bytes) < 2 * 1024 * 1024
    journal = json.loads(journal_bytes)
    assert "plan" not in journal
    assert journal["planPath"] == str(path.resolve())
    assert journal["planFileHash"] == hashlib.sha256(raw).hexdigest()
    assert path.read_bytes() == raw
    with pytest.raises(ValueError):
        _apply(path, plan, fake)
    assert len(fake.calls) == 1
