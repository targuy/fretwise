"""Canonical content hashing shared by dossiers, variants and inventories.

Standard library only: this module is imported by the Rig Studio worker.
:mod:`fretwise.rig_research.history` re-exports :func:`content_hash`.
"""

from __future__ import annotations

import hashlib
import json

from fretwise.rig_research.errors import DossierError


def content_hash(document: object) -> str:
    """Hash canonical JSON; non-finite values cannot identify a variant."""
    try:
        raw = json.dumps(
            document, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False
        ).encode("utf-8")
    except (ValueError, TypeError, RecursionError) as exc:
        raise DossierError("Contenu non représentable en JSON strict") from exc
    return hashlib.sha256(raw).hexdigest()
