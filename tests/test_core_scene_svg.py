"""Tests for RenderScene builder, SVG backend, and core pipeline."""

from __future__ import annotations

from pathlib import Path

import pytest

import fretwise.core.scene.builders as scene_builders
from fretwise.core import run_core_pipeline_from_raw
from fretwise.core.backends import render_scene_to_svg
from fretwise.core.canonical import (
    KeySignature,
    Measure,
    RestEvent,
    Score,
    Staff,
    StaffGroup,
    TempoMark,
    TimeSignature,
    Track,
    Voice,
    completed_to_canonical_score,
)
from fretwise.core.canonical import (
    NoteEvent as CanonicalNoteEvent,
)
from fretwise.core.graphics import RepresentationMode
from fretwise.core.ingest import legacy_parse_to_raw_score
from fretwise.core.scene import (
    DocumentScene,
    LayerGroup,
    PageScene,
    RenderScene,
    StaffScene,
    SystemScene,
    canonical_to_render_scene,
)
from fretwise.core.scene.render_helpers import safe_float, safe_int, safe_integer, string_set
from fretwise.models import Articulation, Dynamic, NoteEvent


def _note(
    *,
    pitch: int,
    onset: float,
    duration: float = 1.0,
    articulation: Articulation = Articulation.NORMAL,
    voice_hint: int = 0,
    string_hint: int | None = None,
    fret_hint: int | None = None,
    let_ring: bool = False,
    palm_muted: bool = False,
    strum_direction: str | None = None,
    note_step: str | None = None,
    note_accidental: str | None = None,
    note_octave: int | None = None,
    is_tie_dest: bool = False,
    tuplet_actual: int | None = None,
    tuplet_normal: int | None = None,
) -> NoteEvent:
    return NoteEvent(
        pitch=pitch,
        onset=onset,
        duration=duration,
        tempo=120.0,
        articulation=articulation,
        dynamic=Dynamic.MF,
        voice_hint=voice_hint,
        string_hint=string_hint,
        fret_hint=fret_hint,
        let_ring=let_ring,
        palm_muted=palm_muted,
        strum_direction=strum_direction,
        note_step=note_step,
        note_accidental=note_accidental,
        note_octave=note_octave,
        is_tie_dest=is_tie_dest,
        tuplet_actual=tuplet_actual,
        tuplet_normal=tuplet_normal,
    )


def test_canonical_to_render_scene_builds_tab_lines_and_note_text() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, string_hint=1, fret_hint=0)],
    )
    completed_score = run_core_pipeline_from_raw(raw_score).completed_score
    canonical_score = completed_to_canonical_score(completed_score)
    scene = canonical_to_render_scene(canonical_score)

    assert scene.document_scene.pages
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    assert len(staff.layer_groups) == 2
    assert staff.layer_groups[0].recipe_instances[0].recipe_id == "tab_lines"
    assert any(text.metadata.get("kind") == "note" for text in staff.layer_groups[1].text_instances)


def test_canonical_to_render_scene_renders_all_systems_for_long_score() -> None:
    events = [
        _note(
            pitch=64 + (measure_idx % 5),
            onset=float(measure_idx * 4),
            string_hint=1,
            fret_hint=measure_idx % 7,
        )
        for measure_idx in range(20)
    ]
    raw_score = legacy_parse_to_raw_score(
        Path("long-song.gp"),
        source_format="gpif",
        events=events,
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    page = result.render_scene.document_scene.pages[0]
    assert len(page.systems) >= 2

    ys = [system.y for system in page.systems]
    assert ys == sorted(ys)

    measure_labels = 0
    for system in page.systems:
        staff = system.staves[0]
        measure_labels += sum(
            1 for text in staff.layer_groups[1].text_instances
            if text.metadata.get("kind") == "measure_number"
        )
    assert measure_labels == len(events)


def test_render_scene_to_svg_outputs_svg_document() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, string_hint=1, fret_hint=0)],
    )
    result = run_core_pipeline_from_raw(raw_score)
    svg = render_scene_to_svg(result.render_scene)

    assert svg.startswith('<svg xmlns="http://www.w3.org/2000/svg"')
    assert "<line " in svg
    assert "<text " in svg
    assert "song" in svg


def test_canonical_to_render_scene_standard_tablature_has_both_planes() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, string_hint=1, fret_hint=0)],
    )
    completed_score = run_core_pipeline_from_raw(raw_score).completed_score
    canonical_score = completed_to_canonical_score(completed_score)
    scene = canonical_to_render_scene(canonical_score, mode=RepresentationMode.STANDARD_TAB.value)

    staff = scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for r in staff.layer_groups[0].recipe_instances]
    assert "staff_lines" in recipe_ids
    assert "tab_lines" in recipe_ids
    assert any(g.glyph_id == "notehead" for g in staff.layer_groups[1].glyph_instances)
    assert any(t.metadata.get("kind") == "note" for t in staff.layer_groups[1].text_instances)
    staff_glyph_ids = {g.glyph_id for g in staff.layer_groups[0].glyph_instances}
    assert "clef" in staff_glyph_ids
    assert "time_signature" in staff_glyph_ids


def test_svg_tab_note_text_exposes_core_overlay_metadata() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=0.5, string_hint=2, fret_hint=5)],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    svg = render_scene_to_svg(result.render_scene)

    assert 'class="fw-tab-note"' in svg
    assert 'data-tab-string="2"' in svg
    assert 'data-onset="0.000000"' in svg


def test_canonical_to_render_scene_standard_contains_stems_and_beams() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=0.5, string_hint=1, fret_hint=0),
            _note(pitch=66, onset=0.5, duration=0.5, string_hint=1, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for r in staff.layer_groups[1].recipe_instances]
    svg = render_scene_to_svg(result.render_scene)

    assert "stem_line" in recipe_ids
    assert "beam_group" in recipe_ids
    assert "<polygon " in svg


def test_canonical_to_render_scene_standard_contains_secondary_beam_for_mixed_group() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=0.5, string_hint=1, fret_hint=0),
            _note(pitch=66, onset=0.5, duration=0.25, string_hint=1, fret_hint=2),
            _note(pitch=67, onset=0.75, duration=0.25, string_hint=1, fret_hint=3),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    beam_recipes = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "beam_group"
    ]
    levels = {int(recipe.params.get("level", 1)) for recipe in beam_recipes}
    svg = render_scene_to_svg(result.render_scene)

    assert 1 in levels
    assert 2 in levels
    assert svg.count("<polygon ") >= 2


def test_canonical_to_render_scene_standard_draws_isolated_middle_secondary_beamlets() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=64,
                onset=0.0,
                duration=1.0 / 3.0,
                string_hint=1,
                fret_hint=0,
                tuplet_actual=3,
                tuplet_normal=2,
            ),
            _note(
                pitch=66,
                onset=1.0 / 3.0,
                duration=1.0 / 6.0,
                string_hint=1,
                fret_hint=2,
                tuplet_actual=3,
                tuplet_normal=2,
            ),
            _note(
                pitch=67,
                onset=0.5,
                duration=1.0 / 3.0,
                string_hint=1,
                fret_hint=3,
                tuplet_actual=3,
                tuplet_normal=2,
            ),
            _note(
                pitch=69,
                onset=5.0 / 6.0,
                duration=1.0 / 6.0,
                string_hint=1,
                fret_hint=5,
                tuplet_actual=3,
                tuplet_normal=2,
            ),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    secondary = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "beam_group" and int(recipe.params.get("level", 1)) == 2
    ]

    assert len(secondary) >= 2
    assert all(float(recipe.params["x1"]) > float(recipe.params["x0"]) for recipe in secondary)


def test_canonical_to_render_scene_beams_clear_chord_noteheads_in_standard_planes() -> None:
    for mode in (RepresentationMode.STANDARD, RepresentationMode.STANDARD_TAB):
        for chord_pitches in ([28, 40, 52], [52, 64, 76]):
            events = [
                _note(pitch=pitch, onset=onset, duration=0.5, string_hint=1, fret_hint=0)
                for onset in (0.0, 0.5)
                for pitch in chord_pitches
            ]
            raw_score = legacy_parse_to_raw_score(
                Path("beam-clearance.gp"),
                source_format="gpif",
                events=events,
                beats_per_measure=4.0,
            )
            result = run_core_pipeline_from_raw(raw_score, representation_mode=mode)
            staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
            notes_layer = staff.layer_groups[1]
            noteheads = [
                glyph
                for glyph in notes_layer.glyph_instances
                if glyph.glyph_id == "notehead"
            ]
            stems = [
                recipe for recipe in notes_layer.recipe_instances if recipe.recipe_id == "stem_line"
            ]
            beam = next(
                recipe
                for recipe in notes_layer.recipe_instances
                if recipe.recipe_id == "beam_group" and int(recipe.params.get("level", 1)) == 1
            )

            heads_by_onset: dict[float, list[float]] = {}
            for notehead in noteheads:
                onset = round(float(notehead.metadata.get("onset", 0.0)), 6)
                heads_by_onset.setdefault(onset, []).append(notehead.y)
            staff_spacing = float(noteheads[0].metadata.get("staff_spacing", 10.0))
            beam_direction = str(beam.params.get("direction", "up"))
            beam_thickness = float(beam.params.get("thickness", 2.5))

            for stem in stems:
                onset = round(float(stem.metadata.get("onset", 0.0)), 6)
                stem_x = float(stem.params.get("x", 0.0))
                beam_y = scene_builders._beam_y_at_x(
                    stem_x,
                    x0=float(beam.params.get("x0", 0.0)),
                    x1=float(beam.params.get("x1", 0.0)),
                    y0=float(beam.params.get("y0", 0.0)),
                    y1=float(beam.params.get("y1", 0.0)),
                )
                note_ys = heads_by_onset[onset]
                if beam_direction == "up":
                    closest_beam_edge = beam_y + beam_thickness
                    assert min(note_ys) - closest_beam_edge >= staff_spacing - 0.1
                else:
                    closest_beam_edge = beam_y - beam_thickness
                    assert closest_beam_edge - max(note_ys) >= staff_spacing - 0.1


