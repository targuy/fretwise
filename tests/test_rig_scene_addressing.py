"""Synthetic admitted archives exercise projection and the existing preview engine."""

from __future__ import annotations

import hashlib
import json
import socket
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import native_preparation as native
from fretwise.rig_research import scene_addressing as module
from fretwise.rig_research import scene_persistence
from fretwise.rig_research.history import content_hash
from fretwise.rig_research.workbench_cli import rig_workbench
from tests.test_rig_native_preparation import _bench
from tests.test_rig_native_preparation import _case as _native_case
from tests.test_rig_scene_persistence import _fake, _run
from tests.test_rig_scene_qualification import _d, _pin, _seal


def _write(path: Path, value: object) -> dict[str, str]:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"path": str(path.resolve()), "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def _time(seconds: int) -> str:
    return (datetime(2035, 1, 1, tzinfo=UTC) + timedelta(seconds=seconds)).isoformat()


def _case(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, object]:
    """Real synthetic ancestor audit; only the project admission file is substituted."""
    case = _native_case(tmp_path, monkeypatch)
    monkeypatch.setattr(scene_persistence, "SETTLE_INTERVAL_SECONDS", 0)
    scratch = deepcopy(_d(case["state"]))
    destination = deepcopy(scratch)
    selected = next(
        _d(r)
        for r in cast(list[object], scratch["library"])
        if _d(r)["id"] != _d(_d(scratch["snapshot"])["rig"])["id"]
    )
    _d(_d(destination["snapshot"])["rig"]).update(selected)
    destination_paths = (tmp_path / "dest-1.json", tmp_path / "dest-2.json")
    for path in destination_paths:
        _pin(path, destination)
    method = tmp_path / "methods.json"
    _pin(
        method,
        {
            "x-methods": deepcopy(scene_persistence.METHODS),
            "properties": {"dirty": {"type": "boolean"}},
        },
    )
    plan = scene_persistence.prepare_scene_persistence_plan(
        parent_finish_journal=cast(Path, case["journal"]),
        destination_backup=destination_paths,
        method_metadata=method,
    )
    plan_path = tmp_path / "persistence.json"
    _seal(plan_path, plan)
    fake = _fake(plan_path, plan)
    assert _run(plan_path, plan, fake)["state"] == "complete"
    h12 = fake.journal
    h12_pin = {"path": str(h12), "sha256": hashlib.sha256(h12.read_bytes()).hexdigest()}
    off_dir, h15_dir = tmp_path / "off", tmp_path / "h15"
    off_dir.mkdir()
    h15_dir.mkdir()
    off_path, h15_path = off_dir / "operator-log.json", h15_dir / "operator-log.json"
    on = module._transition(scratch, True)

    def capture(directory: Path, stage: str, second: int, state: object, h15: bool):
        rows = []
        for index in (0, 1):
            raw = deepcopy(state)
            raw["snapshot"]["capturedAt"] = _time(second + index)
            name = f"{stage}-{index}.json"
            pin = _write(directory / name, raw)
            rows.append(
                {
                    "file": name,
                    "sha256" if h15 else "fileSha256": pin["sha256"],
                    "phase" if h15 else "stage": stage,
                    "at": _time(second + index)[:-6] + ".500000+00:00",
                }
            )
        return rows

    oc = sum(
        (
            capture(off_dir, stage, second, state, False)
            for stage, second, state in (
                ("preflight", 0, on),
                ("off_first", 4, scratch),
                ("off_repeat", 8, scratch),
            )
        ),
        [],
    )
    off = {
        "schemaVersion": "operator.scene-listening-log.v1",
        "state": "complete",
        "readAttempts": 6,
        "gesturesReported": 2,
        "maxReads": 6,
        "maxGestures": 2,
        "softwareWrites": 0,
        "loads": 0,
        "save": 0,
        "discard": 0,
        "networkDisconnect": 0,
        "captures": oc,
        "reports": [
            {
                "step": i,
                "position": 3,
                "label": "FW QA OFF",
                "pressCount": 1,
                "shortReleased": True,
                "confirmation": "Fixture single OFF",
                "recordedAt": _time(second),
            }
            for i, second in ((1, 3), (2, 7))
        ],
    }
    off_pin = _write(off_path, off)
    hp = _write(tmp_path / "h15-plan.json", {"h12": h12_pin})
    marker = tmp_path / "marker.json"
    _write(marker, {"journal": str(h15_path.resolve()), "planHash": hp["sha256"]})
    hc = sum(
        (
            capture(h15_dir, stage, second, state, True)
            for stage, second, state in (
                ("preflight", 100, scratch),
                ("connected_on", 104, on),
                ("final", 112, scratch),
            )
        ),
        [],
    )
    hr, attempts = [], []
    for action, position, second in (
        ("connected_on", 4, 103),
        ("wifi_off", None, 106),
        ("offline_off_1", 3, 107),
        ("offline_on", 4, 108),
        ("offline_off_2", 3, 109),
        ("wifi_on", None, 110),
    ):
        if position is None:
            raw = {"enabled": action == "wifi_on", "token": action, "statement": "Fixture Wi-Fi"}
            row = {
                "wifiEnabled": raw["enabled"],
                "statement": raw["statement"],
                "recordedAt": _time(second),
            }
        else:
            raw = {
                "position": position,
                "label": "FW QA ON" if position == 4 else "FW QA OFF",
                "pressCount": 1,
                "shortReleased": True,
                "statement": "Fixture press",
                "ampOnVisible": None,
                "audio": None,
                "token": action,
            }
            row = {**raw, "action": action, "recordedAt": _time(second)}
        hr.append(row)
        attempts.append({"raw": raw, "status": "accepted_declaration"})
    h15 = {
        "schemaVersion": "operator.h15-wifi-log.v1",
        "mode": "fixture",
        "state": "complete",
        "readAttempts": 6,
        "probeAttempts": 1,
        "connectedPresses": 1,
        "offlinePresses": 3,
        "wifiChanges": 2,
        "declaredPressCount": 4,
        "puts": 0,
        "loads": 0,
        "save": 0,
        "discard": 0,
        "actualHumanActionCountKnown": True,
        "challenge": None,
        "wifiOffConfirmed": True,
        "wifiOnConfirmed": True,
        "pins": {},
        "planPath": hp["path"],
        "planHash": hp["sha256"],
        "marker": str(marker),
        "captures": hc,
        "reports": hr,
        "humanAttempts": attempts,
        "probeResult": {
            "outcome": "unreachable_observed",
            "errorType": "WifiUnreachableBeforeHTTP",
            "causeType": "gaierror",
        },
        **dict.fromkeys((*module._FLAGS, "intermediateNativeStatesObserved"), False),
    }
    h15["recordHash"] = content_hash(h15)
    h15_pin = _write(h15_path, h15)
    admissions = tmp_path / "admissions.json"
    _write(
        admissions,
        {
            "schemaVersion": "headrush.scene-addressing-admissions.v1",
            "entries": [
                {
                    "id": "fixture",
                    "mode": "fixture",
                    "reviewedOn": "2035-01-01",
                    "h15": h15_pin["sha256"],
                    "off": off_pin["sha256"],
                    "h12": h12_pin["sha256"],
                }
            ],
        },
    )
    monkeypatch.setattr(module, "_ADMISSIONS_PATH", admissions)
    archive_dir = tmp_path / "archive-input"
    archive_dir.mkdir()
    archive = archive_dir / "archive.json"
    _write(archive, {"schemaVersion": module.ARCHIVE_SCHEMA, "h15": h15_pin, "off": off_pin})
    intent = _d(case["intent"])
    _d(intent["layout"])["buttons"] = [3, 4]
    for row, button in zip(
        cast(list[dict[str, object]], intent["assignments"]), (3, 4), strict=True
    ):
        row["button"] = button
    case.update(archive=archive, h15=h15_path, off=off_path, admissions=admissions, h12=h12)
    return case


