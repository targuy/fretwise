"""Synthetic Guitar Pro round trips protect training-note musical contracts."""

from __future__ import annotations

import struct
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import guitarpro
import pytest
from guitarpro import models as gp

from fretwise.dataset.parsers import guitarpro as parser
from fretwise.dataset.parsers.base import ParseError, UnsupportedFormatError


def _legacy_song() -> gp.Song:
    song = gp.Song(title="Synthetic etude", artist="Test composer", album="Local fixtures")
    song.tempo = 96
    song.tab = "Test author"
    track = song.tracks[0]
    track.name = "Lead guitar"
    track.channel.instrument = 25
    voice = track.measures[0].voices[0]
    for start, pitches, duration in (
        (960, [(1, 0), (2, 1)], gp.Duration(value=4)),
        (1920, [], gp.Duration(value=4)),
        (2880, [(1, 3)], gp.Duration(value=2)),
    ):
        beat = gp.Beat(voice, start=start, duration=duration,
                       status=gp.BeatStatus.normal if pitches else gp.BeatStatus.rest)
        for string, fret in pitches:
            note = gp.Note(beat, string=string, value=fret, type=gp.NoteType.normal)
            note.effect.leftHandFinger = gp.Fingering.index if fret else gp.Fingering.open
            note.effect.vibrato = bool(fret)
            beat.notes.append(note)
        voice.beats.append(beat)
    return song


@pytest.mark.parametrize("version,suffix", [((3, 0, 0), ".gp3"), ((4, 0, 6), ".gp4"),
                                            ((5, 1, 0), ".gp5")])
def test_real_legacy_roundtrip_preserves_chord_rest_pitch_and_rhythm(
    tmp_path: Path, version: tuple[int, int, int], suffix: str,
) -> None:
    path = tmp_path / ("etude" + suffix)
    guitarpro.write(_legacy_song(), path, version=version)

    record = parser.parse(path)

    assert record["metadata"]["title"] == "Synthetic etude"
    assert record["metadata"]["artist"] == "Test composer"
    assert record["metadata"]["tempo_bpm"] == 96
    track = record["tracks"][0]
    assert track["tuning"] == ["E2", "A2", "D3", "G3", "B3", "E4"]
    events = track["events"]
    assert [(e["type"], e["abs_beat"], e["duration_beats"]) for e in events] == [
        ("chord", 0.0, 1.0), ("rest", 1.0, 1.0), ("note", 2.0, 2.0),
    ]
    assert [n["pitch_midi"] for n in events[0]["notes"]] == [64, 60]
    assert events[2]["notes"][0]["pitch_midi"] == 67
    # PyGuitarPro's GP3 writer does not serialize the later fingering field.
    if version[0] >= 4:
        assert events[2]["notes"][0]["left_hand_finger"] == "index"
    assert "vibrato" in events[2]["notes"][0]["techniques"]


