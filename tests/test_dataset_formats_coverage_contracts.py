"""Real synthetic MIDI, MusicXML, tablature and chord-library ingestion."""

from __future__ import annotations

import json
from pathlib import Path

import mido
import pytest

from fretwise.dataset.parsers import ascii_tab, chord_db, midi, musicxml


def _midi_file(path: Path, *, name: str = "Guitar", program: int | None = 25,
               hexaphonic: bool = False) -> None:
    song = mido.MidiFile(ticks_per_beat=480)
    meta = mido.MidiTrack()
    meta.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(96)))
    song.tracks.append(meta)
    track = mido.MidiTrack()
    track.append(mido.MetaMessage("track_name", name=name))
    if program is not None:
        track.append(mido.Message("program_change", program=program))
    pitches = [64, 59, 55, 50, 45, 40] if hexaphonic else [64, 67]
    for channel, pitch in enumerate(pitches):
        track.append(mido.Message("note_on", note=pitch, velocity=80, channel=channel, time=0))
    for channel, pitch in enumerate(pitches):
        track.append(mido.Message("note_off", note=pitch, channel=channel,
                                  time=480 if channel == 0 else 0))
    track.append(mido.Message("note_off", note=90, channel=0, time=0))  # Unmatched release.
    track.append(mido.Message("note_on", note=65, channel=0, time=480, velocity=90))
    track.append(mido.Message("note_on", note=65, channel=0, time=240, velocity=0))
    track.append(mido.Message("note_on", note=66, channel=0, time=0, velocity=90))
    song.tracks.append(track)  # Unreleased 66 must not become a fictitious note.
    song.save(path)


@pytest.mark.parametrize("name,program,instrument", [
    ("Guitar", 25, "guitar"), ("Bass", 33, "bass"), ("Guitar", None, "guitar"),
])
def test_midi_ingestion_retains_chord_timing_releases_and_instrument(
    tmp_path: Path, name: str, program: int | None, instrument: str,
) -> None:
    path = tmp_path / "song.mid"
    _midi_file(path, name=name, program=program)

    record = midi.parse(path)

    assert record["metadata"]["tempo_bpm"] == 96
    track = record["tracks"][0]
    assert track["instrument"] == instrument
    assert track["string_count"] == (4 if instrument == "bass" else 6)
    first, second = track["events"]
    assert (first["type"], first["abs_beat"], first["duration_beats"]) == ("chord", 0, 1)
    assert {n["pitch_midi"] for n in first["notes"]} == {64, 67}
    assert (second["abs_beat"], second["duration_beats"]) == (2, .5)
    assert second["notes"][0]["pitch_midi"] == 65
    assert all(n["string_inferred"] for e in track["events"] for n in e["notes"])


def test_hexaphonic_midi_preserves_per_string_identity(tmp_path: Path) -> None:
    path = tmp_path / "hex.mid"
    _midi_file(path, hexaphonic=True)

    events = midi.parse(path)["tracks"][0]["events"]

    assert {(n["pitch_midi"], n["string"], n["fret"]) for n in events[0]["notes"]} == {
        (64, 1, 0), (59, 2, 0), (55, 3, 0), (50, 4, 0), (45, 5, 0), (40, 6, 0),
    }
    assert not any(n["string_inferred"] for e in events for n in e["notes"])


def test_midi_explicit_string_tag_and_non_guitar_filter(tmp_path: Path) -> None:
    path = tmp_path / "tagged.mid"
    _midi_file(path, name="Guitar string 2")
    events = midi.parse(path)["tracks"][0]["events"]
    assert all(n["string"] == 2 for e in events for n in e["notes"])
    assert events[0]["notes"][0]["fret"] == 5
    _midi_file(path, name="Piano", program=0)
    assert midi.parse(path)["tracks"] == []


def test_musicxml_ingestion_preserves_fingering_rest_tie_and_meter(tmp_path: Path) -> None:
    path = tmp_path / "study.musicxml"
    path.write_text("""<?xml version="1.0" encoding="utf-8"?>
      <score-partwise version="4.0"><work><work-title>Local étude</work-title></work>
      <identification><creator type="composer">Test composer</creator></identification>
      <part-list><score-part id="P1"><part-name>Guitar</part-name>
        <score-instrument id="I1"><instrument-name>Guitar</instrument-name></score-instrument>
        <midi-instrument id="I1"><midi-channel>1</midi-channel><midi-program>25</midi-program>
        </midi-instrument></score-part></part-list><part id="P1">
      <measure number="1"><attributes><divisions>2</divisions><key><fifths>1</fifths></key>
        <time><beats>6</beats><beat-type>8</beat-type></time><clef><sign>G</sign><line>2</line></clef>
        </attributes><direction><direction-type><metronome><beat-unit>quarter</beat-unit>
        <per-minute>100</per-minute></metronome></direction-type><sound tempo="100"/></direction>
        <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>quarter</type>
          <notations><technical><string>1</string><fret>0</fret><fingering>0</fingering>
          <pluck>p</pluck><harmonic><natural/></harmonic></technical></notations></note>
        <note><rest/><duration>4</duration><type>half</type></note></measure>
      <measure number="2"><note><pitch><step>F</step><alter>1</alter><octave>4</octave></pitch>
        <duration>6</duration><type>half</type><dot/><tie type="stop"/>
        <notations><tied type="stop"/><technical><string>1</string><fret>2</fret>
        <fingering>2</fingering><pluck>i</pluck></technical></notations></note></measure>
      </part></score-partwise>""", encoding="utf-8")

    record = musicxml.parse(path)

    assert record["metadata"]["title"] == "Local étude"
    assert record["metadata"]["artist"] == "Test composer"
    assert record["metadata"]["time_signature"] == "6/8"
    assert record["metadata"]["tempo_bpm"] == 100
    events = record["tracks"][0]["events"]
    assert [(e["type"], e["abs_beat"], e["duration_beats"]) for e in events] == [
        ("note", 0, 1), ("rest", 1, 2), ("note", 3, 3),
    ]
    first, last = events[0]["notes"][0], events[-1]["notes"][0]
    assert (first["pitch_midi"], first["string"], first["fret"]) == (64, 1, 0)
    assert "harmonic" in first["techniques"]
    assert (last["pitch_midi"], last["left_hand_finger"], last["tied_to_previous"]) == (
        66, "middle", True,
    )


