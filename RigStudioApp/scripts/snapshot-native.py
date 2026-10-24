"""Explicitly capture project-owned HeadRush modules; ordinary builds only verify this snapshot."""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
NATIVE = APP / "native"
MANIFEST = NATIVE / "provenance.json"
ORDER_SPEC = APP / "scripts" / "headrush-order-adaptations.json"
ORDER_ADAPTATIONS = json.loads(ORDER_SPEC.read_text(encoding="utf-8"))["modules"]
CORE = "binding_contract bindings catalog chain client compatibility params plan provision pusher scenes snapshot".split()
MODULES = [f"fretwise/devices/headrush_core/{name}.py" for name in CORE] + [
    "fretwise/models.py", "fretwise/parser/base.py", "fretwise/gears/naming.py",
    "fretwise/rig_research/file_inventory.py",
]
PACKAGES = ["fretwise", "fretwise/devices", "fretwise/devices/headrush_core", "fretwise/parser", "fretwise/gears", "fretwise/rig_research"]
PROJECTIONS = [
    ("fretwise/rig_research/dossier.py", "DossierError", ""),
    ("fretwise/rig_research/history.py", "content_hash",
     "import hashlib\nimport json\n\nfrom fretwise.rig_research.dossier import DossierError\n\n"),
]
MODULE_ADAPTATIONS = {
    "fretwise/devices/headrush_core/plan.py": [
        ('if not name.startswith(GENERATED_PREFIX):',
         'if not name.startswith((GENERATED_PREFIX, "#RS ")):'),
    ],
    "fretwise/devices/headrush_core/pusher.py": [
        ('if not loaded.startswith(GENERATED_PREFIX):',
         'if not loaded.startswith((GENERATED_PREFIX, "#RS ")):'),
        ('if not name.startswith(GENERATED_PREFIX):',
         'if not name.startswith((GENERATED_PREFIX, "#RS ")):'),
    ],
}
PREFIX_ADAPTATION = ("Accept #RS names alongside original #FW prefix in native plan/pusher guards. "
                    "Worker restricts new creation to #RS, legacy #FW to an existing local GUID binding, "
                    "and source selection to exact pinned SCRATCH/known GUID. No other source edits.")
ORDER_ADAPTATION = ("RigStudio explicit ordered binding schema; preserve editor order in 14 serial "
                   "slots with routing metadata preflight and readback; legacy FretWise placement "
                   "retained. Reproducible exact-byte patch in scripts/headrush-order-adaptations.json.")


def apply_order_adaptation(module: str, raw: bytes) -> bytes:
    """Apply only a reviewed snapshot delta; changed source bytes require fresh review."""
    patch = ORDER_ADAPTATIONS.get(module)
    if patch is None:
        return raw
    if hashlib.sha256(raw).hexdigest() != patch["baselineSha256"]:
        raise ValueError(f"Ordered-chain adaptation baseline changed: {module}")
    for before, after in patch["replacements"]:
        needle = before.encode("utf-8")
        if raw.count(needle) != 1:
            raise ValueError(f"Ordered-chain adaptation context changed: {module}")
        raw = raw.replace(needle, after.encode("utf-8"))
    if hashlib.sha256(raw).hexdigest() != patch["resultSha256"]:
        raise ValueError(f"Ordered-chain adaptation result changed: {module}")
    return raw


def adapted_module(module: str, raw: bytes) -> bytes:
    """Apply auditable exact expressions; refuse any drift in the source being adapted."""
    for before, after in MODULE_ADAPTATIONS.get(module, []):
        needle = before.encode("utf-8")
        if raw.count(needle) != 1:
            raise ValueError(f"Native adaptation source changed: {module}: {before}")
        raw = raw.replace(needle, after.encode("utf-8"))
    return apply_order_adaptation(module, raw)


def adapt_existing_modules() -> None:
    """Adapt the verified frozen snapshot without reading or replacing dirty parent sources."""
    manifest = verify()
    changes = []
    for item in manifest["files"]:
        module = str(item["destination"]).removeprefix("vendor/")
        if module not in MODULE_ADAPTATIONS or str(item.get("adaptation", "")).startswith(PREFIX_ADAPTATION):
            continue
        path = NATIVE / item["destination"]
        raw = path.read_bytes()
        projected = adapted_module(module, raw)
        changes.append((path, projected, item, hashlib.sha256(raw).hexdigest()))
    for path, projected, item, original_hash in changes:
        path.write_bytes(projected)
        item.update(sourceSha256=original_hash, sha256=digest(path), bytes=len(projected),
                    adaptation=PREFIX_ADAPTATION)
    manifest["moduleAdaptedAt"] = datetime.now(UTC).isoformat()
    manifest["sourcePolicy"] = "Working-tree source snapshot with explicitly recorded projections/adaptations; original and destination SHA256 retained. No parent source needed at runtime or normal build."
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    verify()
    print(json.dumps({"adaptedModules": len(changes), "parentSourcesUnchanged": True}))