def _build(case):
    return module.build_scene_addressing_evidence(case["h15"], case["off"])


def _prepare(case):
    return native.prepare_native_intent(
        case["intent"],
        resources=case["resources"],
        catalog=case["catalog"],
        observations=case["observations"],
        addressing_archive=case["archive"],
    )


def _reseal(case, key, value):
    if key == "h15":
        value["recordHash"] = content_hash({k: v for k, v in value.items() if k != "recordHash"})
    pin = _write(case[key], value)
    admission = json.loads(case["admissions"].read_bytes())
    admission["entries"][0][key] = pin["sha256"]
    _write(case["admissions"], admission)
    archive = json.loads(case["archive"].read_bytes())
    archive[key] = pin
    _write(case["archive"], archive)


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("No device or network construction")

    monkeypatch.setattr(CoreClient, "__init__", forbidden)
    monkeypatch.setattr(socket, "create_connection", forbidden)


def test_audited_projection_deterministic_and_immutable(tmp_path, monkeypatch):
    case = _case(tmp_path, monkeypatch)
    before = {p: p.read_bytes() for p in tmp_path.rglob("*.json")}
    result = _build(case)
    assert result == _build(case)
    assert result["status"] == "simulated_only" and result["mode"] == "fixture"
    assert result["access"]["off"]["button"] == "3"
    assert result["access"]["on"]["button"] == "4"
    assert result["access"]["bank"]["displayConfirmed"] is False
    assert [row["action"] for row in result["observations"]] == ["off", "off_repeat", "on"]
    assert result["wifi"]["intermediateNativeStatesObserved"] is False
    assert result["wifi"]["allLinksDisconnectedProven"] is False
    assert "finish" not in result["provenance"]
    assert all(result[k] is False for k in module._FLAGS)
    assert before == {p: p.read_bytes() for p in tmp_path.rglob("*.json")}


