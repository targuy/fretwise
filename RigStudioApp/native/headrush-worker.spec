# Build on each target OS; stdin/stdout remain available to Electron's hidden child process.
from pathlib import Path
from importlib.metadata import distributions
import sys

from PyInstaller.utils.hooks import collect_data_files, collect_submodules, copy_metadata

native = Path(SPECPATH).resolve()
app_root = native.parent
bluetooth_data = collect_data_files("bleak") + copy_metadata("bleak")
bluetooth_binaries = []
bluetooth_imports = ["gp150_ble", "gp150_protocol", "gp150_transaction", "gp150_resources", "gp150_resource_transaction", "gp150_resource_delete", "bleak"]
backend = "winrt" if sys.platform == "win32" else "corebluetooth" if sys.platform == "darwin" else "bluezdbus"
bluetooth_imports += collect_submodules("bleak.backends." + backend)
if sys.platform == "win32":
    # WinRT 4 projection tables are loaded by name at runtime, not visible to
    # the Python import graph. Include installed, locked projection packages.
    bluetooth_imports += collect_submodules("winrt", filter=lambda name: ".__pyinstaller" not in name)
    for distribution in distributions():
        if not distribution.metadata.get("Name", "").lower().startswith("winrt"):
            continue
        for file in distribution.files or []:
            directory = str(file.parent).replace("\\", "/")
            if file.name == "_table.pywinrt":
                bluetooth_data.append((str(distribution.locate_file(file)), directory))
                bluetooth_imports.append(directory.replace("/", "."))
            elif file.suffix.lower() in {".dll", ".pyd"}:
                bluetooth_binaries.append((str(distribution.locate_file(file)), directory))
analysis = Analysis(
    [str(native / "worker.py")],
    # The engine is analysed from the repository's single source tree; only the
    # modules the worker actually imports end up in the bundle.
    pathex=[str(app_root.parent / "src")],
    binaries=bluetooth_binaries,
    datas=[
        (str(native / "catalog.json"), "."),
        (str(native / "THIRD_PARTY.md"), "."),
        (str(app_root / "artifacts/native-build/notices/LICENSE_PYTHON.txt"), "."),
    ] + bluetooth_data,
    hiddenimports=sorted(set(bluetooth_imports)), hookspath=[], hooksconfig={}, runtime_hooks=[],
    excludes=["numpy", "music21", "guitarpro", "fastapi", "uvicorn", "tkinter"],
    noarchive=False,
)
archive = PYZ(analysis.pure)
executable = EXE(archive, analysis.scripts, [], exclude_binaries=True,
    name="headrush-worker", debug=False, bootloader_ignore_signals=False,
    strip=False, upx=False, console=True, disable_windowed_traceback=False)
bundle = COLLECT(executable, analysis.binaries, analysis.datas,
    strip=False, upx=False, name="headrush-worker")
