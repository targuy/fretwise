"""Strict resource inventories and passive HeadRush reads, with explicit unknowns.

Names, exported contents, presence and hardware qualification are separate facts.
No constructor loads a rig, writes a preset, contacts an AI provider or concludes
that a documented capability has passed a physical performance test.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Sequence
from copy import deepcopy
from datetime import UTC, datetime
from typing import cast

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.devices.headrush_core.client import DeviceTransport
from fretwise.devices.headrush_core.snapshot import RigSnapshot, capture_rig, diff_snapshots

SCHEMA_VERSION = "device.resources.v1"
CAPABILITIES_VERSION = "device.capabilities.v1"
_COMMON = "id name availability contentHash provenance"
_KINDS = ("models", "blockPresets", "rigs", "assets")
_UNKNOWN_FEATURES = (
    "scenes.bypass",
    "scenes.directRecall",
    "groups.alternation",
    "presets.recall",
    "nam.doubling",
    "layout.physicalMap",
    "persistence.performance",
)


class ResourceError(ValueError):
    """A resource or capability cannot be resolved without inventing its identity."""


def _shape(value: object, fields: str, path: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ResourceError(f"{path} doit être un objet")
    expected = set(fields.split())
    if set(value) != expected:
        extra = sorted(str(key) for key in set(value) - expected)
        missing = sorted(expected - set(value))
        raise ResourceError(f"{path} : champs inconnus {extra}, manquants {missing}")
    return cast(dict[str, object], value)


def _text(value: object, path: str, *, nullable: bool = False) -> str | None:
    if value is None and nullable:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ResourceError(f"{path} doit être un texte{' ou null' if nullable else ''}")
    return value


def _choice(value: object, values: str, path: str) -> str:
    if not isinstance(value, str) or value not in values.split():
        raise ResourceError(f"{path} : valeur non prise en charge")
    return value


def _list(value: object, path: str) -> list[object]:
    if not isinstance(value, list):
        raise ResourceError(f"{path} doit être une liste")
    return cast(list[object], value)


def _texts(value: object, path: str) -> list[str]:
    items = [
        cast(str, _text(item, f"{path}[{index}]")) for index, item in enumerate(_list(value, path))
    ]
    if len(items) != len(set(items)):
        raise ResourceError(f"{path} contient des identifiants répétés")
    return items


def _number(value: object, path: str, *, minimum: float = 0) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ResourceError(f"{path} doit être un nombre")
    try:
        number = float(value)
    except OverflowError:
        raise ResourceError(f"{path} doit être fini") from None
    if not math.isfinite(number) or number < minimum:
        raise ResourceError(f"{path} : nombre hors domaine")
    return number


def _integer(value: object, path: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ResourceError(f"{path} : entier hors domaine")
    return value


def _json(value: object, path: str, depth: int = 0) -> None:
    if depth > 24:
        raise ResourceError(f"{path} : données imbriquées trop profondément")
    if value is None or isinstance(value, (str, bool)):
        return
    if isinstance(value, (int, float)):
        _number(value, path, minimum=-float("inf"))
        return
    if isinstance(value, list):
        for index, item in enumerate(value):
            _json(item, f"{path}[{index}]", depth + 1)
        return
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        for key, item in value.items():
            _json(item, f"{path}.{key}", depth + 1)
        return
    raise ResourceError(f"{path} contient une valeur non JSON")


def content_hash(value: object) -> str:
    """Hash finite JSON content deterministically, independently of resource names."""
    _json(value, "content")
    raw = json.dumps(
        value, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")
    ).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _hash(value: object, path: str, *, nullable: bool = False) -> None:
    if value is None and nullable:
        return
    if not isinstance(value, str) or re.fullmatch(r"[a-f0-9]{64}", value) is None:
        suffix = " ou null" if nullable else ""
        raise ResourceError(f"{path} doit être une empreinte SHA256{suffix}")


def _time(value: object, path: str, *, required: bool = False) -> None:
    if value is None and not required:
        return
    if not isinstance(value, str):
        raise ResourceError(f"{path} doit être un horodatage ISO avec fuseau")
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if "T" not in value or moment.tzinfo is None:
            raise ValueError
    except ValueError:
        raise ResourceError(f"{path} doit être un horodatage ISO avec fuseau") from None


def _provenance(origin: str, reference: str, captured_at: str | None) -> dict[str, object]:
    return {"kind": origin, "reference": reference, "capturedAt": captured_at}


def _validate_origin(value: object, path: str) -> None:
    origin = _shape(value, "kind reference capturedAt", path)
    _choice(origin["kind"], "catalog local_export device_read user_supplied", f"{path}.kind")
    _text(origin["reference"], f"{path}.reference")
    _time(origin["capturedAt"], f"{path}.capturedAt")


def _device(catalog: Catalog) -> dict[str, object]:
    return {
        "id": "headrush-core",
        "name": catalog.device_name,
        "product": catalog.product,
        "firmware": catalog.app_version,
    }


def capability_profile(
    catalog: Catalog,
    features: Sequence[dict[str, object]] = (),
    *,
    profile_id: str = "unqualified",
) -> dict[str, object]:
    """Create a versioned profile; absence of qualification stays explicitly unknown.

    Feature fields: ``id,status,scope,value,evidence``. Evidence fields:
    ``kind,reference,capturedAt,product,firmware,catalogHash``. Kinds distinguish
    manual, hardware observation and simulation; a simulation never proves hardware.
    """
    records = (
        [deepcopy(feature) for feature in features]
        if features
        else [
            {"id": name, "status": "unknown", "scope": "rig", "value": None, "evidence": []}
            for name in _UNKNOWN_FEATURES
        ]
    )
    profile: dict[str, object] = {
        "schemaVersion": CAPABILITIES_VERSION,
        "profileId": profile_id,
        "device": _device(catalog),
        "catalogHash": catalog.contract_hash,
        "features": records,
    }
    _validate_capabilities(profile, _device(catalog), catalog.contract_hash)
    return profile


def _validate_capabilities(value: object, device: dict[str, object], catalog_hash: object) -> None:
    profile = _shape(value, "schemaVersion profileId device catalogHash features", "capabilities")
    if profile["schemaVersion"] != CAPABILITIES_VERSION:
        raise ResourceError("capabilities.schemaVersion non pris en charge")
    _text(profile["profileId"], "capabilities.profileId")
    if profile["device"] != device or profile["catalogHash"] != catalog_hash:
        raise ResourceError("capabilities : appareil ou contrat catalogue différent")
    identifiers: set[str] = set()
    for index, item in enumerate(_list(profile["features"], "capabilities.features")):
        path = f"capabilities.features[{index}]"
        feature = _shape(item, "id status scope value evidence", path)
        identifier = cast(str, _text(feature["id"], f"{path}.id"))
        if identifier in identifiers:
            raise ResourceError(f"{path}.id répété")
        identifiers.add(identifier)
        status = _choice(feature["status"], "supported refused unknown", f"{path}.status")
        _choice(feature["scope"], "rig global transient", f"{path}.scope")
        _json(feature["value"], f"{path}.value")
        evidence = _list(feature["evidence"], f"{path}.evidence")
        if status != "unknown" and not evidence:
            raise ResourceError(f"{path}.evidence requis ; le firmware seul ne qualifie rien")
        if status == "unknown" and feature["value"] is not None:
            raise ResourceError(f"{path}.value doit rester null pour une capacité inconnue")
        for proof_index, raw in enumerate(evidence):
            proof_path = f"{path}.evidence[{proof_index}]"
            proof = _shape(
                raw, "kind reference capturedAt product firmware catalogHash", proof_path
            )
            _choice(proof["kind"], "manual hardware_observation simulation", f"{proof_path}.kind")
            _text(proof["reference"], f"{proof_path}.reference")
            _time(proof["capturedAt"], f"{proof_path}.capturedAt", required=True)
            _text(proof["firmware"], f"{proof_path}.firmware")
            if proof["product"] != device["product"] or proof["catalogHash"] != catalog_hash:
                raise ResourceError(f"{proof_path} vise un autre produit ou contrat catalogue")
            if proof["kind"] == "hardware_observation" and proof["firmware"] != device["firmware"]:
                raise ResourceError(f"{proof_path} : observation d'un autre firmware à requalifier")


def preset_resource(
    module: str,
    name: str,
    *,
    identity: str | None = None,
    values: dict[str, object] | None = None,
    affected_controls: Sequence[str] | None = None,
    dependencies: Sequence[str] = (),
    availability: str = "known",
    origin: str = "local_export",
    reference: str = "provided-export",
    captured_at: str | None = None,
) -> dict[str, object]:
    """Describe a block preset; its name never substitutes for its contents.

    ``affected_controls`` must explicitly include indirect parameter effects.
    Omitting it retains unknown scope even when exported values are available.
    """
    content: dict[str, object] | None = None
    if values is not None:
        content = {
            "values": deepcopy(values),
            "affectedControls": list(affected_controls) if affected_controls is not None else None,
            "dependencies": list(dependencies),
        }
    elif affected_controls is not None or dependencies:
        raise ResourceError("Preset sans contenu : portée et dépendances ne sont pas connues")
    record: dict[str, object] = {
        "id": identity or f"preset:{module}:{name}",
        "name": name,
        "module": module,
        "availability": availability,
        "content": content,
        "contentHash": content_hash(content) if content is not None else None,
        "provenance": _provenance(origin, reference, captured_at),
    }
    _validate_record(record, "blockPresets", "preset")
    return record


def asset_resource(
    kind: str,
    name: str,
    *,
    identity: str,
    content_hash: str | None = None,
    availability: str = "unknown",
    role: str = "unknown",
    quality: str = "unknown",
    calibration: dict[str, object] | None = None,
    resident_units: int = 1,
    origin: str = "local_export",
    reference: str = "provided-export",
    captured_at: str | None = None,
) -> dict[str, object]:
    """Describe a NAM/IR file using its actual byte hash and declared metadata.

    ``residentUnits`` counts resident captures independently of bypass. DSP cost
    remains unknown; this integer is not a CPU estimate or a firmware capacity.
    """
    record: dict[str, object] = {
        "id": identity,
        "name": name,
        "kind": kind,
        "availability": availability,
        "contentHash": content_hash,
        "metadata": {
            "role": role,
            "quality": quality,
            "calibration": deepcopy(calibration),
            "residentUnits": resident_units,
        },
        "provenance": _provenance(origin, reference, captured_at),
    }
    _validate_record(record, "assets", "asset")
    return record


def rig_resource_from_snapshot(
    snapshot: RigSnapshot,
    *,
    origin: str = "local_export",
    reference: str = "provided-snapshot",
) -> dict[str, object]:
    """Retain one supplied snapshot, marking unresolved or incomplete reads as partial."""
    source = snapshot.to_json()
    complete = (
        len(snapshot.chain) == 14
        and not snapshot.unresolved_modules
        and bool(snapshot.footswitch)
        and bool(snapshot.rig_settings)
        and all(
            snapshot.blocks.get(slot.module_name.replace(" ", "_"))
            for slot in snapshot.chain
            if slot.module_type != 0
        )
    )
    content = {
        key: source[key]
        for key in ("chain", "blocks", "rigSettings", "footswitch", "unresolvedModules")
    }
    content["captureStatus"] = "complete" if complete else "partial"
    record: dict[str, object] = {
        "id": f"rig:{snapshot.rig_id}",
        "name": snapshot.rig_name,
        "nativeId": snapshot.rig_id,
        "availability": "known",
        "content": content,
        "contentHash": content_hash(content),
        "provenance": _provenance(origin, reference, snapshot.captured_at),
    }
    _validate_record(record, "rigs", "rig")
    return record


def _validate_record(value: object, kind: str, path: str) -> dict[str, object]:
    extra = {
        "models": "moduleType category parameters",
        "blockPresets": "module content",
        "rigs": "nativeId content",
        "assets": "kind metadata",
    }[kind]
    record = _shape(value, f"{_COMMON} {extra}", path)
    for name in ("id", "name"):
        _text(record[name], f"{path}.{name}")
    _choice(record["availability"], "known unknown missing", f"{path}.availability")
    _hash(record["contentHash"], f"{path}.contentHash", nullable=True)
    _validate_origin(record["provenance"], f"{path}.provenance")
    if kind == "models":
        _integer(record["moduleType"], f"{path}.moduleType")
        _text(record["category"], f"{path}.category", nullable=True)
        parameters = record["parameters"]
        if parameters is not None:
            names: set[str] = set()
            for index, raw in enumerate(_list(parameters, f"{path}.parameters")):
                param_path = f"{path}.parameters[{index}]"
                param = _shape(
                    raw,
                    "name type minimum maximum unit grid normalizeAlgo options "
                    "readOnly safelyWritable",
                    param_path,
                )
                name = cast(str, _text(param["name"], f"{param_path}.name"))
                if name in names:
                    raise ResourceError(f"{param_path}.name répété")
                names.add(name)
                _text(param["type"], f"{param_path}.type")
                _text(param["unit"], f"{param_path}.unit", nullable=True)
                if any(
                    not isinstance(option, str)
                    for option in _list(param["options"], f"{param_path}.options")
                ):
                    raise ResourceError(f"{param_path}.options doit contenir des libellés textuels")
                for bound in ("minimum", "maximum", "grid"):
                    if param[bound] is not None:
                        _number(param[bound], f"{param_path}.{bound}", minimum=-float("inf"))
                if param["normalizeAlgo"] is not None:
                    _integer(param["normalizeAlgo"], f"{param_path}.normalizeAlgo")
                if any(not isinstance(param[key], bool) for key in ("readOnly", "safelyWritable")):
                    raise ResourceError(f"{param_path} : indicateurs d'écriture non booléens")
            if record["contentHash"] != content_hash(parameters):
                raise ResourceError(f"{path}.contentHash ne correspond pas aux paramètres")
        elif record["contentHash"] is not None or record["availability"] == "known":
            raise ResourceError(f"{path} : modèle sans schéma ne peut être déclaré connu")
    elif kind in {"blockPresets", "rigs"}:
        _text(record["module" if kind == "blockPresets" else "nativeId"], path)
        if kind == "rigs" and record["id"] != f"rig:{record['nativeId']}":
            raise ResourceError(f"{path}.id ne correspond pas à l'identité native du rig")
        content = record["content"]
        if content is None:
            if record["contentHash"] is not None:
                raise ResourceError(f"{path}.contentHash ne prouve pas un contenu absent")
            return record
        if kind == "blockPresets":
            preset = _shape(content, "values affectedControls dependencies", f"{path}.content")
            if not isinstance(preset["values"], dict):
                raise ResourceError(f"{path}.content.values doit être un objet")
            values = cast(dict[str, object], preset["values"])
            for key, item in values.items():
                _text(key, f"{path}.content.values.key")
                if item is None or not isinstance(item, (str, bool, int, float)):
                    raise ResourceError(f"{path}.content.values.{key} doit être scalaire")
                _json(item, f"{path}.content.values.{key}")
            if preset["affectedControls"] is not None:
                controls = _texts(preset["affectedControls"], f"{path}.content.affectedControls")
                if not set(values) <= set(controls):
                    raise ResourceError(f"{path}.content.affectedControls omet des valeurs")
            _texts(preset["dependencies"], f"{path}.content.dependencies")
        else:
            rig = _shape(
                content,
                "chain blocks rigSettings footswitch unresolvedModules captureStatus",
                f"{path}.content",
            )
            _choice(rig["captureStatus"], "complete partial", f"{path}.content.captureStatus")
            chain = _list(rig["chain"], f"{path}.content.chain")
            slots: set[int] = set()
            for index, raw in enumerate(chain):
                slot = _shape(raw, "slot moduleType module", f"{path}.content.chain[{index}]")
                number = _integer(slot["slot"], "chain.slot", minimum=1)
                if number > 14 or number in slots:
                    raise ResourceError(f"{path}.content.chain : slot répété ou hors 1..14")
                slots.add(number)
                _integer(slot["moduleType"], "chain.moduleType")
                _text(slot["module"], "chain.module")
            unresolved = _texts(rig["unresolvedModules"], f"{path}.content.unresolvedModules")
            for field in ("blocks", "rigSettings", "footswitch"):
                if not isinstance(rig[field], dict):
                    raise ResourceError(f"{path}.content.{field} doit être un objet")
                _json(rig[field], f"{path}.content.{field}")
            if rig["captureStatus"] == "complete":
                blocks = cast(dict[str, object], rig["blocks"])
                uncaptured = any(
                    not blocks.get(str(entry["module"]).replace(" ", "_"))
                    for entry in cast(list[dict[str, object]], chain)
                    if entry["moduleType"] != 0
                )
                if (
                    len(slots) != 14
                    or unresolved
                    or not rig["footswitch"]
                    or not rig["rigSettings"]
                    or uncaptured
                ):
                    raise ResourceError(f"{path}.content.captureStatus : capture incomplète")
        if record["contentHash"] != content_hash(content):
            raise ResourceError(f"{path}.contentHash ne correspond pas au contenu")
    else:
        _choice(record["kind"], "nam ir clone convolution", f"{path}.kind")
        meta = _shape(
            record["metadata"], "role quality calibration residentUnits", f"{path}.metadata"
        )
        _choice(meta["role"], "amp_only full_chain cabinet effect unknown", f"{path}.metadata.role")
        _choice(
            meta["quality"], "A2Full A2Lite A1 unknown not_applicable", f"{path}.metadata.quality"
        )
        _integer(meta["residentUnits"], f"{path}.metadata.residentUnits", minimum=1)
        if record["kind"] == "nam" and meta["quality"] == "not_applicable":
            raise ResourceError(f"{path}.metadata.quality : qualité NAM requise ou inconnue")
        if record["kind"] != "nam" and meta["quality"] not in {"unknown", "not_applicable"}:
            raise ResourceError(f"{path}.metadata.quality : qualité NAM réservée aux assets NAM")
        if meta["calibration"] is not None:
            cal = _shape(meta["calibration"], "inputDb outputDb reference", f"{path}.calibration")
            for key in ("inputDb", "outputDb"):
                _number(cal[key], f"{path}.calibration.{key}", minimum=-float("inf"))
            _text(cal["reference"], f"{path}.calibration.reference")
    return record


def validate_resources_document(document: object) -> list[str]:
    """Return localized contract errors; validity alone never qualifies hardware."""
    try:
        doc = _shape(
            document,
            "schemaVersion device catalogHash models blockPresets rigs assets "
            "capabilities limitations",
            "resources",
        )
        if doc["schemaVersion"] != SCHEMA_VERSION:
            raise ResourceError("resources.schemaVersion non pris en charge")
        device = _shape(doc["device"], "id name product firmware", "device")
        if device["id"] != "headrush-core":
            raise ResourceError("device.id doit être headrush-core")
        for key in ("name", "product", "firmware"):
            _text(device[key], f"device.{key}")
        _hash(doc["catalogHash"], "catalogHash")
        identifiers: set[str] = set()
        model_types: set[int] = set()
        model_names: dict[str, int] = {}
        for kind in _KINDS:
            for index, item in enumerate(_list(doc[kind], kind)):
                path = f"{kind}[{index}]"
                record = _validate_record(item, kind, path)
                identity = cast(str, record["id"])
                if identity in identifiers:
                    raise ResourceError(f"{path}.id : identité répétée, nom seul insuffisant")
                identifiers.add(identity)
                if kind == "models":
                    if identity != f"model:{record['name']}":
                        raise ResourceError(f"{path}.id ne correspond pas au nom exact du modèle")
                    native = cast(int, record["moduleType"])
                    if native in model_types:
                        raise ResourceError(f"{path}.moduleType : identifiant natif répété")
                    model_types.add(native)
                    model_names[cast(str, record["name"])] = native
                if kind == "rigs" and isinstance(record["content"], dict):
                    for slot in cast(list[dict[str, object]], record["content"]["chain"]):
                        module, native = str(slot["module"]), cast(int, slot["moduleType"])
                        if native != 0 and model_names.get(module) != native:
                            raise ResourceError(f"{path}.content.chain : modèle et index divergent")
                        if native == 0 and module in model_names:
                            raise ResourceError(f"{path}.content.chain : modèle dans un slot vide")
        _validate_capabilities(doc["capabilities"], device, doc["catalogHash"])
        _texts(doc["limitations"], "limitations")
    except (ResourceError, RecursionError) as exc:
        return [str(exc)]
    return []


def resources_from_catalog(
    catalog: Catalog,
    *,
    presets: Sequence[dict[str, object]] = (),
    rigs: Sequence[dict[str, object]] = (),
    assets: Sequence[dict[str, object]] = (),
    capabilities: dict[str, object] | None = None,
) -> dict[str, object]:
    """Index a supplied catalogue and explicit exports; never discover device files."""
    models: list[dict[str, object]] = []
    for native_id, name in enumerate(catalog.module_types):
        if native_id == 0 or not name:
            continue
        block = catalog.block(name)
        parameters: list[dict[str, object]] | None = None
        if block is not None:
            parameters = [
                {
                    "name": p.name,
                    "type": p.type,
                    "minimum": p.minimum,
                    "maximum": p.maximum,
                    "unit": p.unit_format,
                    "grid": p.grid,
                    "normalizeAlgo": p.normalize_algo,
                    "options": list(p.options),
                    "readOnly": p.read_only,
                    "safelyWritable": p.is_writable_safely,
                }
                for p in block.params
            ]
        base_name = name[:-2] if name.endswith(" 2") else name
        category = next(
            (key for key, names in catalog.category_blocks.items() if base_name in names), None
        )
        models.append(
            {
                "id": f"model:{name}",
                "name": name,
                "moduleType": native_id,
                "category": category,
                "parameters": parameters,
                "availability": "known" if parameters is not None else "unknown",
                "contentHash": content_hash(parameters) if parameters is not None else None,
                "provenance": _provenance("catalog", catalog.contract_hash, None),
            }
        )
    document: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "device": _device(catalog),
        "catalogHash": catalog.contract_hash,
        "models": models,
        "blockPresets": deepcopy(list(presets)),
        "rigs": deepcopy(list(rigs)),
        "assets": deepcopy(list(assets)),
        "capabilities": deepcopy(capabilities)
        if capabilities is not None
        else capability_profile(catalog),
        "limitations": [
            "Catalogue fourni ; compatibilité actuelle à revalider avant écriture.",
            "Métadonnées des paramètres sans garantie de leurs valeurs initiales ni applicabilité.",
            "Un nom de preset ou de fichier ne prouve ni son contenu ni son résultat sonore.",
            "Aucun budget DSP ou geste matériel n'est qualifié par cet inventaire.",
        ],
    }
    errors = validate_resources_document(document)
    if errors:
        raise ResourceError("\n".join(errors))
    return document


def collect_resources(
    transport: DeviceTransport,
    catalog: Catalog,
    *,
    preset_modules: Sequence[str] = (),
    include_loaded_rig: bool = True,
) -> dict[str, object]:
    """Collect names and the current rig using only read-only transport operations.

    No rig is loaded to inspect its contents. Two snapshots and before/after rig
    identities detect visible drift; this is not an atomic device transaction.
    Reads never promote scene, footswitch or preset behavior to qualified status.
    """
    requested = list(preset_modules)
    if any(
        not isinstance(module, str) or catalog.module_type_id(module) in {None, 0}
        for module in requested
    ):
        raise ResourceError("preset_modules contient un modèle absent du catalogue")
    if len(requested) > 64 or len(set(requested)) != len(requested):
        raise ResourceError("preset_modules : maximum 64 types distincts par collecte")
    if not isinstance(include_loaded_rig, bool):
        raise ResourceError("include_loaded_rig doit être un booléen")
    stamp = datetime.now(UTC).isoformat(timespec="seconds")
    before = transport.properties("/Evil/API/Rigs")
    gui = transport.properties("/Evil/Gui")
    live_modules = transport.properties("/Evil/API/Blocks").get("ModuleTypes")
    if (
        before.get("product") != catalog.product
        or not isinstance(live_modules, list)
        or tuple(live_modules[: len(catalog.module_types)]) != catalog.module_types
    ):
        raise ResourceError("Le produit ou les identifiants de modèle ont changé")
    if include_loaded_rig:
        _validate_live_chain(transport, live_modules)
    first = capture_rig(transport) if include_loaded_rig else None
    presets: list[dict[str, object]] = []
    for module in requested:
        names = transport.query("/Evil/API/Blocks", "blockPresets", [module])
        if not isinstance(names, list) or any(not isinstance(name, str) for name in names):
            raise ResourceError(f"blockPresets({module}) : réponse non qualifiée")
        for name in names:
            presets.append(
                preset_resource(
                    module,
                    name,
                    origin="device_read",
                    reference=f"blockPresets:{module}",
                    captured_at=stamp,
                )
            )
    second = capture_rig(transport) if include_loaded_rig else None
    after = transport.properties("/Evil/API/Rigs")
    gui_after = transport.properties("/Evil/Gui")
    modules_after = transport.properties("/Evil/API/Blocks").get("ModuleTypes")
    if (
        any(gui.get(key) != gui_after.get(key) for key in ("AppVersion", "DeviceName"))
        or live_modules != modules_after
    ):
        raise ResourceError("Identité ou catalogue appareil modifié pendant la collecte")
    if any(
        before.get(key) != after.get(key)
        for key in ("loadedID", "loadedName", "product", "AllRigIds", "AllRigNames")
    ):
        raise ResourceError("Le rig chargé a changé pendant l'inventaire ; relire sans mutation")
    if (
        first is not None
        and second is not None
        and (
            first.rig_id != before.get("loadedID")
            or second.rig_id != after.get("loadedID")
            or first.identity != second.identity
            or first.chain != second.chain
            or first.unresolved_modules != second.unresolved_modules
            or diff_snapshots(first, second)
        )
    ):
        raise ResourceError("Capture incohérente : état du rig modifié pendant l'inventaire")
    if include_loaded_rig:
        _validate_live_chain(transport, live_modules)
    ids, names = before.get("AllRigIds"), before.get("AllRigNames")
    if not isinstance(ids, list) or not isinstance(names, list) or len(ids) != len(names):
        raise ResourceError("Inventaire de rigs incomplet : GUID et noms non alignés")
    if second is not None and second.rig_id not in ids:
        raise ResourceError("Le rig chargé ne possède pas d'identité dans la bibliothèque")
    rigs: list[dict[str, object]] = []
    for native_id, name in zip(ids, names):
        if not isinstance(native_id, str) or not isinstance(name, str):
            raise ResourceError("Inventaire de rigs : identité non textuelle")
        if second is not None and native_id == second.rig_id:
            rigs.append(
                rig_resource_from_snapshot(
                    second, origin="device_read", reference="loaded-rig-double-read"
                )
            )
        else:
            rigs.append(
                {
                    "id": f"rig:{native_id}",
                    "name": name,
                    "nativeId": native_id,
                    "availability": "known",
                    "content": None,
                    "contentHash": None,
                    "provenance": _provenance("device_read", "AllRigIds/AllRigNames", stamp),
                }
            )
    document = resources_from_catalog(catalog, presets=presets, rigs=rigs)
    # Keep the live firmware as context, without deriving a single new capability.
    firmware = gui.get("AppVersion")
    if not isinstance(firmware, str) or not firmware:
        raise ResourceError("Identité firmware absente de la lecture appareil")
    cast(dict[str, object], document["device"])["firmware"] = firmware
    device_name = gui.get("DeviceName")
    _text(device_name, "device.name")
    cast(dict[str, object], document["device"])["name"] = device_name
    profile = cast(dict[str, object], document["capabilities"])
    cast(dict[str, object], profile["device"])["firmware"] = firmware
    cast(dict[str, object], profile["device"])["name"] = device_name
    errors = validate_resources_document(document)
    if errors:
        raise ResourceError("\n".join(errors))
    return document


def _validate_live_chain(transport: DeviceTransport, modules: list[object]) -> None:
    chain = transport.properties("/Evil/Engine/Patch/Chain")
    for index in range(1, 15):
        native = chain.get(f"ModuleType{index}")
        if (
            isinstance(native, bool)
            or not isinstance(native, int)
            or not 0 <= native < len(modules)
        ):
            raise ResourceError(f"Chain.ModuleType{index} absent ou invalide : capture incomplète")


def resolve_resources(
    document: object,
    *,
    model_ids: Sequence[str] = (),
    preset_ids: Sequence[str] = (),
    rig_ids: Sequence[str] = (),
    asset_ids: Sequence[str] = (),
) -> dict[str, object]:
    """Resolve exact identities and transitive preset dependencies without name guessing.

    Returns ``ready,resolved,missing,unknown,errors``. ``ready`` means resource
    data is usable, not that a performance compiles or has been tested on hardware.
    """
    errors = validate_resources_document(document)
    if errors:
        raise ResourceError("\n".join(errors))
    doc = cast(dict[str, object], document)
    records: dict[str, tuple[str, dict[str, object]]] = {}
    for kind in _KINDS:
        for record in cast(list[dict[str, object]], doc[kind]):
            records[str(record["id"])] = kind, record
    pending: list[tuple[str, str, tuple[str, ...]]] = [
        (kind, identity, ())
        for kind, identities in zip(_KINDS, (model_ids, preset_ids, rig_ids, asset_ids))
        for identity in identities
    ]
    resolved: list[str] = []
    missing: list[str] = []
    unknown: list[str] = []
    seen: set[str] = set()
    while pending:
        kind, identity, ancestors = pending.pop()
        if not isinstance(identity, str):
            raise ResourceError("Les dépendances doivent être des identifiants textuels")
        if identity in ancestors:
            errors.append(f"{identity} : cycle de dépendances de ressources")
            continue
        entry = records.get(identity)
        if entry is not None and kind != "any" and entry[0] != kind:
            errors.append(f"{identity} n'est pas une ressource {kind}")
            continue
        if identity in seen:
            continue
        seen.add(identity)
        if entry is None or entry[1]["availability"] == "missing":
            missing.append(identity)
            continue
        resource_kind, record = entry
        known = record["availability"] == "known" and record["contentHash"] is not None
        if resource_kind in {"blockPresets", "rigs"}:
            content = record["content"]
            known = known and isinstance(content, dict)
            if isinstance(content, dict):
                if resource_kind == "blockPresets":
                    known = known and content["affectedControls"] is not None
                    pending.extend(
                        ("any", item, (*ancestors, identity))
                        for item in cast(list[str], content["dependencies"])
                    )
                    module_id = f"model:{record['module']}"
                    pending.append(("models", module_id, (*ancestors, identity)))
                else:
                    known = known and content["captureStatus"] == "complete"
                    for slot in cast(list[dict[str, object]], content["chain"]):
                        if slot["moduleType"] != 0:
                            pending.append(
                                ("models", f"model:{slot['module']}", (*ancestors, identity))
                            )
        if resource_kind == "assets":
            meta = cast(dict[str, object], record["metadata"])
            known = known and meta["role"] != "unknown"
            if record["kind"] == "nam":
                known = known and meta["quality"] != "unknown" and meta["calibration"] is not None
        (resolved if known else unknown).append(identity)
    return {
        "ready": not (missing or unknown or errors),
        "resolved": sorted(resolved),
        "missing": sorted(missing),
        "unknown": sorted(unknown),
        "errors": errors,
    }
