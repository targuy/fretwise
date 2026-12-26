"""Manual response import must not commit against a replaced file inventory."""

from __future__ import annotations

import json
from copy import deepcopy
from typing import Any

import pytest
from fastapi.testclient import TestClient

from fretwise.web import device_routes
from tests.test_headrush_file_selectors import _FULL_INVENTORY, _NAM_PATH
from tests.test_headrush_library_web import _library_binding
from tests.test_headrush_library_web import library_client as library_client


def test_inventory_replaced_after_manual_validation_refuses_commit(
    library_client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    imported = library_client.post(
        "/api/devices/headrush/file-inventory", json=_FULL_INVENTORY
    )
    assert imported.status_code == 200
    target = device_routes._rig_file("Artist", "Song")
    assert not target.exists()
    inventory_path = device_routes._store_dir() / "file-inventory.json"
    replacement = deepcopy(_FULL_INVENTORY)
    replacement["entries"] = [
        entry for entry in replacement["entries"] if entry["path"] != _NAM_PATH
    ]
    original_parse = device_routes.parse_rig_response
    parsed = 0

    # The real parser receives heterogeneous JSON and keyword arguments. Preserve
    # that boundary while injecting a deterministic concurrent import afterward.
    def replace_after_validation(*args: Any, **kwargs: Any) -> Any:
        nonlocal parsed
        result = original_parse(*args, **kwargs)
        parsed += 1
        assert kwargs["file_inventory"] == _FULL_INVENTORY
        with device_routes._rig_store_lock:
            inventory_path.write_text(json.dumps(replacement), encoding="utf-8")
        return result

    monkeypatch.setattr(device_routes, "parse_rig_response", replace_after_validation)

    response = library_client.post("/api/devices/headrush/ingest", json={
        "artist": "Artist", "title": "Song", "response": _library_binding(), "save": True,
    })

    assert parsed == 1, "The binding must first pass against the original inventory"
    assert response.status_code == 409
    assert response.json()["detail"] == "Bibliothèque modifiée pendant la validation"
    assert json.loads(inventory_path.read_text(encoding="utf-8")) == replacement
    assert not target.exists(), "A stale manual proposal must never be registered"
