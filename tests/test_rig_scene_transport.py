"""The hardware adapter admits only exact reviewed payloads; no real Core is used."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import DeviceWriteTransport
from fretwise.rig_research import scene_transport as module
from fretwise.rig_research.scene_qualification import SceneTrialRefused, _compile
from tests.test_rig_qualification import SOURCE_ID, TARGET_ID
from tests.test_rig_scene_qualification import _plan, _seal


class SpyClient:
    """Record invocations and property writes without exposing network I/O."""

    def __init__(self) -> None:
        self.calls: list[object] = []
        self.result: object = True

    def invoke(self, path: str, method: str, arguments: list[object]) -> object:
        self.calls.append((path, method, deepcopy(arguments)))
        return self.result

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        self.calls.append((path, deepcopy(values)))


def setup_adapter(
    tmp_path: Path,
) -> tuple[module.CoreSceneTrialTransport, SpyClient, dict[str, object]]:
    path, plan = _plan(tmp_path)
    plan["mode"] = "hardware"
    _seal(path, plan)
    client = SpyClient()
    adapter = module.CoreSceneTrialTransport(cast(DeviceWriteTransport, client), plan)
    assert client.calls == []
    return adapter, client, plan


@pytest.mark.parametrize("rig_id", [SOURCE_ID, TARGET_ID])
def test_reviewed_guid_has_exact_native_arguments(tmp_path: Path, rig_id: str) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    assert adapter.load_rig(rig_id) is True
    assert client.calls == [("/Evil/API/Rigs", "loadRigConfirm", [rig_id, ""])]


@pytest.mark.parametrize("rig_id", ["", "elsewhere", "00000000-0000-4000-8000-000000000001"])
def test_other_guid_never_reaches_client(tmp_path: Path, rig_id: str) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    with pytest.raises(SceneTrialRefused):
        adapter.load_rig(rig_id)
    assert client.calls == []


@pytest.mark.parametrize("ack", [None, 1, "true", {}])
def test_ambiguous_acknowledgement_is_not_promoted(tmp_path: Path, ack: object) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    client.result = ack
    with pytest.raises(SceneTrialRefused):
        adapter.load_rig(TARGET_ID)
    assert len(client.calls) == 1


def test_negative_acknowledgement_reaches_engine_without_retry(tmp_path: Path) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    client.result = False
    assert adapter.load_rig(TARGET_ID) is False
    assert len(client.calls) == 1


@pytest.mark.parametrize("on", [True, False])
def test_only_amp_on_boolean_is_written(tmp_path: Path, on: bool) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    adapter.set_properties("/Evil/Engine/Patch/Amp", {"On": on})
    assert client.calls == [("/Evil/Engine/Patch/Amp", {"On": on})]


@pytest.mark.parametrize("path,values", [
    ("/Evil/Engine/Patch/Amp", {"On": 1}),
    ("/Evil/Engine/Patch/Amp", {"On": True, "Gain": 0.5}),
    ("/Evil/Engine/Patch/Cab", {"On": False}),
    ("/Evil/Engine/FootSwitch", {"LastScene": 1}),
    ("/Evil/Engine/FootSwitch", {"ModeNew1": 2}),
    ("/Evil/Engine/Settings/General", {"Bank": 1}),
])
def test_out_of_scope_writes_never_reach_client(
    tmp_path: Path, path: str, values: dict[str, object],
) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    with pytest.raises(SceneTrialRefused):
        adapter.set_properties(path, values)
    assert client.calls == []


def test_exact_footswitch_forward_and_inverse_only(tmp_path: Path) -> None:
    adapter, client, plan = setup_adapter(tmp_path)
    compiled = _compile(plan, require_ready=True)
    for payload in (compiled.payload, compiled.inverse):
        adapter.set_properties("/Evil/Engine/FootSwitch", payload)
    for payload in (
        {**compiled.payload, "ModeNew1": True},
        {**compiled.payload, "LastScene": 1},
        {**compiled.payload, "UserFootSwitchText1": "different"},
    ):
        with pytest.raises(SceneTrialRefused):
            adapter.set_properties("/Evil/Engine/FootSwitch", payload)
    assert len(client.calls) == 2


def test_fixture_plan_cannot_construct_hardware_adapter(tmp_path: Path) -> None:
    _, plan = _plan(tmp_path)
    client = SpyClient()
    with pytest.raises(SceneTrialRefused):
        module.CoreSceneTrialTransport(cast(DeviceWriteTransport, client), plan)
    assert client.calls == []


def test_reads_delegate_without_writer_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter, client, _ = setup_adapter(tmp_path)
    observed = {"raw": "preserved"}
    monkeypatch.setattr(module.CoreLoadOnlyTransport, "read_state", lambda self: observed)
    assert adapter.read_state() == observed
    assert client.calls == []
