"""Strict, offline contract for the chain-only HeadRush binding format.

Descriptive fields are retained for the musician. Every other accepted field
must be consumed by the planner; future performance features cannot silently
enter this format before their compiler exists.
"""

from __future__ import annotations

import json
import math

#: Version new documents declare. v2 adds two things to the chain-only v1:
#:
#: * ``blocks[].files``: the NAM/IR library selections of a block, kept apart
#:   from ``params`` because they are written first and confirmed differently
#:   (the device clears ``FileMissing`` once the file is loaded);
#: * ``scenes``: named footswitch scenes, each naming which of the rig's own
#:   blocks go on and off for a part of the song.
#:
#: Both are compiled. Nothing else about performance is: see
#: :mod:`fretwise.devices.headrush_core.scenes` for what a scene deliberately
#: leaves out.
BINDING_SCHEMA_VERSION = "fretwise.device.binding.v2"
STUDIO_BINDING_SCHEMA_VERSION = "rigstudio.headrush.binding.v1"

#: Earlier versions still accepted for reading. A v1 document is chain-only by
#: definition, so carrying ``files`` or ``scenes`` in one is refused rather than
#: honoured: an older reader would drop them without a word.
LEGACY_BINDING_SCHEMAS = ("fretwise.device.binding.v1",)

#: Every version this build can read.
SUPPORTED_BINDING_SCHEMAS = (BINDING_SCHEMA_VERSION, *LEGACY_BINDING_SCHEMAS,
                             STUDIO_BINDING_SCHEMA_VERSION)

#: Most files a single block may select. Observed blocks expose at most two
#: selectors (``LoadedClone``/``LoadedClone2``, ``IR``/``IR2``).
MAX_BLOCK_FILES = 2

#: The device exposes ten footswitch assignments, so ten scenes at most.
MAX_SCENES = 10

#: Blocks one scene may name per state. A rig holds fourteen slots.
MAX_SCENE_TARGETS = 14

_ROOT_FIELDS = frozenset({
    "schemaVersion", "device", "rig", "song", "tone", "confidence", "sources", "blocks",
    "scenes",
})
_ROOT_FIELDS_V1 = _ROOT_FIELDS - {"scenes"}
_SCENE_FIELDS = frozenset({"name", "why", "on", "off"})
_SECTION_FIELDS = {
    "device": frozenset({"deviceId", "appVersion"}),
    "rig": frozenset({"name", "programChange"}),
    "song": frozenset({"artist", "title"}),
    "tone": frozenset({"summary", "mustHave", "avoid"}),
}
_BLOCK_FIELDS = frozenset({"module", "why", "params", "files"})
_BLOCK_FIELDS_V1 = _BLOCK_FIELDS - {"files"}
_CONFIDENCE = frozenset({"high", "medium/high", "medium", "low", "unknown"})


class BindingContractError(ValueError):
    """A JSON document cannot preserve an unambiguous binding intention."""


def _json_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise BindingContractError(f"clé JSON dupliquée : {key!r}")
        result[key] = value
    return result


def decode_binding_json(text: str) -> object:
    """Decode JSON without discarding duplicate fields from the supplied intent.

    Raises:
        BindingContractError: An object contains a duplicate field.
        json.JSONDecodeError: The input is not valid JSON.
    """
    decoded: object = json.loads(text, object_pairs_hook=_json_object)
    return decoded


def _unknown_fields(
    value: dict[object, object],
    allowed: frozenset[str],
    path: str,
    version: str = BINDING_SCHEMA_VERSION,
) -> list[str]:
    errors: list[str] = []
    for key in value:
        if not isinstance(key, str) or key not in allowed:
            name = key if isinstance(key, str) else repr(key)
            location = f"{path}.{name}" if path else name
            errors.append(
                f"{location} : champ non pris en charge par {version} ; "
                "aucune opération ne peut être compilée pour ce champ"
            )
    return errors


def _text_list(value: object, path: str) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        return [f"{path} doit être une liste de chaînes de texte"]
    return []


def _scenes(value: object) -> list[str]:
    """Check the shape of the scene list; module names are resolved by the planner."""
    if value is None:
        return []
    if not isinstance(value, list):
        return ["scenes doit être une liste d'objets JSON"]
    if len(value) > MAX_SCENES:
        return [f"scenes : au plus {MAX_SCENES} scènes, une par assignation de l'appareil"]
    errors: list[str] = []
    for index, raw in enumerate(value):
        path = f"scenes[{index}]"
        if not isinstance(raw, dict):
            errors.append(f"{path} doit être un objet JSON")
            continue
        name = raw.get("name")
        if not isinstance(name, str) or not name.strip():
            errors.append(f"{path}.name doit être un nom de scène non vide")
        if "why" in raw and not isinstance(raw["why"], str):
            errors.append(f"{path}.why doit être une chaîne de texte")
        for key in ("on", "off"):
            if key not in raw or raw[key] is None:
                continue
            listed = raw[key]
            if not isinstance(listed, list) or any(
                not isinstance(item, str) or not item.strip() for item in listed
            ):
                errors.append(f"{path}.{key} doit être une liste de noms de modules")
            elif len(listed) > MAX_SCENE_TARGETS:
                errors.append(f"{path}.{key} : au plus {MAX_SCENE_TARGETS} blocs")
    return errors


def _block_files(value: object, path: str) -> list[str]:
    """Check the shape of one block's selector map; presence is checked elsewhere."""
    if value is None:
        return []
    if not isinstance(value, dict) or not value:
        return [f"{path}.files doit être un objet JSON non vide de sélecteurs"]
    if len(value) > MAX_BLOCK_FILES:
        return [f"{path}.files : au plus {MAX_BLOCK_FILES} sélecteurs par bloc"]
    errors: list[str] = []
    for name, selected in value.items():
        if not isinstance(name, str) or not name.strip():
            errors.append(f"{path}.files : nom de sélecteur non valide")
            continue
        if not isinstance(selected, str) or not selected.strip():
            errors.append(f"{path}.files.{name} doit être un chemin de bibliothèque non vide")
    return errors


