"""Project the captured HeadRush catalog into the distributable ``native/catalog.json``.

The capture under ``data/devices/headrush-core/catalog/`` describes one real
unit: it carries that unit's name and the files it had selected. The projection
keeps every technical field and removes only those two personal traces, so the
catalog can ship inside the packaged worker.

Run without options to rewrite the projection after the capture changed;
``--check`` (used by the native build) fails if the two have drifted.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
REPOSITORY = APP.parent
TARGET = APP / "native" / "catalog.json"
DEFAULT_CAPTURE = REPOSITORY / "data/devices/headrush-core/catalog/5.2.0.2a405ee.json"


def project(capture: Path) -> bytes:
    """Return the projected catalog bytes: no device name, empty file defaults.

    An empty ``deviceName`` is how a catalog says it describes a firmware rather
    than one unit: the engine then matches the unit against the live device only
    (see ``file_inventory_index`` in ``fretwise.devices.headrush_core.plan``).
    """
    capture = capture.resolve()
    document = json.loads(capture.read_text(encoding="utf-8-sig"))
    document["deviceName"] = ""
    stack: list[object] = [document]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            is_selector = "file_type" in item or "fileType" in item or item.get("type") == "file"
            if is_selector and "default" in item:
                item["default"] = ""
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    return (json.dumps(document, ensure_ascii=False, indent=1) + "\n").encode("utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--capture", type=Path, default=DEFAULT_CAPTURE)
    parser.add_argument("--check", action="store_true")
    arguments = parser.parse_args()
    if not arguments.capture.is_file() or arguments.capture.is_symlink():
        # Captures are per-unit data and are not always present in a checkout
        # (CI, another machine): the tracked projection is then the reference.
        if arguments.check:
            print(json.dumps({"catalogVerified": False, "reason": "capture absent"}))
            raise SystemExit(0)
        raise SystemExit(f"Missing or unsafe catalog capture: {arguments.capture}")
    projected = project(arguments.capture)
    if arguments.check:
        if TARGET.read_bytes().replace(b"\r\n", b"\n") != projected:
            raise SystemExit(
                "native/catalog.json is stale: run `pixi run -e native project-catalog`")
        print(json.dumps({"catalogVerified": True, "bytes": len(projected)}))
    else:
        TARGET.write_bytes(projected)
        print(json.dumps({"catalogProjected": True, "bytes": len(projected)}))