def test_loaded_rig_uses_new_mapping_and_keeps_old_dispute(tmp_path, monkeypatch):
    case = _case(tmp_path, monkeypatch)
    policy = json.loads(native._DISPUTES_PATH.read_bytes())
    old = json.loads(case["journal"].read_bytes())
    policy["disputes"][0]["finishJournalHash"] = old["journalHash"]
    policy_path = tmp_path / "disputes.json"
    _write(policy_path, policy)
    monkeypatch.setattr(native, "_DISPUTES_PATH", policy_path)
    result = _prepare(case)
    assert result["status"] == "prepared_offline" and result["operations"] == []
    assert result["evidencePolicy"]["disputes"] == policy["disputes"]
    assert result["evidencePolicy"]["historicalAccessExcluded"] is True
    assert all(result[k] is False for k in (*module._FLAGS, "authorizationReady", "applied"))
    old_result = native.prepare_native_intent(
        case["intent"],
        resources=case["resources"],
        catalog=case["catalog"],
        observations=case["observations"],
        scene_journal=case["journal"],
    )
    assert "mapping_disputed" in {r["code"] for r in old_result["refusals"]}
    case["intent"]["layout"]["buttons"] = [2, 3]
    for row, button in zip(case["intent"]["assignments"], (2, 3), strict=True):
        row["button"] = button
    refused = _prepare(case)
    assert refused["status"] == "refused" and refused["operations"] == []
    assert refused["expectedConfiguration"] is None


@pytest.mark.parametrize("fault", ["hardware", "report", "complete", "count", "flags"])
def test_rehashing_operator_log_does_not_admit_changed_archive(tmp_path, monkeypatch, fault):
    case = _case(tmp_path, monkeypatch)
    record = json.loads(case["h15"].read_bytes())
    if fault == "hardware":
        record["mode"] = "hardware"
    elif fault == "report":
        record["reports"][0]["position"] = 3
    elif fault == "complete":
        record["state"] = "stopped"
    elif fault == "count":
        record["offlinePresses"] = 99
    else:
        record["hardwareQualified"] = True
    record["recordHash"] = content_hash({k: v for k, v in record.items() if k != "recordHash"})
    _write(case["h15"], record)
    with pytest.raises(ValueError, match="non admises"):
        _build(case)


