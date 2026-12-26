"""Archived-base import preserves musical coverage without hardware promotion."""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import replace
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
from fretwise.devices.headrush_core.snapshot import SNAPSHOT_SCHEMA_VERSION
from fretwise.rig_research import workbench_cli
from fretwise.rig_research.design import brief_template, generate_candidates
from fretwise.rig_research.dossier import DossierError, ResearchStore
from fretwise.rig_research.history import content_hash
from fretwise.rig_research.resources import resources_from_catalog
from fretwise.rig_research.snapshot_brief import build_snapshot_brief
from fretwise.rig_research.workbench import Workbench
from tests.test_rig_research_context import _GPIF, _write_gp


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _rows(value: object) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], value)


@pytest.fixture
def catalog() -> Catalog:
    return Catalog(
        schema_version=CATALOG_SCHEMA_VERSION, app_version="5.2.fixture",
        device_name="Fixture Core", product="HV01", module_types=("Empty Slot", "Amp", "Cab"),
        categories=("Amp", "Cab"), category_blocks={"Amp": ("Amp",), "Cab": ("Cab",)},
        blocks=(
            BlockSchema("Amp", "/Evil/Engine/Patch/Amp", (
                ParamSchema("On", "boolean", default=True),
                ParamSchema("Gain", "number", minimum=0, maximum=10, default=0.1),
                ParamSchema("Frequency", "number", minimum=20, maximum=20000,
                            normalize_algo=6, default=0.1),
                ParamSchema("Type", "integer", options=("Same", "Same", ""), default=0),
                ParamSchema("PresetName", "string", read_only=True),
            )),
            BlockSchema("Cab", "/Evil/Engine/Patch/Cab", (
                ParamSchema("On", "boolean", default=True),
                ParamSchema("Type", "integer", options=("A", "B"), default=0),
            )),
        ),
    )


@pytest.fixture
def dossier(tmp_path: Path) -> dict[str, object]:
    start, end = _GPIF.index("<MasterBars>"), _GPIF.index("</MasterBars>")
    xml = _GPIF[:start] + "<MasterBars>" + "".join(
        f"<MasterBar><Time>4/4</Time><Bars>0 1</Bars>"
        f"<Section><Text>Part {i}</Text></Section></MasterBar>" for i in range(1, 12)
    ) + _GPIF[end:]
    score = _write_gp(tmp_path / "eleven.gp", xml)
    result, _ = ResearchStore(tmp_path / "store").extract(
        score.read_bytes(), score.name, artist="Fixture", title="Eleven passages",
        version="Studio", part="Rhythm", track_id=17,
    )
    return result


@pytest.fixture
def snapshot(catalog: Catalog) -> dict[str, object]:
    return {
        "schemaVersion": SNAPSHOT_SCHEMA_VERSION, "capturedAt": "2026-10-14T04:55:00+00:00",
        "device": {"appVersion": catalog.app_version, "deviceName": catalog.device_name,
                   "product": catalog.product},
        "rig": {"id": "fixture-rig", "name": "Archived musical base", "programChange": 10},
        "chain": [
            {"slot": slot, "moduleType": 1 if slot == 6 else 2 if slot == 7 else 0,
             "module": "Amp" if slot == 6 else "Cab" if slot == 7 else "Empty Slot"}
            for slot in range(1, 15)
        ],
        "blocks": {"Amp": {"On": False, "Gain": 0.625, "Frequency": 0.5,
                           "Type": 1, "PresetName": "Named preset is not contents"},
                   "Cab": {"On": True, "Type": 1}},
        "rigSettings": {"Tempo": 120}, "footswitch": {"SceneText7": "Do not copy"},
        "cpuPercent": 8.2, "unresolvedModules": [],
    }


def test_import_preserves_values_all_eleven_passages_and_exact_provenance(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
) -> None:
    before = deepcopy((dossier, snapshot, catalog.to_json()))
    result = build_snapshot_brief(dossier, catalog, snapshot)
    brief = _d(result["brief"])
    amp, cab = _rows(brief["blocks"])
    assert _d(amp["params"]) == {"On": False, "Gain": 6.25,
                                   "Frequency": pytest.approx(632.455532), "Type": 1}
    assert _d(cab["params"])["Type"] == 1
    assert len(_rows(brief["passages"])) == 11
    assert [p["label"] for p in _rows(brief["passages"])] == [f"Part {i}" for i in range(1, 12)]
    assert all(p["enables"] == [cab["id"]] and p["claimIds"] == []
               for p in _rows(brief["passages"]))
    assert all(p["referenceTimecode"] is None for p in _rows(brief["passages"]))
    provenance = _d(result["provenance"])
    assert provenance["snapshotHash"] == content_hash(snapshot)
    assert provenance["catalogHash"] == content_hash(catalog.to_json())
    assert provenance["dossierHash"] == content_hash(dossier)
    assert result["id"] == content_hash({k: v for k, v in result.items() if k != "id"})
    assert result == build_snapshot_brief(dossier, catalog, snapshot)
    assert (dossier, snapshot, catalog.to_json()) == before
    assert result["status"] == "review_required"
    for flag in ("nativeReady", "hardwareReady", "authorizationReady", "audioValidated",
                 "catalogEncodingVerified"):
        assert result[flag] is False
    paths = {r["path"] for r in _rows(result["exclusions"])}
    assert {"snapshot.footswitch", "snapshot.rigSettings", "snapshot.chain",
            "snapshot.blocks.Amp.PresetName"} <= paths
    assert all(b["presetId"] is None and b["assetIds"] == [] for b in _rows(brief["blocks"]))


