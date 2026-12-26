"""Preview two existing native bindings on a Core; no write client can be constructed."""
from __future__ import annotations

import json
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "native"))
from worker import Worker  # noqa: E402


def forbidden_write(*args, **kwargs):
    raise AssertionError("Device writing unavailable in this verification")


def main() -> None:
    if len(sys.argv) != 3:
        raise SystemExit("Usage: check-back-in-black-headrush-readonly.py HOST VARIANTS_DIRECTORY")
    directory = Path(sys.argv[2]).resolve(strict=True)
    worker = Worker(write_factory=forbidden_write)
    common = {"host": sys.argv[1], "dataDir": str(directory / "readonly-state"),
              "allowWrite": False, "connectionRevision": 1}
    before = worker.dispatch({**common, "action": "status"})
    report = {"before": before, "hardwareWrites": False, "audioQualified": False, "variants": []}
    if before.get("reachable") is True:
        for variant in ("internal", "nam"):
            binding = json.loads((directory / f"headrush-{variant}.headrush.binding.json").read_text(encoding="utf-8"))
            try:
                result = worker.dispatch({**common, "action": "preview", "binding": binding, "rigId": str(uuid.uuid4())})
                report["variants"].append({"variant": variant, "success": True, "preview": result["preview"]})
            except Exception as error:
                report["variants"].append({"variant": variant, "success": False, "error": str(error)})
    after = worker.dispatch({**common, "action": "status"})
    report["after"] = after
    report["changed"] = [key for key in before if before.get(key) != after.get(key)]
    report["success"] = len(report["variants"]) == 2 and all(item["success"] for item in report["variants"]) and not report["changed"]
    destination = directory / "headrush-readonly.json"
    destination.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"report": str(destination), "success": report["success"], "reachable": before.get("reachable"),
                      "loadedRig": before.get("loadedRig"), "dirty": before.get("loadedDirty"),
                      "variants": [{key: value for key, value in item.items() if key != "preview"} for item in report["variants"]]}))
    if not report["success"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
