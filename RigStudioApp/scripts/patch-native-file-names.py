"""Allow literal hash characters in native selector JSON values, retaining provenance."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESTINATION = "vendor/fretwise/devices/headrush_core/params.py"
ADAPTATION_ID = "literal-hash-file-selector-v1"
DESCRIPTION = (
    "Allow literal # in library file selector values carried in JSON PUT bodies, "
    "not URL paths. Preserve percent/question-mark/backslash, relative-segment, "
    "root, control-character, padding and length guards."
)


def main() -> None:
    """Patch only verified frozen bytes; never read or overwrite parent source files."""
    manifest_path = ROOT / "native/provenance.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    entry = next(item for item in manifest["files"] if item["destination"] == DESTINATION)
    path = ROOT / "native" / DESTINATION
    raw = path.read_bytes()
    before_hash = hashlib.sha256(raw).hexdigest()
    if before_hash != entry["sha256"]:
        raise RuntimeError("Native snapshot differs from recorded provenance")
    before = (
        b'#: Characters a library path may never carry. ``\\\\`` and the URL metacharacters\n'
        b'#: would change which object a quoted request addresses; ``..`` is handled apart.\n'
        b'_FORBIDDEN_IN_PATH = "\\\\%?#"'
    )
    after = (
        b'#: Conservative library path restrictions; ``..`` is handled separately.\n'
        b'#: Literal # is valid in Core filenames: selector values travel unchanged in\n'
        b'#: a JSON PUT body, never in the object URL. Do not percent-encode the value.\n'
        b'_FORBIDDEN_IN_PATH = "\\\\%?"'
    )
    if b"\r\n" in raw:
        before = before.replace(b"\n", b"\r\n")
        after = after.replace(b"\n", b"\r\n")
    if after in raw:
        if not any(item.get("id") == ADAPTATION_ID for item in entry.get("adaptations", [])):
            raise RuntimeError("File-name fix present without its recorded adaptation")
        print(json.dumps({"alreadyApplied": True, "sha256": before_hash}))
        return
    if raw.count(before) != 1:
        raise RuntimeError("Native file-name guard changed")
    updated = raw.replace(before, after)
    after_hash = hashlib.sha256(updated).hexdigest()
    adapted_at = datetime.now(UTC).isoformat()
    # Existing sourceSha256/adaptation/adaptedFromSha256 describe the earlier
    # range fix and remain intact. The new record extends its exact byte chain.
    entry.setdefault("adaptations", []).append({
        "id": ADAPTATION_ID, "description": DESCRIPTION, "adaptedAt": adapted_at,
        "beforeSha256": before_hash, "afterSha256": after_hash,
    })
    entry.update(sha256=after_hash, bytes=len(updated))
    manifest["fileNamesAdaptedAt"] = adapted_at
    path.write_bytes(updated)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                             encoding="utf-8")
    print(json.dumps({"fileNamesAdapted": True, "parentSourcesUnchanged": True,
                      "beforeSha256": before_hash, "sha256": after_hash}))


if __name__ == "__main__":
    main()
