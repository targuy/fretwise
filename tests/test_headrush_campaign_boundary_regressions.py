"""Refuse ambiguous admitted mappings and unreadable archive dependencies."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import campaign_admission as module
from fretwise.rig_research.campaign_admission import CampaignError, campaign_snapshot, load_campaign
from fretwise.rig_research.dossier import write_document
from tests import test_headrush_campaign_admission as fixtures

admitted = fixtures.admitted
archive = fixtures.archive


def test_same_guid_in_two_admitted_results_refuses_instead_of_selecting_first(
    admitted: tuple[Path, Path], archive: Path
) -> None:
    """Both candidate states are pinned; order cannot decide which one is evidence."""
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    duplicate_result = archive / "A00-result.json"
    duplicate_result.write_bytes((archive / "T01-result.json").read_bytes())
    state = json.loads((archive / "T01-reloaded.json").read_bytes())
    state["rigs"]["loadedProgMIDICC"] = 99
    duplicate_state = archive / "A00-reloaded.json"
    duplicate_state.write_text(json.dumps(state), encoding="utf-8")
    files = cast(list[dict[str, object]], record["files"])
    for candidate in (duplicate_result, duplicate_state):
        raw = candidate.read_bytes()
        files.append({"name": candidate.name, "bytes": len(raw),
                      "sha256": hashlib.sha256(raw).hexdigest()})
    write_document(path, record)
    pins = json.loads(admissions.read_bytes())
    pins["entries"][0]["record"] = hashlib.sha256(path.read_bytes()).hexdigest()
    admissions.write_text(json.dumps(pins), encoding="utf-8")
    readmitted = load_campaign(path, admissions_path=admissions)

    with pytest.raises(CampaignError, match="Résultat archivé ambigu"):
        campaign_snapshot(readmitted, archive, "#t A")


def test_unreadable_admitted_dependency_refuses_before_replay(
    admitted: tuple[Path, Path], archive: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A read failure cannot produce a partial snapshot presented as a valid replay."""
    path, admissions = admitted
    record = load_campaign(path, admissions_path=admissions)
    original_read = module.read_bounded

    def failing_read(target: Path, limit: int) -> bytes:
        if target == archive / "blocks-api.json":
            raise OSError("Synthetic dependency read failure")
        return original_read(target, limit)

    def forbidden_replay(*args: object, **kwargs: object) -> None:
        raise AssertionError("Unreadable evidence must fail before replay")

    monkeypatch.setattr(module, "read_bounded", failing_read)
    monkeypatch.setattr(module, "capture_rig", forbidden_replay)

    with pytest.raises(CampaignError, match="Fichier de campagne illisible : blocks-api.json"):
        campaign_snapshot(record, archive, "#t A")