def test_imported_brief_reuses_candidate_generator_without_default_value_substitution(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
) -> None:
    brief = _d(build_snapshot_brief(dossier, catalog, snapshot)["brief"])
    _d(brief["player"]).update(guitar="Fixture guitar", pickups="Bridge", monitoring="FRFR")
    result = generate_candidates(dossier, resources_from_catalog(catalog), catalog, brief)
    first = _rows(result["candidates"])[0]
    assert first["hardwareReady"] is False
    amp = _rows(_d(first["binding"])["blocks"])[0]
    assert _d(amp["params"])["Gain"] == 6.25
    assert _d(amp["params"])["On"] is False


@pytest.mark.parametrize("field,value", [
    ("On", 1), ("Gain", True), ("Gain", -0.1), ("Gain", 1.1),
    ("Gain", float("nan")), ("Frequency", "0.5"),
    ("Type", True), ("Type", 1.0), ("Type", -1), ("Type", 3),
])
def test_bad_native_encodings_are_refused(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
    field: str, value: object,
) -> None:
    _d(_d(snapshot["blocks"])["Amp"])[field] = value
    with pytest.raises(DossierError):
        build_snapshot_brief(dossier, catalog, snapshot)


@pytest.mark.parametrize("case", [
    "missing_gain", "missing_on", "unknown_param", "unknown_module", "wrong_type",
    "duplicate_module", "duplicate_slot", "missing_slot", "extra_block", "unresolved",
    "other_product", "unknown_root", "timestamp", "nonfinite_excluded",
])
def test_incomplete_or_ambiguous_sources_are_refused(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object], case: str,
) -> None:
    amp = _d(_d(snapshot["blocks"])["Amp"])
    chain = _rows(snapshot["chain"])
    if case == "missing_gain":
        del amp["Gain"]
    elif case == "missing_on":
        del amp["On"]
    elif case == "unknown_param":
        amp["UnknownSound"] = 0.5
    elif case == "unknown_module":
        chain[5]["module"] = "Mystery"
    elif case == "wrong_type":
        chain[5]["moduleType"] = True
    elif case == "duplicate_module":
        chain[7].update(module="Amp", moduleType=1)
    elif case == "duplicate_slot":
        chain[7]["slot"] = 7
    elif case == "missing_slot":
        chain.pop()
    elif case == "extra_block":
        _d(snapshot["blocks"])["Unused"] = {}
    elif case == "unresolved":
        snapshot["unresolvedModules"] = ["Amp"]
    elif case == "other_product":
        _d(snapshot["device"])["product"] = "OTHER"
    elif case == "unknown_root":
        snapshot["unknown"] = {}
    elif case == "timestamp":
        snapshot["capturedAt"] = "2026-10-14T04:55:00"
    else:
        _d(snapshot["footswitch"])["bad"] = float("inf")
    with pytest.raises(DossierError):
        build_snapshot_brief(dossier, catalog, snapshot)


def test_unsupported_writable_property_is_explicitly_excluded_not_called_a_complete_base(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
) -> None:
    amp = replace(catalog.blocks[0], params=(*catalog.blocks[0].params,
                                           ParamSchema("File", "string")))
    catalog = replace(catalog, blocks=(amp, catalog.blocks[1]))
    _d(_d(snapshot["blocks"])["Amp"])["File"] = "unresolved.nam"
    result = build_snapshot_brief(dossier, catalog, snapshot)
    assert result["allWritableParametersRepresented"] is False
    excluded = next(row for row in _rows(result["exclusions"])
                    if row["path"] == "snapshot.blocks.Amp.File")
    assert excluded["valueHash"] == content_hash("unresolved.nam")
    assert "File" not in _d(_rows(_d(result["brief"])["blocks"])[0]["params"])


@pytest.mark.parametrize("raw", [0, 1, 3])
def test_native_integer_without_options_is_never_misinterpreted_as_normalized(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object], raw: int,
) -> None:
    amp = replace(catalog.blocks[0], params=(*catalog.blocks[0].params,
                                           ParamSchema("Colour", "integer", minimum=0, maximum=8)))
    catalog = replace(catalog, blocks=(amp, catalog.blocks[1]))
    _d(_d(snapshot["blocks"])["Amp"])["Colour"] = raw
    result = build_snapshot_brief(dossier, catalog, snapshot)
    assert result["allWritableParametersRepresented"] is False
    assert "Colour" not in _d(_rows(_d(result["brief"])["blocks"])[0]["params"])
    excluded = next(row for row in _rows(result["exclusions"])
                    if row["path"] == "snapshot.blocks.Amp.Colour")
    assert excluded["valueHash"] == content_hash(raw)


