"""Audited scene evidence is descriptive, deterministic and never a native permission."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import scene_evidence as module
from fretwise.rig_research import scene_finish, scene_repair, scene_witness
from tests.test_rig_scene_finish import _advance, _journal, _plan, _reader, _start
from tests.test_rig_scene_qualification import _d
from tests.test_rig_scene_repaired_witness import _report


@pytest.fixture(autouse=True)
def _without_delay(monkeypatch: pytest.MonkeyPatch) -> None:
    for target in (scene_finish, scene_repair, scene_witness):
        monkeypatch.setattr(target, "SETTLE_INTERVAL_SECONDS", 0)


def _completed(tmp_path: Path) -> tuple[Path, dict[str, object], dict[str, object]]:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    record = _advance(path, plan, record, reader, "on", dirty=True)
    record = _advance(path, plan, record, reader, "off_again", dirty=False)
    assert record["state"] == "complete"
    return _journal(path, plan), plan, record


def test_stable_portable_report_preserves_all_proofs_and_parent_unknown(tmp_path: Path) -> None:
    journal, plan, record = _completed(tmp_path)
    files = {path: path.read_bytes() for path in tmp_path.rglob("*.json")}
    first = module.build_scene_evidence(journal)
    second = module.build_scene_evidence(journal)
    assert first == second
    assert first["evidenceId"] == module._hash(
        {k: v for k, v in first.items() if k != "evidenceId"}
    )
    assert first["schemaVersion"] == module.SCHEMA_VERSION and first["status"] == "simulated_only"
    assert first["mode"] == "fixture"
    assert _d(first["scope"])["target"] == plan["target"]
    observations = cast(list[dict[str, object]], first["observations"])
    assert [row["action"] for row in observations] == ["off", "on", "off_again"]
    assert [row["ampOn"] for row in observations] == [False, True, False]
    assert [row["dirty"] for row in observations] == [False, True, False]
    assert observations[0]["basis"] == "reconciled_parent_unknown"
    assert len(cast(list[object], observations[0]["captureRefs"])) == 3
    assert all(row["stableReadCount"] == 2 for row in observations)
    assert _d(_d(first["provenance"])["finish"])["journalHash"] == record["journalHash"]
    assert _d(_d(first["provenance"])["parent"])["state"] == "unknown"
    assert _d(_d(first["provenance"])["repair"])["state"] == "verified"
    assert all(
        _d(_d(first["provenance"])[key])["mode"] == "fixture"
        for key in ("finish", "parent", "repair")
    )
    assert all(
        first[key] is False
        for key in (
            "nativeReady",
            "hardwareQualified",
            "persistenceQualified",
            "audioQualified",
        )
    )
    assert str(tmp_path) not in json.dumps(first)
    assert {path: path.read_bytes() for path in tmp_path.rglob("*.json")} == files


def test_bank_letter_is_plan_target_while_labels_and_buttons_are_human_reports(
    tmp_path: Path,
) -> None:
    journal, _, _ = _completed(tmp_path)
    report = module.build_scene_evidence(journal)
    access = _d(report["access"])
    assert access["bank"] == {"value": "A", "basis": "plan_target", "displayConfirmed": False}
    assert _d(access["off"])["button"] == "2" and _d(access["on"])["button"] == "3"
    assert _d(access["off"])["nativeAssignment"] == 7 and _d(access["on"])["nativeAssignment"] == 8
    for observation in cast(list[dict[str, object]], report["observations"]):
        human = _d(observation["humanReport"])
        assert "bank" not in human and human["released"] is True
        assert human["off_label"] == "FW QA OFF" and human["on_label"] == "FW QA ON"
        assert observation["humanReportHash"] == module._hash({**human, "bank": "A"})


@pytest.mark.parametrize("state", ["initial", "awaiting_on", "awaiting_off_again", "unknown"])
def test_incomplete_or_unknown_campaign_never_produces_a_capability_report(
    tmp_path: Path, state: str
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    if state == "initial":
        reader.fail_at = 1
    record = _start(path, plan, reader)
    if state in ("awaiting_off_again", "unknown"):
        if state == "unknown":
            reader.fail_at = 3
        _advance(path, plan, record, reader, "on")
    with pytest.raises(ValueError):
        module.build_scene_evidence(_journal(path, plan))


def test_delayed_but_complete_observation_is_not_restricted_to_six_reads(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path, plan = _plan(tmp_path)
    reader = _reader(plan)
    record = _start(path, plan, reader)
    original = reader.read_state

    def delayed() -> dict[str, object]:
        if reader.reads == 3:
            _d(_d(_d(reader.current["snapshot"])["blocks"])["Amp"])["On"] = True
        return original()

    monkeypatch.setattr(reader, "read_state", delayed)
    record = scene_finish.observe_scene_finish(
        _journal(path, plan),
        checkpoint_token=str(_d(record["challenge"])["token"]),
        human_report=_report("on"),
        reader=reader,
    )
    assert record["state"] == "awaiting_off_again"
    _advance(path, plan, record, reader, "off_again")
    result = module.build_scene_evidence(_journal(path, plan))
    assert _d(_d(result["provenance"])["finish"])["reads"] == 7


@pytest.mark.parametrize("target_name", ["journal", "capture", "parent"])
def test_changes_after_audit_cannot_change_projected_evidence(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    target_name: str,
) -> None:
    journal, plan, _ = _completed(tmp_path)
    target = {
        "journal": journal,
        "capture": journal.parent / "capture-05.json",
        "parent": Path(str(_d(plan["parentUnknownJournal"])["path"])),
    }[target_name]
    original = scene_finish._read

    def changed(path: Path) -> object:
        result = original(path)
        target.write_bytes(target.read_bytes() + b" ")
        return result

    monkeypatch.setattr(scene_finish, "_read", changed)
    with pytest.raises(ValueError):
        module.build_scene_evidence(journal)


@pytest.mark.parametrize(
    "field,value",
    [
        ("hardwareQualified", True),
        ("gestures", 3),
        ("authorization", {}),
    ],
)
def test_resealed_summary_cannot_invent_completion_or_authority(
    tmp_path: Path,
    field: str,
    value: object,
) -> None:
    journal, _, original = _completed(tmp_path)
    record = deepcopy(original)
    record[field] = value
    record["journalHash"] = module._hash({k: v for k, v in record.items() if k != "journalHash"})
    journal.write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(ValueError):
        module.build_scene_evidence(journal)


@pytest.mark.parametrize("timestamp", ["yesterday", "2026-10-14T12:00:00", "2030-55-45T00:00:00Z"])
def test_reported_timestamp_must_be_parseable_and_timezone_aware(
    tmp_path: Path, timestamp: str
) -> None:
    journal, _, record = _completed(tmp_path)
    report = next(
        event
        for event in cast(list[dict[str, object]], record["events"])
        if event["kind"] == "report"
    )
    report["at"] = timestamp
    record["journalHash"] = module._hash({k: v for k, v in record.items() if k != "journalHash"})
    journal.write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(ValueError):
        module.build_scene_evidence(journal)
