# Build on each target OS; stdin/stdout remain available to Electron's hidden child process.
from pathlib import Path

native = Path(SPECPATH).resolve()
app_root = native.parent
analysis = Analysis(
    [str(native / "worker.py")],
    pathex=[str(native / "vendor")],
    binaries=[],
    datas=[
        (str(native / "catalog.json"), "."),
        (str(native / "provenance.json"), "."),
        (str(native / "THIRD_PARTY.md"), "."),
        (str(app_root / "artifacts/native-build/notices/LICENSE_PYTHON.txt"), "."),
    ],
    hiddenimports=[], hookspath=[], hooksconfig={}, runtime_hooks=[],
    excludes=["numpy", "music21", "guitarpro", "fastapi", "uvicorn", "tkinter"],
    noarchive=False,
)
archive = PYZ(analysis.pure)
executable = EXE(archive, analysis.scripts, [], exclude_binaries=True,
    name="headrush-worker", debug=False, bootloader_ignore_signals=False,
    strip=False, upx=False, console=True, disable_windowed_traceback=False)
bundle = COLLECT(executable, analysis.binaries, analysis.datas,
    strip=False, upx=False, name="headrush-worker")
