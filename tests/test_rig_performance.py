"""Performance contracts and H01-H09/H18 semantics; no hardware proof is claimed."""

from copy import deepcopy
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import BlockSchema, Catalog, ParamSchema
from fretwise.rig_research.performance import (
    PerformanceError,
    compile_performance,
    performance_hash,
    simulate_performance,
    validate_performance_intent,
    validate_performance_plan,
)
from fretwise.rig_research.resources import resources_from_catalog


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _l(value: object) -> list[object]:
    return cast(list[object], value)


def _set(document: object, path: tuple[str | int, ...], value: object) -> None:
    for key in path[:-1]:
        document = _l(document)[key] if isinstance(key, int) else _d(document)[key]
    if isinstance(path[-1], int):
        _l(document)[path[-1]] = value
    else:
        _d(document)[path[-1]] = value


def _resources() -> dict[str, object]:
    names = ("Drive", "Delay", "Boost", "Chorus")
    catalog = Catalog(
        schema_version="fretwise.device.catalog.headrush-core.v1",
        app_version="fixture",
        device_name="Core",
        product="HeadRush Core",
        module_types=("None", *names),
        categories=("FX",),
        blocks=tuple(
            BlockSchema(name, f"/Evil/Engine/Patch/{name}", (ParamSchema("On", "boolean"),))
            for name in names
        ),
        category_blocks={"FX": names},
    )
    return resources_from_catalog(catalog)


def _intent() -> dict[str, object]:
    names = ("Drive", "Delay", "Boost", "Chorus")
    ids = tuple(name.lower() for name in names)
    scene_values = {
        "verse": {"drive": False, "delay": False, "boost": False},
        "refrain": {"drive": True, "delay": False, "boost": False},
        "solo": {"drive": True, "delay": True, "boost": True},
    }
    return {
        "schemaVersion": "performance.intent.v1",
        "id": "fixture",
        "resourceSnapshotHash": performance_hash(_resources()),
        "instances": [
            {"id": key, "module": name, "slot": index + 1, "assetIds": []}
            for index, (key, name) in enumerate(zip(ids, names))
        ],
        "controls": [
            {
                "id": key,
                "instanceId": key,
                "kind": "bypass",
                "owner": "group:modulation" if key == "chorus" else "scenes",
                "values": [False, True],
                "effects": [],
            }
            for key in ids
        ],
        "layout": {
            "mode": "Stomp",
            "banks": ["A", "B"],
            "buttons": [1, 2, 3, 4, 5],
            "reserved": [{"bank": "A", "button": 5, "label": "Utility"}],
        },
        "initial": {
            "values": dict.fromkeys(ids, False),
            "sceneId": "verse",
            "bank": "A",
            "groupStates": {"modulation": "off"},
        },
        "scenes": [
            {"id": key, "label": key.title(), "values": values, "keep": ["chorus"]}
            for key, values in scene_values.items()
        ],
        "groups": [
            {
                "id": "modulation",
                "label": "Chorus",
                "off": {"chorus": False},
                "on": {"chorus": True},
            }
        ],
        "passages": [{"id": "verse-repeat", "sceneId": "verse"}],
        "assignments": [
            {
                "id": f"button-{index + 1}",
                "label": scene.title(),
                "bank": "A",
                "button": index + 1,
                "gesture": "direct",
                "targetType": "scene",
                "targetId": scene,
                "state": None,
            }
            for index, scene in enumerate(scene_values)
        ]
        + [
            {
                "id": "chorus-button",
                "label": "Chorus",
                "bank": "A",
                "button": 4,
                "gesture": "toggle",
                "targetType": "group",
                "targetId": "modulation",
                "state": None,
            }
        ],
    }


