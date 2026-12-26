"""Identify the FretWise engine the worker imports straight from ``../src``.

Rig Studio no longer keeps a copy of the HeadRush engine. ``native/worker.py``
imports ``fretwise.*`` from the repository's single source tree, in development
and at build time alike. This script is the only coupling check left:

* it resolves the worker's import closure with ``python -S`` (no site-packages),
  so a third-party import creeping into the shared engine fails here instead of
  in a packaged worker;
* it reports which files make up that closure and their hashes, which the native
  build records next to the Git tree of ``src/fretwise``.

Nothing is copied, patched or pinned: there is no manifest to refresh.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import subprocess
import sys
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
REPOSITORY = APP.parent
SOURCE = REPOSITORY / "src"
WORKER = APP / "native" / "worker.py"
PACKAGE = "src/fretwise"

PROBE = """
import importlib, json, sys
source, names = sys.argv[1], sys.argv[2:]
sys.path.insert(0, source)
failures = []
for name in names:
    try:
        importlib.import_module(name)
    except Exception as exc:
        failures.append(f"{name}: {type(exc).__name__}: {exc}")
loaded = {name: module.__file__ for name, module in sys.modules.items()
          if (name == "fretwise" or name.startswith("fretwise."))
          and getattr(module, "__file__", None)}
print(json.dumps({"failures": failures, "loaded": loaded}))
"""


class SharedCoreError(RuntimeError):
    """The shared engine cannot be used by the standalone worker as it stands."""


def worker_imports() -> list[str]:
    """Return the ``fretwise`` modules imported at the top level of the worker."""
    tree = ast.parse(WORKER.read_text(encoding="utf-8"))
    names = {node.module for node in tree.body
             if isinstance(node, ast.ImportFrom) and node.module
             and node.module.split(".")[0] == "fretwise"}
    names |= {alias.name for node in tree.body if isinstance(node, ast.Import)
              for alias in node.names if alias.name.split(".")[0] == "fretwise"}
    if not names:
        raise SharedCoreError("native/worker.py imports no fretwise module")
    return sorted(names)


def closure() -> dict[str, str]:
    """Import the worker's engine with the standard library only; hash what loaded.

    Returns:
        Repository-relative path of every loaded ``fretwise`` file, mapped to the
        SHA-256 of its content with LF line endings (stable across checkouts).

    Raises:
        SharedCoreError: A module is missing, or needs a third-party package.
    """
    if not (SOURCE / "fretwise" / "__init__.py").is_file():
        raise SharedCoreError(f"FretWise sources not found at {SOURCE}")
    done = subprocess.run(
        # -I: ignore PYTHON* variables and the current directory; -S: no site-packages.
        [sys.executable, "-I", "-S", "-c", PROBE, str(SOURCE), *worker_imports()],
        capture_output=True, text=True, encoding="utf-8", check=False,
    )
    if done.returncode != 0:
        raise SharedCoreError("Import probe crashed:\n" + done.stderr.strip())
    report = json.loads(done.stdout)
    if report["failures"]:
        raise SharedCoreError(
            "The engine shared with Rig Studio must import with the standard library only:\n  "
            + "\n  ".join(report["failures"])
        )
    files: dict[str, str] = {}
    for location in report["loaded"].values():
        path = Path(location).resolve()
        if not path.is_relative_to(SOURCE):
            raise SharedCoreError(f"fretwise module loaded from outside {SOURCE}: {path}")
        content = path.read_bytes().replace(b"\r\n", b"\n")
        files[path.relative_to(REPOSITORY).as_posix()] = hashlib.sha256(content).hexdigest()
    return dict(sorted(files.items()))


def git(*arguments: str) -> str:
    """Run Git at the repository root and return its trimmed output."""
    done = subprocess.run(["git", "-C", str(REPOSITORY), *arguments],
                          capture_output=True, text=True, check=True)
    return done.stdout.strip()


def identity() -> dict[str, object]:
    """Describe the engine build input: Git tree, cleanliness and loaded files."""
    files = closure()
    digest = hashlib.sha256(json.dumps(files, sort_keys=True).encode("utf-8")).hexdigest()
    return {
        "path": PACKAGE,
        "commit": git("rev-parse", "HEAD"),
        "tree": git("rev-parse", f"HEAD:{PACKAGE}"),
        "dirty": bool(git("status", "--porcelain=v1", "--untracked-files=normal", "--", PACKAGE)),
        "sha256": digest,
        "files": files,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true",
                        help="only prove the standard-library-only closure (no Git needed)")
    arguments = parser.parse_args()
    try:
        if arguments.check:
            loaded = closure()
            print(json.dumps({"sharedCoreVerified": True, "files": len(loaded)}))
        else:
            print(json.dumps(identity(), indent=2))
    except SharedCoreError as error:
        raise SystemExit(str(error)) from error
