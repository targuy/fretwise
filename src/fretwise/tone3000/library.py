"""Bibliothèque locale ``Tone3000/`` : fichiers téléchargés, sidecar, déduplication.

Arborescence (``docs/tone3000.md`` § 4.3), racine pilotée par
``FRETWISE_TONE3000_DIR`` — par défaut un dossier ``Tone3000`` frère de la racine
des partitions (``FRETWISE_PARTITIONS_ROOT``)::

    Tone3000/
    ├── nam/<creator>__<tone-title>__<model-name>.nam
    ├── ir/<creator>__<tone-title>__<model-name>.wav
    ├── staging/            # dossiers d'import par appareil (P1, pas écrit ici)
    └── index/<tone_id>__<model_id>.json

Le sidecar porte la provenance complète : ``tone_id``, ``model_id``, format,
``architecture_version``, ``size``, **licence**, **créateur**, URL publique,
sha256, taille et date. La licence et le créateur sont exigés par les *API
Terms* : ils ne sont jamais supprimés d'un sidecar existant. L'index n'est
**pas** un cache du catalogue — il ne décrit que les fichiers que l'utilisateur
a explicitement téléchargés.

Rien de ce dossier n'entre dans git : il vit hors du dépôt (racine frère des
partitions) et le motif ``.fretwise/`` couvre en plus le fichier de jetons.
"""

from __future__ import annotations

import json
import os
import re
import unicodedata
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from fretwise.partitions.paths import partitions_root
from fretwise.tone3000.errors import Tone3000Error

TONE3000_DIR_ENV = "FRETWISE_TONE3000_DIR"
DEFAULT_DIR_NAME = "Tone3000"

STORED_FORMATS: dict[str, tuple[str, str]] = {
    "nam": ("nam", ".nam"),
    "ir": ("ir", ".wav"),
}
"""Formats gérés : ``format`` TONE3000 → (sous-dossier, extension)."""

INDEX_SUBDIR = "index"
STAGING_SUBDIR = "staging"
PUBLIC_TONE_URL = "https://www.tone3000.com/tones/{tone_id}"
MAX_SLUG_PART = 48


class Tone3000LibraryError(Tone3000Error):
    """Donnée de provenance inutilisable pour ranger un fichier."""


def tone3000_dir() -> Path:
    """Racine de la bibliothèque locale.

    Returns:
        ``FRETWISE_TONE3000_DIR`` si défini, sinon un dossier ``Tone3000`` frère
        de :func:`fretwise.partitions.paths.partitions_root`.
    """
    override = os.environ.get(TONE3000_DIR_ENV, "").strip()
    if override:
        return Path(override)
    return partitions_root().parent / DEFAULT_DIR_NAME


@dataclass(frozen=True)
class ModelRecord:
    """Sidecar de provenance d'un modèle téléchargé.

    Attributes:
        tone_id: Identifiant TONE3000 du tone.
        model_id: Identifiant du modèle dans ce tone.
        model_format: ``nam`` ou ``ir``.
        filename: Nom du fichier rangé dans ``nam/`` ou ``ir/``.
        sha256: Empreinte du contenu, clé de déduplication.
        size_bytes: Taille du fichier en octets.
        tone_title: Titre du tone, tel que publié.
        creator: Nom du créateur — obligatoire d'après les *API Terms*.
        license_name: Licence déclarée par le tone, à conserver telle quelle.
        architecture_version: Version d'architecture NAM (``1``, ``2``…).
        size: Taille de modèle annoncée (``lite``, ``standard``…).
        public_url: Page publique du tone sur tone3000.com.
        downloaded_at: Horodatage ISO 8601 UTC du téléchargement.
        devices: État d'installation par appareil (rempli en P1).
    """

    tone_id: str
    model_id: str
    model_format: str
    filename: str
    sha256: str
    size_bytes: int
    tone_title: str | None = None
    creator: str | None = None
    license_name: str | None = None
    architecture_version: str | None = None
    size: str | None = None
    public_url: str | None = None
    downloaded_at: str | None = None
    devices: dict[str, bool] = field(default_factory=dict)

    def to_payload(self) -> dict[str, object]:
        """Sérialise le sidecar en JSON stable (clés triées à l'écriture)."""
        return {
            "tone_id": self.tone_id,
            "model_id": self.model_id,
            "format": self.model_format,
            "filename": self.filename,
            "sha256": self.sha256,
            "size_bytes": self.size_bytes,
            "tone_title": self.tone_title,
            "creator": self.creator,
            "license": self.license_name,
            "architecture_version": self.architecture_version,
            "size": self.size,
            "public_url": self.public_url,
            "downloaded_at": self.downloaded_at,
            "devices": dict(self.devices),
            "source": "tone3000",
        }

    @classmethod
    def from_payload(cls, payload: Mapping[str, object]) -> ModelRecord:
        """Relit un sidecar écrit par :meth:`to_payload`.

        Args:
            payload: Contenu JSON décodé du sidecar.

        Returns:
            Le ``ModelRecord`` correspondant.

        Raises:
            Tone3000LibraryError: si une clé obligatoire manque.
        """
        try:
            tone_id = str(payload["tone_id"])
            model_id = str(payload["model_id"])
            model_format = str(payload["format"])
            filename = str(payload["filename"])
            sha256 = str(payload["sha256"])
        except KeyError as exc:
            raise Tone3000LibraryError(f"sidecar incomplet : clé {exc} absente") from exc
        devices = payload.get("devices")
        return cls(
            tone_id=tone_id,
            model_id=model_id,
            model_format=model_format,
            filename=filename,
            sha256=sha256,
            size_bytes=int(_as_int(payload.get("size_bytes"), 0)),
            tone_title=_opt_str(payload.get("tone_title")),
            creator=_opt_str(payload.get("creator")),
            license_name=_opt_str(payload.get("license")),
            architecture_version=_opt_str(payload.get("architecture_version")),
            size=_opt_str(payload.get("size")),
            public_url=_opt_str(payload.get("public_url")),
            downloaded_at=_opt_str(payload.get("downloaded_at")),
            devices={
                str(key): bool(value)
                for key, value in (devices.items() if isinstance(devices, dict) else ())
            },
        )


