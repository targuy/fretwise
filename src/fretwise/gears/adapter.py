"""Convert a SongsGear/Fretwise rig export into the FretWise rig view dict.

Primary formats are ``songsgear.fretwise.rig.v1`` (blocks under ``rig.blocks``,
``musicalVerdict``/``musicalContext`` sidecars) and the compact render-oriented
``songsgear.fretwise.gear.v2``. The older assembled-rig shape (blocks under
``gp180.blocks`` with a ``general`` section) is still accepted so earlier
samples keep working. All map onto the same view dict the web renderer consumes
for ``.md`` sheets — see :func:`song_output_to_view`.
"""

from __future__ import annotations

import re
from typing import cast

from fretwise.rig import (
    _INACTIVE_VALUES,
    GP180_CHAIN,
    _canon_effect,
    _effect_image,
    _find_guitar_image,
)

# Model self-assessed confidence -> FretWise reliability grade. Per the user's
# choice, a model's "high" maps straight to A (the model's own confidence is the
# thing being compared), unlike the deterministic gen_fiche path which caps at B.
_CONFIDENCE_TO_GRADE: dict[str, str] = {
    "high": "A",
    "medium/high": "B",
    "medium": "C",
    "low": "D",
    "unknown": "D",
}

# Canonical display order for common GP-180 settings so the flattened params
# string reads like the hand-written sheets ("Gain 42 · Bass 44 · Middle 66 …").
_SETTINGS_ORDER: tuple[str, ...] = (
    "gain", "bass", "middle", "mid", "treble", "presence", "master", "level",
    "mix", "depth", "rate", "feedback", "decay", "time", "threshold",
    "low", "high", "mic", "lowcuthz", "highcuthz",
)


def _mapping(value: object) -> dict[str, object]:
    """Return string-keyed mapping contents, or an empty mapping for other values."""
    if not isinstance(value, dict):
        return {}
    return {
        key: cast(object, item)
        for key, item in value.items()
        if isinstance(key, str)
    }


def _mapping_or_none(value: object) -> dict[str, object] | None:
    """Return string-keyed mapping contents while preserving missing/non-object values."""
    if not isinstance(value, dict):
        return None
    return {
        key: cast(object, item)
        for key, item in value.items()
        if isinstance(key, str)
    }


def _join_labels(value: object) -> str:
    """Join a JSON array of labels, ignoring blank and non-string entries."""
    if not isinstance(value, list):
        return ""
    labels = [item.strip() for item in value if isinstance(item, str) and item.strip()]
    return " / ".join(labels)


def _split_camel(key: str) -> str:
    """Turn a settings key into a human label (``lowCutHz`` -> ``Low Cut Hz``)."""
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", str(key))
    spaced = spaced.replace("_", " ").strip()
    return " ".join(word[:1].upper() + word[1:] for word in spaced.split())


def _format_settings(settings: object) -> str | None:
    """Flatten a block ``settings`` object into a ``Label value · …`` string."""
    settings_map = _mapping(settings)
    if not settings_map:
        return None
    items = list(settings_map.items())

    def _rank(item: tuple[str, object]) -> int:
        try:
            return _SETTINGS_ORDER.index(item[0].lower())
        except ValueError:
            return len(_SETTINGS_ORDER)

    items.sort(key=_rank)
    parts = [f"{_split_camel(key)} {value}" for key, value in items if value not in (None, "")]
    return " · ".join(parts) or None


def _is_inactive(model: str | None, active: object) -> bool:
    if active is False:
        return True
    value = str(model or "").strip().lower()
    return not value or value in _INACTIVE_VALUES or value.startswith("non ")


def _grade(confidence: object) -> str | None:
    if confidence in (None, ""):
        return None
    return _CONFIDENCE_TO_GRADE.get(str(confidence).strip().lower(), "D")


