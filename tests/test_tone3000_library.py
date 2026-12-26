"""Bibliothèque locale TONE3000 : arborescence, sidecar, déduplication, atomicité."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

import pytest

from fretwise.tone3000.library import (
    STORED_FORMATS,
    ModelRecord,
    Tone3000Library,
    Tone3000LibraryError,
    record_from_api,
    tone3000_dir,
)

TONE: dict[str, object] = {
    "id": 4242,
    "title": "Plexi Édition Spéciale",
    "license": {"name": "CC BY-NC 4.0"},
    "user": {"name": "Jean Créateur"},
    "url": "https://www.tone3000.com/tones/4242",
}
MODEL: dict[str, object] = {
    "id": "m-77",
    "name": "Crunch A2 Lite",
    "size": "lite",
    "architecture_version": 2,
    "format": "nam",
    "model_url": "https://cdn.tone3000.test/models/m-77.nam",
}
CONTENT = b"nam-model-bytes"
SHA = hashlib.sha256(CONTENT).hexdigest()


@pytest.fixture
def library(tmp_path: Path) -> Tone3000Library:
    """Bibliothèque isolée dans ``tmp_path``, arborescence créée."""
    store = Tone3000Library(tmp_path / "Tone3000")
    store.ensure_layout()
    return store


def frozen_now() -> datetime:
    """Horloge figée pour un ``downloaded_at`` déterministe."""
    return datetime(2026, 10, 18, 12, 0, tzinfo=UTC)


def test_tone3000_dir_prefers_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """``FRETWISE_TONE3000_DIR`` l'emporte sur le défaut."""
    monkeypatch.setenv("FRETWISE_TONE3000_DIR", str(tmp_path / "ailleurs"))
    assert tone3000_dir() == tmp_path / "ailleurs"


def test_tone3000_dir_defaults_next_to_partitions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Par défaut, le dossier est frère de la racine des partitions."""
    monkeypatch.delenv("FRETWISE_TONE3000_DIR", raising=False)
    monkeypatch.setenv("FRETWISE_PARTITIONS_ROOT", str(tmp_path / "icloud" / "partitions"))
    assert tone3000_dir() == tmp_path / "icloud" / "Tone3000"


def test_ensure_layout_creates_expected_tree(library: Tone3000Library) -> None:
    """L'arborescence du § 4.3 est créée : ``nam/ ir/ staging/ index/``."""
    for subdir, _ in STORED_FORMATS.values():
        assert (library.root / subdir).is_dir()
    assert library.index_dir.is_dir()
    assert library.staging_dir.is_dir()


def test_record_from_api_builds_slugged_filename_and_keeps_license() -> None:
    """Le nom suit ``<creator>__<tone-title>__<model-name>`` ; licence conservée."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))

    assert record.filename == "jean-createur__plexi-edition-speciale__crunch-a2-lite.nam"
    assert record.creator == "Jean Créateur"
    assert record.license_name == "CC BY-NC 4.0"
    assert record.architecture_version == "2"
    assert record.size == "lite"
    assert record.public_url == "https://www.tone3000.com/tones/4242"
    assert record.model_format == "nam"


def test_record_from_api_infers_ir_format_from_url() -> None:
    """Sans champ ``format``, l'extension du ``model_url`` tranche."""
    model = {"id": "m-9", "name": "Cab", "model_url": "https://cdn/x/cab.wav?sig=1"}
    record = record_from_api(TONE, model, sha256=SHA)
    assert record.model_format == "ir"
    assert record.filename.endswith(".wav")


def test_record_from_api_requires_identifiers_and_known_format() -> None:
    """Identifiants et format sont obligatoires pour tracer la provenance."""
    with pytest.raises(Tone3000LibraryError, match="tone sans identifiant"):
        record_from_api({}, MODEL, sha256=SHA)
    with pytest.raises(Tone3000LibraryError, match="modèle sans identifiant"):
        record_from_api(TONE, {"name": "x"}, sha256=SHA)
    with pytest.raises(Tone3000LibraryError, match="format"):
        record_from_api(TONE, {"id": "m", "model_url": "https://cdn/x.bin"}, sha256=SHA)


def test_store_model_writes_file_and_sidecar(library: Tone3000Library) -> None:
    """Le fichier va dans ``nam/`` et le sidecar dans ``index/`` avec la provenance."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    result = library.store_model(CONTENT, record, now=frozen_now)

    assert not result.deduplicated
    assert result.path == library.root / "nam" / record.filename
    assert result.path.read_bytes() == CONTENT

    sidecar = library.sidecar_path("4242", "m-77")
    payload = json.loads(sidecar.read_text(encoding="utf-8"))
    assert payload["tone_id"] == "4242"
    assert payload["model_id"] == "m-77"
    assert payload["format"] == "nam"
    assert payload["sha256"] == SHA
    assert payload["size_bytes"] == len(CONTENT)
    assert payload["creator"] == "Jean Créateur"
    assert payload["license"] == "CC BY-NC 4.0"
    assert payload["architecture_version"] == "2"
    assert payload["public_url"] == "https://www.tone3000.com/tones/4242"
    assert payload["downloaded_at"] == "2026-10-18T12:00:00+00:00"
    assert payload["source"] == "tone3000"


def test_store_model_leaves_no_temporary_file(library: Tone3000Library) -> None:
    """Les écritures sont atomiques : aucun ``.tmp`` ne subsiste."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, record, now=frozen_now)
    assert list(library.root.rglob("*.tmp")) == []


