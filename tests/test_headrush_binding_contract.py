"""H01/P0: every accepted binding field is supported or rejected before planning."""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path

# The test inputs deliberately include heterogeneous and malformed JSON values.
from typing import Any

import pytest

from fretwise.devices.headrush_core.catalog import Catalog, load_catalog
from fretwise.devices.headrush_core.plan import (
    BINDING_SCHEMA_VERSION,
    PlanError,
    build_plan,
    load_binding,
)
from fretwise.devices.headrush_core.prompt import PromptError, parse_rig_response

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def catalog() -> Catalog:
    return load_catalog(ROOT / "data/devices/headrush-core/catalog/5.1.0.2a63755.json")


@pytest.fixture
def binding(catalog: Catalog) -> dict[str, Any]:
    return {
        "schemaVersion": BINDING_SCHEMA_VERSION,
        "device": {"deviceId": "headrush-core", "appVersion": catalog.app_version},
        "rig": {"name": "#FW - QA - Contract", "programChange": 0},
        "song": {"artist": "QA", "title": "Contract"},
        "tone": {"summary": "Fixture only", "mustHave": [], "avoid": []},
        "confidence": "unknown",
        "sources": ["Synthetic fixture; no audio or hardware qualification."],
        "blocks": [{"module": "Amp", "why": "Test fixture", "params": {"GainA": 42}}],
    }


_EXTRA_FIELDS = [
    ("root", "scenes", [{"id": "solo"}], "scenes"),
    ("root", "hardwareAssign", {}, "hardwareAssign"),
    ("root", "passages", [], "passages"),
    ("root", "unknownOption", False, "unknownOption"),
    ("device", "firmware", "5.2", "device.firmware"),
    ("rig", "scenes", [], "rig.scenes"),
    ("song", "passages", [], "song.passages"),
    ("tone", "preset", "Solo", "tone.preset"),
    ("block", "slot", 9, "blocks[0].slot"),
    ("block", "preset", "Solo", "blocks[0].preset"),
    ("block", "enabled", False, "blocks[0].enabled"),
    ("block", "instanceId", "lead-amp", "blocks[0].instanceId"),
]


@pytest.mark.parametrize("section,key,value,path", _EXTRA_FIELDS)
def test_unknown_intent_cannot_enter_by_paste_plan_or_file(
    catalog: Catalog,
    binding: dict[str, Any],
    tmp_path: Path,
    section: str,
    key: str,
    value: object,
    path: str,
) -> None:
    """The strict boundary also covers CLI and already-stored documents."""
    target = binding if section == "root" else (
        binding["blocks"][0] if section == "block" else binding[section]
    )
    target[key] = value
    before = copy.deepcopy(binding)
    with pytest.raises(PromptError, match=re.escape(path)):
        parse_rig_response(binding, catalog)
    plan = build_plan(binding, catalog)
    assert not plan.is_applicable
    assert path in " ".join(plan.errors)
    assert plan.steps == []
    stored = tmp_path / "binding.json"
    stored.write_text(json.dumps(binding), encoding="utf-8")
    original_bytes = stored.read_bytes()
    with pytest.raises(PlanError, match=re.escape(path)):
        load_binding(stored)
    assert binding == before
    assert stored.read_bytes() == original_bytes


@pytest.mark.parametrize("field,value,path", [
    ("device", [], "device"),
    ("rig", "not an object", "rig"),
    ("song", None, "song"),
    ("tone", False, "tone"),
    ("blocks", "Amp", "blocks"),
    ("blocks", [None], "blocks[0]"),
    ("blocks", [{"module": 4}], "blocks[0].module"),
    ("blocks", [{"module": "Amp", "params": []}], "blocks[0].params"),
    ("blocks", [{"module": "Amp", "params": {"GainA": {}}}], "blocks[0].params"),
    ("rig", {"name": 42}, "rig.name"),
    ("rig", {"name": "#FW - Test", "programChange": True}, "rig.programChange"),
    ("rig", {"name": "#FW - Test", "programChange": 1.5}, "rig.programChange"),
    ("rig", {"name": "#FW - Test", "programChange": 128}, "rig.programChange"),
    ("confidence", "certain", "confidence"),
    ("sources", [12], "sources"),
    ("tone", {"mustHave": "delay"}, "tone.mustHave"),
])
def test_malformed_structure_is_a_domain_refusal_on_every_entrypoint(
    catalog: Catalog,
    binding: dict[str, Any],
    tmp_path: Path,
    field: str,
    value: object,
    path: str,
) -> None:
    binding[field] = value
    with pytest.raises(PromptError, match=re.escape(path)):
        parse_rig_response(binding, catalog)
    plan = build_plan(binding, catalog)
    assert not plan.is_applicable
    assert path in " ".join(plan.errors)
    assert plan.steps == []
    stored = tmp_path / "binding.json"
    stored.write_text(json.dumps(binding), encoding="utf-8")
    with pytest.raises(PlanError, match=re.escape(path)):
        load_binding(stored)


