"""Persistence, cache invalidation and CLI boundaries for local research."""

import copy
import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from fretwise.rig_research import dossier as module
from fretwise.rig_research.cli import rig_dossier
from fretwise.rig_research.dossier import (
    DossierError,
    ResearchStore,
    assemble_dossier,
    decode_document,
)
from tests.test_rig_research_context import _GPIF, _write_gp


@pytest.fixture
def score(tmp_path: Path) -> Path:
    return _write_gp(tmp_path / "fixture.gp")


def test_cache_reuses_extraction_and_invalidates_reference_source_and_track(
    tmp_path: Path, score: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = ResearchStore(tmp_path / "store")
    calls = 0
    original = module.build_song_context

    def count(*args, **kwargs):
        nonlocal calls
        calls += 1
        return original(*args, **kwargs)

    monkeypatch.setattr(module, "build_song_context", count)
    options = dict(artist=" QA ", title=" Title ", version=" Studio ", part=" Lead ", track_id=42)
    first, hit = store.extract(score.read_bytes(), score.name, **options)
    assert not hit
    second, hit = store.extract(score.read_bytes(), score.name, **options)
    assert hit and second == first and calls == 1
    variants = []
    for change in ({"version": "Live"}, {"track_id": 17}, {"part": "Rhythm"}):
        variant, hit = store.extract(score.read_bytes(), score.name, **{**options, **change})
        assert not hit
        variants.append(variant["id"])
    changed = _write_gp(score, _GPIF.replace("<Fret>5</Fret>", "<Fret>6</Fret>"))
    variant, hit = store.extract(changed.read_bytes(), changed.name, **options)
    assert not hit and variant["id"] != first["id"]
    assert len(set(variants)) == 3 and calls == 5
    monkeypatch.setattr(module, "EXTRACTOR_VERSION", "new-cache-version")
    _, hit = store.extract(changed.read_bytes(), changed.name, **options)
    assert not hit and calls == 6


def test_evidence_revision_preserves_previous_document(tmp_path: Path, score: Path) -> None:
    store = ResearchStore(tmp_path / "store")
    first, _ = store.extract(score.read_bytes(), score.name, artist="QA", title="Title")
    evidence = copy.deepcopy(first["evidence"])
    evidence["limitations"].append("Nouvelle inconnue documentaire")
    second = assemble_dossier(first["context"], evidence)
    store.save(second)
    assert second["id"] != first["id"]
    assert store.load(first["id"]) == first
    assert store.load(second["id"]) == second
    wrong_reference = copy.deepcopy(evidence)
    wrong_reference["reference"]["version"] = "Autre concert"
    with pytest.raises(DossierError, match="autre référence"):
        assemble_dossier(first["context"], wrong_reference)


def test_corrupt_saved_document_is_not_replaced(tmp_path: Path, score: Path) -> None:
    store = ResearchStore(tmp_path / "store")
    document, _ = store.extract(score.read_bytes(), score.name, artist="QA", title="Title")
    path = store.root / f"{document['id']}.json"
    broken = {**document, "scenes": []}
    raw = json.dumps(broken).encode()
    path.write_bytes(raw)
    with pytest.raises(DossierError):
        store.save(document)
    assert path.read_bytes() == raw


@pytest.mark.parametrize("raw", [b'{"x":1,"x":2}', b'{"x":NaN}', b'[]', b'\xff'])
def test_json_rejects_ambiguous_documents(raw: bytes) -> None:
    with pytest.raises(DossierError):
        decode_document(raw)


@pytest.mark.parametrize("filename", [
    "../a.gp", "C:\\a.gp", "a.gpif", "a.xml", "a:stream.gp", "CON.gp", "NUL.gp",
])
def test_upload_filename_cannot_choose_arbitrary_path(
    tmp_path: Path, score: Path, filename: str,
) -> None:
    with pytest.raises(DossierError, match="Nom de partition"):
        ResearchStore(tmp_path / "store").extract(score.read_bytes(), filename,
                                                   artist="QA", title="Title")


def test_cli_inventory_then_selection_and_source_preserved(tmp_path: Path, score: Path) -> None:
    output = tmp_path / "dossier.json"
    args = [str(score), "--artist", "QA", "--title", "Title", "--output", str(output)]
    runner = CliRunner()
    inventory = runner.invoke(rig_dossier, args)
    assert inventory.exit_code == 0, inventory.output
    assert "Piste 42" in inventory.output
    document = decode_document(output.read_bytes())
    assert document["context"]["selection"]["sourceTrackId"] is None
    selected = runner.invoke(rig_dossier, [*args, "--track-id", "42", "--version", "Studio",
                                         "--part", "Lead"])
    assert selected.exit_code == 0, selected.output
    selected_context = decode_document(output.read_bytes())["context"]
    assert selected_context["readiness"]["status"] == "context_available"
    before = score.read_bytes()
    rejected = runner.invoke(rig_dossier, [*args[:-1], str(score)])
    assert rejected.exit_code != 0
    assert score.read_bytes() == before
