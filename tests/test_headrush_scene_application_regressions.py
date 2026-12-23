"""Adversarial scene ownership, mutation isolation, and persistence regressions."""

from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest

from fretwise.devices.headrush_core.bindings import BindingStore, binding_hash
from fretwise.devices.headrush_core.plan import Plan, build_plan
from fretwise.devices.headrush_core.provision import load_rig, provision_rig
from fretwise.devices.headrush_core.pusher import (
    WRITE_ENV_VAR,
    DeviceBusy,
    VerificationFailed,
    WriteRefused,
    apply_plan,
    plan_token,
    promote_loaded_rig,
    set_program_change,
)
from fretwise.devices.headrush_core.scene_ownership import (
    neutral_assignment,
    scene_manifest,
    validate_scene_manifest,
)
from fretwise.devices.headrush_core.scenes import FOOTSWITCH_PATH
from tests import test_headrush_file_selectors as files
from tests.test_headrush_scenes import WriteTransport, _binding, _catalog, _unused_footswitch


@pytest.fixture(autouse=True)
def writable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(WRITE_ENV_VAR, "1")


def _document(*, label: str = "Solo", active: bool = True) -> dict[str, Any]:
    result = _binding({"name": label, "on" if active else "off": ["BBD Delay"]})
    result["song"] = {"artist": "Test artist", "title": "Test song"}
    return result


def _apply(plan: Plan, transport: WriteTransport, *, save: bool = False) -> Any:
    assert plan.errors == [], plan.errors
    return apply_plan(
        plan, _catalog(), transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0, save=save,
    )


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("SceneNumberOfStates1", 2),
        ("State2Scene1_3_Mode", 1),
        ("Scene1Slot3Preset", "Hand-made preset"),
        ("State2Scene1Slot3Preset", "Hand-made preset"),
        ("SceneDoubleSwitch1", 1),
        ("State2SceneDoubleSwitch1", 1),
        ("ScenePathSwitch1", 1),
        ("State2ScenePathSwitch1", 1),
        ("SceneExtAmp1", 1),
        ("State2SceneExtAmp1", 1),
        ("SceneMIDIOut1", "CC 99"),
        ("State2SceneMIDIOut1", "CC 99"),
        ("Operation1", "On"),
        ("ModeSkipHold1", True),
    ],
)
def test_identical_scene_still_checks_hidden_actions(key: str, value: object) -> None:
    plan = build_plan(_document(), _catalog())
    observed = _unused_footswitch()
    observed.update(plan.scenes[0].properties)
    observed[key] = value
    transport = WriteTransport(observed)

    with pytest.raises(WriteRefused):
        _apply(plan, transport)

    assert transport.writes == [] and transport.calls == []


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("SceneNumberOfStates1", True), ("ModeNew1", False),
        ("Scene1_1_Mode", True), ("State2Scene1_1_Mode", False),
        ("Scene1_1_Mode", 99), ("UserFootSwitchText1", None),
        ("ScenePathSwitch1", False),
    ],
)
def test_mistyped_native_configuration_refuses_without_writes(key: str, value: object) -> None:
    transport = WriteTransport()
    transport._values[FOOTSWITCH_PATH][key] = value

    with pytest.raises(WriteRefused, match="type|invalide|inconnu"):
        _apply(build_plan(_document(), _catalog()), transport)

    assert transport.writes == [] and transport.calls == []


@pytest.mark.parametrize("damage", ["absent", "missing_property", "changed_type"])
def test_incomplete_or_changed_metadata_refuses_without_writes(damage: str) -> None:
    class WrongMetadata(WriteTransport):
        def meta(self, path: str) -> dict[str, Any]:
            result = super().meta(path)
            if path == FOOTSWITCH_PATH:
                if damage == "absent":
                    return {}
                if damage == "missing_property":
                    del result["properties"]["SceneMIDIOut1"]
                else:
                    result["properties"]["ModeNew1"]["type"] = "boolean"
            return result

    transport = WrongMetadata()

    with pytest.raises(WriteRefused, match="métadonnées"):
        _apply(build_plan(_document(), _catalog()), transport)

    assert transport.writes == [] and transport.calls == []


