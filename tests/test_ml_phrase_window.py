"""Parity tests for the phrase_window fingering bundles (shadow models).

Both delivered bundles (v1 and v2) are exercised — they share the same 74-dim
feature contract and inference protocol; only the slot heads differ (GDS-026).

Two layers:

  1. Feature parity (no ONNX runtime) — ``build_window_feature_vector`` must
     reproduce every ``expected_features`` value in each calibration JSON to
     1e-6. This is the binding contract from GuitarDataSet (FW-015).
  2. Inference parity (skipped when onnxruntime or the bundle is absent) —
     the loaded six-head bundle reproduces the recorded ``model_output`` of
     the fully-pinned calibration cases, and selects the ground-truth
     anchor among the real candidates.

The two ``expected_features_partial`` cases pin only a subset of features;
GuitarDataSet's recorded ``model_output`` for them was produced by the raw
XGBoost fallback over the *full* (unpinned) vector, so only argmax agreement
(not bit-exact probabilities) is asserted for those.
"""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path

import pytest

from fretwise.ml import (
    NotePrediction,
    PhraseNote,
    apply_pinky_demotion,
    build_window_feature_vector,
    candidate_anchors,
    note_from_fretwise,
    phrase_window_feature_names,
    resolve_phrase_window_fingers,
)
from fretwise.ml.phrase_window import _PER_NOTE_KEYS, PAD_VALUE, WINDOW_SIZE
from fretwise.models import Finger, FingeringResult, FingeringState, NoteEvent

REPO_ROOT = Path(__file__).resolve().parents[1]
MODELS = Path(os.environ.get("FRETWISE_TEST_MODEL_DIR", str(REPO_ROOT / "data/models")))
VERSIONS = ("v1", "v2")

ATOL_FEATURE = 1e-6
ATOL_ONNX = 1e-4


@pytest.fixture(scope="module", params=VERSIONS)
def version(request: pytest.FixtureRequest) -> str:
    return str(request.param)