def digest(path: Path) -> str:
    """Hash exact original bytes, retaining CRLF where present."""
    return hashlib.sha256(path.read_bytes()).hexdigest()


def project_catalog(origin: Path, repository: Path) -> dict[str, object]:
    """Remove capture-specific identity and selected filenames, retaining technical fields."""
    origin = origin.resolve()
    if not origin.is_file() or origin.is_symlink():
        raise ValueError(f"Missing or unsafe catalog source: {origin}")
    document = json.loads(origin.read_text(encoding="utf-8-sig"))
    document["deviceName"] = "HeadRush Core"
    selectors = 0
    changed_defaults = 0
    stack = [document]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            if "file_type" in item or "fileType" in item or item.get("type") == "file":
                selectors += 1
                if "default" in item:
                    changed_defaults += item["default"] != ""
                    item["default"] = ""
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    target = NATIVE / "catalog.json"
    target.write_text(json.dumps(document, ensure_ascii=False, indent=1) + "\n",
                      encoding="utf-8", newline="\n")
    relative = origin.relative_to(repository).as_posix()
    status = subprocess.run(["git", "status", "--porcelain", "--", relative], cwd=repository,
                            capture_output=True, text=True, check=True).stdout.strip()
    revision = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repository,
                              capture_output=True, text=True, check=True).stdout.strip()
    return {"source": relative, "destination": "catalog.json", "sha256": digest(target),
            "sourceSha256": digest(origin), "sourceCommit": revision,
            "bytes": target.stat().st_size, "gitStatus": status,
            "adaptation": "Generic HeadRush Core deviceName and empty file-selector defaults; all other JSON fields preserved.",
            "fileSelectors": selectors, "changedFileDefaults": changed_defaults}


def refresh_catalog(source: Path, catalog: Path) -> None:
    """Refresh only the catalog projection; preserve every vendored module and its provenance."""
    manifest = verify()
    projected = project_catalog(catalog, source.resolve().parent)
    manifest["files"] = [projected if item["destination"] == "catalog.json" else item
                         for item in manifest["files"]]
    manifest["catalogProjectedAt"] = datetime.now(UTC).isoformat()
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    verify()
    print(json.dumps({"catalogProjected": True, "fileSelectors": projected["fileSelectors"],
                      "changedFileDefaults": projected["changedFileDefaults"],
                      "vendorUnchanged": True}))


def verify() -> dict[str, object]:
    """Verify frozen sources without requiring the parent repository or Python packages."""
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if manifest.get("schema") != "rigstudio.native-source.v1":
        raise ValueError("Unknown native source provenance")
    if manifest.get("orderAdaptationSpecSha256") != digest(ORDER_SPEC):
        raise ValueError("Ordered-chain adaptation specification changed")
    for item in manifest["files"]:
        path = (NATIVE / item["destination"]).resolve()
        if not path.is_relative_to(NATIVE) or digest(path) != item["sha256"]:
            raise ValueError(f"Native snapshot changed: {item['destination']}")
    return manifest


