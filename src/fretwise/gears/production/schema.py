import json
from pathlib import Path
from typing import cast


class SchemaError(Exception):
    pass


def _object_dict(value: object, *, label: str) -> dict[str, object]:
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return cast(dict[str, object], value)
    raise SchemaError(f"{label} must be a JSON object")


def load_json(path: str | Path) -> dict[str, object]:
    with open(path, encoding="utf-8") as f:
        return _object_dict(json.load(f), label="JSON document")


def load_text(path: str | Path) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


def get_path(data: object, dotted_path: str, default: object = None) -> object:
    current = data
    for part in dotted_path.split("."):
        if isinstance(current, dict) and part in current:
            current = current[part]
        else:
            return default
    return current


def validate_rig(rig: dict[str, object]) -> dict[str, object]:
    required = [
        "rigName",
        "song",
        "equipment",
        "guitar",
        "output",
        "toneProfile",
        "status",
        "confidence",
        "signalChainSummary",
        "blocks",
        "general",
        "gp180",
        "improvements",
        "assumptions",
        "warnings",
        "sources",
        "needsReview",
    ]
    missing = [key for key in required if key not in rig]
    if missing:
        raise SchemaError(f"Missing required keys: {', '.join(missing)}")
    song = _object_dict(rig["song"], label="song")
    if not song.get("artist") or not song.get("title"):
        raise SchemaError("song.artist and song.title are required")
    equipment = _object_dict(rig["equipment"], label="equipment")
    if not equipment.get("model"):
        raise SchemaError("equipment.model is required")
    confidence = str(rig.get("confidence", "")).lower()
    if confidence not in {"high", "medium/high", "medium", "low", "unknown"}:
        raise SchemaError("confidence must be high, medium/high, medium, low, or unknown")
    general = _object_dict(rig.get("general"), label="general")
    if not general.get("toneProfile") or not general.get("idealSignalChain"):
        raise SchemaError("general.toneProfile and general.idealSignalChain are required")
    gp180 = _object_dict(rig.get("gp180"), label="gp180")
    gp180_equipment = _object_dict(gp180.get("equipment"), label="gp180 equipment")
    if not gp180_equipment.get("model"):
        raise SchemaError("gp180.equipment.model is required")
    if not gp180.get("choicePolicy"):
        raise SchemaError("gp180.choicePolicy is required")
    improvements = _object_dict(rig.get("improvements"), label="improvements")
    if not isinstance(improvements.get("proposals"), list):
        raise SchemaError("improvements.proposals must be a list")
    blocks = rig.get("blocks")
    if not isinstance(blocks, list) or not blocks:
        raise SchemaError("blocks must be a non-empty list")
    for index, block_value in enumerate(blocks, start=1):
        block = _object_dict(block_value, label=f"blocks[{index}]")
        for key in ("order", "role", "module", "model", "active", "settings"):
            if key not in block:
                raise SchemaError(f"blocks[{index}] is missing {key}")
    return rig


def validate_song_profile(profile: dict[str, object]) -> dict[str, object]:
    return validate_rig(profile)


def parse_json_object(raw: str | dict[str, object]) -> dict[str, object]:
    if isinstance(raw, dict):
        return raw
    text = raw.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].startswith("```"):
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start : end + 1]
    return _object_dict(json.loads(text), label="parsed JSON")