def declared_schema(document: object) -> str:
    """Return the schema a document declares, defaulting to the current version."""
    if isinstance(document, dict) and isinstance(document.get("schemaVersion"), str):
        return str(document["schemaVersion"])
    return BINDING_SCHEMA_VERSION


def unsupported_binding_fields(document: object) -> list[str]:
    """Return unsupported-field errors that automatic repair must not discard."""
    if not isinstance(document, dict):
        return []
    version = declared_schema(document)
    current = version in (BINDING_SCHEMA_VERSION, STUDIO_BINDING_SCHEMA_VERSION)
    root_fields = _ROOT_FIELDS | {"chainOrder"} if version == STUDIO_BINDING_SCHEMA_VERSION else (
        _ROOT_FIELDS if current else _ROOT_FIELDS_V1)
    errors = _unknown_fields(
        document, root_fields, "", version
    )
    for section, fields in _SECTION_FIELDS.items():
        value = document.get(section)
        if isinstance(value, dict):
            errors.extend(_unknown_fields(value, fields, section, version))
    allowed = _BLOCK_FIELDS if current else _BLOCK_FIELDS_V1
    blocks = document.get("blocks")
    if isinstance(blocks, list):
        for index, block in enumerate(blocks):
            if isinstance(block, dict):
                errors.extend(_unknown_fields(block, allowed, f"blocks[{index}]", version))
    scenes = document.get("scenes")
    if isinstance(scenes, list):
        for index, scene in enumerate(scenes):
            if isinstance(scene, dict):
                errors.extend(
                    _unknown_fields(scene, _SCENE_FIELDS, f"scenes[{index}]", version)
                )
    return errors


def validate_binding_document(document: object, *, require_blocks: bool = False) -> list[str]:
    """Return localized shape/value errors without modifying the document.

    Missing optional sections remain compatible with historical bindings and
    prompt defaults. Direct plans may omit blocks for Program Change allocation;
    LLM imports require a nonempty chain. Catalog resolution remains the planner's
    responsibility.
    """
    if not isinstance(document, dict):
        return ["la réponse doit être un objet JSON"]
    errors = unsupported_binding_fields(document)
    if document.get("schemaVersion") == STUDIO_BINDING_SCHEMA_VERSION:
        if document.get("chainOrder") != "as-listed":
            errors.append("chainOrder doit être 'as-listed' pour le binding RigStudio")
    if "schemaVersion" in document and document["schemaVersion"] not in SUPPORTED_BINDING_SCHEMAS:
        errors.append(
            "schemaVersion doit être l'une de " + ", ".join(repr(v) for v in
                                                            SUPPORTED_BINDING_SCHEMAS)
        )
    for section, fields in _SECTION_FIELDS.items():
        if section not in document:
            continue
        value = document[section]
        if not isinstance(value, dict):
            errors.append(f"{section} doit être un objet JSON")
            continue
        for name in sorted(fields - {"programChange", "mustHave", "avoid"}):
            if name in value and not isinstance(value[name], str):
                errors.append(f"{section}.{name} doit être une chaîne de texte")
        if section == "device" and "deviceId" in value and value["deviceId"] != "headrush-core":
            errors.append("device.deviceId doit être 'headrush-core'")
        if section == "rig":
            program_change = value.get("programChange")
            if program_change is not None and (
                isinstance(program_change, bool) or not isinstance(program_change, int)
                or not 0 <= program_change <= 127
            ):
                errors.append("rig.programChange doit être null ou un entier entre 0 et 127")
        if section == "tone":
            for name in ("mustHave", "avoid"):
                if name in value:
                    errors.extend(_text_list(value[name], f"tone.{name}"))
    if "confidence" in document and (
        not isinstance(document["confidence"], str) or document["confidence"] not in _CONFIDENCE
    ):
        errors.append("confidence doit être high, medium/high, medium, low ou unknown")
    if "sources" in document:
        errors.extend(_text_list(document["sources"], "sources"))
    errors.extend(_scenes(document.get("scenes")))
    blocks = document.get("blocks", [])
    if not isinstance(blocks, list) or (require_blocks and not blocks):
        qualifier = " non vide" if require_blocks else ""
        errors.append(f"blocks doit être une liste{qualifier} d'objets JSON")
        return errors
    for index, block in enumerate(blocks):
        path = f"blocks[{index}]"
        if not isinstance(block, dict):
            errors.append(f"{path} doit être un objet JSON")
            continue
        if not isinstance(block.get("module"), str) or not block["module"].strip():
            errors.append(f"{path}.module doit être un nom de module non vide")
        if "why" in block and not isinstance(block["why"], str):
            errors.append(f"{path}.why doit être une chaîne de texte")
        errors.extend(_block_files(block.get("files"), path))
        params = block.get("params", {})
        if not isinstance(params, dict):
            errors.append(f"{path}.params doit être un objet JSON")
            continue
        for name, value in params.items():
            if not isinstance(name, str) or not isinstance(value, (str, int, float, bool)):
                errors.append(f"{path}.params.{name} contient un nom ou une valeur non scalaire")
            elif isinstance(value, (int, float)) and not isinstance(value, bool):
                try:
                    finite = math.isfinite(value)
                except OverflowError:
                    finite = False
                if not finite:
                    errors.append(f"{path}.params.{name} doit être un nombre fini représentable")
    return errors
