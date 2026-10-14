"""Current disputes exclude historical access without altering its original proof."""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.rig_research import native_preparation as module
from fretwise.rig_research.design import generate_candidates
from fretwise.rig_research.dossier import ResearchStore
from fretwise.rig_research.history import content_hash
from tests.test_rig_design import _block, _passage
from tests.test_rig_native_preparation import _bench, _case, _d, _prepare
from tests.test_rig_research_context import _write_gp


def _policy(digest: str) -> dict[str, object]:
    policy = json.loads(Path(module.__file__).with_name("evidence_disputes.json").read_bytes())
    policy["disputes"][0]["finishJournalHash"] = digest
    return cast(dict[str, object], policy)


def _install(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, policy: dict[str, object]) -> Path:
    path = tmp_path / "disputes.json"
    path.write_text(json.dumps(policy), encoding="utf-8")
    monkeypatch.setattr(module, "_DISPUTES_PATH", path)
    return path


@pytest.mark.parametrize("neutral", [False, True])
def test_dispute_refuses_entire_preview_without_remapping_or_mutating_proofs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, neutral: bool
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=neutral)
    original = _prepare(case)
    journal = cast(Path, case["journal"])
    policy = _policy(json.loads(journal.read_bytes())["journalHash"])
    path = _install(tmp_path, monkeypatch, policy)
    inputs = {p: p.read_bytes() for p in tmp_path.rglob("*.json")}
    report = _prepare(case)
    assert report["status"] == "refused"
    assert report["operations"] == [] and report["expectedConfiguration"] is None
    assert report["access"] == original["access"]
    assert {row["code"] for row in report["refusals"]} == {"mapping_disputed"}
    assert all(
        row["status"] == "refused" and row["operationIds"] == [] for row in report["coverage"]
    )
    assert report["dependencies"]["evidencePolicy"] == content_hash(policy)
    assert {
        "path": str(path.resolve()),
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    } in report["proofFiles"]
    for flag in (
        "applied",
        "authorizationReady",
        "nativeReady",
        "hardwareQualified",
        "audioQualified",
        "persistenceQualified",
    ):
        assert report[flag] is False
    assert all(p.read_bytes() == raw for p, raw in inputs.items())
    assert _prepare(case) == report


def test_policy_uses_journal_identity_not_evidence_identity_or_file_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    report = _prepare(case)
    _install(tmp_path, monkeypatch, _policy(str(report["evidenceId"])))
    assert _prepare(case)["status"] == "prepared_offline"
    journal = cast(Path, case["journal"])
    _install(tmp_path, monkeypatch, _policy(json.loads(journal.read_bytes())["journalHash"]))
    original = module.build_scene_evidence

    def rebuilt(path: Path) -> dict[str, object]:
        evidence = original(path)
        evidence["evidenceId"] = "f" * 64
        return evidence

    monkeypatch.setattr(module, "build_scene_evidence", rebuilt)
    assert _prepare(case)["status"] == "refused"


def test_candidate_and_workbench_share_mandatory_dispute_gate(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    journal = cast(Path, case["journal"])
    _install(tmp_path, monkeypatch, _policy(json.loads(journal.read_bytes())["journalHash"]))
    bench, resource_id, performance_id = _bench(tmp_path, case)
    pair = cast(tuple[Path, Path], case["observations"])
    report = bench.native_intent(
        performance_id, resource_id, observations=pair, scene_journal=journal
    )
    assert report["status"] == "refused"
    score = _write_gp(tmp_path / "score.gp")
    dossier, _ = ResearchStore(tmp_path / "research").extract(
        score.read_bytes(),
        score.name,
        artist="Synthetic",
        title="Song",
        version="Studio",
        part="Lead",
        track_id=42,
    )
    brief = {
        "schemaVersion": "tone.brief.v1",
        "mode": "passages",
        "player": {
            "guitar": "test",
            "pickups": "test",
            "monitoring": "test",
            "maxGestures": 2,
            "allowBankChange": False,
        },
        "blocks": [_block("amp", "Amp", "core")],
        "passages": [_passage("off", []), _passage("on", ["amp"])],
    }
    design = generate_candidates(
        dossier, _d(case["resources"]), cast(Catalog, case["catalog"]), brief
    )
    candidate = design["candidates"][0]
    report = module.prepare_native_candidate(
        design,
        candidate["id"],
        candidate["configurations"][0]["id"],
        resources=_d(case["resources"]),
        catalog=cast(Catalog, case["catalog"]),
        observations=pair,
        scene_journal=journal,
    )
    assert "mapping_disputed" in {row["code"] for row in report["refusals"]}
    assert report["status"] == "refused" and report["operations"] == []


@pytest.mark.parametrize(
    "fault",
    [
        "schema",
        "extra",
        "status",
        "hash",
        "paths",
        "duplicate",
        "date",
        "provenance",
        "empty_reason",
    ],
)
def test_registry_contract_fails_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    policy = _policy("a" * 64)
    row = policy["disputes"][0]
    if fault == "schema":
        policy["schemaVersion"] = "unknown"
    elif fault == "extra":
        row["override"] = True
    elif fault == "status":
        row["status"] = "resolved"
    elif fault == "hash":
        row["finishJournalHash"] = True
    elif fault == "paths":
        row["paths"] = ["access.on.button", "access.on.button"]
    elif fault == "duplicate":
        policy["disputes"].append(deepcopy(row))
    elif fault == "date":
        row["provenance"]["reportedOn"] = "2026-02-30"
    elif fault == "provenance":
        row["provenance"]["kind"] = "model_assertion"
    else:
        row["reason"] = " "
    _install(tmp_path, monkeypatch, policy)
    with pytest.raises(ValueError, match="evidencePolicy"):
        module._load_disputes({})


@pytest.mark.parametrize("fault", ["missing", "invalid_json", "duplicate_keys", "oversized"])
def test_unreadable_registry_cannot_produce_a_preview(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    path = _install(tmp_path, monkeypatch, _policy("a" * 64))
    if fault == "missing":
        path.unlink()
    else:
        path.write_text(
            {
                "invalid_json": "{",
                "duplicate_keys": '{"disputes":[],"disputes":[]}',
                "oversized": " " * (module._MAX_DISPUTES_BYTES + 1),
            }[fault],
            encoding="utf-8",
        )
    with pytest.raises((ValueError, OSError)):
        _prepare(case)


def test_policy_drift_after_translation_does_not_return_stale_refusal_or_acceptance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    path = _install(tmp_path, monkeypatch, _policy("a" * 64))
    translate = module._translate

    def changed(*args: object, **kwargs: object) -> None:
        translate(*args, **kwargs)  # type: ignore[arg-type]
        path.write_text(
            '{"schemaVersion":"headrush.evidence-disputes.v1","disputes":[]}', encoding="utf-8"
        )

    monkeypatch.setattr(module, "_translate", changed)
    with pytest.raises(ValueError, match="modifié"):
        _prepare(case)
