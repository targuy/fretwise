"""Musical context uses source identities, bounded GP parsing and explicit unknowns."""

from __future__ import annotations

import copy
import hashlib
import zipfile
from pathlib import Path

# Context fixtures contain heterogeneous and intentionally malformed JSON.
from typing import Any

import guitarpro
import pytest

from fretwise.rig_research import guitar_pro
from fretwise.rig_research.context import ContextError, validate_song_context
from fretwise.rig_research.guitar_pro import build_song_context

_GPIF = """<?xml version="1.0" encoding="utf-8"?>
<GPIF>
 <MasterTrack><Automations>
  <Automation><Type>Tempo</Type><Bar>0</Bar><Position>0</Position>
   <Value>120 2</Value></Automation>
  <Automation><Type>Tempo</Type><Bar>0</Bar><Position>0.5</Position>
   <Value>90 2</Value></Automation>
 </Automations></MasterTrack>
 <Tracks>
  <Track id="17"><Name>Rhythm guitar</Name>
   <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
   <MIDI><Program>29</Program></MIDI>
   <Staves><Staff><Properties>
    <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
   </Properties></Staff></Staves>
  </Track>
  <Track id="42"><Name>Lead guitar</Name>
   <InstrumentSet><Type>electricGuitar</Type></InstrumentSet>
   <MIDI><Program>30</Program></MIDI>
   <Sounds><Sound><Name>Fuzz from transcription</Name></Sound></Sounds>
   <Staves><Staff><Properties>
    <Property name="Tuning"><Pitches>38 45 50 55 59 64</Pitches></Property>
    <Property name="CapoFret"><Fret>2</Fret></Property>
   </Properties></Staff></Staves>
  </Track>
 </Tracks>
 <MasterBars><MasterBar><Time>4/4</Time><Bars>0 1</Bars>
  <Section><Text>Solo</Text></Section><Repeat start="true" end="true" count="2"/>
 </MasterBar></MasterBars>
 <Bars>
  <Bar id="0"><Clef>G2</Clef><Voices>0 -1 -1 -1</Voices></Bar>
  <Bar id="1"><Clef>G2</Clef><Voices>1 -1 -1 -1</Voices></Bar>
 </Bars>
 <Voices><Voice id="0"><Beats>0</Beats></Voice>
  <Voice id="1"><Beats>1</Beats></Voice></Voices>
 <Beats><Beat id="0"><Rhythm ref="0"/><Notes>0</Notes></Beat>
  <Beat id="1"><Rhythm ref="0"/><Notes>1</Notes></Beat></Beats>
 <Notes>
  <Note id="0"><Properties>
   <Property name="String"><String>4</String></Property>
   <Property name="Fret"><Fret>3</Fret></Property>
   <Property name="Midi"><Number>62</Number></Property>
  </Properties></Note>
  <Note id="1"><Properties>
   <Property name="String"><String>5</String></Property>
   <Property name="Fret"><Fret>5</Fret></Property>
   <Property name="Midi"><Number>69</Number></Property>
   <Property name="PalmMuted"><Enable/></Property>
  </Properties></Note>
 </Notes>
 <Rhythms><Rhythm id="0"><NoteValue>Whole</NoteValue></Rhythm></Rhythms>
</GPIF>"""


def _write_gp(path: Path, xml: str = _GPIF) -> Path:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("Content/score.gpif", xml)
    return path


@pytest.fixture
def score(tmp_path: Path) -> Path:
    return _write_gp(tmp_path / "synthetic.gp")


def _context(score: Path, **overrides: Any) -> dict[str, Any]:
    options: dict[str, Any] = {
        "artist": "QA", "title": "Reference", "version": "Studio 2001",
        "part": "Lead guitar", "track_id": 42,
    }
    return build_song_context(score, **{**options, **overrides})


def test_multitrack_inventory_requires_selection_without_merging_parts(score: Path) -> None:
    document = _context(score, track_id=None)
    assert validate_song_context(document) == []
    assert [track["sourceTrackId"] for track in document["tracks"]] == [17, 42]
    assert document["selection"]["sourceTrackId"] is None
    assert document["selection"]["arrangement"] == "unselected"
    assert document["readiness"]["status"] == "needs_selection"
    assert document["readiness"]["performanceReady"] is False
    assert document["sections"] == []
    assert document["techniques"]["status"] == "not_extracted"
    assert document["techniques"]["noteCount"] is None