def snapshot(source: Path, catalog: Path) -> None:
    """Copy only selected business modules and record dirty-worktree provenance explicitly."""
    source = source.resolve()
    repository = source.parent
    result = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repository, capture_output=True, text=True, check=True)
    revision = result.stdout.strip()
    sources = [(source / module, Path("vendor") / module) for module in MODULES]
    for origin, _destination in sources:
        if not origin.is_file() or origin.is_symlink():
            raise ValueError(f"Missing or unsafe source: {origin}")
    files: list[dict[str, object]] = []
    for origin, destination in sources:
        target = NATIVE / destination
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(origin, target)
        module = origin.relative_to(source).as_posix()
        if module in MODULE_ADAPTATIONS or module in ORDER_ADAPTATIONS:
            target.write_bytes(adapted_module(module, origin.read_bytes()))
        relative = origin.relative_to(repository).as_posix()
        status = subprocess.run(["git", "status", "--porcelain", "--", relative], cwd=repository, capture_output=True, text=True, check=True).stdout.strip()
        files.append({"source": relative, "destination": destination.as_posix(), "sha256": digest(target), "bytes": target.stat().st_size, "gitStatus": status})
        if module in MODULE_ADAPTATIONS or module in ORDER_ADAPTATIONS:
            notes = [PREFIX_ADAPTATION] if module in MODULE_ADAPTATIONS else []
            if module in ORDER_ADAPTATIONS:
                notes.append(ORDER_ADAPTATION)
            files[-1].update(sourceSha256=digest(origin), adaptation=" ".join(notes))
    files.append(project_catalog(catalog, repository))
    # Only the canonical JSON hash and its exact exception class are needed from
    # the dossier subsystem. Preserve their source text, excluding score imports.
    for module, symbol, imports in PROJECTIONS:
        origin = source / module
        if not origin.is_file() or origin.is_symlink():
            raise ValueError(f"Missing or unsafe projected source: {origin}")
        original = origin.read_bytes().decode("utf-8-sig")
        nodes = [node for node in ast.parse(original).body
                 if isinstance(node, (ast.ClassDef, ast.FunctionDef)) and node.name == symbol]
        if len(nodes) != 1:
            raise ValueError(f"Expected exactly one source definition: {module}:{symbol}")
        node = nodes[0]
        segment = ast.get_source_segment(original, node)
        if segment is None:
            raise ValueError(f"Missing source segment: {module}:{symbol}")
        destination = Path("vendor") / module
        target = NATIVE / destination
        target.parent.mkdir(parents=True, exist_ok=True)
        content = ('"""Projected standalone dependency; symbol source preserved exactly."""\n\n'
                   + "from __future__ import annotations\n\n" + imports + segment + "\n")
        target.write_bytes(content.encode("utf-8"))
        relative = origin.relative_to(repository).as_posix()
        status = subprocess.run(["git", "status", "--porcelain", "--", relative], cwd=repository,
                                capture_output=True, text=True, check=True).stdout.strip()
        files.append({"source": relative, "destination": destination.as_posix(),
                      "sha256": digest(target), "bytes": target.stat().st_size,
                      "gitStatus": status, "sourceSha256": digest(origin),
                      "symbol": symbol, "sourceLines": [node.lineno, node.end_lineno],
                      "symbolSha256": hashlib.sha256(segment.encode("utf-8")).hexdigest(),
                      "adaptation": "Exact selected symbol with minimal imports; unrelated music dossier dependencies omitted."})
    # Original package initializers eagerly import unrelated music parsers. These explicit
    # packaging shims retain the namespace; business changes are explicit adaptations above.
    for package in PACKAGES:
        destination = Path("vendor") / package / "__init__.py"
        target = NATIVE / destination
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text('"""Minimal RigStudio namespace for the verified standalone HeadRush snapshot."""\n', encoding="utf-8")
        files.append({"source": None, "destination": destination.as_posix(), "sha256": digest(target), "bytes": target.stat().st_size, "adaptation": "Namespace-only initializer; no eager score-parser imports."})
    manifest = {"schema": "rigstudio.native-source.v1", "capturedAt": datetime.now(UTC).isoformat(), "parentCommit": revision, "sourcePolicy": "Working-tree source snapshot with explicitly recorded projections/adaptations; original and destination SHA256 retained. No parent source needed at runtime or normal build.", "files": files}
    manifest["orderAdaptationSpecSha256"] = digest(ORDER_SPEC)
    MANIFEST.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    verify()
    print(json.dumps({"snapshotFiles": len(files), "parentCommit": revision, "dirtyInputs": sum(bool(item.get("gitStatus")) for item in files)}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--catalog", type=Path)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--catalog-only", action="store_true")
    parser.add_argument("--adapt-modules", action="store_true")
    args = parser.parse_args()
    if args.adapt_modules:
        adapt_existing_modules()
    elif args.check:
        verified = verify()
        print(json.dumps({"snapshotVerified": True, "files": len(verified["files"])}))
    elif args.source:
        catalog_path = args.catalog or args.source.resolve().parent / "data/devices/headrush-core/catalog/5.2.0.2a405ee.json"
        if args.catalog_only:
            refresh_catalog(args.source, catalog_path)
        else:
            snapshot(args.source, catalog_path)
    else:
        parser.error("Choose --check or explicit --source; ordinary builds never resnapshot automatically.")
