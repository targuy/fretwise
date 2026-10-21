"""Explicit musical briefs, comparable candidates and offline performance plans."""

from __future__ import annotations

import re
from copy import deepcopy
from dataclasses import asdict
from typing import cast

from fretwise.devices.headrush_core.binding_contract import (
    BINDING_SCHEMA_VERSION,
    validate_binding_document,
)
from fretwise.devices.headrush_core.catalog import Catalog, ParamSchema
from fretwise.devices.headrush_core.params import ParamError, device_value, to_display
from fretwise.devices.headrush_core.plan import Plan, build_plan
from fretwise.rig_research.dossier import DossierError, validate_dossier
from fretwise.rig_research.evidence import empty_evidence
from fretwise.rig_research.history import content_hash, object_fields, text_value
from fretwise.rig_research.performance import (
    compile_performance,
    simulate_performance,
    validate_performance_intent,
    validate_performance_plan,
)
from fretwise.rig_research.resources import resolve_resources, validate_resources_document

PRODUCER_VERSION = "headrush-design.3"
_READABLE_PRODUCER_VERSIONS = ("headrush-design.1", "headrush-design.2", PRODUCER_VERSION)
ROLES = ("core", "drive", "level", "delay", "reverb", "modulation", "other")


def _rows(value: object, path: str, limit: int = 100) -> list[dict[str, object]]:
    if (
        not isinstance(value, list)
        or len(value) > limit
        or any(not isinstance(row, dict) for row in value)
    ):
        raise DossierError(f"{path} : liste d'objets attendue, maximum {limit}")
    return cast(list[dict[str, object]], value)


def _ids(value: object, path: str) -> list[str]:
    if not isinstance(value, list) or len(value) > 100:
        raise DossierError(f"{path} : liste d'identifiants requise")
    result = [text_value(item, path, 100) for item in value]
    if len(result) != len(set(result)):
        raise DossierError(f"{path} : identifiants répétés")
    return result


def validate_brief(document: object) -> list[str]:
    """Reject unspecified arrangement decisions, unsupported options and lost intent."""
    try:
        doc = object_fields(document, "schemaVersion mode player blocks passages", "brief")
        if doc["schemaVersion"] != "tone.brief.v1" or doc["mode"] not in (
            "passages",
            "pedals",
            "mixed",
        ):
            raise DossierError("Version ou mode de conception inconnu")
        player = object_fields(
            doc["player"], "guitar pickups monitoring maxGestures allowBankChange", "player"
        )
        for key in ("guitar", "pickups", "monitoring"):
            text_value(player[key], f"player.{key}", 500)
        if (
            type(player["maxGestures"]) is not int
            or not 1 <= player["maxGestures"] <= 10
            or type(player["allowBankChange"]) is not bool
        ):
            raise DossierError("Contraintes de gestes invalides")
        blocks = _rows(doc["blocks"], "blocks", 14)
        if not blocks:
            raise DossierError("Choisir au moins un bloc")
        block_ids = []
        modules = []
        for index, value in enumerate(blocks):
            row = object_fields(
                value, "id module role params assetIds presetId optional", f"blocks[{index}]"
            )
            block_ids.append(text_value(row["id"], "block.id", 100))
            modules.append(text_value(row["module"], "block.module", 100))
            if row["role"] not in ROLES or type(row["optional"]) is not bool:
                raise DossierError("Rôle de bloc ou priorité invalide")
            if not isinstance(row["params"], dict):
                raise DossierError("block.params doit être un objet")
            content_hash(row["params"])
            for key, param_value in row["params"].items():
                text_value(key, "block.params.key", 100)
                if type(param_value) not in {bool, int, float, str}:
                    raise DossierError(f"block.params.{key} : valeur scalaire requise")
            _ids(row["assetIds"], "block.assetIds")
            if row["presetId"] is not None:
                text_value(row["presetId"], "block.presetId", 100)
        if len(block_ids) != len(set(block_ids)) or len(modules) != len(set(modules)):
            raise DossierError("Identités ou instances de module dupliquées")
        passages = _rows(doc["passages"], "passages", 60)
        if not passages:
            raise DossierError("Au moins un passage/intention requis")
        passage_ids = []
        for index, value in enumerate(passages):
            row = object_fields(
                value,
                "id label writtenMeasure occurrence referenceTimecode "
                "enables claimIds intent gainCharacter levelRole listeningCriterion",
                f"passages[{index}]",
            )
            passage_ids.append(text_value(row["id"], "passage.id", 100))
            for key in ("label", "intent", "listeningCriterion"):
                text_value(row[key], f"passage.{key}")
            if row["writtenMeasure"] is not None and (
                type(row["writtenMeasure"]) is not int or row["writtenMeasure"] < 1
            ):
                raise DossierError("writtenMeasure doit être une mesure écrite positive")
            if row["occurrence"] is not None and (
                type(row["occurrence"]) is not int or row["occurrence"] < 1
            ):
                raise DossierError("occurrence doit être un entier positif déclaré par le musicien")
            timecode = row["referenceTimecode"]
            if timecode is not None and (
                not isinstance(timecode, str)
                or re.fullmatch(r"(?:[0-9]{2}:)?[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,3})?", timecode)
                is None
            ):
                raise DossierError("referenceTimecode : MM:SS[.mmm] ou HH:MM:SS[.mmm] requis")
            if not set(_ids(row["enables"], "passage.enables")) <= set(block_ids):
                raise DossierError("Passage référence un bloc absent")
            _ids(row["claimIds"], "passage.claimIds")
            if row["gainCharacter"] not in ("unchanged", "clean", "crunch", "distorted", "fuzz"):
                raise DossierError("gainCharacter invalide")
            if row["levelRole"] not in ("base", "foreground", "accent"):
                raise DossierError("levelRole invalide")
        if len(passage_ids) != len(set(passage_ids)):
            raise DossierError("Passages dupliqués")
    except (DossierError, ValueError, TypeError) as exc:
        return [str(exc)]
    return []


