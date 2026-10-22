"""Private immutable banks and generated exports, with bounded untrusted uploads."""

from __future__ import annotations

import hashlib
import io
import json
import lzma
import math
import os
import re
import stat
import uuid
import zipfile
import zlib
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

# Any is restricted to JSON manifests and recipes.
MAX_UPLOAD = 2 * 1024 * 1024
MAX_PRESETS = 200
PRST_SIZE = 1128
_ID = re.compile(r"[0-9a-f]{32}\Z")


class ValetonError(ValueError):
    """An actionable offline Studio validation failure."""

    def __init__(self, code: str, detail: str, status: int = 400) -> None:
        super().__init__(detail)
        self.code, self.detail, self.status = code, detail, status


def strict_json(raw: str | bytes, *, limit: int = 256 * 1024) -> dict[str, Any]:
    """Reject duplicate keys, non-finite numbers, non-objects and oversized JSON."""
    try:
        size = len(raw.encode("utf-8") if isinstance(raw, str) else raw)
    except UnicodeError:
        raise ValetonError("invalid_json", "Texte JSON Unicode invalide.", 422) from None
    if size > limit:
        raise ValetonError("json_too_large", "Recette JSON trop volumineuse.", 413)

    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        result: dict[str, Any] = {}
        for key, value in items:
            key.encode("utf-8")
            if key in result:
                raise ValueError("duplicate")
            result[key] = value
        return result

    def constant(_: str) -> None:
        raise ValueError("nonfinite")

    try:
        value = json.loads(raw, object_pairs_hook=pairs, parse_constant=constant)
        if not isinstance(value, dict):
            raise ValueError("object")
        pending = [(value, 0)]
        count = 0
        while pending:
            item, depth = pending.pop()
            count += 1
            if depth > 32 or count > 100000:
                raise ValueError("budget")
            if isinstance(item, float) and not math.isfinite(item):
                raise ValueError("nonfinite")
            if isinstance(item, str):
                item.encode("utf-8")
            if isinstance(item, (dict, list)):
                children = item.values() if isinstance(item, dict) else item
                if len(item) + len(pending) + count > 100000:
                    raise ValueError("budget")
                pending.extend((child, depth + 1) for child in children)
        return value
    except (ValueError, UnicodeError, RecursionError):
        raise ValetonError(
            "invalid_json", "Objet JSON strict attendu, sans doublons ni NaN.", 422
        ) from None


def _filename(name: str) -> str:
    normalized = name.replace("\\", "/")
    path = PurePosixPath(normalized)
    if (
        not name
        or len(name) > 240
        or path.is_absolute()
        or ":" in name
        or ".." in path.parts
        or any(ord(c) < 32 for c in name)
    ):
        raise ValetonError("unsafe_name", "Chemin d'export interdit.")
    return path.name


def unpack_uploads(files: list[tuple[str, bytes]]) -> dict[str, bytes]:
    """Read PRST files or ZIP entries in memory; never extract user paths to disk."""
    sources: dict[str, bytes] = {}
    seen: set[str] = set()
    if sum(len(data) for _, data in files) > MAX_UPLOAD:
        raise ValetonError("upload_too_large", "Export limité à 2 Mio.", 413)

    def add(name: str, data: bytes) -> None:
        leaf = _filename(name)
        if not leaf.lower().endswith(".prst"):
            raise ValetonError(
                "unsupported_file", "Importer uniquement des fichiers .prst ou un ZIP."
            )
        if leaf.casefold() in seen:
            raise ValetonError("duplicate_file", "Deux exports portent le même nom.")
        if len(data) != PRST_SIZE:
            raise ValetonError(
                "invalid_size", "Chaque preset GP-150 doit contenir 1128 octets.", 422
            )
        if len(sources) >= MAX_PRESETS:
            raise ValetonError(
                "too_many_presets", "Une banque accepte au maximum 200 presets.", 413
            )
        seen.add(leaf.casefold())
        sources[leaf] = data

    for name, data in files:
        leaf = _filename(name)
        if not leaf.lower().endswith(".zip"):
            add(name, data)
            continue
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                entries = archive.infolist()
                if len(entries) > 400:
                    raise ValetonError("too_many_entries", "Archive trop volumineuse.", 413)
                for entry in entries:
                    _filename(entry.filename)
                    if stat.S_ISLNK(entry.external_attr >> 16) or entry.flag_bits & 1:
                        raise ValetonError("unsafe_archive", "Archive chiffrée ou lien interdit.")
                    if entry.is_dir():
                        continue
                    if entry.file_size != PRST_SIZE:
                        raise ValetonError(
                            "invalid_size",
                            "Le ZIP doit contenir uniquement des PRST de 1128 octets.",
                            422,
                        )
                    with archive.open(entry) as stream:
                        add(entry.filename, stream.read(PRST_SIZE + 1))
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError,
                EOFError, zlib.error, lzma.LZMAError):
            raise ValetonError("invalid_archive", "Archive ZIP illisible.", 422) from None
    if not sources:
        raise ValetonError("empty_bank", "Aucun preset à importer.")
    return sources


def preset_info(identifier: str, filename: str, data: bytes) -> dict[str, Any]:
    """Return identity metadata without interpreting parameter bytes."""
    return {
        "id": identifier,
        "fileName": filename,
        "name": data[44:60].split(b"\0", 1)[0].decode("utf-8", errors="replace"),
        "slot": int.from_bytes(data[4:6], "little") + 1,
        "sha256": hashlib.sha256(data).hexdigest(),
    }


