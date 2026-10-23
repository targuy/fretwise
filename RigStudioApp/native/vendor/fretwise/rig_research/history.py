"""Projected standalone dependency; symbol source preserved exactly."""

from __future__ import annotations

import hashlib
import json

from fretwise.rig_research.dossier import DossierError

def content_hash(document: object) -> str:
    """Hash canonical JSON; non-finite values cannot identify a variant."""
    try:
        raw = json.dumps(
            document, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        ).encode("utf-8")
    except (ValueError, TypeError, RecursionError) as exc:
        raise DossierError("Contenu non représentable en JSON strict") from exc
    return hashlib.sha256(raw).hexdigest()