def catalog_initial_params(
    catalog: Catalog, module: str, *, limitations: list[str] | None = None,
) -> dict[str, object]:
    """Return convertible defaults, recording excluded integer defaults when requested.

    Native integers without enumeration labels cannot use the normalized numeric
    binding contract. They remain unknown, not initialized. Candidate generation
    always supplies ``limitations`` to retain this exclusion in its review.
    """
    block = catalog.block(module)
    if block is None:
        raise DossierError(f"Module inconnu : {module}")
    result: dict[str, object] = {}
    for param in block.params:
        if not param.is_writable_safely or param.default is None:
            continue
        if param.type == "integer" and not param.options:
            if limitations is not None:
                limitations.append(
                    f"catalogue_default {module}.{param.name} : défaut natif "
                    f"{param.default!r} exclu ; entier sans options non représentable. "
                    "Initialisation impossible, état natif inconnu ; aucune normalisation."
                )
            continue
        value: object = param.default
        try:
            if param.options and type(value) is int:
                if not 0 <= value < len(param.options):
                    continue
                label = param.options[value]
                value = label if label and param.options.count(label) == 1 else value
            elif param.type != "boolean" and not param.options:
                if type(value) not in (int, float):
                    continue
                value = to_display(param, float(cast(int | float, value)))
            device_value(param, value)
        except (ParamError, ValueError, OverflowError, ZeroDivisionError):
            continue
        result[param.name] = value
    return result


def brief_template(
    dossier: dict[str, object],
    catalog: Catalog,
    binding: dict[str, object] | None = None,
) -> dict[str, object]:
    """Build an editable proposal; section labels alone never select a sound."""
    validate_dossier(dossier)
    context = cast(dict[str, object], dossier["context"])
    if cast(dict[str, object], context["readiness"])["status"] != "context_available":
        raise DossierError("Choisir piste, version et partie dans le dossier musical")
    modules = [
        module
        for module in ("Gate", "Amp", "Cab", "BBD Delay", "Eleven Reverb")
        if catalog.block(module) is not None and catalog.module_type_id(module) is not None
    ]
    entries: list[dict[str, object]] = (
        cast(list[dict[str, object]], binding["blocks"])
        if binding
        else [
            {
                "module": name,
                "params": {
                    key: value
                    for key, value in catalog_initial_params(catalog, name).items()
                    if key != "On"
                },
            }
            for name in modules
        ]
    )
    blocks: list[dict[str, object]] = []
    for index, entry in enumerate(entries):
        module = str(entry["module"])
        # Roles are editable proposals; they do not attest the original artist's gear.
        role = (
            "delay"
            if "delay" in module.lower()
            else "reverb"
            if "reverb" in module.lower()
            else "core"
        )
        blocks.append(
            {
                "id": f"block-{index + 1}",
                "module": module,
                "role": role,
                "params": deepcopy(entry["params"]),
                "assetIds": [],
                "presetId": None,
                "optional": False,
            }
        )
    sections = cast(list[dict[str, object]], context["sections"])
    selected_sections: list[dict[str, object]] = sections[:60] or [
        {"label": "Morceau entier", "writtenMeasure": None}
    ]
    passages = [
        {
            "id": f"passage-{index + 1}",
            "label": str(section["label"]),
            "writtenMeasure": section["writtenMeasure"],
            "occurrence": None,
            "referenceTimecode": None,
            "enables": [
                b["id"]
                for b in blocks
                if cast(dict[str, object], b["params"]).get("On", True) is not False
            ],
            "claimIds": [],
            "intent": "Son de base proposé, à réviser",
            "gainCharacter": "unchanged",
            "levelRole": "base",
            "listeningCriterion": "Vérifier intelligibilité, niveau et espace à l'écoute",
        }
        for index, section in enumerate(selected_sections)
    ]
    if len(sections) > 60:
        raise DossierError(
            "Plus de 60 sections : sélectionner explicitement une partie plus courte"
        )
    return {
        "schemaVersion": "tone.brief.v1",
        "mode": "passages",
        "player": {
            "guitar": "À préciser",
            "pickups": "À préciser",
            "monitoring": "À préciser",
            "maxGestures": 1,
            "allowBankChange": False,
        },
        "blocks": blocks,
        "passages": passages,
    }


