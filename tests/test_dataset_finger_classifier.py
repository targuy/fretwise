"""Focused regression tests for dataset chord-finger constraint handling."""

from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pytest

from fretwise.dataset.inference.finger_classifier import ChordFingerClassifier


def test_duplicate_fingers_on_different_frets_are_reassigned() -> None:
    """Constraint pass must group each finger's note/fret pairs correctly."""
    classifier = object.__new__(ChordFingerClassifier)

    actual = classifier._fix_duplicate_fingers([(0, 2), (1, 5)], [0, 0])

    assert actual == [0, 1]


def test_inference_rejects_non_integral_class_outputs() -> None:
    """A malformed ONNX result must not be silently truncated to finger ids."""
    classifier = object.__new__(ChordFingerClassifier)
    classifier.session = SimpleNamespace(run=lambda *_args: [np.array([1.5])])
    classifier.input_name = "features"

    with pytest.raises(TypeError, match="integer class indices"):
        classifier._infer(np.zeros((1, 24), dtype=np.float32))
