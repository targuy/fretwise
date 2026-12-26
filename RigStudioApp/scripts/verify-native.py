"""Verify the built worker from a relocated bundle with no Python or project paths."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import shutil
import subprocess
import sys
import uuid
from pathlib import Path

APP = Path(__file__).resolve().parents[1]


def main() -> None:
    """Perform only offline ping and plan validation; no device address or write request."""
    source = APP / "native-dist/headrush-worker"
    build = json.loads((source / "build-manifest.json").read_text(encoding="utf-8"))
    for item in build["files"]:
        path = (source / item["path"]).resolve()
        if not path.is_relative_to(source) or hashlib.sha256(path.read_bytes()).hexdigest() != item["sha256"]:
            raise RuntimeError("Bundled worker checksum mismatch: " + item["path"])
    destination = APP / "artifacts" / ("native-isolation-" + str(uuid.uuid4()))
    destination.mkdir(parents=True)
    bundle = destination / "bundle"
    shutil.copytree(source, bundle)
    executable = bundle / ("headrush-worker.exe" if os.name == "nt" else "headrush-worker")
    environment = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP")
                   if key in os.environ}
    environment.update({"PATH": "", "PYTHONPATH": str(destination / "absent-python-path"),
                        "PYTHONHOME": str(destination / "absent-python-home")})
    binding = {"schemaVersion": "rigstudio.headrush.binding.v1", "chainOrder": "as-listed",
               "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
               "rig": {"name": "#RS Offline QA"},
               "song": {"artist": "RigStudio", "title": "Offline QA"},
               "tone": {"summary": "Offline engine packaging check"}, "confidence": "unknown",
               "blocks": [
                   {"module": "Amp", "why": "Amplifier", "params": {
                       "Type": "82 Lead 800 100W", "GainA": 62, "Bass": 55,
                       "Mid": 60, "Treble": 65, "On": True}},
                   {"module": "Cab", "why": "Cabinet", "params": {
                       "CabType": "4x12 Green 25W", "MicType": "Dyn 57", "OnAxis": False}},
               ]}
    nam_binding = copy.deepcopy(binding)
    nam_binding["blocks"] = [{"module": "Neural Amp Modeler", "params": {"On": True},
                              "files": {"LoadedClone": "Neural Amp Modeler/User/[AMP] BE100 #01.nam"}}]
    requests = [{"id": "offline-ping", "action": "ping", "checkGp150Runtime": True},
                {"id": "offline-validate", "action": "validate", "binding": binding},
                {"id": "offline-literal-hash", "action": "validate", "binding": nam_binding}]
    result = subprocess.run([str(executable)], cwd=destination, env=environment,
                            input="".join(json.dumps(request) + "\n" for request in requests),
                            text=True, encoding="utf-8", capture_output=True, timeout=30,
                            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                            check=True)
    responses = [json.loads(line) for line in result.stdout.splitlines()]
    if (len(responses) != 3 or responses[0].get("result", {}).get("ok") is not True
            or responses[0].get("result", {}).get("gp150Runtime", {}).get("ok") is not True
            or responses[0].get("result", {}).get("gp150Runtime", {}).get("hardwareRequests") is not False
            or responses[0].get("result", {}).get("gp150Runtime", {}).get("permanentSave") is not True
            or responses[1].get("result", {}).get("applicable") is not True
            or responses[2].get("result", {}).get("exportable") is not True
            or responses[2].get("result", {}).get("inventoryRequired") is not True
            or responses[2].get("result", {}).get("applicable") is not False):
        raise RuntimeError("Offline native verification failed: " + json.dumps(responses))
    placements = responses[1]["result"]["placements"]
    if [(p["slot"], p["module"]) for p in placements] != [(1, "Amp"), (2, "Cab")]:
        raise RuntimeError("Bundled engine changed the editor's signal order")
    proof = {"schema": "rigstudio.native-isolation.v1", "ok": True,
             "relocatedBundle": True, "searchPathEmpty": True, "pythonPathsAbsent": True,
             "hardwareRequests": False, "httpServerRequired": False,
             "gp150ImportsAndProjectionTables": responses[0]["result"]["gp150Runtime"],
             "literalHashFileNameExportable": True, "filePresenceStillRequiresInventory": True,
             "buildManifestSha256": hashlib.sha256((source / "build-manifest.json").read_bytes()).hexdigest(),
             "responses": responses, "stderr": result.stderr}
    output = destination / "proof.json"
    output.write_text(json.dumps(proof, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"ok": True, "proof": str(output), "bundledBytes": build["bytes"],
                      "plannedSteps": len(responses[1]["result"].get("steps", [])),
                      "hardwareRequests": False}))


if __name__ == "__main__":
    main()
