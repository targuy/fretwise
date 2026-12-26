"""Freeze the FretWise server for the current system, with its models, data and notices.

Run it in the locked environment: ``pixi run -e packaging build-native``.
"""

from __future__ import annotations

import json
import platform
import shutil
import subprocess
import sys
from importlib.metadata import distributions
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
ROOT = APP.parent
DIST = APP / "native-dist"
WORK = APP / "artifacts/native-build"
SERVER = DIST / "fretwise-server"

#: General MIDI sounds used by the player until the user picks others.
SOUNDFONT = "GeneralUser-GS.sf3"


def copy_data() -> None:
    """Copy the runtime data; the fingering models are checked against their manifest."""
    sys.path.insert(0, str(ROOT / "src"))
    from fretwise.model_bundle import validate_model_bundle

    models = ROOT / "data/models"
    target = SERVER / "data"
    (target / "models").mkdir(parents=True)
    manifest = json.loads((models / "runtime_bundle.json").read_text(encoding="utf-8"))
    for name in ["runtime_bundle.json", *(entry["name"] for entry in manifest["files"])]:
        shutil.copyfile(models / name, target / "models" / name)
    status = validate_model_bundle(target / "models")
    if not status.available:
        raise SystemExit("Fingering models refused: " + "; ".join(status.errors))
    shutil.copytree(ROOT / "data/patterns", target / "patterns")
    (target / "sounds").mkdir()
    shutil.copyfile(ROOT / "data/sounds" / SOUNDFONT, target / "sounds" / SOUNDFONT)


def bundled_modules() -> set[str]:
    """Return the top-level names PyInstaller actually packaged."""
    table = (WORK / "pyinstaller/fretwise-server/xref-fretwise-server.html").read_text(
        encoding="utf-8", errors="replace")
    return {part.split('"')[0].split(".")[0].casefold()
            for part in table.split('<a name="')[1:]}


def copy_notices() -> list[dict[str, object]]:
    """Include the licence texts of the packaged dependencies."""
    modules = bundled_modules()
    notices = SERVER / "third-party"
    packages: list[dict[str, object]] = []
    for distribution in sorted(distributions(), key=lambda item: str(item.metadata["Name"])):
        name = str(distribution.metadata["Name"])
        files = distribution.files or []
        top_level = {Path(str(file)).parts[0].removesuffix(".py").casefold() for file in files}
        if name.casefold() == "fretwise" or not top_level & modules:
            continue
        retained = []
        for file in files:
            path = str(file).replace("\\", "/")
            # Most wheels keep their notices in .dist-info, some at the package root.
            if (".dist-info/" in path or path.count("/") == 1) and any(
                    word in path.lower() for word in ("license", "licence", "copying", "notice")):
                source = Path(str(distribution.locate_file(file)))
                if source.is_file():
                    destination = notices / name / source.name
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source, destination)
                    retained.append(source.name)
        packages.append({
            "name": name, "version": distribution.version,
            "license": distribution.metadata.get("License-Expression")
            or str(distribution.metadata.get("License") or "").strip().split("\n")[0][:120]
            or [value for key, value in distribution.metadata.items()
                if key == "Classifier" and value.startswith("License")],
            "homepage": distribution.metadata.get("Home-page")
            or distribution.metadata.get_all("Project-URL"),
            "noticeFiles": retained})
    python_license = next((path for path in (
        Path(sys.base_prefix) / "LICENSE_PYTHON.txt", Path(sys.base_prefix) / "LICENSE.txt")
        if path.is_file()), None)
    if python_license is None:
        raise SystemExit("Python licence missing from the build environment")
    notices.mkdir(exist_ok=True)
    shutil.copyfile(python_license, notices / "LICENSE_PYTHON.txt")
    shutil.copyfile(APP / "packaging/THIRD_PARTY.md", notices / "README.md")
    (notices / "packages.json").write_text(json.dumps(packages, indent=2) + "\n",
                                           encoding="utf-8")
    return packages


def main() -> None:
    """Freeze the server, then add what it needs beside it."""
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
                    "--log-level", "WARN", "--distpath", str(DIST),
                    "--workpath", str(WORK / "pyinstaller"),
                    str(APP / "native/fretwise-server.spec")], cwd=APP, check=True)
    copy_data()
    packages = copy_notices()
    size = sum(path.stat().st_size for path in SERVER.rglob("*") if path.is_file())
    print(json.dumps({"server": str(SERVER), "platform": platform.system(),
                      "machine": platform.machine(), "bytes": size, "packages": len(packages),
                      "withoutNotice": [package["name"] for package in packages
                                        if not package["noticeFiles"]]}))


if __name__ == "__main__":
    main()