def _reglages_from_blocks(blocks: object) -> dict[str, dict[str, object]]:
    """Build the 12-slot ``reglages`` chain from a list of schema blocks."""
    reglages: dict[str, dict[str, object]] = {
        key: {"effect": key, "preset": None, "params": None, "active": False, "image": None}
        for key in GP180_CHAIN
    }
    if not isinstance(blocks, list):
        return reglages
    for raw_block in blocks:
        block = _mapping(raw_block)
        if not block:
            continue
        chain_key = _canon_effect(str(block.get("module") or ""))
        if chain_key not in reglages:
            continue
        model = str(block.get("model") or "").strip()
        if _is_inactive(model, block.get("active")):
            continue
        raw_alternatives = block.get("alternatives")
        alternatives: list[str] = []
        if isinstance(raw_alternatives, list):
            for raw_alternative in raw_alternatives:
                alternative = _mapping(raw_alternative)
                model_name = str(alternative.get("model") or "").strip()
                if model_name:
                    alternatives.append(model_name)
        reglages[chain_key] = {
            "effect": chain_key,
            "preset": model,
            "params": _format_settings(block.get("settings")),
            "active": True,
            "image": _effect_image(model, chain_key),
            "purpose": str(block.get("purpose") or "").strip() or None,
            "match_quality": str(block.get("matchQuality") or "").strip() or None,
            "gap": str(block.get("gap") or "").strip() or None,
            "alternatives": alternatives or None,
        }
    return reglages


def _bullets(label: str, items: object) -> list[str]:
    out: list[str] = []
    if not isinstance(items, (list, tuple)):
        return out
    for item in items:
        text = str(item or "").strip()
        if text:
            out.append(f"{label}{text}" if label else text)
    return out


def _block_gaps(reglages: dict[str, dict[str, object]]) -> list[str]:
    gaps: list[str] = []
    for key, reg in reglages.items():
        gap = reg.get("gap")
        if gap:
            gaps.append(f"{key}: {gap}")
    return gaps


def _view_from_v1(doc: dict[str, object]) -> dict[str, object]:
    song = _mapping(doc.get("song"))
    rig = _mapping(doc.get("rig"))
    verdict = _mapping(doc.get("musicalVerdict"))
    context = _mapping(doc.get("musicalContext"))
    improvements = _mapping(doc.get("improvements"))
    validation = _mapping(doc.get("validation"))

    reglages = _reglages_from_blocks(rig.get("blocks"))
    recommended = str(rig.get("guitar") or "").strip() or None
    research = _mapping_or_none(doc.get("originalGearResearch"))
    original = _original_guitar_label(research)
    tone = str(rig.get("toneProfile") or "").strip()
    target_tone = str(verdict.get("targetTone") or context.get("targetTone") or "").strip()

    notes = "\n".join(
        ([tone] if tone else [])
        + _bullets("À garder : ", verdict.get("mustHave"))
        + _bullets("Indice gear : ", verdict.get("gearClues"))
    ) or None
    limites = "\n".join(
        _bullets("À éviter : ", verdict.get("avoid"))
        + _bullets("Correction : ", verdict.get("corrections"))
        + _bullets("", validation.get("warnings"))
        + _bullets("Erreur : ", validation.get("errors"))
        + _bullets("", _block_gaps(reglages))
    ) or None

    return {
        "artist": song.get("artist"),
        "song": song.get("title"),
        "album": song.get("album") or None,
        "year": song.get("year"),
        "genre": song.get("genre") or context.get("primaryGenre"),
        "fiabilite": _grade(rig.get("confidence")),
        "confidence": rig.get("confidence"),
        "status": rig.get("status"),
        "needs_review": rig.get("needsReview"),
        "accordage": None,
        "capo": None,
        "guitare_originale": original,
        "guitare_originale_image": _find_guitar_image(original),
        "recommended_guitar": recommended,
        "recommended_guitar_image": _find_guitar_image(recommended),
        "signal_chain": str(rig.get("signalChainSummary") or "").strip() or None,
        "chain": GP180_CHAIN,
        "reglages": reglages,
        "notes": notes,
        "limites": limites,
        "comments": target_tone or None,
        "improvements": improvements or None,
        "musical_verdict": verdict or None,
        "musical_context": context or None,
        "validation": validation or None,
        "source": doc.get("source") or None,
        "original_gear_research": research,
        "is_generated": True,
        "is_gears": True,
    }


