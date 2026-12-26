"""Inspect local Valeton catalog metadata without inferring preset encodings."""

from __future__ import annotations

import json
import logging
import math
import re
from pathlib import Path
from typing import cast

from valeton_gp150_lab.files import identity, read_bounded

_LOGGER = logging.getLogger(__name__)
MAX_CATALOG_BYTES = 32 * 1024 * 1024
MAX_JSON_DEPTH = 64
MAX_JSON_NODES = 100_000
MAX_CATALOG_ISSUES = 10_000
_INTEGER = re.compile(r"[+-]?\d+\Z", re.ASCII)
_NUMBER = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\Z", re.ASCII)
_Issues = list[dict[str, object]]


class CatalogError(ValueError):
    """Raised when a catalog cannot be read completely and without ambiguity."""


def _issue(issues: _Issues, code: str, path: str, message: str) -> None:
    if len(issues) >= MAX_CATALOG_ISSUES:
        raise CatalogError(f"Catalog exceeds {MAX_CATALOG_ISSUES} anomalies; no partial analysis.")
    issues.append({"code": code, "path": path, "message": message})


def _reject_constant(value: str) -> object:
    raise CatalogError(f"Non-finite JSON constant: {value}")


def _json_float(value: str) -> float:
    result = float(value)
    if not math.isfinite(result):
        raise CatalogError(f"Non-finite JSON number: {value}")
    return result


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise CatalogError(f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result


def _check_structure(value: object) -> None:
    node_count = 0

    def visit(current: object, depth: int) -> None:
        nonlocal node_count
        node_count += 1
        if node_count > MAX_JSON_NODES:
            raise CatalogError(f"JSON exceeds {MAX_JSON_NODES} nodes; no partial analysis.")
        if depth > MAX_JSON_DEPTH:
            raise CatalogError(f"JSON nesting exceeds {MAX_JSON_DEPTH}")
        if isinstance(current, dict):
            for child in cast(dict[str, object], current).values():
                visit(child, depth + 1)
        elif isinstance(current, list):
            for child in cast(list[object], current):
                visit(child, depth + 1)

    visit(value, 0)


def _mapping(value: object, path: str, issues: _Issues) -> dict[str, object] | None:
    if not isinstance(value, dict):
        _issue(issues, "invalid_object", path, "Expected an object; source value is preserved.")
        return None
    # json.loads only creates string-keyed dictionaries; keep unknown values opaque.
    return cast(dict[str, object], value)


def _items(value: object, path: str, issues: _Issues) -> list[object]:
    if not isinstance(value, list):
        _issue(issues, "invalid_array", path, "Expected an array; source value is preserved.")
        return []
    return cast(list[object], value)


def _number(value: object) -> int | float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        stripped = value.strip()
        if _INTEGER.fullmatch(stripped):
            try:
                return int(stripped)
            except ValueError:
                return None
        if _NUMBER.fullmatch(stripped):
            result = float(stripped)
            return result if math.isfinite(result) else None
    return None


def _numeric_field(
    source: dict[str, object], key: str, path: str, issues: _Issues
) -> int | float | None:
    result = _number(source.get(key))
    if result is None:
        _issue(issues, "invalid_numeric_field", f"{path}.{key}", "Expected a finite number.")
    return result


def _integer_field(source: dict[str, object], key: str, path: str, issues: _Issues) -> int | None:
    number = _number(source.get(key))
    if number is None or (isinstance(number, float) and not number.is_integer()):
        _issue(issues, "invalid_integer_field", f"{path}.{key}", "Expected an integer.")
        return None
    return int(number)


def _identifier(
    source: dict[str, object], key: str, path: str, seen: set[int], issues: _Issues
) -> int | None:
    number = _integer_field(source, key, path, issues)
    if number is not None:
        if number < 0:
            _issue(issues, "negative_identifier", f"{path}.{key}", "Identifier is negative.")
        if number in seen:
            _issue(issues, "duplicate_identifier", f"{path}.{key}", "Duplicate in this scope.")
        seen.add(number)
    return number


def _labels(text: object) -> list[str]:
    if not isinstance(text, str):
        return []
    if "," in text or "、" in text:
        return [part.strip() for part in re.split("[,、]", text)]
    # Do not split musical fractions, +/- labels, or ranges on slash/hyphen.
    if text.strip().casefold() in {"off/on", "on/off"}:
        return [part.strip() for part in text.split("/")]
    return []


def _parameter(
    raw: dict[str, object], path: str, seen: set[int], issues: _Issues
) -> dict[str, object]:
    alg_id = _identifier(raw, "algId", path, seen, issues)
    minimum = _numeric_field(raw, "min", path, issues)
    maximum = _numeric_field(raw, "max", path, issues)
    default = _numeric_field(raw, "defaultValue", path, issues)
    step = _numeric_field(raw, "step", path, issues)
    if minimum is not None and maximum is not None and minimum > maximum:
        _issue(issues, "reversed_bounds", path, "Minimum exceeds maximum.")
    if default is not None and (
        (minimum is not None and default < minimum) or (maximum is not None and default > maximum)
    ):
        _issue(issues, "default_outside_bounds", path, "Default lies outside declared bounds.")
    if step is not None and step <= 0:
        _issue(issues, "non_positive_step", f"{path}.step", "Step must be positive.")

    displays: list[dict[str, object]] = []
    for index, candidate in enumerate(_items(raw.get("show"), f"{path}.show", issues)):
        display_path = f"{path}.show[{index}]"
        display = _mapping(candidate, display_path, issues)
        if display is not None:
            displays.append(
                {
                    "source_path": display_path,
                    "conversion_code": display.get("code"),
                    "minimum": _numeric_field(display, "min", display_path, issues),
                    "maximum": _numeric_field(display, "max", display_path, issues),
                    "range_text": display.get("range"),
                    "display_text": display.get("showValue"),
                }
            )

    label_candidates: list[dict[str, object]] = []
    texts: list[tuple[str, object]] = [(f"{path}.valueRange", raw.get("valueRange"))]
    for display in displays:
        texts.append((f"{display['source_path']}.showValue", display.get("display_text")))
    for label_path, text in texts:
        labels = _labels(text)
        if labels:
            label_candidates.append({"source_path": label_path, "labels": labels})
            if any(not label for label in labels):
                _issue(issues, "empty_enum_label", label_path, "Candidate enum has empty labels.")
            if (
                isinstance(minimum, int)
                and isinstance(maximum, int)
                and step == 1
                and maximum >= minimum
                and len(labels) != maximum - minimum + 1
            ):
                _issue(
                    issues,
                    "enum_cardinality_mismatch",
                    label_path,
                    "Label count differs from the declared integer range; mapping is unverified.",
                )
    return {
        "source_path": path,
        "alg_id": alg_id,
        "name": raw.get("name"),
        "default": default,
        "minimum": minimum,
        "maximum": maximum,
        "step": step,
        "range_text": raw.get("valueRange"),
        "sync": _integer_field(raw, "sync", path, issues),
        "widget_type": _integer_field(raw, "widgetType", path, issues),
        "conversion_code": raw.get("code"),
        "displays": displays,
        "enum_label_candidates": label_candidates,
        "enum_mapping_status": "unverified",
        "conversion_semantics_status": "unverified",
    }


def _variant(
    raw: dict[str, object], path: str, seen: set[int], issues: _Issues
) -> dict[str, object]:
    fxid = _identifier(raw, "fxid", path, seen, issues)
    parameters: list[dict[str, object]] = []
    parameter_ids: set[int] = set()
    for index, candidate in enumerate(_items(raw.get("alg"), f"{path}.alg", issues)):
        parameter_path = f"{path}.alg[{index}]"
        parameter = _mapping(candidate, parameter_path, issues)
        if parameter is not None:
            parameters.append(_parameter(parameter, parameter_path, parameter_ids, issues))
    return {
        "source_path": path,
        "fxid": fxid,
        "fxid_hex": f"0x{fxid:08X}" if fxid is not None and fxid >= 0 else None,
        "title": raw.get("fxtitle"),
        "name": raw.get("name"),
        "type": raw.get("type"),
        "origin": raw.get("origin"),
        "signal_processing": raw.get("signalProcessing"),
        "audio_channel": raw.get("audioChannel"),
        "association_id": raw.get("associationId"),
        "parameters": parameters,
    }


def analyze_catalog(path: Path) -> dict[str, object]:
    """Read a local catalog and return normalized metadata with complete source data.

    Args:
        path: UTF-8 JSON catalog exported from or installed with Valeton Suite.

    Returns:
        JSON-serializable report including provenance, normalized modules, anomalies,
        and the complete parsed source document. IDs, conversion codes and enum
        labels are catalog observations, not verified preset or MIDI encodings.

    Raises:
        CatalogError: If reading, decoding, size, node/issue budgets, depth, JSON
            uniqueness, or root validation fails. Malformed nested records remain
            in the source document and are reported rather than silently discarded.
    """
    try:
        payload = read_bounded(path, limit=MAX_CATALOG_BYTES)
        document: object = json.loads(
            payload.decode("utf-8-sig"),
            parse_constant=_reject_constant,
            parse_float=_json_float,
            object_pairs_hook=_unique_object,
        )
        _check_structure(document)
        if not isinstance(document, dict):
            raise CatalogError("Catalog root must be a JSON object.")
    except (OSError, UnicodeError, ValueError, RecursionError) as error:
        _LOGGER.error("Cannot analyze catalog %s: %s", path, error)
        raise CatalogError(f"Cannot analyze catalog {path}: {error}") from error

    source = cast(dict[str, object], document)
    issues: _Issues = []
    modules: list[dict[str, object]] = []
    module_ids: set[int] = set()
    variant_count = 0
    parameter_count = 0
    for index, candidate in enumerate(_items(source.get("modules"), "$.modules", issues)):
        module_path = f"$.modules[{index}]"
        module = _mapping(candidate, module_path, issues)
        if module is None:
            continue
        module_id = _identifier(module, "moduleId", module_path, module_ids, issues)
        variants: list[dict[str, object]] = []
        variant_ids: set[int] = set()
        for variant_index, value in enumerate(
            _items(module.get("module"), f"{module_path}.module", issues)
        ):
            variant_path = f"{module_path}.module[{variant_index}]"
            variant = _mapping(value, variant_path, issues)
            if variant is not None:
                normalized = _variant(variant, variant_path, variant_ids, issues)
                variants.append(normalized)
                parameter_count += len(cast(list[dict[str, object]], normalized["parameters"]))
        variant_count += len(variants)
        modules.append(
            {
                "source_path": module_path,
                "module_id": module_id,
                "name": module.get("name"),
                "variants": variants,
            }
        )
    return {
        "schema_version": 1,
        "kind": "valeton_catalog_analysis",
        "source": identity(path, payload),
        "validation_scope": "catalog_metadata_only",
        "device_model": None,
        "device_model_status": "not_inferred_from_filename_or_directory",
        "prst_encoding_status": "unverified",
        "hardware_validation": "not_performed",
        "summary": {
            "module_count": len(modules),
            "variant_count": variant_count,
            "parameter_count": parameter_count,
            "anomaly_count": len(issues),
        },
        "modules": modules,
        "anomalies": issues,
        "source_document": source,
    }