def test_canonical_to_render_scene_standard_uses_voice_aware_stem_direction() -> None:
    # Polyphonic measures keep Voice 0 up / Voice 1 down regardless of pitch.
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=1.0, voice_hint=0, string_hint=2, fret_hint=5),
            _note(pitch=52, onset=0.0, duration=1.0, voice_hint=1, string_hint=5, fret_hint=3),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    stem_recipes = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "stem_line"
    ]
    directions = {str(recipe.metadata.get("direction", "up")) for recipe in stem_recipes}

    assert "up" in directions
    assert "down" in directions


def test_canonical_to_render_scene_standard_sets_stem_direction_from_pitch_height() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("stem-pitch-height.gp"),
        source_format="gpif",
        events=[
            _note(pitch=79, onset=0.0, duration=1.0, voice_hint=0, string_hint=1, fret_hint=15),
            _note(pitch=57, onset=1.0, duration=1.0, voice_hint=0, string_hint=6, fret_hint=0),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    stem_recipes = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "stem_line"
    ]
    directions = {str(recipe.metadata.get("direction", "up")) for recipe in stem_recipes}

    assert "up" in directions
    assert "down" in directions


def test_canonical_to_render_scene_standard_two_voices_force_outward_stems() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("stem-two-voices.gp"),
        source_format="gpif",
        events=[
            _note(pitch=79, onset=0.0, duration=1.0, voice_hint=0, string_hint=1, fret_hint=15),
            _note(pitch=55, onset=0.0, duration=1.0, voice_hint=1, string_hint=5, fret_hint=3),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    same_onset_stems = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "stem_line" and abs(float(recipe.metadata.get("onset", 1.0))) < 1e-6
    ]
    directions = {str(recipe.metadata.get("direction", "up")) for recipe in same_onset_stems}

    assert directions == {"up", "down"}


def test_canonical_to_render_scene_standard_uses_constant_unbeamed_stem_length() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("stem-constant-length.gp"),
        source_format="gpif",
        events=[
            _note(pitch=79, onset=0.0, duration=1.0, voice_hint=0, string_hint=1, fret_hint=15),
            _note(pitch=57, onset=1.0, duration=1.0, voice_hint=0, string_hint=6, fret_hint=0),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    staff_lines = next(
        recipe
        for recipe in staff.layer_groups[0].recipe_instances
        if recipe.recipe_id == "staff_lines"
    )
    expected_length = float(staff_lines.params.get("spacing", 8.0)) * 3.5
    stems = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "stem_line"
    ]
    lengths = [
        abs(float(stem.params.get("y1", 0.0)) - float(stem.params.get("y0", 0.0)))
        for stem in stems
    ]

    assert len(lengths) >= 2
    for stem in stems:
        y0 = float(stem.params.get("y0", 0.0))
        y1 = float(stem.params.get("y1", 0.0))
        length = abs(y1 - y0)
        assert length == pytest.approx(expected_length)


def test_canonical_to_render_scene_standard_contains_flag_for_unbeamed_note() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=0.5, string_hint=1, fret_hint=0)],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for r in staff.layer_groups[1].recipe_instances]
    svg = render_scene_to_svg(result.render_scene)

    assert "flag_stack" in recipe_ids
    assert svg.count("<path ") >= 1


@pytest.mark.parametrize("with_bass", [False, True])
@pytest.mark.parametrize("with_chord", [False, True])
def test_arpeggio_keeps_four_eighth_beams_over_sustained_bass(
    with_bass: bool, with_chord: bool,
) -> None:
    """Sparse bass attacks must not fragment either half-bar melody group."""
    pitches = [57, 60, 64, 69, 71, 64, 60, 71, 72, 64, 60, 72, 66, 62, 57, 66]
    notes = [
        _note(pitch=pitch, onset=index * 0.5, duration=0.5, voice_hint=0, string_hint=1)
        for index, pitch in enumerate(pitches)
    ]
    if with_bass:
        notes.extend(
            _note(pitch=pitch, onset=onset, duration=2.0, voice_hint=1, string_hint=4)
            for onset, pitch in [(2.0, 56), (4.0, 55), (6.0, 54)]
        )
    if with_chord:
        notes.append(_note(pitch=64, onset=2.0, duration=0.5, voice_hint=0, string_hint=2))
    raw = legacy_parse_to_raw_score(
        Path("polyphonic-arpeggio.gp"), source_format="gpif", events=notes
    )
    result = run_core_pipeline_from_raw(
        raw, representation_mode=RepresentationMode.STANDARD_TAB, page_width=1800,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipes = staff.layer_groups[1].recipe_instances
    stems = [r for r in recipes if r.recipe_id == "stem_line"]
    beams = [r for r in recipes if r.recipe_id == "beam_group" and r.params["level"] == 1]
    assert len(beams) == 4
    assert not [r for r in recipes if r.recipe_id == "flag_stack"]
    for index, beam in enumerate(beams):
        onsets = [
            stem.metadata["onset"] for stem in stems
            if stem.metadata["voice_number"] == beam.metadata["voice_number"]
            and beam.params["x0"] - 1e-6 <= stem.params["x"] <= beam.params["x1"] + 1e-6
        ]
        assert onsets == [index * 2 + offset * 0.5 for offset in range(4)]
    if with_bass:
        assert all(stem.metadata["direction"] == "up" for stem in stems
                   if stem.metadata["voice_number"] == 0)
        assert all(stem.metadata["direction"] == "down" for stem in stems
                   if stem.metadata["voice_number"] == 1)
    spacing = next(r.params["spacing"] for r in staff.layer_groups[0].recipe_instances
                   if r.recipe_id == "staff_lines")
    assert all(abs(stem.params["y1"] - stem.params["y0"]) >= 3.5 * spacing - 1e-6
               for stem in stems)


@pytest.mark.parametrize("pitch", [71, 72])
def test_high_polyphonic_note_keeps_full_stem_across_staff_boundary(pitch: int) -> None:
    raw = legacy_parse_to_raw_score(
        Path("high-polyphonic-note.gp"), source_format="gpif",
        events=[
            _note(pitch=pitch, onset=0.0, duration=0.5, voice_hint=0, string_hint=1),
            _note(pitch=55, onset=0.0, duration=2.0, voice_hint=1, string_hint=4),
        ],
    )
    result = run_core_pipeline_from_raw(raw, representation_mode=RepresentationMode.STANDARD_TAB)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    spacing = next(r.params["spacing"] for r in staff.layer_groups[0].recipe_instances
                   if r.recipe_id == "staff_lines")
    stem = next(r for r in staff.layer_groups[1].recipe_instances
                if r.recipe_id == "stem_line" and r.metadata["voice_number"] == 0)
    assert stem.metadata["direction"] == "up"
    assert stem.params["y0"] - stem.params["y1"] == pytest.approx(3.5 * spacing)


def test_same_direction_voices_keep_independent_stems_and_beams() -> None:
    layer = LayerGroup(layer_id="independent-voices")
    scene_builders._append_standard_rhythm(
        layer, measure_number=1, beats_per_measure=4,
        events=[
            (100.0, 0.0, 0.5, 60.0, "down", 1),
            (120.0, 0.5, 0.5, 65.0, "down", 1),
            (100.0, 0.0, 1.0, 90.0, "down", 2),
        ],
        stem_top_y=20.0, stem_bottom_y=100.0, staff_spacing=8.0, stem_offset=3.3,
    )
    stems = [r for r in layer.recipe_instances if r.recipe_id == "stem_line"]
    assert len(stems) == 3
    assert [(r.metadata["voice_number"], r.metadata["duration"]) for r in stems] == [
        (1, 0.5), (1, 0.5), (2, 1.0),
    ]
    beams = [r for r in layer.recipe_instances if r.recipe_id == "beam_group"]
    assert len(beams) == 1
    assert beams[0].metadata["voice_number"] == 1


def test_polyphonic_annotations_clear_full_beams_and_stay_inside_page() -> None:
    notes = [
        _note(pitch=pitch, onset=index * 0.5, duration=0.5, voice_hint=0,
              string_hint=1, let_ring=True)
        for index, pitch in enumerate([71, 64, 60, 71, 72, 64, 60, 72])
    ]
    notes.extend([
        _note(pitch=56, onset=0.0, duration=2.0, voice_hint=1, string_hint=4),
        _note(pitch=55, onset=2.0, duration=2.0, voice_hint=1, string_hint=4),
    ])
    raw = legacy_parse_to_raw_score(
        Path("polyphonic-annotations.gp"), source_format="gpif", events=notes,
        chord_markers={"0.0": "E/G#", "2.0": "C/G"},
    )
    result = run_core_pipeline_from_raw(raw, representation_mode=RepresentationMode.STANDARD_TAB)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    layer = staff.layer_groups[1]
    beams = [r for r in layer.recipe_instances if r.recipe_id == "beam_group"]
    rings = [r for r in layer.recipe_instances if r.recipe_id == "let_ring_line"]
    labels = [t for t in layer.text_instances if t.metadata.get("kind") == "chord_name"]
    assert len(beams) == 2
    assert rings
    assert len(labels) == 2
    beam_top = min(min(r.params["y0"], r.params["y1"]) for r in beams)
    assert all(r.params["y"] < beam_top - 5.0 for r in rings)
    assert all(t.y < min(r.params["y"] for r in rings) - 10.0 for t in labels)
    assert min(t.y - t.font_size for t in labels) >= 40.0


def test_low_bass_gets_full_stem_by_moving_tab_staff_down() -> None:
    raw = legacy_parse_to_raw_score(
        Path("low-bass-clearance.gp"), source_format="gpif",
        events=[
            _note(pitch=71, onset=0.0, duration=2.0, voice_hint=0, string_hint=1),
            _note(pitch=45, onset=0.0, duration=2.0, voice_hint=1, string_hint=6),
        ],
    )
    result = run_core_pipeline_from_raw(raw, representation_mode=RepresentationMode.STANDARD_TAB)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    staff_lines = next(r for r in staff.layer_groups[0].recipe_instances
                       if r.recipe_id == "staff_lines")
    tab_lines = next(r for r in staff.layer_groups[0].recipe_instances
                     if r.recipe_id == "tab_lines")
    stem = next(r for r in staff.layer_groups[1].recipe_instances
                if r.recipe_id == "stem_line" and r.metadata["voice_number"] == 1)
    assert stem.params["y1"] - stem.params["y0"] == pytest.approx(
        3.5 * staff_lines.params["spacing"]
    )
    assert tab_lines.params["y"] >= stem.params["y1"] + 4.0


def test_web_measure_regions_follow_expanded_polyphonic_systems() -> None:
    from fretwise.web.app import _extract_measure_regions

    notes = [
        _note(pitch=pitch, onset=onset, duration=2.0, voice_hint=voice, string_hint=string)
        for onset in range(0, 32, 4)
        for pitch, voice, string in [(72, 0, 1), (45, 1, 6)]
    ]
    raw = legacy_parse_to_raw_score(
        Path("expanded-cursor-regions.gp"), source_format="gpif", events=notes,
        chord_markers={str(float(onset)): "C/G" for onset in range(0, 32, 4)},
    )
    result = run_core_pipeline_from_raw(
        raw, representation_mode=RepresentationMode.STANDARD_TAB, page_width=260,
    )
    regions = _extract_measure_regions(result.render_scene, result.canonical_score, page_width=260)
    systems = result.render_scene.document_scene.pages[0].systems
    assert len(regions) == 8
    assert len(systems) >= 2
    previous_bottom = 0.0
    for system in systems:
        staff = system.staves[0]
        bars = [r for layer in staff.layer_groups for r in layer.recipe_instances
                if r.recipe_id == "barline"]
        top = min(r.params["y0"] for r in bars)
        bottom = max(r.params["y1"] for r in bars)
        system_regions = [region for region in regions if region["y0"] == top]
        assert system_regions
        assert all(region["y1"] == bottom for region in system_regions)
        head = next(g for g in staff.layer_groups[1].glyph_instances if g.glyph_id == "notehead")
        assert system_regions[0]["columns"][0]["x"] == pytest.approx(head.x)
        assert top > 76.0
        assert top > previous_bottom
        previous_bottom = bottom


def test_canonical_to_render_scene_standard_contains_tie_and_slur_arcs() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=64,
                onset=0.0,
                duration=0.5,
                articulation=Articulation.LEGATO,
                string_hint=1,
                fret_hint=0,
            ),
            _note(pitch=66, onset=0.5, duration=0.5, string_hint=1, fret_hint=2),
            # Tie destination: same pitch as previous note, explicitly marked
            _note(pitch=66, onset=1.0, duration=0.5, string_hint=1, fret_hint=2, is_tie_dest=True),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for r in staff.layer_groups[1].recipe_instances]
    svg = render_scene_to_svg(result.render_scene)

    assert "slur_arc" in recipe_ids
    assert "tie_arc" in recipe_ids
    assert "<path " in svg