def _native_fixture(intent: dict[str, object]) -> tuple[dict[str, object], dict[str, object]]:
    """Synthetic private register per semantic command; never a HeadRush mapping."""
    commands = _l(compile_performance(intent)["commands"])
    path = "/Evil/Engine/FootSwitch"
    mappings = []
    props = {}
    for index, raw in enumerate(commands):
        prop = f"Fixture{index}"
        props[prop] = False
        target = {"path": path, "property": prop, "value": True}
        mappings.append(
            {
                "commandId": _d(raw)["id"],
                "operations": [
                    {
                        **target,
                        "scope": "rig",
                        "readback": target,
                    }
                ],
            }
        )
    resources = _resources()
    profile = {
        "schemaVersion": "device.performance.profile.v1",
        "id": "synthetic-only",
        "environment": "fixture",
        "intentHash": performance_hash(intent),
        "resourceSnapshotHash": intent["resourceSnapshotHash"],
        "deviceId": _d(resources["device"])["id"],
        "contractHash": resources["catalogHash"],
        **_d(intent["layout"]),
        "capabilities": ["bypass", "direct", "toggle"],
        "evidenceIds": ["fixture:test_rig_performance"],
        "mappings": mappings,
    }
    observed = {
        "rig": {"id": "fixture-guid", "name": "#FW - Synthetic"},
        "dialogOpen": False,
        "properties": {path: props},
        "assets": {"unrelated": "hash-a"},
        "presets": {"same-name": {"Gain": 0.5}},
    }
    return profile, observed


def _fixture_plan(intent: dict[str, object] | None = None) -> dict[str, object]:
    intent = intent or _intent()
    profile, observed = _native_fixture(intent)
    return compile_performance(
        intent,
        resources=_resources(),
        profile=profile,
        observed_state=observed,
        qualification_verifier=lambda _: True,
    )


def test_h02_h03_scene_return_restores_all_controls_without_changing_input() -> None:
    intent = _intent()
    before = deepcopy(intent)
    result = simulate_performance(
        intent,
        [
            {"kind": "scene", "id": "solo"},
            {"kind": "scene", "id": "verse"},
            {"kind": "scene", "id": "solo"},
            {"kind": "passage", "id": "verse-repeat"},
        ],
    )
    assert _d(result["final"])["values"] == _d(intent["initial"])["values"]
    assert len(_l(result["trace"])) == 4
    assert result["hardwareVerified"] is result["audioVerified"] is False
    assert intent == before


def test_h04_manual_group_survives_scene_and_explicit_off_restores_target() -> None:
    result = simulate_performance(
        _intent(),
        [
            {"kind": "assignment", "id": "chorus-button"},
            {"kind": "assignment", "id": "button-3"},
            {"kind": "assignment", "id": "button-1"},
            {"kind": "assignment", "id": "chorus-button"},
        ],
    )
    trace = [_d(entry) for entry in _l(result["trace"])]
    assert [_d(entry["values"])["chorus"] for entry in trace] == [True, True, True, False]
    assert _d(trace[2]["values"]) == {
        "drive": False,
        "delay": False,
        "boost": False,
        "chorus": True,
    }


def test_h05_group_controls_can_use_opposite_bypass_values() -> None:
    intent = _intent()
    _set(intent, ("controls", 2, "owner"), "group:modulation")
    for scene in _l(intent["scenes"]):
        del _d(_d(scene)["values"])["boost"]
        _l(_d(scene)["keep"]).append("boost")
    _set(intent, ("initial", "values", "boost"), True)
    _set(intent, ("groups", 0, "off"), {"chorus": False, "boost": True})
    _set(intent, ("groups", 0, "on"), {"chorus": True, "boost": False})
    result = simulate_performance(intent, [{"kind": "group", "id": "modulation", "state": "on"}])
    assert _d(_d(result["final"])["values"])["boost"] is False


@pytest.mark.parametrize(
    ("path", "value", "error"),
    [
        (("unknown",), True, "intent"),
        (("scenes", 0, "hardwareAssign"), [], "scenes"),
        (("controls", 0, "nativePath"), "invented", "controls"),
        (("initial", "values", "delay"), "false", "delay"),
        (("initial", "values", "delay"), 0, "delay"),
        (("scenes", 0, "keep"), [], "keep"),
        (("groups", 0, "off"), {}, "off"),
        (("assignments", 0, "button"), 5, "réservé"),
        (("assignments", 0, "gesture"), "momentary", "geste"),
        (("assignments", 0, "gesture"), "expression", "geste"),
        (("instances", 1, "slot"), 1, "occupé"),
        (("instances", 0, "slot"), True, "entier"),
        (("instances", 0, "slot"), 15, "entier"),
        (("controls", 1, "id"), "drive", "dupliqué"),
        (("controls", 0, "values"), [False, True, True], "dupliqué"),
        (("controls", 0, "values"), [float("nan")], "fini"),
        (("passages", 0, "sceneId"), "absent", "introuvable"),
    ],
)
def test_h01_h06_h07_h08_contract_refuses_unsupported_or_ambiguous_intent(
    path: tuple[str | int, ...],
    value: object,
    error: str,
) -> None:
    intent = _intent()
    _set(intent, path, value)
    before = deepcopy(intent)
    assert error in validate_performance_intent(intent)[0]
    with pytest.raises(PerformanceError, match=error):
        compile_performance(intent)
    assert repr(intent) == repr(before)