@pytest.mark.parametrize("key", list(neutral_assignment(1)))
def test_absent_native_configuration_refuses_before_any_write(key: str) -> None:
    observed = _unused_footswitch()
    del observed[key]
    transport = WriteTransport(observed)

    with pytest.raises(WriteRefused, match="absent|inconnu"):
        _apply(build_plan(_document(), _catalog()), transport)

    assert transport.writes == [] and transport.calls == []


@pytest.mark.parametrize("present", [False, True])
@pytest.mark.parametrize("key", ["SceneNewAction1", "State2SceneNewAction1"])
def test_unknown_native_property_is_not_assumed_safe(present: bool, key: str) -> None:
    class FutureFirmware(WriteTransport):
        def meta(self, path: str) -> dict[str, Any]:
            if path == FOOTSWITCH_PATH:
                result = super().meta(path)
                result["properties"][key] = {"type": "string"}
                return result
            return super().meta(path)

    transport = FutureFirmware()
    if present:
        transport._values[FOOTSWITCH_PATH][key] = "Enabled"

    with pytest.raises(WriteRefused, match=key):
        _apply(build_plan(_document(), _catalog()), transport)

    assert transport.writes == []


def test_identical_legacy_scene_is_untouched_and_never_adopted() -> None:
    plan = build_plan(_document(), _catalog())
    observed = _unused_footswitch()
    observed.update(plan.scenes[0].properties)
    transport = WriteTransport(observed)

    report = _apply(plan, transport, save=True)

    assert report.ok and report.saved
    assert report.scene_properties == {}
    assert not any(path == FOOTSWITCH_PATH for path, _ in transport.writes)


def test_unsaved_scene_never_produces_persisted_ownership() -> None:
    report = _apply(build_plan(_document(), _catalog()), WriteTransport())

    assert report.ok and not report.saved
    assert report.scene_properties == {}


def test_scene_updates_and_deletion_require_exact_persisted_ownership() -> None:
    transport = WriteTransport()
    first = _apply(build_plan(_document(), _catalog()), transport, save=True)
    assert first.scene_properties and validate_scene_manifest(first.scene_properties) == []
    changed = build_plan(
        _document(label="Couplet", active=False), _catalog(),
        previous_scenes=first.scene_properties,
    )

    second = _apply(changed, transport, save=True)

    assert second.ok and second.saved
    assert second.scene_properties["1"]["UserFootSwitchText1"] == "Couplet"
    removed = _document()
    removed["scenes"] = []
    final = _apply(
        build_plan(removed, _catalog(), previous_scenes=second.scene_properties),
        transport, save=True,
    )

    assert final.ok and final.saved and final.scene_properties == {}
    actual = transport.properties(FOOTSWITCH_PATH)
    assert actual["ModeNew1"] == 0 and actual["UserFootSwitchText1"] == ""
    assert all(actual[f"Scene1_{slot}_Mode"] == 0 for slot in range(1, 15))


@pytest.mark.parametrize("remove", [False, True])
def test_manual_edits_invalidate_update_and_deletion_ownership(remove: bool) -> None:
    transport = WriteTransport()
    first = _apply(build_plan(_document(), _catalog()), transport, save=True)
    transport._values[FOOTSWITCH_PATH]["UserFootSwitchText1"] = "Manual work"
    document = _document(label="Couplet", active=False)
    if remove:
        document["scenes"] = []
    transport.writes.clear()
    transport.calls.clear()

    with pytest.raises(WriteRefused, match="dernière écriture"):
        _apply(
            build_plan(document, _catalog(), previous_scenes=first.scene_properties), transport
        )

    assert transport.writes == [] and transport.calls == []


def test_confirmation_token_covers_previous_assignment_configuration() -> None:
    observed = _unused_footswitch()
    observed.update(build_plan(_document(), _catalog()).scenes[0].properties)
    baseline = scene_manifest(observed, [1])
    left = build_plan(_document(active=False), _catalog(), previous_scenes=baseline)
    baseline["1"]["UserFootSwitchText1"] = "Different previous scene"
    right = build_plan(_document(active=False), _catalog(), previous_scenes=baseline)

    assert plan_token(left) != plan_token(right)
    assert left.previous_scenes["1"]["UserFootSwitchText1"] == "Solo"


