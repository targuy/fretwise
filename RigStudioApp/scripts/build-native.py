"""Build the autonomous HeadRush worker for the current host OS using the locked Pixi environment."""

from __future__ import annotations

import hashlib
from importlib.metadata import distributions
import json
import platform
import shutil
import subprocess
import sys
from pathlib import Path

import PyInstaller

APP = Path(__file__).resolve().parents[1]
NATIVE = APP / "native"
DIST = APP / "native-dist"
WORK = APP / "artifacts/native-build"


def include_distribution_notices(directory: Path) -> list[dict[str, object]]:
    """Include exact notices of the locked packages whose runtime files are bundled."""
    names = {path.name.casefold() for path in directory.rglob("*") if path.is_file()}
    packages: list[dict[str, object]] = []
    for metadata_path in sorted((Path(sys.prefix) / "conda-meta").glob("*.json")):
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        owned = {Path(path).name.casefold() for path in metadata.get("files", [])}
        matched = sorted(names & owned)
        if not matched and metadata["name"] not in {"python", "pyinstaller"}:
            continue
        cache = Path(metadata.get("extracted_package_dir") or metadata["link"]["source"])
        license_root = cache / "info/licenses"
        license_files = sorted(path for path in license_root.rglob("*") if path.is_file())
        if not license_files:
            raise SystemExit("Missing locked package notice for " + metadata["name"]
                             + "; recreate the locked Pixi native environment and package cache.")
        target = directory / "_internal/third-party" / metadata["name"]
        for origin in license_files:
            destination = target / origin.relative_to(license_root)
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(origin, destination)
        packages.append({"name": metadata["name"], "version": metadata["version"],
                         "build": metadata["build"], "license": metadata.get("license"),
                         "bundledFileNames": matched,
                         "noticeFiles": [path.relative_to(license_root).as_posix()
                                         for path in license_files]})
    if not any(package["name"] == "python" for package in packages):
        raise SystemExit("Build must run in the locked Pixi native environment")
    # Pixi also locks PyPI dependencies. Their notices are in wheel metadata,
    # not conda-meta, and must travel with the Bluetooth worker.
    for distribution in sorted(distributions(), key=lambda item: item.metadata.get("Name", "")):
        name = distribution.metadata.get("Name", "")
        normalized = name.lower().replace("_", "-").replace(".", "-")
        if not (normalized == "bleak" or normalized.startswith("winrt-")
                or normalized.startswith("pyobjc-") or normalized == "dbus-fast"):
            continue
        notice_files = [file for file in distribution.files or []
                        if ".dist-info" in str(file)
                        and ("license" in file.name.lower() or "copying" in file.name.lower()
                             or "/licenses/" in str(file).replace("\\", "/").lower())]
        if not notice_files:
            raise SystemExit("Missing locked Bluetooth package notice for " + name)
        target = directory / "_internal/third-party" / normalized
        retained = []
        for index, origin in enumerate(notice_files):
            destination = target / f"{index:02d}-{origin.name}"
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(distribution.locate_file(origin), destination)
            retained.append(destination.name)
        packages.append({"name": name, "version": distribution.version, "source": "pixi-pypi",
                         "license": distribution.metadata.get("License-Expression")
                         or distribution.metadata.get("License"), "noticeFiles": retained})
    if not any(str(package["name"]).lower() == "bleak" for package in packages):
        raise SystemExit("Locked Bleak package and its license are required for Bluetooth")
    (directory / "_internal/third-party/packages.json").write_text(
        json.dumps(packages, indent=2) + "\n", encoding="utf-8")
    return packages


def main() -> None:
    """Check the shared engine, include notices, build onedir and emit a reproducibility record."""
    # The engine is imported from <repository>/src: prove it needs the standard
    # library only, and record which Git tree of src/fretwise this build used.
    shared_core = json.loads(subprocess.run(
        [sys.executable, str(APP / "scripts/shared-core.py")],
        check=True, capture_output=True, text=True, encoding="utf-8").stdout)
    subprocess.run([sys.executable, str(APP / "scripts/project-catalog.py"), "--check"], check=True)
    if not (NATIVE / "worker.py").is_file():
        raise SystemExit("Missing native/worker.py")
    for destination in (DIST, WORK):
        if not destination.resolve().is_relative_to(APP):
            raise SystemExit("Native build destination escaped RigStudioApp")
    notices = WORK / "notices"
    notices.mkdir(parents=True, exist_ok=True)
    candidates = [Path(sys.base_prefix) / "LICENSE_PYTHON.txt", Path(sys.base_prefix) / "LICENSE.txt", Path(sys.base_prefix) / "share/licenses/python/LICENSE"]
    license_path = next((path for path in candidates if path.is_file()), None)
    if license_path is None:
        raise SystemExit("Python distribution license missing; include its notice before shipping")
    shutil.copyfile(license_path, notices / "LICENSE_PYTHON.txt")
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--distpath", str(DIST), "--workpath", str(WORK / "pyinstaller"), str(NATIVE / "headrush-worker.spec")], cwd=APP, check=True)
    directory = DIST / "headrush-worker"
    packages = include_distribution_notices(directory)
    files = sorted(path for path in directory.rglob("*") if path.is_file())
    record = {"schema": "rigstudio.native-build.v1", "platform": platform.system(), "machine": platform.machine(), "python": platform.python_version(), "pyinstaller": PyInstaller.__version__, "sharedCore": shared_core, "pixiLockSha256": hashlib.sha256((APP / "pixi.lock").read_bytes()).hexdigest(), "bytes": sum(path.stat().st_size for path in files), "files": [{"path": path.relative_to(directory).as_posix(), "bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()} for path in files]}
    record["sourceInputs"] = {str(path.relative_to(APP)).replace("\\", "/"):
                              hashlib.sha256(path.read_bytes()).hexdigest()
                              for path in [NATIVE / "worker.py", NATIVE / "gp150_ble.py",
                                           NATIVE / "gp150_protocol.py", NATIVE / "gp150_transaction.py",
                                           NATIVE / "gp150_resources.py", NATIVE / "gp150_resource_transaction.py",
                                           NATIVE / "gp150_resource_delete.py",
                                           NATIVE / "headrush-worker.spec",
                                           NATIVE / "catalog.json",
                                           NATIVE / "THIRD_PARTY.md",
                                           Path(__file__), APP / "scripts/shared-core.py",
                                           APP / "scripts/project-catalog.py"]}
    record["packages"] = packages
    (directory / "build-manifest.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"nativeDirectory": str(directory), "platform": record["platform"], "python": record["python"], "pyinstaller": record["pyinstaller"], "files": len(files), "bytes": record["bytes"], "sharedCoreTree": shared_core["tree"], "sharedCoreDirty": shared_core["dirty"]}))


if __name__ == "__main__":
    main()