def test_store_model_is_atomic_over_existing_file(library: Tone3000Library) -> None:
    """Un contenu réécrit remplace l'ancien d'un seul coup, sans état partiel."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, record, now=frozen_now)
    library.sidecar_path("4242", "m-77").unlink()

    updated = b"nam-model-bytes-v2"
    second = ModelRecord(
        tone_id=record.tone_id,
        model_id=record.model_id,
        model_format=record.model_format,
        filename=record.filename,
        sha256=hashlib.sha256(updated).hexdigest(),
        size_bytes=len(updated),
    )
    result = library.store_model(updated, second, now=frozen_now)

    assert result.path.read_bytes() == updated
    assert list(library.root.rglob("*.tmp")) == []


def test_store_model_deduplicates_by_model_id(library: Tone3000Library) -> None:
    """Le même modèle redemandé n'est pas réécrit."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, record, now=frozen_now)
    again = library.store_model(CONTENT, record, now=frozen_now)

    assert again.deduplicated
    assert again.reason == "model_id"
    assert len(list(library.index_dir.glob("*.json"))) == 1


def test_store_model_deduplicates_by_sha256(library: Tone3000Library) -> None:
    """Un contenu identique publié sous un autre modèle n'est pas dupliqué."""
    first = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, first, now=frozen_now)

    other_model = dict(MODEL)
    other_model["id"] = "m-78"
    other_model["name"] = "Crunch A2 Lite (copie)"
    second = record_from_api(TONE, other_model, sha256=SHA, size_bytes=len(CONTENT))
    result = library.store_model(CONTENT, second, now=frozen_now)

    assert result.deduplicated
    assert result.reason == "sha256"
    assert result.record.model_id == "m-77"
    assert len(list((library.root / "nam").glob("*.nam"))) == 1


def test_store_model_suffixes_filename_on_collision(library: Tone3000Library) -> None:
    """Deux modèles distincts au même nom slugué ne s'écrasent pas."""
    first = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, first, now=frozen_now)

    other_content = b"autre-contenu"
    other_model = dict(MODEL)
    other_model["id"] = "m-99"
    second = record_from_api(
        TONE, other_model, sha256=hashlib.sha256(other_content).hexdigest()
    )
    result = library.store_model(other_content, second, now=frozen_now)

    assert result.record.filename != first.filename
    assert result.record.filename.endswith("__m-99.nam")
    assert len(list((library.root / "nam").glob("*.nam"))) == 2


def test_find_by_sha256_and_model_id(library: Tone3000Library) -> None:
    """Les deux index de recherche retrouvent un modèle stocké."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, record, now=frozen_now)

    assert library.find_by_model_id("4242", "m-77") is not None
    assert library.find_by_sha256(SHA) is not None
    assert library.find_by_model_id("4242", "inconnu") is None
    assert library.find_by_sha256("0" * 64) is None


def test_records_skips_corrupt_sidecars(library: Tone3000Library) -> None:
    """Un sidecar illisible ou incomplet est ignoré, pas fatal."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    library.store_model(CONTENT, record, now=frozen_now)
    (library.index_dir / "casse.json").write_text("{pas du json", encoding="utf-8")
    (library.index_dir / "partiel.json").write_text('{"tone_id": "1"}', encoding="utf-8")
    (library.index_dir / "liste.json").write_text("[1, 2]", encoding="utf-8")

    assert [item.model_id for item in library.records()] == ["m-77"]


def test_unknown_format_is_refused(library: Tone3000Library) -> None:
    """Un format hors ``nam``/``ir`` n'a pas de dossier de rangement."""
    with pytest.raises(Tone3000LibraryError, match="non géré"):
        library.format_dir("sysex")


def test_model_record_round_trip() -> None:
    """``to_payload``/``from_payload`` conservent la provenance."""
    record = record_from_api(TONE, MODEL, sha256=SHA, size_bytes=len(CONTENT))
    restored = ModelRecord.from_payload(record.to_payload())
    assert restored == record


def test_model_record_from_payload_requires_keys() -> None:
    """Un sidecar sans clé obligatoire est rejeté explicitement."""
    with pytest.raises(Tone3000LibraryError, match="sidecar incomplet"):
        ModelRecord.from_payload({"tone_id": "1"})


def test_library_files_live_outside_the_repository(library: Tone3000Library) -> None:
    """La bibliothèque n'est jamais dans l'arbre git du dépôt."""
    repository = Path(__file__).resolve().parents[1]
    assert repository not in library.root.resolve().parents
