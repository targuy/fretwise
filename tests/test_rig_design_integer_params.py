"""Musical generation cannot normalize native integers lacking enum metadata."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, replace
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import Catalog, ParamSchema
from fretwise.devices.headrush_core.plan import build_plan
from fretwise.rig_research import design
from fretwise.rig_research.dossier import DossierError
from fretwise.rig_research.history import ArtifactStore, content_hash
from fretwise.rig_research.resources import preset_resource, resources_from_catalog
from tests.test_rig_design import _block, _brief, _generate, _passage, _rows
from tests.test_rig_design import catalog as catalog
from tests.test_rig_design import dossier as dossier


def _cab_brief(params: dict[str, object] | None = None) -> dict[str, object]:
    brief = _brief()
    block = _block("cab", "Cab", "core")
    block["params"] = {} if params is None else deepcopy(params)
    brief["blocks"] = [block]
    brief["passages"] = [_passage("verse", ["cab"])]
    return brief


def _params(candidate: dict[str, object]) -> dict[str, object]:
    binding = cast(dict[str, object], candidate["binding"])
    return cast(dict[str, object], _rows(binding, "blocks")[0]["params"])


def test_catalog_integer_default_is_excluded_with_review_trace(
    dossier: dict[str, object], catalog: Catalog,
) -> None:
    brief = _cab_brief()
    before = deepcopy(brief)
    document = _generate(dossier, catalog, brief)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    assert "Colour" not in _params(candidate)
    plan = cast(dict[str, object], candidate["basePlan"])
    puts = [row for row in _rows(plan, "steps") if row["kind"] == "put"]
    assert puts and all("Colour" not in cast(dict[str, object], row["payload"]) for row in puts)
    assert "catalogue_default Cab.Colour" in str(candidate["limitations"])
    assert "état natif inconnu" in str(candidate["limitations"])
    assert candidate["hardwareReady"] is False
    assert document["producerVersion"] == "headrush-design.2"
    assert design.validate_candidates(document) == []
    assert brief == before


def test_public_initialization_can_return_exclusion_diagnostics(catalog: Catalog) -> None:
    limitations: list[str] = []
    defaults = design.catalog_initial_params(catalog, "Cab", limitations=limitations)
    assert "Colour" not in defaults
    assert any("catalogue_default Cab.Colour" in note for note in limitations)
    assert "On" in defaults and type(defaults["On"]) is bool


@pytest.mark.parametrize("value", [0, 1, 13, 1.0, True, "13"])
def test_explicit_integer_request_is_preserved_but_never_compiled(
    dossier: dict[str, object], catalog: Catalog, value: object,
) -> None:
    brief = _cab_brief({"Colour": value})
    before = deepcopy(brief)
    document = _generate(dossier, catalog, brief)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert "blocks[cab].params.Colour [explicit]" in str(candidate["errors"])
    assert type(_params(candidate)["Colour"]) is type(value)
    assert _params(candidate)["Colour"] == value
    assert cast(dict[str, object], candidate["basePlan"])["steps"] == []
    assert candidate["configurations"] == []
    assert brief == before and document["brief"] == brief
    assert design.validate_candidates(document) == []


@pytest.mark.parametrize("value", [0, 1, 13, 1.0])
def test_preset_integer_cannot_be_hidden_by_an_explicit_override(
    dossier: dict[str, object], catalog: Catalog, value: object,
) -> None:
    brief = _cab_brief({"On": True})
    _rows(brief, "blocks")[0]["presetId"] = "preset:colour"
    preset = preset_resource(
        "Cab", "Colour", identity="preset:colour",
        values={"Colour": value, "On": False}, affected_controls=["Colour", "On"],
    )
    resources = resources_from_catalog(catalog, presets=[preset])
    before = deepcopy(resources)
    document = _generate(dossier, catalog, brief, resources)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "needs_revision"
    assert "preset:colour.Colour [preset_content]" in str(candidate["errors"])
    assert cast(dict[str, object], candidate["basePlan"])["steps"] == []
    assert "matérialisation refusée" in str(candidate["limitations"])
    assert "contenu exporté matérialisé" not in str(candidate["limitations"])
    assert resources == before
    assert design.validate_candidates(document) == []


def test_enum_boolean_and_continuous_values_stay_representable(
    dossier: dict[str, object], catalog: Catalog,
) -> None:
    brief = _cab_brief({"CabType": 12, "On": True, "Balance": 0.0})
    document = _generate(dossier, catalog, brief)
    candidate = _rows(document, "candidates")[0]
    assert candidate["readiness"] == "offline_candidate", candidate["errors"]
    puts = _rows(cast(dict[str, object], candidate["basePlan"]), "steps")
    body = cast(dict[str, object], next(row for row in puts if row["kind"] == "put")["payload"])
    assert body["CabType"] == 12 and type(body["CabType"]) is int
    assert body["On"] is True
    assert body["Balance"] == pytest.approx(0.5)


def test_integer_without_default_is_unknown_not_an_excluded_default(catalog: Catalog) -> None:
    cab = catalog.block("Cab")
    assert cab is not None
    updated = replace(cab, params=tuple(
        replace(param, default=None) if param.name == "Colour" else param for param in cab.params
    ))
    changed = replace(catalog, blocks=tuple(
        updated if block.name == cab.name else block for block in catalog.blocks
    ))
    limitations: list[str] = []
    assert "Colour" not in design.catalog_initial_params(changed, "Cab", limitations=limitations)
    assert not any("catalogue_default Cab.Colour" in message for message in limitations)


def test_non_enum_integer_converter_rejects_instead_of_normalizing() -> None:
    param = ParamSchema("Colour", "integer", minimum=0, maximum=13, default=1)
    with pytest.raises(DossierError, match="Entier natif sans options"):
        design._native_to_display(param, 1)


def _legacy_candidate(dossier: dict[str, object], catalog: Catalog) -> dict[str, object]:
    """Represent a stored v1 result with its historical, unqualified Colour payload."""
    document = _generate(dossier, catalog, _cab_brief())
    document["producerVersion"] = "headrush-design.1"
    cast(dict[str, object], document["dependencies"])["producer"] = content_hash(
        "headrush-design.1"
    )
    candidate = _rows(document, "candidates")[0]
    _params(candidate)["Colour"] = 13.0
    plan = build_plan(cast(dict[str, object], candidate["binding"]), catalog)
    candidate["basePlan"] = {
        "steps": [asdict(step) for step in plan.steps], "errors": plan.errors,
        "warnings": plan.warnings,
    }
    candidate["limitations"] = ["Archive v1 : encodage matériel non qualifié."]
    return document


def test_legacy_artifact_keeps_exact_content_and_can_parent_new_producer(
    dossier: dict[str, object], catalog: Catalog, tmp_path: Path,
) -> None:
    store = ArtifactStore(tmp_path / "artifacts", {"design": design.validate_candidates})
    legacy = _legacy_candidate(dossier, catalog)
    original = store.save("design", legacy)
    old_path = store.root / f"{original['id']}.json"
    old_bytes = old_path.read_bytes()
    current = _generate(dossier, catalog, _cab_brief())
    new = store.save("design", current, parent_id=str(original["id"]))
    assert new["id"] != original["id"] and new["parentId"] == original["id"]
    assert store.load(str(original["id"]))["document"] == legacy
    assert store.load(str(new["id"]))["document"] == current
    assert old_path.read_bytes() == old_bytes
    assert legacy["dependencies"] != current["dependencies"]
    assert "Colour" not in _params(_rows(current, "candidates")[0])


@pytest.mark.parametrize("version", ["headrush-design.0", "headrush-design.3", "other"])
def test_unknown_producer_is_not_admitted_even_with_matching_hash(
    dossier: dict[str, object], catalog: Catalog, version: str,
) -> None:
    document = _generate(dossier, catalog, _cab_brief())
    document["producerVersion"] = version
    cast(dict[str, object], document["dependencies"])["producer"] = content_hash(version)
    assert design.validate_candidates(document)


@pytest.mark.parametrize("version", ["headrush-design.1", "headrush-design.2"])
def test_producer_dependency_must_match_declared_archive_version(
    dossier: dict[str, object], catalog: Catalog, version: str,
) -> None:
    document = _generate(dossier, catalog, _cab_brief())
    document["producerVersion"] = version
    cast(dict[str, object], document["dependencies"])["producer"] = "0" * 64
    assert "dependencies.producer" in str(design.validate_candidates(document))