class ValetonStore:
    """Append-only private banks and export bundles indexed by generated identifiers."""

    def __init__(self, root: Path | None = None) -> None:
        self.root = root or Path(
            os.environ.get(
                "FRETWISE_VALETON_DIR", str(Path.home() / ".fretwise" / "valeton-studio")
            )
        )

    def _safe(self, path: Path) -> Path:
        for parent in (path, *path.parents):
            if (
                parent.is_symlink()
                or getattr(parent.stat() if parent.exists() else None, "st_file_attributes", 0)
                & 0x400
            ):
                raise ValetonError("unsafe_storage", "Stockage Valeton : lien interdit.", 503)
        return path

    def _path(self, kind: str, identifier: str) -> Path:
        if kind not in ("banks", "exports") or not _ID.fullmatch(identifier):
            raise ValetonError("not_found", "Document Valeton introuvable.", 404)
        return self._safe(self.root / kind / identifier)

    def manifest(self, kind: str, identifier: str) -> dict[str, Any]:
        path = self._safe(self._path(kind, identifier) / "manifest.json")
        try:
            with path.open("rb") as stream:
                return strict_json(stream.read(8 * 1024 * 1024 + 1), limit=8 * 1024 * 1024)
        except OSError:
            raise ValetonError("not_found", "Document Valeton introuvable.", 404) from None

    def list_manifests(self, kind: str) -> list[dict[str, Any]]:
        directory = self._safe(self.root / kind)
        if not directory.exists():
            return []
        return [
            self.manifest(kind, entry.name)
            for entry in sorted(directory.iterdir())
            if entry.is_dir() and _ID.fullmatch(entry.name) and (entry / "manifest.json").is_file()
        ]

    def save_bank(self, sources: dict[str, bytes], choices: dict[str, Any]) -> dict[str, Any]:
        identifier = uuid.uuid4().hex
        directory = self._path("banks", identifier)
        directory.mkdir(parents=True, exist_ok=False)
        presets = []
        for number, (name, data) in enumerate(sorted(sources.items())):
            file_id = f"{number:03d}"
            with (directory / f"{file_id}.prst").open("xb") as stream:
                stream.write(data)
            presets.append(preset_info(file_id, name, data))
        manifest = {
            "id": identifier,
            "name": f"Export GP-150 · {len(presets)} presets",
            "count": len(presets),
            "presets": presets,
            "choices": choices,
            "createdAt": datetime.now(UTC).isoformat(),
        }
        self._write_json(directory / "manifest.json", manifest)
        return manifest

    @staticmethod
    def _write_json(path: Path, value: dict[str, Any]) -> None:
        with path.open("x", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)

    def sources(self, identifier: str) -> tuple[dict[str, Any], dict[str, bytes]]:
        manifest = self.manifest("banks", identifier)
        directory = self._path("banks", identifier)
        sources = {}
        for preset in manifest["presets"]:
            if not re.fullmatch(r"[0-9]{3}", preset["id"]):
                raise ValetonError("bank_changed", "Identité de fichier invalide.", 409)
            path = self._safe(directory / f"{preset['id']}.prst")
            with path.open("rb") as stream:
                data = stream.read(PRST_SIZE + 1)
            if len(data) != PRST_SIZE or hashlib.sha256(data).hexdigest() != preset["sha256"]:
                raise ValetonError(
                    "bank_changed", "Une source a changé : réimportez la banque.", 409
                )
            sources[preset["fileName"]] = data
        return manifest, sources

    def save_export(self, files: dict[str, bytes], metadata: dict[str, Any]) -> dict[str, Any]:
        identifier = uuid.uuid4().hex
        directory = self._path("exports", identifier)
        directory.mkdir(parents=True, exist_ok=False)
        descriptors = []
        for name, data in files.items():
            if _filename(name) != name:
                raise ValetonError("unsafe_name", "Nom de sortie interdit.")
            with (directory / name).open("xb") as stream:
                stream.write(data)
            descriptors.append(
                {
                    "name": name,
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "downloadUrl": f"/api/valeton/exports/{identifier}/files/{name}",
                }
            )
        manifest = {
            **metadata,
            "id": identifier,
            "createdAt": datetime.now(UTC).isoformat(),
            "files": descriptors,
            "downloadUrl": f"/api/valeton/exports/{identifier}/download",
        }
        self._write_json(directory / "manifest.json", manifest)
        return manifest

    def download(self, identifier: str, filename: str | None = None) -> tuple[str, bytes]:
        manifest = self.manifest("exports", identifier)
        directory = self._path("exports", identifier)
        allowed = {entry["name"]: entry for entry in manifest["files"]}
        if filename is not None and filename not in allowed:
            raise ValetonError("not_found", "Fichier introuvable.", 404)
        content = {}
        for name, entry in allowed.items():
            if _filename(name) != name:
                raise ValetonError("unsafe_name", "Nom de sortie interdit.")
            with self._safe(directory / name).open("rb") as stream:
                data = stream.read(4 * 1024 * 1024 + 1)
            if len(data) > 4 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != entry["sha256"]:
                raise ValetonError("export_changed", "Le fichier exporté a été modifié.", 409)
            content[name] = data
        if filename is not None:
            return filename, content[filename]
        packed = io.BytesIO()
        with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, data in content.items():
                archive.writestr(name, data)
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        return f"valeton-{identifier[:8]}.zip", packed.getvalue()