@pytest.mark.parametrize("damage", ["another_assignment", "new_global", "deleted_global"])
def test_unplanned_footswitch_changes_prevent_save(damage: str) -> None:
    class Corrupting(WriteTransport):
        def set_properties(self, path: str, values: dict[str, Any]) -> None:
            super().set_properties(path, values)
            if path == FOOTSWITCH_PATH:
                state = self._values[path]
                if damage == "another_assignment":
                    state["UserFootSwitchText7"] = "Unexpected"
                elif damage == "new_global":
                    state["UnknownGlobalAction"] = True
                else:
                    state.pop("KnownGlobalSetting", None)

    transport = Corrupting()
    transport._values[FOOTSWITCH_PATH]["KnownGlobalSetting"] = False

    report = _apply(build_plan(_document(), _catalog()), transport, save=True)

    assert not report.ok and not report.saved and report.scene_properties == {}
    assert any("hors plan" in mismatch for mismatch in report.mismatches)
    assert not any(method == "saveRig" for _, method, _ in transport.calls)


def test_device_maintained_scene_properties_do_not_block_the_save() -> None:
    """The Core fills empty preset labels and moves LastScene on its own.

    Observed on HeadRush Core_3570, firmware 5.2.0.2a405ee: writing scenes left
    '' -> 'No Preset' on several Scene{i}Slot{j}Preset and LastScene 6 -> -1.
    Treating those as divergence abandoned a fully written rig in the sandbox.
    """

    class Normalising(WriteTransport):
        def set_properties(self, path: str, values: dict[str, Any]) -> None:
            super().set_properties(path, values)
            if path == FOOTSWITCH_PATH:
                state = self._values[path]
                state["LastScene"] = -1
                for index in (1, 2, 10):
                    for slot in (1, 2, 5):
                        state[f"Scene{index}Slot{slot}Preset"] = "No Preset"

    transport = Normalising()
    transport._values[FOOTSWITCH_PATH]["LastScene"] = 6

    report = _apply(build_plan(_document(), _catalog()), transport, save=True)

    assert report.ok and report.saved
    assert not any("hors plan" in mismatch for mismatch in report.mismatches)


def test_a_named_block_preset_lost_outside_the_plan_still_prevents_the_save() -> None:
    class Erasing(WriteTransport):
        def set_properties(self, path: str, values: dict[str, Any]) -> None:
            super().set_properties(path, values)
            if path == FOOTSWITCH_PATH:
                self._values[path]["Scene7Slot3Preset"] = "No Preset"

    transport = Erasing()
    transport._values[FOOTSWITCH_PATH]["Scene7Slot3Preset"] = "Fender twin rver"

    report = _apply(build_plan(_document(), _catalog()), transport, save=True)

    assert not report.ok and not report.saved
    assert any("Scene7Slot3Preset" in mismatch for mismatch in report.mismatches)


def test_scene_assignment_race_is_detected_before_first_write() -> None:
    class Racing(WriteTransport):
        reads = 0

        def properties(self, path: str) -> dict[str, Any]:
            if path == FOOTSWITCH_PATH:
                self.reads += 1
                if self.reads == 2:
                    self._values[path]["UserFootSwitchText7"] = "Manual work"
            return super().properties(path)

    transport = Racing()

    with pytest.raises(DeviceBusy, match="assignations ont changé"):
        _apply(build_plan(_document(), _catalog()), transport)

    assert transport.writes == []


def test_negative_save_result_is_never_reported_as_saved() -> None:
    class SaveRefused(WriteTransport):
        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, method, arguments)
            return False if method == "saveRig" else result

    transport = SaveRefused()

    report = _apply(build_plan(_document(), _catalog()), transport, save=True)

    assert not report.ok and not report.saved and report.scene_properties == {}
    assert not any(method == "loadRigConfirm" for _, method, _ in transport.calls)