def _research_from_v2(doc: dict[str, object]) -> dict[str, object] | None:
    credits = _mapping(doc.get("credits"))
    guitar = _mapping(credits.get("guitar"))
    if not guitar:
        return None
    return {
        "guitarist": guitar.get("guitaristsText") or _join_labels(guitar.get("guitarists")),
        "guitar_type": guitar.get("type"),
        "guitar_model": guitar.get("modelsText") or _join_labels(guitar.get("models")),
        "confidence": guitar.get("confidence"),
        "evidence_basis": guitar.get("evidence"),
        "notes": guitar.get("notes"),
        "source": guitar.get("source"),
    }


def _view_from_v2(doc: dict[str, object]) -> dict[str, object]:
    """Adapter for compact render sheets.

    The compact shape removes generation history but carries the same final
    rendering data. Rehydrate the v1 sidecars and reuse the v1 renderer so the
    web UI gets identical field names.
    """
    song = _mapping(doc.get("song"))
    tone = _mapping(doc.get("tone"))
    rig = _mapping(doc.get("rig"))
    audit = _mapping(doc.get("audit"))
    validation = _mapping(audit.get("validation"))

    v1_doc: dict[str, object] = {
        "schemaVersion": "songsgear.fretwise.rig.v1",
        "song": {
            "artist": song.get("artist"),
            "title": song.get("title"),
            "album": song.get("album"),
            "year": song.get("year"),
            "genre": song.get("genre"),
        },
        "rig": {
            "rigName": rig.get("name"),
            "status": None,
            "confidence": rig.get("confidence") or tone.get("confidence"),
            "needsReview": bool(tone.get("needsReview")),
            "equipment": rig.get("equipment") or {"model": "Valeton GP-180"},
            "guitar": rig.get("recommendedGuitar"),
            "output": rig.get("output"),
            "toneProfile": tone.get("profile"),
            "signalChainSummary": tone.get("summary"),
            "blocks": rig.get("blocks") if isinstance(rig.get("blocks"), list) else [],
        },
        "musicalVerdict": {
            "targetTone": tone.get("target"),
            "mustHave": tone.get("mustHave") or [],
            "avoid": tone.get("avoid") or [],
            "gearClues": tone.get("gearClues") or [],
            "corrections": tone.get("corrections") or [],
            "confidence": tone.get("confidence"),
            "needsManualReview": bool(tone.get("needsReview")),
        },
        "musicalContext": {
            "primaryGenre": song.get("genre"),
            "styleTags": song.get("subgenres") or [],
            "targetTone": tone.get("target"),
            "confidence": song.get("genreConfidence") or tone.get("confidence"),
        },
        "improvements": _mapping(doc.get("improvements")),
        "validation": validation,
        "source": {key: value for key, value in audit.items() if key != "validation"},
        "originalGearResearch": _research_from_v2(doc),
    }
    return _view_from_v1(v1_doc)


def _best_equipment(general: dict[str, object], role_keyword: str) -> str | None:
    entries = general.get("bestPossibleEquipment")
    if not isinstance(entries, list):
        return None
    for raw_entry in entries:
        entry = _mapping(raw_entry)
        if role_keyword.lower() in str(entry.get("role", "")).lower():
            model = str(entry.get("model") or "").strip()
            if model:
                return model
    return None


def _original_guitar_label(research: dict[str, object] | None) -> str | None:
    """Render an ``originalGearResearch`` block (artist-level gear audit) as a
    single display string, e.g. ``"Gibson SG / Gretsch Jet Firebird (Angus
    Young / Malcolm Young)"``. Returns ``None`` when the audit confidence is
    ``unknown`` or no model/type was resolved.
    """
    if not isinstance(research, dict):
        return None
    if str(research.get("confidence") or "").strip().lower() == "unknown":
        return None
    label = str(research.get("guitar_model") or "").strip() or str(
        research.get("guitar_type") or ""
    ).strip()
    if not label:
        return None
    guitarist = str(research.get("guitarist") or "").strip()
    return f"{label} ({guitarist})" if guitarist else label


