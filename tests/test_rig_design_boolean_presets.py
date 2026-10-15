"""Boolean preset values keep their type, provenance and historical artifacts."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import Catalog, ParamSchema
from fretwise.devices.headrush_core.params import device_value
from fretwise.rig_research import design
from fretwise.rig_research.dossier import DossierError
from fretwise.rig_research.history import ArtifactStore, content_hash
from fretwise.rig_research.resources import preset_resource, resources_from_catalog
from tests.test_rig_design import _generate, _rows
from tests.test_rig_design import catalog as catalog
from tests.test_rig_design import dossier as dossier
from tests.test_rig_design_integer_params import _cab_brief, _legacy_candidate, _params


def _preset_inputs(
    catalog: Catalog, values: dict[str, object], affected: list[str] | None = None,
) -> tuple[dict[str, object], dict[str, object]]:
    brief = _cab_brief()
    _rows(brief, "blocks")[0]["presetId"] = "preset:cab-export"
    preset = preset_resource(
        "Cab", "Captured Cab", identity="preset:cab-export", values=values,
        affected_controls=list(values) if affected is None else affected,
    )
    return brief, resources_from_catalog(catalog, presets=[preset])


@pytest.mark.parametrize("options", [(), ("Single", "Double")])
@pytest.mark.parametrize("value", [False, True])
def test_boolean_native_type_has_priority_over_optional_labels(
    options: tuple[str, ...], value: bool,
) -> None:
    param = ParamSchema("Doubling", "boolean", options=options)
    converted = design._native_to_display(param, value)
    assert converted is value
    assert device_value(param, converted) is value


@pytest.mark.parametrize("value", [0, 1, 0.0, 1.0, "False", "True", "Single", None])
@pytest.mark.parametrize("options", [(), ("Single", "Double")])
def test_boolean_conversion_never_coerces_numeric_or_text_values(
    value: object, options: tuple[str, ...],
) -> None:
    with pytest.raises(DossierError, match="booléenne"):
        design._native_to_display(ParamSchema("Doubling", "boolean", options=options), value)


@pytest.mark.parametrize("value", [0, 1, 2])
def test_integer_enum_keeps_exact_index_with_duplicate_or_empty_labels(value: int) -> None:
    result = design._native_to_display(
        ParamSchema("Type", "integer", options=("Same", "Same", "")), value,
    )
    assert result == value and type(result) is int


@pytest.mark.parametrize("value", [True, False, 1.0, "Same", -1, 3])
def test_enum_conversion_still_requires_a_valid_integer_index(value: object) -> None:
    with pytest.raises(DossierError, match="Index natif"):
        design._native_to_display(
            ParamSchema("Type", "integer", options=("Same", "Same", "")), value,
        )


@pytest.mark.parametrize("value", [False, 0, 1, 13, 1.0])
def test_non_enumerated_native_integer_remains_refused(value: object) -> None:
    with pytest.raises(DossierError, match="Entier natif sans options"):
        design._native_to_display(ParamSchema("Colour", "integer", minimum=0, maximum=13), value)


@pytest.mark.parametrize("double_mode,doubling", [(False, False), (False, True), (True, False)])
def test_complete_cab_preset_materializes_typed_values_without_native_qualification(
    dossier: dict[str, object], catalog: Catalog, double_mode: bool, doubling: bool,
) -> None:
    values: dict[str, object] = {
        "On": True, "DoubleMode": double_mode, "Doubling": doubling,
        "CabType": 12, "Balance": 0.625,
    }
    brief, resources = _preset_inputs(catalog, values)
    before = deepcopy((brief, resources))
    document = _generate(dossier, catalog, brief, resources)
    assert document["producerVersion"] == "headrush-design.3"
    assert cast(dict[str, object], document["dependencies"])["producer"] == content_hash(
        "headrush-design.3"
    )
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    assert _params(candidate)["DoubleMode"] is double_mode
    assert _params(candidate)["Doubling"] is doubling
    steps = _rows(cast(dict[str, object], candidate["basePlan"]), "steps")
    body = cast(dict[str, object], next(step for step in steps if step["kind"] == "put")["payload"])
    assert body["On"] is True
    assert body["DoubleMode"] is double_mode and body["Doubling"] is doubling
    assert body["CabType"] == 12 and type(body["CabType"]) is int
    assert body["Balance"] == pytest.approx(0.625)
    assert "Colour" not in body
    assert candidate["hardwareReady"] is False
    for configuration in _rows(candidate, "configurations"):
        plan = cast(dict[str, object], configuration["plan"])
        assert plan["nativeReady"] is False
    assert design.validate_candidates(document) == []
    assert (brief, resources) == before


@pytest.mark.parametrize("case", ["wrong_bool", "missing_effect", "unknown_effect", "native_int"])
def test_invalid_preset_is_refused_as_a_whole_even_with_explicit_boolean_override(
    dossier: dict[str, object], catalog: Catalog, case: str,
) -> None:
    values: dict[str, object] = {"DoubleMode": False, "Doubling": True}
    affected = list(values)
    if case == "wrong_bool":
        values["DoubleMode"] = 0
    elif case == "missing_effect":
        affected.append("CabType")  # Declared indirect effect without an exact value.
    elif case == "unknown_effect":
        values["Invented"] = False
        affected.append("Invented")
    else:
        values["Colour"] = 1
        affected.append("Colour")
    brief, resources = _preset_inputs(catalog, values, affected)
    _rows(brief, "blocks")[0]["params"] = {"DoubleMode": True}
    before = deepcopy((brief, resources))
    document = _generate(dossier, catalog, brief, resources)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert candidate["errors"]
    assert cast(dict[str, object], candidate["basePlan"])["steps"] == []
    assert candidate["configurations"] == []
    assert "matérialisation refusée" in str(candidate["limitations"])
    assert "contenu exporté matérialisé" not in str(candidate["limitations"])
    assert _rows(cast(dict[str, object], document["brief"]), "blocks")[0]["presetId"] == (
        "preset:cab-export"
    )
    assert (brief, resources) == before
    assert design.validate_candidates(document) == []


def test_explicit_boolean_override_keeps_valid_preset_content_immutable(
    dossier: dict[str, object], catalog: Catalog,
) -> None:
    brief, resources = _preset_inputs(catalog, {"DoubleMode": False, "Doubling": True})
    _rows(brief, "blocks")[0]["params"] = {"DoubleMode": True}
    before = deepcopy(resources)
    candidate = _rows(_generate(dossier, catalog, brief, resources), "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    assert _params(candidate)["DoubleMode"] is True
    assert _params(candidate)["Doubling"] is True
    assert resources == before


def test_v1_v2_ancestry_remains_byte_exact_when_v3_fixes_a_previously_refused_preset(
    dossier: dict[str, object], catalog: Catalog, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = ArtifactStore(tmp_path / "artifacts", {"design": design.validate_candidates})
    v1 = store.save("design", _legacy_candidate(dossier, catalog))
    brief, resources = _preset_inputs(catalog, {"DoubleMode": False, "Doubling": True})
    current_converter = design._native_to_display

    def legacy_converter(param: ParamSchema, value: object) -> object:
        # Reproduce the actual v2 option-before-boolean failure, retaining a
        # historical refused document rather than relabeling a successful v3 one.
        if param.options and type(value) is not int:
            raise DossierError("Index natif de preset hors domaine")
        return current_converter(param, value)

    with monkeypatch.context() as old:
        old.setattr(design, "PRODUCER_VERSION", "headrush-design.2")
        old.setattr(design, "_native_to_display", legacy_converter)
        v2_document = _generate(dossier, catalog, brief, resources)
    assert _rows(v2_document, "candidates")[0]["readiness"] == "needs_revision"
    v2 = store.save("design", v2_document, parent_id=str(v1["id"]))
    old_bytes = {str(row["id"]): (store.root / f"{row['id']}.json").read_bytes()
                 for row in (v1, v2)}
    v3_document = _generate(dossier, catalog, brief, resources)
    v3 = store.save("design", v3_document, parent_id=str(v2["id"]))
    assert _rows(v3_document, "candidates")[0]["readiness"] == "offline_candidate"
    assert len({v1["id"], v2["id"], v3["id"]}) == 3
    assert store.load(str(v3["id"])) == v3
    assert store.load(str(v2["id"])) == v2
    assert store.load(str(v1["id"])) == v1
    assert v3["parentId"] == v2["id"] and v2["parentId"] == v1["id"]
    assert old_bytes == {key: (store.root / f"{key}.json").read_bytes() for key in old_bytes}
    assert v2_document["dependencies"] != v3_document["dependencies"]


@pytest.mark.parametrize("version", ["headrush-design.1", "headrush-design.2", "headrush-design.3"])
def test_each_readable_producer_requires_its_own_dependency_hash(
    dossier: dict[str, object], catalog: Catalog, version: str,
) -> None:
    document = _generate(dossier, catalog, _cab_brief())
    document["producerVersion"] = version
    cast(dict[str, object], document["dependencies"])["producer"] = content_hash(version)
    assert design.validate_candidates(document) == []
    cast(dict[str, object], document["dependencies"])["producer"] = "0" * 64
    assert "dependencies.producer" in str(design.validate_candidates(document))
