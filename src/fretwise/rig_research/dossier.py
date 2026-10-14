"""Bounded, immutable local dossiers and content-based extraction reuse."""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from pathlib import Path, PureWindowsPath
from typing import cast

from fretwise.rig_research.context import EXTRACTOR_VERSION, SCHEMA_VERSION, validate_song_context
from fretwise.rig_research.evidence import (
    EVIDENCE_SCHEMA_VERSION,
    empty_evidence,
    validate_evidence_document,
)
from fretwise.rig_research.guitar_pro import MAX_SOURCE_BYTES, build_song_context

DOSSIER_VERSION = "rig.research.dossier.v1"
MAX_DOCUMENT_BYTES = 2 * 1024 * 1024


class DossierError(ValueError):
    """A local dossier is invalid, inconsistent or outside the allowed budget."""


def _pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise DossierError(f"Clé JSON répétée : {key}")
        result[key] = value
    return result


def decode_document(raw: bytes) -> dict[str, object]:
    """Decode bounded JSON, rejecting duplicate keys and non-finite numbers."""
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise DossierError("Document JSON trop volumineux (maximum 2 Mio)")
    try:
        value: object = json.loads(raw, object_pairs_hook=_pairs,
                                   parse_constant=lambda value: _invalid_number(value))
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise DossierError(f"JSON invalide : {exc}") from exc
    if not isinstance(value, dict):
        raise DossierError("Le document doit être un objet JSON")
    return cast(dict[str, object], value)


def _invalid_number(value: str) -> object:
    raise DossierError(f"Nombre JSON non fini : {value}")


