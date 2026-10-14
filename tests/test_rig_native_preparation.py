"""Native previews derive exact changes from real audited synthetic campaigns only."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.devices.headrush_core.catalog import (
    CATALOG_SCHEMA_VERSION,
    BlockSchema,
    Catalog,
    ParamSchema,
)
from fretwise.rig_research import native_preparation as module
from fretwise.rig_research import scene_finish, scene_repair, scene_witness
from fretwise.rig_research.design import generate_candidates
from fretwise.rig_research.dossier import ResearchStore
from fretwise.rig_research.history import content_hash
from fretwise.rig_research.resources import resources_from_catalog
from fretwise.rig_research.workbench import Workbench
from fretwise.rig_research.workbench_cli import rig_workbench
from tests import test_rig_qualification as qualification_fixture
from tests.test_rig_design import _block, _passage
from tests.test_rig_research_context import _write_gp
from tests.test_rig_scene_evidence import _completed
from tests.test_rig_scene_qualification import _d


def _case(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, neutral: bool = False
) -> dict[str, object]:
    """Build genuine audit ancestors and an explicitly scoped synthetic loaded-rig intent."""
    catalog = Catalog(
        CATALOG_SCHEMA_VERSION,
        "5.2",
        "Synthetic Core",
        "HV01",
        ("Empty Slot", "Amp"),
        ("Amp",),
        (
            BlockSchema(
                "Amp",
                "/Evil/Engine/Patch/Amp",
                (
                    ParamSchema("On", "boolean", default=True),
                    ParamSchema("Gain", "number", minimum=0, maximum=1, default=0.3),
                ),
            ),
        ),
        {"Amp": ("Amp",)},
    )
    monkeypatch.setattr(qualification_fixture, "CATALOG_HASH", catalog.contract_hash)
    for target in (scene_finish, scene_repair, scene_witness):
        monkeypatch.setattr(target, "SETTLE_INTERVAL_SECONDS", 0)
    journal, _, _ = _completed(tmp_path)
    state = json.loads((journal.parent / "capture-05.json").read_bytes())
    if neutral:
        fs = state["snapshot"]["footswitch"]
        for index in (7, 8):
            fs.update(
                {
                    f"ModeNew{index}": 0,
                    f"UserFootSwitchText{index}": "",
                    f"Scene{index}_6_Mode": 0,
                    f"FootSwitchText{index}": "",
                    f"FootSwitchColour{index}": -1,
                }
            )
    captures = tmp_path / "current-preview"
    captures.mkdir()
    observations = (captures / "state-1.json", captures / "state-2.json")
    for path in observations:
        path.write_text(json.dumps(state), encoding="utf-8")
    resources = resources_from_catalog(catalog)
    intent: dict[str, object] = {
        "schemaVersion": "performance.intent.v1",
        "id": "loaded-qa",
        "resourceSnapshotHash": content_hash(resources),
        "instances": [{"id": "amp", "module": "Amp", "slot": 6, "assetIds": []}],
        "controls": [
            {
                "id": "amp.on",
                "instanceId": "amp",
                "kind": "bypass",
                "owner": "scenes",
                "values": [False, True],
                "effects": [],
            }
        ],
        "layout": {"mode": "preserve_current", "banks": ["A"], "buttons": [2, 3], "reserved": []},
        "initial": {"values": {"amp.on": False}, "sceneId": "off", "bank": "A", "groupStates": {}},
        "scenes": [
            {"id": "off", "label": "FW QA OFF", "values": {"amp.on": False}, "keep": []},
            {"id": "on", "label": "FW QA ON", "values": {"amp.on": True}, "keep": []},
        ],
        "groups": [],
        "passages": [],
        "assignments": [
            {
                "id": action,
                "label": label,
                "bank": "A",
                "button": button,
                "gesture": "direct",
                "targetType": "scene",
                "targetId": action,
                "state": None,
            }
            for action, label, button in (("off", "FW QA OFF", 2), ("on", "FW QA ON", 3))
        ],
    }
    return {
        "catalog": catalog,
        "resources": resources,
        "intent": intent,
        "journal": journal,
        "observations": observations,
        "state": state,
    }


def _prepare(case: dict[str, object]) -> dict[str, object]:
    return module.prepare_native_intent(
        _d(case["intent"]),
        resources=_d(case["resources"]),
        catalog=cast(Catalog, case["catalog"]),
        observations=cast(tuple[Path, Path], case["observations"]),
        scene_journal=cast(Path, case["journal"]),
    )


def _write_observations(case: dict[str, object], state: dict[str, object]) -> None:
    for path in cast(tuple[Path, Path], case["observations"]):
        path.write_text(json.dumps(state), encoding="utf-8")


def _bench(tmp_path: Path, case: dict[str, object]) -> tuple[Workbench, str, str]:
    bench = Workbench(tmp_path / "store", cast(Catalog, case["catalog"]))
    resource = bench.resources(_d(case["resources"]))
    performance = bench.performance(str(resource["id"]), _d(case["intent"]))
    return bench, str(resource["id"]), str(_d(performance["artifact"])["id"])


def test_existing_loaded_rig_is_asserted_without_artificial_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    inputs = {p: p.read_bytes() for p in tmp_path.rglob("*.json")}
    report = _prepare(case)
    assert report == _prepare(case)
    assert report["status"] == "prepared_offline" and report["mode"] == "fixture"
    assert report["origin"] == {"kind": "loaded_rig", "intentId": "loaded-qa"}
    assert report["operations"] == report["refusals"] == []
    assert all(
        row["status"] == "asserted" for row in cast(list[dict[str, object]], report["coverage"])
    )
    assert {row["commandId"] for row in cast(list[dict[str, object]], report["coverage"])} == {
        row["id"] for row in cast(list[dict[str, object]], _d(report["semanticPlan"])["commands"])
    }
    assert all(
        report[key] is False
        for key in (
            "nativeReady",
            "authorizationReady",
            "applied",
            "hardwareQualified",
            "persistenceQualified",
            "audioQualified",
        )
    )
    assert _d(_d(report["access"])["bank"])["displayConfirmed"] is False
    assert _d(report["observations"])["basis"] == "supplied_local_files_not_live_reads"
    assert report["reviewHash"] == content_hash(
        {k: v for k, v in report.items() if k != "reviewHash"}
    )
    assert inputs == {p: p.read_bytes() for p in tmp_path.rglob("*.json")}


def test_neutral_columns_produce_exact_six_field_reconstruction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    report = _prepare(case)
    assert report["status"] == "prepared_offline"
    operations = cast(list[dict[str, object]], report["operations"])
    assert {row["property"]: row["after"] for row in operations} == {
        "Scene7_6_Mode": 2,
        "Scene8_6_Mode": 1,
        "ModeNew7": 2,
        "ModeNew8": 2,
        "UserFootSwitchText7": "FW QA OFF",
        "UserFootSwitchText8": "FW QA ON",
    }
    assert all(row["path"] == "/Evil/Engine/FootSwitch" for row in operations)
    expected = _d(_d(report["expectedConfiguration"])["snapshot"])
    assert _d(expected["footswitch"])["FootSwitchText7"] == "FW QA OFF"
    assert _d(_d(expected["blocks"])["Amp"])["On"] is False
    assert all(
        not str(row["property"]).startswith(("FootSwitch", "LastScene")) for row in operations
    )


@pytest.mark.parametrize(
    "fault", ["slot", "label", "bank", "layout", "initial", "resource", "assets"]
)
def test_out_of_scope_intent_refuses_every_command_without_partial_plan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    intent = _d(case["intent"])
    if fault == "slot":
        cast(list[dict[str, object]], intent["instances"])[0]["slot"] = 3
    elif fault == "label":
        cast(list[dict[str, object]], intent["assignments"])[0]["label"] = "Clean"
    elif fault == "bank":
        _d(intent["layout"])["banks"] = ["B"]
        _d(intent["initial"])["bank"] = "B"
        for row in cast(list[dict[str, object]], intent["assignments"]):
            row["bank"] = "B"
    elif fault == "layout":
        _d(intent["layout"])["mode"] = "stomp"
    elif fault == "initial":
        _d(intent["initial"])["values"] = {"amp.on": True}
        _d(intent["initial"])["sceneId"] = "on"
    elif fault == "resource":
        intent["resourceSnapshotHash"] = "a" * 64
    else:
        cast(list[dict[str, object]], intent["instances"])[0]["assetIds"] = ["nam:unknown"]
    report = _prepare(case)
    assert report["status"] == "refused" and report["refusals"]
    assert report["operations"] == [] and report["expectedConfiguration"] is None
    assert all(
        row["status"] == "refused" and row["operationIds"] == []
        for row in cast(list[dict[str, object]], report["coverage"])
    )


@pytest.mark.parametrize(
    "fault", ["partial", "gain", "rig", "firmware", "dirty", "dialog", "indicator_type"]
)
def test_scope_drift_or_partial_native_columns_fail_before_preview(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    state = _d(case["state"])
    snap = _d(state["snapshot"])
    if fault == "partial":
        _d(snap["footswitch"])["UserFootSwitchText7"] = ""
    elif fault == "gain":
        _d(_d(snap["blocks"])["Amp"])["Gain"] = 0.8
    elif fault == "rig":
        _d(snap["rig"])["id"] = "another-rig"
    elif fault == "firmware":
        _d(snap["device"])["appVersion"] = "5.3"
    elif fault == "indicator_type":
        _d(snap["footswitch"])["SceneActive7"] = 1
    else:
        state["dirty" if fault == "dirty" else "dialogOpen"] = True
    _write_observations(case, state)
    with pytest.raises(ValueError):
        _prepare(case)


def test_candidate_base_is_recompiled_and_no_allocator_or_layout_is_silently_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    catalog = cast(Catalog, case["catalog"])
    score = _write_gp(tmp_path / "score.gp")
    dossier, _ = ResearchStore(tmp_path / "dossiers").extract(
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
    design = generate_candidates(dossier, _d(case["resources"]), catalog, brief)
    candidate = cast(list[dict[str, object]], design["candidates"])[0]
    config = cast(list[dict[str, object]], candidate["configurations"])[0]
    original = deepcopy(design)
    report = module.prepare_native_candidate(
        design,
        str(candidate["id"]),
        str(config["id"]),
        resources=_d(case["resources"]),
        catalog=catalog,
        observations=cast(tuple[Path, Path], case["observations"]),
        scene_journal=cast(Path, case["journal"]),
    )
    codes = {row["code"] for row in cast(list[dict[str, object]], report["refusals"])}
    assert {"unsupported_base_operation", "unobserved_layout"} <= codes
    assert report["origin"]["kind"] == "candidate"  # type: ignore[index]
    assert report["status"] == "refused" and design == original


def test_proof_drift_during_translation_fails_without_returning_a_review(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    original = module._translate

    def changed(*args: object, **kwargs: object) -> None:
        original(*args, **kwargs)  # type: ignore[arg-type]
        cast(Path, case["journal"]).write_text("{}", encoding="utf-8")

    monkeypatch.setattr(module, "_translate", changed)
    with pytest.raises(ValueError, match="modifié"):
        _prepare(case)


def test_workbench_and_cli_keep_loaded_rig_origin_and_write_only_new_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    bench, resource_id, performance_id = _bench(tmp_path, case)
    pair = cast(tuple[Path, Path], case["observations"])
    journal = cast(Path, case["journal"])
    result = bench.native_intent(
        performance_id, resource_id, observations=pair, scene_journal=journal
    )
    assert result["status"] == "prepared_offline"
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(cast(Catalog, case["catalog"]).to_json()), encoding="utf-8")
    output = tmp_path / "preview.json"
    args = [
        "native-prepare",
        "loaded-rig",
        performance_id,
        "--resource-id",
        resource_id,
        "--catalog",
        str(catalog_path),
        "--store",
        str(bench.dossiers.root),
        "--scene-journal",
        str(journal),
        "--observation",
        str(pair[0]),
        "--observation",
        str(pair[1]),
        "--output",
        str(output),
    ]
    invocation = CliRunner().invoke(rig_workbench, args)
    assert invocation.exit_code == 0, invocation.output
    assert json.loads(output.read_bytes())["status"] == "prepared_offline"
    before = output.read_bytes()
    assert CliRunner().invoke(rig_workbench, args).exit_code != 0
    assert output.read_bytes() == before
    with pytest.raises(ValueError):
        bench.dispatch("native-prepare", {})