@pytest.mark.parametrize("answer", [None, 0, "true"])
@pytest.mark.parametrize("method", ["saveRig", "loadRigConfirm", "saveRigAs"])
def test_ambiguous_persistence_acknowledgment_never_claims_success(
    answer: object, method: str
) -> None:
    class UnknownAck(WriteTransport):
        def invoke(self, path: str, called: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, called, arguments)
            return answer if called == method else result

    transport = UnknownAck()
    if method == "saveRigAs":
        with pytest.raises(WriteRefused):
            promote_loaded_rig(transport, "#FW - new", wait_s=0.0)
    elif method == "loadRigConfirm":
        with pytest.raises(VerificationFailed):
            _apply(build_plan(_document(), _catalog()), transport, save=True)
    else:
        report = _apply(build_plan(_document(), _catalog()), transport, save=True)
        assert not report.ok and not report.saved and report.scene_properties == {}

    assert sum(called == method for _, called, _ in transport.calls) == 1


@pytest.mark.parametrize("answer", [None, 0, "true"])
def test_ambiguous_initial_load_acknowledgment_stops_without_replay(answer: object) -> None:
    class UnknownLoad(WriteTransport):
        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            super().invoke(path, method, arguments)
            return answer

    transport = UnknownLoad()

    with pytest.raises(DeviceBusy, match="non confirmé"):
        load_rig(transport, "different-guid", wait_s=0.0)

    assert transport.writes == []
    assert transport.calls == [("/Evil/API/Rigs", "loadRigConfirm", ["different-guid", ""])]


def test_save_exception_never_replays_or_updates_local_ownership(tmp_path: Path) -> None:
    class LostResponse(ProvisionTransport):
        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, method, arguments)
            if method == "saveRigAs":
                raise VerificationFailed("response lost after possible save")
            return result

    transport = LostResponse()
    store = BindingStore(tmp_path / "bindings.json")

    with pytest.raises(VerificationFailed, match="response lost"):
        provision_rig(
            _document(), _catalog(), transport, store, known=None,
            confirm=True, settle_s=0.0, load_wait_s=0.0,
        )

    assert store.entries == {} and not store.path.exists()
    assert sum(method == "saveRigAs" for _, method, _ in transport.calls) == 1


@pytest.mark.parametrize("lost", ["scene", "chain", "parameter"])
def test_post_reload_loss_invalidates_persistence(lost: str) -> None:
    class Volatile(WriteTransport):
        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, method, arguments)
            if method == "loadRigConfirm":
                if lost == "scene":
                    self._values[FOOTSWITCH_PATH]["UserFootSwitchText1"] = "Lost"
                elif lost == "chain":
                    self._values["/Evil/Engine/Patch/Chain"]["ModuleType1"] = 0
                else:
                    self._values["/Evil/Engine/Patch/BBD_Delay"]["On"] = False
            return result

    transport = Volatile()

    report = _apply(build_plan(_document(), _catalog()), transport, save=True)

    assert not report.ok and not report.saved and report.scene_properties == {}
    assert any(method == "loadRigConfirm" for _, method, _ in transport.calls)


@pytest.mark.parametrize("failure", ["save_refused", "lost_on_reload"])
def test_program_change_needs_positive_save_and_reload(failure: str) -> None:
    class VolatilePC(WriteTransport):
        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, method, arguments)
            if method == "saveRig" and failure == "save_refused":
                return False
            if method == "loadRigConfirm":
                self._values["/Evil/API/Rigs"]["loadedProgMIDICC"] = -1
            return result

    with pytest.raises(VerificationFailed):
        set_program_change(VolatilePC(), 21)


def test_binding_store_roundtrip_preserves_and_validates_scene_proof(tmp_path: Path) -> None:
    report = _apply(build_plan(_document(), _catalog()), WriteTransport(), save=True)
    path = tmp_path / "bindings.json"
    store = BindingStore(path)
    store.record(
        "Test artist", "Test song", rig_id="guid", rig_name="#FW - test",
        binding_hash="digest", app_version="5.2", scene_properties=report.scene_properties,
    )
    store.save()

    loaded = BindingStore.load(path).get("Test artist", "Test song")

    assert loaded is not None and loaded.scene_properties == report.scene_properties
    invalid = deepcopy(report.scene_properties)
    del invalid["1"]["SceneMIDIOut1"]
    with pytest.raises(ValueError, match="ownership"):
        store.record(
            "Test artist", "Test song", rig_id="guid", rig_name="#FW - test",
            binding_hash="digest", app_version="5.2", scene_properties=invalid,
        )