def _encoded(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def _digest(value: object) -> str:
    return hashlib.sha256(_encoded(value)).hexdigest()


def assemble_dossier(
    context: dict[str, object], evidence: dict[str, object] | None = None,
) -> dict[str, object]:
    """Bind evidence to one exact context; return a content-addressed document."""
    errors = validate_song_context(context)
    if errors:
        raise DossierError("\n".join(errors))
    reference = cast(dict[str, object], context["reference"])
    evidence = empty_evidence(reference) if evidence is None else evidence
    errors = validate_evidence_document(evidence)
    if errors:
        raise DossierError("\n".join(errors))
    if evidence["reference"] != reference:
        raise DossierError("Les preuves concernent une autre référence, version ou partie")
    payload = {"schemaVersion": DOSSIER_VERSION, "context": context, "evidence": evidence}
    if len(_encoded(payload)) > MAX_DOCUMENT_BYTES - 100:
        raise DossierError("Dossier trop volumineux (maximum 2 Mio)")
    return {"id": _digest(payload), **payload}


def validate_dossier(document: dict[str, object]) -> None:
    """Reject altered identities, unknown fields and invalid nested documents."""
    if set(document) != {"id", "schemaVersion", "context", "evidence"}:
        raise DossierError("Champs du dossier inconnus ou manquants")
    if document["schemaVersion"] != DOSSIER_VERSION:
        raise DossierError("Version du dossier non prise en charge")
    for field in ("context", "evidence"):
        if not isinstance(document[field], dict):
            raise DossierError(f"{field} doit être un objet")
    rebuilt = assemble_dossier(cast(dict[str, object], document["context"]),
                               cast(dict[str, object], document["evidence"]))
    if document["id"] != rebuilt["id"]:
        raise DossierError("Empreinte du dossier incohérente")


def read_bounded(path: Path, limit: int) -> bytes:
    """Read at most the admitted bytes, including when a file grows concurrently."""
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise DossierError(f"Fichier trop volumineux (maximum {limit} octets)")
    return raw


def write_document(path: Path, document: dict[str, object]) -> None:
    """Write validated JSON atomically; caller chooses the authorized destination."""
    raw = _encoded(document)
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise DossierError("Document trop volumineux")
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as stream:
            temporary = stream.name
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            Path(temporary).unlink(missing_ok=True)


class ResearchStore:
    """Store local variants; cache extraction only, never source or hardware state."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def _path(self, name: str) -> Path:
        path = self.root / name
        if self.root.is_symlink() or path.is_symlink():
            raise DossierError("Lien symbolique refusé dans le stockage des dossiers")
        return path

    def save(self, document: dict[str, object]) -> None:
        """Keep previous variants; identical documents reuse the same identifier."""
        validate_dossier(document)
        path = self._path(f"{document['id']}.json")
        if path.exists():
            if self.load(str(document["id"])) != document:
                raise DossierError("Identifiant déjà associé à un autre dossier")
            return
        write_document(path, document)

    def load(self, identifier: str) -> dict[str, object]:
        """Read one exact, verified dossier identity without following user paths."""
        if re.fullmatch(r"[a-f0-9]{64}", identifier) is None:
            raise DossierError("Identifiant de dossier invalide")
        document = decode_document(read_bounded(self._path(f"{identifier}.json"),
                                                MAX_DOCUMENT_BYTES))
        validate_dossier(document)
        if document["id"] != identifier:
            raise DossierError("Identifiant et nom du dossier différents")
        return document

    def extract(
        self, raw: bytes, filename: str, *, artist: str, title: str,
        version: str | None = None, part: str | None = None,
        track_id: int | None = None, reference_url: str | None = None,
    ) -> tuple[dict[str, object], bool]:
        """Extract one bounded upload, reusing only an exact validated cache key."""
        if not raw or len(raw) > MAX_SOURCE_BYTES:
            raise DossierError("Partition vide ou trop volumineuse (maximum 16 Mio)")
        if (not filename or any(char in filename for char in '/\\:\x00')
                or PureWindowsPath(filename).is_reserved()
                or Path(filename).suffix.lower() not in {".gp", ".gp3", ".gp4", ".gp5"}):
            raise DossierError("Nom de partition invalide ; GP ou GP3/4/5 attendu")
        artist, title = artist.strip(), title.strip()
        version = version.strip() if version is not None else None
        part = part.strip() if part is not None else None
        reference_url = reference_url.strip() if reference_url is not None else None
        options: dict[str, object] = {
            "artist": artist, "title": title, "version": version, "part": part,
            "track_id": track_id, "reference_url": reference_url,
        }
        key = _digest({"source": hashlib.sha256(raw).hexdigest(), "filename": filename,
                       "extractor": EXTRACTOR_VERSION, "options": options,
                       "dossier": DOSSIER_VERSION, "context": SCHEMA_VERSION,
                       "evidence": EVIDENCE_SCHEMA_VERSION})
        cache = self._path(f"context-{key}.json")
        hit = cache.exists()
        if hit:
            record = decode_document(read_bounded(cache, MAX_DOCUMENT_BYTES))
            if set(record) != {"key", "dossierId"} or record["key"] != key:
                raise DossierError("Index de cache incohérent")
            document = self.load(str(record["dossierId"]))
            context = cast(dict[str, object], document["context"])
            score = cast(dict[str, object], context["score"])
            reference = cast(dict[str, object], context["reference"])
            selection = cast(dict[str, object], context["selection"])
            expected = {"artist": artist.strip(), "title": title.strip(),
                        "version": version, "part": part, "referenceUrl": reference_url}
            if (score["sha256"] != hashlib.sha256(raw).hexdigest()
                    or score["filename"] != filename or selection["sourceTrackId"] != track_id
                    or any(reference[k] != v for k, v in expected.items())):
                raise DossierError("Cache incompatible avec la partition ou la référence")
        else:
            with tempfile.TemporaryDirectory(prefix="fretwise-context-") as folder:
                path = Path(folder) / filename
                path.write_bytes(raw)
                context = build_song_context(path, artist=artist, title=title, version=version,
                                             part=part, track_id=track_id,
                                             reference_url=reference_url)
            document = assemble_dossier(context)
            self.save(document)
            write_document(cache, {"key": key, "dossierId": document["id"]})
        return document, hit