def _gpif() -> ET.Element:
    root = ET.fromstring("""<GPIF>
      <Score><Title>Synthetic modern</Title><Artist>Local author</Artist>
        <Album>Fixtures</Album><SubTitle>Voices</SubTitle><Tabber>Tester</Tabber></Score>
      <MasterTrack><Automations>
        <Automation><Type>Tempo</Type><Bar>0</Bar><Value>90 2</Value></Automation>
        <Automation><Type>Tempo</Type><Bar>1</Bar><Value>150 2</Value></Automation>
        <Automation><Type>Volume</Type><Bar>0</Bar><Value>0.5</Value></Automation>
        <Automation><Type>Tempo</Type><Bar>bad</Bar><Value>invalid</Value></Automation>
      </Automations></MasterTrack>
      <Tracks><Track id="0"><Name>Guitar</Name><MIDI><Program>25</Program></MIDI>
        <Staves><Staff><Properties>
          <Property name="Tuning"><Pitches>40 45 50 55 59 64</Pitches></Property>
          <Property name="CapoFret"><Fret>2</Fret></Property>
        </Properties></Staff></Staves></Track>
        <Track id="1"><Name>Bass</Name><MIDI><Program>33</Program></MIDI></Track>
        <Track id="2"><InstrumentSet><Type>drumKit</Type></InstrumentSet></Track>
      </Tracks>
      <MasterBars><MasterBar><Time>6/8</Time><Bars>b0</Bars></MasterBar>
        <MasterBar><Time>3/4</Time><Bars>b1</Bars></MasterBar>
        <MasterBar><Time>4/4</Time><Bars>absent</Bars></MasterBar></MasterBars>
      <Bars><Bar id="b0"><Voices>v0 v1 -1 missing</Voices></Bar>
        <Bar id="b1"><Voices>v2</Voices></Bar></Bars>
      <Voices><Voice id="v0"><Beats>chord rest triplet tie missing</Beats></Voice>
        <Voice id="v1"><Beats>counter</Beats></Voice>
        <Voice id="v2"><Beats>next</Beats></Voice></Voices>
      <Beats><Beat id="chord"><Rhythm ref="dotted"/><Chord name="Em"/><Notes>n0 n1</Notes></Beat>
        <Beat id="rest"><Rhythm ref="eighth"/></Beat>
        <Beat id="triplet"><Rhythm ref="triplet"/><Notes>n2 missing</Notes></Beat>
        <Beat id="tie"><Rhythm ref="eighth"/><Notes>tied bad missing</Notes></Beat>
        <Beat id="counter"><Rhythm ref="quarter"/><Notes>n3</Notes></Beat>
        <Beat id="next"><Rhythm ref="quarter"/><Notes>n0</Notes></Beat></Beats>
      <Notes/>
      <Rhythms><Rhythm id="dotted"><NoteValue>Quarter</NoteValue>
        <AugmentationDot count="1"/></Rhythm>
        <Rhythm id="quarter"><NoteValue>Quarter</NoteValue></Rhythm>
        <Rhythm id="eighth"><NoteValue>Eighth</NoteValue></Rhythm>
        <Rhythm id="triplet"><NoteValue>Quarter</NoteValue><PrimaryTuplet num="3" den="2"/></Rhythm>
      </Rhythms></GPIF>""")
    notes = root.find("Notes")
    assert notes is not None
    for ident, string, fret, finger in (("n0", 5, 0, "OPEN"), ("n1", 4, 1, "I"),
                                       ("n2", 5, 3, "A"), ("n3", 0, 2, "M")):
        note = ET.SubElement(notes, "Note", id=ident)
        ET.SubElement(note, "LeftFingering").text = finger
        ET.SubElement(note, "RightFingering").text = "P"
        props = ET.SubElement(note, "Properties")
        for name, value in (("String", string), ("Fret", fret)):
            ET.SubElement(ET.SubElement(props, "Property", name=name), name).text = str(value)
        if ident == "n2":
            for name in ("Slide", "Bended", "HarmonicType", "Vibrato", "PalmMuted",
                         "LetRing", "Ghost", "Muted", "Tapped"):
                ET.SubElement(props, "Property", name=name)
            ET.SubElement(note, "HammerPullOrigin")
            ET.SubElement(note, "HammerPullDestination")
    ET.SubElement(ET.SubElement(notes, "Note", id="tied"), "Tie", destination="true")
    ET.SubElement(notes, "Note", id="bad")
    return root


def _write_modern(path: Path, root: ET.Element, member: str = "Content/score.gpif") -> None:
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(member, ET.tostring(root, encoding="utf-8"))