class ProvisionTransport(WriteTransport):
    """Fake rig library with save-as and reload; every operation stays in memory."""

    def __init__(self, *, lose_scene_on_reload: bool = False) -> None:
        super().__init__()
        self.lose_scene_on_reload = lose_scene_on_reload
        self._values["/Evil/API/Rigs"].update(
            {
                "AllRigIds": ["scratch"], "AllRigNames": ["#FW - SCRATCH"],
                "loadedID": "scratch", "loadedName": "#FW - SCRATCH",
            }
        )

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        result = super().invoke(path, method, arguments)
        rigs = self._values["/Evil/API/Rigs"]
        if method == "saveRigAs":
            rigs.update({"loadedID": "new-guid", "loadedName": arguments[0]})
            rigs["AllRigIds"].append("new-guid")
            rigs["AllRigNames"].append(arguments[0])
        if method == "loadRigConfirm" and self.lose_scene_on_reload:
            self._values[FOOTSWITCH_PATH]["UserFootSwitchText1"] = "Lost"
        return result


def test_provision_records_only_scenes_verified_after_promotion_reload(tmp_path: Path) -> None:
    transport = ProvisionTransport()
    store = BindingStore(tmp_path / "bindings.json")
    first = provision_rig(
        _document(), _catalog(), transport, store, known=None,
        confirm=True, settle_s=0.0, load_wait_s=0.0,
    )
    known = store.get("Test artist", "Test song")

    assert first.ok and first.report is not None and first.report.saved
    assert known is not None and known.scene_properties
    second = provision_rig(
        _document(label="Couplet", active=False), _catalog(), transport, store, known=known,
        confirm=True, settle_s=0.0, load_wait_s=0.0,
    )

    assert second.ok and second.mode == "update"
    updated = BindingStore.load(store.path).get("Test artist", "Test song")
    assert updated is not None
    assert updated.scene_properties["1"]["UserFootSwitchText1"] == "Couplet"


def test_failed_promotion_reload_never_records_song_or_scene_ownership(tmp_path: Path) -> None:
    transport = ProvisionTransport(lose_scene_on_reload=True)
    store = BindingStore(tmp_path / "bindings.json")

    result = provision_rig(
        _document(), _catalog(), transport, store, known=None,
        confirm=True, settle_s=0.0, load_wait_s=0.0,
    )

    assert not result.ok
    assert store.entries == {} and not store.path.exists()


@pytest.mark.parametrize("volume", [None, True, float("nan"), float("inf"), "0.8"])
def test_file_selection_refuses_unknown_or_invalid_mute_level(volume: object) -> None:
    transport = files.WriteTransport()
    transport._values["/Evil/Engine/Patch/Output"]["RigVolume"] = volume
    plan = build_plan(
        files._binding(**{"Neural Amp Modeler": {"files": {"LoadedClone": files._NAM_PATH}}}),
        files._catalog(), file_inventory=files._FULL_INVENTORY,
    )

    with pytest.raises(WriteRefused, match="sourdine"):
        apply_plan(
            plan, files._catalog(), transport, dry_run=False, confirm=True, settle_s=0.0,
        )

    assert transport.writes == [] and transport.calls == []


def test_file_selection_requires_observed_mute_before_mutating_chain_or_selector() -> None:
    class CannotMute(files.WriteTransport):
        def set_properties(self, path: str, values: dict[str, Any]) -> None:
            if path.endswith("/Output") and values.get("RigVolume") == 0.0:
                self.writes.append((path, dict(values)))
                return
            super().set_properties(path, values)

    transport = CannotMute()
    plan = build_plan(
        files._binding(**{"Neural Amp Modeler": {"files": {"LoadedClone": files._NAM_PATH}}}),
        files._catalog(), file_inventory=files._FULL_INVENTORY,
    )

    with pytest.raises(VerificationFailed, match="sourdine non confirmée"):
        apply_plan(
            plan, files._catalog(), transport, dry_run=False, confirm=True, settle_s=0.0,
        )

    assert transport.calls == []
    assert all(path.endswith("/Output") for path, _ in transport.writes)
    assert transport.properties("/Evil/Engine/Patch/Output")["RigVolume"] == 0.8


