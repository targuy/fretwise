"""Import captured block values into a musical brief, without cloning a rig.

This pure adapter implements the existing-base workflow in the research
architecture (§4–7). A supplied catalogue interprets archived values; neither
the archive nor this conversion proves current hardware or musical suitability.
"""

from __future__ import annotations

import math
from copy import deepcopy
from datetime import datetime
from typing import cast

from fretwise.devices.headrush_core.catalog import CATALOG_SCHEMA_VERSION, Catalog, ParamSchema
from fretwise.devices.headrush_core.params import ALGO_NAMES, device_value
from fretwise.devices.headrush_core.snapshot import SNAPSHOT_SCHEMA_VERSION
from fretwise.rig_research.design import _native_to_display, brief_template, validate_brief
from fretwise.rig_research.dossier import DossierError, validate_dossier
from fretwise.rig_research.history import content_hash, object_fields, text_value

SCHEMA_VERSION = "tone.snapshot-brief.v1"


def _mapping(value: object, path: str) -> dict[str, object]:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise DossierError(f"{path} : objet à clés textuelles requis")
    return cast(dict[str, object], value)


def _exclusion(path: str, value: object, reason: str) -> dict[str, object]:
    return {"path": path, "valueHash": content_hash(value), "reason": reason}


def _unsupported(param: ParamSchema) -> str | None:
    if param.read_only:
        return "Métadonnée en lecture seule ; aucune valeur sonore importée"
    if param.normalize_algo is not None and (
        type(param.normalize_algo) is not int or param.normalize_algo not in ALGO_NAMES
    ):
        raise DossierError(f"catalog.{param.name} : normaliseur inconnu, aucune valeur substituée")
    if not param.is_writable_safely:
        return "Conversion non prise en charge par le contrat de paramètres"
    if param.type == "integer" and not param.options:
        return "Entier natif sans options non représentable par le binding ; aucune normalisation"
    if not param.options and param.type not in {"boolean", "integer", "number"}:
        return "Type non représentable dans le brief ; ni preset ni fichier rappelé"
    if not param.options and param.type in {"integer", "number"} and (
        type(param.minimum) not in {int, float} or type(param.maximum) not in {int, float}
        or param.minimum is None or param.maximum is None
        or not math.isfinite(param.minimum) or not math.isfinite(param.maximum)
        or param.minimum >= param.maximum
    ):
        raise DossierError(f"catalog.{param.name} : bornes d'affichage absentes ou invalides")
    return None


def _convert(param: ParamSchema, native: object, path: str) -> tuple[object, object]:
    try:
        # Some booleans carry two UI option labels. device_value gives their
        # declared boolean type priority; do not reinterpret False/True as indices.
        if param.type == "boolean":
            if type(native) is not bool:
                raise ValueError("valeur native booléenne requise")
            display: object = native
        else:
            display = _native_to_display(param, native)
        encoded: object = device_value(param, display)
        if param.type == "boolean" or param.options:
            same = type(encoded) is type(native) and encoded == native
        else:
            # Native continuous values use float32. Record any rounding explicitly;
            # a grid-sized tolerance could hide clamping or an incorrect encoding.
            same = math.isclose(
                float(cast(float, encoded)), float(cast(float, native)),
                rel_tol=0.0, abs_tol=1e-7,
            )
        if not same:
            raise ValueError("aller-retour natif non conservé à 1e-7 près")
    except (ValueError, TypeError, OverflowError, ZeroDivisionError) as exc:
        raise DossierError(f"{path} : {exc}") from exc
    return display, encoded


