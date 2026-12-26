"""Independent adversarial checks of native previews, using synthetic local evidence."""

from __future__ import annotations

import hashlib
import json
import socket
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import native_preparation as module
from fretwise.rig_research import workbench_cli as cli
from fretwise.rig_research.design import generate_candidates, validate_candidates
from fretwise.rig_research.dossier import ResearchStore
from fretwise.rig_research.performance import validate_performance_intent
from fretwise.rig_research.workbench import Workbench
from tests.test_rig_design import _block, _passage
from tests.test_rig_native_preparation import _bench, _case, _prepare, _write_observations
from tests.test_rig_research_context import _write_gp
from tests.test_rig_scene_qualification import _d


def _rows(value: object) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], value)


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("Native preview must never construct a device client or use network")


@pytest.fixture(autouse=True)
def _no_device_or_network(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(CoreClient, "__init__", _forbidden)
    monkeypatch.setattr(socket.socket, "connect", _forbidden)
    monkeypatch.setattr(socket, "create_connection", _forbidden)


def _refused(report: dict[str, object]) -> None:
    assert report["status"] == "refused" and report["refusals"]
    assert report["operations"] == [] and report["expectedConfiguration"] is None
    commands = _rows(_d(report["semanticPlan"])["commands"])
    coverage = _rows(report["coverage"])
    assert {row["commandId"] for row in coverage} == {row["id"] for row in commands}
    assert all(
        row["status"] == "refused" and row["operationIds"] == [] and row["refusals"]
        for row in coverage
    )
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
    assert _d(report["semanticPlan"])["nativeReady"] is False


def _files(root: Path) -> dict[Path, str]:
    return {
        path: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in root.rglob("*")
        if path.is_file()
    }


def test_self_certified_export_is_not_an_auditable_journal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    forged = module.build_scene_evidence(cast(Path, case["journal"]))
    forged.update(mode="hardware", status="observed_only", nativeReady=True)
    path = tmp_path / "self-certified.json"
    path.write_text(json.dumps(forged), encoding="utf-8")
    case["journal"] = path
    before = _files(tmp_path)
    with pytest.raises(ValueError):
        _prepare(case)
    assert _files(tmp_path) == before


def test_observations_must_agree_before_scope_is_considered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    changed = deepcopy(_d(case["state"]))
    _d(_d(_d(changed["snapshot"])["blocks"])["Amp"])["Gain"] = 0.31
    cast(tuple[Path, Path], case["observations"])[1].write_text(
        json.dumps(changed), encoding="utf-8"
    )
    with pytest.raises(ValueError, match="non stables"):
        _prepare(case)


@pytest.mark.parametrize("field", ["deviceName", "product"])
def test_identical_firmware_does_not_allow_a_different_device_scope(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, field: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    state = _d(case["state"])
    _d(_d(state["snapshot"])["device"])[field] = "Different device"
    _write_observations(case, state)
    with pytest.raises(ValueError, match="device"):
        _prepare(case)


@pytest.mark.parametrize("fault", ["extra_parameter", "other_scene_slot", "catalog"])
def test_complete_observations_cannot_hide_fields_outside_the_recalled_control(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    state = _d(case["state"])
    snap = _d(state["snapshot"])
    if fault == "extra_parameter":
        _d(_d(snap["blocks"])["Amp"])["UnreportedGain"] = 0.4
    elif fault == "other_scene_slot":
        _d(snap["footswitch"])["Scene7_5_Mode"] = 1
    else:
        state["catalogHash"] = "f" * 64
    _write_observations(case, state)
    with pytest.raises(ValueError):
        _prepare(case)


@pytest.mark.parametrize(
    "field,value",
    [
        ("ModeNew7", 2),
        ("Scene7_6_Mode", 2),
        ("FootSwitchText7", "FW QA OFF"),
        ("FootSwitchColour7", 1),
    ],
)
def test_single_configured_field_cannot_certify_a_neutral_column(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, field: str, value: object
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    state = _d(case["state"])
    _d(_d(state["snapshot"])["footswitch"])[field] = value
    _write_observations(case, state)
    with pytest.raises(ValueError, match="colonne"):
        _prepare(case)


@pytest.mark.parametrize("kind", ["effects", "parameter", "selector"])
def test_unobserved_control_semantics_refuse_the_entire_six_field_preview(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    intent = _d(case["intent"])
    control = _rows(intent["controls"])[0]
    if kind == "effects":
        control["effects"] = [{"value": False, "sets": {}}]
    else:
        control["kind"] = kind
        if kind == "selector":
            control["effects"] = [{"value": value, "sets": {}} for value in (False, True)]
    assert validate_performance_intent(intent) == []
    _refused(_prepare(case))


def test_two_logical_owners_cannot_alias_the_same_native_bypass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    intent = _d(case["intent"])
    alias = deepcopy(_rows(intent["controls"])[0])
    alias.update(id="amp.fixed", owner="fixed")
    _rows(intent["controls"]).append(alias)
    _d(_d(intent["initial"])["values"])["amp.fixed"] = False
    for scene in _rows(intent["scenes"]):
        scene["keep"] = ["amp.fixed"]
    assert validate_performance_intent(intent) == []
    _refused(_prepare(case))


def test_swapping_buttons_does_not_reuse_evidence_for_inverse_scene_values(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    intent = _d(case["intent"])
    for row in _rows(intent["assignments"]):
        row["button"] = 5 - cast(int, row["button"])
    assert validate_performance_intent(intent) == []
    _refused(_prepare(case))


@pytest.mark.parametrize("claim", ["nativeReady", "nativeOperations"])
def test_arbitrary_native_claims_in_intent_are_not_imported(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, claim: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    _d(case["intent"])[claim] = True if claim == "nativeReady" else [{"path": "/Evil/API/Rigs"}]
    with pytest.raises(ValueError):
        _prepare(case)


def _design(tmp_path: Path, case: dict[str, object]) -> dict[str, object]:
    score = _write_gp(tmp_path / "score.gp")
    dossier, _ = ResearchStore(tmp_path / "dossiers").extract(
        score.read_bytes(),
        score.name,
        artist="QA",
        title="Native scope",
        version="Studio",
        part="Lead",
        track_id=42,
    )
    brief = {
        "schemaVersion": "tone.brief.v1",
        "mode": "passages",
        "player": {
            "guitar": "QA",
            "pickups": "QA",
            "monitoring": "QA",
            "maxGestures": 2,
            "allowBankChange": False,
        },
        "blocks": [_block("amp", "Amp", "core")],
        "passages": [_passage("off", []), _passage("on", ["amp"])],
    }
    return generate_candidates(
        dossier, _d(case["resources"]), cast(Catalog, case["catalog"]), brief
    )


def test_structurally_valid_candidate_cannot_substitute_native_base_payload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    design = _design(tmp_path, case)
    candidate = _rows(design["candidates"])[0]
    _rows(_d(candidate["basePlan"])["steps"])[0]["payload"] = {"slot": 14, "moduleType": 999}
    assert validate_candidates(design) == []
    config = _rows(candidate["configurations"])[0]
    report = module.prepare_native_candidate(
        design,
        str(candidate["id"]),
        str(config["id"]),
        resources=_d(case["resources"]),
        catalog=cast(Catalog, case["catalog"]),
        observations=cast(tuple[Path, Path], case["observations"]),
        scene_journal=cast(Path, case["journal"]),
    )
    assert "base_plan_mismatch" in {row["code"] for row in _rows(report["refusals"])}
    _refused(report)


@pytest.mark.parametrize("target", ["observation", "ancestor_capture"])
def test_proof_changed_after_translation_is_not_returned_as_a_preparation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    original = module._translate
    changed = (
        cast(tuple[Path, Path], case["observations"])[0]
        if target == "observation"
        else cast(Path, case["journal"]).parent / "capture-00.json"
    )

    def translate(*args: object, **kwargs: object) -> None:
        original(*args, **kwargs)  # type: ignore[arg-type]
        changed.write_bytes(changed.read_bytes() + b" ")

    monkeypatch.setattr(module, "_translate", translate)
    with pytest.raises(ValueError, match="modifi"):
        _prepare(case)


def test_observation_alias_cannot_count_as_two_captures(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    first = cast(tuple[Path, Path], case["observations"])[0]
    case["observations"] = (first, first.parent / ".." / first.parent.name / first.name)
    with pytest.raises(ValueError, match="distincts"):
        _prepare(case)


def _cli_args(tmp_path: Path, case: dict[str, object], output: Path) -> tuple[list[str], Workbench]:
    bench, resource_id, performance_id = _bench(tmp_path, case)
    catalog = tmp_path / "catalog.json"
    catalog.write_text(json.dumps(cast(Catalog, case["catalog"]).to_json()), encoding="utf-8")
    pair = cast(tuple[Path, Path], case["observations"])
    return [
        "native-prepare",
        "loaded-rig",
        performance_id,
        "--resource-id",
        resource_id,
        "--catalog",
        str(catalog),
        "--store",
        str(bench.dossiers.root),
        "--scene-journal",
        str(case["journal"]),
        "--observation",
        str(pair[0]),
        "--observation",
        str(pair[1]),
        "--output",
        str(output),
    ], bench


def test_cli_has_no_network_or_device_client_and_only_creates_descriptive_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    output = tmp_path / "native-preview.json"
    args, _ = _cli_args(tmp_path, case, output)
    before = _files(tmp_path)
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code == 0, result.output
    report = json.loads(output.read_bytes())
    assert report["mode"] == "fixture" and report["status"] == "prepared_offline"
    assert report["nativeReady"] is report["authorizationReady"] is report["applied"] is False
    after = _files(tmp_path)
    assert set(after) - set(before) == {output}
    assert all(after[path] == digest for path, digest in before.items())


@pytest.mark.parametrize("location", ["journal", "observations", "store"])
def test_cli_rejects_output_inside_proofs_or_immutable_store_before_loading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, location: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    directories = {
        "journal": cast(Path, case["journal"]).parent,
        "observations": cast(tuple[Path, Path], case["observations"])[0].parent,
        "store": tmp_path / "store",
    }
    output = directories[location] / "unrelated-parent" / ".." / "new-preview.json"
    args, _ = _cli_args(tmp_path, case, output)
    monkeypatch.setattr(cli, "Workbench", _forbidden)
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code != 0
    assert "hors" in result.output and not output.exists()


def test_cli_invalid_proof_creates_no_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    output = tmp_path / "must-not-exist.json"
    args, _ = _cli_args(tmp_path, case, output)
    cast(tuple[Path, Path], case["observations"])[1].write_text("{}", encoding="utf-8")
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code != 0 and not output.exists()


def test_cli_output_created_during_audit_is_not_overwritten(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    output = tmp_path / "race.json"
    args, _ = _cli_args(tmp_path, case, output)
    original = Workbench.native_intent

    def finish(self: Workbench, *args: object, **kwargs: object) -> dict[str, object]:
        result = original(self, *args, **kwargs)  # type: ignore[arg-type]
        output.write_text("external result", encoding="utf-8")
        return result

    monkeypatch.setattr(Workbench, "native_intent", finish)
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code != 0 and output.read_text(encoding="utf-8") == "external result"