@pytest.mark.parametrize(
    "effects",
    [
        [{"value": True, "sets": {"chorus": True}}],
        [{"value": True, "sets": {"drive": True}}],
        [{"value": True, "sets": {"absent": True}}],
    ],
)
def test_h06_indirect_writes_cannot_cross_owners_cycle_or_reference_unknown(
    effects: list[dict[str, object]],
) -> None:
    intent = _intent()
    _set(intent, ("controls", 0, "effects"), effects)
    assert validate_performance_intent(intent)


def test_h06_later_invalid_indirect_target_is_refused_without_keyerror() -> None:
    intent = _intent()
    _set(intent, ("controls", 0, "effects"), [{"value": True, "sets": {"delay": True}}])
    _set(intent, ("controls", 1, "effects"), [{"value": True, "sets": {"absent": True}}])
    assert "absent" in validate_performance_intent(intent)[0]


def test_h06_preset_effects_require_complete_scope_and_reject_conflicting_scene() -> None:
    intent = _intent()
    _set(intent, ("controls", 0, "kind"), "preset")
    _set(intent, ("controls", 0, "values"), ["preset:clean", "preset:drive"])
    assert "portée complète" in validate_performance_intent(intent)[0]
    _set(
        intent,
        ("controls", 0, "effects"),
        [
            {"value": "preset:clean", "sets": {"delay": False}},
            {"value": "preset:drive", "sets": {"delay": True}},
        ],
    )
    _set(intent, ("initial", "values", "drive"), "preset:clean")
    for scene in _l(intent["scenes"]):
        _d(_d(scene)["values"])["drive"] = (
            "preset:clean" if _d(scene)["id"] == "verse" else "preset:drive"
        )
    assert "conflit" in validate_performance_intent(intent)[0]
    _set(intent, ("scenes", 1, "values", "delay"), True)
    assert validate_performance_intent(intent) == []
    assert (
        _d(
            _d(simulate_performance(intent, [{"kind": "scene", "id": "refrain"}])["final"])[
                "values"
            ]
        )["delay"]
        is True
    )


def test_h08_physical_assignment_requires_current_bank() -> None:
    with pytest.raises(PerformanceError, match="banque"):
        simulate_performance(
            _intent(), [{"kind": "bank", "id": "B"}, {"kind": "assignment", "id": "button-1"}]
        )


def test_pedals_only_intent_has_no_scene_invention() -> None:
    intent = _intent()
    for control in _l(intent["controls"]):
        _d(control)["owner"] = "group:modulation"
    for state in ("off", "on"):
        _set(
            intent,
            ("groups", 0, state),
            dict.fromkeys(("drive", "delay", "boost", "chorus"), state == "on"),
        )
    intent["scenes"], intent["passages"] = [], []
    _d(intent["initial"])["sceneId"] = None
    intent["assignments"] = [_l(intent["assignments"])[-1]]
    assert validate_performance_intent(intent) == []
    assert _d(compile_performance(intent)["preview"])["sceneMatrix"] == []


def test_h09_missing_resources_never_promote_semantic_plan_to_native() -> None:
    plan = compile_performance(_intent())
    assert validate_performance_plan(plan) == []
    assert plan["nativeReady"] is False
    assert plan["nativeOperations"] == []
    assert "Inventaire" in str(plan["nativeErrors"])
    assert len(_l(_d(plan["preview"])["transitions"])) == 9


def test_fixture_compilation_has_traceable_complete_state_without_hardware_claim() -> None:
    plan = _fixture_plan()
    assert plan["nativeErrors"] == []
    assert validate_performance_plan(plan) == []
    assert plan["nativeCompilation"] == "fixture"
    assert plan["nativeReady"] is plan["hardwareVerified"] is plan["audioVerified"] is False
    assert len(_l(plan["nativeOperations"])) == len(_l(plan["commands"]))
    assert _d(plan["nativeExpectedState"])["assets"] == {"unrelated": "hash-a"}