def _binding(
    blocks: list[dict[str, object]],
    catalog: Catalog,
    name: str,
    resources: dict[str, object],
    initial_enables: set[str],
) -> tuple[dict[str, object], list[str], list[str]]:
    entries = []
    limitations: list[str] = []
    errors: list[str] = []
    presets = {row["id"]: row for row in cast(list[dict[str, object]], resources["blockPresets"])}
    for block in blocks:
        module = str(block["module"])
        schema = catalog.block(module)
        if schema is None:
            errors.append(f"Module absent du catalogue : {module}")
            entries.append({"module": module, "params": deepcopy(block["params"])})
            continue
        preset_values: dict[str, object] = {}
        preset_id = block["presetId"]
        if preset_id is not None:
            preset = presets.get(preset_id)
            if preset is not None and isinstance(preset["content"], dict):
                if preset["module"] != module:
                    errors.append(f"{preset_id} appartient à un autre modèle que {module}")
                else:
                    prior_errors = len(errors)
                    content = cast(dict[str, object], preset["content"])
                    raw_values = cast(dict[str, object], content["values"])
                    affected = content["affectedControls"]
                    if affected is None or set(cast(list[str], affected)) != set(raw_values):
                        errors.append(f"{preset_id} : effets indirects sans valeurs exactes")
                    for key, native_value in raw_values.items():
                        param = schema.param(key)
                        if param is None or not param.is_writable_safely:
                            errors.append(
                                f"{preset_id}.{key} : paramètre inconnu ou non convertible"
                            )
                            continue
                        try:
                            value = _native_to_display(param, native_value)
                            preset_values[key] = value
                        except (ParamError, ValueError, TypeError, OverflowError) as exc:
                            errors.append(f"{preset_id}.{key} [preset_content] : {exc}")
                    if len(errors) == prior_errors:
                        limitations.append(
                            f"{preset_id} : contenu exporté matérialisé ; preset partagé préservé. "
                            "Les paramètres explicites du brief ont priorité."
                        )
                    else:
                        limitations.append(
                            f"{preset_id} : matérialisation refusée ; "
                            "aucune compilation partielle. "
                            "Le preset demandé reste référencé dans le brief."
                        )
        explicit = cast(dict[str, object], block["params"])
        for key in explicit:
            param = schema.param(key)
            if param is not None and param.type == "integer" and not param.options:
                errors.append(
                    f"blocks[{block['id']}].params.{key} [explicit] : entier natif sans "
                    "options non représentable ; demande conservée, aucune normalisation."
                )
        params = {
            **catalog_initial_params(catalog, module, limitations=limitations),
            **preset_values,
            **explicit,
        }
        if schema.param("On") is not None:
            desired = str(block["id"]) in initial_enables
            if "On" in explicit and explicit["On"] is not desired:
                errors.append(
                    f"{module}.On contredit l'état initial demandé par le premier passage"
                )
            params["On"] = desired
        missing = [p.name for p in schema.params if p.is_writable_safely and p.name not in params]
        if missing:
            limitations.append(f"{module} : valeurs initiales inconnues pour {', '.join(missing)}")
        entries.append({"module": module, "params": params})
    return (
        {
            "schemaVersion": BINDING_SCHEMA_VERSION,
            "device": {"deviceId": "headrush-core", "appVersion": catalog.app_version},
            "rig": {"name": name},
            "blocks": entries,
        },
        limitations,
        errors,
    )


def _native_to_display(param: ParamSchema, value: object) -> object:
    """Convert native exported values, rejecting every unsupported field explicitly."""
    if param.type == "integer" and not param.options:
        raise DossierError(
            "Entier natif sans options non représentable ; aucune normalisation"
        )
    # Boolean parameters may expose option labels (Single/Double, Stereo/Switch).
    # As in device_value, the declared boolean type wins over those UI labels.
    if param.type == "boolean":
        if type(value) is not bool:
            raise DossierError("Valeur native booléenne requise")
        converted: object = value
    elif param.options:
        if type(value) is not int or not 0 <= value < len(param.options):
            raise DossierError("Index natif de preset hors domaine")
        # Preserve the native index even when display labels are blank or repeated.
        converted = value
    elif param.type in {"integer", "number"}:
        if type(value) not in {int, float}:
            raise DossierError("Valeur native numérique requise")
        number = float(cast(int | float, value))
        if not 0 <= number <= 1:
            raise DossierError("Valeur native normalisée hors 0..1")
        converted = to_display(param, number)
    else:
        raise DossierError("Type de valeur native non pris en charge")
    device_value(param, converted)
    return converted


