"""Qualify empty clean selection for the frozen standalone inventory collector only."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESTINATION = "vendor/fretwise/rig_research/file_inventory.py"
ADAPTATION = (
    "Opt-in empty loaded-rig identity only for the exact empty string pair with "
    "dirty=False before and after inventory; default remains strict, identity "
    "changes remain rejected, worker separately guards the save dialog."
)
PATCHES = (
    (
        "    limits: FileInventoryLimits = FileInventoryLimits(),\n) -> dict[str, object]:",
        "    limits: FileInventoryLimits = FileInventoryLimits(),\n"
        "    allow_empty_loaded: bool = False,\n) -> dict[str, object]:",
    ),
    (
        "    On failure the exception carries a partial, explicitly incomplete document.\n",
        "    On failure the exception carries a partial, explicitly incomplete document.\n"
        '    The opt-in empty selection is only the exact pair ("", "") with dirty=False\n'
        "    on both reads. The caller must separately guard the save dialog and writes.\n",
    ),
    (
        "            or not isinstance(limits, FileInventoryLimits)):",
        "            or not isinstance(limits, FileInventoryLimits)\n"
        "            or type(allow_empty_loaded) is not bool):",
    ),
    (
        '        loaded = {"id": rigs.get("loadedID"), "name": rigs.get("loadedName")}\n',
        '        loaded = {"id": rigs.get("loadedID"), "name": rigs.get("loadedName")}\n'
        '        if allow_empty_loaded and loaded == {"id": "", "name": ""}:\n'
        '            if rigs.get("dirty") is not False:\n'
        '                raise FileInventoryError("Sélection vide : état propre du Core inconnu ou modifié")\n'
        '            return loaded\n',
    ),
)


def patched_bytes(raw: bytes) -> bytes:
    """Apply exact qualified substitutions without normalizing surrounding bytes."""
    newline = b"\r\n" if b"\r\n" in raw else b"\n"
    patches = [(before.encode().replace(b"\n", newline), after.encode().replace(b"\n", newline))
               for before, after in PATCHES]
    if all(raw.count(after) == 1 for _, after in patches):
        return raw
    if any(after in raw for _, after in patches):
        raise RuntimeError("Native empty-selection patch is only partially applied")
    for before, after in patches:
        if raw.count(before) != 1:
            raise RuntimeError("Native inventory guard changed")
        raw = raw.replace(before, after)
    return raw


def main() -> None:
    manifest_path = ROOT / "native/provenance.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    entry = next(item for item in manifest["files"] if item["destination"] == DESTINATION)
    path = ROOT / "native" / DESTINATION
    raw = path.read_bytes()
    before_hash = hashlib.sha256(raw).hexdigest()
    if before_hash != entry["sha256"]:
        raise RuntimeError("Native snapshot differs from recorded provenance")
    patched = patched_bytes(raw)
    if patched == raw:
        print(json.dumps({"alreadyApplied": True, "parentSourcesUnchanged": True}))
        return
    path.write_bytes(patched)
    entry.setdefault("sourceSha256", before_hash)
    entry.update(sha256=hashlib.sha256(patched).hexdigest(), bytes=len(patched),
                 adaptation=ADAPTATION, adaptedFromSha256=before_hash)
    manifest["inventoryEmptySelectionAdaptedAt"] = datetime.now(UTC).isoformat()
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                             encoding="utf-8")
    print(json.dumps({"emptySelectionAdapted": True, "parentSourcesUnchanged": True}))


if __name__ == "__main__":
    main()