@pytest.mark.parametrize("member", ["Content/score.gpif", "score.gpif", "other/sheet.gpif"])
def test_modern_archive_preserves_voices_meter_tempos_and_techniques(
    tmp_path: Path, member: str,
) -> None:
    path = tmp_path / "modern.gp"
    _write_modern(path, _gpif(), member)

    record = parser.parse(path)

    assert record["metadata"]["title"] == "Synthetic modern"
    assert len(record["tracks"]) == 1  # Bass and percussion are excluded from guitar corpus.
    track = record["tracks"][0]
    assert track["capo"] == 2
    events = track["events"]
    assert [(e["abs_beat"], e["voice"]) for e in events[:2]] == [(0.0, 0), (0.0, 1)]
    assert events[0]["type"] == "chord" and events[0]["duration_beats"] == 1.5
    assert events[2]["type"] == "rest" and events[2]["abs_beat"] == 1.5
    assert events[3]["duration_beats"] == pytest.approx(2 / 3, abs=1e-6)
    assert events[-1]["abs_beat"] == pytest.approx(19 / 6, abs=1e-6)
    assert events[-1]["tempo_bpm"] == 150
    note = events[3]["notes"][0]
    assert (note["string"], note["fret"], note["pitch_midi"]) == (1, 3, 67)
    assert note["left_hand_finger"] == "ring" and note["right_hand_finger"] == "p"
    assert set(note["techniques"]) == {
        "hammer_on", "pull_off", "slide", "bend", "harmonic", "vibrato", "palm_mute",
        "let_ring", "ghost", "dead_note", "tap",
    }


def _bcfz_literals(payload: bytes) -> bytes:
    """Encode literal chunks in the documented GP6 bit stream for a real input fixture."""
    bits = ""
    for offset in range(0, len(payload), 3):
        chunk = payload[offset:offset + 3]
        bits += "0" + str(len(chunk) & 1) + str((len(chunk) >> 1) & 1)
        bits += "".join(f"{value:08b}" for value in chunk)
    bits += "0" * (-len(bits) % 8)
    return b"BCFZ" + struct.pack("<I", len(payload)) + bytes(
        int(bits[offset:offset + 8], 2) for offset in range(0, len(bits), 8)
    )


def test_gpx_bcfz_fallback_reads_real_compressed_xml(tmp_path: Path) -> None:
    path = tmp_path / "fixture.gpx"
    path.write_bytes(_bcfz_literals(b"BCFS padding" + ET.tostring(_gpif()) + b"tail"))

    record = parser.parse(path)

    assert record["metadata"]["title"] == "Synthetic modern"
    assert record["tracks"][0]["events"][0]["notes"][0]["pitch_midi"] == 64


@pytest.mark.parametrize("name,program,tuning,instrument,expected", [
    ("Unknown", 25, "", "", True), ("Bass", 33, "", "", False),
    ("Drums", 25, "", "drumKit", False), ("Lead", -1, "", "", True),
    ("Batterie", -1, "40 45 50 55 59 64", "", False),
    ("Unknown", -1, "40 45 50 55 59 64", "", True),
    ("Unknown", -1, "28 33 38 43", "", False), ("Piano", 0, "", "", False),
    ("Unknown", -1, "not midi numbers", "", False),
])
def test_training_corpus_guitar_filter_uses_instrument_identity(
    name: str, program: int, tuning: str, instrument: str, expected: bool,
) -> None:
    track = ET.fromstring(f"""<Track><Name>{name}</Name><MIDI><Program>{program}</Program></MIDI>
      <InstrumentSet><Type>{instrument}</Type></InstrumentSet>
      <Properties><Property name="Tuning"><Pitches>{tuning}</Pitches></Property></Properties>
      </Track>""")
    assert parser._gpif_is_guitar_track(track) is expected


@pytest.mark.parametrize("suffix,content", [(".gp", b"not zip"), (".gp5", b"bad gp5")])
def test_corrupt_guitarpro_input_reports_domain_error(
    tmp_path: Path, suffix: str, content: bytes,
) -> None:
    path = tmp_path / ("bad" + suffix)
    path.write_bytes(content)
    with pytest.raises(ParseError):
        parser.parse(path)


def test_missing_and_unsupported_inputs_are_distinct(tmp_path: Path) -> None:
    with pytest.raises(UnsupportedFormatError):
        parser.parse(tmp_path / "song.pdf")
    with pytest.raises(ParseError, match="not found"):
        parser.parse(tmp_path / "song.gp5")
    empty_zip = tmp_path / "empty.gp"
    with zipfile.ZipFile(empty_zip, "w") as archive:
        archive.writestr("readme.txt", "not a score")
    with pytest.raises(ParseError, match="No score"):
        parser.parse(empty_zip)