def test_mapping_file_cannot_qualify_itself() -> None:
    intent = _intent()
    profile, observed = _native_fixture(intent)
    plan = compile_performance(
        intent, resources=_resources(), profile=profile, observed_state=observed
    )
    assert "Qualification indépendante" in str(plan["nativeErrors"])
    assert plan["nativeOperations"] == []


@pytest.mark.parametrize(
    "path",
    [
        "/Evil/API/Rigs",
        "/Evil/Engine/Patch/../Global",
        "/Evil/Engine/Patch/%2e%2e/Global",
        "/Evil/Engine/Patch/",
    ],
)
def test_mapping_cannot_write_loading_global_or_ambiguous_path(path: str) -> None:
    intent = _intent()
    profile, observed = _native_fixture(intent)
    _set(profile, ("mappings", 0, "operations", 0, "path"), path)
    plan = compile_performance(
        intent,
        resources=_resources(),
        profile=profile,
        observed_state=observed,
        qualification_verifier=lambda _: True,
    )
    assert plan["nativeOperations"] == []
    assert "racines" in str(plan["nativeErrors"])


def test_h10_h17_full_hash_changes_for_preset_contents_and_button_assignment() -> None:
    intent = _intent()
    profile, observed = _native_fixture(intent)
    first = _fixture_plan(intent)
    _set(observed, ("presets", "same-name", "Gain"), 0.9)
    second = compile_performance(
        intent,
        resources=_resources(),
        profile=profile,
        observed_state=observed,
        qualification_verifier=lambda _: True,
    )
    assert first["observedStateHash"] != second["observedStateHash"]
    assert first["token"] != second["token"]
    _set(intent, ("assignments", 0, "label"), "Changed")
    third = compile_performance(
        intent,
        resources=_resources(),
        profile=profile,
        observed_state=observed,
        qualification_verifier=lambda _: True,
    )
    assert third["intentHash"] != first["intentHash"]
    assert "intention modifiée" in str(third["nativeErrors"])


@pytest.mark.parametrize("field", ["nativeReady", "hardwareVerified", "audioVerified", "extra"])
def test_plan_refuses_forged_flags_even_after_resealing(field: str) -> None:
    plan = _fixture_plan()
    plan[field] = True
    plan["token"] = performance_hash({key: value for key, value in plan.items() if key != "token"})
    assert validate_performance_plan(plan)


def test_plan_detects_changed_semantics_and_missing_operation_even_after_resealing() -> None:
    plan = _fixture_plan()
    _l(plan["nativeOperations"]).pop()
    plan["token"] = performance_hash({key: value for key, value in plan.items() if key != "token"})
    assert "commande sans mapping" in validate_performance_plan(plan)[0]
    plan = _fixture_plan()
    _set(plan, ("preview", "initial", "values", "drive"), True)
    plan["token"] = performance_hash({key: value for key, value in plan.items() if key != "token"})
    assert "preview" in validate_performance_plan(plan)[0]


@pytest.mark.parametrize("kind", ["model", "asset", "hash"])
def test_resource_dependencies_are_bound_and_must_resolve(kind: str) -> None:
    intent = _intent()
    if kind == "model":
        _set(intent, ("instances", 0, "module"), "Unknown")
    elif kind == "asset":
        _set(intent, ("instances", 0, "assetIds"), ["ir:missing"])
    else:
        intent["resourceSnapshotHash"] = "0" * 64
    plan = compile_performance(intent, resources=_resources())
    assert "Ressources" in str(plan["nativeErrors"]) or "périmée" in str(plan["nativeErrors"])
    assert plan["nativeOperations"] == []


@pytest.mark.parametrize("value", [{1: "not-a-json-key"}, ("tuple",), float("nan"), 10**400])
def test_observation_hash_rejects_non_json_or_non_finite_content(value: object) -> None:
    with pytest.raises(PerformanceError):
        performance_hash({"opaque": value})


def test_qualification_callback_failure_preserves_semantic_preview_with_explicit_refusal() -> None:
    intent = _intent()
    profile, observed = _native_fixture(intent)

    def unavailable(_: dict[str, object]) -> bool:
        raise RuntimeError("fixture unavailable")

    plan = compile_performance(
        intent,
        resources=_resources(),
        profile=profile,
        observed_state=observed,
        qualification_verifier=unavailable,
    )
    assert plan["nativeOperations"] == []
    assert "indisponible" in str(plan["nativeErrors"])
    assert validate_performance_plan(plan) == []