@pytest.mark.parametrize("header,low,high", [
    ("Standard", 40, "E4"), ("Drop D", 38, "E4"), ("DADGAD", 38, "D4"),
    ("Open G", 38, "D4"), ("half step down", 39, "Eb4"),
])
def test_ascii_alternate_tunings_chords_and_two_digit_frets(
    tmp_path: Path, header: str, low: int, high: str,
) -> None:
    path = tmp_path / "tablature.txt"
    block = "e|0h2--10--\nB|0--------\nG|---------\nD|---------\nA|---------\nE|0--------"
    path.write_text(f"Synthetic étude\nComposer\n{header}\n{block}\n\n{block}", encoding="utf-8")

    record = ascii_tab.parse(path)

    track = record["tracks"][0]
    assert track["tuning"][-1] == high
    first = track["events"][0]
    assert first["type"] == "chord"
    assert next(n for n in first["notes"] if n["string"] == 6)["pitch_midi"] == low
    assert any(n["fret"] == 10 for event in track["events"] for n in event["notes"])
    assert not any(n["fret"] == 1 for event in track["events"] for n in event["notes"])
    assert any("hammer" in n["techniques"] for e in track["events"] for n in e["notes"])
    assert all(n["left_hand_finger"] is None for e in track["events"] for n in e["notes"])
    assert track["events"][3]["abs_beat"] > track["events"][2]["abs_beat"]


def test_ascii_legacy_encoding_and_empty_score(tmp_path: Path) -> None:
    path = tmp_path / "legacy.txt"
    path.write_bytes("Étude\nAuteur\ne|--0\nB|---\nG|---\nD|---".encode("latin-1"))
    assert ascii_tab.parse(path)["metadata"]["title"] == "Étude"
    path.write_bytes(b"")
    record = ascii_tab.parse(path)
    assert record["metadata"]["title"] == "legacy"
    assert record["tracks"][0]["events"] == []


def test_csv_chord_database_preserves_mutes_finger_labels_and_source(tmp_path: Path) -> None:
    path = tmp_path / "uci_chords.csv"
    path.write_text(
        "name,fret1,fret2,fret3,fret4,fret5,fret6,finger1,finger2,finger3,finger4,finger5,finger6\n"
        "Am,x,0,2,2,1,0,,0,2,3,1,0\nBroken,?,mute,-,,,,wrong,5,,,,\n", encoding="utf-8",
    )

    records = chord_db.parse(path)

    assert len(records) == 2
    diagram = records[0]["tracks"][0]["events"][0]["chord_diagram"]
    assert diagram["frets"] == [None, 0, 2, 2, 1, 0]
    assert diagram["fingers"] == [None, "open", "middle", "ring", "index", "open"]
    assert records[0]["metadata"]["license"] == "open"
    assert records[0]["song_id"] == chord_db.parse(path)[0]["song_id"]
    assert records[1]["tracks"][0]["events"][0]["chord_diagram"]["frets"] == [None] * 6


@pytest.mark.parametrize("container", ["list", "chords"])
def test_json_chord_database_normalizes_diagram_aliases(tmp_path: Path, container: str) -> None:
    path = tmp_path / "chords.json"
    items = ["ignored", {"name": "F", "baseFret": 1, "frets": [1, 1, 2, 3, 3, 1],
                          "fingering": [1, 1, 2, 3, 4, 1], "barres": [{"fret": 1}],
                          "license": "synthetic"},
             {"frets": ["x", "X", -1, "-", "bad", None], "fingers": [None] * 6}]
    path.write_text(json.dumps(items if container == "list" else {"chords": items}))

    records = chord_db.parse(path)

    assert len(records) == 2
    assert records[0]["metadata"]["license"] == "synthetic"
    diagram = records[0]["tracks"][0]["events"][0]["chord_diagram"]
    assert diagram["fingers"] == ["index", "index", "middle", "ring", "pinky", "index"]
    assert diagram["barres"] == [{"fret": 1}]
    assert records[1]["tracks"][0]["events"][0]["chord_diagram"]["frets"] == [None] * 6
    path.write_text('{"unknown": []}')
    assert chord_db.parse(path) == []
    with pytest.raises(ValueError, match="doesn't support"):
        chord_db.parse(tmp_path / "unknown.txt")
