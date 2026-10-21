"""Training-schema normalization, musical bridges and local export contracts."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest

from fretwise.dataset.converters import unified_to_fingered as converter
from fretwise.dataset.data_schema import caged_patterns as caged
from fretwise.dataset.data_schema import schema, unify
from fretwise.dataset.exporters import dadagp_tokens, fretwise, jsonl, parquet
from fretwise.dataset.features.chord_features import extract_chord_features, extract_flat_features
from fretwise.models import Articulation, Dynamic


def _record() -> dict:
    return {
        "song_id": "sha1:synthetic",
        "metadata": {"title": "Étude", "artist": "Local", "source_format": "gp7",
                     "source_file": "local.gp", "tempo_bpm": 90, "time_signature": "6/8"},
        "tracks": [{"track_id": 3, "name": "Guitar", "instrument": "guitar",
                    "string_count": 6, "tuning": ["E2", "A2", "D3", "G3", "B3", "E4"],
                    "capo": 2, "events": [
            {"measure": 1, "abs_beat": 0, "duration_beats": .5, "type": "chord",
             "tempo_bpm": 90, "voice": 1, "chord_symbol": "Em", "notes": [
                 {"pitch_midi": 64, "string": 1, "fret": 0, "left_hand_finger": "open",
                  "right_hand_finger": "p", "techniques": [], "velocity": 30},
                 {"pitch_midi": 60, "string": 2, "fret": 1, "left_hand_finger": "index",
                  "techniques": ["hammer_on", "let_ring"], "velocity": 120},
             ]},
            {"measure": 1, "abs_beat": .5, "duration_beats": .5, "type": "rest", "notes": []},
            {"measure": 2, "abs_beat": 3, "duration_beats": 1, "type": "note", "notes": [
                {"pitch_midi": 67, "string": 1, "fret": 3, "left_hand_finger": "ring",
                 "techniques": ["slide"], "velocity": 80, "tied_to_previous": False},
            ]},
        ]}],
    }


def test_unification_cleans_unknown_fingers_sorts_and_counts_annotation_coverage() -> None:
    record = _record()
    track = record["tracks"][0]
    track["events"].reverse()
    track["events"][0]["notes"][0].update(
        left_hand_finger="not a finger", right_hand_finger="unknown", techniques="slide"
    )
    result = unify.unify(record, ingest_ts="2026-01-01T00:00:00Z")
    assert result is record
    assert [event["abs_beat"] for event in track["events"]] == [0, .5, 3]
    last = track["events"][-1]["notes"][0]
    assert last["left_hand_finger"] is None and last["right_hand_finger"] is None
    assert last["techniques"] == []
    assert result["metadata"]["ingest_timestamp"] == "2026-01-01T00:00:00Z"
    stats = unify.stats([result])
    counts = tuple(stats[key] for key in ("n_songs", "n_tracks", "n_events", "n_notes"))
    assert counts == (1, 1, 3, 3)
    assert stats["pct_lh_annotated"] == 66.67 and stats["pct_rh_annotated"] == 33.33
    assert stats["by_source_format"] == {"gp7": 1}


def test_unify_many_flattens_chord_collections_and_uses_shared_ingest_date() -> None:
    records = list(unify.unify_many([None, [{}, {"tracks": [{}]}], {}]))
    assert len(records) == 3
    assert len({record["metadata"]["ingest_timestamp"] for record in records}) == 1
    assert records[0]["metadata"]["title"] == "untitled"
    assert records[1]["tracks"][0]["string_count"] == 6
    assert unify.stats([])["pct_lh_annotated"] == 0


def test_fretwise_bridge_retains_chords_time_hints_voice_and_articulation(tmp_path: Path) -> None:
    record = _record()
    notes = fretwise.unified_to_noteevents(record)[3]
    assert [(n.pitch, n.onset, n.duration) for n in notes] == [(64, 0, .5), (60, 0, .5), (67, 3, 1)]
    assert notes[1].articulation == Articulation.HAMMER_ON
    assert notes[1].let_ring and (notes[1].string_hint, notes[1].fret_hint) == (2, 1)
    assert notes[1].voice_hint == 1 and notes[1].measure_index == 1
    assert notes[0].dynamic == Dynamic.PP and notes[1].dynamic == Dynamic.FF
    path = tmp_path / "records.jsonl"
    assert jsonl.export([record], path) == 1
    with path.open("a", encoding="utf-8") as stream:
        stream.write("\nnot json\n")
    output = tmp_path / "converted"
    assert fretwise.process_jsonl(path, output) == 1
    payload = json.loads((output / "sha1_synthetic_track3.json").read_text(encoding="utf-8"))
    assert payload["metadata"]["title"] == "Étude"
    assert payload["events"][1]["pitch"] == 60
    assert payload["events"][1]["let_ring"] is True


@pytest.mark.parametrize("velocity,dynamic", [(None, Dynamic.MF), (31, Dynamic.PP),
    (32, Dynamic.P), (54, Dynamic.MP), (75, Dynamic.MF), (96, Dynamic.F), (112, Dynamic.FF)])
def test_fretwise_bridge_velocity_thresholds_are_musical_dynamics(
    velocity: int | None, dynamic: Dynamic,
) -> None:
    record = _record()
    record["tracks"][0]["events"][0]["notes"][0]["velocity"] = velocity
    assert fretwise.unified_to_noteevents(record)[3][0].dynamic == dynamic


def test_note_sequence_bridge_skips_ties_and_unknown_positions_without_fabrication() -> None:
    record = _record()
    extra = deepcopy(record["tracks"][0]["events"][-1])
    extra["notes"] = [{"string": None, "fret": None, "pitch_midi": 100},
                      {"string": 1, "fret": 3, "pitch_midi": 67, "tied_to_previous": True}]
    record["tracks"][0]["events"].append(extra)
    record["tracks"].append({"instrument": "bass", "events": []})
    record["tracks"].append({"is_drum": True, "events": []})
    sequences = converter.unified_record_to_sequences(record)
    assert len(sequences) == 1
    sequence = sequences[0]
    assert sequence.tempo == 90 and sequence.tuning == [64, 59, 55, 50, 45, 40]
    assert len(sequence.notes) == 3
    assert sequence.notes[1].finger == schema.Finger.INDEX
    assert sequence.notes[1].technique == schema.Technique.HAMMER_ON
    assert sequence.fingering_coverage == 1.0
    assert sequence.to_transitions()[0]["fret_delta"] == 1
    assert converter.unified_note_to_fingered({}) is None


def test_chord_diagram_bridge_handles_barres_mutes_and_serialization(tmp_path: Path) -> None:
    record = _record()
    record["tracks"][0]["events"][0]["chord_diagram"] = {
        "name": "F", "base_fret": 1, "frets": [1, 1, 2, 3, 3, 1],
        "fingers": ["index", 1, 2, 3, 4, "index"], "barres": [{"fret": 1}],
    }
    chord = converter.extract_chords_from_record(record)[0]
    assert chord.name == "F" and chord.is_barre and chord.source == "local.gp"
    assert chord.fingers == [schema.Finger.INDEX, schema.Finger.INDEX, schema.Finger.MIDDLE,
                             schema.Finger.RING, schema.Finger.PINKY, schema.Finger.INDEX]
    schema.save_chords([chord], str(tmp_path / "chords.json"))
    assert json.loads((tmp_path / "chords.json").read_text())[0]["fingers"] == [1, 1, 2, 3, 4, 1]
    sequences = converter.unified_record_to_sequences(record)
    schema.save_sequences(sequences, str(tmp_path / "sequences.json"))
    assert json.loads((tmp_path / "sequences.json").read_text())[0]["fingering_coverage"] == 1
    assert converter.unified_chord_diagram_to_fingered({}) is None
    muted = converter.unified_chord_diagram_to_fingered(
        {"frets": ["x", "X", -1, 0], "fingers": [None, 0, 99, None]}, chord_name="Muted"
    )
    assert muted is not None and muted.strings == [None, None, None, 0, None, None]


def test_dadagp_export_preserves_phrase_boundaries_gaps_and_builds_stable_vocabulary(
    tmp_path: Path,
) -> None:
    record = _record()
    record["tracks"].append({"is_drum": True, "events": []})
    token_path = tmp_path / "tokens.txt"
    assert dadagp_tokens.export([record, record], token_path) == 2
    tokens = dadagp_tokens.tokenize(record)
    assert tokens[:5] == ["song_start", "artist:Local", "tempo:90", "ts:6:8", "src:gp7"]
    assert "note:s1:f0" in tokens
    assert "note:s2:f1:lh:index:nfx:hammer_on" in tokens
    assert "chord:Em" in tokens and "rest" in tokens and "wait:960" in tokens
    assert tokens.count("track_end") == 1 and tokens[-1] == "song_end"
    vocabulary = dadagp_tokens.build_vocab([token_path])
    assert vocabulary["song_start"] == 0 and list(vocabulary) == list(dict.fromkeys(tokens))
    fallback = {"tracks": [{"events": [{"measure": 1, "abs_beat": 0, "duration_beats": 1,
                                        "notes": [{"pitch_midi": 72}]}]}]}
    assert "note:p72" in dadagp_tokens.tokenize(fallback)


def test_parquet_rows_keep_silent_events_and_chord_notes_separate() -> None:
    rows = list(parquet._flatten([_record()]))
    assert len(rows) == 4
    assert [row["pitch_midi"] for row in rows] == [64, 60, None, 67]
    assert rows[2]["event_type"] == "rest" and rows[2]["duration_beats"] == .5
    assert rows[1]["left_hand_finger"] == "index"
    assert all(row["track_id"] == 3 and row["title"] == "Étude" for row in rows)


def test_chord_features_measure_only_fretted_reach_and_sounding_string_gaps() -> None:
    chord = {"strings": [None, 3, None, 2, 0, 0], "fingers": [None, 3, None, 2, 0, 0]}
    features = extract_chord_features(chord)
    assert features["chord_features"]["fret_span"] == 1  # Open strings don't widen reach.
    assert features["chord_features"]["num_muted"] == 2
    assert features["inter_note_features"]["fret_gaps"] == [1, 2, 0]
    flat = extract_flat_features(chord)
    assert flat["s6_is_muted"] == 1 and flat["s1_is_open"] == 1
    assert flat["s5_relative_fret"] == 1 and flat["finger_density"] == 1
    silent = extract_flat_features({"strings": [None] * 6, "fingers": []})
    assert silent["num_notes"] == 0 and silent["finger_density"] == 0


def test_generated_caged_corpus_has_transposition_and_scale_pitch_invariants() -> None:
    patterns, sequences = caged.generate_full_dataset()
    assert len(patterns) >= 300 and len(patterns) == len(sequences)
    for pattern, sequence in zip(patterns, sequences, strict=True):
        root = caged.STANDARD_TUNING[pattern.root_string - 1] + pattern.root_fret
        assert all((note.midi_pitch - root) % 12 in caged.SCALE_INTERVALS[pattern.scale_type]
                   for note in sequence.notes)
        assert all(0 <= note.fret <= 24 and 1 <= note.finger <= 4 for note in sequence.notes)
        assert [note.midi_pitch for note in sequence.notes] == sorted(
            note.midi_pitch for note in sequence.notes
        )
        assert sequence.source_type == "synthetic" and sequence.fingering_coverage == 1
    assert caged.generate_all_transpositions(patterns[:1], [-100, 100]) == []
