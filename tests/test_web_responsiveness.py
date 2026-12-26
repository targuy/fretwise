"""Heavy routes must leave the event loop free for the other requests."""

from __future__ import annotations

import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from fretwise.models import NoteEvent
from fretwise.web import app as web_app

# Only reached when a route blocks the loop: the fake work then gives up.
_GIVE_UP_SECONDS = 5.0


@pytest.mark.parametrize(
    ("method", "url", "work"),
    [
        ("GET", "/api/export/pdf/song.gp", "_render_legacy_pdf_payload"),
        ("GET", "/api/notes/song.gp", "_run_legacy_pipeline"),
        ("POST", "/api/review/song.gp/choice", "_run_legacy_pipeline"),
    ],
)
def test_other_requests_during_heavy_route_are_answered(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, method: str, url: str, work: str,
) -> None:
    (tmp_path / "song.gp").touch()
    started, release = threading.Event(), threading.Event()
    released: list[bool] = []

    def busy(*_args: Any, **_kwargs: Any) -> Any:
        started.set()
        released.append(release.wait(_GIVE_UP_SECONDS))
        raise HTTPException(500, "end of the fake work")

    events = [NoteEvent(pitch=64, onset=0.0, duration=1.0, tempo=120.0)]
    monkeypatch.setattr(
        web_app, "_load_adapter_and_events", lambda *_a, **_k: (object(), events),
    )
    monkeypatch.setattr(web_app, "_track_kind", lambda *_a: web_app.KIND_GUITAR)
    monkeypatch.setattr(web_app, work, busy)

    body = {"chosen": [{"note_id": 0}]} if method == "POST" else None
    with (
        TestClient(web_app.create_app(tmp_path)) as client,
        ThreadPoolExecutor(max_workers=1) as pool,
    ):
        heavy = pool.submit(client.request, method, url, json=body)
        assert started.wait(_GIVE_UP_SECONDS)
        response = client.get("/api/files")
        release.set()
        heavy.result(timeout=_GIVE_UP_SECONDS)

    assert response.status_code == 200
    assert released == [True], "the event loop was blocked until the heavy work ended"


@pytest.mark.parametrize(
    ("loader", "model_class", "slot"),
    [
        ("_get_chord_finger_classifier", "LearnedChordFingerClassifier",
         "_CHORD_FINGER_CLASSIFIER"),
        ("_get_player_cost_model", "LearnedPlayerCost", "_PLAYER_COST_MODEL"),
    ],
)
def test_model_loader_concurrent_first_calls_return_same_model(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, loader: str, model_class: str, slot: str,
) -> None:
    for name in ("finger_classifier.onnx", "transition_cost_v3.onnx"):
        (tmp_path / name).touch()
    loading, finish = threading.Event(), threading.Event()
    model = object()

    def slow_model(*_args: Any) -> object:
        loading.set()
        finish.wait(_GIVE_UP_SECONDS)
        return model

    monkeypatch.setattr(web_app, "resolve_model_dir", lambda: tmp_path)
    monkeypatch.setattr(f"fretwise.ml.{model_class}", slow_model)
    monkeypatch.setattr(web_app, slot, None)
    monkeypatch.setattr(web_app, f"{slot}_LOADED", False)
    load: Callable[[], object | None] = getattr(web_app, loader)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(load)
        assert loading.wait(_GIVE_UP_SECONDS)
        second = pool.submit(load)
        with pytest.raises(TimeoutError):
            second.result(timeout=0.2)
        finish.set()
        assert first.result(_GIVE_UP_SECONDS) is model
        assert second.result(_GIVE_UP_SECONDS) is model