@pytest.fixture(scope="module")
def calibration(version: str) -> dict:
    path = MODELS / f"phrase_window_fingering_{version}_calibration.json"
    if not path.exists():
        pytest.skip(f"Calibration file missing: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def _to_notes(raw: list[dict]) -> list[PhraseNote]:
    """Build PhraseNotes from a calibration ``input_notes`` block.

    Calibration strings are already in the internal 0-based convention.
    """
    return [
        PhraseNote(
            string=n["string"],
            fret=n["fret"],
            pitch=n["midi"],
            onset=n["onset"],
            duration=n["duration"],
            is_chord_member=bool(n.get("is_chord_member")),
        )
        for n in raw
    ]


# ---------------------------------------------------------------------------
# Feature ordering / layout
# ---------------------------------------------------------------------------


def test_feature_names_count_is_74() -> None:
    names = phrase_window_feature_names()
    assert len(names) == 74
    assert len(names) == WINDOW_SIZE * len(_PER_NOTE_KEYS) + 14


def test_feature_names_match_spec_layout(version: str) -> None:
    spec_path = MODELS / f"phrase_window_fingering_{version}_spec.json"
    if not spec_path.exists():
        pytest.skip(f"Spec missing: {spec_path}")
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    layout = spec["feature_layout"]
    expected: list[str] = []
    for slot in range(spec["window_size"]):
        for key in layout["per_note_slot_features"]:
            expected.append(key.replace("{slot}", str(slot)))
    expected.extend(layout["window_level_features"])
    assert tuple(expected) == phrase_window_feature_names()
    assert layout["total_feature_count"] == 74


# ---------------------------------------------------------------------------
# Feature extraction parity vs calibration (binding contract)
# ---------------------------------------------------------------------------


def test_all_calibration_features_match(calibration: dict) -> None:
    names = phrase_window_feature_names()
    for ex in calibration["examples"]:
        notes = _to_notes(ex["input_notes"])
        fv = build_window_feature_vector(notes, ex["candidate_anchor"])
        # every feature name must be present, no extras
        assert set(fv.keys()) == set(names), ex["case_id"]
        expected = ex.get("expected_features") or ex.get("expected_features_partial")
        for key, value in expected.items():
            assert abs(fv[key] - value) <= ATOL_FEATURE, (
                f"{ex['case_id']}::{key} got {fv[key]} expected {value}"
            )


# ---------------------------------------------------------------------------
# Candidate-anchor generation
# ---------------------------------------------------------------------------


def test_candidate_anchors_union_then_median_reduction() -> None:
    # GDS-024 worked example: Django 7-7-5-7-5 → fretted {5,7} →
    # union {2,3,4,5,6,7} (6 > 4) → reduced to {lowest, highest, median=sorted[3]}.
    notes = [PhraseNote(1, f, 60, i, 1.0) for i, f in enumerate([7, 7, 5, 7, 5])]
    assert candidate_anchors(notes) == [2, 5, 7]


def test_candidate_anchors_union_no_reduction_at_four() -> None:
    # GDS-024 worked example: Apache {2,2,2,4,2} → union {1,2,3,4} (exactly 4,
    # no reduction). This is why anchor 4 is a valid candidate.
    notes = [PhraseNote(2, f, 50, i, 0.5) for i, f in enumerate([2, 2, 2, 4, 2])]
    assert candidate_anchors(notes) == [1, 2, 3, 4]


def test_candidate_anchors_clip_to_valid_range() -> None:
    # Single low fretted note 2 → {2,1} (0 and -1 clipped out), ≤4 so no reduction.
    notes = [PhraseNote(2, 2, 50, 0, 0.5), PhraseNote(2, 2, 50, 1, 0.5)]
    assert candidate_anchors(notes) == [1, 2]


def test_candidate_anchors_all_open_defaults_to_one() -> None:
    notes = [PhraseNote(0, 0, 64, 0, 1.0), PhraseNote(1, 0, 59, 1, 1.0)]
    assert candidate_anchors(notes) == [1]


# ---------------------------------------------------------------------------
# Padding
# ---------------------------------------------------------------------------


def test_short_window_pads_empty_slots() -> None:
    notes = [PhraseNote(1, 5, 64, 0, 1.0), PhraseNote(1, 7, 66, 1, 1.0)]
    fv = build_window_feature_vector(notes, candidate_anchor=5)
    # Slots 0,1 are real; 2,3,4 must be PAD in every per-note feature.
    for slot in (2, 3, 4):
        for key in _PER_NOTE_KEYS:
            assert fv[f"n{slot}_{key}"] == PAD_VALUE
    assert fv["win_num_notes"] == 2.0


def test_open_string_fret_rel_is_negative() -> None:
    # An open string in a fretted window has negative fret_rel_min/anchor.
    notes = [
        PhraseNote(0, 0, 64, 0, 1.0),   # open
        PhraseNote(2, 5, 60, 1, 1.0),   # fretted, min fret 5
    ]
    fv = build_window_feature_vector(notes, candidate_anchor=5)
    assert fv["n0_is_open"] == 1.0
    assert fv["n0_fret_rel_min"] == -5.0
    assert fv["n0_fret_rel_anchor"] == -5.0


def test_note_from_fretwise_subtracts_one() -> None:
    # FretWise string_num 1 (high e) → internal string 0.
    note = note_from_fretwise(string_num=1, fret=7, pitch=66, onset=0.0, duration=1.0)
    assert note.string == 0


# ---------------------------------------------------------------------------
# ONNX inference parity (gated on onnxruntime + bundle present)
# ---------------------------------------------------------------------------


def _load_model(version: str):
    pytest.importorskip("onnxruntime")
    manifest = MODELS / f"phrase_window_fingering_{version}_manifest.json"
    if not manifest.exists():
        pytest.skip(f"Bundle manifest missing: {manifest}")
    # The manifest is versioned, the .onnx files are not (see .gitignore).
    if not (MODELS / f"phrase_window_{version}_anchor_head.onnx").exists():
        pytest.skip(f"ONNX models of bundle {version} missing from {MODELS}")
    from fretwise.ml import LearnedPhraseWindowFingerer

    return LearnedPhraseWindowFingerer.from_model_dir(MODELS, version=version)


def test_bundle_reproduces_recorded_outputs(calibration: dict, version: str) -> None:
    """Cases with a recorded model_output must match it bit-for-bit.

    Witness cases (synthetic, ``model_output: null``) exist only to pin
    features and are skipped here.
    """
    model = _load_model(version)
    scored = [ex for ex in calibration["examples"] if ex.get("model_output") is not None]
    assert scored, "expected at least one case with a recorded model_output"
    for ex in scored:
        notes = _to_notes(ex["input_notes"])
        fv = build_window_feature_vector(notes, ex["candidate_anchor"])
        slot_probs, anchor_probs = model._run_bundle([fv])
        mo = ex["model_output"]
        assert abs(anchor_probs[0] - mo["anchor_probability"]) <= ATOL_ONNX, ex["case_id"]
        for slot, expected_slot in enumerate(mo["slot_finger_probs"]):
            for got, exp in zip(slot_probs[0][slot], expected_slot["probabilities"]):
                assert abs(got - exp) <= ATOL_ONNX, f"{ex['case_id']} slot{slot}"


def test_anchor_selection_picks_ground_truth(calibration: dict, version: str) -> None:
    """predict_window selects the correct anchor for the GT-anchor cases.

    Restricted to cases whose pinned anchor is the correct one
    (``expected_targets.anchor_correct``) and that carry a model_output —
    i.e. django/apache_2, not the deliberately-wrong or witness cases.
    """
    model = _load_model(version)
    gt_cases = [
        ex for ex in calibration["examples"]
        if ex.get("model_output") is not None
        and ex.get("expected_targets", {}).get("anchor_correct") is True
    ]
    assert gt_cases, "expected at least one correct-anchor case"
    for ex in gt_cases:
        notes = _to_notes(ex["input_notes"])
        prediction = model.predict_window(notes)
        assert ex["candidate_anchor"] in [a for a, _ in prediction.candidate_scores], ex["case_id"]
        assert prediction.anchor == ex["candidate_anchor"], ex["case_id"]
        assert len(prediction.slots) == len(notes)


def test_predict_sequence_covers_every_note_and_is_pure(
    calibration: dict, version: str
) -> None:
    model = _load_model(version)
    notes = _to_notes(calibration["examples"][0]["input_notes"]) * 2  # 10 notes
    before = copy.deepcopy(notes)
    predictions = model.predict_sequence(notes, stride=1)
    assert len(predictions) == len(notes)
    assert all(p.n_windows >= 1 for p in predictions)
    assert all(p.finger in {"open", "index", "middle", "ring", "pinky"} for p in predictions)
    assert notes == before  # input not mutated (shadow model is read-only)


def test_open_chord_slots_decode_open_strings(calibration: dict, version: str) -> None:
    """The open-E case decodes its two open strings as 'open'."""
    model = _load_model(version)
    ex = next(e for e in calibration["examples"] if e["case_id"] == "open_chord_E_anchor_1")
    notes = _to_notes(ex["input_notes"])
    fv = build_window_feature_vector(notes, ex["candidate_anchor"])
    slot_probs, _ = model._run_bundle([fv])
    # slots 0,1 are the open high-e and B strings.
    for slot in (0, 1):
        best = max(range(5), key=lambda c: slot_probs[0][slot][c])
        assert best == 0  # index 0 == "open"


# ---------------------------------------------------------------------------
# Production application: pinky demotion belt + melodic resolver (GDS-026 #63)
# ---------------------------------------------------------------------------


def _pred(finger: str, probs: tuple[float, ...], anchor: int) -> NotePrediction:
    return NotePrediction(
        finger=finger, probabilities=probs, anchor=anchor, entropy=0.0, n_windows=1,
    )


def _pw_note(fret: int, *, onset: float, has_legato: bool = False) -> PhraseNote:
    return PhraseNote(
        string=1, fret=fret, pitch=59 + fret, onset=onset, duration=1.0,
        has_legato=has_legato,
    )


_PINKY_RING_TOP2 = (0.01, 0.02, 0.02, 0.45, 0.50)  # pinky argmax, ring 2nd


def test_demotion_fires_on_anchor_plus_2_ring_top2() -> None:
    notes = [_pw_note(f, onset=float(i)) for i, f in enumerate([5, 6, 7])]
    preds = [
        _pred("index", (0.1, 0.6, 0.1, 0.1, 0.1), 5),
        _pred("middle", (0.1, 0.1, 0.6, 0.1, 0.1), 5),
        _pred("pinky", _PINKY_RING_TOP2, 5),  # fret 7 == anchor 5 + 2
    ]
    assert apply_pinky_demotion(preds, notes) == ["index", "middle", "ring"]


def test_demotion_skipped_when_fret_not_anchor_plus_2() -> None:
    notes = [_pw_note(f, onset=float(i)) for i, f in enumerate([5, 6, 8])]
    preds = [
        _pred("index", (0.1, 0.6, 0.1, 0.1, 0.1), 5),
        _pred("middle", (0.1, 0.1, 0.6, 0.1, 0.1), 5),
        _pred("pinky", _PINKY_RING_TOP2, 5),  # fret 8 == anchor+3 -> natural pinky
    ]
    assert apply_pinky_demotion(preds, notes)[2] == "pinky"


def test_demotion_skipped_with_legato_in_window() -> None:
    notes = [
        _pw_note(5, onset=0.0, has_legato=True),
        _pw_note(6, onset=1.0),
        _pw_note(7, onset=2.0),
    ]
    preds = [
        _pred("index", (0.1, 0.6, 0.1, 0.1, 0.1), 5),
        _pred("middle", (0.1, 0.1, 0.6, 0.1, 0.1), 5),
        _pred("pinky", _PINKY_RING_TOP2, 5),
    ]
    assert apply_pinky_demotion(preds, notes)[2] == "pinky"


def test_demotion_skipped_when_ring_below_half_pinky() -> None:
    notes = [_pw_note(f, onset=float(i)) for i, f in enumerate([5, 6, 7])]
    preds = [
        _pred("index", (0.1, 0.6, 0.1, 0.1, 0.1), 5),
        _pred("middle", (0.1, 0.1, 0.6, 0.1, 0.1), 5),
        _pred("pinky", (0.02, 0.05, 0.08, 0.25, 0.60), 5),  # ring < 0.5*pinky
    ]
    assert apply_pinky_demotion(preds, notes)[2] == "pinky"


class _StubFingerer:
    """Duck-typed stand-in returning fixed fingers for resolver tests."""

    def __init__(self, fingers: list[str]) -> None:
        self._fingers = fingers

    def predict_sequence(self, notes, stride: int = 1):
        uniform = (0.2, 0.2, 0.2, 0.2, 0.2)
        return [_pred(f, uniform, 1) for f in self._fingers[: len(notes)]]


def _result(
    i: int, fret: int, finger: Finger, *, onset: float | None = None,
) -> FingeringResult:
    event = NoteEvent(
        pitch=59 + fret, onset=float(i) if onset is None else onset,
        duration=1.0, tempo=120.0,
    )
    state = FingeringState(
        string_num=2, fret=fret, finger=finger, hand_position=max(1, fret - 1),
    )
    return FingeringResult(note_id=i, note_event=event, state=state, cost=0.0)


def test_resolver_overrides_melodic_fingers_and_counts() -> None:
    results = [
        _result(0, 5, Finger.INDEX),
        _result(1, 6, Finger.INDEX),
        _result(2, 7, Finger.RING),
    ]
    before = copy.deepcopy(results)
    stats: dict[str, int] = {}
    resolved = resolve_phrase_window_fingers(
        results, _StubFingerer(["index", "middle", "pinky"]),  # type: ignore[arg-type]
        stats_out=stats,
    )
    assert results == before
    assert [r.state.finger for r in resolved] == [
        Finger.INDEX, Finger.MIDDLE, Finger.PINKY,
    ]
    assert stats["phrase_window_applied"] == 2


def test_resolver_keeps_open_strings_and_rejects_open_on_fretted() -> None:
    results = [
        _result(0, 0, Finger.OPEN),
        _result(1, 6, Finger.MIDDLE),
        _result(2, 7, Finger.RING),
    ]
    before = copy.deepcopy(results)
    resolved = resolve_phrase_window_fingers(
        results, _StubFingerer(["pinky", "open", "index"]),  # type: ignore[arg-type]
    )
    assert results == before
    assert resolved[0].state.finger is Finger.OPEN   # fret 0 untouched
    assert resolved[1].state.finger is Finger.MIDDLE  # "open" on fretted ignored
    assert resolved[2].state.finger is Finger.INDEX


def test_resolver_skips_chord_onsets_and_short_runs() -> None:
    # Two notes share onset 0.0 (chord) -> only 2 melodic notes remain (< 3).
    results = [
        _result(0, 5, Finger.INDEX, onset=0.0),
        _result(1, 7, Finger.RING, onset=0.0),
        _result(2, 6, Finger.MIDDLE, onset=1.0),
        _result(3, 8, Finger.PINKY, onset=2.0),
    ]
    before = copy.deepcopy(results)
    resolved = resolve_phrase_window_fingers(
        results, _StubFingerer(["pinky", "pinky", "pinky", "pinky"]),  # type: ignore[arg-type]
    )
    assert results == before
    assert resolved == before