@pytest.mark.parametrize("value", [
    float("nan"), float("inf"), float("-inf"), pytest.param(10**400, id="overflow-integer"),
])
def test_unrepresentable_parameter_is_refused_before_normalization(
    catalog: Catalog, binding: dict[str, Any], value: float | int,
) -> None:
    binding["blocks"][0]["params"]["GainA"] = value
    with pytest.raises(PromptError, match=r"blocks\[0\]\.params\.GainA"):
        parse_rig_response(binding, catalog)
    plan = build_plan(binding, catalog)
    assert not plan.is_applicable
    assert plan.steps == []


@pytest.mark.parametrize("fragment,key", [
    ('"blocks": [{"module": "Amp"}], "blocks": [{"module": "Cab"}]', "blocks"),
    ('"blocks": [{"module": "Amp", "module": "Cab"}]', "module"),
    ('"blocks": [{"module": "Amp", "params": {"GainA": 42, "GainA": 62}}]', "GainA"),
])
def test_duplicate_json_key_is_refused_instead_of_last_value_winning(
    catalog: Catalog, tmp_path: Path, fragment: str, key: str,
) -> None:
    raw = '{"schemaVersion": "' + BINDING_SCHEMA_VERSION + '", ' + fragment + "}"
    with pytest.raises(PromptError, match=key):
        parse_rig_response(raw, catalog, artist="QA", title="Contract")
    stored = tmp_path / "duplicate.json"
    stored.write_text(raw, encoding="utf-8")
    with pytest.raises(PlanError, match=key):
        load_binding(stored)


def test_rejected_plan_does_not_insert_defaults_in_caller_document(catalog: Catalog) -> None:
    document = {
        "device": {},
        "rig": {"name": "User name"},
        "blocks": [{"module": "Module absent from catalog"}],
    }
    before = copy.deepcopy(document)
    with pytest.raises(PromptError):
        parse_rig_response(document, catalog, artist="QA", title="Contract")
    assert document == before


@pytest.mark.parametrize("filename", [
    "_exemple.json", "ac-dc__highway-to-hell.json", "beatles__yesterday.json",
    "imagine-dragon__radioactive.json",
])
def test_existing_bindings_keep_content_and_executable_plan(
    catalog: Catalog, filename: str,
) -> None:
    path = ROOT / "data/devices/headrush-core/rigs" / filename
    original = path.read_bytes()
    document = load_binding(path)
    before = copy.deepcopy(document)
    parsed, _ = parse_rig_response(document, catalog)
    assert parsed == before
    assert build_plan(parsed, catalog).is_applicable
    assert path.read_bytes() == original


@pytest.mark.parametrize("with_blocks", [False, True])
def test_program_change_only_plan_remains_supported(
    catalog: Catalog, tmp_path: Path, with_blocks: bool,
) -> None:
    document: dict[str, Any] = {
        "schemaVersion": BINDING_SCHEMA_VERSION,
        "rig": {"name": "#FW - PC only", "programChange": 127},
    }
    if with_blocks:
        document["blocks"] = []
    path = tmp_path / "pc-only.json"
    path.write_text(json.dumps(document), encoding="utf-8")
    plan = build_plan(load_binding(path), catalog)
    assert plan.is_applicable, plan.errors
    assert plan.placements == []
    assert len(plan.steps) == 1
    assert plan.steps[0].payload == {"loadedProgMIDICC": 127}
    # Importing a proposed rig still requires an actual signal chain.
    with pytest.raises(PromptError, match="blocks"):
        parse_rig_response(document, catalog)