@dataclass(frozen=True)
class StoreResult:
    """Résultat d'un :meth:`Tone3000Library.store_model`.

    Attributes:
        record: Sidecar retenu (l'existant en cas de doublon).
        path: Chemin du fichier dans ``nam/`` ou ``ir/``.
        deduplicated: ``True`` si rien n'a été réécrit.
        reason: ``"sha256"`` ou ``"model_id"`` quand ``deduplicated`` est vrai.
    """

    record: ModelRecord
    path: Path
    deduplicated: bool = False
    reason: str | None = None


class Tone3000Library:
    """Dossier local des modèles téléchargés et de leurs sidecars."""

    def __init__(self, root: Path | None = None) -> None:
        """Initialise la bibliothèque sur ``root`` (défaut : :func:`tone3000_dir`)."""
        self.root = root or tone3000_dir()

    @property
    def index_dir(self) -> Path:
        """Dossier des sidecars JSON."""
        return self.root / INDEX_SUBDIR

    @property
    def staging_dir(self) -> Path:
        """Dossier de staging par appareil (écrit en P1, pas ici)."""
        return self.root / STAGING_SUBDIR

    def format_dir(self, model_format: str) -> Path:
        """Dossier de rangement d'un format.

        Args:
            model_format: ``nam`` ou ``ir``.

        Returns:
            Le sous-dossier correspondant.

        Raises:
            Tone3000LibraryError: si le format est inconnu.
        """
        try:
            subdir, _ = STORED_FORMATS[model_format]
        except KeyError as exc:
            known = ", ".join(sorted(STORED_FORMATS))
            raise Tone3000LibraryError(
                f"format « {model_format} » non géré ; attendu : {known}"
            ) from exc
        return self.root / subdir

    def ensure_layout(self) -> None:
        """Crée l'arborescence ``nam/ ir/ staging/ index/`` si besoin."""
        for subdir, _ in STORED_FORMATS.values():
            (self.root / subdir).mkdir(parents=True, exist_ok=True)
        self.index_dir.mkdir(parents=True, exist_ok=True)
        self.staging_dir.mkdir(parents=True, exist_ok=True)

    def sidecar_path(self, tone_id: str, model_id: str) -> Path:
        """Chemin du sidecar d'un modèle (``index/<tone_id>__<model_id>.json``)."""
        return self.index_dir / f"{_slug(tone_id)}__{_slug(model_id)}.json"

    def model_path(self, record: ModelRecord) -> Path:
        """Chemin du fichier décrit par ``record``."""
        return self.format_dir(record.model_format) / record.filename

    def records(self) -> Iterator[ModelRecord]:
        """Itère les sidecars lisibles de l'index (les corrompus sont ignorés)."""
        if not self.index_dir.is_dir():
            return
        for path in sorted(self.index_dir.glob("*.json")):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if not isinstance(payload, dict):
                continue
            try:
                yield ModelRecord.from_payload(payload)
            except Tone3000LibraryError:
                continue

    def find_by_model_id(self, tone_id: str, model_id: str) -> ModelRecord | None:
        """Retrouve un modèle déjà téléchargé par son couple ``tone_id``/``model_id``."""
        path = self.sidecar_path(tone_id, model_id)
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if not isinstance(payload, dict):
            return None
        try:
            return ModelRecord.from_payload(payload)
        except Tone3000LibraryError:
            return None

    def find_by_sha256(self, sha256: str) -> ModelRecord | None:
        """Retrouve un modèle déjà téléchargé par l'empreinte de son contenu."""
        for record in self.records():
            if record.sha256 == sha256:
                return record
        return None

    def store_model(
        self,
        content: bytes,
        record: ModelRecord,
        *,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> StoreResult:
        """Range un modèle téléchargé et écrit son sidecar.

        Déduplication en deux passes : d'abord le couple ``tone_id``/``model_id``
        (même modèle redemandé), puis le sha256 (même contenu publié sous un autre
        modèle). Dans les deux cas rien n'est réécrit et le sidecar existant est
        renvoyé. Les écritures sont atomiques (``os.replace`` depuis un fichier
        temporaire du même dossier).

        Args:
            content: Octets du fichier téléchargé.
            record: Provenance du modèle ; ``filename``, ``sha256`` et
                ``size_bytes`` sont recalculés au besoin par :func:`record_from_api`.
            now: Horloge injectable pour ``downloaded_at``.

        Returns:
            Le :class:`StoreResult` décrivant ce qui a été écrit ou réutilisé.

        Raises:
            Tone3000LibraryError: si le format est inconnu ou le sha256 incohérent.
        """
        existing = self.find_by_model_id(record.tone_id, record.model_id)
        if existing is not None and self.model_path(existing).exists():
            return StoreResult(existing, self.model_path(existing), True, "model_id")
        duplicate = self.find_by_sha256(record.sha256)
        if duplicate is not None and self.model_path(duplicate).exists():
            return StoreResult(duplicate, self.model_path(duplicate), True, "sha256")

        target_dir = self.format_dir(record.model_format)
        target_dir.mkdir(parents=True, exist_ok=True)
        self.index_dir.mkdir(parents=True, exist_ok=True)
        filename = self._free_filename(record)
        stored = ModelRecord(
            tone_id=record.tone_id,
            model_id=record.model_id,
            model_format=record.model_format,
            filename=filename,
            sha256=record.sha256,
            size_bytes=len(content),
            tone_title=record.tone_title,
            creator=record.creator,
            license_name=record.license_name,
            architecture_version=record.architecture_version,
            size=record.size,
            public_url=record.public_url,
            downloaded_at=record.downloaded_at or now().isoformat(),
            devices=dict(record.devices),
        )
        path = target_dir / filename
        _atomic_write_bytes(path, content)
        _atomic_write_json(self.sidecar_path(stored.tone_id, stored.model_id), stored.to_payload())
        return StoreResult(stored, path)

    def _free_filename(self, record: ModelRecord) -> str:
        """Renvoie un nom de fichier libre pour ``record`` (suffixe si collision)."""
        _, extension = STORED_FORMATS[record.model_format]
        stem = Path(record.filename).stem if record.filename else _slug(record.model_id)
        candidate = f"{stem}{extension}"
        directory = self.format_dir(record.model_format)
        if not (directory / candidate).exists():
            return candidate
        return f"{stem}__{_slug(record.model_id)}{extension}"


def record_from_api(
    tone: Mapping[str, object],
    model: Mapping[str, object],
    *,
    sha256: str,
    size_bytes: int = 0,
) -> ModelRecord:
    """Construit un sidecar depuis les réponses ``/tones/{id}`` et ``/models``.

    Args:
        tone: Objet tone renvoyé par :meth:`fretwise.tone3000.client.Tone3000Client.tone`.
        model: Un des modèles renvoyés par ``/models?tone_id=…``.
        sha256: Empreinte du contenu téléchargé.
        size_bytes: Taille du contenu, en octets.

    Returns:
        Le :class:`ModelRecord` prêt pour :meth:`Tone3000Library.store_model`,
        avec un ``filename`` ``<creator>__<tone-title>__<model-name>``.

    Raises:
        Tone3000LibraryError: si le tone ou le modèle n'a pas d'identifiant, ou
            si le format n'est ni ``nam`` ni ``ir``.
    """
    tone_id = _opt_str(tone.get("id")) or _opt_str(tone.get("tone_id"))
    model_id = _opt_str(model.get("id")) or _opt_str(model.get("model_id"))
    if not tone_id:
        raise Tone3000LibraryError("tone sans identifiant : impossible de tracer la provenance")
    if not model_id:
        raise Tone3000LibraryError("modèle sans identifiant : impossible de tracer la provenance")
    model_format = _normalize_format(model, tone)
    _, extension = STORED_FORMATS[model_format]
    creator = _creator_of(tone)
    title = _opt_str(tone.get("title")) or _opt_str(tone.get("name"))
    model_name = _opt_str(model.get("name")) or model_id
    stem = "__".join(_slug(part) for part in (creator or "unknown", title or tone_id, model_name))
    return ModelRecord(
        tone_id=tone_id,
        model_id=model_id,
        model_format=model_format,
        filename=f"{stem}{extension}",
        sha256=sha256,
        size_bytes=size_bytes,
        tone_title=title,
        creator=creator,
        license_name=_license_of(tone),
        architecture_version=_opt_str(model.get("architecture_version")),
        size=_opt_str(model.get("size")),
        public_url=_opt_str(tone.get("url")) or PUBLIC_TONE_URL.format(tone_id=tone_id),
    )


def _normalize_format(model: Mapping[str, object], tone: Mapping[str, object]) -> str:
    """Déduit ``nam`` ou ``ir`` du modèle, du tone, puis de l'extension du ``model_url``."""
    for source in (model, tone):
        raw = _opt_str(source.get("format"))
        if raw:
            lowered = raw.strip().lower()
            if lowered in STORED_FORMATS:
                return lowered
    url = _opt_str(model.get("model_url")) or ""
    suffix = Path(url.split("?", 1)[0]).suffix.lower()
    for name, (_, extension) in STORED_FORMATS.items():
        if suffix == extension:
            return name
    known = ", ".join(sorted(STORED_FORMATS))
    raise Tone3000LibraryError(f"format de modèle indéterminé (attendu : {known})")


def _creator_of(tone: Mapping[str, object]) -> str | None:
    """Extrait le nom du créateur, à conserver d'après les *API Terms*."""
    for key in ("creator", "author", "username", "user_name"):
        value = _opt_str(tone.get(key))
        if value:
            return value
    for key in ("user", "owner"):
        nested = tone.get(key)
        if isinstance(nested, Mapping):
            for inner in ("name", "username", "display_name"):
                value = _opt_str(nested.get(inner))
                if value:
                    return value
    return None


def _license_of(tone: Mapping[str, object]) -> str | None:
    """Extrait la licence déclarée, telle quelle."""
    for key in ("license", "license_name", "licence"):
        value = tone.get(key)
        if isinstance(value, Mapping):
            nested = _opt_str(value.get("name")) or _opt_str(value.get("id"))
            if nested:
                return nested
            continue
        text = _opt_str(value)
        if text:
            return text
    return None


def _opt_str(value: object) -> str | None:
    """Rend ``value`` en texte non vide, ou ``None``."""
    if value is None or isinstance(value, (dict, list, tuple, set)):
        return None
    if isinstance(value, bool):
        return None
    text = str(value).strip()
    return text or None


def _as_int(value: object, default: int) -> int:
    """Convertit ``value`` en entier, en repliant sur ``default``."""
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return default
    return default


def _slug(value: str) -> str:
    """Normalise ``value`` en segment de nom de fichier ASCII en minuscules."""
    decomposed = unicodedata.normalize("NFKD", value)
    ascii_only = decomposed.encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^A-Za-z0-9]+", "-", ascii_only).strip("-").lower()
    return (cleaned or "x")[:MAX_SLUG_PART].strip("-") or "x"


def _atomic_write_bytes(path: Path, content: bytes) -> None:
    """Écrit ``content`` dans ``path`` via un temporaire du même dossier."""
    temporary = path.with_name(f"{path.name}.tmp")
    temporary.write_bytes(content)
    os.replace(temporary, path)


def _atomic_write_json(path: Path, payload: Mapping[str, object]) -> None:
    """Écrit ``payload`` en JSON indenté via un temporaire du même dossier."""
    temporary = path.with_name(f"{path.name}.tmp")
    temporary.write_text(
        json.dumps(dict(payload), ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, path)

