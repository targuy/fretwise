"""Rendering policy invariants survive notation scaling and system wrapping."""

from dataclasses import replace
from pathlib import Path

import pytest

from fretwise.core import run_core_pipeline_from_raw
from fretwise.core.graphics import RepresentationMode
from fretwise.core.ingest import legacy_parse_to_raw_score
from fretwise.core.layout import canonical_to_page_layout, default_layout_rules
from fretwise.core.scene import layout_to_render_scene
from tests.test_core_scene_svg import _single_note_score
from tests.test_visual_standard_tab import _note


@pytest.mark.parametrize("spacing", [6.0, 8.0, 10.0, 12.0])
def test_percussion_instrument_lanes_scale_with_the_actual_staff(spacing: float) -> None:
    score = _single_note_score(clef="percussion", pitch=38, pitches=[36, 38, 42, 49, 45])
    layout = canonical_to_page_layout(
        score, mode="standard",
        rules=replace(default_layout_rules(), standard_staff_spacing=spacing),
    )
    scene = layout_to_render_scene(page_layout=layout, score=score, mode="standard")
    staff = scene.document_scene.pages[0].systems[0].staves[0]
    lines = next(
        recipe for recipe in staff.layer_groups[0].recipe_instances
        if recipe.recipe_id == "staff_lines"
    )
    noteheads = [
        glyph for layer in staff.layer_groups for glyph in layer.glyph_instances
        if glyph.glyph_id.startswith("notehead")
    ]
    origin = float(lines.params["y"])

    # Kick near the bottom, snare in the middle, cymbals above, low tom below
    # snare. Their instrument identities must not shift when the staff scales.
    assert float(lines.params["spacing"]) == spacing
    assert [(glyph.y - origin) / spacing for glyph in noteheads] == pytest.approx(
        [3.5, 2.0, -0.5, -1.0, 2.5]
    )
    assert [glyph.glyph_id for glyph in noteheads] == [
        "notehead", "notehead", "notehead_muted", "notehead_muted", "notehead",
    ]
    assert not any(
        glyph.glyph_id.startswith("accidental_")
        for layer in staff.layer_groups for glyph in layer.glyph_instances
    )


@pytest.mark.parametrize("width", [600.0, 1200.0, 1800.0])
def test_multiline_layout_keeps_every_measure_note_and_rest_inside_the_page(width: float) -> None:
    events = [_note(60 + (index % 7) * 2, float(index * 4)) for index in range(20)]
    raw = legacy_parse_to_raw_score(
        Path("wrapping.gp"), source_format="gpif", events=events,
    )
    result = run_core_pipeline_from_raw(
        raw, representation_mode=RepresentationMode.STANDARD_TAB, page_width=width,
    )
    page = result.render_scene.document_scene.pages[0]
    assert len(page.systems) > 1
    notes = [
        text for system in page.systems for staff in system.staves
        for layer in staff.layer_groups for text in layer.text_instances
        if text.metadata.get("kind") == "note"
    ]
    rests = [
        glyph for system in page.systems for staff in system.staves
        for layer in staff.layer_groups for glyph in layer.glyph_instances
        if glyph.glyph_id == "rest"
    ]
    assert [text.metadata["event_id"] for text in notes] == [f"n{index}" for index in range(20)]
    assert len(rests) == 20
    assert all(0 <= note.x <= width and 0 <= note.y <= page.height for note in notes)
    assert all(system.y + system.height <= page.height for system in page.systems)
    assert all(
        upper.y + upper.height <= lower.y
        for upper, lower in zip(page.systems, page.systems[1:])
    )
