"""Tests for the songs_metadata.json catalog reader + reconciliation.

Covers the library-list rework: songs_metadata.json entries (nom/artiste/
genre/type_guitare/difficulte) are matched to actual score filenames on every
read, never trusted from a persisted key, so the list stays in sync with the
partitions directory across startups.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from fretwise.storage import StorageNotFoundError, StorageObject
from fretwise.storage.remote import RemoteStorageBackend
from fretwise.web import app as web_app
from fretwise.web.songs_metadata import (
    CATALOG_FILENAME,
    load_songs_metadata,
    load_songs_metadata_from_text,
    reconcile_songs_metadata,
)


def test_load_songs_metadata_missing_file_returns_empty(tmp_path):
    assert load_songs_metadata(tmp_path / "nope.json") == []


def test_load_songs_metadata_from_text_malformed_returns_empty():
    assert load_songs_metadata_from_text("{not json") == []
    assert load_songs_metadata_from_text('{"not": "a list"}') == []
    assert load_songs_metadata_from_text("") == []


def test_load_songs_metadata_round_trip(tmp_path):
    entries = [
        {"nom": "Highway To Hell", "artiste": "AC/DC", "genre": "Hard Rock",
         "type_guitare": "Gibson SG", "type_guitare_incertain": False,
         "difficulte": "Intermédiaire", "difficulte_source": "gp_analysis"},
    ]
    path = tmp_path / CATALOG_FILENAME
    path.write_text(json.dumps(entries), encoding="utf-8")
    assert load_songs_metadata(path) == entries


def test_reconcile_exact_match_maps_fields():
    entries = [
        {"nom": "Highway To Hell", "artiste": "AC/DC", "genre": "Hard Rock",
         "type_guitare": "Gibson SG", "difficulte": "Intermédiaire"},
    ]
    index, missing, new_files = reconcile_songs_metadata(
        entries, ["AC_DC - Highway To Hell.gp"]
    )
    assert missing == []
    assert new_files == []
    assert index["AC_DC - Highway To Hell.gp"] == {
        "title": "Highway To Hell",
        "artist": "AC/DC",
        "genre": "Hard Rock",
        "type_guitare": "Gibson SG",
        "difficulte": "Intermédiaire",
    }


def test_reconcile_matches_despite_date_suffix_and_tight_hyphen():
    entries = [{"nom": "Back In Black", "artiste": "AC/DC", "genre": "Hard Rock",
                "type_guitare": "", "difficulte": ""}]
    index, missing, new_files = reconcile_songs_metadata(
        entries, ["AC_DC-Back In Black-07-11-2026.gp"]
    )
    assert missing == []
    assert index["AC_DC-Back In Black-07-11-2026.gp"]["title"] == "Back In Black"


def test_reconcile_matches_despite_extra_filename_suffix():
    # Filename carries extra descriptive words beyond the catalog's nom/artiste
    # (e.g. "Rock Band Version") — still a valid match since a superset of the
    # catalog's tokens is present in the filename.
    entries = [{"nom": "Wanted Dead Or Alive", "artiste": "Bon Jovi", "genre": "Rock",
                "type_guitare": "", "difficulte": ""}]
    index, missing, new_files = reconcile_songs_metadata(
        entries, ["Bon Jovi - Wanted Dead Or Alive - Rock Band Version.gp"]
    )
    assert missing == []
    assert index["Bon Jovi - Wanted Dead Or Alive - Rock Band Version.gp"]["title"] == (
        "Wanted Dead Or Alive"
    )


def test_reconcile_entry_with_no_file_is_reported_missing_and_excluded():
    entries = [{"nom": "Some Deleted Song", "artiste": "Nobody", "genre": "",
                "type_guitare": "", "difficulte": ""}]
    index, missing, new_files = reconcile_songs_metadata(entries, ["Other Artist - Other Song.gp"])
    assert index == {}
    assert missing == entries
    assert new_files == ["Other Artist - Other Song.gp"]


def test_reconcile_file_with_no_entry_is_reported_new_and_still_listed():
    index, missing, new_files = reconcile_songs_metadata([], ["Unknown Artist - New Song.gp"])
    assert index == {}
    assert missing == []
    assert new_files == ["Unknown Artist - New Song.gp"]


def test_reconcile_duplicate_entries_do_not_double_claim_one_file():
    # Two catalog rows for the same song but only one file on disk: only one
    # of them can win the file; the other is reported missing rather than both
    # silently pointing at the same filename.
    entries = [
        {"nom": "Girl From Mars", "artiste": "Ash", "genre": "Rock",
         "type_guitare": "", "difficulte": "Débutant"},
        {"nom": "Girl From Mars", "artiste": "Ash", "genre": "Rock",
         "type_guitare": "", "difficulte": "Avancé"},
    ]
    index, missing, new_files = reconcile_songs_metadata(entries, ["Ash - Girl From Mars.gp"])
    assert len(index) == 1
    assert len(missing) == 1
    assert new_files == []


def test_reconcile_duplicate_entries_match_two_distinct_files():
    entries = [
        {"nom": "Girl From Mars", "artiste": "Ash", "genre": "Rock",
         "type_guitare": "", "difficulte": "Débutant"},
        {"nom": "Girl From Mars", "artiste": "Ash", "genre": "Rock",
         "type_guitare": "", "difficulte": "Avancé"},
    ]
    files = ["Ash - Girl From Mars.gp", "Ash - Girl From Mars - Acoustic.gp"]
    index, missing, new_files = reconcile_songs_metadata(entries, files)
    assert missing == []
    assert new_files == []
    assert set(index) == set(files)


def test_reconcile_empty_entries_and_no_files():
    assert reconcile_songs_metadata([], []) == ({}, [], [])


class _FakeCloud(RemoteStorageBackend):
    """In-memory cloud backend: no local root, names validated like the real ones."""

    name = "fake"

    def __init__(self, cache_dir: Path) -> None:
        super().__init__(cache_dir)
        self.store: dict[str, bytes] = {}

    def list_scores(self) -> list[StorageObject]:
        return [StorageObject(name=name) for name in self.store if name.endswith(".gp")]

    def stat(self, name: str) -> StorageObject | None:
        safe = self._safe(name)
        return StorageObject(name=safe, modified=time.time()) if safe in self.store else None

    def read_bytes(self, name: str) -> bytes:
        safe = self._safe(name)
        if safe not in self.store:
            raise StorageNotFoundError(safe)
        return self.store[safe]

    def write_bytes(self, name: str, data: bytes) -> None:
        self.store[self._safe(name)] = data

    def delete(self, name: str) -> None:
        self.store.pop(self._safe(name), None)


def test_library_index_multiuser_cloud_storage_reads_metadata(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """The catalog of a cloud user must be read, not refused as an unsupported file."""
    cloud = _FakeCloud(tmp_path / "cache")
    entries = [{"nom": "Girl From Mars", "artiste": "Ash", "genre": "Rock"}]
    cloud.write_bytes(CATALOG_FILENAME, json.dumps(entries).encode("utf-8"))
    app = web_app.create_app(tmp_path)
    app.state.multiuser = True
    monkeypatch.setattr(web_app, "_current_storage", lambda _app: cloud)

    index = web_app._load_songs_metadata_index(app, ["Ash - Girl From Mars.gp"])

    assert index["Ash - Girl From Mars.gp"]["genre"] == "Rock"
