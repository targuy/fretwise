"""Root of the FretWise exception hierarchy.

Lives in its own dependency-free module so that code shared with standalone
runtimes (the Rig Studio worker imports ``fretwise.devices.headrush_core`` with
the standard library only) can raise domain errors without importing the score
parsers and their third-party dependencies.

:mod:`fretwise.parser.base` re-exports :class:`FretwiseError`; both import
paths name the same class.
"""

from __future__ import annotations


class FretwiseError(Exception):
    """Base exception for all FretWise domain errors."""