def test_selected_source_id_preserves_tuning_capo_tempo_sections_and_written_scope(
    score: Path,
) -> None:
    before = score.read_bytes()
    document = _context(score)
    assert validate_song_context(document) == []
    assert document["schemaVersion"] == "song.context.v1"
    assert document["score"]["sha256"] == hashlib.sha256(before).hexdigest()
    assert document["score"]["format"] == "gpif"
    assert document["score"]["extractorVersion"]
    selected = next(track for track in document["tracks"] if track["sourceTrackId"] == 42)
    assert selected["name"] == "Lead guitar"
    assert selected["tuning"] == [64, 59, 55, 50, 45, 38]
    assert selected["capo"] == 2
    assert selected["midiProgram"] == 30
    assert selected["midiBank"] is None
    assert document["selection"]["omittedTrackIds"] == [17]
    assert document["selection"]["arrangement"] == "single_track"
    assert document["sections"] == [{"label": "Solo", "writtenMeasure": 1, "writtenBeat": 0.0}]
    assert document["timeSignatures"] == [{"writtenMeasure": 1, "numerator": 4, "denominator": 4}]
    assert document["tempo"]["scope"] == "written_score"
    assert document["tempo"]["points"] == [
        {"writtenBeat": 0.0, "bpm": 120.0}, {"writtenBeat": 2.0, "bpm": 90.0},
    ]
    assert document["techniques"]["status"] == "extracted"
    assert document["techniques"]["noteCount"] == 1
    assert {"name": "palm_muted", "count": 1} in document["techniques"]["items"]
    assert document["readiness"]["performanceReady"] is False
    assert score.read_bytes() == before


def test_rse_repeats_and_reference_timecode_remain_explicit_limitations(score: Path) -> None:
    document = _context(score)
    limitations = " ".join(item["code"] + " " + item["detail"] for item in document["limitations"])
    assert "rse" in limitations.lower()
    assert "repeat" in limitations.lower() or "reprise" in limitations.lower()
    assert "timecode" in limitations.lower() or "align" in limitations.lower()
    assert all("referenceTimecode" not in section for section in document["sections"])


@pytest.mark.parametrize("track_id", [True, -1, 0, 999])
def test_invalid_or_positional_track_id_cannot_select_another_part(
    score: Path, track_id: object,
) -> None:
    with pytest.raises(ContextError):
        _context(score, track_id=track_id)


def test_missing_recording_version_or_part_remains_unresolved(score: Path) -> None:
    document = _context(score, version=None, part=None)
    assert document["reference"]["version"] is None
    assert document["reference"]["part"] is None
    assert document["readiness"]["status"] == "needs_reference"


@pytest.mark.parametrize("url", [
    "https://user:secret@example.org/recording", "https://example.org/a b",
    "file:///recording", "javascript:alert(1)",
])
def test_reference_url_contract_matches_the_evidence_boundary(score: Path, url: str) -> None:
    with pytest.raises(ContextError):
        _context(score, reference_url=url)


def test_same_filename_with_new_contents_has_new_source_identity(score: Path) -> None:
    first = _context(score)
    _write_gp(score, _GPIF.replace("<Text>Solo</Text>", "<Text>Bridge</Text>"))
    second = _context(score)
    assert first["score"]["filename"] == second["score"]["filename"]
    assert first["score"]["sha256"] != second["score"]["sha256"]
    assert first["sections"][0]["label"] == "Solo"
    assert second["sections"][0]["label"] == "Bridge"


