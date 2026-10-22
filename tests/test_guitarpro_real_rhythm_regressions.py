"""Read real GP5 durations without relying on attributes invented by mocks."""

from pathlib import Path

import guitarpro
import pytest
from guitarpro import models

from fretwise.models import Articulation
from fretwise.parser.guitarpro_adapter import GuitarProAdapter


@pytest.mark.parametrize(
    ("value", "dotted", "enters", "times", "expected"),
    [
        pytest.param(4, False, 1, 1, 1.0, id="quarter"),
        pytest.param(4, True, 1, 1, 1.5, id="dotted-quarter"),
        pytest.param(8, False, 3, 2, 1 / 3, id="triplet-eighth"),
        pytest.param(8, True, 3, 2, 0.5, id="dotted-triplet-eighth"),
        pytest.param(16, False, 5, 4, 0.2, id="quintuplet-sixteenth"),
    ],
)
def test_real_gp5_preserves_duration_tuplet_and_next_measure_grid(
    tmp_path: Path,
    value: int,
    dotted: bool,
    enters: int,
    times: int,
    expected: float,
) -> None:
    song = models.Song(tempo=96)
    track = song.tracks[0]
    track.name = "Synthetic rhythm"
    track.channel.instrument = 24
    first_voice = track.measures[0].voices[0]
    duration = models.Duration(value, dotted, models.Tuplet(enters, times))
    first = models.Beat(first_voice, duration=duration, status=models.BeatStatus.normal)
    first.notes.append(models.Note(first, value=3, string=1, type=models.NoteType.normal))
    following = models.Beat(first_voice, status=models.BeatStatus.normal)
    following.notes.append(
        models.Note(following, value=5, string=1, type=models.NoteType.normal)
    )
    first_voice.beats.extend([first, following])

    header = models.MeasureHeader(number=2, start=5 * models.Duration.quarterTime)
    song.measureHeaders.append(header)
    second_measure = models.Measure(track, header)
    track.measures.append(second_measure)
    second_voice = second_measure.voices[0]
    second = models.Beat(second_voice, status=models.BeatStatus.normal)
    second.notes.append(models.Note(second, value=7, string=1, type=models.NoteType.normal))
    second_voice.beats.append(second)
    path = tmp_path / "synthetic-rhythm.gp5"
    guitarpro.write(song, str(path), version=(5, 1, 0))

    adapter = GuitarProAdapter()
    events = adapter.parse(path)

    assert len(events) == 3
    assert [event.pitch for event in events] == [67, 69, 71]
    assert [event.onset for event in events] == pytest.approx([0.0, expected, 4.0])
    assert [event.duration for event in events] == pytest.approx([expected, 1.0, 1.0])
    assert [event.measure_index for event in events] == [1, 1, 2]
    assert [event.tempo for event in events] == [96.0] * 3
    assert all(event.articulation is Articulation.NORMAL for event in events)
    assert (events[0].tuplet_actual, events[0].tuplet_normal) == (
        (enters, times) if enters != times else (None, None)
    )
    assert all(event.tuplet_actual is None for event in events[1:])
    assert adapter.measure_time_signatures == {1: (4, 4), 2: (4, 4)}
    assert adapter.track_name == "Synthetic rhythm"
