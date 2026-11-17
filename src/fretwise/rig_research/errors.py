"""Exceptions of the rig research domain, free of any heavy import.

:mod:`fretwise.rig_research.dossier` re-exports :class:`DossierError`; it is
defined here so that standard-library-only consumers (file inventory, the Rig
Studio worker) do not pull in the Guitar Pro extraction stack.
"""

from __future__ import annotations


class DossierError(ValueError):
    """A local dossier is invalid, inconsistent or outside the allowed budget."""
