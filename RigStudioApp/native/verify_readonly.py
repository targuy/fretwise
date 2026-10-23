"""Explicit integration check against one Core; writes are unavailable by construction."""

from __future__ import annotations

import json
import sys
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path

from worker import Worker


def forbidden_write(*args, **kwargs):
    raise AssertionError("Hardware write is forbidden in this read-only verification")


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python native/verify_readonly.py HOST")
    started = datetime.now(UTC)
    worker = Worker(write_factory=forbidden_write)
    with tempfile.TemporaryDirectory() as directory:
        common = {"host": sys.argv[1], "dataDir": directory, "allowWrite": False,
                  "connectionRevision": 1}
        before = worker.dispatch({**common, "action": "status"})
        if before.get("reachable") is not True:
            raise RuntimeError("HeadRush unreachable: " + str(before.get("error")))
        binding = {"schemaVersion": "fretwise.device.binding.v2",
                   "device": {"deviceId": "headrush-core", "appVersion": worker.catalog.app_version},
                   "rig": {"name": "#FW - App Native QA"},
                   "song": {"artist": "RigStudioApp", "title": "Native read-only QA"},
                   "blocks": [{"module": "Amp", "params": {"On": True, "Type": "82 Lead 800 100W", "GainA": 62}},
                              {"module": "Cab", "params": {"On": True, "CabType": "4x12 Green 25W"}}]}
        result, error = None, None
        try:
            result = worker.dispatch({**common, "action": "preview", "binding": binding, "rigId": str(uuid.uuid4())})
        except Exception as exc:
            error = str(exc)
        after = worker.dispatch({**common, "action": "status"})
        changed = [key for key in before if before.get(key) != after.get(key)]
        output = Path(__file__).resolve().parent.parent / "artifacts" / ("native-readonly-" + started.strftime("%Y%m%dT%H%M%SZ") + ".json")
        output.parent.mkdir(exist_ok=True)
        output.write_text(json.dumps({"startedAt": started.isoformat(), "before": before, "after": after,
            "changed": changed, "preview": result, "error": error, "hardwareWriteCalled": False,
            "oldStudioUsed": False}, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"artifact": str(output), "ok": error is None and not changed,
                          "loadedRig": after.get("loadedRig"), "loadedId": after.get("loadedId"),
                          "dirty": after.get("loadedDirty"), "changed": changed, "error": error,
                          "mode": result["preview"]["mode"] if result else None,
                          "hardwareWriteCalled": False, "oldStudioUsed": False}, ensure_ascii=False))
        if error or changed:
            raise SystemExit(1)


if __name__ == "__main__":
    main()
