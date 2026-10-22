"""Real GP5 ties retain written notes and never invent missing origins."""

from pathlib import Path

import guitarpro
import pytest
from guitarpro import models

from fretwise.biomechanics import validate_fingering_results
from fretwise.models import Finger, FingeringResult, FingeringState, NoteEvent
from fretwise.parser.base import ParseError
from fretwise.parser.guitarpro_adapter import GuitarProAdapter
from fretwise.performance.hand_performance import build_hand_performance
from fretwise.sustain import required_contact_ends

_NORMAL = models.NoteType.normal
_TIE = models.NoteType.tie
_NoteSpec = tuple[int, int, models.NoteType]


def _beat(
    voice: models.Voice,
    *notes: _NoteSpec,
    value: int = 4,
    dotted: bool = False,
    tuplet: tuple[int, int] = (1, 1),
) -> models.Beat:
    beat = models.Beat(
        voice,
        duration=models.Duration(value, dotted, models.Tuplet(*tuplet)),
        status=models.BeatStatus.normal if notes else models.BeatStatus.rest,
    )
    for string, fret, note_type in notes:
        beat.notes.append(models.Note(beat, value=fret, string=string, type=note_type))
    voice.beats.append(beat)
    return beat


def _write_gp5(tmp_path: Path, song: models.Song) -> Path:
    path = tmp_path / "synthetic-ties.gp5"
    guitarpro.write(song, str(path), version=(5, 1, 0))
    return path


def _results(events: list[NoteEvent]) -> list[FingeringResult]:
    return [
        FingeringResult(
            index,
            event,
            FingeringState(
                event.string_hint or 1,
                event.fret_hint or 0,
                Finger.OPEN if event.fret_hint == 0 else Finger.INDEX,
                max(1, event.fret_hint or 1),
            ),
            0.0,
        )
        for index, event in enumerate(events)
    ]


@pytest.mark.parametrize(
    ("value", "dotted", "tuplet", "duration"),
    [
        pytest.param(4, False, (1, 1), 1.0, id="quarter"),
        pytest.param(4, True, (1, 1), 1.5, id="dotted-quarter"),
        pytest.param(8, False, (3, 2), 1 / 3, id="triplet-eighth"),
        pytest.param(8, True, (3, 2), 0.5, id="dotted-triplet-eighth"),
    ],
)
def test_gp5_tie_emits_continuation_with_own_notated_duration(
    tmp_path: Path,
    value: int,
    dotted: bool,
    tuplet: tuple[int, int],
    duration: float,
) -> None:
    song = models.Song()
    voice = song.tracks[0].measures[0].voices[0]
    _beat(voice, (1, 3, _NORMAL), value=value, dotted=dotted, tuplet=tuplet)
    _beat(voice, (1, 3, _TIE), value=value, dotted=dotted, tuplet=tuplet)

    events = GuitarProAdapter().parse(_write_gp5(tmp_path, song))

    assert len(events) == 2
    assert [event.pitch for event in events] == [67, 67]
    assert [event.onset for event in events] == pytest.approx([0.0, duration])
    assert [event.duration for event in events] == pytest.approx([duration, duration])
    assert [event.is_tie_dest for event in events] == [False, True]
    assert [event.string_hint for event in events] == [1, 1]
    assert [event.fret_hint for event in events] == [3, 3]
    assert [(event.tuplet_actual, event.tuplet_normal) for event in events] == [
        tuplet if tuplet[0] != tuplet[1] else (None, None)
    ] * 2
    assert required_contact_ends(_results(events)) == pytest.approx(
        {0: 2 * duration, 1: 2 * duration}
    )


def test_gp5_tie_chain_crosses_measure_and_protects_complete_sustain(tmp_path: Path) -> None:
    song = models.Song()
    track = song.tracks[0]
    voice = track.measures[0].voices[0]
    origin = _beat(voice, (1, 3, _NORMAL), value=2)
    origin.notes[0].effect.letRing = True
    _beat(voice, (1, 3, _TIE))
    _beat(voice, (1, 3, _TIE))
    header = models.MeasureHeader(number=2, start=5 * models.Duration.quarterTime)
    song.measureHeaders.append(header)
    measure = models.Measure(track, header)
    track.measures.append(measure)
    _beat(measure.voices[0], (1, 3, _TIE), value=2)

    events = GuitarProAdapter().parse(_write_gp5(tmp_path, song))

    assert [event.onset for event in events] == [0.0, 2.0, 3.0, 4.0]
    assert [event.duration for event in events] == [2.0, 1.0, 1.0, 2.0]
    assert [event.measure_index for event in events] == [1, 1, 1, 2]
    assert [event.is_tie_dest for event in events] == [False, True, True, True]
    assert all(event.pitch == 67 for event in events)
    results = _results(events)
    assert required_contact_ends(results) == {0: 6.0, 1: 6.0, 2: 6.0, 3: 6.0}
    assert validate_fingering_results(results).fatal_count == 0
    results[0].let_ring_end = 2.0
    assert any(
        violation.code == "BIO-SUSTAIN-002"
        for violation in validate_fingering_results(results).violations
    )
    document = build_hand_performance(events, results)
    assert document["notes"][0]["soundEndTick"] == 6 * document["ppq"]
    assert [execution["attackKind"] for execution in document["noteExecution"]] == [
        "pick", "continuation", "continuation", "continuation"
    ]


def test_gp5_unison_on_other_string_does_not_extend_its_contact(tmp_path: Path) -> None:
    song = models.Song()
    voice = song.tracks[0].measures[0].voices[0]
    _beat(voice, (1, 0, _NORMAL), (2, 5, _NORMAL))
    _beat(voice, (2, 5, _TIE))

    events = GuitarProAdapter().parse(_write_gp5(tmp_path, song))

    assert [event.pitch for event in events] == [64, 64, 64]
    assert [event.string_hint for event in events] == [1, 2, 2]
    assert [event.is_tie_dest for event in events] == [False, False, True]
    assert required_contact_ends(_results(events)) == {0: 1.0, 1: 2.0, 2: 2.0}


@pytest.mark.parametrize("invalid_origin", ["missing", "other-string", "other-voice", "rest"])
def test_gp5_invalid_tie_refuses_invented_or_discontinuous_origin(
    tmp_path: Path, invalid_origin: str,
) -> None:
    song = models.Song()
    voices = song.tracks[0].measures[0].voices
    voice = voices[0]
    if invalid_origin == "other-string":
        _beat(voice, (2, 5, _NORMAL))  # Same pitch as string 1, open.
    elif invalid_origin == "other-voice":
        _beat(voice, (1, 0, _NORMAL))
        voice = voices[1]
        _beat(voice)
    elif invalid_origin == "rest":
        _beat(voice, (1, 0, _NORMAL))
        _beat(voice)
    _beat(voice, (1, 0, _TIE))
    path = _write_gp5(tmp_path, song)

    with pytest.raises(ParseError, match="Invalid tied continuation.*no contiguous"):
        GuitarProAdapter().parse(path)