def _view_from_legacy(doc: dict[str, object]) -> dict[str, object]:
    """Adapter for the older assembled-rig shape (gp180.blocks + general)."""
    song = _mapping(doc.get("song"))
    general = _mapping(doc.get("general"))
    gp180 = _mapping(doc.get("gp180"))
    improvements = _mapping(doc.get("improvements"))

    blocks = gp180.get("blocks")
    if not isinstance(blocks, list):
        blocks = doc.get("blocks") if isinstance(doc.get("blocks"), list) else []
    reglages = _reglages_from_blocks(blocks)

    recommended = str(gp180.get("guitar") or "").strip() or None
    research = _mapping_or_none(doc.get("originalGearResearch"))
    original = _original_guitar_label(research) or _best_equipment(general, "guitar")
    notes = "\n".join(
        ([str(general.get("toneProfile") or "").strip()] if general.get("toneProfile") else [])
        + _bullets("- ", general.get("productionNotes"))
    ) or None
    limites = "\n".join(
        _bullets("- ", doc.get("warnings"))
        + _bullets("- (hypothèse) ", doc.get("assumptions"))
    ) or None
    signal_chain = (
        str(general.get("idealSignalChain") or "").strip()
        or str(gp180.get("bestMatchSummary") or "").strip()
        or None
    )
    return {
        "artist": song.get("artist") or doc.get("artist"),
        "song": song.get("title") or doc.get("song"),
        "album": song.get("album") or None,
        "year": song.get("year"),
        "genre": doc.get("genre") or general.get("genre"),
        "fiabilite": _grade(doc.get("confidence")),
        "confidence": doc.get("confidence"),
        "status": doc.get("status"),
        "accordage": doc.get("accordage"),
        "capo": doc.get("capo"),
        "guitare_originale": original,
        "guitare_originale_image": _find_guitar_image(original),
        "recommended_guitar": recommended,
        "recommended_guitar_image": _find_guitar_image(recommended),
        "signal_chain": signal_chain,
        "chain": GP180_CHAIN,
        "reglages": reglages,
        "notes": notes,
        "limites": limites,
        "comments": str(gp180.get("choicePolicy") or "").strip() or None,
        "improvements": improvements or None,
        "sources": doc.get("sources") or None,
        "original_gear_research": research,
        "is_generated": True,
        "is_gears": True,
    }


def song_output_to_view(doc: object) -> dict[str, object]:
    """Convert a SongsGear rig export into the FretWise rig view dict.

    Dispatches on shape: ``songsgear.fretwise.rig.v1`` (``rig`` object with
    ``blocks``) uses the v1 mapping; anything else falls back to the legacy
    assembled-rig adapter. The returned dict matches :func:`fretwise.rig.parse_rig`
    output plus gear-research extras (``improvements``, ``musical_verdict``,
    ``musical_context``, ``validation``, ``source``) and ``is_gears=True``.
    """
    doc = _mapping(doc)
    # The SongsGear pipeline wraps the v1 export inside a larger run record under
    # ``fretwiseExport`` (alongside judge/fallback/timing data); unwrap it.
    wrapped_export = doc.get("fretwiseExport")
    if isinstance(wrapped_export, dict):
        doc = _mapping(wrapped_export)
    schema = str(doc.get("schemaVersion") or "")
    rig = doc.get("rig")
    if schema == "songsgear.fretwise.gear.v2":
        return _view_from_v2(doc)
    if schema.startswith("songsgear.fretwise.rig") or (
        isinstance(rig, dict) and "blocks" in rig
    ):
        return _view_from_v1(doc)
    return _view_from_legacy(doc)