def test_canonical_to_render_scene_standard_down_voice_tie_curves_upward() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=55, onset=0.0, duration=0.5, voice_hint=1, string_hint=4, fret_hint=5),
            _note(pitch=55, onset=0.5, duration=0.5, voice_hint=1, string_hint=4, fret_hint=5,
                  is_tie_dest=True),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    tie_recipes = [
        recipe for recipe in staff.layer_groups[1].recipe_instances if recipe.recipe_id == "tie_arc"
    ]

    assert tie_recipes
    assert float(tie_recipes[0].params.get("curvature", 0.0)) < 0.0


def test_canonical_to_render_scene_standard_does_not_connect_across_voices() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=64,
                onset=0.0,
                duration=1.0,
                articulation=Articulation.LEGATO,
                voice_hint=0,
                string_hint=1,
                fret_hint=0,
            ),
            _note(
                pitch=67,
                onset=1.0,
                duration=1.0,
                voice_hint=1,
                string_hint=2,
                fret_hint=3,
            ),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for r in staff.layer_groups[1].recipe_instances]

    assert "tie_arc" not in recipe_ids
    assert "slur_arc" not in recipe_ids


def test_canonical_to_render_scene_standard_adapts_tie_profile_for_long_span() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=55, onset=0.0, duration=2.0, voice_hint=1, string_hint=4, fret_hint=5),
            _note(pitch=55, onset=2.0, duration=1.0, voice_hint=1, string_hint=4, fret_hint=5,
                  is_tie_dest=True),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    tie_recipes = [
        recipe for recipe in staff.layer_groups[1].recipe_instances if recipe.recipe_id == "tie_arc"
    ]

    assert tie_recipes
    assert float(tie_recipes[0].params.get("curvature", 0.0)) < -8.0
    assert tie_recipes[0].metadata.get("voice_number") == "1"


def test_canonical_to_render_scene_standard_contains_accidental_glyph() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[_note(pitch=61, onset=0.0, duration=1.0, string_hint=2, fret_hint=2)],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    note_glyph_ids = [g.glyph_id for g in staff.layer_groups[1].glyph_instances]
    svg = render_scene_to_svg(result.render_scene)

    assert "accidental_sharp" in note_glyph_ids
    assert "♯" not in svg
    assert "<path " in svg


def test_canonical_to_render_scene_standard_prefers_note_spelling_accidental_hint() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=61,
                onset=0.0,
                duration=1.0,
                string_hint=2,
                fret_hint=2,
                note_step="D",
                note_accidental="flat",
                note_octave=5,
            )
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    note_glyph_ids = [g.glyph_id for g in staff.layer_groups[1].glyph_instances]

    assert "accidental_flat" in note_glyph_ids
    assert "accidental_sharp" not in note_glyph_ids


def test_canonical_to_render_scene_harmonic_renders_dyad() -> None:
    # A 12th-fret natural harmonic (fretted D#3 = 51) must render as a dyad:
    # the fundamental as a fret "12" tab digit + normal notehead, plus a diamond
    # notehead for the resultant overtone (D#4 = 63) that has NO tab digit.
    harmonic = NoteEvent(
        pitch=51,
        onset=0.0,
        duration=1.0,
        tempo=120.0,
        articulation=Articulation.HARMONIC,
        dynamic=Dynamic.MF,
        voice_hint=0,
        string_hint=6,
        fret_hint=12,
        harmonic_type="natural",
        harmonic_fret=12,
        harmonic_resultant_pitch=63,
    )
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"), source_format="gpif", events=[harmonic]
    )
    result = run_core_pipeline_from_raw(
        raw_score, representation_mode=RepresentationMode.STANDARD_TAB
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    notes_layer = staff.layer_groups[1]

    note_glyphs = [g for g in notes_layer.glyph_instances if g.glyph_id.startswith("notehead")]
    glyph_ids = [g.glyph_id for g in note_glyphs]
    # Exactly one diamond (the resultant) and one normal head (the fundamental).
    assert glyph_ids.count("notehead_harmonic") == 1
    assert glyph_ids.count("notehead") == 1

    diamond = next(g for g in note_glyphs if g.glyph_id == "notehead_harmonic")
    fundamental = next(g for g in note_glyphs if g.glyph_id == "notehead")
    resultant_id = str(diamond.metadata.get("event_id"))
    fundamental_id = str(fundamental.metadata.get("event_id"))
    assert resultant_id.endswith("h")  # resultant uses the "<id>h" suffix
    assert not fundamental_id.endswith("h")

    # The resultant carries no tab digit; the fundamental's fret "12" does.
    tab_note_texts = [t for t in notes_layer.text_instances if t.metadata.get("kind") == "note"]
    tab_event_ids = {str(t.metadata.get("event_id")) for t in tab_note_texts}
    assert resultant_id not in tab_event_ids
    assert fundamental_id in tab_event_ids
    assert any(t.text == "12" for t in tab_note_texts)


def test_canonical_to_render_scene_tab_contains_technique_spans() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=64,
                onset=0.0,
                duration=1.0,
                string_hint=1,
                fret_hint=0,
                let_ring=True,
                palm_muted=True,
            ),
            _note(pitch=66, onset=1.0, duration=1.0, string_hint=1, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for r in staff.layer_groups[1].recipe_instances]
    svg = render_scene_to_svg(result.render_scene)

    assert "let_ring_span" in recipe_ids
    assert "palm_mute_span" in recipe_ids
    assert "L.R." in svg
    assert "P.M." in svg


