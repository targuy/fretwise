"""Adversarial checks of evidence projection; all source journals are synthetic."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.rig_research import scene_evidence as module
from fretwise.rig_research import scene_finish as finish
from fretwise.rig_research import scene_repair, scene_witness
from fretwise.rig_research import workbench_cli as cli
from tests.test_rig_scene_finish import _advance, _journal, _plan, _reader, _start
from tests.test_rig_scene_qualification import _d
from tests.test_rig_scene_witness import ReadOnlyDevice


@pytest.fixture(autouse=True)
def _no_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    for target in (finish, scene_repair, scene_witness):
        monkeypatch.setattr(target, "SETTLE_INTERVAL_SECONDS", 0)


def _completed(tmp_path: Path) -> tuple[Path, dict[str, object], dict[str, object]]:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    record = _advance(path, plan, record, reader, "on")
    record = _advance(path, plan, record, reader, "off_again")
    assert record["state"] == "complete"
    return _journal(path, plan), plan, record


def _reseal(path: Path, record: dict[str, object]) -> None:
    record["journalHash"] = finish._seal(record, "journalHash")
    path.write_text(json.dumps(record, sort_keys=True), encoding="utf-8")


def _files(root: Path) -> dict[str, str]:
    return {
        str(path.relative_to(root)): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in root.rglob("*")
        if path.is_file()
    }


@pytest.mark.parametrize("state", ["awaiting_on", "awaiting_off_again", "unknown"])
def test_only_complete_finish_can_produce_completed_evidence(tmp_path: Path, state: str) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    if state == "unknown":
        reader.fail_at = 1
    record = _start(path, plan, reader)
    if state == "awaiting_off_again":
        record = _advance(path, plan, record, reader, "on")
    assert record["state"] == state
    before = _files(tmp_path)
    with pytest.raises(ValueError):
        module.build_scene_evidence(_journal(path, plan))
    assert _files(tmp_path) == before


@pytest.mark.parametrize(
    "field,value",
    [
        ("nativeReady", True),
        ("hardwareQualified", True),
        ("persistenceQualified", True),
        ("readCount", True),
        ("gestures", 3),
        ("nextStep", 1),
        ("failure", "observation_not_proven"),
    ],
)
def test_resealed_summary_cannot_promote_or_replace_underlying_proofs(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, _, record = _completed(tmp_path)
    record[field] = value
    _reseal(path, record)
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


@pytest.mark.parametrize(
    "field,value",
    [
        ("released", False),
        ("released", 1),
        ("action", "off"),
        ("bank", "B"),
        ("on_button", "2"),
        ("off_button", "3"),
        ("on_label", "UNASSIGNED"),
        ("operator", ""),
    ],
)
def test_resealed_human_report_must_match_exact_consumed_challenge(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    path, _, record = _completed(tmp_path)
    events = cast(list[dict[str, object]], record["events"])
    report = next(event for event in events if event["kind"] == "report")
    _d(report["data"])[field] = value
    _reseal(path, record)
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


@pytest.mark.parametrize("filename", ["capture-00.json", "capture-02.json", "capture-05.json"])
def test_corrupted_initial_intermediate_or_final_capture_is_refused(
    tmp_path: Path,
    filename: str,
) -> None:
    path, _, _ = _completed(tmp_path)
    target = path.parent / filename
    state = json.loads(target.read_bytes())
    finish._amp(state)["On"] = not finish._amp(state)["On"]
    target.write_text(json.dumps(state), encoding="utf-8")
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


@pytest.mark.parametrize("source", ["parent", "repair", "reconciliation", "metadata"])
def test_evidence_requires_current_dependency_pins(tmp_path: Path, source: str) -> None:
    path, plan, _ = _completed(tmp_path)
    if source == "parent":
        pin = _d(plan["parentUnknownJournal"])
    elif source == "repair":
        pin = _d(plan["verifiedRepairJournal"])
    elif source == "reconciliation":
        pin = cast(list[dict[str, object]], plan["baseline"])[1]
    else:
        pin = _d(_d(plan["metadata"])["footswitch"])
    target = Path(str(pin["path"]))
    target.write_bytes(target.read_bytes() + b"\n")
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


def test_finish_journal_changed_after_audit_cannot_receive_new_hash(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, _, _ = _completed(tmp_path)
    original = finish._read

    def changed(source: Path) -> object:
        result = original(source)
        if source.resolve() == path.resolve():
            path.write_bytes(path.read_bytes() + b"\n")
        return result

    monkeypatch.setattr(finish, "_read", changed)
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


def test_source_capture_changed_after_audit_is_not_projected(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, _, _ = _completed(tmp_path)
    original = finish._read

    def changed(source: Path) -> object:
        result = original(source)
        if source.resolve() == path.resolve():
            target = path.parent / "capture-05.json"
            target.write_bytes(target.read_bytes() + b"\n")
        return result

    monkeypatch.setattr(finish, "_read", changed)
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


def test_cli_exports_real_audited_fixture_without_network_catalog_or_store(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, _, _ = _completed(tmp_path)
    before = _files(tmp_path)
    output = tmp_path / "scene-observations.json"

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("Offline evidence must not connect or construct runtime services")

    monkeypatch.setattr(cli, "CoreClient", forbidden)
    monkeypatch.setattr(cli, "load_catalog", forbidden)
    monkeypatch.setattr(cli, "Workbench", forbidden)
    monkeypatch.setattr("urllib.request.urlopen", forbidden)
    result = CliRunner().invoke(
        cli.rig_workbench,
        ["scene-evidence", str(path), "--output", str(output)],
    )
    assert result.exit_code == 0, result.output
    report = json.loads(output.read_bytes())
    assert report["schemaVersion"] == "headrush.scene-evidence.v1"
    assert report["status"] == "simulated_only" and report["mode"] == "fixture"
    assert report["evidenceId"] == finish._seal(report, "evidenceId")
    after = _files(tmp_path)
    assert after.pop(str(output.relative_to(tmp_path)))
    assert after == before


@pytest.mark.parametrize("destination", ["existing_output", "source_journal", "journal_child"])
def test_cli_refuses_overwrite_or_output_within_proof_directory_before_auditing(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    destination: str,
) -> None:
    path = tmp_path / "proofs" / "journal.json"
    path.parent.mkdir()
    path.write_text("{}", encoding="utf-8")
    if destination == "existing_output":
        output = tmp_path / "existing.json"
        output.write_bytes(b"Original evidence must survive")
    elif destination == "source_journal":
        output = path
    else:
        output = path.parent / "new-output.json"
    before = _files(tmp_path)

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("Output guards must run before audit")

    monkeypatch.setattr(module, "build_scene_evidence", forbidden)
    result = CliRunner().invoke(
        cli.rig_workbench,
        ["scene-evidence", str(path), "--output", str(output)],
    )
    assert result.exit_code == 1
    assert "Error:" in result.output
    assert _files(tmp_path) == before


def test_cli_invalid_evidence_creates_no_output(tmp_path: Path) -> None:
    path = tmp_path / "invalid-journal.json"
    path.write_text("{}", encoding="utf-8")
    output = tmp_path / "never-created.json"
    before = _files(tmp_path)
    result = CliRunner().invoke(
        cli.rig_workbench,
        ["scene-evidence", str(path), "--output", str(output)],
    )
    assert result.exit_code == 1
    assert "Error:" in result.output
    assert not output.exists()
    assert _files(tmp_path) == before


def test_cli_racing_destination_creation_never_overwrites_existing_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, _, _ = _completed(tmp_path)
    output = tmp_path / "created-during-audit.json"
    original = module.build_scene_evidence

    def racing(source: Path) -> dict[str, object]:
        result = original(source)
        output.write_bytes(b"Concurrent owner's result")
        return result

    monkeypatch.setattr(module, "build_scene_evidence", racing)
    result = CliRunner().invoke(
        cli.rig_workbench,
        ["scene-evidence", str(path), "--output", str(output)],
    )
    assert result.exit_code == 1
    assert output.read_bytes() == b"Concurrent owner's result"


def test_projection_preserves_fixture_origin_parent_unknown_and_unseen_bank_letter(
    tmp_path: Path,
) -> None:
    path, plan, record = _completed(tmp_path)
    before = _files(tmp_path)
    report = module.build_scene_evidence(path)
    assert report == module.build_scene_evidence(path)
    assert _files(tmp_path) == before
    assert report["mode"] == "fixture" and report["status"] == "simulated_only"
    assert all(
        report[key] is False
        for key in ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified")
    )
    assert report["evidenceId"] == finish._seal(report, "evidenceId")
    assert _d(report["access"])["bank"] == {
        "value": "A",
        "basis": "plan_target",
        "displayConfirmed": False,
    }
    access = _d(report["access"])
    assert _d(access["off"])["button"] == "2"
    assert _d(access["off"])["nativeAssignment"] == 7
    assert _d(access["on"])["button"] == "3"
    assert _d(access["on"])["nativeAssignment"] == 8
    assert _d(access["on"])["positionBasis"] == "human_report"
    assert _d(access["on"])["assignmentBasis"] == "campaign_correlation"
    provenance = _d(report["provenance"])
    assert _d(provenance["parent"])["state"] == "unknown"
    assert _d(provenance["finish"])["state"] == "complete"
    assert _d(provenance["finish"])["journalHash"] == record["journalHash"]
    parent = Path(str(_d(plan["parentUnknownJournal"])["path"]))
    assert (
        _d(provenance["parent"])["journalFileSha256"]
        == hashlib.sha256(parent.read_bytes()).hexdigest()
    )
    for key in ("finish", "parent", "repair"):
        assert _d(provenance[key])["mode"] == "fixture"
    observations = cast(list[dict[str, object]], report["observations"])
    assert [item["action"] for item in observations] == ["off", "on", "off_again"]
    assert [item["ampOn"] for item in observations] == [False, True, False]
    assert [item["dirty"] for item in observations] == [False, False, False]
    assert [len(cast(list[object], item["captureRefs"])) for item in observations] == [3, 2, 2]
    assert observations[0]["basis"] == "reconciled_parent_unknown"
    for item in observations:
        assert "bank" not in _d(item["humanReport"])
        assert _d(item["humanReport"])["released"] is True
        assert item["stableReadCount"] == 2
    assert observations[-1]["afterStateHash"] == observations[0]["afterStateHash"]
    assert (
        "not_a_native_compiler_profile_or_authorization_for_further_actions"
        in report["limitations"]
    )


@pytest.mark.parametrize("timestamp", ["not-a-date", "2026-10-14T12:07:24", ""])
def test_invalid_report_timestamp_cannot_be_exported_as_observed_time(
    tmp_path: Path,
    timestamp: str,
) -> None:
    path, _, record = _completed(tmp_path)
    report = next(
        event
        for event in cast(list[dict[str, object]], record["events"])
        if event["kind"] == "report"
    )
    report["at"] = timestamp
    _reseal(path, record)
    with pytest.raises(ValueError):
        module.build_scene_evidence(path)


def test_projection_retains_transient_capture_references_before_stable_pair(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = ReadOnlyDevice.read_state

    def transient(device: ReadOnlyDevice) -> dict[str, object]:
        result = original(device)
        if device.reads == 3:
            finish._amp(result)["On"] = False
        return result

    monkeypatch.setattr(ReadOnlyDevice, "read_state", transient)
    record = _advance(path, plan, record, reader, "on")
    record = _advance(path, plan, record, reader, "off_again")
    assert record["state"] == "complete" and record["readCount"] == 7
    report = module.build_scene_evidence(_journal(path, plan))
    on = cast(list[dict[str, object]], report["observations"])[1]
    refs = cast(list[dict[str, object]], on["captureRefs"])
    assert len(refs) == 3 and on["stableReadCount"] == 2 and on["ampOn"] is True
    first_raw = json.loads((_journal(path, plan).parent / str(refs[0]["fileName"])).read_bytes())
    assert finish._amp(first_raw)["On"] is False
    assert refs[0]["stableStateHash"] != refs[1]["stableStateHash"]
    assert refs[1]["stableStateHash"] == refs[2]["stableStateHash"]
