"""Entry point of the frozen server; the logic lives in ``fretwise.standalone``."""

from __future__ import annotations

import sys
from multiprocessing import freeze_support

from fretwise.standalone import main

if __name__ == "__main__":
    freeze_support()
    sys.exit(main())
