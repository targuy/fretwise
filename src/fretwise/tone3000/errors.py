"""Exception de base du domaine TONE3000."""

from __future__ import annotations

from fretwise.parser.base import FretwiseError


class Tone3000Error(FretwiseError):
    """Erreur générique de l'intégration TONE3000."""
