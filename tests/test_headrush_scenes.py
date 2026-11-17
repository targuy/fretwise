"""Named scenes, from the binding the LLM returns down to the verified write.

The property names and mode values are the ones two real writes corroborate:
the ``FW QA OFF``/``FW QA ON`` pair of 14 October 2026 and the SCENE 6 recall of
19 October (see ``docs/headrush_http_api.md``).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from fretwise.devices.headrush_core.binding_contract import (
    BINDING_SCHEMA_VERSION,
    MAX_SCENES,
    validate_binding_document,
)
from fretwise.devices.headrush_core.catalog import Catalog, parse_blocks
from fretwise.devices.headrush_core.chain import Placement
from fretwise.devices.headrush_core.plan import build_plan
from fretwise.devices.headrush_core.prompt import PromptError, build_rig_prompt, parse_rig_response
from fretwise.devices.headrush_core.pusher import (
    WRITE_ENV_VAR,
    WriteRefused,
    apply_plan,
    plan_token,
)
from fretwise.devices.headrush_core.scene_ownership import neutral_assignment
from fretwise.devices.headrush_core.scenes import (
    CHAIN_SLOTS,
    FOOTSWITCH_PATH,
    MAX_LABEL,
    MODE_OFF,
    MODE_ON,
    MODE_SCENE,
    SceneWrite,
    compile_scenes,
    derived_properties,
    unused_assignment_errors,
)

_MODULE_TYPES = ["Empty Slot", "Gate", "Anxiety OD V2", "Amp", "Cab", "BBD Delay", "AIR Reverb"]

_PATCH: dict[str, Any] = {
    f"/Evil/Engine/Patch/{name}": {
        "meta": {
            "properties": {
                "On": {"type": "boolean", "x-options": {"default": True}},
                "Level": {
                    "type": "number", "minimum": 0.0, "maximum": 100.0,
                    "x-options": {"default": 0.5, "format": "%.0f %%", "grid": 1.0},
                },
            }
        },
        "value": {"On": True, "Level": 0.5},
    }
    for name in ("Gate", "Anxiety_OD_V2", "Amp", "Cab", "BBD_Delay", "AIR_Reverb")
}


def _catalog() -> Catalog:
    return Catalog(
        schema_version="fretwise.device.catalog.headrush-core.v1",
        app_version="5.2.0.2a405ee",
        device_name="HeadRush Core_3570",
        product="HV01",
        module_types=tuple(_MODULE_TYPES),
        categories=("Utility", "Overdrive", "Amp", "Cab", "Delay", "Reverb"),
        blocks=parse_blocks(_PATCH),
        category_blocks={
            "Utility": ("Gate",), "Overdrive": ("Anxiety OD V2",), "Amp": ("Amp",),
            "Cab": ("Cab",), "Delay": ("BBD Delay",), "Reverb": ("AIR Reverb",),
        },
    )


def _binding(*scenes: dict[str, Any], modules: tuple[str, ...] = (
    "Gate", "Anxiety OD V2", "Amp", "Cab", "BBD Delay", "AIR Reverb",
)) -> dict[str, Any]:
    document: dict[str, Any] = {
        "schemaVersion": BINDING_SCHEMA_VERSION,
        "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
        "rig": {"name": "#FW - test", "programChange": None},
        "blocks": [{"module": module, "params": {"On": True}} for module in modules],
    }
    if scenes:
        document["scenes"] = list(scenes)
        # Fixtures state their initial sound explicitly instead of relying on
        # a catalogue default, which the device would not write automatically.
        initially_off = scenes[0].get("off", [])
        for block in document["blocks"]:
            block["params"]["On"] = block["module"] not in initially_off
    return document


#: Chain the fixture's modules land on: head is frozen, the tail keeps its order.
def _placements() -> list[Placement]:
    plan = build_plan(_binding(), _catalog())
    assert plan.errors == []
    return plan.placements


def _unused_footswitch() -> dict[str, Any]:
    """Return the native state of ten free assignments, as observed on hardware."""
    values: dict[str, Any] = {}
    for index in range(1, 11):
        values.update(neutral_assignment(index))
        values.update(
            {
                f"ModeNew{index}": 0,
                f"Module{index}": "Unassigned",
                f"Operation{index}": "",
                f"UserFootSwitchText{index}": "",
                f"FootSwitchText{index}": "",
                f"FootSwitchColour{index}": -1,
                f"SceneNumberOfStates{index}": 1,
                f"SceneState{index}": 0,
            }
        )
        for slot in range(1, CHAIN_SLOTS + 1):
            values[f"Scene{index}_{slot}_Mode"] = 0
            values[f"State2Scene{index}_{slot}_Mode"] = 0
            values[f"Scene{index}_{slot}_Effect"] = "Empty Slot"
    return values


class WriteTransport:
    """Fake device that applies PUTs and derives what the real one derives."""

    def __init__(self, footswitch: dict[str, Any] | None = None) -> None:
        self.writes: list[tuple[str, dict[str, Any]]] = []
        self.calls: list[tuple[str, str, list[Any]]] = []
        self._values: dict[str, dict[str, Any]] = {
            "/Evil/API/Rigs": {
                "product": "HV01", "loadedID": "guid", "loadedName": "#FW - test",
                "loadedProgMIDICC": -1, "availableProgMIDICC": list(range(128)),
            },
            "/Evil/API/Blocks": {"ModuleTypes": list(_MODULE_TYPES)},
            "/Evil/API/RigSaveDialog": {"displayDialog": False},
            "/Evil/Engine/Patch/Chain": {f"ModuleType{n}": 0 for n in range(1, 15)},
            "/Evil/Engine/CPUMeter": {"CPUTimeSmoothed": 0.3},
            FOOTSWITCH_PATH: dict(footswitch or _unused_footswitch()),
        }
        for path, node in _PATCH.items():
            self._values[path] = dict(node["value"])

    def subtree(self, path: str) -> dict[str, Any]:
        return {k: v for k, v in _PATCH.items() if k.startswith(path)}

    def meta(self, path: str) -> dict[str, Any]:
        if path == FOOTSWITCH_PATH:
            types = {bool: "boolean", int: "integer", str: "string"}
            return {"properties": {
                key: {"type": types[type(value)]}
                for index in range(1, 11)
                for key, value in neutral_assignment(index).items()
            }}
        return dict((_PATCH.get(path) or {}).get("meta") or {})

    def properties(self, path: str) -> dict[str, Any]:
        return dict(self._values.get(path, {}))

    def query(self, path: str, method: str, arguments: list[Any]) -> Any:
        self.calls.append((path, method, arguments))
        return None

    def set_properties(self, path: str, values: dict[str, Any]) -> None:
        self.writes.append((path, dict(values)))
        self._values.setdefault(path, {}).update(values)
        if path != FOOTSWITCH_PATH:
            return
        # The device copies the user label into the displayed one and gives the
        # footswitch a real colour; nothing asks it to.
        for key, value in values.items():
            if key.startswith("UserFootSwitchText"):
                index = key.removeprefix("UserFootSwitchText")
                self._values[path][f"FootSwitchText{index}"] = value
                self._values[path][f"FootSwitchColour{index}"] = 1

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        self.calls.append((path, method, arguments))
        if method == "setModuleTypeInternal":
            slot, type_id = arguments
            self._values["/Evil/Engine/Patch/Chain"][f"ModuleType{int(slot) + 1}"] = type_id
        return True


@pytest.fixture
def writable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(WRITE_ENV_VAR, "1")


def _applied_plan(document: dict[str, Any], transport: WriteTransport) -> Any:
    catalog = _catalog()
    plan = build_plan(document, catalog)
    assert plan.errors == [], plan.errors
    return apply_plan(
        plan, catalog, transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0,
    )


# --- contract ---------------------------------------------------------------


def test_binding_v2_accepts_named_scenes() -> None:
    document = _binding(
        {"name": "Couplet", "why": "base", "off": ["BBD Delay"]},
        {"name": "Solo", "why": "ressortir", "on": ["BBD Delay"]},
    )

    assert validate_binding_document(document) == []


def test_binding_v1_refuses_scenes_rather_than_dropping_them() -> None:
    document = _binding({"name": "Couplet", "on": ["BBD Delay"]})
    document["schemaVersion"] = "fretwise.device.binding.v1"

    errors = validate_binding_document(document)

    assert errors == [
        "scenes : champ non pris en charge par fretwise.device.binding.v1 ; "
        "aucune opération ne peut être compilée pour ce champ"
    ]


@pytest.mark.parametrize(
    "scene",
    [
        {"name": "", "on": ["Amp"]},
        {"name": "Solo", "on": "BBD Delay"},
        {"name": "Solo", "on": [""]},
        {"name": "Solo", "why": 3, "on": ["Amp"]},
        {"name": "Solo", "on": ["Amp"], "colour": 2},
        {"name": "Solo", "on": ["Amp"], "preset": "Dense"},
    ],
)
def test_binding_refuses_a_malformed_scene(scene: dict[str, Any]) -> None:
    assert validate_binding_document(_binding(scene)) != []


def test_binding_refuses_more_scenes_than_the_device_has_assignments() -> None:
    scenes = [{"name": f"S{n}", "on": ["Amp"]} for n in range(MAX_SCENES + 1)]

    errors = validate_binding_document(_binding(*scenes))

    assert errors == [
        f"scenes : au plus {MAX_SCENES} scènes, une par assignation de l'appareil"
    ]


# --- compilation ------------------------------------------------------------


def test_compile_scenes_maps_modules_to_their_own_slots() -> None:
    placements = _placements()

    writes, errors, _ = compile_scenes(
        [{"name": "Solo", "on": ["BBD Delay"], "off": ["Anxiety OD V2"]}], placements
    )

    assert errors == []
    slot_of = {p.module: p.slot for p in placements}
    assert writes[0].targets == {
        slot_of["BBD Delay"]: MODE_ON,
        slot_of["Anxiety OD V2"]: MODE_OFF,
    }


def test_compiled_scene_writes_every_slot_mode_including_no_change() -> None:
    writes, _, _ = compile_scenes([{"name": "Solo", "on": ["BBD Delay"]}], _placements())

    body = writes[0].properties
    assert body["ModeNew1"] == MODE_SCENE
    assert body["UserFootSwitchText1"] == "Solo"
    modes = {k: v for k, v in body.items() if k.startswith("Scene1_")}
    assert len(modes) == CHAIN_SLOTS
    assert sorted(modes.values()) == [0] * (CHAIN_SLOTS - 1) + [MODE_ON]


def test_scene_index_maps_to_bank_button_and_recall_cc() -> None:
    scenes = [{"name": f"S{n}", "on": ["Amp"]} for n in range(1, 8)]

    writes, errors, warnings = compile_scenes(scenes, _placements())

    assert errors == []
    assert [(w.index, w.bank, w.button, w.recall_cc) for w in writes] == [
        (1, "A", 1, 21), (2, "A", 2, 22), (3, "A", 3, 23), (4, "A", 4, 24),
        (5, "A", 5, 25), (6, "B", 1, 26), (7, "B", 2, 27),
    ]
    assert any("banque B" in note for note in warnings)


def test_compile_scenes_refuses_a_module_absent_from_the_rig() -> None:
    _, errors, _ = compile_scenes([{"name": "Solo", "on": ["Tape Echo"]}], _placements())

    assert any("n'est pas un bloc de ce rig" in error for error in errors)


def test_compile_scenes_refuses_a_module_both_on_and_off() -> None:
    _, errors, _ = compile_scenes(
        [{"name": "Solo", "on": ["BBD Delay"], "off": ["BBD Delay"]}], _placements()
    )

    assert any("à la fois actif et inactif" in error for error in errors)


def test_compile_scenes_refuses_a_scene_that_changes_nothing() -> None:
    _, errors, _ = compile_scenes([{"name": "Vide", "on": [], "off": []}], _placements())

    assert any("ne change rien" in error for error in errors)


def test_compile_scenes_refuses_a_duplicated_name() -> None:
    _, errors, _ = compile_scenes(
        [{"name": "Solo", "on": ["Amp"]}, {"name": "solo", "off": ["Amp"]}], _placements()
    )

    assert any("déjà utilisé" in error for error in errors)


def test_compile_scenes_refuses_an_unreadable_label() -> None:
    _, errors, _ = compile_scenes(
        [{"name": "x" * (MAX_LABEL + 1), "on": ["Amp"]}], _placements()
    )

    assert any("dépasse" in error for error in errors)


def test_compile_scenes_refuses_when_a_return_would_leave_a_residue() -> None:
    """Verse → solo → verse requires total explicit states for owned bypasses."""
    writes, errors, warnings = compile_scenes(
        [
            {"name": "Couplet", "off": ["Anxiety OD V2"]},
            {"name": "Solo", "on": ["Anxiety OD V2", "BBD Delay"]},
        ],
        _placements(),
    )

    assert len(writes) == 2
    residue = [note for note in errors if "ne dit rien de" in note]
    assert len(residue) == 1
    assert "'Couplet'" in residue[0] and "BBD Delay" in residue[0]
    assert not any("ne dit rien de" in note for note in warnings)


def test_compile_scenes_accepts_when_every_scene_covers_the_same_slots() -> None:
    _, errors, warnings = compile_scenes(
        [
            {"name": "Couplet", "off": ["Anxiety OD V2", "BBD Delay"]},
            {"name": "Solo", "on": ["Anxiety OD V2", "BBD Delay"]},
        ],
        _placements(),
    )

    assert errors == []
    assert [note for note in warnings if "ne dit rien de" in note] == []


# --- plan -------------------------------------------------------------------


def test_plan_writes_scenes_after_the_chain_and_the_parameters() -> None:
    document = _binding(
        {"name": "Couplet", "off": ["BBD Delay"]},
        {"name": "Solo", "on": ["BBD Delay"]},
    )

    plan = build_plan(document, _catalog())

    assert plan.errors == []
    kinds = [step.kind for step in plan.steps]
    assert kinds.count("scene") == 2
    assert kinds.index("scene") > max(
        i for i, kind in enumerate(kinds) if kind in {"method", "put"}
    )
    assert [step.path for step in plan.steps if step.kind == "scene"] == [FOOTSWITCH_PATH] * 2


def test_plan_renders_scenes_for_review_by_module_name() -> None:
    document = _binding({"name": "Solo", "on": ["BBD Delay"], "off": ["Gate"]})

    rendered = build_plan(document, _catalog()).render()

    assert "Scènes au pied :" in rendered
    assert "'Solo'" in rendered and "ON BBD Delay" in rendered and "OFF Gate" in rendered
    assert "CC21" in rendered
    assert "hypothèse Stomp" in rendered and "accès physique non qualifié" in rendered
    assert "Hybrid" in rendered and "trois boutons centraux" in rendered


def test_plan_refuses_scenes_naming_a_block_outside_the_chain() -> None:
    document = _binding({"name": "Solo", "on": ["AIR Reverb"]}, modules=("Amp", "Cab"))

    plan = build_plan(document, _catalog())

    assert any("n'est pas un bloc de ce rig" in error for error in plan.errors)
    assert not plan.is_applicable


def test_plan_without_scenes_keeps_the_previous_shape() -> None:
    plan = build_plan(_binding(), _catalog())

    assert plan.scenes == []
    assert all(step.kind != "scene" for step in plan.steps)


# --- write ------------------------------------------------------------------


def test_apply_writes_each_scene_as_one_grouped_put(writable: None) -> None:
    document = _binding(
        {"name": "Couplet", "off": ["BBD Delay"]},
        {"name": "Solo", "on": ["BBD Delay"]},
    )
    transport = WriteTransport()

    report = _applied_plan(document, transport)

    scene_writes = [values for path, values in transport.writes if path == FOOTSWITCH_PATH]
    assert len(scene_writes) == 2
    assert scene_writes[0]["ModeNew1"] == MODE_SCENE
    assert scene_writes[0]["UserFootSwitchText1"] == "Couplet"
    assert scene_writes[1]["UserFootSwitchText2"] == "Solo"
    assert report.mismatches == [] and report.ok


def test_apply_reports_the_label_and_colour_the_device_derives(writable: None) -> None:
    """The derived properties are observed, never required to match an expectation."""
    transport = WriteTransport()

    report = _applied_plan(_binding({"name": "Solo", "on": ["BBD Delay"]}), transport)

    assert report.ok
    line = next(entry for entry in report.verified if "scène 1" in entry)
    assert "affiché 'Solo'" in line and "couleur 1" in line
    written = [v for p, v in transport.writes if p == FOOTSWITCH_PATH][0]
    assert not any(key.startswith("FootSwitchText") for key in written)
    assert not any(key.startswith("FootSwitchColour") for key in written)


def test_derived_properties_cover_the_label_colour_and_slot_effects() -> None:
    derived = derived_properties(3)

    assert "FootSwitchText3" in derived
    assert "FootSwitchColour3" in derived
    assert "Scene3_6_Effect" in derived
    assert "Scene3_6_Mode" not in derived
    assert "UserFootSwitchText3" not in derived


def test_apply_refuses_to_overwrite_a_footswitch_already_in_use(writable: None) -> None:
    occupied = _unused_footswitch()
    occupied.update({"ModeNew1": 0, "Module1": "C2 Chorus", "Operation1": "On"})
    transport = WriteTransport(footswitch=occupied)
    catalog = _catalog()
    plan = build_plan(_binding({"name": "Solo", "on": ["BBD Delay"]}), catalog)

    with pytest.raises(WriteRefused, match="déjà occupé"):
        apply_plan(
            plan, catalog, transport, dry_run=False, confirm=True,
            confirm_token=plan_token(plan), settle_s=0.0,
        )

    assert all(path != FOOTSWITCH_PATH for path, _ in transport.writes)


def test_apply_refuses_when_a_two_state_scene_already_exists(writable: None) -> None:
    occupied = _unused_footswitch()
    occupied["SceneNumberOfStates1"] = 2
    transport = WriteTransport(footswitch=occupied)
    catalog = _catalog()
    plan = build_plan(_binding({"name": "Solo", "on": ["BBD Delay"]}), catalog)

    with pytest.raises(WriteRefused, match="deux états"):
        apply_plan(
            plan, catalog, transport, dry_run=False, confirm=True,
            confirm_token=plan_token(plan), settle_s=0.0,
        )


def test_apply_rewrites_its_own_scene_without_calling_it_an_overwrite(writable: None) -> None:
    document = _binding({"name": "Solo", "on": ["BBD Delay"]})
    first = WriteTransport()
    _applied_plan(document, first)

    second = WriteTransport(footswitch=first.properties(FOOTSWITCH_PATH))
    report = _applied_plan(document, second)

    assert report.ok and report.mismatches == []


def test_apply_reports_a_scene_the_device_did_not_keep(writable: None) -> None:
    catalog = _catalog()
    plan = build_plan(_binding({"name": "Solo", "on": ["BBD Delay"]}), catalog)
    slot = next(p.slot for p in plan.placements if p.module == "BBD Delay")
    reverted = f"Scene1_{slot}_Mode"

    class Stubborn(WriteTransport):
        def set_properties(self, path: str, values: dict[str, Any]) -> None:
            super().set_properties(path, values)
            if path == FOOTSWITCH_PATH:
                self._values[path][reverted] = 0

    transport = Stubborn()

    report = apply_plan(
        plan, catalog, transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0, save=True,
    )

    assert any(reverted in line for line in report.mismatches)
    assert not report.ok and not report.saved


def test_dry_run_describes_the_scenes_without_writing(writable: None) -> None:
    catalog = _catalog()
    plan = build_plan(_binding({"name": "Solo", "on": ["BBD Delay"]}), catalog)
    transport = WriteTransport()

    report = apply_plan(plan, catalog, transport, dry_run=True)

    assert transport.writes == []
    assert any("Solo" in line for line in report.applied)


def test_unused_assignment_errors_accepts_a_free_footswitch() -> None:
    assert unused_assignment_errors(4, _unused_footswitch()) == []


def test_scene_write_properties_are_stable_for_a_known_payload() -> None:
    write = SceneWrite(index=7, label="FW QA OFF", targets={3: MODE_OFF})

    body = write.properties

    assert body["ModeNew7"] == 2
    assert body["Scene7_3_Mode"] == 2
    assert body["UserFootSwitchText7"] == "FW QA OFF"
    assert write.bank == "B" and write.button == 2 and write.recall_cc == 27


# --- prompt -----------------------------------------------------------------


def test_prompt_asks_for_scenes_and_states_the_return_rule() -> None:
    text = build_rig_prompt("Muse", "Hysteria", _catalog())

    assert "### Scènes au pied" in text
    assert '"scenes"' in text
    assert "apparaître dans toutes les autres" in text
    assert "variations" in text and "No Change" in text
    assert "omission ou contradiction fait rejeter" in text


def test_prompt_lists_what_scenes_do_not_compile() -> None:
    text = build_rig_prompt("Muse", "Hysteria", _catalog())

    for absent in ("rappel de preset par scène", "second état", "momentané"):
        assert absent in text


def test_ingested_response_with_scenes_is_accepted() -> None:
    response = json.dumps(
        _binding(
            {"name": "Couplet", "why": "ADAPTATION : son de base", "off": ["BBD Delay"]},
            {"name": "Solo", "why": "À TESTER : niveau à comparer", "on": ["BBD Delay"]},
        )
    )

    binding, _ = parse_rig_response(response, _catalog(), artist="Muse", title="Hysteria")

    assert [scene["name"] for scene in binding["scenes"]] == ["Couplet", "Solo"]


def test_ingested_response_naming_an_absent_block_is_refused() -> None:
    document = _binding({"name": "Solo", "on": ["Tape Echo"]})

    with pytest.raises(PromptError, match="n'est pas un bloc de ce rig"):
        parse_rig_response(json.dumps(document), _catalog(), artist="Muse", title="Hysteria")


def test_ingested_response_keeps_the_scene_order_it_declared(tmp_path: Path) -> None:
    document = _binding(
        {"name": "A", "on": ["Gate"], "off": ["BBD Delay", "AIR Reverb"]},
        {"name": "B", "on": ["BBD Delay"], "off": ["Gate", "AIR Reverb"]},
        {"name": "C", "on": ["AIR Reverb"], "off": ["Gate", "BBD Delay"]},
    )
    path = tmp_path / "rig.json"
    path.write_text(json.dumps(document), encoding="utf-8")

    plan = build_plan(json.loads(path.read_text(encoding="utf-8")), _catalog())

    assert [scene.label for scene in plan.scenes] == ["A", "B", "C"]
    assert [scene.index for scene in plan.scenes] == [1, 2, 3]


def test_scene_recall_restores_owned_controls_in_any_order() -> None:
    """Software H02/H03: owned states converge; unrelated manual state persists."""
    placements = _placements()
    writes, errors, _ = compile_scenes(
        [
            {"name": "Couplet", "off": ["Anxiety OD V2", "BBD Delay"]},
            {"name": "Refrain", "on": ["Anxiety OD V2"], "off": ["BBD Delay"]},
            {"name": "Solo", "on": ["Anxiety OD V2", "BBD Delay"]},
        ],
        placements,
    )
    assert errors == []
    slots = {placement.module: placement.slot for placement in placements}
    untouched = slots["AIR Reverb"]
    for order in ((0, 2, 0), (2,), (1, 0), (0, 0), (2, 1, 2)):
        state = {placement.slot: False for placement in placements}
        state[untouched] = True  # A control no scene owns stays untouched.
        for index in order:
            for slot, mode in writes[index].targets.items():
                state[slot] = mode == MODE_ON
        expected = writes[order[-1]].targets
        assert {slot: state[slot] for slot in expected} == {
            slot: mode == MODE_ON for slot, mode in expected.items()
        }
        assert state[untouched] is True


def test_plan_refuses_scene_coverage_omission_without_silent_completion() -> None:
    document = _binding(
        {"name": "Couplet", "off": ["Anxiety OD V2"]},
        {"name": "Solo", "on": ["Anxiety OD V2", "BBD Delay"]},
    )
    before = json.dumps(document, sort_keys=True)

    plan = build_plan(document, _catalog())

    assert not plan.is_applicable
    assert any("ne dit rien de BBD Delay" in error for error in plan.errors)
    assert json.dumps(document, sort_keys=True) == before


@pytest.mark.parametrize("initial", [None, True])
def test_plan_refuses_missing_or_conflicting_initial_scene_state(initial: bool | None) -> None:
    document = _binding({"name": "Couplet", "off": ["BBD Delay"]})
    delay = next(block for block in document["blocks"] if block["module"] == "BBD Delay")
    if initial is None:
        del delay["params"]["On"]
    else:
        delay["params"]["On"] = initial

    plan = build_plan(document, _catalog())

    assert not plan.is_applicable
    assert any("BBD Delay.params.On" in error for error in plan.errors)


def test_compile_refuses_unknown_initial_state_without_using_catalog_defaults() -> None:
    _, errors, _ = compile_scenes(
        [{"name": "Couplet", "off": ["BBD Delay"]}], _placements(), initial_states={}
    )

    assert any("état initial booléen explicite requis" in error for error in errors)


def test_compile_accepts_initial_state_matching_first_scene() -> None:
    _, errors, _ = compile_scenes(
        [{"name": "Couplet", "off": ["BBD Delay"]}],
        _placements(),
        initial_states={"BBD Delay": False},
    )

    assert errors == []


def test_prompt_declares_stomp_assumption_and_audio_qualification_limits() -> None:
    text = build_rig_prompt("Artist", "Song", _catalog())

    assert "exact assignation/banque/bouton reste **non qualifié**" in text
    assert "trois boutons centraux" in text and "**Hybrid**" in text
    assert "ne promets aucune transition sans coupure" in text
    assert "donc sans couper" not in text
