"""Strict performance intentions, deterministic simulation and offline compilation.

This module never opens a transport. A mapping file is evidence to review, never
its own authority: native compilation requires a separate trusted verifier.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass
from typing import cast

from fretwise.rig_research.resources import ResourceError, content_hash, resolve_resources

PERFORMANCE_SCHEMA_VERSION = "performance.intent.v1"
PLAN_SCHEMA_VERSION = "performance.plan.v1"
PROFILE_SCHEMA_VERSION = "device.performance.profile.v1"
MAX_CONTROLS = 128
MAX_COMMANDS = 256
MAX_ACTIONS = 1024
MAX_NATIVE_OPERATIONS = 4096
MAX_SCENES = 32
MAX_GROUPS = 32


class PerformanceError(ValueError):
    """An intention cannot be simulated or compiled without hidden assumptions."""


def performance_hash(value: object) -> str:
    """Hash complete JSON content, including semantic and observation metadata."""
    try:
        return content_hash(value)
    except (ValueError, TypeError, UnicodeError, RecursionError) as exc:
        raise PerformanceError("Document non représentable en JSON strict") from exc


def _obj(value: object, path: str, fields: str | None = None) -> dict[str, object]:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise PerformanceError(f"{path} doit être un objet à clés texte")
    result = cast(dict[str, object], value)
    if fields is not None and set(result) != set(fields.split()):
        raise PerformanceError(
            f"{path} : champs inconnus ou manquants {sorted(set(result) ^ set(fields.split()))}"
        )
    return result


def _seq(value: object, path: str, maximum: int = MAX_COMMANDS) -> list[object]:
    if not isinstance(value, list) or len(value) > maximum:
        raise PerformanceError(f"{path} doit être une liste bornée à {maximum}")
    return cast(list[object], value)


def _text(value: object, path: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 512:
        raise PerformanceError(f"{path} doit être un texte non vide borné")
    return value


def _id(value: object, path: str) -> str:
    result = _text(value, path)
    if any(
        character not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-"
        for character in result
    ):
        raise PerformanceError(f"{path} : identifiant invalide")
    return result


def _integer(value: object, path: str, low: int = 1, high: int = 14) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise PerformanceError(f"{path} doit être un entier {low}..{high}")
    return value


def _strings(value: object, path: str) -> list[str]:
    result = [_text(item, path) for item in _seq(value, path)]
    if len(result) != len(set(result)):
        raise PerformanceError(f"{path} contient un doublon")
    return result


def _scalar(value: object, path: str) -> object:
    if not isinstance(value, (str, bool, int, float)):
        raise PerformanceError(f"{path} doit être une valeur scalaire connue")
    if isinstance(value, str) and (not value or len(value) > 512):
        raise PerformanceError(f"{path} : texte vide ou trop long")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            finite = math.isfinite(value)
        except OverflowError:
            finite = False
        if not finite:
            raise PerformanceError(f"{path} : nombre non fini")
    return value


def _same(left: object, right: object) -> bool:
    return type(left) is type(right) and left == right


def _sha(value: object, path: str) -> str:
    text = _text(value, path)
    if len(text) != 64 or any(c not in "0123456789abcdef" for c in text):
        raise PerformanceError(f"{path} doit être une empreinte SHA256")
    return text


@dataclass(frozen=True)
class _Control:
    """One addressed control and every declared indirect effect of its values."""

    identifier: str
    owner: str
    kind: str
    values: tuple[object, ...]
    effects: tuple[tuple[object, dict[str, object]], ...]

    def accepts(self, value: object) -> bool:
        return any(_same(value, option) for option in self.values)


@dataclass(frozen=True)
class _Intent:
    """Validated indexes reused by compiler and simulator."""

    document: dict[str, object]
    controls: dict[str, _Control]
    scenes: dict[str, dict[str, object]]
    groups: dict[str, dict[str, object]]
    assignments: dict[str, dict[str, object]]
    passages: dict[str, str]


def _values(
    value: object, path: str, controls: dict[str, _Control], required: set[str]
) -> dict[str, object]:
    values = _obj(value, path)
    if set(values) != required:
        raise PerformanceError(f"{path} doit fixer exactement les contrôles {sorted(required)}")
    for key, current in values.items():
        if key not in controls or not controls[key].accepts(current):
            raise PerformanceError(f"{path}.{key} : valeur inconnue ou hors domaine")
    return values


def _expand(values: dict[str, object], controls: dict[str, _Control]) -> dict[str, object]:
    expanded: dict[str, object] = {}

    def visit(key: str, value: object, stack: tuple[str, ...]) -> None:
        if key in stack:
            raise PerformanceError(f"controls.{key}.effects : cycle de dépendances")
        if key in expanded:
            if not _same(expanded[key], value):
                raise PerformanceError(
                    f"controls.{key} : valeurs directes et indirectes en conflit"
                )
            return
        expanded[key] = value
        for matching, effects in controls[key].effects:
            if _same(matching, value):
                for target, target_value in effects.items():
                    visit(target, target_value, (*stack, key))

    for key, value in values.items():
        visit(key, value, ())
    return expanded


def _named(values: object, path: str, fields: str) -> dict[str, dict[str, object]]:
    result: dict[str, dict[str, object]] = {}
    for index, value in enumerate(_seq(values, path)):
        item = _obj(value, f"{path}[{index}]", fields)
        identifier = _id(item["id"], f"{path}[{index}].id")
        if identifier in result:
            raise PerformanceError(f"{path}[{index}].id dupliqué")
        if "label" in item:
            _text(item["label"], f"{path}[{index}].label")
        result[identifier] = item
    return result


def _parse(document: object) -> _Intent:
    doc = _obj(
        document,
        "intent",
        "schemaVersion id resourceSnapshotHash instances controls layout "
        "initial scenes groups passages assignments",
    )
    if doc["schemaVersion"] != PERFORMANCE_SCHEMA_VERSION:
        raise PerformanceError("schemaVersion non pris en charge")
    _id(doc["id"], "id")
    _sha(doc["resourceSnapshotHash"], "resourceSnapshotHash")
    instances = _named(doc["instances"], "instances", "id module slot assetIds")
    if not instances or len(instances) > 14:
        raise PerformanceError("instances : entre 1 et 14 instances résidentes requises")
    slots: set[int] = set()
    for key, instance in instances.items():
        _text(instance["module"], f"instances.{key}.module")
        slot = _integer(instance["slot"], f"instances.{key}.slot")
        if slot in slots:
            raise PerformanceError(f"instances.{key}.slot déjà occupé")
        slots.add(slot)
        _strings(instance["assetIds"], f"instances.{key}.assetIds")
    scenes = _named(doc["scenes"], "scenes", "id label values keep")
    groups = _named(doc["groups"], "groups", "id label off on")
    if len(scenes) > MAX_SCENES or len(groups) > MAX_GROUPS:
        raise PerformanceError("scenes/groups : budget de simulation dépassé")
    raw_controls = _named(doc["controls"], "controls", "id instanceId kind owner values effects")
    if not raw_controls or len(raw_controls) > MAX_CONTROLS:
        raise PerformanceError("controls : entre 1 et 128 contrôles requis")
    controls: dict[str, _Control] = {}
    for key, control in raw_controls.items():
        instance_id = _id(control["instanceId"], f"controls.{key}.instanceId")
        if instance_id not in instances:
            raise PerformanceError(f"controls.{key}.instanceId introuvable")
        kind = _text(control["kind"], f"controls.{key}.kind")
        if kind not in {"bypass", "parameter", "preset", "selector"}:
            raise PerformanceError(f"controls.{key}.kind non pris en charge")
        owner = _text(control["owner"], f"controls.{key}.owner")
        if owner not in {"fixed", "scenes", *(f"group:{group}" for group in groups)}:
            raise PerformanceError(f"controls.{key}.owner introuvable")
        values = tuple(
            _scalar(v, f"controls.{key}.values")
            for v in _seq(control["values"], f"controls.{key}.values")
        )
        if not values or any(_same(a, b) for i, a in enumerate(values) for b in values[i + 1 :]):
            raise PerformanceError(f"controls.{key}.values vide ou dupliqué")
        if kind == "bypass" and (len(values) != 2 or any(type(v) is not bool for v in values)):
            raise PerformanceError(f"controls.{key}.values doit contenir false et true")
        if kind == "preset" and any(not isinstance(v, str) for v in values):
            raise PerformanceError(f"controls.{key}.values : identités de presets requises")
        effects: list[tuple[object, dict[str, object]]] = []
        for index, raw in enumerate(_seq(control["effects"], f"controls.{key}.effects")):
            effect = _obj(raw, f"controls.{key}.effects[{index}]", "value sets")
            value = _scalar(effect["value"], f"controls.{key}.effects[{index}].value")
            if not any(_same(value, option) for option in values):
                raise PerformanceError(f"controls.{key}.effects : valeur inconnue")
            if any(_same(value, option) for option, _ in effects):
                raise PerformanceError(f"controls.{key}.effects : valeur dupliquée")
            effects.append((value, _obj(effect["sets"], f"controls.{key}.effects[{index}].sets")))
        if kind in {"preset", "selector"} and len(effects) != len(values):
            raise PerformanceError(f"controls.{key}.effects : portée complète requise par valeur")
        controls[key] = _Control(key, owner, kind, values, tuple(effects))
    for key, parsed_control in controls.items():
        for _, sets in parsed_control.effects:
            _values(sets, f"controls.{key}.effects.sets", controls, set(sets))
            if any(controls[target].owner != parsed_control.owner for target in sets):
                raise PerformanceError(f"controls.{key}.effects : conflit de propriétaires")
    for key, parsed_control in controls.items():
        for value in parsed_control.values:
            _expand({key: value}, controls)
    scene_owned = {key for key, control in controls.items() if control.owner == "scenes"}
    if bool(scene_owned) != bool(scenes):
        raise PerformanceError("scenes et propriété scenes doivent correspondre")
    for key, scene in scenes.items():
        _expand(_values(scene["values"], f"scenes.{key}.values", controls, scene_owned), controls)
        keep = _strings(scene["keep"], f"scenes.{key}.keep")
        if set(keep) != set(controls) - scene_owned:
            raise PerformanceError(f"scenes.{key}.keep doit conserver explicitement les autres")
    for key, group in groups.items():
        owned = {k for k, c in controls.items() if c.owner == f"group:{key}"}
        if not owned:
            raise PerformanceError(f"groups.{key} ne possède aucun contrôle")
        for state in ("off", "on"):
            _expand(_values(group[state], f"groups.{key}.{state}", controls, owned), controls)
        if group["off"] == group["on"]:
            raise PerformanceError(f"groups.{key} : états off/on identiques")
    layout = _obj(doc["layout"], "layout", "mode banks buttons reserved")
    _text(layout["mode"], "layout.mode")
    banks = _strings(layout["banks"], "layout.banks")
    buttons = [_integer(v, "layout.buttons", 1, 32) for v in _seq(layout["buttons"], "buttons")]
    if not banks or not buttons or len(set(buttons)) != len(buttons):
        raise PerformanceError("layout : banques et boutons distincts requis")
    occupied: set[tuple[str, int]] = set()
    for value in _seq(layout["reserved"], "layout.reserved"):
        reserved = _obj(value, "layout.reserved[]", "bank button label")
        bank = _text(reserved["bank"], "layout.reserved.bank")
        button = _integer(reserved["button"], "layout.reserved.button", 1, 32)
        _text(reserved["label"], "layout.reserved.label")
        if bank not in banks or button not in buttons or (bank, button) in occupied:
            raise PerformanceError("layout.reserved : position invalide ou en doublon")
        occupied.add((bank, button))
    assignments = _named(
        doc["assignments"], "assignments", "id label bank button gesture targetType targetId state"
    )
    for key, assignment in assignments.items():
        bank = _text(assignment["bank"], f"assignments.{key}.bank")
        button = _integer(assignment["button"], f"assignments.{key}.button", 1, 32)
        if bank not in banks or button not in buttons or (bank, button) in occupied:
            raise PerformanceError(f"assignments.{key} : bouton indisponible ou réservé")
        occupied.add((bank, button))
        kind = _text(assignment["targetType"], f"assignments.{key}.targetType")
        target = _text(assignment["targetId"], f"assignments.{key}.targetId")
        gesture, assignment_state = assignment["gesture"], assignment["state"]
        valid = (
            kind == "scene"
            and target in scenes
            and gesture == "direct"
            and assignment_state is None
            or kind == "group"
            and target in groups
            and (
                gesture == "toggle"
                and assignment_state is None
                or gesture == "direct"
                and isinstance(assignment_state, str)
                and assignment_state in {"off", "on"}
            )
            or kind == "bank"
            and target in banks
            and gesture == "bank"
            and assignment_state is None
        )
        if not valid:
            raise PerformanceError(f"assignments.{key} : commande ou geste non pris en charge")
    initial = _obj(doc["initial"], "initial", "values sceneId bank groupStates")
    initial_values = _values(initial["values"], "initial.values", controls, set(controls))
    _expand(initial_values, controls)
    if initial["bank"] not in banks:
        raise PerformanceError("initial.bank introuvable")
    scene_id = initial["sceneId"]
    if scene_id is not None:
        if not isinstance(scene_id, str) or scene_id not in scenes:
            raise PerformanceError("initial.sceneId introuvable")
        for key, value in _obj(scenes[scene_id]["values"], "scene.values").items():
            if not _same(initial_values[key], value):
                raise PerformanceError("initial.values incompatible avec initial.sceneId")
    elif scenes:
        raise PerformanceError("initial.sceneId doit identifier la scène initiale")
    states = _obj(initial["groupStates"], "initial.groupStates")
    if set(states) != set(groups):
        raise PerformanceError("initial.groupStates doit initialiser tous les groupes")
    for key, initial_state in states.items():
        if not isinstance(initial_state, str) or initial_state not in {"off", "on"}:
            raise PerformanceError(f"initial.groupStates.{key} inconnu")
        for control_id, value in _obj(groups[key][initial_state], "group.values").items():
            if not _same(initial_values[control_id], value):
                raise PerformanceError(f"initial.values incompatible avec groupe {key}")
    passages: dict[str, str] = {}
    for key, passage in _named(doc["passages"], "passages", "id sceneId").items():
        passage_scene = _text(passage["sceneId"], f"passages.{key}.sceneId")
        if passage_scene not in scenes:
            raise PerformanceError(f"passages.{key}.sceneId introuvable")
        passages[key] = passage_scene
    return _Intent(doc, controls, scenes, groups, assignments, passages)


def validate_performance_intent(document: object) -> list[str]:
    """Return strict contract errors, including ownership and indirect conflicts."""
    try:
        _parse(document)
    except PerformanceError as exc:
        return [str(exc)]
    return []


def simulate_performance(
    document: dict[str, object], actions: list[dict[str, object]]
) -> dict[str, object]:
    """Execute explicit scenes/groups/buttons offline with a trace after every gesture."""
    model = _parse(document)
    initial = _obj(model.document["initial"], "initial")
    state = deepcopy(_obj(initial["values"], "initial.values"))
    group_states = deepcopy(_obj(initial["groupStates"], "initial.groupStates"))
    bank = initial["bank"]
    scene: object = initial["sceneId"]
    trace: list[dict[str, object]] = []
    banks = _strings(_obj(model.document["layout"], "layout")["banks"], "layout.banks")
    for index, raw in enumerate(_seq(actions, "actions", MAX_ACTIONS)):
        action = _obj(raw, f"actions[{index}]")
        kind = action.get("kind")
        expected = "kind id state" if kind == "group" else "kind id"
        _obj(action, f"actions[{index}]", expected)
        target = _text(action["id"], f"actions[{index}].id")
        requested = action.get("state")
        if kind == "assignment":
            if target not in model.assignments:
                raise PerformanceError(f"actions[{index}] : assignation inconnue")
            assignment = model.assignments[target]
            if assignment["bank"] != bank:
                raise PerformanceError(f"actions[{index}] : mauvaise banque physique")
            kind, target = assignment["targetType"], str(assignment["targetId"])
            requested = "toggle" if assignment["gesture"] == "toggle" else assignment["state"]
        if kind == "passage":
            if target not in model.passages:
                raise PerformanceError(f"actions[{index}] : passage inconnu")
            kind, target = "scene", model.passages[target]
        if kind == "scene" and target in model.scenes:
            state.update(
                _expand(_obj(model.scenes[target]["values"], "scene.values"), model.controls)
            )
            scene = target
        elif kind == "group" and target in model.groups:
            if requested == "toggle":
                requested = "off" if group_states[target] == "on" else "on"
            if requested not in ("off", "on"):
                raise PerformanceError(f"actions[{index}] : état de groupe inconnu")
            state.update(
                _expand(_obj(model.groups[target][str(requested)], "group.values"), model.controls)
            )
            group_states[target] = requested
        elif kind == "bank" and target in banks:
            bank = target
        else:
            raise PerformanceError(f"actions[{index}] : commande non prise en charge")
        trace.append(
            {
                "action": deepcopy(action),
                "values": deepcopy(state),
                "sceneId": scene,
                "groupStates": deepcopy(group_states),
                "bank": bank,
                "gestureCount": index + 1,
            }
        )
    return {
        "schemaVersion": "performance.simulation.v1",
        "intentHash": performance_hash(document),
        "initial": deepcopy(initial),
        "trace": trace,
        "final": {"values": state, "sceneId": scene, "groupStates": group_states, "bank": bank},
        "hardwareVerified": False,
        "audioVerified": False,
    }


def _commands(model: _Intent) -> list[dict[str, object]]:
    commands: list[dict[str, object]] = []

    def add(identifier: str, kind: str, source: str, payload: object) -> None:
        commands.append(
            {"id": identifier, "kind": kind, "sourcePaths": [source], "payload": deepcopy(payload)}
        )

    for index, instance in enumerate(_seq(model.document["instances"], "instances")):
        obj = _obj(instance, "instance")
        add(f"instance:{obj['id']}", "configure_instance", f"instances[{index}]", obj)
    add("layout", "configure_layout", "layout", model.document["layout"])
    for index, (identifier, scene) in enumerate(model.scenes.items()):
        add(
            f"scene:{identifier}",
            "define_scene",
            f"scenes[{index}]",
            {
                **scene,
                "values": _expand(_obj(scene["values"], "scene.values"), model.controls),
            },
        )
    for index, (identifier, group) in enumerate(model.groups.items()):
        for state in ("off", "on"):
            add(
                f"group:{identifier}:{state}",
                "define_group_state",
                f"groups[{index}].{state}",
                {
                    "id": identifier,
                    "label": group["label"],
                    "state": state,
                    "values": _expand(_obj(group[state], "group.values"), model.controls),
                },
            )
    for index, (identifier, assignment) in enumerate(model.assignments.items()):
        add(f"assignment:{identifier}", "assign", f"assignments[{index}]", assignment)
    add("initial", "set_initial", "initial", model.document["initial"])
    if len(commands) > MAX_COMMANDS:
        raise PerformanceError(f"commands : budget de {MAX_COMMANDS} commandes dépassé")
    return commands


def _preview(model: _Intent) -> dict[str, object]:
    rows = [
        {
            "sceneId": key,
            "label": scene["label"],
            "values": deepcopy(scene["values"]),
            "keep": deepcopy(scene["keep"]),
        }
        for key, scene in model.scenes.items()
    ]
    transitions: list[dict[str, object]] = []
    for source, before in model.scenes.items():
        for target, after in model.scenes.items():
            assignments = [
                a
                for a in model.assignments.values()
                if a["targetType"] == "scene" and a["targetId"] == target
            ]
            before_values, after_values = (
                _obj(before["values"], "values"),
                _obj(after["values"], "values"),
            )
            transitions.append(
                {
                    "from": source,
                    "to": target,
                    "changedControls": [
                        k for k in after_values if not _same(before_values[k], after_values[k])
                    ],
                    "directAssignments": [a["id"] for a in assignments],
                    "gesturesInTargetBank": 1 if assignments else None,
                    "bankChangeGestures": "depends_on_current_bank",
                    "audioVerified": False,
                }
            )
    return {
        "sceneMatrix": rows,
        "assignments": deepcopy(model.document["assignments"]),
        "transitions": transitions,
        "initial": deepcopy(model.document["initial"]),
        "passages": deepcopy(model.document["passages"]),
        "controls": deepcopy(model.document["controls"]),
    }


def _operation(value: object, path: str, *, compiled: bool = False) -> dict[str, object]:
    fields = "path property value scope readback"
    operation = _obj(value, path, f"id commandId {fields}" if compiled else fields)
    address = _text(operation["path"], f"{path}.path")
    if (
        address != "/Evil/Engine/FootSwitch"
        and not address.startswith("/Evil/Engine/Patch/")
        or any(segment in {"", ".", ".."} for segment in address.split("/")[1:])
        or any(c in address for c in "\\\\%?#")
        or any(ord(c) < 32 for c in address)
    ):
        raise PerformanceError(f"{path}.path hors racines de rig autorisées")
    _id(operation["property"], f"{path}.property")
    _scalar(operation["value"], f"{path}.value")
    if operation["scope"] != "rig":
        raise PerformanceError(f"{path}.scope : réglage global/transitoire refusé")
    readback = _obj(operation["readback"], f"{path}.readback", "path property value")
    if any(not _same(readback[key], operation[key]) for key in ("path", "property", "value")):
        raise PerformanceError(f"{path}.readback incompatible avec l'écriture")
    if compiled:
        _id(operation["id"], f"{path}.id")
        _text(operation["commandId"], f"{path}.commandId")
    return operation


def _native(
    model: _Intent,
    commands: list[dict[str, object]],
    profile: dict[str, object],
    observed: dict[str, object],
    verifier: Callable[[dict[str, object]], bool] | None,
) -> tuple[list[dict[str, object]], dict[str, object], str]:
    p = _obj(
        profile,
        "profile",
        "schemaVersion id environment intentHash resourceSnapshotHash "
        "deviceId contractHash mode banks buttons reserved capabilities evidenceIds mappings",
    )
    if p["schemaVersion"] != PROFILE_SCHEMA_VERSION:
        raise PerformanceError("profile.schemaVersion non pris en charge")
    _id(p["id"], "profile.id")
    _text(p["deviceId"], "profile.deviceId")
    _sha(p["contractHash"], "profile.contractHash")
    if p["environment"] not in ("fixture", "hardware"):
        raise PerformanceError("profile.environment doit être fixture ou hardware")
    if p["intentHash"] != performance_hash(model.document):
        raise PerformanceError("profile.intentHash périmé : intention modifiée")
    if p["resourceSnapshotHash"] != model.document["resourceSnapshotHash"]:
        raise PerformanceError("profile.resourceSnapshotHash périmé")
    if not _strings(p["evidenceIds"], "profile.evidenceIds"):
        raise PerformanceError("profile.evidenceIds : preuves de qualification absentes")
    layout = _obj(model.document["layout"], "layout")
    for key in ("mode", "banks", "buttons", "reserved"):
        if p[key] != layout[key]:
            raise PerformanceError(f"profile.{key} incompatible avec le layout demandé")
    capabilities = set(_strings(p["capabilities"], "profile.capabilities"))
    needed = {control.kind for control in model.controls.values()}
    needed.update(str(assignment["gesture"]) for assignment in model.assignments.values())
    if not needed <= capabilities:
        raise PerformanceError(f"profile.capabilities absentes : {sorted(needed - capabilities)}")
    rig = _obj(observed.get("rig"), "observed.rig", "id name")
    _text(rig["id"], "observed.rig.id")
    if not _text(rig["name"], "observed.rig.name").startswith("#FW - "):
        raise PerformanceError("observed.rig.name : rig de test #FW requis")
    if observed.get("dialogOpen") is not False:
        raise PerformanceError("observed.dialogOpen doit être false")
    properties = _obj(observed.get("properties"), "observed.properties")
    for path, values in properties.items():
        _obj(values, f"observed.properties.{path}")
    mappings = _seq(p["mappings"], "profile.mappings")
    by_id: dict[str, list[object]] = {}
    for mapping in mappings:
        m = _obj(mapping, "profile.mappings[]", "commandId operations")
        command_id = _text(m["commandId"], "mapping.commandId")
        if command_id in by_id:
            raise PerformanceError("profile.mappings.commandId dupliqué")
        operations = _seq(m["operations"], "mapping.operations")
        if not operations:
            raise PerformanceError(f"mapping {command_id} vide : commande non compilée")
        by_id[command_id] = operations
    if set(by_id) != {str(command["id"]) for command in commands}:
        raise PerformanceError("profile.mappings doit couvrir exactement toutes les commandes")
    expected = deepcopy(observed)
    expected_props = _obj(expected["properties"], "expected.properties")
    compiled: list[dict[str, object]] = []
    for command in commands:
        for raw in by_id[str(command["id"])]:
            operation = _operation(raw, "nativeOperation")
            path, prop = str(operation["path"]), str(operation["property"])
            if path not in expected_props or prop not in _obj(expected_props[path], "properties"):
                raise PerformanceError(
                    "nativeOperation : valeur précédente absente de la sauvegarde"
                )
            _obj(expected_props[path], "properties")[prop] = operation["value"]
            compiled.append(
                {
                    "id": f"op-{len(compiled) + 1:04d}",
                    "commandId": command["id"],
                    **deepcopy(operation),
                }
            )
            if len(compiled) > MAX_NATIVE_OPERATIONS:
                raise PerformanceError("nativeOperations : budget dépassé")
    try:
        trusted = verifier is not None and verifier(deepcopy(profile)) is True
    except Exception as exc:
        raise PerformanceError("Qualification indépendante indisponible") from exc
    if not trusted:
        raise PerformanceError(
            "Qualification indépendante absente : un mapping déclaré "
            "ne constitue pas une preuve matérielle"
        )
    return compiled, expected, str(p["environment"])


def compile_performance(
    document: dict[str, object],
    *,
    profile: dict[str, object] | None = None,
    observed_state: dict[str, object] | None = None,
    resources: dict[str, object] | None = None,
    qualification_verifier: Callable[[dict[str, object]], bool] | None = None,
) -> dict[str, object]:
    """Compile every intention semantically; native mapping stays independently gated.

    ``qualification_verifier`` belongs to trusted integration code, never to an
    imported file. Fixture verification only permits the fake execution harness.
    This function proves neither physical persistence nor acoustic behavior.
    """
    model = _parse(document)
    commands = _commands(model)
    errors: list[str] = []
    if resources is None:
        errors.append("Inventaire de ressources absent : résolution matérielle non vérifiée")
    elif performance_hash(resources) != document["resourceSnapshotHash"]:
        errors.append("Empreinte de ressources périmée : nouvel inventaire requis")
    else:
        instances = [_obj(raw, "instance") for raw in _seq(document["instances"], "instances")]
        try:
            resolution = resolve_resources(
                resources,
                model_ids=[f"model:{item['module']}" for item in instances],
                preset_ids=[
                    str(value)
                    for control in model.controls.values()
                    if control.kind == "preset"
                    for value in control.values
                ],
                asset_ids=[
                    asset
                    for item in instances
                    for asset in _strings(item["assetIds"], "instance.assetIds")
                ],
            )
            if not resolution["ready"]:
                errors.append(f"Ressources non résolues : {resolution}")
        except ResourceError as exc:
            errors.append(str(exc))
        if profile is not None and not errors:
            device = _obj(resources.get("device"), "resources.device")
            if profile.get("deviceId") != device.get("id") or profile.get(
                "contractHash"
            ) != resources.get("catalogHash"):
                errors.append("Profil incompatible avec l'appareil ou le contrat de ressources")
    native: list[dict[str, object]] = []
    expected: dict[str, object] | None = None
    native_compilation = "unqualified"
    if profile is None or observed_state is None:
        errors.append("Profil natif qualifié et observation complète requis")
    elif not errors:
        try:
            native, expected, native_compilation = _native(
                model,
                commands,
                profile,
                observed_state,
                qualification_verifier,
            )
        except PerformanceError as exc:
            errors.append(str(exc))
    result: dict[str, object] = {
        "schemaVersion": PLAN_SCHEMA_VERSION,
        "intentHash": performance_hash(document),
        "resourceSnapshotHash": document["resourceSnapshotHash"],
        "profileHash": performance_hash(profile) if profile is not None else None,
        "observedStateHash": performance_hash(observed_state)
        if observed_state is not None
        else None,
        "commands": commands,
        "nativeOperations": native,
        "nativeErrors": errors,
        "nativeExpectedState": expected,
        "nativeCompilation": native_compilation,
        "nativeReady": native_compilation == "hardware" and not errors,
        "hardwareVerified": False,
        "audioVerified": False,
        "preview": _preview(model),
    }
    result["token"] = performance_hash(result)
    return result


def validate_performance_plan(document: object) -> list[str]:
    """Validate a sealed offline plan; its checksum is not hardware authorization.

    Reconstruct semantic payloads to apply the intention contract again. Execution
    must additionally compare the complete fresh observation and derive expected
    state from that observation before invoking any transport.
    """
    try:
        _validate_plan(document)
    except PerformanceError as exc:
        return [str(exc)]
    return []


def _validate_plan(document: object) -> None:
    plan = _obj(
        document,
        "plan",
        "schemaVersion intentHash resourceSnapshotHash profileHash "
        "observedStateHash commands nativeOperations nativeErrors nativeExpectedState "
        "nativeCompilation nativeReady hardwareVerified audioVerified preview token",
    )
    if plan["schemaVersion"] != PLAN_SCHEMA_VERSION:
        raise PerformanceError("plan.schemaVersion non pris en charge")
    for field in ("intentHash", "resourceSnapshotHash", "token"):
        _sha(plan[field], f"plan.{field}")
    for field in ("profileHash", "observedStateHash"):
        if plan[field] is not None:
            _sha(plan[field], f"plan.{field}")
    if plan["token"] != performance_hash({k: v for k, v in plan.items() if k != "token"}):
        raise PerformanceError("plan.token : contenu modifié après compilation")
    if plan["hardwareVerified"] is not False or plan["audioVerified"] is not False:
        raise PerformanceError("plan : la compilation ne constitue pas une preuve matérielle/audio")
    preview = _obj(
        plan["preview"],
        "plan.preview",
        "sceneMatrix assignments transitions initial passages controls",
    )
    commands = _seq(plan["commands"], "plan.commands")
    instances: list[object] = []
    scenes: list[object] = []
    groups: dict[str, dict[str, object]] = {}
    assignments: list[object] = []
    layout: object = None
    initial: object = None
    command_ids: list[str] = []
    for raw in commands:
        command = _obj(raw, "plan.commands[]", "id kind sourcePaths payload")
        command_id = _text(command["id"], "plan.commands.id")
        if command_id in command_ids:
            raise PerformanceError("plan.commands.id dupliqué")
        command_ids.append(command_id)
        _strings(command["sourcePaths"], "plan.commands.sourcePaths")
        kind = _text(command["kind"], "plan.commands.kind")
        payload = command["payload"]
        if kind == "configure_instance":
            instances.append(payload)
        elif kind == "configure_layout":
            if layout is not None:
                raise PerformanceError("plan : layout dupliqué")
            layout = payload
        elif kind == "define_scene":
            scenes.append(payload)
        elif kind == "define_group_state":
            group = _obj(payload, "plan.group", "id label state values")
            group_id = _id(group["id"], "plan.group.id")
            state = _text(group["state"], "plan.group.state")
            if state not in {"off", "on"}:
                raise PerformanceError("plan.group.state inconnu")
            entry = groups.setdefault(group_id, {"id": group_id, "label": group["label"]})
            if state in entry or entry["label"] != group["label"]:
                raise PerformanceError("plan.group dupliqué ou incohérent")
            entry[state] = group["values"]
        elif kind == "assign":
            assignments.append(payload)
        elif kind == "set_initial":
            if initial is not None:
                raise PerformanceError("plan : initial dupliqué")
            initial = payload
        else:
            raise PerformanceError("plan.commands.kind inconnu")
    model = _parse(
        {
            "schemaVersion": PERFORMANCE_SCHEMA_VERSION,
            "id": "plan-check",
            "resourceSnapshotHash": plan["resourceSnapshotHash"],
            "instances": instances,
            "controls": preview["controls"],
            "layout": layout,
            "initial": initial,
            "scenes": scenes,
            "groups": list(groups.values()),
            "passages": preview["passages"],
            "assignments": assignments,
        }
    )
    if performance_hash(_commands(model)) != performance_hash(commands):
        raise PerformanceError("plan.commands : ordre, source ou contenu incohérent")
    if performance_hash(_preview(model)) != performance_hash(preview):
        raise PerformanceError("plan.preview incompatible avec les commandes")
    native_errors = _strings(plan["nativeErrors"], "plan.nativeErrors")
    compilation = plan["nativeCompilation"]
    if compilation not in ("unqualified", "fixture", "hardware"):
        raise PerformanceError("plan.nativeCompilation inconnu")
    if plan["nativeReady"] is not (compilation == "hardware"):
        raise PerformanceError("plan.nativeReady incompatible avec la qualification")
    operations = _seq(plan["nativeOperations"], "plan.nativeOperations", MAX_NATIVE_OPERATIONS)
    if compilation == "unqualified":
        if operations or plan["nativeExpectedState"] is not None or not native_errors:
            raise PerformanceError("plan non qualifié ne peut contenir d'opérations natives")
        return
    if native_errors or not operations or plan["profileHash"] is None:
        raise PerformanceError("plan natif incomplet ou en erreur")
    if plan["observedStateHash"] is None:
        raise PerformanceError("plan natif sans empreinte de l'observation")
    expected = _obj(plan["nativeExpectedState"], "plan.nativeExpectedState")
    properties = _obj(expected.get("properties"), "plan.nativeExpectedState.properties")
    rig = _obj(expected.get("rig"), "plan.nativeExpectedState.rig", "id name")
    _text(rig["id"], "plan.nativeExpectedState.rig.id")
    if not _text(rig["name"], "plan.nativeExpectedState.rig.name").startswith("#FW - "):
        raise PerformanceError("plan natif : rig de test requis")
    if expected.get("dialogOpen") is not False:
        raise PerformanceError("plan natif : dialogue ouvert")
    mapped: set[str] = set()
    final_values: dict[tuple[str, str], object] = {}
    previous_command_index = -1
    for index, raw in enumerate(operations):
        op = _operation(raw, f"plan.nativeOperations[{index}]", compiled=True)
        command_id = str(op["commandId"])
        if op["id"] != f"op-{index + 1:04d}" or command_id not in command_ids:
            raise PerformanceError("plan.nativeOperations : identifiant ou commande incohérent")
        command_index = command_ids.index(command_id)
        if command_index < previous_command_index:
            raise PerformanceError("plan.nativeOperations : ordre sémantique perdu")
        previous_command_index = command_index
        mapped.add(command_id)
        final_values[str(op["path"]), str(op["property"])] = op["value"]
    if mapped != set(command_ids):
        raise PerformanceError("plan.nativeOperations : commande sans mapping")
    for (path, prop), value in final_values.items():
        actual = _obj(properties.get(path), f"expected.properties.{path}")
        if prop not in actual or not _same(actual[prop], value):
            raise PerformanceError("plan.nativeExpectedState incompatible avec les opérations")
