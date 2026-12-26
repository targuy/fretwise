"""Decode the measured effects block without generating or importing a preset."""

import math
import struct
from pathlib import Path
from typing import cast

from .catalog import analyze_catalog
from .files import identity, read_bounded
from .prst import PRST_SIZE, validate_prst

_BLOCK_START = 116
_BLOCK_END = 948
_RECORD_START = 132
_RECORD_SIZE = 68
_RECORD_COUNT = 12
_PARAMETER_COUNT = 15
_MAX_CATALOGUE_NODES = 100_000
_MAX_CATALOGUE_DEPTH = 64


def _mapping(value: object) -> dict[str, object] | None:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        return None
    return cast(dict[str, object], value)


def _integer(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and len(value) <= 12:
        try:
            return int(value, 16 if value.lower().startswith("0x") else 10)
        except ValueError:
            return None
    return None


def _check_catalogue(value: dict[str, object]) -> None:
    pending: list[tuple[object, int]] = [(value, 0)]
    count = 0
    while pending:
        current, depth = pending.pop()
        count += 1
        if count > _MAX_CATALOGUE_NODES or depth > _MAX_CATALOGUE_DEPTH:
            raise ValueError("Catalogue exceeds effects analysis node/depth budget")
        if isinstance(current, dict):
            mapping = _mapping(current)
            if mapping is None:
                raise ValueError("Catalogue object keys must be strings")
            if len(mapping) + count + len(pending) > _MAX_CATALOGUE_NODES:
                raise ValueError("Catalogue exceeds effects analysis node/depth budget")
            pending.extend((child, depth + 1) for child in mapping.values())
        elif isinstance(current, list):
            children = cast(list[object], current)
            if len(children) + count + len(pending) > _MAX_CATALOGUE_NODES:
                raise ValueError("Catalogue exceeds effects analysis node/depth budget")
            pending.extend((child, depth + 1) for child in children)
        elif isinstance(current, float):
            if not math.isfinite(current):
                raise ValueError("Catalogue contains a non-finite number")
        elif current is not None and not isinstance(current, str | int | bool):
            raise ValueError("Catalogue contains a non-JSON value")


def _catalogue_index(
    catalogue: dict[str, object] | None,
) -> tuple[dict[tuple[int, int], list[dict[str, object]]], list[str]]:
    index: dict[tuple[int, int], list[dict[str, object]]] = {}
    issues: list[str] = []
    if catalogue is None:
        return index, issues
    _check_catalogue(catalogue)
    modules = catalogue.get("modules")
    if not isinstance(modules, list):
        raise ValueError("Catalogue must contain a modules array")
    for position, item in enumerate(modules):
        module = _mapping(item)
        module_id = _integer(module.get("moduleId")) if module is not None else None
        variants = module.get("module") if module is not None else None
        if module is None or module_id is None or not isinstance(variants, list):
            issues.append(f"modules[{position}] cannot be indexed; source retained")
            continue
        for variant_index, item in enumerate(variants):
            variant = _mapping(item)
            fxid = _integer(variant.get("fxid")) if variant is not None else None
            if variant is None or fxid is None:
                issues.append(f"modules[{position}].module[{variant_index}] has no usable fxid")
                continue
            candidate: dict[str, object] = {
                "module_name": module.get("name"),
                "module_position": position,
                "variant_position": variant_index,
                "variant_raw": variant,
            }
            index.setdefault((module_id, fxid), []).append(candidate)
    return index, issues


def _parameter(data: bytes, index: int, offset: int) -> dict[str, object]:
    raw = struct.unpack_from("<I", data, offset)[0]
    value = struct.unpack_from("<f", data, offset)[0]
    classification = "finite"
    if math.isnan(value):
        classification = "nan"
    elif math.isinf(value):
        classification = "positive_infinity" if value > 0 else "negative_infinity"
    return {
        "index": index,
        "offset": offset,
        "raw_u32": raw,
        "raw_hex_le": data[offset : offset + 4].hex(),
        "value": value if math.isfinite(value) else None,
        "classification": classification,
    }


def _annotate_matches(candidates: list[dict[str, object]]) -> list[dict[str, object]]:
    matches: list[dict[str, object]] = []
    for candidate in candidates:
        variant = _mapping(candidate["variant_raw"])
        assert variant is not None  # Created and checked by _catalogue_index.
        raw_parameters = variant.get("alg")
        bindings: list[dict[str, object]] = []
        if isinstance(raw_parameters, list):
            for position, raw in enumerate(raw_parameters):
                parameter = _mapping(raw)
                alg_id = _integer(parameter.get("algId")) if parameter is not None else None
                in_range = alg_id is not None and 0 <= alg_id < _PARAMETER_COUNT
                bindings.append(
                    {
                        "catalogue_parameter_index": position,
                        "alg_id": alg_id,
                        "slot_index": alg_id if in_range else None,
                        "status": "candidate_by_alg_id" if in_range else "unresolved",
                    }
                )
        matches.append({**candidate, "parameter_bindings": bindings})
    return matches


def decode_effects(
    data: bytes, catalogue: dict[str, object] | None = None
) -> dict[str, object]:
    """Decode fixed offsets and preserve raw words, including non-finite floats.

    Args:
        data: Exactly 1128 input bytes. This low-level function does not check CRC.
        catalogue: Optional raw JSON document, not the normalized catalogue report.

    Returns:
        JSON-safe observations. Catalogue links are candidates, never write permissions.

    Raises:
        ValueError: Input size or optional catalogue structure/budget is unsupported.
    """
    if len(data) != PRST_SIZE:
        raise ValueError(f"Effects decoding requires exactly {PRST_SIZE} bytes")
    index, catalogue_issues = _catalogue_index(catalogue)
    order = list(data[120:132])
    effects: list[dict[str, object]] = []
    for module_index in range(_RECORD_COUNT):
        offset = _RECORD_START + _RECORD_SIZE * module_index
        enable, invalid_raw, uid = struct.unpack_from("<HHI", data, offset)
        parameters = [
            _parameter(data, parameter_index, offset + 8 + 4 * parameter_index)
            for parameter_index in range(_PARAMETER_COUNT)
        ]
        matches = _annotate_matches(index.get((module_index, uid), []))
        effects.append(
            {
                "module_index": module_index,
                "offset": offset,
                "enable_u16": enable,
                "module_invalid_raw_u16": invalid_raw,
                "fx_uid": uid,
                "fx_uid_hex": f"0x{uid:08x}",
                "parameters": parameters,
                "raw_hex": data[offset : offset + _RECORD_SIZE].hex(),
                "catalogue_match_status": (
                    "not_requested" if catalogue is None else
                    "unmatched" if not matches else
                    "unique_candidate" if len(matches) == 1 else "ambiguous_candidates"
                ),
                "catalogue_matches": matches,
            }
        )
    return {
        "profile": "gp150_effects_12x68_capture_01",
        "effects_header_hex": data[116:120].hex(),
        "chain_order": order,
        "chain_order_is_permutation": sorted(order) == list(range(_RECORD_COUNT)),
        "effects": effects,
        "effects_block_hex": data[_BLOCK_START:_BLOCK_END].hex(),
        "source_raw_hex": data.hex(),
        "catalogue_source_document": catalogue,
        "catalogue_issues": catalogue_issues,
        "limitations": [
            "Low-level decoding does not validate source CRC; use inspect_effects for that gate.",
            "Module index to catalogue moduleId and fxUID to fxid are corpus-correlated links.",
            "algId bindings do not qualify ranges, sync conversions or arbitrary preset edits.",
            "The second uint16 is labelled fxmoduleInvialid; semantics remain unqualified.",
            "Every 15-word parameter array is retained, including unlisted nonzero values.",
            "No editor, hardware or audio compatibility is established by this report.",
        ],
    }


def _required_uint(value: object, bits: int, label: str) -> int:
    if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value < 1 << bits:
        raise ValueError(f"{label} must be an unsigned {bits}-bit integer")
    return value


def rebuild_effects_block(report: dict[str, object]) -> bytes:
    """Rebuild only the 832-byte block from decoded integers and float raw bits.

    This is a codec round-trip primitive, not a preset writer: no envelope, CRC,
    file output or catalogue defaults are produced. Floating ``value`` fields are
    deliberately ignored so NaN payloads and negative zero survive unchanged.
    """
    header = report.get("effects_header_hex")
    order = report.get("chain_order")
    effects = report.get("effects")
    if not isinstance(header, str) or len(header) != 8:
        raise ValueError("Effects header must contain exactly four hexadecimal bytes")
    block = bytearray(bytes.fromhex(header))
    if len(block) != 4:
        raise ValueError("Effects header must contain exactly four hexadecimal bytes")
    if not isinstance(order, list) or len(order) != _RECORD_COUNT:
        raise ValueError("Chain order must contain exactly 12 raw bytes")
    block.extend(_required_uint(value, 8, "chain order") for value in order)
    if not isinstance(effects, list) or len(effects) != _RECORD_COUNT:
        raise ValueError("Effects report must contain exactly 12 records")
    for index, item in enumerate(effects):
        effect = _mapping(item)
        if effect is None or _required_uint(effect.get("module_index"), 8, "module index") != index:
            raise ValueError("Effects records must retain their original module indices")
        block.extend(
            struct.pack(
                "<HHI",
                _required_uint(effect.get("enable_u16"), 16, "enable_u16"),
                _required_uint(effect.get("module_invalid_raw_u16"), 16, "invalid raw uint16"),
                _required_uint(effect.get("fx_uid"), 32, "fx_uid"),
            )
        )
        parameters = effect.get("parameters")
        if not isinstance(parameters, list) or len(parameters) != _PARAMETER_COUNT:
            raise ValueError("Each effect must retain exactly 15 parameter words")
        for parameter_index, item in enumerate(parameters):
            parameter = _mapping(item)
            if parameter is None:
                raise ValueError("Parameter words must be objects")
            if _required_uint(parameter.get("index"), 8, "parameter index") != parameter_index:
                raise ValueError("Parameter words must retain their original indices")
            raw_word = _required_uint(parameter.get("raw_u32"), 32, "raw_u32")
            block.extend(struct.pack("<I", raw_word))
    return bytes(block)


def inspect_effects(path: Path, catalog_path: Path | None = None) -> dict[str, object]:
    """Read a validated PRST and optional bounded strict catalogue, without writes.

    Raises:
        OSError: A source cannot be read.
        ValueError: PRST profile/CRC or catalogue parsing fails.
    """
    data = read_bounded(path, limit=PRST_SIZE)
    validation = validate_prst(data)
    if validation["valid"] is not True:
        raise ValueError("Effects inspection requires a valid capture_01 PRST profile and CRC")
    catalogue_analysis = analyze_catalog(catalog_path) if catalog_path is not None else None
    source_document = (
        _mapping(catalogue_analysis["source_document"]) if catalogue_analysis is not None else None
    )
    report = decode_effects(data, source_document)
    report["source"] = identity(path, data)
    report["source_profile_valid"] = True
    report["catalogue_source"] = (
        catalogue_analysis["source"] if catalogue_analysis is not None else None
    )
    report["catalogue_anomalies"] = (
        catalogue_analysis["anomalies"] if catalogue_analysis is not None else []
    )
    return report