@pytest.mark.parametrize("raw", [False, True])
def test_boolean_with_option_labels_remains_boolean_not_enum_index(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object], raw: bool,
) -> None:
    amp = replace(catalog.blocks[0], params=(*catalog.blocks[0].params,
        ParamSchema("Doubling", "boolean", options=("Single", "Double"))))
    catalog = replace(catalog, blocks=(amp, catalog.blocks[1]))
    _d(_d(snapshot["blocks"])["Amp"])["Doubling"] = raw
    result = build_snapshot_brief(dossier, catalog, snapshot)
    assert _d(_rows(_d(result["brief"])["blocks"])[0]["params"])["Doubling"] is raw


def test_firmware_mismatch_is_not_invented_compatibility_and_changes_catalog_provenance(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
) -> None:
    original = build_snapshot_brief(dossier, catalog, snapshot)
    result = build_snapshot_brief(dossier, replace(catalog, app_version="older"), snapshot)
    assert any("Versions" in s for s in cast(list[str], result["limitations"]))
    assert result["catalogEncodingVerified"] is False
    assert result["id"] != original["id"]


@pytest.mark.parametrize("case", ["unknown_algo", "bool_algo", "missing_bounds", "equal_bounds"])
def test_ambiguous_numeric_metadata_is_refused_without_linear_or_unit_defaults(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object], case: str,
) -> None:
    gain = catalog.blocks[0].params[1]
    changed = (
        replace(gain, normalize_algo=99) if case == "unknown_algo"
        else replace(gain, normalize_algo=True) if case == "bool_algo"
        else replace(gain, minimum=None) if case == "missing_bounds"
        else replace(gain, minimum=10)
    )
    amp = replace(catalog.blocks[0], params=tuple(
        changed if p.name == "Gain" else p for p in catalog.blocks[0].params
    ))
    with pytest.raises(DossierError, match="catalog.Gain"):
        build_snapshot_brief(dossier, replace(catalog, blocks=(amp, catalog.blocks[1])), snapshot)


@pytest.mark.parametrize("duplicate", ["module", "schema"])
def test_ambiguous_catalogue_identity_is_refused(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object], duplicate: str,
) -> None:
    catalog = (
        replace(catalog, module_types=(*catalog.module_types, "Amp")) if duplicate == "module"
        else replace(catalog, blocks=(*catalog.blocks, catalog.blocks[0]))
    )
    with pytest.raises(DossierError):
        build_snapshot_brief(dossier, catalog, snapshot)


def test_workbench_and_cli_are_local_preserve_sources_and_leave_default_template_unchanged(
    tmp_path: Path, dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("No device construction")

    monkeypatch.setattr(workbench_cli, "CoreClient", forbidden)
    store = tmp_path / "store"
    bench = Workbench(store, catalog)
    before = {str(p): p.read_bytes() for p in store.rglob("*") if p.is_file()}
    expected = bench.snapshot_template(str(dossier["id"]), snapshot)
    assert bench.template(str(dossier["id"])) == brief_template(dossier, catalog)
    source = tmp_path / "capture.json"
    cat = tmp_path / "catalog.json"
    output = tmp_path / "brief.json"
    source.write_text(json.dumps(snapshot), encoding="utf-8")
    cat.write_text(json.dumps(catalog.to_json()), encoding="utf-8")
    raw = source.read_bytes(), cat.read_bytes()
    args = ["template-from-snapshot", str(dossier["id"]), str(source), "--catalog", str(cat),
            "--store", str(store), "--output", str(output)]
    response = CliRunner().invoke(workbench_cli.rig_workbench, args)
    assert response.exit_code == 0, response.output
    assert json.loads(output.read_bytes()) == expected
    assert (source.read_bytes(), cat.read_bytes()) == raw
    assert before == {str(p): p.read_bytes() for p in store.rglob("*") if p.is_file()}
    assert "Aucun clonage" in response.output
    response = CliRunner().invoke(workbench_cli.rig_workbench, args)
    assert response.exit_code == 1
    assert json.loads(output.read_bytes()) == expected
    with pytest.raises(DossierError, match="Opération inconnue"):
        bench.dispatch("snapshot-template", {"dossierId": dossier["id"], "snapshot": snapshot})


@pytest.mark.parametrize("target", ["capture", "catalog", "store"])
def test_cli_cannot_replace_inputs_or_immutable_store(
    tmp_path: Path, dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
    target: str,
) -> None:
    source, cat = tmp_path / "capture.json", tmp_path / "catalog.json"
    source.write_text(json.dumps(snapshot), encoding="utf-8")
    cat.write_text(json.dumps(catalog.to_json()), encoding="utf-8")
    store = tmp_path / "store"
    output = {"capture": source, "catalog": cat, "store": store / "new.json"}[target]
    before = {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    response = CliRunner().invoke(workbench_cli.rig_workbench, [
        "template-from-snapshot", str(dossier["id"]), str(source), "--catalog", str(cat),
        "--store", str(store), "--output", str(output),
    ])
    assert response.exit_code == 1
    assert before == {str(p): p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
