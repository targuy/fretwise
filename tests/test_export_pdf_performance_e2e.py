"""Export complete, parseable PDFs for real guitar notation and performance marks."""

from pathlib import Path

import fitz
import pytest

from fretwise.export.pdf_tab import render_pdf_tab
from fretwise.models import (
    Articulation,
    ChordDiagram,
    Finger,
    FingeringResult,
    FingeringState,
    NoteEvent,
)


def _result(index: int, onset: float, *, fret: int = 5, duration: float = 1) -> FingeringResult:
    return FingeringResult(
        note_id=index,
        note_event=NoteEvent(pitch=64 + fret, onset=onset, duration=duration, tempo=120),
        state=FingeringState(1, fret, Finger.INDEX if fret else Finger.OPEN, max(1, fret)),
        cost=0,
    )


def _body(path: Path) -> str:
    with fitz.open(path) as document:
        assert len(document) >= 2  # instructional legend followed by the music
        return "\n".join(page.get_text() for page in list(document)[1:])


@pytest.mark.parametrize(
    ("value", "kind", "label"),
    [(0.5, "normal", "½"), (1, "normal", "1"), (1.5, "normal", "1½"),
     (2, "normal", "2"), (2, "pre_bend", "(2)"), (1, "pre_bend_release", "(1)")],
)
def test_bend_amount_and_prebend_identity_survive_pdf_export(
    tmp_path: Path, value: float, kind: str, label: str,
) -> None:
    first = _result(0, 0)
    first.note_event.bend_value = value
    first.note_event.bend_type = kind
    path = tmp_path / "bend.pdf"
    render_pdf_tab([first, _result(1, 1)], path, title="Bend study")
    assert label in _body(path)


@pytest.mark.parametrize("kind", ["natural", "pinch", "harp", "artificial"])
def test_harmonics_are_drawn_as_vector_diamonds_with_readable_frets(
    tmp_path: Path, kind: str,
) -> None:
    harmonic = _result(0, 0, fret=12)
    harmonic.note_event.harmonic_type = kind
    path = tmp_path / "harmonic.pdf"
    render_pdf_tab([harmonic], path)
    with fitz.open(path) as document:
        page = document[1]
        assert "12" in page.get_text()
        diamonds = [drawing for drawing in page.get_drawings()
                    if len(drawing["items"]) == 4
                    and all(item[0] == "l" and item[1].x != item[2].x
                            and item[1].y != item[2].y for item in drawing["items"])
                    and drawing["items"][0][1] == drawing["items"][-1][2]]
        assert diamonds


@pytest.mark.parametrize(
    ("slide", "next_fret"),
    [("slide_in_above", 8), ("slide_in_below", 8), ("slide_out_up", 8),
     ("slide_out_down", 8), ("legato", 8), ("shift", 3)],
)
def test_slide_direction_is_exported_as_a_sloped_vector(
    tmp_path: Path, slide: str, next_fret: int,
) -> None:
    source = _result(0, 0)
    source.note_event.slide_type = slide
    path = tmp_path / "slide.pdf"
    render_pdf_tab([source, _result(1, 1, fret=next_fret)], path)
    with fitz.open(path) as document:
        segments = [item for drawing in document[1].get_drawings() for item in drawing["items"]
                    if item[0] == "l"]
        assert any(abs(item[1].x - item[2].x) > 2 and abs(item[1].y - item[2].y) > 1
                   for item in segments)


@pytest.mark.parametrize("articulation", [Articulation.HAMMER_ON, Articulation.PULL_OFF])
def test_legato_labels_keep_hammer_and_pull_distinct(
    tmp_path: Path, articulation: Articulation,
) -> None:
    source = _result(0, 0, fret=5)
    source.note_event.articulation = articulation
    path = tmp_path / "legato.pdf"
    render_pdf_tab([source, _result(1, 1, fret=8)], path)
    words = _body(path).split()
    assert ("H" if articulation == Articulation.HAMMER_ON else "P") in words


def test_performance_marks_and_dotted_rhythm_remain_readable_together(tmp_path: Path) -> None:
    notes = [_result(index, float(index), fret=5 + index) for index in range(4)]
    notes[0].note_event.tapping = True
    notes[0].note_event.accent_strong = True
    notes[0].note_event.let_ring = True
    notes[0].note_event.palm_muted = True
    notes[1].note_event.accent = True
    notes[1].note_event.vibrato_wide = True
    notes[1].note_event.palm_muted = True
    notes[2].note_event.articulation = Articulation.VIBRATO
    notes[3].note_event.muted = True
    path = tmp_path / "performance.pdf"
    render_pdf_tab(
        notes, path, title="Performance marks", instrument="Guitar", mode_label="Reference",
    )
    text = _body(path)
    assert all(mark in text for mark in ("Performance marks", "Guitar", "Reference", "T", ">>",
                                         ">", "l.r.", "P.M.", "x"))


def test_pdf_tab_paginated_song_keeps_sections_tempos_and_final_measure(tmp_path: Path) -> None:
    notes = [_result(index, float((index + 4) * 4), fret=1 + index % 12) for index in range(48)]
    for result in notes[24:]:
        result.note_event.tempo = 90
    diagrams = [ChordDiagram(f"Grip{index:02d}", [0, 2, 2, 1, 0, -1]) for index in range(13)]
    path = tmp_path / "full-study.pdf"
    render_pdf_tab(
        notes, path, title="Paginated study", artist="Composer", instrument="Guitar",
        mode_label="Reference", measures_per_system=1,
        section_markers={5: "Opening", 29: "Slower"}, chord_diagrams=diagrams,
    )
    with fitz.open(path) as document:
        assert len(document) >= 4
        legend = document[0].get_text()
        assert "Grip00" in legend and "Grip11" in legend and "Grip12" not in legend
        body = "\n".join(page.get_text() for page in list(document)[1:])
        assert all(text in body for text in ("Paginated study", "Composer", "Opening", "Slower",
                                             "120", "90", "52"))
        for page in document:
            assert page.rect.width > 500 and page.rect.height > 800
            assert len(page.get_drawings()) > 10


def test_dense_mixed_rhythms_and_gaps_render_beams_and_rests_without_losing_frets(
    tmp_path: Path,
) -> None:
    onsets = [0, 0.25, 0.5, 1, 1.125, 1.25, 2.5, 3.75, 8.0]
    durations = [0.25, 0.25, 0.5, 0.125, 0.125, 0.25, 0.25, 0.125, 1.5]
    results = [_result(index, onset, fret=12 + index, duration=duration)
               for index, (onset, duration) in enumerate(zip(onsets, durations))]
    path = tmp_path / "rhythm.pdf"
    render_pdf_tab(results, path, measures_per_system=2)
    body = _body(path)
    assert all(str(result.state.fret) in body for result in results)
    with fitz.open(path) as document:
        assert any(drawing["fill"] == (0, 0, 0) for drawing in document[1].get_drawings())
