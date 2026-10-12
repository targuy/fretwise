"""Exercise firmware compatibility through the FretWise and Studio HTTP flows.

The device, catalog and persistent store are isolated. These tests never contact
an instrument; every simulated mutation is recorded, including rig loading.
"""

from __future__ import annotations

import copy
import time
from pathlib import Path
from typing import Any  # Device RPC and HTTP payloads contain heterogeneous JSON values.

import pytest
from fastapi.testclient import TestClient

from fretwise.devices.headrush_core.catalog import (
    CATALOG_SCHEMA_VERSION,
    BlockSchema,
    Catalog,
    ParamSchema,
)
from fretwise.devices.headrush_core.studio import create_studio_app
from fretwise.web import device_routes, settings
from fretwise.web.app import create_app

_SONG = {"artist": "Firmware Test", "title": "Existing Rig"}
_PUSH = "/api/devices/headrush/push"
_AMP = "/Evil/Engine/Patch/Amp"


@pytest.fixture
def catalog() -> Catalog:
    """Describe one existing block using the old firmware's parameter contract."""
    return Catalog(
        schema_version=CATALOG_SCHEMA_VERSION,
        app_version="5.1.0.2a63755",
        device_name="HeadRush Core_3570",
        product="HV01",
        module_types=("Empty Slot", "Amp"),
        categories=("Amp",),
        category_blocks={"Amp": ("Amp",)},
        blocks=(
            BlockSchema(
                name="Amp",
                path=_AMP,
                params=(
                    ParamSchema(
                        name="GainA",
                        type="number",
                        minimum=0.0,
                        maximum=100.0,
                        default=0.0,
                        unit_format="%.1f",
                        grid=1.0,
                        normalize_algo=0,
                    ),
                ),
            ),
        ),
    )


class _UpdatedCore:
    """Simulate a firmware update while retaining the existing module contract."""

    def __init__(self) -> None:
        self.props: dict[str, dict[str, Any]] = {
            "/Evil/Gui": {
                "AppVersion": "5.2.0.2a405ee",
                "DeviceName": "HeadRush Core_3570",
            },
            "/Evil/API/Blocks": {"ModuleTypes": ["Empty Slot", "Amp"]},
            "/Evil/API/Rigs": {
                "product": "HV01",
                "AllRigIds": ["id-hand", "id-scratch"],
                "AllRigNames": ["Personal Rig", "#FW - SCRATCH"],
                "loadedID": "id-hand",
                "loadedName": "Personal Rig",
                "dirty": False,
                "availableProgMIDICC": list(range(128)),
            },
            "/Evil/API/RigSaveDialog": {"displayDialog": False},
            "/Evil/Engine/Patch/Chain": {f"ModuleType{slot}": 0 for slot in range(1, 15)},
            _AMP: {"GainA": 0.0},
        }
        self.schemas: dict[str, dict[str, Any]] = {
            _AMP: {
                "properties": {
                    "GainA": {
                        "type": "number",
                        "minimum": 0.0,
                        "maximum": 100.0,
                        "x-options": {
                            "default": 0.0,
                            "format": "%.1f",
                            "grid": 1.0,
                            "normalizeAlgo": 0,
                        },
                    },
                },
            },
        }
        self.meta_reads: list[str] = []
        self.mutations: list[tuple[str, str, object]] = []

    def properties(self, path: str) -> dict[str, Any]:
        """Return independent current state, as the HTTP client does."""
        return copy.deepcopy(self.props.get(path, {}))

    def meta(self, path: str) -> dict[str, Any]:
        """Record metadata reads separately from writes."""
        self.meta_reads.append(path)
        return copy.deepcopy(self.schemas.get(path, {}))

    def subtree(self, path: str) -> dict[str, Any]:
        """Expose the same metadata for read-only subtree consumers."""
        return {
            key: {"meta": copy.deepcopy(schema), "value": self.properties(key)}
            for key, schema in self.schemas.items()
            if key.startswith(path)
        }

    def query(self, path: str, method: str, arguments: list[Any]) -> Any:
        """Fail on unexpected reads rather than consulting real hardware."""
        raise AssertionError(f"Unexpected query: {path}/{method} {arguments!r}")

    def set_properties(self, path: str, values: dict[str, Any]) -> None:
        """Record every PUT and update the simulated state."""
        self.mutations.append((path, "put", copy.deepcopy(values)))
        self.props.setdefault(path, {}).update(values)

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        """Simulate loading, editing and promoting the generated rig."""
        self.mutations.append((path, method, copy.deepcopy(arguments)))
        rigs = self.props["/Evil/API/Rigs"]
        if method == "loadRigConfirm":
            index = rigs["AllRigIds"].index(arguments[0])
            rigs["loadedID"] = arguments[0]
            rigs["loadedName"] = rigs["AllRigNames"][index]
        elif method == "setModuleTypeInternal":
            self.props[path][f"ModuleType{arguments[0] + 1}"] = arguments[1]
        elif method == "saveRigAs":
            rigs["AllRigIds"].append("id-created")
            rigs["AllRigNames"].append(arguments[0])
            rigs["loadedID"] = "id-created"
            rigs["loadedName"] = arguments[0]
        elif method != "saveRig":
            raise AssertionError(f"Unexpected mutation: {path}/{method} {arguments!r}")
        return True


