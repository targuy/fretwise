"""Local library import, generation and review never contact an instrument."""

import asyncio
import json
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from fretwise.rig_ai.providers import GenerationResult
from fretwise.web import device_routes, rig_ai_routes
from tests.test_headrush_file_selectors import (
    _FULL_INVENTORY,
    _IR_PATH,
    _NAM_PATH,
    _binding,
    _catalog,
)


@pytest.fixture
def library_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setattr(device_routes, "_store_dir", lambda: tmp_path / "library")
    monkeypatch.setattr(device_routes, "_BUNDLED_DIR", tmp_path / "bundled")
    monkeypatch.setattr(device_routes, "_load_headrush_catalog", _catalog)

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("No instrument connection is allowed")

    monkeypatch.setattr(device_routes, "CoreClient", forbidden)
    monkeypatch.setattr(device_routes, "CoreWriteClient", forbidden)
    app = FastAPI()
    app.state.admin = True

    def require_admin(app: FastAPI) -> None:
        if not app.state.admin:
            raise HTTPException(403, "Admin privileges required")

    device_routes.register_device_routes(app, require_admin)
    return TestClient(app)


def _library_binding() -> dict[str, Any]:
    # Any is the firmware-defined JSON binding boundary used by the real parser.
    document = _binding(**{
        "Neural Amp Modeler": {"files": {"LoadedClone": _NAM_PATH}},
        "IR": {"files": {"IR": _IR_PATH}, "params": {"On": True}},
    })
    document["song"] = {"artist": "Artist", "title": "Song"}
    document["scenes"] = [
        {"name": "Base", "on": ["IR"]},
        {"name": "Dry", "off": ["IR"]},
    ]
    return document


def test_imported_inventory_reaches_prompt_and_ingest(library_client: TestClient) -> None:
    assert library_client.get("/api/devices/headrush/file-inventory").json()["available"] is False
    response = library_client.post("/api/devices/headrush/file-inventory", json=_FULL_INVENTORY)
    assert response.status_code == 200, response.text
    assert library_client.get("/api/devices/headrush/file-inventory").json()["files"] == 2
    prompt = library_client.get(
        "/api/devices/headrush/prompt", params={"artist": "Artist", "title": "Song"}
    )
    assert prompt.status_code == 200
    assert _NAM_PATH in prompt.text and _IR_PATH in prompt.text
    result = library_client.post("/api/devices/headrush/ingest", json={
        "artist": "Artist", "title": "Song", "response": _library_binding(),
    })
    assert result.status_code == 200, result.text
    view = result.json()["view"]
    assert view["applicable"]
    assert len(view["scenes"]) == 2
    assert any(block["files"].get("IR") == _IR_PATH for block in view["blocks"])


def test_file_binding_without_inventory_is_refused(library_client: TestClient) -> None:
    response = library_client.post("/api/devices/headrush/ingest", json={
        "artist": "Artist", "title": "Song", "response": _library_binding(),
    })
    assert response.status_code == 422


def test_inventory_import_requires_admin(library_client: TestClient) -> None:
    library_client.app.state.admin = False
    response = library_client.post("/api/devices/headrush/file-inventory", json=_FULL_INVENTORY)
    assert response.status_code == 403
    assert not (device_routes._store_dir() / "file-inventory.json").exists()


def test_invalid_inventory_preserves_previous_import(library_client: TestClient) -> None:
    assert library_client.post(
        "/api/devices/headrush/file-inventory", json=_FULL_INVENTORY
    ).status_code == 200
    path = device_routes._store_dir() / "file-inventory.json"
    before = path.read_bytes()
    invalid = deepcopy(_FULL_INVENTORY)
    invalid["device"]["device_name"] = "Other Core"
    assert library_client.post(
        "/api/devices/headrush/file-inventory", json=invalid
    ).status_code == 422
    assert path.read_bytes() == before


def test_import_rejects_duplicate_keys_and_excessive_size(library_client: TestClient) -> None:
    route = "/api/devices/headrush/file-inventory"
    assert library_client.post(route, content='{"entries":[],"entries":[]}').status_code == 422
    assert library_client.post(route, content=b" " * (4 * 1024 * 1024 + 1)).status_code == 413


def test_generation_uses_same_imported_inventory(
    library_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert library_client.post(
        "/api/devices/headrush/file-inventory", json=_FULL_INVENTORY
    ).status_code == 200
    calls: list[str] = []

    def generate(prompt: str) -> GenerationResult:
        calls.append(prompt)
        return GenerationResult(
            text=json.dumps(_library_binding()), provider="openai", model="fixture",
            sources=[], web_search=False,
        )

    monkeypatch.setattr(rig_ai_routes, "generate", generate)
    result = rig_ai_routes._generate_and_save("Artist", "Song", "")
    assert _NAM_PATH in calls[0]
    assert result["view"]["applicable"]


def test_inventory_summary_does_not_count_directories(library_client: TestClient) -> None:
    inventory = deepcopy(_FULL_INVENTORY)
    inventory["entries"].append({"kind": "directory", "path": "Impulse Responses/User"})
    result = library_client.post("/api/devices/headrush/file-inventory", json=inventory)
    assert result.status_code == 200
    assert result.json()["files"] == 2
    assert library_client.get("/api/devices/headrush/file-inventory").json()["files"] == 2


def test_inventory_stream_stops_before_reading_beyond_limit() -> None:
    events: list[str] = []

    async def receive() -> dict[str, Any]:
        events.append("chunk")
        if len(events) > 2:
            raise AssertionError("Body read continued after the limit")
        return {"type": "http.request", "body": b" " * (3 * 1024 * 1024), "more_body": True}

    request = Request({"type": "http", "method": "POST", "path": "/"}, receive=receive)
    with pytest.raises(HTTPException) as error:
        asyncio.run(device_routes._inventory_body(request))
    assert error.value.status_code == 413
    assert len(events) == 2


def test_inventory_replaced_during_generation_refuses_save(
    library_client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert library_client.post(
        "/api/devices/headrush/file-inventory", json=_FULL_INVENTORY
    ).status_code == 200

    def generate(prompt: str) -> GenerationResult:
        changed = deepcopy(_FULL_INVENTORY)
        changed["entries"] = [changed["entries"][1]]
        (device_routes._store_dir() / "file-inventory.json").write_text(json.dumps(changed))
        return GenerationResult(
            text=json.dumps(_library_binding()), provider="openai", model="fixture",
            sources=[], web_search=False,
        )

    monkeypatch.setattr(rig_ai_routes, "generate", generate)
    with pytest.raises(HTTPException) as error:
        rig_ai_routes._generate_and_save("Artist", "Song", "")
    assert error.value.status_code == 409
    assert not device_routes._rig_file("Artist", "Song").exists()


def test_view_uses_explicit_snapshot_without_reloading_inventory(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def forbidden(*args: object) -> None:
        raise AssertionError("The captured inventory must be reused")

    monkeypatch.setattr(device_routes, "_load_file_inventory", forbidden)
    view = device_routes._rig_view(
        _library_binding(), _catalog(), file_inventory=_FULL_INVENTORY
    )
    assert view["applicable"]
