"""Verify selected local Tone3000 files without claiming device availability.

The import preserves declared metadata separately from measured byte identity.
No model parser, device installation, calibration or native operation is implied.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from collections.abc import Sequence
from copy import deepcopy
from datetime import datetime
from pathlib import Path, PureWindowsPath
from typing import cast
from urllib.parse import urlsplit

from fretwise.rig_research.dossier import MAX_DOCUMENT_BYTES, decode_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.resources import (
    asset_resource,
    content_hash,
    validate_resources_document,
)

SCHEMA_VERSION = "tone3000.assets.import.v1"
PRODUCER_VERSION = "tone3000-assets.1"
MAX_SIDECARS = 16
MAX_SIDECAR_BYTES = 64 * 1024
MAX_ASSET_BYTES = 256 * 1024 * 1024
MAX_TOTAL_ASSET_BYTES = 512 * 1024 * 1024
_SIDECAR_FIELDS = (
    "tone_id model_id format filename sha256 size_bytes tone_title creator license "
    "architecture_version size public_url downloaded_at devices source"
)
_LIMITATIONS = [
    "Byte identity was verified during this local import; this is not a current device reading.",
    "Creator, licence, architecture, model size and download date are declarations, "
    "not verified claims.",
    "Format is declared; bytes were not parsed, executed, converted or validated for a device.",
    "Device presence is unknown, including when the sidecar declares installation.",
    "Role, quality and calibration remain unknown; no native or audio readiness is inferred.",
    "residentUnits=1 is a one-file convention, "
    "not observed residency, DSP cost or device capacity.",
]


class Tone3000ImportError(ValueError):
    """A selected local input cannot be imported without loss or unsupported claims."""


def _text(value: object, field: str, *, nullable: bool = False) -> str | None:
    if nullable and value is None:
        return None
    if (
        not isinstance(value, str)
        or not value
        or value != value.strip()
        or len(value) > 4096
        or any(ord(c) < 32 for c in value)
    ):
        raise Tone3000ImportError(f"{field}: texte strict requis")
    return value


def _digest(value: object) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        raise Tone3000ImportError("Empreinte SHA256 invalide")
    return value


def _filename(value: object) -> str:
    name = cast(str, _text(value, "filename"))
    if (
        name in {".", ".."}
        or any(c in name for c in '\\/:*?"<>|')
        or name.endswith((".", " "))
        or PureWindowsPath(name).is_reserved()
    ):
        raise Tone3000ImportError("filename: nom simple non réservé requis")
    return name


def _declared(value: object) -> dict[str, object]:
    row = object_fields(value, _SIDECAR_FIELDS, "sidecar")
    content_hash(row)  # Reject non-finite numeric overflow as well as JSON constants.
    for key in ("tone_id", "model_id"):
        identity = row[key]
        if not isinstance(identity, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,128}", identity) is None:
            raise Tone3000ImportError(f"sidecar.{key}: identifiant strict requis")
    if row["source"] != "tone3000" or row["format"] not in ("nam", "ir"):
        raise Tone3000ImportError("sidecar: source ou format inconnu")
    name = _filename(row["filename"])
    if Path(name).suffix.lower() != (".nam" if row["format"] == "nam" else ".wav"):
        raise Tone3000ImportError("sidecar.filename: extension différente du format déclaré")
    _digest(row["sha256"])
    if type(row["size_bytes"]) is not int or not 0 < row["size_bytes"] <= MAX_ASSET_BYTES:
        raise Tone3000ImportError("sidecar.size_bytes: entier positif borné requis")
    for key in (
        "tone_title",
        "creator",
        "license",
        "architecture_version",
        "size",
        "public_url",
        "downloaded_at",
    ):
        _text(row[key], f"sidecar.{key}", nullable=True)
    if row["public_url"] is not None:
        url = cast(str, row["public_url"])
        parsed = urlsplit(url)
        if (
            parsed.scheme != "https"
            or parsed.hostname not in {"tone3000.com", "www.tone3000.com"}
            or parsed.username is not None
            or parsed.password is not None
            or parsed.port not in (None, 443)
            or any(c.isspace() for c in url)
        ):
            raise Tone3000ImportError("sidecar.public_url: URL publique Tone3000 HTTPS requise")
    if row["downloaded_at"] is not None:
        moment = datetime.fromisoformat(cast(str, row["downloaded_at"]).replace("Z", "+00:00"))
        if moment.tzinfo is None or "T" not in str(row["downloaded_at"]):
            raise Tone3000ImportError("sidecar.downloaded_at: horodatage avec fuseau requis")
    if not isinstance(row["devices"], dict):
        raise Tone3000ImportError("sidecar.devices: objet de déclarations requis")
    for key, item in row["devices"].items():
        _text(key, "sidecar.devices.key")
        if type(item) is not bool:
            raise Tone3000ImportError("sidecar.devices: booléens stricts requis")
    return row


def _safe(path: Path) -> None:
    if ".." in path.parts:
        raise Tone3000ImportError("Traversée de chemin refusée")
    for component in (path, *path.parents):
        if component.name:
            _filename(component.name)
        info = component.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise Tone3000ImportError("Lien ou point de réanalyse refusé")


def _read(path: Path, limit: int, *, keep: bool = False) -> tuple[str, int, bytes]:
    _safe(path)
    initial = path.stat()
    if not stat.S_ISREG(initial.st_mode) or initial.st_nlink != 1:
        raise Tone3000ImportError("Fichier ordinaire sans lien requis")
    digest, size = hashlib.sha256(), 0
    parts: list[bytes] = []
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if (initial.st_dev, initial.st_ino) != (opened.st_dev, opened.st_ino):
            raise Tone3000ImportError("Fichier remplacé à l'ouverture")
        while chunk := stream.read(min(1024 * 1024, limit - size + 1)):
            size += len(chunk)
            if size > limit:
                raise Tone3000ImportError("Fichier dépasse la limite d'octets")
            digest.update(chunk)
            if keep:
                parts.append(chunk)
    _safe(path)
    final = path.stat()
    if (
        (initial.st_dev, initial.st_ino, initial.st_size, initial.st_mtime_ns)
        != (
            final.st_dev,
            final.st_ino,
            final.st_size,
            final.st_mtime_ns,
        )
        or size != final.st_size
        or final.st_nlink != 1
    ):
        raise Tone3000ImportError("Fichier modifié pendant la lecture")
    return digest.hexdigest(), size, b"".join(parts)


def _asset(row: dict[str, object], sidecar_hash: str) -> dict[str, object]:
    return asset_resource(
        str(row["format"]),
        str(row["filename"]),
        identity=f"tone3000:{row['tone_id']}:{row['model_id']}:{row['sha256']}",
        content_hash=str(row["sha256"]),
        availability="unknown",
        role="unknown",
        quality="unknown",
        calibration=None,
        resident_units=1,
        origin="local_export",
        reference=f"tone3000-sidecar:{sidecar_hash}",
        captured_at=None,
    )


def build_tone3000_import(
    resources: dict[str, object], *, library_root: Path, sidecars: Sequence[Path]
) -> dict[str, object]:
    """Verify explicit files, return an immutable resource proposal, and write nothing."""
    errors = validate_resources_document(resources)
    if errors:
        raise Tone3000ImportError("\n".join(errors))
    parent_hash, child = content_hash(resources), deepcopy(resources)
    if not isinstance(sidecars, Sequence) or not 1 <= len(sidecars) <= MAX_SIDECARS:
        raise Tone3000ImportError(f"Sélection explicite de 1 à {MAX_SIDECARS} sidecars requise")
    selected = tuple(sidecars)
    if any(not isinstance(p, Path) for p in selected):
        raise Tone3000ImportError(f"Sélection explicite de 1 à {MAX_SIDECARS} sidecars requise")
    root = library_root.absolute()
    _safe(root)
    entries: list[dict[str, object]] = []
    pins: dict[Path, tuple[str, int, int]] = {}
    assets = cast(list[dict[str, object]], child["assets"])
    total = 0
    for supplied in sorted(selected, key=str):
        path = supplied.absolute() if supplied.is_absolute() else root / supplied
        _safe(path)
        if path.parent != root / "index" or path.suffix != ".json" or path in pins:
            raise Tone3000ImportError("Sidecar distinct directement sous library_root/index requis")
        sha, size, raw = _read(path, MAX_SIDECAR_BYTES, keep=True)
        row = _declared(decode_document(raw))
        file = root / str(row["format"]) / str(row["filename"])
        if file in pins:
            raise Tone3000ImportError("Plusieurs sidecars désignent le même fichier")
        file_sha, file_size, _ = _read(file, min(MAX_ASSET_BYTES, MAX_TOTAL_ASSET_BYTES - total))
        total += file_size
        if total > MAX_TOTAL_ASSET_BYTES:
            raise Tone3000ImportError("Budget cumulé des fichiers dépassé")
        if (file_sha, file_size) != (row["sha256"], row["size_bytes"]):
            raise Tone3000ImportError(
                "Octets du fichier différents du SHA256 ou de la taille déclarés"
            )
        asset = _asset(row, sha)
        prefix = f"tone3000:{row['tone_id']}:{row['model_id']}:"
        previous = [a for a in assets if str(a["id"]).startswith(prefix)]
        if previous and (len(previous) != 1 or content_hash(previous[0]) != content_hash(asset)):
            raise Tone3000ImportError("Conflit d'identité Tone3000 avec l'inventaire parent")
        if any(entry["assetId"] == asset["id"] for entry in entries):
            raise Tone3000ImportError("Identité Tone3000 sélectionnée plusieurs fois")
        if not previous:
            assets.append(asset)
        pins[path], pins[file] = (
            (sha, size, MAX_SIDECAR_BYTES),
            (file_sha, file_size, MAX_ASSET_BYTES),
        )
        entries.append(
            {
                "assetId": asset["id"],
                "sidecar": {"path": str(path), "sha256": sha},
                "file": {"path": str(file), "sha256": file_sha, "sizeBytes": file_size},
                "declared": row,
                "localContentVerified": True,
                "presentOnDevice": None,
            }
        )
    report: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "producerVersion": PRODUCER_VERSION,
        "parentResourcesHash": parent_hash,
        "resources": child,
        "entries": entries,
        "proofFiles": [
            {"path": str(p), "sha256": v[0]}
            for p, v in sorted(pins.items(), key=lambda pair: str(pair[0]))
        ],
        "limitations": list(_LIMITATIONS),
        "nativeReady": False,
    }
    report["importHash"] = content_hash(report)
    errors = validate_tone3000_import(report)
    if errors:
        raise Tone3000ImportError("\n".join(errors))
    for path, (sha, size, limit) in pins.items():
        digest, length, _ = _read(path, limit)
        if (digest, length) != (sha, size):
            raise Tone3000ImportError("Source modifiée avant la fin de l'import")
    if content_hash(resources) != parent_hash:
        raise Tone3000ImportError("Inventaire parent modifié pendant l'import")
    return report


def validate_tone3000_import(value: object) -> list[str]:
    """Validate historical documentation only; never reread files or imply current presence."""
    try:
        doc = object_fields(
            value,
            "schemaVersion producerVersion parentResourcesHash resources "
            "entries proofFiles limitations nativeReady importHash",
            "import",
        )
        if (
            doc["schemaVersion"] != SCHEMA_VERSION
            or doc["producerVersion"] != PRODUCER_VERSION
            or doc["nativeReady"] is not False
            or doc["limitations"] != _LIMITATIONS
        ):
            raise Tone3000ImportError("Version ou portée de l'import invalide")
        _digest(doc["parentResourcesHash"])
        if doc["importHash"] != content_hash({k: v for k, v in doc.items() if k != "importHash"}):
            raise Tone3000ImportError("Empreinte d'import incohérente")
        if len(json.dumps(doc, ensure_ascii=False).encode()) > MAX_DOCUMENT_BYTES:
            raise Tone3000ImportError("Rapport trop volumineux")
        errors = validate_resources_document(doc["resources"])
        if errors:
            raise Tone3000ImportError("\n".join(errors))
        if not isinstance(doc["entries"], list) or not 1 <= len(doc["entries"]) <= MAX_SIDECARS:
            raise Tone3000ImportError("Entrées d'import absentes ou trop nombreuses")
        resource_assets = cast(
            list[dict[str, object]], cast(dict[str, object], doc["resources"])["assets"]
        )
        proofs: dict[str, str] = {}
        identities: set[str] = set()
        total = 0
        for raw in doc["entries"]:
            entry = object_fields(
                raw, "assetId sidecar file declared localContentVerified presentOnDevice", "entry"
            )
            row = _declared(entry["declared"])
            side = object_fields(entry["sidecar"], "path sha256", "entry.sidecar")
            file = object_fields(entry["file"], "path sha256 sizeBytes", "entry.file")
            for pin in (side, file):
                path = cast(str, _text(pin["path"], "pin.path"))
                if not Path(path).is_absolute() or ".." in Path(path).parts or path in proofs:
                    raise Tone3000ImportError("Chemin de preuve non absolu ou répété")
                for component in (Path(path), *Path(path).parents):
                    if component.name:
                        _filename(component.name)
                proofs[path] = _digest(pin["sha256"])
            side_path, file_path = Path(str(side["path"])), Path(str(file["path"]))
            if (
                side_path.parent.name != "index"
                or side_path.suffix != ".json"
                or file_path
                != (side_path.parent.parent / str(row["format"]) / str(row["filename"]))
            ):
                raise Tone3000ImportError("Liens documentaires sidecar/fichier incohérents")
            asset = _asset(row, str(side["sha256"]))
            if (
                entry["assetId"] in identities
                or entry["assetId"] != asset["id"]
                or entry["localContentVerified"] is not True
                or entry["presentOnDevice"] is not None
                or file["sha256"] != row["sha256"]
                or type(file["sizeBytes"]) is not int
                or file["sizeBytes"] != row["size_bytes"]
                or not any(content_hash(a) == content_hash(asset) for a in resource_assets)
            ):
                raise Tone3000ImportError(
                    "Ressource ou observation locale incompatible avec le sidecar"
                )
            identities.add(str(entry["assetId"]))
            total += file["sizeBytes"]
        if total > MAX_TOTAL_ASSET_BYTES or doc["proofFiles"] != [
            {"path": p, "sha256": sha} for p, sha in sorted(proofs.items())
        ]:
            raise Tone3000ImportError("Budget ou ensemble de preuves incohérent")
    except (ValueError, TypeError, KeyError, AttributeError, OverflowError, RecursionError) as exc:
        return [str(exc)]
    return []