@pytest.fixture
def core(monkeypatch: pytest.MonkeyPatch) -> _UpdatedCore:
    """Replace both transport factories so no test can reach the LAN."""
    fake = _UpdatedCore()
    monkeypatch.setattr(device_routes, "make_read_client", lambda host: fake)
    monkeypatch.setattr(device_routes, "make_write_client", lambda host: fake)
    monkeypatch.setattr(time, "sleep", lambda seconds: None)
    return fake


@pytest.fixture(params=("fretwise", "studio"))
def client(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    catalog: Catalog,
    core: _UpdatedCore,
) -> TestClient:
    """Run the shared flow in each application with isolated settings and data."""
    document = {
        "schemaVersion": "fretwise.device.binding.v1",
        "device": {"deviceId": "headrush-core", "appVersion": catalog.app_version},
        "song": dict(_SONG),
        "rig": {"name": "#FW - Firmware Test - Existing Rig"},
        "blocks": [{"module": "Amp", "params": {"GainA": 62}}],
    }
    monkeypatch.setattr(settings, "_CONFIG_DIR", tmp_path)
    monkeypatch.setattr(settings, "_CONFIG_FILE", tmp_path / "config.json")
    monkeypatch.setattr(device_routes, "_configured_host", lambda: "headrush-test.invalid")
    monkeypatch.setattr(device_routes, "_load_headrush_catalog", lambda: catalog)
    monkeypatch.setattr(device_routes, "_read_rig", lambda artist, title: (document, "store"))
    monkeypatch.setattr(device_routes, "_binding_stores", lambda: [])
    monkeypatch.setattr(device_routes, "_store_dir", lambda: tmp_path)
    monkeypatch.setattr(device_routes, "_write_enabled", lambda: True)
    app = create_app() if request.param == "fretwise" else create_studio_app(
        allowed_hosts={"testserver"}
    )
    return TestClient(app)


def _preview(client: TestClient) -> dict[str, Any]:
    response = client.post(_PUSH, json=_SONG)
    assert response.status_code == 200, response.text
    return dict(response.json())


@pytest.mark.parametrize("endpoint", ("status", "device"))
def test_device_status_reports_compatible_catalog_after_update(
    client: TestClient, core: _UpdatedCore, endpoint: str
) -> None:
    """Version provenance remains factual while communication stays available."""
    response = client.get(f"/api/devices/headrush/{endpoint}")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["reachable"] is True
    assert payload["appVersion"] == "5.2.0.2a405ee"
    assert payload["firmwareMatches"] is False
    assert payload["catalogCompatible"] is True
    assert payload["compatibilityErrors"] == []
    assert core.mutations == []


def test_push_preview_checks_written_parameters_without_mutating(
    client: TestClient, core: _UpdatedCore
) -> None:
    """A compatible update permits preview and reads the intended block schema."""
    preview = _preview(client)
    assert preview["applicable"] is True
    assert preview["device"]["catalogCompatible"] is True
    assert preview["device"]["compatibilityErrors"] == []
    assert _AMP in core.meta_reads
    assert core.mutations == []


@pytest.mark.parametrize("change", ("module_index", "missing_metadata", "parameter_range"))
def test_push_preview_reports_actual_incompatibilities(
    client: TestClient, core: _UpdatedCore, change: str
) -> None:
    """A changed or missing write contract cannot masquerade as compatible."""
    if change == "module_index":
        core.props["/Evil/API/Blocks"]["ModuleTypes"].insert(1, "New Block")
    elif change == "missing_metadata":
        core.schemas.pop(_AMP)
    else:
        core.schemas[_AMP]["properties"]["GainA"]["maximum"] = 200.0
    device = _preview(client)["device"]
    assert device["reachable"] is True
    assert device["catalogCompatible"] is False
    assert device["compatibilityErrors"]
    assert core.mutations == []


def test_push_apply_still_requires_confirmation_after_compatible_update(
    client: TestClient, core: _UpdatedCore
) -> None:
    """Compatibility does not replace explicit confirmation of the reviewed plan."""
    preview = _preview(client)
    response = client.post(_PUSH, json={**_SONG, "apply": True, "token": preview["token"]})
    assert response.status_code == 400
    assert core.mutations == []


def test_push_apply_rechecks_contract_before_loading_any_rig(
    client: TestClient, core: _UpdatedCore
) -> None:
    """A valid preview cannot authorize writes after the live metadata drifts."""
    preview = _preview(client)
    assert preview["device"]["catalogCompatible"] is True
    core.schemas[_AMP]["properties"]["GainA"]["maximum"] = 200.0
    response = client.post(
        _PUSH,
        json={**_SONG, "apply": True, "confirm": True, "token": preview["token"]},
    )
    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == "write_refused"
    assert core.props["/Evil/API/Rigs"]["loadedID"] == "id-hand"
    assert core.mutations == []


def test_confirmed_push_uses_existing_catalog_after_compatible_update(
    client: TestClient, core: _UpdatedCore, tmp_path: Path
) -> None:
    """The confirmed flow creates and verifies the rig with the original catalog."""
    preview = _preview(client)
    response = client.post(
        _PUSH,
        json={**_SONG, "apply": True, "confirm": True, "token": preview["token"]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["ok"] is True
    assert response.json()["rigId"] == "id-created"
    assert core.props[_AMP]["GainA"] == pytest.approx(0.62)
    assert core.props["/Evil/Engine/Patch/Chain"]["ModuleType6"] == 1
    assert (tmp_path / "bindings.json").is_file()
