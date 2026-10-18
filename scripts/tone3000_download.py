#!/usr/bin/env python3
"""Wrapper: Telecharger les modeles d'un tone dans la bibliotheque locale."""

from __future__ import annotations

import sys
from pathlib import Path

try:
    import fretwise  # noqa: F401
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fretwise.tone3000.cli import download_main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(download_main(sys.argv[1:]))
