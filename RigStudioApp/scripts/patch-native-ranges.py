"""Apply the qualified descending-linear-range fix to the frozen native snapshot."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
manifest_path = ROOT / "native/provenance.json"
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
destination = "vendor/fretwise/devices/headrush_core/params.py"
entry = next(item for item in manifest["files"] if item["destination"] == destination)
path = ROOT / "native" / destination
raw = path.read_bytes()
before_hash = hashlib.sha256(raw).hexdigest()
if before_hash != entry["sha256"]:
    raise RuntimeError("Native snapshot differs from recorded provenance")
before = b"    if not (low - 1e-9 <= display <= high + 1e-9):"
after = b"""    # Core ReValver Cab Proximity is a descending linear range (3 to -3).
    # Validate sorted bounds but preserve native endpoints for normalization.
    if low > high and algo != LINEAR:
        raise ParamError(f"{param.name}: descending nonlinear curve is not qualified")
    if not (min(low, high) - 1e-9 <= display <= max(low, high) + 1e-9):"""
if after in raw:
    print(json.dumps({"alreadyApplied": True}))
else:
    if raw.count(before) != 1:
        raise RuntimeError("Native range guard changed")
    raw = raw.replace(before, after.replace(b"\n", b"\r\n") if b"\r\n" in raw else after)
    path.write_bytes(raw)
    entry.setdefault("sourceSha256", before_hash)
    entry.update(sha256=hashlib.sha256(raw).hexdigest(), bytes=len(raw),
                 adaptation="Validate descending linear bounds without reversing native curve endpoints; reject unqualified descending nonlinear curves.",
                 adaptedFromSha256=before_hash)
    manifest["rangeAdaptedAt"] = datetime.now(UTC).isoformat()
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"rangeAdapted": True, "parentSourcesUnchanged": True}))
