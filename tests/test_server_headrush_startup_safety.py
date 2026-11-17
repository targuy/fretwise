"""Server startup and local inventory reads cannot exercise a device capability."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from fretwise.devices.headrush_core.client import CoreClient, CoreWriteClient
from fretwise.web import device_routes, settings
from fretwise.web.app import create_app


@pytest.mark.parametrize("write_flag", ["0", "1"])
def test_server_startup_and_local_inventory_never_construct_a_headrush_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, write_flag: str,
) -> None:
    """A persisted write opt-in cannot turn ordinary server readiness into hardware I/O."""
    attempted: list[str] = []

    def forbidden(*args: object, **kwargs: object) -> None:
        attempted.append("Core client constructed")
        raise AssertionError("Server startup/local inventory must not contact a HeadRush")

    monkeypatch.setattr(CoreClient, "__init__", forbidden)
    monkeypatch.setattr(CoreWriteClient, "__init__", forbidden)
    monkeypatch.setenv("FRETWISE_HEADRUSH_ALLOW_WRITE", write_flag)
    monkeypatch.setenv("FRETWISE_CORE_HOST", "192.0.2.1")
    monkeypatch.setenv("FRETWISE_REQUIRE_ML_MODELS", "0")
    monkeypatch.setenv("FRETWISE_DATA_DIR", str(tmp_path / "auth"))
    monkeypatch.setattr(settings, "_CONFIG_DIR", tmp_path / "config")
    monkeypatch.setattr(settings, "_CONFIG_FILE", tmp_path / "config/settings.json")
    monkeypatch.setattr(device_routes, "_BUNDLED_DIR", tmp_path / "headrush")
    (tmp_path / "rigs").mkdir()

    with TestClient(create_app(fixtures_dir=tmp_path, runtime_profile="server")) as client:
        assert client.get("/health/live").json() == {"status": "live"}
        assert client.get("/health/ready").status_code == 200
        runtime = client.get("/api/runtime").json()
        assert runtime["profile"] == "server"
        assert runtime["midi_output"] is False
        inventory = client.get("/api/devices/headrush/file-inventory")
        assert inventory.status_code == 200
        assert inventory.json()["available"] is False

    assert attempted == []
    assert not (tmp_path / "headrush/file-inventory.json").exists()