def _let_ring_recipes(result: object, recipe_id: str) -> list[object]:
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    out: list[object] = []
    for layer in staff.layer_groups:
        out.extend(r for r in layer.recipe_instances if r.recipe_id == recipe_id)
    return out


def test_pure_standard_view_shows_let_ring_line_above_staff() -> None:
    """Regression: pure Staff used to render nothing for let-ring notes."""
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=1.0, string_hint=1, fret_hint=0, let_ring=True),
            _note(pitch=66, onset=1.0, duration=1.0, string_hint=1, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    svg = render_scene_to_svg(result.render_scene)

    lines = _let_ring_recipes(result, "let_ring_line")
    assert lines, "pure Staff must emit a let-ring line"
    assert ">let ring<" in svg
    # It sits above the top staff line, and spans a positive width.
    line = lines[0]
    assert line.params["x1"] > line.params["x0"]
    # No tab spans exist in a pure-standard scene.
    assert not _let_ring_recipes(result, "let_ring_span")
    assert result.conformance_issues == []


def test_mixed_view_let_ring_spans_are_per_lane_and_captioned_once() -> None:
    """Regression: a let-ring chord stacked one 'L.R.' per string and packed the
    dashed lines together. Now each string's line sits in its own lane and the
    caption is emitted exactly once."""
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=1.0, string_hint=1, fret_hint=0, let_ring=True),
            _note(pitch=59, onset=0.0, duration=1.0, string_hint=2, fret_hint=0, let_ring=True),
            _note(pitch=55, onset=0.0, duration=1.0, string_hint=3, fret_hint=0, let_ring=True),
            _note(pitch=64, onset=1.0, duration=1.0, string_hint=1, fret_hint=2),
            _note(pitch=59, onset=1.0, duration=1.0, string_hint=2, fret_hint=2),
            _note(pitch=55, onset=1.0, duration=1.0, string_hint=3, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(
        raw_score, representation_mode=RepresentationMode.STANDARD_TAB
    )
    spans = _let_ring_recipes(result, "let_ring_span")
    assert len(spans) == 3, "one dashed line per ringing string"

    labelled = [s for s in spans if s.params.get("label")]
    assert len(labelled) == 1, "the 'L.R.' caption must be drawn exactly once"

    ys = sorted(float(s.params["y"]) for s in spans)
    gaps = [b - a for a, b in zip(ys, ys[1:])]
    # Each line lives in its own string lane: adjacent lines are a full tab
    # spacing apart, never crammed into the same row (the old overlap bug).
    assert all(g > 6.0 for g in gaps), f"lines overlap: gaps={gaps}"


def test_canonical_to_render_scene_tablature_rhythm_emits_rhythm_recipes() -> None:
    score = Score(
        score_id="s-tab-rhythm",
        title="tab-rhythm",
        tracks=[
            Track(
                track_id="t1",
                name="Track 1",
                staff_groups=[
                    StaffGroup(
                        group_id="g1",
                        staves=[
                            Staff(
                                staff_id="st1",
                                clef="treble",
                                measures=[
                                    Measure(
                                        number=1,
                                        time_signature=TimeSignature(numerator=4, denominator=4),
                                        voices=[
                                            Voice(
                                                number=0,
                                                events=[
                                                    CanonicalNoteEvent(
                                                        event_id="n1",
                                                        onset=0.0,
                                                        duration=0.5,
                                                        voice=0,
                                                        pitch_notated=64,
                                                        pitch_sounding=64,
                                                    ),
                                                    CanonicalNoteEvent(
                                                        event_id="n2",
                                                        onset=0.5,
                                                        duration=0.5,
                                                        voice=0,
                                                        pitch_notated=66,
                                                        pitch_sounding=66,
                                                    ),
                                                    RestEvent(
                                                        event_id="r1",
                                                        onset=1.0,
                                                        duration=0.5,
                                                        voice=0,
                                                    ),
                                                    CanonicalNoteEvent(
                                                        event_id="n3",
                                                        onset=1.5,
                                                        duration=0.5,
                                                        voice=0,
                                                        pitch_notated=67,
                                                        pitch_sounding=67,
                                                    ),
                                                ],
                                            )
                                        ],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        ],
    )

    scene = canonical_to_render_scene(score, mode=RepresentationMode.TAB_RHYTHM.value)
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [recipe.recipe_id for recipe in staff.layer_groups[1].recipe_instances]
    note_texts = [
        text.text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "note"
    ]
    rests = [glyph for glyph in staff.layer_groups[1].glyph_instances if glyph.glyph_id == "rest"]

    assert "stem_line" in recipe_ids
    assert "beam_group" in recipe_ids
    assert "flag_stack" in recipe_ids
    assert note_texts
    assert len(rests) == 1
    assert rests[0].metadata.get("mode") == "tablature_rhythm"


def test_canonical_to_render_scene_tablature_rhythm_anchors_time_signature_on_tab_plane() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("tab-rhythm-layout.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=0.5, string_hint=2, fret_hint=5)],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.TAB_RHYTHM,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    staff_layer = staff.layer_groups[0]
    time_signature = next(g for g in staff_layer.glyph_instances if g.glyph_id == "time_signature")
    tab_lines = next(r for r in staff_layer.recipe_instances if r.recipe_id == "tab_lines")
    tab_y = float(tab_lines.params.get("y", 0.0))
    tab_spacing = float(tab_lines.params.get("spacing", 10.0))

    assert abs(time_signature.y - (tab_y + 2.0 * tab_spacing)) < 0.01
    assert not any(
        text.metadata.get("kind") == "string_label" for text in staff_layer.text_instances
    )


def test_tuplet_brackets_are_mode_specific_between_standard_and_tab_rhythm_builders() -> None:
    standard_layer = LayerGroup(layer_id="standard")
    tab_rhythm_layer = LayerGroup(layer_id="tab-rhythm")
    tuplet_by_onset = {
        0.0: (3, 2),
        round(1.0 / 3.0, 6): (3, 2),
        round(2.0 / 3.0, 6): (3, 2),
    }

    scene_builders._append_standard_rhythm(
        standard_layer,
        measure_number=1,
        beats_per_measure=4,
        time_denominator=4,
        events=[
            (100.0, 0.0, 1.0 / 3.0, 60.0, "up", 0),
            (120.0, 1.0 / 3.0, 1.0 / 3.0, 58.0, "up", 0),
            (140.0, 2.0 / 3.0, 1.0 / 3.0, 56.0, "up", 0),
        ],
        stem_top_y=20.0,
        stem_bottom_y=100.0,
        staff_spacing=8.0,
        stem_offset=3.3,
        tuplet_by_onset=tuplet_by_onset,
    )
    scene_builders._append_tablature_rhythm(
        tab_rhythm_layer,
        measure_number=1,
        beats_per_measure=4,
        time_denominator=4,
        events=[
            (100.0, 0.0, 1.0 / 3.0, 96.0),
            (120.0, 1.0 / 3.0, 1.0 / 3.0, 96.0),
            (140.0, 2.0 / 3.0, 1.0 / 3.0, 96.0),
        ],
        tab_rhythm_beam_y=70.0,
        tuplet_by_onset=tuplet_by_onset,
    )

    standard_tuplets = [
        r for r in standard_layer.recipe_instances if r.recipe_id == "tuplet_bracket"
    ]
    tab_rhythm_tuplets = [
        r for r in tab_rhythm_layer.recipe_instances if r.recipe_id == "tuplet_bracket"
    ]
    tab_rhythm_beams = [r for r in tab_rhythm_layer.recipe_instances if r.recipe_id == "beam_group"]
    tab_rhythm_stems = [r for r in tab_rhythm_layer.recipe_instances if r.recipe_id == "stem_line"]

    assert len(standard_tuplets) == 1
    assert len(tab_rhythm_tuplets) == 1
    assert standard_tuplets[0].metadata.get("style") == "standard"
    assert tab_rhythm_tuplets[0].metadata.get("style") == "tablature_rhythm"
    assert tab_rhythm_tuplets[0].params.get("direction") == "down"
    # Bracket Y is below the beam (beam_y + 8), not above it
    assert float(tab_rhythm_tuplets[0].params.get("y", 999.0)) > 70.0
    assert tab_rhythm_beams
    assert float(tab_rhythm_beams[0].params.get("thickness", 0.0)) > 2.5
    assert tab_rhythm_stems
    assert float(tab_rhythm_stems[0].params.get("width", 0.0)) > 0.8


def test_standard_tuplet_brackets_split_on_beat_windows() -> None:
    layer = LayerGroup(layer_id="standard")
    tuplet_by_onset = {
        round(idx / 3.0, 6): (3, 2)
        for idx in range(6)
    }
    scene_builders._append_standard_rhythm(
        layer,
        measure_number=1,
        beats_per_measure=4,
        time_denominator=4,
        events=[
            (100.0 + idx * 20.0, idx / 3.0, 1.0 / 3.0, 60.0, "up", 0)
            for idx in range(6)
        ],
        stem_top_y=20.0,
        stem_bottom_y=100.0,
        staff_spacing=8.0,
        stem_offset=3.3,
        tuplet_by_onset=tuplet_by_onset,
    )

    tuplets = [r for r in layer.recipe_instances if r.recipe_id == "tuplet_bracket"]

    assert len(tuplets) == 2
    assert [r.params["number"] for r in tuplets] == [3, 3]
    assert tuplets[0].params["x1"] < tuplets[1].params["x0"]


def test_tuplet_bracket_runs_require_complete_gp_time_window() -> None:
    tuplet_by_onset = {
        0.0: (3, 2),
        round(1.0 / 3.0, 6): (3, 2),
        0.5: (3, 2),
        round(5.0 / 6.0, 6): (3, 2),
    }
    mixed_triplet_beat = [
        (10.0, 0.0, 1.0 / 3.0),
        (20.0, 1.0 / 3.0, 1.0 / 6.0),
        (30.0, 0.5, 1.0 / 3.0),
        (40.0, 5.0 / 6.0, 1.0 / 6.0),
    ]
    incomplete_tuplet = mixed_triplet_beat[:1]
    dotted_middle_triplet_beat = [
        (10.0, 1.0, 1.0 / 3.0),
        (20.0, 4.0 / 3.0, 0.5),
        (30.0, 11.0 / 6.0, 1.0 / 6.0),
    ]
    quarter_sized_final_triplet_beat = [
        (10.0, 3.0, 1.0 / 3.0),
        (20.0, 10.0 / 3.0, 2.0 / 3.0),
    ]

    assert scene_builders._tuplet_bracket_runs(
        mixed_triplet_beat, tuplet_by_onset
    ) == [(10.0, 20.0, 3), (30.0, 40.0, 3)]
    assert scene_builders._tuplet_bracket_runs(incomplete_tuplet, tuplet_by_onset) == []
    assert scene_builders._tuplet_bracket_runs(
        dotted_middle_triplet_beat,
        {
            1.0: (3, 2),
            round(4.0 / 3.0, 6): (3, 2),
            round(11.0 / 6.0, 6): (3, 2),
        },
    ) == [(10.0, 30.0, 3)]
    assert scene_builders._tuplet_bracket_runs(
        quarter_sized_final_triplet_beat,
        {
            3.0: (3, 2),
            round(10.0 / 3.0, 6): (3, 2),
        },
    ) == [(10.0, 20.0, 3)]


def test_tuplet_bracket_runs_match_aerosmith_intro_measure_pattern() -> None:
    durations = [
        1.0 / 3.0,
        1.0 / 6.0,
        1.0 / 3.0,
        1.0 / 6.0,
        1.0 / 3.0,
        0.5,
        1.0 / 6.0,
        1.0 / 3.0,
        1.0 / 6.0,
        1.0 / 3.0,
        1.0 / 6.0,
        1.0 / 3.0,
        2.0 / 3.0,
    ]
    onsets: list[float] = []
    onset = 0.0
    for duration in durations:
        onsets.append(onset)
        onset += duration
    group = [
        (float(idx), round(onset, 6), duration)
        for idx, (onset, duration) in enumerate(zip(onsets, durations))
    ]
    tuplet_by_onset = {round(onset, 6): (3, 2) for onset in onsets}

    assert scene_builders._tuplet_bracket_runs(group, tuplet_by_onset) == [
        (0.0, 1.0, 3),
        (2.0, 3.0, 3),
        (4.0, 6.0, 3),
        (7.0, 8.0, 3),
        (9.0, 10.0, 3),
        (11.0, 12.0, 3),
    ]


def test_standard_tuplet_bracket_emits_for_unbeamed_complete_time_window() -> None:
    layer = LayerGroup(layer_id="standard")
    tuplet_by_onset = {
        3.0: (3, 2),
        round(10.0 / 3.0, 6): (3, 2),
    }
    scene_builders._append_standard_rhythm(
        layer,
        measure_number=1,
        beats_per_measure=4,
        time_denominator=4,
        events=[
            (100.0, 3.0, 1.0 / 3.0, 60.0, "up", 0),
            (130.0, 10.0 / 3.0, 2.0 / 3.0, 62.0, "up", 0),
        ],
        stem_top_y=20.0,
        stem_bottom_y=100.0,
        staff_spacing=8.0,
        stem_offset=3.3,
        tuplet_by_onset=tuplet_by_onset,
    )

    tuplets = [r for r in layer.recipe_instances if r.recipe_id == "tuplet_bracket"]

    assert len(tuplets) == 1
    assert tuplets[0].params["x0"] == 103.3
    assert tuplets[0].params["x1"] == 133.3


def test_standard_notehead_uses_notated_tuplet_duration_for_dots() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=64,
                onset=0.0,
                duration=0.5,
                string_hint=1,
                fret_hint=0,
                tuplet_actual=3,
                tuplet_normal=2,
            ),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    notehead = next(
        glyph for glyph in staff.layer_groups[1].glyph_instances if glyph.glyph_id == "notehead"
    )

    assert notehead.metadata["duration"] == 0.5
    assert notehead.metadata["notated_duration"] == 0.75
    assert notehead.metadata["duration_class"] == "eighth"
    assert notehead.metadata["dot_count"] == 1


def test_svg_tuplet_brackets_use_distinct_styles_for_standard_tab_and_tab_rhythm() -> None:
    standard_layer = LayerGroup(
        layer_id="standard",
        recipe_instances=[
            scene_builders.RecipeInstance(
                recipe_id="tuplet_bracket",
                params={
                    "x0": 20.0,
                    "x1": 60.0,
                    "y": 30.0,
                    "number": 3,
                    "direction": "up",
                    "style": "standard",
                },
                metadata={"style": "standard"},
            )
        ],
    )
    tab_rhythm_layer = LayerGroup(
        layer_id="tab-rhythm",
        recipe_instances=[
            scene_builders.RecipeInstance(
                recipe_id="tuplet_bracket",
                params={
                    "x0": 20.0,
                    "x1": 60.0,
                    "y": 30.0,
                    "number": 3,
                    "direction": "down",
                    "style": "tablature_rhythm",
                },
                metadata={"style": "tablature_rhythm"},
            )
        ],
    )

    standard_svg = render_scene_to_svg(
        RenderScene(
            document_scene=DocumentScene(
                title="standard",
                pages=[
                    PageScene(
                        page_number=1,
                        width=120.0,
                        height=80.0,
                        systems=[
                            SystemScene(
                                system_id="sys1",
                                x=0.0,
                                y=0.0,
                                width=120.0,
                                height=80.0,
                                staves=[
                                    StaffScene(
                                        staff_id="st1",
                                        x=0.0,
                                        y=0.0,
                                        width=120.0,
                                        height=80.0,
                                        layer_groups=[standard_layer],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        )
    )
    tab_rhythm_svg = render_scene_to_svg(
        RenderScene(
            document_scene=DocumentScene(
                title="tab-rhythm",
                pages=[
                    PageScene(
                        page_number=1,
                        width=120.0,
                        height=80.0,
                        systems=[
                            SystemScene(
                                system_id="sys1",
                                x=0.0,
                                y=0.0,
                                width=120.0,
                                height=80.0,
                                staves=[
                                    StaffScene(
                                        staff_id="st1",
                                        x=0.0,
                                        y=0.0,
                                        width=120.0,
                                        height=80.0,
                                        layer_groups=[tab_rhythm_layer],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        )
    )

    assert 'x1="17.50" y1="30.00" x2="17.50" y2="33.00"' in standard_svg
    assert 'x1="62.50" y1="30.00" x2="62.50" y2="33.00"' in standard_svg
    assert 'x1="16.50" y1="30.00" x2="16.50" y2="25.80"' in tab_rhythm_svg
    assert 'x1="63.50" y1="30.00" x2="63.50" y2="25.80"' in tab_rhythm_svg
    assert 'font-size="8"' in standard_svg
    assert 'font-weight="bold"' not in standard_svg
    assert 'font-size="10"' in tab_rhythm_svg
    assert 'font-weight="bold"' in tab_rhythm_svg


def test_canonical_to_render_scene_standard_tab_uses_tab_letters_without_string_names() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("standard-tab-layout.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0, string_hint=3, fret_hint=7)],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    staff_layer = staff.layer_groups[0]
    tab_labels = [t for t in staff_layer.text_instances if t.metadata.get("kind") == "tab_label"]

    assert [t.text for t in tab_labels] == ["T", "A", "B"]
    assert not any(
        text.metadata.get("kind") == "string_label" for text in staff_layer.text_instances
    )


def test_canonical_to_render_scene_standard_renders_header_and_rest_glyphs() -> None:
    score = Score(
        score_id="s1",
        title="rest-song",
        tracks=[
            Track(
                track_id="t1",
                name="Track 1",
                staff_groups=[
                    StaffGroup(
                        group_id="g1",
                        staves=[
                            Staff(
                                staff_id="st1",
                                clef="treble",
                                measures=[
                                    Measure(
                                        number=1,
                                        time_signature=TimeSignature(numerator=3, denominator=4),
                                        voices=[
                                            Voice(
                                                number=0,
                                                events=[
                                                    RestEvent(
                                                        event_id="r1",
                                                        onset=0.0,
                                                        duration=1.0,
                                                        voice=0,
                                                    )
                                                ],
                                            )
                                        ],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        ],
        tempo_marks=[TempoMark(onset=0.0, bpm=90.0)],
        key_signature=KeySignature(),
    )

    scene = canonical_to_render_scene(score, mode=RepresentationMode.STANDARD.value)
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    staff_glyph_ids = {g.glyph_id for g in staff.layer_groups[0].glyph_instances}
    notes_glyph_ids = {g.glyph_id for g in staff.layer_groups[1].glyph_instances}
    svg = render_scene_to_svg(scene)

    assert "clef" in staff_glyph_ids
    assert "time_signature" in staff_glyph_ids
    assert "rest" in notes_glyph_ids
    assert ">3</text>" in svg
    assert ">4</text>" in svg
    rest_glyphs = [g for g in staff.layer_groups[1].glyph_instances if g.glyph_id == "rest"]
    assert rest_glyphs
    assert rest_glyphs[0].metadata.get("rest_kind") == "quarter"


def test_canonical_to_render_scene_standard_marks_measure_rest_as_whole_symbol() -> None:
    score = Score(
        score_id="s-rest-measure",
        title="measure-rest",
        tracks=[
            Track(
                track_id="t1",
                name="Track 1",
                staff_groups=[
                    StaffGroup(
                        group_id="g1",
                        staves=[
                            Staff(
                                staff_id="st1",
                                clef="treble",
                                measures=[
                                    Measure(
                                        number=1,
                                        time_signature=TimeSignature(numerator=3, denominator=4),
                                        voices=[
                                            Voice(
                                                number=0,
                                                events=[
                                                    RestEvent(
                                                        event_id="r-full",
                                                        onset=0.0,
                                                        duration=3.0,
                                                        voice=0,
                                                    )
                                                ],
                                            )
                                        ],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        ],
    )

    scene = canonical_to_render_scene(score, mode=RepresentationMode.STANDARD.value)
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    rests = [g for g in staff.layer_groups[1].glyph_instances if g.glyph_id == "rest"]

    assert len(rests) == 1
    assert rests[0].metadata.get("rest_kind") == "whole"
    assert rests[0].metadata.get("is_measure_rest") == "true"


def test_canonical_to_render_scene_standard_places_rests_by_voice() -> None:
    score = Score(
        score_id="s2",
        title="voice-rests",
        tracks=[
            Track(
                track_id="t1",
                name="Track 1",
                staff_groups=[
                    StaffGroup(
                        group_id="g1",
                        staves=[
                            Staff(
                                staff_id="st1",
                                clef="treble",
                                measures=[
                                    Measure(
                                        number=1,
                                        time_signature=TimeSignature(numerator=4, denominator=4),
                                        voices=[
                                            Voice(
                                                number=0,
                                                events=[
                                                    RestEvent(
                                                        event_id="r-up",
                                                        onset=0.0,
                                                        duration=1.0,
                                                        voice=0,
                                                    )
                                                ],
                                            ),
                                            Voice(
                                                number=1,
                                                events=[
                                                    RestEvent(
                                                        event_id="r-down",
                                                        onset=1.0,
                                                        duration=1.0,
                                                        voice=1,
                                                    )
                                                ],
                                            ),
                                        ],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        ],
    )

    scene = canonical_to_render_scene(score, mode=RepresentationMode.STANDARD.value)
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    rests = {
        str(glyph.metadata.get("event_id")): glyph
        for glyph in staff.layer_groups[1].glyph_instances
        if glyph.glyph_id == "rest"
    }

    assert "r-up" in rests
    assert "r-down" in rests
    assert rests["r-up"].y < rests["r-down"].y
    assert rests["r-up"].metadata.get("voice_number") == "0"
    assert rests["r-down"].metadata.get("voice_number") == "1"


def test_canonical_to_render_scene_standard_groups_chord_stems_by_onset() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("chord-stems.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=0.5, string_hint=1, fret_hint=0),
            _note(pitch=52, onset=0.0, duration=0.5, string_hint=5, fret_hint=3),
            _note(pitch=66, onset=0.5, duration=0.5, string_hint=1, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    stem_recipes = [
        recipe
        for recipe in staff.layer_groups[1].recipe_instances
        if recipe.recipe_id == "stem_line"
    ]

    assert len(stem_recipes) == 2


def test_canonical_to_render_scene_standard_draws_chord_names_from_markers() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("chord-marker.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0, string_hint=2, fret_hint=2)],
        chord_markers={"0.000000": "A5"},
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    chord_labels = [
        text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "chord_name"
    ]

    assert len(chord_labels) == 1
    assert chord_labels[0].text == "A5"


def test_canonical_to_render_scene_standard_draws_lyrics_for_vocal_track() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("lyric-marker.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0)],
        lyric_markers={"0.000000": "Hel-"},
    )
    result = run_core_pipeline_from_raw(
        raw_score, representation_mode=RepresentationMode.STANDARD, track_kind="vocal",
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    lyrics = [
        text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "lyric"
    ]

    assert len(lyrics) == 1
    assert lyrics[0].text == "Hel-"


def test_canonical_to_render_scene_mixed_mode_also_draws_lyrics() -> None:
    """"Mixed" (standard + tab) view must show lyrics under the staff too."""
    raw_score = legacy_parse_to_raw_score(
        Path("lyric-marker-mixed.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0)],
        lyric_markers={"0.000000": "world"},
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
        track_kind="vocal",
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    lyrics = [
        text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "lyric"
    ]

    assert len(lyrics) == 1
    assert lyrics[0].text == "world"


def test_canonical_to_render_scene_tab_only_never_draws_lyrics() -> None:
    """TAB-only mode has no staff, so lyrics (a staff annotation) never render."""
    raw_score = legacy_parse_to_raw_score(
        Path("lyric-marker-tab.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0, string_hint=2, fret_hint=2)],
        lyric_markers={"0.000000": "world"},
    )
    result = run_core_pipeline_from_raw(
        raw_score, representation_mode=RepresentationMode.TAB, track_kind="vocal",
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    lyrics = [
        text
        for layer in staff.layer_groups
        for text in layer.text_instances
        if text.metadata.get("kind") == "lyric"
    ]

    assert lyrics == []


def test_canonical_to_render_scene_draws_lyrics_for_guitar_track_too() -> None:
    """A guitar track's staff shows the song's lyrics too (matched by onset),
    so a guitarist can follow along while playing tab/standard notation."""
    raw_score = legacy_parse_to_raw_score(
        Path("lyric-marker-guitar.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0)],
        lyric_markers={"0.000000": "Hel-"},
    )
    result = run_core_pipeline_from_raw(
        raw_score, representation_mode=RepresentationMode.STANDARD, track_kind="guitar",
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    lyrics = [
        text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "lyric"
    ]

    assert len(lyrics) == 1
    assert lyrics[0].text == "Hel-"


def test_chord_name_label_clears_a_high_note_instead_of_colliding() -> None:
    """A chord label rises above its default offset when the beat's chord
    notates a high note (ledger lines above the staff) — a fixed offset
    otherwise overlaps the note (Stairway intro screenshot: "F/G#"/"E/G#"
    overlapping a high note in the same beat)."""
    raw_score = legacy_parse_to_raw_score(
        Path("chord-high-note.gp"),
        source_format="gpif",
        events=[
            # Low note beat: chord label sits at the default (flat) offset.
            _note(pitch=57, onset=0.0, duration=1.0, string_hint=4, fret_hint=7),
            # High note beat (well above the staff, ledger lines): the label
            # for this beat's chord must clear it.
            _note(pitch=81, onset=1.0, duration=1.0, string_hint=1, fret_hint=17),
        ],
        chord_markers={"0.000000": "Am", "1.000000": "Am"},
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    chord_labels = sorted(
        (
            text
            for text in staff.layer_groups[1].text_instances
            if text.metadata.get("kind") == "chord_name"
        ),
        key=lambda t: t.metadata.get("onset", 0.0),
    )

    assert len(chord_labels) == 2
    low_note_label, high_note_label = chord_labels
    # The high-note beat's label must sit strictly higher (smaller y) than the
    # low-note beat's — never the reverse, and never merely equal (that would
    # mean the fix didn't engage).
    assert high_note_label.y < low_note_label.y


def test_chord_name_label_never_drops_below_the_default_offset() -> None:
    """A note near the staff must not push the chord label DOWN — only a note
    higher than the default clearance may raise it; anything else keeps the
    baseline position."""
    raw_score = legacy_parse_to_raw_score(
        Path("chord-mid-note.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=1.0, string_hint=2, fret_hint=5)],
        chord_markers={"0.000000": "C"},
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    chord_labels = [
        text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "chord_name"
    ]

    assert len(chord_labels) == 1
    assert chord_labels[0].y == pytest.approx(staff.y + 4.0 - 18.0)


def test_canonical_to_render_scene_standard_tab_draws_strum_direction_marker() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("strum-marker.gp"),
        source_format="gpif",
        events=[
            _note(
                pitch=64,
                onset=0.0,
                duration=1.0,
                string_hint=2,
                fret_hint=2,
                strum_direction="down",
            )
        ],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    strum_marks = [
        text
        for text in staff.layer_groups[1].text_instances
        if text.metadata.get("kind") == "strum_direction"
    ]

    assert len(strum_marks) == 1
    assert strum_marks[0].text == "↓"
    assert strum_marks[0].metadata.get("direction") == "down"


def test_canonical_to_render_scene_standard_displaces_colliding_chord_noteheads() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("chord-collision-offset.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=1.0, voice_hint=0, string_hint=2, fret_hint=2),
            _note(pitch=65, onset=0.0, duration=1.0, voice_hint=0, string_hint=3, fret_hint=3),
            _note(pitch=67, onset=1.0, duration=1.0, voice_hint=0, string_hint=2, fret_hint=5),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    notes_layer = staff.layer_groups[1]
    chord_noteheads = [
        glyph
        for glyph in notes_layer.glyph_instances
        if glyph.glyph_id == "notehead" and abs(float(glyph.metadata.get("onset", 9.0))) < 1e-6
    ]
    xs = [glyph.x for glyph in chord_noteheads]
    stem = next(
        recipe
        for recipe in notes_layer.recipe_instances
        if recipe.recipe_id == "stem_line" and abs(float(recipe.metadata.get("onset", 9.0))) < 1e-6
    )
    stem_x = float(stem.params.get("x", 0.0))

    assert len(chord_noteheads) == 2
    assert (max(xs) - min(xs)) > 2.0
    # The stem is anchored to the un-displaced notehead (the canonical beat x).
    # Displaced noteheads (2nd-interval avoidance) sit on the OPPOSITE side of
    # the stem from the regular noteheads, so the stem x falls BETWEEN the two
    # notehead x positions regardless of stem direction.
    assert min(xs) < stem_x < max(xs)


def test_canonical_to_render_scene_standard_stacks_dense_unisons_without_agglomeration() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("dense-unison-stack.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=1.0, voice_hint=0, string_hint=2, fret_hint=2),
            _note(pitch=64, onset=0.0, duration=1.0, voice_hint=0, string_hint=3, fret_hint=7),
            _note(pitch=64, onset=0.0, duration=1.0, voice_hint=0, string_hint=4, fret_hint=12),
            _note(pitch=64, onset=0.0, duration=1.0, voice_hint=0, string_hint=5, fret_hint=17),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    noteheads = [
        glyph
        for glyph in staff.layer_groups[1].glyph_instances
        if glyph.glyph_id == "notehead" and abs(float(glyph.metadata.get("onset", 9.0))) < 1e-6
    ]

    assert len(noteheads) == 1


def test_canonical_to_render_scene_standard_marks_notehead_fill_by_duration() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("notehead-fill.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=2.0, string_hint=2, fret_hint=5),
            _note(pitch=66, onset=2.0, duration=1.0, string_hint=2, fret_hint=7),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    noteheads = [g for g in staff.layer_groups[1].glyph_instances if g.glyph_id == "notehead"]
    by_event = {str(g.metadata.get("event_id")): g for g in noteheads}

    assert by_event["n0"].metadata.get("filled") is False
    assert by_event["n1"].metadata.get("filled") is True


def test_canonical_to_render_scene_standard_marks_dotted_and_double_dotted_noteheads() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("dotted-notes.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=1.5, string_hint=2, fret_hint=5),
            _note(pitch=66, onset=2.0, duration=1.75, string_hint=2, fret_hint=7),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    noteheads = [g for g in staff.layer_groups[1].glyph_instances if g.glyph_id == "notehead"]
    by_event = {str(g.metadata.get("event_id")): g for g in noteheads}

    assert by_event["n0"].metadata.get("dot_count") == 1
    assert by_event["n1"].metadata.get("dot_count") == 2


def test_canonical_to_render_scene_standard_marks_dotted_rests() -> None:
    score = Score(
        score_id="s-dotted-rests",
        title="dotted-rests",
        tracks=[
            Track(
                track_id="t1",
                name="Track 1",
                staff_groups=[
                    StaffGroup(
                        group_id="g1",
                        staves=[
                            Staff(
                                staff_id="st1",
                                clef="treble",
                                measures=[
                                    Measure(
                                        number=1,
                                        time_signature=TimeSignature(numerator=4, denominator=4),
                                        voices=[
                                            Voice(
                                                number=0,
                                                events=[
                                                    RestEvent(
                                                        event_id="r-dot",
                                                        onset=0.0,
                                                        duration=1.5,
                                                        voice=0,
                                                    ),
                                                    RestEvent(
                                                        event_id="r-double-dot",
                                                        onset=2.0,
                                                        duration=1.75,
                                                        voice=0,
                                                    ),
                                                ],
                                            )
                                        ],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        ],
    )

    scene = canonical_to_render_scene(score, mode=RepresentationMode.STANDARD.value)
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    rests = {
        str(glyph.metadata.get("event_id")): glyph
        for glyph in staff.layer_groups[1].glyph_instances
        if glyph.glyph_id == "rest"
    }

    assert rests["r-dot"].metadata.get("dot_count") == 1
    assert rests["r-double-dot"].metadata.get("dot_count") == 2
    assert rests["r-dot"].metadata.get("rest_kind") == "quarter"
    assert rests["r-double-dot"].metadata.get("rest_kind") == "quarter"


def test_canonical_to_render_scene_adds_measure_barlines() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("barlines.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, string_hint=1, fret_hint=0),
            _note(pitch=66, onset=4.0, string_hint=1, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    staff_layer = staff.layer_groups[0]
    barlines = [recipe for recipe in staff_layer.recipe_instances if recipe.recipe_id == "barline"]

    assert len(barlines) >= 1


def test_canonical_to_render_scene_standard_attaches_up_stem_on_notehead_right_side() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("stem-up.gp"),
        source_format="gpif",
        events=[_note(pitch=64, onset=0.0, duration=0.5, voice_hint=0, string_hint=2, fret_hint=5)],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    notes_layer = staff.layer_groups[1]
    notehead = next(g for g in notes_layer.glyph_instances if g.glyph_id == "notehead")
    stem = next(r for r in notes_layer.recipe_instances if r.recipe_id == "stem_line")
    stem_direction = str(stem.metadata.get("direction", "up"))

    if stem_direction == "up":
        assert stem.params["x"] > notehead.x
    else:
        assert stem.params["x"] < notehead.x


def test_canonical_to_render_scene_standard_attaches_down_stem_on_notehead_left_side() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("stem-down.gp"),
        source_format="gpif",
        events=[_note(pitch=52, onset=0.0, duration=0.5, voice_hint=1, string_hint=5, fret_hint=3)],
    )
    result = run_core_pipeline_from_raw(raw_score, representation_mode=RepresentationMode.STANDARD)
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    notes_layer = staff.layer_groups[1]
    notehead = next(g for g in notes_layer.glyph_instances if g.glyph_id == "notehead")
    stem = next(r for r in notes_layer.recipe_instances if r.recipe_id == "stem_line")

    assert stem.params["x"] < notehead.x


def test_canonical_to_render_scene_standard_tab_shows_rests_without_tab_digits() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("rests-standard-tab.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, duration=0.5, string_hint=2, fret_hint=5),
            _note(pitch=66, onset=2.0, duration=0.5, string_hint=2, fret_hint=7),
        ],
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode.STANDARD_TAB,
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    notes_layer = staff.layer_groups[1]
    rests = [g for g in notes_layer.glyph_instances if g.glyph_id == "rest"]
    tab_note_texts = [t for t in notes_layer.text_instances if t.metadata.get("kind") == "note"]

    assert rests
    assert all(not str(t.metadata.get("event_id", "")).startswith("r-") for t in tab_note_texts)


def test_canonical_to_render_scene_tablature_rhythm_emits_tuplet_bracket() -> None:
    """Three triplet-8th notes in one beat must produce exactly one tuplet_bracket."""
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            NoteEvent(
                pitch=60, onset=0.0, duration=1 / 3,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=0,
                tuplet_actual=3, tuplet_normal=2,
            ),
            NoteEvent(
                pitch=62, onset=1 / 3, duration=1 / 3,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=2,
                tuplet_actual=3, tuplet_normal=2,
            ),
            NoteEvent(
                pitch=64, onset=2 / 3, duration=1 / 3,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=4,
                tuplet_actual=3, tuplet_normal=2,
            ),
        ],
        beats_per_measure=4.0,
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode("tablature_rhythm"),
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    recipe_ids = [r.recipe_id for lg in staff.layer_groups for r in lg.recipe_instances]
    tuplet_recipes = [
        r
        for lg in staff.layer_groups
        for r in lg.recipe_instances
        if r.recipe_id == "tuplet_bracket"
    ]

    assert "tuplet_bracket" in recipe_ids, "Expected at least one tuplet_bracket recipe"
    assert len(tuplet_recipes) == 1, (
        f"Expected 1 bracket for 3 triplet notes, got {len(tuplet_recipes)}"
    )
    bracket = tuplet_recipes[0]
    assert bracket.params["number"] == 3


def test_canonical_to_render_scene_tab_slide_connects_across_measures() -> None:
    """A slide at the end of measure 1 must connect to the first note of measure 2."""
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            NoteEvent(
                pitch=57, onset=0.0, duration=1.0,
                tempo=120.0, articulation=Articulation.SLIDE, dynamic=Dynamic.MF,
                string_hint=4, fret_hint=7,
                slide_type="shift",
            ),
            NoteEvent(
                pitch=60, onset=4.0, duration=1.0,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=4, fret_hint=10,
            ),
        ],
        beats_per_measure=4.0,
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode("tablature_rhythm"),
    )
    slide_recipes = [
        r
        for p in result.render_scene.document_scene.pages
        for s in p.systems
        for st in s.staves
        for lg in st.layer_groups
        for r in lg.recipe_instances
        if r.recipe_id == "tab_slide_line"
    ]
    assert len(slide_recipes) == 1, (
        f"Expected 1 cross-measure slide line, got {len(slide_recipes)}"
    )


def test_canonical_to_render_scene_standard_uses_diamond_notehead_for_harmonics() -> None:
    """A note with harmonic_type='natural' must render a diamond (notehead_harmonic) glyph."""
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            NoteEvent(
                pitch=76, onset=0.0, duration=1.0,
                tempo=120.0, articulation=Articulation.HARMONIC, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=12,
                harmonic_type="natural",
            ),
        ],
        beats_per_measure=4.0,
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode("standard_tablature"),
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    glyph_ids = [g.glyph_id for lg in staff.layer_groups for g in lg.glyph_instances]

    assert "notehead_harmonic" in glyph_ids, (
        f"Expected 'notehead_harmonic' glyph for harmonic note, found: {set(glyph_ids)}"
    )

    svg = render_scene_to_svg(result.render_scene)
    assert 'class="fw-notehead-harmonic"' in svg


def test_canonical_to_render_scene_tablature_rhythm_emits_bracket_for_triplet_quarters() -> None:
    """Three triplet quarter notes (dur=2/3) must produce exactly one tuplet_bracket.

    These notes don't enter short_stems (base_dur==1.0 not < 1.0) so they never
    form a beam group.  The standalone bracket emitter must catch them.
    """
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            NoteEvent(
                pitch=60, onset=0.0, duration=2 / 3,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=0,
                tuplet_actual=3, tuplet_normal=2,
            ),
            NoteEvent(
                pitch=62, onset=2 / 3, duration=2 / 3,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=2,
                tuplet_actual=3, tuplet_normal=2,
            ),
            NoteEvent(
                pitch=64, onset=4 / 3, duration=2 / 3,
                tempo=120.0, articulation=Articulation.NORMAL, dynamic=Dynamic.MF,
                string_hint=1, fret_hint=4,
                tuplet_actual=3, tuplet_normal=2,
            ),
        ],
        beats_per_measure=4.0,
    )
    result = run_core_pipeline_from_raw(
        raw_score,
        representation_mode=RepresentationMode("tablature_rhythm"),
    )
    staff = result.render_scene.document_scene.pages[0].systems[0].staves[0]
    tuplet_recipes = [
        r
        for lg in staff.layer_groups
        for r in lg.recipe_instances
        if r.recipe_id == "tuplet_bracket"
    ]
    assert len(tuplet_recipes) == 1, (
        f"Expected 1 tuplet_bracket for 3 triplet quarter notes, got {len(tuplet_recipes)}"
    )
    assert tuplet_recipes[0].params["number"] == 3


def test_run_core_pipeline_from_raw_end_to_end() -> None:
    raw_score = legacy_parse_to_raw_score(
        Path("song.gp"),
        source_format="gpif",
        events=[
            _note(pitch=64, onset=0.0, string_hint=1, fret_hint=0),
            _note(pitch=66, onset=1.0, string_hint=1, fret_hint=2),
        ],
    )
    result = run_core_pipeline_from_raw(raw_score)

    assert result.validation_report.checked_notes == 2
    assert result.decision_outcome.action.value == "accept"
    assert result.canonical_score.tracks
    assert result.conformance_issues == []
    assert "<svg" in result.svg


def _single_note_score(*, clef: str, pitch: int, pitches: list[int] | None = None) -> Score:
    """Build a minimal one-measure canonical score with an explicit clef."""
    midis = pitches if pitches is not None else [pitch]
    events = [
        CanonicalNoteEvent(
            event_id=f"n{idx}",
            onset=float(idx),
            duration=1.0,
            voice=0,
            pitch_notated=p,
            pitch_sounding=p,
        )
        for idx, p in enumerate(midis)
    ]
    return Score(
        score_id="s-clef",
        title="clef",
        tracks=[
            Track(
                track_id="t1",
                name="Track 1",
                staff_groups=[
                    StaffGroup(
                        group_id="g1",
                        staves=[
                            Staff(
                                staff_id="st1",
                                clef=clef,
                                measures=[
                                    Measure(
                                        number=1,
                                        time_signature=TimeSignature(numerator=4, denominator=4),
                                        voices=[Voice(number=0, events=events)],
                                    )
                                ],
                            )
                        ],
                    )
                ],
            )
        ],
    )


def _notehead_ys(staff) -> list[float]:  # type: ignore[no-untyped-def]
    ys: list[float] = []
    for layer in staff.layer_groups:
        for glyph in layer.glyph_instances:
            if glyph.glyph_id.startswith("notehead"):
                ys.append(glyph.y)
    return ys


def test_bass_clef_places_low_note_near_staff_not_far_below() -> None:
    # E2 (MIDI 40) is the low open string of a bass.  On treble clef it would be
    # forced many ledger lines below; on bass clef it sits on/near the staff.
    bass_scene = canonical_to_render_scene(
        _single_note_score(clef="bass", pitch=40),
        mode=RepresentationMode.STANDARD.value,
    )
    treble_scene = canonical_to_render_scene(
        _single_note_score(clef="treble", pitch=40),
        mode=RepresentationMode.STANDARD.value,
    )
    bass_staff = bass_scene.document_scene.pages[0].systems[0].staves[0]
    treble_staff = treble_scene.document_scene.pages[0].systems[0].staves[0]
    bass_y = _notehead_ys(bass_staff)[0]
    treble_y = _notehead_ys(treble_staff)[0]
    # On bass clef the low note is higher (smaller Y) — i.e. closer to / inside
    # the staff band — than the same note forced onto a treble staff.
    assert bass_y < treble_y


def test_percussion_clef_collapses_drum_notes_into_staff_band() -> None:
    # GM drum keys: kick(36), snare(38), closed hi-hat(42), crash(49), low tom(45).
    drum_keys = [36, 38, 42, 49, 45]
    scene = canonical_to_render_scene(
        _single_note_score(clef="percussion", pitch=38, pitches=drum_keys),
        mode=RepresentationMode.STANDARD.value,
    )
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    ys = _notehead_ys(staff)
    assert len(ys) == len(drum_keys)
    # Express the bound in the rendered staff's spaces: layout zoom changes
    # pixels per space without changing the percussion instrument lanes.
    lines = next(
        recipe for recipe in staff.layer_groups[0].recipe_instances
        if recipe.recipe_id == "staff_lines"
    )
    spacing = float(lines.params["spacing"])
    staff_top = float(lines.params["y"])
    assert spacing > 0
    assert max(ys) - min(ys) <= 5 * spacing
    assert min(ys) >= staff_top - spacing
    assert max(ys) <= staff_top + 5 * spacing


def test_percussion_clef_uses_x_noteheads_for_cymbals() -> None:
    # Closed hi-hat (42) and crash (49) → 'x' notehead; kick (36) → normal head.
    scene = canonical_to_render_scene(
        _single_note_score(clef="percussion", pitch=42, pitches=[36, 42, 49]),
        mode=RepresentationMode.STANDARD.value,
    )
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    glyph_ids = [
        glyph.glyph_id
        for layer in staff.layer_groups
        for glyph in layer.glyph_instances
        if glyph.glyph_id.startswith("notehead")
    ]
    # Two cymbals get the x-shaped (muted) head, the kick keeps a normal head.
    assert glyph_ids.count("notehead_muted") == 2
    assert glyph_ids.count("notehead") == 1
@pytest.mark.parametrize(
    ("value", "default", "expected"),
    [(2, 0.0, 2.0), ("2.5", 0.0, 2.5), ("bad", 3.0, 3.0), (None, 4.0, 4.0)],
)
def test_safe_float_handles_numeric_and_invalid_metadata(
    value: object, default: float, expected: float
) -> None:
    assert safe_float(value, default) == expected


@pytest.mark.parametrize(
    ("value", "expected"), [("12", 12), (12.0, 12), ("bad", None), ([], None)]
)
def test_safe_int_handles_integer_like_metadata(value: object, expected: int | None) -> None:
    assert safe_int(value) == expected
    assert safe_integer(value, default=7) == (expected if expected is not None else 7)


def test_string_set_filters_non_string_metadata() -> None:
    assert string_set(["slide", 3, None, "legato"]) == {"slide", "legato"}
    assert string_set("slide") == {"slide"}
    assert string_set(None) == set()