def build_snapshot_brief(
    dossier: dict[str, object], catalog: Catalog, snapshot: dict[str, object],
) -> dict[str, object]:
    """Return a traced, editable base proposal from local objects only.

    All representable writable parameters must be present, including ``On``.
    Unsupported known properties are explicitly excluded; unknown properties,
    unresolved/duplicate modules and ambiguous native encodings are refused.
    Neither input is modified. The result contains no executable native plan.
    """
    validate_dossier(dossier)
    if catalog.schema_version != CATALOG_SCHEMA_VERSION:
        raise DossierError("catalog.schemaVersion : version inconnue")
    snapshot_hash = content_hash(snapshot)  # Reject non-finite/non-JSON values everywhere.
    source = object_fields(
        snapshot,
        "schemaVersion capturedAt device rig chain blocks rigSettings footswitch "
        "cpuPercent unresolvedModules",
        "snapshot",
    )
    if source["schemaVersion"] != SNAPSHOT_SCHEMA_VERSION:
        raise DossierError("snapshot.schemaVersion : version inconnue")
    stamp = text_value(source["capturedAt"], "snapshot.capturedAt", 100)
    try:
        if datetime.fromisoformat(stamp.replace("Z", "+00:00")).tzinfo is None:
            raise ValueError("fuseau absent")
    except ValueError as exc:
        raise DossierError("snapshot.capturedAt : date ISO avec fuseau requise") from exc
    device = object_fields(source["device"], "appVersion deviceName product", "snapshot.device")
    for name, value in device.items():
        text_value(value, f"snapshot.device.{name}", 200)
    if not catalog.product or device["product"] != catalog.product:
        raise DossierError("snapshot.device.product : catalogue d'un autre produit")
    rig = object_fields(source["rig"], "id name programChange", "snapshot.rig")
    for name in ("id", "name"):
        text_value(rig[name], f"snapshot.rig.{name}", 300)
    pc = rig["programChange"]
    if pc is not None and (type(pc) is not int or not 0 <= pc <= 127):
        raise DossierError("snapshot.rig.programChange : entier 0..127 ou null requis")
    if source["unresolvedModules"] != []:
        raise DossierError("snapshot.unresolvedModules : capture de blocs incomplète")
    for name in ("rigSettings", "footswitch"):
        _mapping(source[name], f"snapshot.{name}")
    cpu = source["cpuPercent"]
    if type(cpu) not in {int, float} or not 0 <= cast(float, cpu) <= 100:
        raise DossierError("snapshot.cpuPercent : nombre 0..100 requis")
    chain = source["chain"]
    if not isinstance(chain, list) or len(chain) != 14:
        raise DossierError("snapshot.chain : les 14 emplacements sont requis")
    blocks = _mapping(source["blocks"], "snapshot.blocks")
    exclusions = [
        _exclusion("snapshot.chain", chain, "Placement/routage non importés ; aucun clonage"),
        _exclusion("snapshot.rigSettings", source["rigSettings"], "Réglages du rig non importés"),
        _exclusion("snapshot.footswitch", source["footswitch"], "Scènes et boutons non importés"),
        _exclusion("snapshot.cpuPercent", cpu, "Mesure historique ; aucun budget DSP attesté"),
        _exclusion("snapshot.rig", rig, "Identité en provenance, aucune cible d'écriture"),
    ]
    entries: list[dict[str, object]] = []
    imported: list[dict[str, object]] = []
    seen: set[str] = set()
    complete = True
    for slot, value in enumerate(chain, 1):
        row = object_fields(value, "slot moduleType module", f"snapshot.chain[{slot - 1}]")
        if type(row["slot"]) is not int or row["slot"] != slot:
            raise DossierError("snapshot.chain : emplacements uniques ordonnés 1..14 requis")
        native_type = row["moduleType"]
        if type(native_type) is not int or not 0 <= native_type < len(catalog.module_types):
            raise DossierError(f"snapshot.chain[{slot - 1}].moduleType : inconnu")
        module = catalog.module_types[native_type]
        if row["module"] != module or catalog.module_types.count(module) != 1:
            raise DossierError(f"snapshot.chain[{slot - 1}] : nom et index du module incohérents")
        if native_type == 0:
            if module != "Empty Slot":
                raise DossierError("snapshot.chain : identité de l'emplacement vide inconnue")
            continue
        schema = catalog.block(module)
        if (schema is None or schema.name in seen
                or sum(block.name == schema.name for block in catalog.blocks) != 1):
            raise DossierError(f"snapshot.blocks.{module} : module inconnu ou instance ambiguë")
        seen.add(schema.name)
        captured = _mapping(blocks.get(schema.name), f"snapshot.blocks.{schema.name}")
        if len({param.name for param in schema.params}) != len(schema.params):
            raise DossierError(f"catalog.{schema.name} : paramètres homonymes")
        unknown = set(captured) - {param.name for param in schema.params}
        if unknown:
            raise DossierError(
                f"snapshot.blocks.{schema.name} : paramètres inconnus {sorted(unknown)}"
            )
        on = schema.param("On")
        if on is None or on.type != "boolean" or _unsupported(on):
            raise DossierError(f"snapshot.blocks.{schema.name}.On : contrat booléen requis")
        params: dict[str, object] = {}
        for param in schema.params:
            path = f"snapshot.blocks.{schema.name}.{param.name}"
            reason = _unsupported(param)
            if reason is not None:
                if param.name in captured:
                    exclusions.append(_exclusion(path, captured[param.name], reason))
                else:
                    exclusions.append({"path": path, "valueHash": None, "reason": reason})
                complete = complete and param.read_only
                continue
            if param.name not in captured:
                raise DossierError(f"{path} : valeur capturée requise ; aucun défaut substitué")
            display, encoded = _convert(param, captured[param.name], path)
            params[param.name] = display
            imported.append({
                "path": path, "sourceSlot": slot, "module": module,
                "nativeValue": captured[param.name], "briefValue": display,
                "roundTripNativeValue": encoded,
            })
        entries.append({"module": module, "params": params})
    if not entries or set(blocks) != seen:
        raise DossierError("snapshot.blocks : chaîne vide ou blocs sans emplacement")
    binding: dict[str, object] = {"blocks": entries}
    brief = brief_template(dossier, catalog, binding=binding)
    errors = validate_brief(brief)
    if errors:
        raise DossierError("\n".join(errors))
    result: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "status": "review_required",
        "provenance": {
            "snapshotHash": snapshot_hash, "capturedAt": stamp,
            "sourceDevice": deepcopy(device), "sourceRig": deepcopy(rig),
            "dossierId": dossier["id"], "dossierHash": content_hash(dossier),
            "catalogHash": content_hash(catalog.to_json()),
            "moduleTableHash": catalog.contract_hash, "catalogVersion": catalog.app_version,
        },
        "brief": brief,
        "imported": imported,
        "exclusions": exclusions,
        "allWritableParametersRepresented": complete,
        "nativeReady": False, "hardwareReady": False, "authorizationReady": False,
        "audioValidated": False, "catalogEncodingVerified": False,
        "limitations": [
            "Base historique à réviser, sans preuve d'état actuel ni de fidélité musicale.",
            "Seuls les paramètres convertibles sont repris ; ce brief ne clone pas le rig.",
            "Chaque passage reprend le même état initial ; aucun contraste musical déduit.",
            "Le catalogue interprète les valeurs ; sa compatibilité matérielle reste à vérifier.",
            "Les exclusions et la provenance accompagnent le brief ; les revoir avant conception.",
            "La conception ultérieure peut proposer des défauts pour les champs exclus ; "
            "ces valeurs ne proviennent pas de la capture et exigent une revue séparée.",
        ],
    }
    if device["appVersion"] != catalog.app_version:
        cast(list[str], result["limitations"]).append(
            "Versions capture/catalogue différentes ; aucune compatibilité déduite de la version."
        )
    return {"id": content_hash(result), **result}
