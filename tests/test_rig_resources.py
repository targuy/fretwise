"""Resource identities, dependency closure and passive collection safety."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import (
    BlockSchema,
    Catalog,
    ParamSchema,
    load_catalog,
)
from fretwise.devices.headrush_core.client import DeviceTransport
from fretwise.rig_research.resources import (
    ResourceError,
    asset_resource,
    capability_profile,
    collect_resources,
    content_hash,
    preset_resource,
    resolve_resources,
    resources_from_catalog,
    validate_resources_document,
)


@pytest.fixture
def catalog() -> Catalog:
    """A small positional catalogue with one undocumented module."""
    return Catalog(
        schema_version="fretwise.device.catalog.headrush-core.v1",
        app_version="5.1",
        device_name="Core",
        product="HeadRush Core",
        module_types=("None", "Amp", "Amp 2", "Mystery"),
        categories=("Amps",),
        blocks=(
            BlockSchema(
                "Amp",
                "/Evil/Engine/Patch/Amp",
                (
                    ParamSchema("Gain", "number", minimum=0.0, maximum=10.0, default=0.7),
                    ParamSchema("Type", "integer", options=("", "same", "same")),
                ),
            ),
        ),
        category_blocks={"Amps": ("Amp",)},
    )


def _records(document: dict[str, object], kind: str) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], document[kind])


class PassiveTransport:
    """Fake offers reads only: invoking a mutation cannot pass unnoticed."""

    def __init__(self, catalog: Catalog) -> None:
        self.calls: list[tuple[str, str, object]] = []
        self.rig_reads = 0
        self.gain_reads = 0
        self.drift = False
        self.library_drift = False
        self.incomplete_block = False
        self.incomplete_chain = False
        self.properties_by_path: dict[str, dict[str, object]] = {
            "/Evil/Gui": {"AppVersion": "5.2", "DeviceName": "Core"},
            "/Evil/API/Rigs": {
                "product": catalog.product,
                "loadedID": "guid-1",
                "loadedName": "Same name",
                "AllRigIds": ["guid-1", "guid-2"],
                "AllRigNames": ["Same name", "Same name"],
            },
            "/Evil/API/Blocks": {"ModuleTypes": list(catalog.module_types)},
            "/Evil/Engine/Patch/Chain": {
                f"ModuleType{slot}": 1 if slot == 1 else 0 for slot in range(1, 15)
            },
            "/Evil/Engine/Patch/Amp": {"Gain": 0.7, "Type": 0, "On": False},
            "/Evil/Engine/CPUMeter": {"CPUTimeSmoothed": 0.1},
            "/Evil/Engine/Patch/Rig": {"Tempo": 120.0},
            "/Evil/Engine/FootSwitch": {"Scene1_1_Effect": "Amp", "Scene1_1_Mode": 1},
        }

    def properties(self, path: str) -> dict[str, object]:
        """Read supplied properties and optionally emulate visible user edits."""
        self.calls.append(("properties", path, None))
        result = deepcopy(self.properties_by_path[path])
        if path == "/Evil/API/Rigs":
            self.rig_reads += 1
            if self.library_drift and self.rig_reads >= 4:
                result["AllRigNames"] = ["Same name", "Changed"]
        if path == "/Evil/Engine/Patch/Amp":
            self.gain_reads += 1
            if self.drift and self.gain_reads > 1:
                result["Gain"] = 0.8
            if self.incomplete_block:
                return {}
        if path == "/Evil/Engine/Patch/Chain" and self.incomplete_chain:
            result.pop("ModuleType14")
        return result

    def query(self, path: str, method: str, args: object = None) -> object:
        """Only the documented passive preset-name query is admitted."""
        self.calls.append(("query", path, (method, args)))
        assert path == "/Evil/API/Blocks" and method == "blockPresets"
        return ["Clean", "Crunch"]


def test_saved_catalog_builds_without_treating_observed_values_as_defaults() -> None:
    path = Path(__file__).parents[1] / "data/devices/headrush-core/catalog/5.1.0.2a63755.json"
    document = resources_from_catalog(load_catalog(path))
    assert len(_records(document, "models")) == 277
    assert validate_resources_document(document) == []
    assert all(
        "default" not in param
        for model in _records(document, "models")
        for param in cast(list[dict[str, object]], model["parameters"] or [])
    )


def test_catalog_types_are_separate_from_names_presets_and_assets(catalog: Catalog) -> None:
    document = resources_from_catalog(catalog)
    assert [entry["id"] for entry in _records(document, "models")] == [
        "model:Amp",
        "model:Amp 2",
        "model:Mystery",
    ]
    assert document["blockPresets"] == document["rigs"] == document["assets"] == []
    assert resolve_resources(document, model_ids=["model:Amp"])["ready"] is True
    assert resolve_resources(document, model_ids=["Amp"])["missing"] == ["Amp"]
    assert resolve_resources(document, model_ids=["model:Mystery"])["unknown"] == ["model:Mystery"]


def test_named_preset_never_implies_known_content(catalog: Catalog) -> None:
    preset = preset_resource("Amp", "Crunch")
    assert preset["availability"] == "known"
    assert preset["contentHash"] is preset["content"] is None
    document = resources_from_catalog(catalog, presets=[preset])
    assert resolve_resources(document, preset_ids=[str(preset["id"])])["unknown"] == [preset["id"]]


def test_same_preset_names_keep_distinct_explicit_origins(catalog: Catalog) -> None:
    presets = [
        preset_resource("Amp", "Crunch", identity=f"preset:{origin}:Crunch", reference=origin)
        for origin in ("factory", "user")
    ]
    assert len(_records(resources_from_catalog(catalog, presets=presets), "blockPresets")) == 2
    with pytest.raises(ResourceError, match="identité répétée"):
        resources_from_catalog(catalog, presets=[presets[0], presets[0]])


def test_preset_indirect_scope_and_dependencies_must_be_known(catalog: Catalog) -> None:
    preset = preset_resource("Amp", "Clean", values={"Gain": 0.2})
    document = resources_from_catalog(catalog, presets=[preset])
    assert resolve_resources(document, preset_ids=[str(preset["id"])])["ready"] is False
    with pytest.raises(ResourceError, match="omet"):
        preset_resource("Amp", "Clean", values={"Gain": 0.2}, affected_controls=["Type"])
    preset = preset_resource(
        "Amp",
        "Clean",
        values={"Gain": 0.2},
        affected_controls=["Gain", "Type"],
        dependencies=["ir:absent"],
    )
    document = resources_from_catalog(catalog, presets=[preset])
    result = resolve_resources(document, preset_ids=[str(preset["id"])])
    assert result["missing"] == ["ir:absent"] and result["ready"] is False
    assert "model:Amp" in cast(list[str], result["resolved"])


def test_preset_unknown_model_and_wrong_resource_kind_refused(catalog: Catalog) -> None:
    preset = preset_resource("Absent", "Clean", values={"Gain": 0.2}, affected_controls=["Gain"])
    document = resources_from_catalog(catalog, presets=[preset])
    assert resolve_resources(document, preset_ids=[str(preset["id"])])["missing"] == [
        "model:Absent"
    ]
    assert resolve_resources(document, asset_ids=["model:Amp"])["errors"]


def test_hashes_detect_modified_presets_and_models(catalog: Catalog) -> None:
    preset = preset_resource("Amp", "Clean", values={"Gain": 0.2}, affected_controls=["Gain"])
    document = resources_from_catalog(catalog, presets=[preset])
    content = cast(dict[str, object], _records(document, "blockPresets")[0]["content"])
    cast(dict[str, object], content["values"])["Gain"] = 0.5
    assert "contentHash" in validate_resources_document(document)[0]
    document = resources_from_catalog(catalog)
    _records(document, "models")[0]["contentHash"] = "0" * 64
    assert "contentHash" in validate_resources_document(document)[0]


@pytest.mark.parametrize("field", ["extra", "confidence", "soundsVerified"])
def test_unknown_root_fields_refused(catalog: Catalog, field: str) -> None:
    document = resources_from_catalog(catalog)
    document[field] = True
    assert validate_resources_document(document)


@pytest.mark.parametrize("value", [float("nan"), float("inf"), 10**400, object()])
def test_hash_rejects_non_finite_or_non_json_values(value: object) -> None:
    with pytest.raises(ResourceError):
        content_hash({"value": value})


def test_resident_nam_quality_and_calibration_never_inferred(catalog: Catalog) -> None:
    capture = asset_resource(
        "nam",
        "Same name",
        identity="nam:sha",
        content_hash="a" * 64,
        availability="known",
        role="amp_only",
        quality="A2Full",
    )
    document = resources_from_catalog(catalog, assets=[capture])
    assert resolve_resources(document, asset_ids=["nam:sha"])["unknown"] == ["nam:sha"]
    capture = asset_resource(
        "nam",
        "Same name",
        identity="nam:sha",
        content_hash="a" * 64,
        availability="known",
        role="amp_only",
        quality="A2Full",
        calibration={"inputDb": -12, "outputDb": 0, "reference": "provided calibration"},
        resident_units=2,
    )
    document = resources_from_catalog(catalog, assets=[capture])
    assert resolve_resources(document, asset_ids=["nam:sha"])["ready"] is True
    assert cast(dict[str, object], capture["metadata"])["residentUnits"] == 2
    assert "bypass" not in capture


def test_assets_preserve_missing_unknown_and_hashless_states(catalog: Catalog) -> None:
    assets = [
        asset_resource("ir", name, identity=f"ir:{name}", availability=state)
        for name, state in (("missing", "missing"), ("unknown", "unknown"), ("hashless", "known"))
    ]
    result = resolve_resources(
        resources_from_catalog(catalog, assets=assets),
        asset_ids=[str(asset["id"]) for asset in assets],
    )
    assert result["missing"] == ["ir:missing"]
    assert result["unknown"] == ["ir:hashless", "ir:unknown"]
    assert result["ready"] is False


def test_ir_cannot_claim_nam_quality() -> None:
    with pytest.raises(ResourceError, match="réservée"):
        asset_resource("ir", "Cab", identity="ir:cab", quality="A2Full")


def test_firmware_is_context_not_capability_evidence(catalog: Catalog) -> None:
    profile = capability_profile(catalog)
    assert all(
        feature["status"] == "unknown" and feature["value"] is None
        for feature in _records(profile, "features")
    )
    with pytest.raises(ResourceError, match="firmware seul"):
        capability_profile(
            catalog,
            [
                {
                    "id": "scenes.bypass",
                    "status": "supported",
                    "scope": "rig",
                    "value": True,
                    "evidence": [],
                }
            ],
        )


def test_capability_proof_keeps_scope_and_kind_and_rejects_stale_hardware(catalog: Catalog) -> None:
    proof = {
        "kind": "simulation",
        "reference": "fixture:scene-test",
        "capturedAt": "2026-10-14T12:00:00Z",
        "product": catalog.product,
        "firmware": "5.1",
        "catalogHash": catalog.contract_hash,
    }
    feature = {
        "id": "scenes.bypass",
        "status": "supported",
        "scope": "rig",
        "value": True,
        "evidence": [proof],
    }
    profile = capability_profile(catalog, [feature])
    assert cast(list[dict[str, object]], profile["features"])[0]["evidence"] == [proof]
    proof["kind"] = "hardware_observation"
    proof["firmware"] = "other-firmware"
    with pytest.raises(ResourceError, match="autre firmware"):
        capability_profile(catalog, [feature])


def test_collection_queries_only_preset_names_and_loaded_rig(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    document = collect_resources(cast(DeviceTransport, transport), catalog, preset_modules=["Amp"])
    assert validate_resources_document(document) == []
    assert all(call[0] in {"properties", "query"} for call in transport.calls)
    assert [call for call in transport.calls if call[0] == "query"] == [
        ("query", "/Evil/API/Blocks", ("blockPresets", ["Amp"]))
    ]
    assert [rig["id"] for rig in _records(document, "rigs")] == ["rig:guid-1", "rig:guid-2"]
    assert _records(document, "rigs")[1]["content"] is None
    assert all(preset["content"] is None for preset in _records(document, "blockPresets"))
    assert resolve_resources(document, rig_ids=["rig:guid-1"])["ready"] is True
    assert resolve_resources(document, rig_ids=["rig:guid-2"])["unknown"] == ["rig:guid-2"]
    assert all(
        feature["status"] == "unknown"
        for feature in _records(cast(dict[str, object], document["capabilities"]), "features")
    )


@pytest.mark.parametrize("drift_kind", ["drift", "library_drift"])
def test_collection_detects_visible_rig_and_library_changes(
    catalog: Catalog,
    drift_kind: str,
) -> None:
    transport = PassiveTransport(catalog)
    setattr(transport, drift_kind, True)
    with pytest.raises(ResourceError, match="modifié|changé"):
        collect_resources(cast(DeviceTransport, transport), catalog)


def test_collection_unresolved_blocks_never_qualify_complete_snapshot(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    transport.incomplete_block = True
    document = collect_resources(cast(DeviceTransport, transport), catalog)
    assert resolve_resources(document, rig_ids=["rig:guid-1"])["unknown"] == ["rig:guid-1"]


def test_collection_missing_chain_slot_cannot_masquerade_as_empty_slot(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    transport.incomplete_chain = True
    with pytest.raises(ResourceError, match="capture incomplète"):
        collect_resources(cast(DeviceTransport, transport), catalog)


def test_collection_can_skip_snapshot_without_loading_rigs(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    document = collect_resources(
        cast(DeviceTransport, transport), catalog, include_loaded_rig=False
    )
    assert all(rig["content"] is None for rig in _records(document, "rigs"))
    assert all(not call[1].startswith("/Evil/Engine") for call in transport.calls)


def test_collection_rejects_unknown_requested_modules_before_any_read(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    with pytest.raises(ResourceError, match="absent"):
        collect_resources(cast(DeviceTransport, transport), catalog, preset_modules=["Invented"])
    assert transport.calls == []


def test_collection_rejects_shifted_module_ids(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    transport.properties_by_path["/Evil/API/Blocks"]["ModuleTypes"] = ["None", "Other", "Amp"]
    with pytest.raises(ResourceError, match="identifiants"):
        collect_resources(cast(DeviceTransport, transport), catalog)


def test_preset_dependency_cycle_refuses_ready_with_both_roots_requested(catalog: Catalog) -> None:
    presets = [
        preset_resource(
            "Amp",
            name,
            identity=name,
            values={"Gain": 0.2},
            affected_controls=["Gain"],
            dependencies=[other],
        )
        for name, other in (("one", "two"), ("two", "one"))
    ]
    document = resources_from_catalog(catalog, presets=presets)
    result = resolve_resources(document, preset_ids=["one", "two"])
    assert result["ready"] is False
    assert "cycle" in str(result["errors"])


def test_rig_block_omission_cannot_claim_complete(catalog: Catalog) -> None:
    transport = PassiveTransport(catalog)
    document = collect_resources(cast(DeviceTransport, transport), catalog)
    rig = _records(document, "rigs")[0]
    content = cast(dict[str, object], rig["content"])
    content["blocks"] = {}
    rig["contentHash"] = content_hash(content)
    assert "capture incomplète" in validate_resources_document(document)[0]


@pytest.mark.parametrize("mutation", ["id", "moduleType", "empty_slot"])
def test_rig_identity_and_module_indices_must_agree_with_catalogue(
    catalog: Catalog,
    mutation: str,
) -> None:
    document = collect_resources(cast(DeviceTransport, PassiveTransport(catalog)), catalog)
    rig = _records(document, "rigs")[0]
    content = cast(dict[str, object], rig["content"])
    if mutation == "id":
        rig["id"] = "rig:other"
    else:
        slot = cast(list[dict[str, object]], content["chain"])[0]
        slot["moduleType"] = 999 if mutation == "moduleType" else 0
    rig["contentHash"] = content_hash(content)
    assert validate_resources_document(document)
    with pytest.raises(ResourceError):
        resolve_resources(document, rig_ids=[str(rig["id"])])
