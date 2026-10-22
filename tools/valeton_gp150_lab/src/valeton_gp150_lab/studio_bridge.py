"""Bounded JSON stdin/stdout adapter for the separately managed Studio.

Only local catalogue reads and in-memory PRST analysis/composition are performed.
The caller owns source snapshots, exclusive output files and user metadata.
"""

import base64
import json
import math
import sys
from pathlib import Path
from typing import cast

from .catalog import analyze_catalog
from .effects import decode_effects
from .prst import PRST_SIZE, validate_prst
from .rig import RigBank

MAX_INPUT = 2 * 1024 * 1024
MAX_SOURCES = 200
MAX_JSON_DEPTH = 32
MAX_JSON_NODES = 20_000
MAX_ERROR_CHARS = 1000
_BASE64_SIZE = 4 * ((PRST_SIZE + 2) // 3)


def _pairs(items: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in items:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _constant(value: str) -> object:
    raise ValueError(f"Non-finite JSON constant is forbidden: {value}")


def _finite_float(value: str) -> float:
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("Non-finite JSON number is forbidden")
    return result


def _object(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise ValueError(f"{label} must be an object with string keys")
    return cast(dict[str, object], value)


def _objects(value: object, label: str) -> list[dict[str, object]]:
    if not isinstance(value, list):
        raise ValueError(f"{label} must be an array of objects")
    return [_object(item, label) for item in value]


def _json_budget(payload: object) -> None:
    pending: list[tuple[object, int]] = [(payload, 0)]
    count = 0
    while pending:
        current, depth = pending.pop()
        count += 1
        if depth > MAX_JSON_DEPTH or count > MAX_JSON_NODES:
            raise ValueError("Bridge JSON depth/node budget exceeded")
        children: list[object] = []
        if isinstance(current, dict):
            children = list(_object(current, "JSON object").values())
        elif isinstance(current, list):
            children = current
        elif isinstance(current, float) and not math.isfinite(current):
            raise ValueError("Non-finite JSON number is forbidden")
        elif current is not None and not isinstance(current, str | bool | int | float):
            raise ValueError("Bridge request contains a non-JSON value")
        if len(children) + count + len(pending) > MAX_JSON_NODES:
            raise ValueError("Bridge JSON node budget exceeded")
        pending.extend((child, depth + 1) for child in children)


def describe(data: bytes, choices: dict[str, object]) -> dict[str, object]:
    """Expose chain controls and catalogue identity without raw source bytes.

    Non-finite stored words remain JSON null, with their raw classification.
    Sync-bound controls are marked unavailable when the current Sync value is
    not zero, matching the composer's gate for this exact source record.
    """
    if validate_prst(data)["valid"] is not True:
        raise ValueError("Inspection requires a valid native PRST and CRC")
    decoded = decode_effects(data)
    entries = _objects(choices.get("modules"), "choices modules")
    modules: list[dict[str, object]] = []
    for effect in _objects(decoded["effects"], "decoded effects"):
        index = effect["module_index"]
        entry = next((item for item in entries if item["module_index"] == index), None)
        if entry is None:
            raise ValueError("Module missing from bank choices")
        model = next(
            (item for item in _objects(entry["models"], "models")
             if item["fx_uid"] == effect["fx_uid"]), None
        )
        words = _objects(effect["parameters"], "stored parameters")
        parameters: list[dict[str, object]] = []
        for definition in _objects((model or {}).get("parameters", []), "model parameters"):
            slot = definition["alg_id"]
            if isinstance(slot, bool) or not isinstance(slot, int) or not 0 <= slot < len(words):
                raise ValueError("Invalid catalogue parameter binding")
            parameter = {**definition, "value": words[slot]["value"],
                         "classification": words[slot]["classification"]}
            sync = definition.get("sync_alg_id")
            if sync is not None:
                if (isinstance(sync, bool) or not isinstance(sync, int)
                        or not 0 <= sync < len(words)):
                    raise ValueError("Invalid catalogue Sync binding")
                if words[sync]["value"] != 0:
                    parameter["editable"] = False
                    parameter["reason"] = "Sync is not OFF; stored-value conversion is unqualified"
            if words[slot]["value"] is None:
                parameter["editable"] = False
                parameter["reason"] = "Non-finite native word is preserved; no control is exposed"
            parameters.append(parameter)
        modules.append({
            "module_index": index, "module_name": entry["module_name"],
            "fx_uid": effect["fx_uid"], "model_name": (model or {}).get("name", "Inconnu"),
            "enabled": bool(effect["enable_u16"]), "parameters": parameters,
            "resource": (model or {}).get("resource"),
            "model_available": (model or {}).get("available", False),
            "model_unavailable_reason": (model or {}).get("reason", "Model absent from bank"),
        })
    return {"order": decoded["chain_order"], "modules": modules,
            "catalogue_canonical_sha256": choices["catalogue_canonical_sha256"],
            "resource_registry": choices.get("resource_registry"),
            "preset_nam": int.from_bytes(data[42:44], "little")}


def _sources(value: object) -> dict[str, bytes]:
    encoded = _object(value, "sources")
    if not 1 <= len(encoded) <= MAX_SOURCES:
        raise ValueError(f"Bridge requires 1..{MAX_SOURCES} source exports")
    sources: dict[str, bytes] = {}
    for name, payload in encoded.items():
        if not 1 <= len(name) <= 255 or any(ord(char) < 32 for char in name):
            raise ValueError("Source identifiers require 1..255 printable characters")
        if not isinstance(payload, str) or len(payload) != _BASE64_SIZE:
            raise ValueError("Every source must encode exactly 1128 bytes as base64")
        data = base64.b64decode(payload, validate=True)
        if len(data) != PRST_SIZE:
            raise ValueError("Every source must contain exactly 1128 bytes")
        sources[name] = data
    return sources


def dispatch(payload: dict[str, object]) -> dict[str, object]:
    """Validate and dispatch a strict bank-analysis or candidate-compilation request.

    Common keys are action, catalogue and sources. Inspect additionally requires
    base; compile additionally requires base and plan. Optional resources supplies
    the GP-150 slot registry for any action. Unknown/missing keys fail
    before catalogue reads. Source IDs identify snapshots, never filesystem paths.
    """
    _json_budget(payload)
    request = _object(payload, "Bridge request")
    action = request.get("action")
    if not isinstance(action, str) or action not in {"choices", "inspect", "compile"}:
        raise ValueError("Unknown bridge action")
    required = {"action", "catalogue", "sources"}
    if action != "choices":
        required.add("base")
    if action == "compile":
        required.add("plan")
    if request.keys() - {"resources"} != required:
        raise ValueError("Bridge request has missing or unknown fields")
    path = request["catalogue"]
    if not isinstance(path, str) or not 1 <= len(path) <= 4096 or "\0" in path:
        raise ValueError("catalogue must be a bounded local file path")
    if path.startswith(("\\\\", "//")):
        raise ValueError("Remote/device catalogue paths are not supported")
    sources = _sources(request["sources"])
    source: bytes | None = None
    if action != "choices":
        base = request["base"]
        if not isinstance(base, str) or base not in sources:
            raise ValueError("base must identify one supplied source")
        source = sources[base]
    plan = _object(request["plan"], "plan") if action == "compile" else None
    resources = (_object(request["resources"], "resources")
                 if request.get("resources") is not None else None)
    catalogue = _object(analyze_catalog(Path(path))["source_document"], "catalogue")
    bank = RigBank(sources, catalogue, resources)
    choices = bank.choices()
    if action == "choices":
        return {"choices": choices}
    assert source is not None  # Required and resolved above for inspect/compile.
    if action == "inspect":
        return describe(source, choices)
    assert plan is not None  # Required and type-checked above for compile.
    result = bank.compile(source, plan)
    return {
        "data": base64.b64encode(result.data).decode("ascii"),
        "report": result.report, **describe(result.data, choices),
    }


def _respond(raw: bytes) -> bytes:
    try:
        if len(raw) > MAX_INPUT:
            raise ValueError("Bridge input too large")
        payload: object = json.loads(
            raw, object_pairs_hook=_pairs, parse_constant=_constant, parse_float=_finite_float
        )
        response: dict[str, object] = {
            "ok": True, "result": dispatch(_object(payload, "Bridge request"))
        }
        return json.dumps(response, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (ValueError, OSError, KeyError, TypeError, RecursionError, OverflowError) as error:
        response = {"ok": False, "error": str(error)[:MAX_ERROR_CHARS]}
    except Exception as error:
        # Process protocol boundary: unexpected faults are explicit failures, never
        # partial success or a traceback mixed into the stdout JSON response.
        response = {"ok": False, "error": f"Bridge internal error: {type(error).__name__}"}
    return json.dumps(response, ensure_ascii=True, allow_nan=False).encode("utf-8")


def main() -> int:
    """Read one bounded request and return one strict JSON envelope without device I/O."""
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
    except OSError as error:
        response = {"ok": False, "error": str(error)[:MAX_ERROR_CHARS]}
        encoded = json.dumps(response, ensure_ascii=True).encode("utf-8")
    else:
        encoded = _respond(raw)
    sys.stdout.buffer.write(encoded)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