def test_extraction_uses_one_snapshot_when_original_file_changes_during_reader_call(
    score: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = score.read_bytes()
    original_reader = guitar_pro.GpifAdapter.list_all_tracks

    def replace_source_and_read_snapshot(adapter: Any, path: Path) -> Any:
        assert path != score
        _write_gp(score, _GPIF.replace("<Text>Solo</Text>", "<Text>Replaced</Text>"))
        return original_reader(adapter, path)

    monkeypatch.setattr(guitar_pro.GpifAdapter, "list_all_tracks", replace_source_and_read_snapshot)
    document = _context(score)
    assert score.read_bytes() != before
    assert document["score"]["sha256"] == hashlib.sha256(before).hexdigest()
    assert document["sections"][0]["label"] == "Solo"


@pytest.mark.parametrize("field", ["scenes", "claims", "deviceWrites"])
def test_context_refuses_unimplemented_root_fields(score: Path, field: str) -> None:
    document = _context(score)
    document[field] = []
    before = copy.deepcopy(document)
    errors = validate_song_context(document)
    assert any(field in error for error in errors)
    assert document == before


@pytest.mark.parametrize("field", ["reference", "score", "selection", "tempo", "techniques"])
@pytest.mark.parametrize("value", [None, [], "not an object"])
def test_malformed_nested_context_returns_localized_error_without_exception_or_mutation(
    score: Path, field: str, value: object,
) -> None:
    document = _context(score)
    document[field] = value
    before = copy.deepcopy(document)
    errors = validate_song_context(document)
    assert errors and field in errors[0]
    assert document == before


@pytest.mark.parametrize("value", [True, float("inf"), float("nan"), 10**400])
def test_tempo_invalid_numeric_values_return_error_without_overflow(
    score: Path, value: object,
) -> None:
    document = _context(score)
    document["tempo"]["points"][0]["bpm"] = value
    assert any("tempo.bpm" in error for error in validate_song_context(document))


@pytest.mark.parametrize("section,field,value", [
    ("score", "filename", "../../secret.gp"),
    ("score", "sha256", "not a digest"),
    ("selection", "sourceTrackId", True),
    ("selection", "omittedTrackIds", []),
    ("techniques", "status", "not_extracted"),
    ("tempo", "scope", "reference_recording"),
    ("readiness", "performanceReady", True),
])
def test_context_rejects_inconsistent_identity_observation_and_readiness(
    score: Path, section: str, field: str, value: object,
) -> None:
    document = _context(score)
    document[section][field] = value
    assert validate_song_context(document)


@pytest.mark.parametrize("limit", ["MAX_SOURCE_BYTES", "MAX_GPIF_BYTES"])
def test_gp_source_and_decompressed_xml_budgets_are_enforced_before_parsing(
    score: Path, monkeypatch: pytest.MonkeyPatch, limit: str,
) -> None:
    monkeypatch.setattr(guitar_pro, limit, 32)
    with pytest.raises(ContextError):
        _context(score)


def test_zip_entry_budget_is_enforced_before_reader_call(
    score: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(guitar_pro, "MAX_ZIP_ENTRIES", 0)
    with pytest.raises(ContextError):
        _context(score)


def test_archive_entries_are_not_extracted_to_user_paths(score: Path) -> None:
    escape_name = f"escaped-{score.parent.name}.txt"
    target = score.parent.parent / escape_name
    assert not target.exists()
    with zipfile.ZipFile(score, "a") as archive:
        archive.writestr(f"../{escape_name}", "untrusted extra member")
    document = _context(score)
    assert validate_song_context(document) == []
    assert not target.exists()
    assert list(score.parent.iterdir()) == [score]


def test_duplicate_gpif_archive_member_is_refused_instead_of_last_one_winning(
    score: Path,
) -> None:
    with pytest.warns(UserWarning, match="Duplicate name"):
        with zipfile.ZipFile(score, "a") as archive:
            archive.writestr("Content/score.gpif", _GPIF.replace("Lead guitar", "Other take"))
    with pytest.raises(ContextError):
        _context(score)


def test_gpif_entities_are_refused_without_external_resolution(tmp_path: Path) -> None:
    xml = '<!DOCTYPE GPIF [<!ENTITY injected "expanded">]><GPIF>&injected;</GPIF>'
    score = _write_gp(tmp_path / "entities.gp", xml)
    with pytest.raises(ContextError):
        _context(score)


def test_utf16_entity_declaration_cannot_bypass_xml_safety_check(tmp_path: Path) -> None:
    xml = '<?xml version="1.0" encoding="utf-16"?><!DOCTYPE GPIF [<!ENTITY x "x">]><GPIF/>'
    score = tmp_path / "utf16.gp"
    with zipfile.ZipFile(score, "w") as archive:
        archive.writestr("Content/score.gpif", xml.encode("utf-16"))
    with pytest.raises(ContextError):
        _context(score)


@pytest.mark.parametrize("payload", [b"not a ZIP", b"PK\x03\x04"])
def test_malformed_archive_has_domain_error(tmp_path: Path, payload: bytes) -> None:
    score = tmp_path / "invalid.gp"
    score.write_bytes(payload)
    with pytest.raises(ContextError):
        _context(score)


@pytest.mark.parametrize("suffix,version", [
    ("gp3", (3, 0, 0)), ("gp4", (4, 0, 6)), ("gp5", (5, 1, 0)),
])
def test_legacy_gp_inventory_uses_real_binary_reader_without_claiming_note_extraction(
    tmp_path: Path, suffix: str, version: tuple[int, int, int],
) -> None:
    song = guitarpro.models.Song()
    song.tempo = 93
    song.tracks[0].name = "Synthetic rhythm"
    song.tracks[0].channel.instrument = 29
    song.measureHeaders[0].marker = guitarpro.models.Marker(title="Intro")
    path = tmp_path / f"legacy.{suffix}"
    guitarpro.write(song, str(path), version=version)
    document = _context(path, track_id=1)
    assert validate_song_context(document) == []
    assert document["score"]["format"] == suffix
    assert document["tracks"][0]["name"] == "Synthetic rhythm"
    assert document["tracks"][0]["midiProgram"] == 29
    assert document["sections"][0]["label"] == "Intro"
    assert document["tempo"]["points"] == [{"writtenBeat": 0.0, "bpm": 93.0}]
    assert document["techniques"] == {"status": "unavailable", "noteCount": None, "items": []}
    assert any(item["code"] == "LEGACY_NOTES_UNAVAILABLE" for item in document["limitations"])
