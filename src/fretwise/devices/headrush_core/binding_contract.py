"""Strict, offline contract for the chain-only HeadRush binding format.

Descriptive fields are retained for the musician. Every other accepted field
must be consumed by the planner; future performance features cannot silently
enter this format before their compiler exists.
"""

from __future__ import annotations

import json
import math

BINDING_SCHEMA_VERSION = "fretwise.device.binding.v1"

_ROOT_FIELDS = frozenset({
    "schemaVersion", "device", "rig", "song", "tone", "confidence", "sources", "blocks",
})
_SECTION_FIELDS = {
    "device": frozenset({"deviceId", "appVersion"}),
    "rig": frozenset({"name", "programChange"}),
    "song": frozenset({"artist", "title"}),
    "tone": frozenset({"summary", "mustHave", "avoid"}),
}
_BLOCK_FIELDS = frozenset({"module", "why", "params"})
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


def _unknown_fields(value: dict[object, object], allowed: frozenset[str], path: str) -> list[str]:
    errors: list[str] = []
    for key in value:
        if not isinstance(key, str) or key not in allowed:
            name = key if isinstance(key, str) else repr(key)
            location = f"{path}.{name}" if path else name
            errors.append(
                f"{location} : champ non pris en charge par {BINDING_SCHEMA_VERSION} ; "
                "aucune opération ne peut être compilée pour ce champ"
            )
    return errors


def _text_list(value: object, path: str) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        return [f"{path} doit être une liste de chaînes de texte"]
    return []


def unsupported_binding_fields(document: object) -> list[str]:
    """Return unsupported-field errors that automatic repair must not discard."""
    if not isinstance(document, dict):
        return []
    errors = _unknown_fields(document, _ROOT_FIELDS, "")
    for section, fields in _SECTION_FIELDS.items():
        value = document.get(section)
        if isinstance(value, dict):
            errors.extend(_unknown_fields(value, fields, section))
    blocks = document.get("blocks")
    if isinstance(blocks, list):
        for index, block in enumerate(blocks):
            if isinstance(block, dict):
                errors.extend(_unknown_fields(block, _BLOCK_FIELDS, f"blocks[{index}]"))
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
    if "schemaVersion" in document and document["schemaVersion"] != BINDING_SCHEMA_VERSION:
        errors.append(f"schemaVersion doit être {BINDING_SCHEMA_VERSION!r}")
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