def _performance(
    blocks: list[dict[str, object]],
    passages: list[dict[str, object]],
    slots: dict[str, int],
    mode: str,
    resource_hash: str,
    *,
    allow_banks: bool,
    identifier: str,
) -> dict[str, object]:
    controls = []
    groups = []
    scenes: list[dict[str, object]] = []
    passage_links = []
    assignments: list[dict[str, object]] = []
    initial_values: dict[str, object] = {}
    for block in blocks:
        block_id = str(block["id"])
        control = f"{block_id}.enabled"
        manual = block["role"] != "core" and (
            mode == "pedals" or (mode == "mixed" and block["role"] == "modulation")
        )
        owner = f"group:{block_id}" if manual else "fixed" if mode == "pedals" else "scenes"
        initial_values[control] = block_id in cast(list[str], passages[0]["enables"])
        controls.append(
            {
                "id": control,
                "instanceId": block_id,
                "kind": "bypass",
                "owner": owner,
                "values": [False, True],
                "effects": [],
            }
        )
        if manual:
            groups.append(
                {
                    "id": block_id,
                    "label": str(block["module"]),
                    "off": {control: False},
                    "on": {control: True},
                }
            )
    scene_controls = [c["id"] for c in controls if c["owner"] == "scenes"]
    keep = [c["id"] for c in controls if c["owner"] != "scenes"]
    by_values: dict[str, str] = {}
    if mode != "pedals":
        for passage in passages:
            values = {
                str(c): str(c).rsplit(".", 1)[0] in cast(list[str], passage["enables"])
                for c in scene_controls
            }
            digest = content_hash(values)
            scene_id = by_values.get(digest)
            if scene_id is None:
                scene_id = f"scene-{len(scenes) + 1}"
                by_values[digest] = scene_id
                scenes.append(
                    {"id": scene_id, "label": passage["label"], "values": values, "keep": keep}
                )
            passage_links.append({"id": passage["id"], "sceneId": scene_id})
    targets = [("scene", str(scene["id"]), str(scene["label"])) for scene in scenes]
    targets += [("group", str(group["id"]), str(group["label"])) for group in groups]
    if len(targets) > (8 if allow_banks else 4):
        raise DossierError("Commandes trop nombreuses : répartir explicitement en configurations")
    banks = ["A", "B"] if len(targets) > 4 else ["A"]
    reserved = [{"bank": bank, "button": 5, "label": "Utilitaire à qualifier"} for bank in banks]
    for index, (kind, target, label) in enumerate(targets):
        assignments.append(
            {
                "id": f"button-{index + 1}",
                "label": label,
                "bank": banks[index // 4],
                "button": index % 4 + 1,
                "gesture": "direct" if kind == "scene" else "toggle",
                "targetType": kind,
                "targetId": target,
                "state": None,
            }
        )
    # A bank change is a separate preparation gesture, never a guessed physical button.
    return {
        "schemaVersion": "performance.intent.v1",
        "id": identifier,
        "resourceSnapshotHash": resource_hash,
        "instances": [
            {
                "id": block["id"],
                "module": block["module"],
                "slot": slots[str(block["module"])],
                "assetIds": block["assetIds"],
            }
            for block in blocks
        ],
        "controls": controls,
        "layout": {
            "mode": "stomp",
            "banks": banks,
            "buttons": [1, 2, 3, 4, 5],
            "reserved": reserved,
        },
        "initial": {
            "values": initial_values,
            "sceneId": scenes[0]["id"] if scenes else None,
            "bank": "A",
            "groupStates": {
                str(group["id"]): "on" if initial_values[f"{group['id']}.enabled"] else "off"
                for group in groups
            },
        },
        "scenes": scenes,
        "groups": groups,
        "passages": passage_links,
        "assignments": assignments,
    }


def generate_candidates(
    dossier: dict[str, object],
    resources: dict[str, object],
    catalog: Catalog,
    brief: dict[str, object],
) -> dict[str, object]:
    """Compare explicit user targets and an optional simplified variant offline."""
    validate_dossier(dossier)
    errors = validate_resources_document(resources) + validate_brief(brief)
    if errors:
        raise DossierError("\n".join(errors))
    context = cast(dict[str, object], dossier["context"])
    if cast(dict[str, object], context["readiness"])["status"] != "context_available":
        raise DossierError("Dossier incomplet : piste, version et partie requises")
    evidence = cast(dict[str, object], dossier["evidence"])
    reference = cast(dict[str, object], context["reference"])
    claims = {row["id"]: row for row in cast(list[dict[str, object]], evidence["claims"])}
    passages = cast(list[dict[str, object]], brief["passages"])
    for passage in passages:
        if not set(cast(list[str], passage["claimIds"])) <= set(claims):
            raise DossierError("Passage référence une affirmation absente du dossier")
        for claim_id in cast(list[str], passage["claimIds"]):
            scope = cast(dict[str, object], claims[claim_id]["scope"])
            if any(scope[key] != reference[key] for key in ("songKey", "version", "part")) or scope[
                "passage"
            ] not in (None, passage["id"], passage["label"]):
                raise DossierError(
                    f"{claim_id} : portée incompatible avec la version/partie/passage"
                )
    blocks = cast(list[dict[str, object]], brief["blocks"])
    player = cast(dict[str, object], brief["player"])
    for field in ("guitar", "pickups", "monitoring"):
        if str(player[field]).startswith("À préciser"):
            raise DossierError(f"Préciser player.{field} avant de concevoir")
    resource_hash = content_hash(resources)
    dependencies = {
        "context": content_hash(context),
        "evidence": content_hash(evidence),
        "resources": resource_hash,
        "player": content_hash(player),
        "brief": content_hash(brief),
        "producer": content_hash(PRODUCER_VERSION),
    }
    candidates = []
    selections = [("contrasts", "Contrastes demandés", blocks)]
    essential = [block for block in blocks if not block["optional"]]
    if essential and len(essential) < len(blocks):
        selections.append(("simple", "Version allégée", essential))
    for identifier, label, selected_blocks in selections:
        candidates.append(
            _candidate(
                identifier,
                label,
                selected_blocks,
                blocks,
                passages,
                player,
                str(brief["mode"]),
                resource_hash,
                resources,
                catalog,
                reference,
            )
        )
    return {
        "schemaVersion": "tone.candidates.v1",
        "producerVersion": PRODUCER_VERSION,
        "dossierId": dossier["id"],
        "reference": deepcopy(reference),
        "dependencies": dependencies,
        "brief": deepcopy(brief),
        "candidates": candidates,
        "limitations": [
            "Architectures proposées, aucune fidélité sonore certifiée.",
            "Paramètres catalogue ou binding initial : à régler à l'écoute.",
            "Programmation native et gestes au pied exigent qualification.",
        ],
    }


def _candidate(
    identifier: str,
    label: str,
    blocks: list[dict[str, object]],
    all_blocks: list[dict[str, object]],
    passages: list[dict[str, object]],
    player: dict[str, object],
    mode: str,
    resource_hash: str,
    resources: dict[str, object],
    catalog: Catalog,
    reference: dict[str, object],
) -> dict[str, object]:
    binding, limitations, errors = _binding(
        blocks,
        catalog,
        "#FW - QA - Performance",
        resources,
        set(cast(list[str], passages[0]["enables"])),
    )
    binding_errors = list(errors)
    for passage in passages:
        if passage["gainCharacter"] != "unchanged":
            errors.append(
                f"Passage {passage['id']} : caractère {passage['gainCharacter']} non résolu. "
                "Définir une intention avancée avec réglages distincts ; bypass seul insuffisant."
            )
        if passage["levelRole"] != "base":
            errors.append(
                f"Passage {passage['id']} : niveau {passage['levelRole']} non résolu. "
                "Définir un contrôle de niveau distinct ; activer un drive ne prouve pas un boost."
            )
    if any(p["occurrence"] is not None or p["referenceTimecode"] is not None for p in passages):
        limitations.append(
            "Occurrences et timecodes sont des repères déclarés par le musicien ; "
            "l'extraction Guitar Pro ne les a pas établis."
        )
    # Presets are snapshots, not names. Materialization is safe only for known exact values.
    preset_ids = [str(block["presetId"]) for block in blocks if block["presetId"] is not None]
    asset_ids = [asset for block in blocks for asset in cast(list[str], block["assetIds"])]
    model_ids = [f"model:{block['module']}" for block in blocks]
    requirements = resolve_resources(
        resources, model_ids=model_ids, preset_ids=preset_ids, asset_ids=asset_ids
    )
    errors.extend(cast(list[str], requirements["errors"]))
    if requirements["ready"] is not True:
        errors.append(
            f"Ressources non résolues : absentes={requirements['missing']}, "
            f"inconnues={requirements['unknown']}"
        )
    if asset_ids:
        limitations.append(
            "Assets sélectionnés conservés par identité et empreinte dans l'inventaire. "
            "Affectation native des fichiers/sélecteurs non qualifiée ; basePlan seul incomplet."
        )
        available_assets = {
            row["id"]: row for row in cast(list[dict[str, object]], resources["assets"])
        }
        supported_models = {
            "nam": {"Neural Amp Modeler"},
            "ir": {"IR", "IR (1024)"},
            "clone": {"Amp Clone", "Pedal Clone", "SuperClone"},
            "convolution": set(),
        }
        for block in blocks:
            module = str(block["module"])
            base_module = module[:-2] if module.endswith(" 2") else module
            for asset_id in cast(list[str], block["assetIds"]):
                asset = available_assets.get(asset_id)
                if asset is not None and base_module not in supported_models[str(asset["kind"])]:
                    errors.append(
                        f"{asset_id} : association du fichier {asset['kind']} au modèle "
                        f"{module} non qualifiée"
                    )
    if mode == "pedals" and any(
        len({block["id"] in cast(list[str], passage["enables"]) for passage in passages}) > 1
        for block in blocks
        if block["role"] == "core"
    ):
        errors.append("Mode pédales : un bloc fixe change entre passages ; définir un groupe")
    # Preserve rejected intent in the binding; never feed it to the legacy
    # numeric converter or emit a misleading partially materialized preset.
    static_plan = (
        Plan(
            rig_name=str(cast(dict[str, object], binding["rig"])["name"]),
            program_change=None,
            app_version=catalog.app_version,
            errors=binding_errors,
        )
        if binding_errors else build_plan(binding, catalog)
    )
    errors.extend(static_plan.errors)
    limitations.extend(static_plan.warnings)
    if limitations:
        limitations = list(dict.fromkeys(limitations))
    slots = {placement.module: placement.slot for placement in static_plan.placements}
    omitted = [str(block["id"]) for block in all_blocks if block not in blocks]
    configurations: list[dict[str, object]] = []
    if not static_plan.errors:
        # Split candidates only at passage boundaries. Rig changes are explicit dependencies.
        groups = [passages]
        try:
            _performance(
                blocks,
                passages,
                slots,
                mode,
                resource_hash,
                allow_banks=bool(player["allowBankChange"]),
                identifier=identifier,
            )
        except DossierError:
            if mode == "pedals":
                errors.append("Trop de groupes pour les accès demandés ; réduire le pedalboard")
                groups = []
            else:
                groups = []
                for passage in passages:
                    if not groups:
                        groups.append([passage])
                        continue
                    try:
                        _performance(
                            blocks,
                            [*groups[-1], passage],
                            slots,
                            mode,
                            resource_hash,
                            allow_banks=bool(player["allowBankChange"]),
                            identifier=identifier,
                        )
                        groups[-1].append(passage)
                    except DossierError:
                        groups.append([passage])
                limitations.append(
                    "Plusieurs configurations : changement de rig manuel à "
                    "qualifier, queues et temps de chargement inconnus."
                )
        for index, subset in enumerate(groups):
            try:
                intent = _performance(
                    blocks,
                    subset,
                    slots,
                    mode,
                    resource_hash,
                    allow_banks=bool(player["allowBankChange"]),
                    identifier=f"{identifier}-{index + 1}",
                )
                problems = validate_performance_intent(intent)
                if problems:
                    raise DossierError("\n".join(problems))
                plan = compile_performance(intent, resources=resources)
                actions = [
                    {"kind": "scene", "id": scene["id"]}
                    for scene in cast(list[dict[str, object]], intent["scenes"])
                ] or [
                    {"kind": "group", "id": group["id"], "state": "toggle"}
                    for group in cast(list[dict[str, object]], intent["groups"])
                ]
                simulation = simulate_performance(intent, actions + list(reversed(actions)))
                configurations.append(
                    {
                        "id": f"configuration-{index + 1}",
                        "passageIds": [row["id"] for row in subset],
                        "performance": intent,
                        "plan": plan,
                        "simulation": simulation,
                    }
                )
            except ValueError as exc:
                errors.append(str(exc))
    gestures = _gesture_matrix(configurations, passages, blocks, mode)
    excessive = [
        row for row in gestures if cast(int, row["knownMinimum"]) > cast(int, player["maxGestures"])
    ]
    if excessive:
        errors.append("Budget de gestes dépassé : revoir commandes ou contraintes joueur")
    if any(row["gestures"] is None for row in gestures):
        errors.append(
            "Budget de gestes inconnu pour changements de banque/configuration à qualifier"
        )
    known_gestures = [cast(int, row["gestures"]) for row in gestures if row["gestures"] is not None]
    return {
        "id": identifier,
        "label": label,
        "strategy": mode,
        "binding": binding,
        "basePlan": {
            "steps": [asdict(step) for step in static_plan.steps],
            "errors": static_plan.errors,
            "warnings": static_plan.warnings,
        },
        "configurations": configurations,
        "requirements": requirements,
        "omittedOptionalBlocks": omitted,
        "gestures": gestures,
        "comparison": {
            "residentBlocks": len(blocks),
            "configurations": len(configurations),
            "maxGestures": None
            if any(row["gestures"] is None for row in gestures)
            else max(known_gestures, default=0),
            "essentialBlocksPreserved": True,
            "audioSimilarity": None,
        },
        "errors": list(dict.fromkeys(errors)),
        "limitations": limitations,
        "readiness": "offline_candidate" if not errors else "needs_revision",
        "hardwareReady": False,
        "reference": deepcopy(reference),
    }


def _gesture_matrix(
    configurations: list[dict[str, object]],
    passages: list[dict[str, object]],
    blocks: list[dict[str, object]],
    mode: str,
) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    for previous in passages:
        for target in passages:
            source_config = next(
                (c for c in configurations if previous["id"] in cast(list[str], c["passageIds"])),
                None,
            )
            target_config = next(
                (c for c in configurations if target["id"] in cast(list[str], c["passageIds"])),
                None,
            )
            if source_config is None or target_config is None:
                continue
            manual_changes = sum(
                (b["id"] in cast(list[str], previous["enables"]))
                != (b["id"] in cast(list[str], target["enables"]))
                for b in blocks
                if b["role"] != "core"
                and (mode == "pedals" or (mode == "mixed" and b["role"] == "modulation"))
            )
            bank_change = False
            count: int | None
            if source_config != target_config:
                count, minimum = None, 1
                preparation = "Chargement manuel d'une autre configuration : gestes/durée inconnus"
            elif mode == "pedals":
                count = minimum = manual_changes
                preparation = "Groupes explicitement ON/OFF ; bascule à vérifier au pied"
            else:
                intent = cast(dict[str, object], target_config["performance"])
                mapping = {
                    p["id"]: p["sceneId"] for p in cast(list[dict[str, object]], intent["passages"])
                }
                assignments = {
                    a["targetId"]: a
                    for a in cast(list[dict[str, object]], intent["assignments"])
                    if a["targetType"] == "scene"
                }
                bank_change = (
                    assignments[mapping[previous["id"]]]["bank"]
                    != assignments[mapping[target["id"]]]["bank"]
                )
                minimum = int(mapping[previous["id"]] != mapping[target["id"]]) + manual_changes
                count = None if bank_change else minimum
                preparation = (
                    "Changement de banque non qualifié : nombre de gestes inconnu"
                    if bank_change
                    else "Rappel direct et changements de groupes proposés"
                )
            rows.append(
                {
                    "from": previous["id"],
                    "to": target["id"],
                    "gestures": count,
                    "knownMinimum": minimum,
                    "bankChangeRequired": bank_change,
                    "qualification": "unknown" if count is None else "simulated",
                    "preparation": preparation,
                    "audioQualified": False,
                }
            )
    return rows


def validate_candidates(document: object) -> list[str]:
    """Validate stored candidates and nested performance, including derived plan hashes."""
    try:
        content_hash(document)
        doc = object_fields(
            document,
            "schemaVersion producerVersion dossierId reference dependencies "
            "brief candidates limitations",
            "candidates",
        )
        if (
            doc["schemaVersion"] != "tone.candidates.v1"
            or doc["producerVersion"] not in _READABLE_PRODUCER_VERSIONS
        ):
            raise DossierError("Version de candidats inconnue")
        _digest(doc["dossierId"], "dossierId")
        if not isinstance(doc["reference"], dict):
            raise DossierError("reference doit être un objet")
        empty_evidence(cast(dict[str, object], doc["reference"]))
        dependencies = object_fields(
            doc["dependencies"], "context evidence resources player brief producer", "dependencies"
        )
        for key, value in dependencies.items():
            _digest(value, f"dependencies.{key}")
        errors = validate_brief(doc["brief"])
        if errors:
            return errors
        brief = cast(dict[str, object], doc["brief"])
        blocks = cast(list[dict[str, object]], brief["blocks"])
        passage_rows = cast(list[dict[str, object]], brief["passages"])
        passages = {str(row["id"]): row for row in passage_rows}
        for key, value in (
            ("brief", brief),
            ("player", brief["player"]),
            ("producer", doc["producerVersion"]),
        ):
            if dependencies[key] != content_hash(value):
                raise DossierError(f"dependencies.{key} : empreinte incohérente")
        _messages(doc["limitations"], "limitations")
        candidates = _rows(doc["candidates"], "candidates", 8)
        if not candidates:
            raise DossierError("Au moins un candidat requis")
        identifiers: set[str] = set()
        for candidate in candidates:
            object_fields(
                candidate,
                "id label strategy binding basePlan configurations requirements "
                "omittedOptionalBlocks gestures comparison errors limitations readiness "
                "hardwareReady reference",
                "candidate",
            )
            if candidate["hardwareReady"] is not False:
                raise DossierError("Une conception ne qualifie pas le matériel")
            identifier = text_value(candidate["id"], "candidate.id", 100)
            if identifier in identifiers:
                raise DossierError("candidate.id répété")
            identifiers.add(identifier)
            text_value(candidate["label"], "candidate.label")
            if candidate["strategy"] != brief["mode"] or candidate["reference"] != doc["reference"]:
                raise DossierError("Candidat d'un autre mode ou d'une autre référence")
            candidate_errors = _messages(candidate["errors"], "candidate.errors")
            _messages(candidate["limitations"], "candidate.limitations")
            binding_errors = validate_binding_document(candidate["binding"])
            if binding_errors:
                raise DossierError("\n".join(binding_errors))
            omitted = _ids(candidate["omittedOptionalBlocks"], "omittedOptionalBlocks")
            optional = {str(block["id"]) for block in blocks if block["optional"]}
            if not set(omitted) <= optional:
                raise DossierError("Un bloc essentiel a été omis")
            selected_blocks = [block for block in blocks if block["id"] not in omitted]
            binding = cast(dict[str, object], candidate["binding"])
            bound_modules = [
                row["module"] for row in cast(list[dict[str, object]], binding["blocks"])
            ]
            if bound_modules != [block["module"] for block in selected_blocks]:
                raise DossierError("Binding ne couvre pas les blocs annoncés")
            base = object_fields(candidate["basePlan"], "steps errors warnings", "basePlan")
            _messages(base["errors"], "basePlan.errors")
            _messages(base["warnings"], "basePlan.warnings")
            for step in _rows(base["steps"], "basePlan.steps", 100):
                object_fields(step, "kind path method payload describe", "basePlan.step")
                text_value(step["describe"], "step.describe")
                if not isinstance(step["payload"], dict):
                    raise DossierError("step.payload doit être un objet")
                if step["kind"] == "method":
                    if (
                        step["path"] != "/Evil/Engine/Patch/Chain"
                        or step["method"] != "setModuleTypeInternal"
                    ):
                        raise DossierError("Commande inattendue dans le plan de base")
                elif step["kind"] == "put":
                    if step["method"] is not None or step["path"] not in {
                        f"/Evil/Engine/Patch/{str(module).replace(' ', '_')}"
                        for module in bound_modules
                    }:
                        raise DossierError("Paramètre hors blocs dans le plan de base")
                else:
                    raise DossierError("Type de mutation inconnu dans le plan de base")
            requirements = object_fields(
                candidate["requirements"], "ready resolved missing unknown errors", "requirements"
            )
            categories = [
                _ids(requirements[key], f"requirements.{key}")
                for key in ("resolved", "missing", "unknown")
            ]
            flattened = [item for category in categories for item in category]
            if len(flattened) != len(set(flattened)):
                raise DossierError("Une ressource possède des statuts concurrents")
            resource_errors = _messages(requirements["errors"], "requirements.errors")
            ready = not (categories[1] or categories[2] or resource_errors)
            if requirements["ready"] is not ready:
                raise DossierError("requirements.ready incohérent")
            configurations = _rows(candidate["configurations"], "configurations", 60)
            covered: list[str] = []
            config_ids: set[str] = set()
            for config in configurations:
                object_fields(config, "id passageIds performance plan simulation", "configuration")
                config_id = text_value(config["id"], "configuration.id", 100)
                if config_id in config_ids:
                    raise DossierError("configuration.id répété")
                config_ids.add(config_id)
                current = _ids(config["passageIds"], "configuration.passageIds")
                if not current or not set(current) <= set(passages):
                    raise DossierError("Configuration référence un passage absent")
                covered.extend(current)
                performance_errors = validate_performance_intent(config["performance"])
                if performance_errors:
                    raise DossierError("\n".join(performance_errors))
                intent = cast(dict[str, object], config["performance"])
                if intent["resourceSnapshotHash"] != dependencies["resources"]:
                    raise DossierError("Intention liée à un autre inventaire")
                slots = {
                    str(row["module"]): cast(int, row["slot"])
                    for row in cast(list[dict[str, object]], intent["instances"])
                }
                expected_intent = _performance(
                    selected_blocks,
                    [passages[key] for key in current],
                    slots,
                    str(brief["mode"]),
                    str(dependencies["resources"]),
                    allow_banks=bool(cast(dict[str, object], brief["player"])["allowBankChange"]),
                    identifier=str(intent["id"]),
                )
                if content_hash(intent) != content_hash(expected_intent):
                    raise DossierError("Intention différente des blocs, sons ou gestes du brief")
                if brief["mode"] != "pedals" and {
                    row["id"] for row in cast(list[dict[str, object]], intent["passages"])
                } != set(current):
                    raise DossierError("Intention ne couvre pas tous les passages de configuration")
                plan_errors = validate_performance_plan(config["plan"])
                if plan_errors:
                    raise DossierError("\n".join(plan_errors))
                plan = cast(dict[str, object], config["plan"])
                if plan.get("intentHash") != content_hash(config["performance"]):
                    raise DossierError("Plan dérivé d'une autre intention")
                if plan.get("nativeReady") is not False:
                    raise DossierError("Candidat hors ligne : plan natif non autorisé")
                simulation = object_fields(
                    config["simulation"],
                    "schemaVersion intentHash initial trace final hardwareVerified audioVerified",
                    "simulation",
                )
                actions = [row["action"] for row in _rows(simulation["trace"], "trace", 1024)]
                expected_simulation = simulate_performance(
                    intent, cast(list[dict[str, object]], actions)
                )
                if content_hash(expected_simulation) != content_hash(simulation):
                    raise DossierError("Simulation incohérente avec l'intention et les gestes")
            if len(covered) != len(set(covered)):
                raise DossierError("Un passage est affecté à plusieurs configurations")
            expected_gestures = _gesture_matrix(
                configurations, passage_rows, selected_blocks, str(brief["mode"])
            )
            if content_hash(candidate["gestures"]) != content_hash(expected_gestures):
                raise DossierError("Matrice de gestes incompatible avec les configurations")
            comparison = object_fields(
                candidate["comparison"],
                "residentBlocks configurations maxGestures "
                "essentialBlocksPreserved audioSimilarity",
                "comparison",
            )
            counts = [row["gestures"] for row in expected_gestures]
            maximum = None if None in counts else max(cast(list[int], counts), default=0)
            expected_comparison = {
                "residentBlocks": len(selected_blocks),
                "configurations": len(configurations),
                "maxGestures": maximum,
                "essentialBlocksPreserved": True,
                "audioSimilarity": None,
            }
            if content_hash(comparison) != content_hash(expected_comparison):
                raise DossierError("Comparaison incohérente ou résultat sonore inventé")
            expected_readiness = "needs_revision" if candidate_errors else "offline_candidate"
            if candidate["readiness"] != expected_readiness:
                raise DossierError("Statut de préparation incohérent")
            unresolved_music = any(
                p["gainCharacter"] != "unchanged" or p["levelRole"] != "base" for p in passage_rows
            )
            gesture_limit = cast(int, cast(dict[str, object], brief["player"])["maxGestures"])
            exceeds_budget = any(
                cast(int, row["knownMinimum"]) > gesture_limit for row in expected_gestures
            )
            if not candidate_errors and (
                not ready
                or set(covered) != set(passages)
                or base["errors"]
                or None in counts
                or unresolved_music
                or exceeds_budget
            ):
                raise DossierError("Candidat incomplet ne peut être prêt hors ligne")
        return errors
    except (DossierError, ValueError, TypeError, KeyError, RecursionError, OverflowError) as exc:
        return [str(exc)]


def _digest(value: object, path: str) -> None:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        raise DossierError(f"{path} : empreinte SHA256 requise")


def _messages(value: object, path: str) -> list[str]:
    if not isinstance(value, list) or len(value) > 1000:
        raise DossierError(f"{path} : liste de messages requise")
    return [text_value(item, path, 10000) for item in value]
