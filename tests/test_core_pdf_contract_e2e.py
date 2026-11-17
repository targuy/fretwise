"""Validate real PDF/vector output at the public RenderScene boundary."""

from pathlib import Path

import fitz
import numpy as np
import pytest

from fretwise.core.backends import (
    render_scene_to_pdf_bytes,
    render_scene_to_pdf_file,
    render_scene_to_svg,
)
from fretwise.core.scene import (
    DocumentScene,
    GlyphInstance,
    LayerGroup,
    PageScene,
    RecipeInstance,
    RenderScene,
    StaffScene,
    SystemScene,
    TextInstance,
)


def _page(layer: LayerGroup, *, width: float = 640, height: float = 400) -> PageScene:
    return PageScene(
        1, width, height,
        [SystemScene("system", 30, 40, width - 60, height - 80,
                     [StaffScene("staff", 30, 40, width - 60, height - 80, [layer])])],
    )


def _scene(layer: LayerGroup) -> RenderScene:
    return RenderScene(DocumentScene("Vector study", [_page(layer)]))


def _pixels(page: fitz.Page) -> np.ndarray:
    pix = page.get_pixmap(colorspace=fitz.csGRAY, alpha=False)
    return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)


@pytest.mark.parametrize("to_file", [False, True])
def test_empty_document_exports_one_blank_readable_pdf_page(tmp_path: Path, to_file: bool) -> None:
    scene = RenderScene(DocumentScene("Empty", []))
    if to_file:
        path = tmp_path / "empty.pdf"
        render_scene_to_pdf_file(scene, path)
        data = path.read_bytes()
    else:
        data = render_scene_to_pdf_bytes(scene)
    with fitz.open(stream=data, filetype="pdf") as document:
        assert len(document) == 1
        assert document[0].rect == fitz.Rect(0, 0, 1200, 380)
        assert not document[0].get_text().strip()


def test_pdf_preserves_each_page_size_title_and_vector_coordinates(tmp_path: Path) -> None:
    layer = LayerGroup(
        "annotations",
        recipe_instances=[RecipeInstance("staff_lines", {
            "x": 40, "y": 80, "width": 240, "count": 5, "spacing": 10,
        })],
        text_instances=[TextInstance("Allegro", 40, 60)],
    )
    scene = RenderScene(DocumentScene("Two-page study", [
        _page(layer), _page(layer, width=360, height=260),
    ]))
    target = tmp_path / "study.pdf"
    render_scene_to_pdf_file(scene, target)
    with fitz.open(target) as document:
        assert [tuple(page.rect) for page in document] == [(0, 0, 640, 400), (0, 0, 360, 260)]
        for page in document:
            assert "Two-page study" in page.get_text() and "Allegro" in page.get_text()
            pixels = _pixels(page)
            assert all(pixels[y - 1:y + 1, 100].min() < 180 for y in (80, 90, 100, 110, 120))
            assert pixels[85, 100] > 240


@pytest.mark.parametrize("mode", ["standard", "tablature_rhythm"])
def test_rest_family_is_visible_without_text_placeholder_and_whole_half_face_opposite_sides(
    mode: str,
) -> None:
    durations = [4.0, 2.0, 1.0, 0.5, 0.25, 0.125, 0.0625, 1.5, 1.75]
    rests = [
        GlyphInstance("rest", 60 + index * 60, 100, size=7,
                      metadata={
                          "duration": duration, "mode": mode,
                          "dot_count": 1 if duration == 1.5 else 2 if duration == 1.75 else 0,
                      })
        for index, duration in enumerate(durations)
    ]
    layer = LayerGroup("rests", glyph_instances=rests)
    with fitz.open(stream=render_scene_to_pdf_bytes(_scene(layer)), filetype="pdf") as document:
        page = document[0]
        assert "rest" not in page.get_text().lower()
        pixels = _pixels(page)
        for rest in rests:
            crop = pixels[88:113, int(rest.x) - 12:int(rest.x) + 16]
            assert np.count_nonzero(crop < 200) > 5
        # A whole rest hangs below its line; a half rest sits above its line.
        assert np.count_nonzero(pixels[101:104, 56:64] < 200) > 10
        assert np.count_nonzero(pixels[96:99, 116:124] < 200) > 10


def test_dotted_noteheads_keep_open_and_filled_centres_and_dots_visible() -> None:
    layer = LayerGroup("notes", glyph_instances=[
        GlyphInstance("notehead", 80, 100, size=4, metadata={
            "filled": False, "rx": 5, "ry": 3.5, "dot_count": 2, "on_staff_line": "true",
        }),
        GlyphInstance("notehead", 160, 100, size=4, metadata={"filled": True}),
    ])
    with fitz.open(stream=render_scene_to_pdf_bytes(_scene(layer)), filetype="pdf") as document:
        pixels = _pixels(document[0])
        assert pixels[100, 80] > 240
        assert pixels[100, 160] < 100
        assert np.count_nonzero(pixels[95:101, 87:98] < 180) > 5


@pytest.mark.parametrize("direction", ["up", "down"])
@pytest.mark.parametrize("style", ["standard", "tablature_rhythm"])
def test_rhythmic_recipes_export_vectors_beams_tuplet_labels_and_technique_spans(
    direction: str, style: str,
) -> None:
    recipes = [
        RecipeInstance("staff_lines", {"x": 40, "y": 100, "width": 500, "count": 5,
                                       "spacing": 10}),
        RecipeInstance("ledger_line", {"x0": 50, "x1": 70, "y": 160}),
        RecipeInstance("stem_line", {"x": 64, "y0": 160, "y1": 125}),
        RecipeInstance("flag_stack", {"x": 64, "y": 125, "count": 3,
                                      "direction": direction}),
        RecipeInstance("beam_group", {"x0": 160, "x1": 230, "y0": 90, "y1": 86,
                                      "level": 2, "direction": direction}),
        RecipeInstance("tie_arc", {"x0": 280, "x1": 320, "y0": 135, "y1": 130}),
        RecipeInstance("slur_arc", {"x0": 335, "x1": 380, "y0": 140, "y1": 135}),
        RecipeInstance("tuplet_bracket", {"x0": 160, "x1": 230, "y": 60, "number": 3,
                                          "direction": direction, "style": style}),
        RecipeInstance("let_ring_span", {"x0": 50, "x1": 200, "y": 190}),
        RecipeInstance("palm_mute_span", {"x0": 260, "x1": 400, "y": 190}),
    ]
    scene = _scene(LayerGroup("music", recipe_instances=recipes, glyph_instances=[
        GlyphInstance("accidental_sharp", 410, 110, size=10),
        GlyphInstance("accidental_flat", 440, 110, size=10),
        GlyphInstance("accidental_natural", 470, 110, size=10),
    ]))
    svg = render_scene_to_svg(scene)
    assert "L.R." in svg and "P.M." in svg and ">3<" in svg
    with fitz.open(stream=render_scene_to_pdf_bytes(scene), filetype="pdf") as document:
        page = document[0]
        assert all(label in page.get_text() for label in ("L.R.", "P.M.", "3", "#", "b"))
        pixels = _pixels(page)
        for x0, y0, x1, y1 in ((48, 118, 75, 162), (158, 75, 232, 103),
                               (278, 128, 382, 155), (45, 180, 405, 195)):
            assert np.count_nonzero(pixels[y0:y1, x0:x1] < 200) > 10
