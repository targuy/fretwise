# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller recipe: ``src/`` holds the program, ``data/`` is added beside it.

FretWise finds ``data/`` relative to ``src/fretwise``; naming the contents directory
``src`` keeps that layout, so no path logic differs between checkout and package.
"""
import os
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

ROOT = Path(SPECPATH).parents[1]
SOURCE = ROOT / "src"
STATIC = SOURCE / "fretwise/web/static"

# Research pages belong to Rig Studio; the former wood and knob artwork is unused.
UNUSED_IMAGES = {"BACKGROUND.png", "BACKGROUND_STRIP.png", "backgrounds.png",
                 "backgrounds with knobs.png", "splashscreen.jpg", "paper.png"}
UNUSED_STATIC = ("research/", "img/icons/", "img/wood/")


def static_files():
    for path in STATIC.rglob("*"):
        relative = path.relative_to(STATIC).as_posix()
        if (path.is_file() and path.name not in UNUSED_IMAGES
                and not relative.startswith(UNUSED_STATIC)):
            yield str(path), str(Path("fretwise/web/static", relative).parent)


def package_files():
    for path in (SOURCE / "fretwise").rglob("*"):
        if (path.is_file() and path.suffix in {".json", ".yaml", ".md"}
                and STATIC not in path.parents):
            yield str(path), str(path.parent.relative_to(SOURCE))


analysis = Analysis(
    [str(Path(SPECPATH, "server.py"))],
    pathex=[str(SOURCE)],
    datas=[*static_files(), *package_files()],
    hiddenimports=[*collect_submodules("uvicorn"), *collect_submodules("guitarpro"),
                   "mido.backends"],
    # Installed for development, tests, training or host MIDI: never used here.
    excludes=["fitz", "pymupdf", "mirdata", "librosa", "scipy", "sklearn", "matplotlib",
              "pandas", "numba", "llvmlite", "soundfile", "pebble", "rtmidi", "pytest",
              "tkinter", "IPython", "sympy", "xgboost", "onnx", "pygame"],
)


def needed(entry):
    """Drop the service descriptions of cloud APIs FretWise never calls."""
    name = entry[0].replace(os.sep, "/")
    if name.startswith("botocore/data/"):
        parts = name.split("/")
        return len(parts) == 3 or parts[2] in {"s3", "sts"}
    if name.startswith("boto3/data/"):
        parts = name.split("/")
        return len(parts) == 3 or parts[2] == "s3"
    if name.startswith("googleapiclient/discovery_cache/documents/"):
        return name.rsplit("/", 1)[-1] == "drive.v3.json"
    # Scores shipped with music21 for teaching, and the pretty_midi test soundfont.
    return not name.startswith("music21/corpus/") and not name.endswith("TimGM6mb.sf2")


analysis.datas = [entry for entry in analysis.datas if needed(entry)]
archive = PYZ(analysis.pure)
program = EXE(archive, analysis.scripts, [], exclude_binaries=True, name="fretwise-server",
              console=True, upx=False, contents_directory="src",
              icon=str(ROOT / "FretWiseApp/packaging/icon.ico") if os.name == "nt" else None)
COLLECT(program, analysis.binaries, analysis.datas, upx=False, name="fretwise-server")
