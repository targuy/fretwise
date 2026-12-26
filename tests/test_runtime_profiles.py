"""Runtime profile contract for desktop and NAS/server deployments."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from fretwise.runtime import resolve_runtime_capabilities
from fretwise.web import settings as web_settings
from fretwise.web.app import create_app

# The .onnx files are delivered separately and git-ignored, so a plain checkout (CI)
# has the manifest but not the models.
requires_onnx_models = pytest.mark.skipif(
    not (Path(__file__).resolve().parents[1] / "data/models/finger_classifier.onnx").is_file(),
    reason="production ONNX models are not in this checkout",
)


def _server_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("FRETWISE_REQUIRE_ML_MODELS", raising=False)
    monkeypatch.setattr(web_settings, "_CONFIG_DIR", tmp_path / ".fretwise")
    monkeypatch.setattr(web_settings, "_CONFIG_FILE", tmp_path / ".fretwise" / "config.json")
    (tmp_path / "rigs").mkdir()
    return TestClient(create_app(fixtures_dir=tmp_path, runtime_profile="server"))


def test_runtime_profiles_are_explicit_and_unknown_profile_fails_closed() -> None:
    desktop = resolve_runtime_capabilities("desktop")
    server = resolve_runtime_capabilities("server")

    assert desktop.midi_output is True
    assert server.midi_output is False
    with pytest.raises(ValueError, match="desktop.*server"):
        resolve_runtime_capabilities("typo")


def test_server_profile_reports_disabled_pc_capabilities(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)

    response = client.get("/api/runtime")

    assert response.status_code == 200
    payload = response.json()
    assert payload["profile"] == "server"
    assert payload["midi_output"] is False


@requires_onnx_models
def test_server_profile_reports_the_production_models(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)

    assert client.get("/api/runtime").json()["fingering_ml"] == {
        "available": True,
        "version": "fingering-production-2026-08-20",
        "engine": "onnxruntime-cpu",
    }


def test_server_profile_rejects_midi_endpoint_with_stable_503(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)

    response = client.get("/api/rig-bank/midi-outputs")

    assert response.status_code == 503
    assert response.json()["detail"] == {
        "code": "feature_disabled",
        "capability": "midi_output",
        "runtime_profile": "server",
    }


def test_automated_rig_generation_is_not_a_web_runtime_route(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)

    response = client.post("/api/rig/generate", json={"artist": "A", "title": "B"})

    assert response.status_code == 405
    assert "/api/rig/generate" not in client.get("/openapi.json").json()["paths"]


def test_server_profile_keeps_midi_dry_run_but_blocks_hardware_send(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)
    profile = {
        "id": "server-preview",
        "name": "Server Preview",
        "program": 12,
    }
    assert client.post("/api/rig-bank/profile", json=profile).status_code == 200

    preview = client.post(
        "/api/rig-bank/activate",
        json={"profile_id": "server-preview", "dry_run": True},
    )
    send = client.post(
        "/api/rig-bank/activate",
        json={"profile_id": "server-preview", "dry_run": False},
    )

    assert preview.status_code == 200
    assert preview.json()["sent"] is False
    assert send.status_code == 503
    assert send.json()["detail"]["capability"] == "midi_output"


def test_control_surface_defaults_to_safe_dry_run_in_server_profile(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)
    profile = {"id": "surface-preview", "name": "Surface Preview", "program": 8}
    assert client.post("/api/rig-bank/profile", json=profile).status_code == 200

    preview = client.post(
        "/api/control-surface/gp180/action",
        json={"action_id": "gp180.profile.surface-preview"},
    )
    send = client.post(
        "/api/control-surface/gp180/action",
        json={"action_id": "gp180.profile.surface-preview", "dry_run": False},
    )

    assert preview.status_code == 200
    assert preview.json()["dry_run"] is True
    assert preview.json()["sent"] is False
    assert send.status_code == 503
    assert send.json()["detail"]["capability"] == "midi_output"


def test_health_live_reports_live(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    live = _server_client(tmp_path, monkeypatch).get("/health/live")

    assert live.status_code == 200
    assert live.json() == {"status": "live"}


@requires_onnx_models
def test_health_ready_reports_cpu_model_readiness(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ready = _server_client(tmp_path, monkeypatch).get("/health/ready")

    assert ready.status_code == 200
    assert ready.json()["status"] == "ready"
    assert ready.json()["fingering_ml"]["engine"] == "onnxruntime-cpu"


def _standalone_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.delenv("FRETWISE_REQUIRE_ML_MODELS", raising=False)
    monkeypatch.setattr(web_settings, "_CONFIG_DIR", tmp_path / ".fretwise")
    monkeypatch.setattr(web_settings, "_CONFIG_FILE", tmp_path / ".fretwise" / "config.json")
    return TestClient(create_app(fixtures_dir=tmp_path, runtime_profile="standalone"))


def test_rig_tools_only_standalone_profile_leaves_them_to_rig_studio() -> None:
    assert resolve_runtime_capabilities("desktop").rig_tools is True
    assert resolve_runtime_capabilities("server").rig_tools is True
    assert resolve_runtime_capabilities("standalone").rig_tools is False


@pytest.mark.parametrize(
    "path",
    [
        "/api/devices",
        "/api/rig-ai/settings",
        "/api/rig-bank/midi-outputs",
        "/api/rigstudio/state",
        "/headrush-research",
        "/headrush-workbench",
    ],
)
def test_standalone_profile_rig_routes_are_not_served(
    path: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _standalone_client(tmp_path, monkeypatch)

    assert client.get(path).status_code == 404


def test_standalone_profile_score_features_stay_available(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _standalone_client(tmp_path, monkeypatch)

    runtime = client.get("/api/runtime").json()
    page = client.get("/")

    assert runtime["profile"] == "standalone"
    assert runtime["rig_tools"] is False
    assert client.get("/api/files").status_code == 200
    assert client.get("/api/soundfonts").status_code == 200
    assert '<html lang="en" data-rig-tools="off">' in page.text
    assert "microphone=(self)" in page.headers["permissions-policy"]


def test_server_profile_page_keeps_rig_tools(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _server_client(tmp_path, monkeypatch)

    assert "data-rig-tools" not in client.get("/").text
    assert client.get("/api/devices").status_code != 404