@pytest.mark.parametrize(
    "fault",
    [
        "stopped",
        "reports",
        "multi",
        "visible",
        "counter",
        "repeated",
        "order",
        "path",
        "missing",
        "qualification",
    ],
)
def test_admission_does_not_replace_structural_and_causal_validation(tmp_path, monkeypatch, fault):
    case = _case(tmp_path, monkeypatch)
    record = json.loads(case["h15"].read_bytes())
    if fault == "stopped":
        record["state"] = "stopped"
    elif fault == "reports":
        record["reports"] = []
    elif fault == "multi":
        record["reports"][0]["pressCount"] = 2
    elif fault == "visible":
        record["reports"][0]["ampOnVisible"] = False
    elif fault == "counter":
        record["connectedPresses"] = True
    elif fault == "repeated":
        record["captures"][1] = record["captures"][0]
    elif fault == "order":
        record["reports"][0]["recordedAt"] = _time(120)
    elif fault == "path":
        record["captures"][0]["file"] = "../escape.json"
    elif fault == "missing":
        record["captures"].pop()
    else:
        record["hardwareQualified"] = True
    _reseal(case, "h15", record)
    with pytest.raises(ValueError):
        _build(case)


@pytest.mark.parametrize("fault", ["dirty", "gain", "device", "no_transition"])
def test_changed_capture_even_with_revised_admission_refuses_full_state(
    tmp_path, monkeypatch, fault
):
    case = _case(tmp_path, monkeypatch)
    record = json.loads(case["h15"].read_bytes())
    for row in record["captures"][2:4]:
        path = case["h15"].parent / row["file"]
        state = json.loads(path.read_bytes())
        if fault == "dirty":
            state["dirty"] = True
        elif fault == "gain":
            state["snapshot"]["blocks"]["Amp"]["Gain"] = 0.99
        elif fault == "device":
            state["snapshot"]["device"]["appVersion"] = "other"
        else:
            state = module._transition(state, False)
        row["sha256"] = _write(path, state)["sha256"]
    _reseal(case, "h15", record)
    with pytest.raises(ValueError):
        _build(case)


@pytest.mark.parametrize("fault", ["missing", "duplicate", "schema", "malformed"])
def test_admission_missing_or_invalid_fails_closed(tmp_path, monkeypatch, fault):
    case = _case(tmp_path, monkeypatch)
    path = case["admissions"]
    value = json.loads(path.read_bytes())
    if fault == "missing":
        path.unlink()
    elif fault == "malformed":
        path.write_text("{")
    else:
        if fault == "duplicate":
            value["entries"].append(value["entries"][0])
        else:
            value["schemaVersion"] = "invalid"
        _write(path, value)
    with pytest.raises((ValueError, OSError)):
        _build(case)


@pytest.mark.parametrize("changed", ["admissions", "h15", "capture"])
def test_toctou_before_return_refuses_projection(tmp_path, monkeypatch, changed):
    case = _case(tmp_path, monkeypatch)
    original = module._Addressing.check

    def check(self):
        path = case[changed] if changed != "capture" else case["h15"].parent / "preflight-0.json"
        path.write_bytes(path.read_bytes() + b" ")
        original(self)

    monkeypatch.setattr(module._Addressing, "check", check)
    with pytest.raises(ValueError, match="modifi"):
        _build(case)


def test_cli_explicit_archive_success_exclusivity_and_candidate_refusal(tmp_path, monkeypatch):
    case = _case(tmp_path, monkeypatch)
    bench, resource_id, performance_id = _bench(tmp_path, case)
    catalog = tmp_path / "catalog.json"
    _write(catalog, case["catalog"].to_json())
    output_dir = tmp_path / "export"
    output_dir.mkdir()
    output = output_dir / "preview.json"
    args = [
        "native-prepare",
        "loaded-rig",
        performance_id,
        "--resource-id",
        resource_id,
        "--catalog",
        str(catalog),
        "--store",
        str(bench.dossiers.root),
        "--addressing-archive",
        str(case["archive"]),
        "--output",
        str(output),
    ]
    for observation in case["observations"]:
        args.extend(["--observation", str(observation)])
    runner = CliRunner()
    result = runner.invoke(rig_workbench, args)
    assert result.exit_code == 0, result.output
    assert json.loads(output.read_bytes())["status"] == "prepared_offline"
    assert runner.invoke(rig_workbench, args).exit_code != 0
    assert (
        runner.invoke(rig_workbench, [*args, "--scene-journal", str(case["journal"])]).exit_code
        != 0
    )
    args[1] = "candidate"
    assert "loaded-rig" in runner.invoke(rig_workbench, args).output
