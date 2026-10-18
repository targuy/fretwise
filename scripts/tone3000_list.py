#!/usr/bin/env python3
"""Wrapper: Lister une liste bornee de tones TONE3000."""

from __future__ import annotations

import sys
from pathlib import Path

try:
    import fretwise  # noqa: F401
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from fretwise.tone3000.cli import list_main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(list_main(sys.argv[1:]))