@pytest.mark.parametrize("mode", ["create", "update", "program_change"])
def test_inventory_from_another_core_refuses_before_rig_load(tmp_path: Path, mode: str) -> None:
    transport = files.WriteTransport()
    transport._values["/Evil/Gui"]["DeviceName"] = "Another Core"
    document = files._binding(
        **{"Neural Amp Modeler": {"files": {"LoadedClone": files._NAM_PATH}}}
    )
    document["song"] = {"artist": "Test artist", "title": "Test song"}
    store = BindingStore(tmp_path / "bindings.json")
    known = None
    if mode != "create":
        known = store.record(
            "Test artist", "Test song", rig_id="guid", rig_name="#FW - test",
            binding_hash=binding_hash(document) if mode == "program_change" else "old",
            app_version="5.2", program_change=3,
        )

    with pytest.raises(WriteRefused, match="autre appareil"):
        provision_rig(
            document, files._catalog(), transport, store, known=known,
            confirm=True, program_change=4, file_inventory=files._FULL_INVENTORY,
        )

    assert transport.writes == [] and transport.calls == []
    assert not store.path.exists()


def test_expected_guid_changed_after_checks_refuses_before_first_mutation() -> None:
    class SwitchedBeforeWrite(WriteTransport):
        reads = 0

        def properties(self, path: str) -> dict[str, Any]:
            values = super().properties(path)
            if path == FOOTSWITCH_PATH:
                self.reads += 1
                if self.reads == 2:
                    self._values["/Evil/API/Rigs"]["loadedID"] = "different-guid"
            return values

    transport = SwitchedBeforeWrite()
    plan = build_plan(_document(), _catalog())

    with pytest.raises(DeviceBusy, match="GUID"):
        apply_plan(
            plan, _catalog(), transport, dry_run=False, confirm=True,
            settle_s=0.0, expected_rig_id="guid",
        )

    assert transport.writes == [] and transport.calls == []


@pytest.mark.parametrize("point", ["during_chain", "before_save", "before_reload"])
def test_guid_change_stops_remaining_mutations_and_never_replays(point: str) -> None:
    class SwitchedMidApply(WriteTransport):
        reads = 0

        def properties(self, path: str) -> dict[str, Any]:
            values = super().properties(path)
            if path == FOOTSWITCH_PATH:
                self.reads += 1
                if self.reads == 4 and point == "before_save":
                    self._values["/Evil/API/Rigs"]["loadedID"] = "different-guid"
            return values

        def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
            result = super().invoke(path, method, arguments)
            if (method == "setModuleTypeInternal" and point == "during_chain") or (
                method == "saveRig" and point == "before_reload"
            ):
                self._values["/Evil/API/Rigs"]["loadedID"] = "different-guid"
            return result

    transport = SwitchedMidApply()

    with pytest.raises(DeviceBusy, match="GUID"):
        apply_plan(
            build_plan(_document(), _catalog()), _catalog(), transport,
            dry_run=False, confirm=True, save=True, settle_s=0.0, expected_rig_id="guid",
        )

    if point == "during_chain":
        assert len(transport.calls) == 1 and transport.writes == []
    assert not any(method == "loadRigConfirm" for _, method, _ in transport.calls)
    assert sum(method == "saveRig" for _, method, _ in transport.calls) == (
        1 if point == "before_reload" else 0
    )


def test_promotion_rechecks_expected_guid_before_save_as() -> None:
    class Switched(WriteTransport):
        def properties(self, path: str) -> dict[str, Any]:
            values = super().properties(path)
            if path == "/Evil/API/Rigs":
                self._values[path]["loadedID"] = "different-guid"
            return values

    transport = Switched()

    with pytest.raises(DeviceBusy, match="GUID"):
        promote_loaded_rig(transport, "#FW - new", expected_rig_id="guid", wait_s=0.0)

    assert transport.writes == [] and transport.calls == []
