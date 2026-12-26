"""Persistence boundary failures exercised solely against in-memory transports."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from fretwise.devices.headrush_core.bindings import BindingStore
from fretwise.devices.headrush_core.plan import build_plan
from fretwise.devices.headrush_core.provision import provision_rig
from fretwise.devices.headrush_core.pusher import (
    WRITE_ENV_VAR,
    DeviceBusy,
    VerificationFailed,
    apply_plan,
)
from tests import test_headrush_file_selectors as files
from tests.test_headrush_scene_application_regressions import (
    ProvisionTransport,
    _apply,
    _document,
)
from tests.test_headrush_scenes import WriteTransport, _catalog


@pytest.fixture(autouse=True)
def writable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(WRITE_ENV_VAR, "1")


def _persisted_store(tmp_path: Path) -> BindingStore:
    report = _apply(build_plan(_document(), _catalog()), WriteTransport(), save=True)
    assert report.saved and report.scene_properties
    store = BindingStore(tmp_path / "bindings.json")
    store.record(
        "Test artist", "Test song", rig_id="guid", rig_name="#FW - test",
        binding_hash="verified-binding", app_version="5.2.0.2a405ee",
        scene_properties=report.scene_properties,
    )
    store.save()
    return store


def test_incomplete_persisted_ownership_refuses_load_without_repairing_file(
    tmp_path: Path,
) -> None:
    store = _persisted_store(tmp_path)
    payload = json.loads(store.path.read_text(encoding="utf-8"))
    # Model an older/partially edited manifest that lost a hidden action field.
    del payload["rigs"][0]["sceneProperties"]["1"]["State2SceneMIDIOut1"]
    store.path.write_text(json.dumps(payload), encoding="utf-8")
    before = store.path.read_bytes()

    with pytest.raises(ValueError, match="ownership.*State2SceneMIDIOut1"):
        BindingStore.load(store.path)

    assert store.path.read_bytes() == before


def test_mutated_local_ownership_refuses_save_and_preserves_previous_record(
    tmp_path: Path,
) -> None:
    store = _persisted_store(tmp_path)
    before = store.path.read_bytes()
    entry = store.get("Test artist", "Test song")
    assert entry is not None
    entry.scene_properties["1"]["SceneNumberOfStates1"] = 2

    with pytest.raises(ValueError, match="ownership.*deux états"):
        store.save()

    assert store.path.read_bytes() == before
    recovered = BindingStore.load(store.path).get("Test artist", "Test song")
    assert recovered is not None
    assert recovered.scene_properties["1"]["SceneNumberOfStates1"] == 1


@pytest.mark.parametrize("changed", ["loadedID", "loadedName"])
def test_positive_reload_ack_with_wrong_identity_never_records_ownership(
    tmp_path: Path, changed: str,
) -> None:
    class WrongReloadIdentity(ProvisionTransport):
        # Any preserves the firmware transport's heterogeneous JSON boundary.
        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, method, arguments)
            if method == "loadRigConfirm":
                self._values["/Evil/API/Rigs"][changed] = "different-after-reload"
                assert result is True
            return result

    transport = WrongReloadIdentity()
    store = BindingStore(tmp_path / "bindings.json")

    with pytest.raises((DeviceBusy, VerificationFailed), match="GUID|identité"):
        provision_rig(
            _document(), _catalog(), transport, store, known=None,
            confirm=True, settle_s=0.0, load_wait_s=0.0,
        )

    assert store.entries == {} and not store.path.exists()
    assert sum(method == "saveRigAs" for _, method, _ in transport.calls) == 1
    assert sum(method == "loadRigConfirm" for _, method, _ in transport.calls) == 1


def test_loaded_file_with_ignored_volume_restoration_never_saves() -> None:
    class CannotRestoreVolume(files.WriteTransport):
        # Any preserves the firmware transport's heterogeneous JSON boundary.
        def set_properties(self, path: str, values: dict[str, Any]) -> None:
            if path.endswith("/Output") and values.get("RigVolume") == 0.8:
                self.writes.append((path, dict(values)))
                return
            super().set_properties(path, values)

    transport = CannotRestoreVolume()
    catalog = files._catalog()
    plan = build_plan(
        files._binding(**{"Neural Amp Modeler": {"files": {"LoadedClone": files._NAM_PATH}}}),
        catalog, file_inventory=files._FULL_INVENTORY,
    )
    assert plan.is_applicable

    with pytest.raises(VerificationFailed, match="niveau du rig non rétabli"):
        apply_plan(
            plan, catalog, transport, dry_run=False, confirm=True, save=True,
            settle_s=0.0, file_timeout_s=0.2, file_poll_s=0.001,
        )

    nam = transport.properties("/Evil/Engine/Patch/Neural_Amp_Modeler")
    assert nam["LoadedClone"] == files._NAM_PATH and nam["FileMissing"] == ""
    assert transport.properties("/Evil/Engine/Patch/Output")["RigVolume"] == 0.0
    assert not any(method in {"saveRig", "saveRigAs"} for _, method, _ in transport.calls)
