"""Empty-selection inventory qualification. All metadata and listings are local fakes."""

from __future__ import annotations

import copy
import unittest

import worker  # Initializes only the vendored import path, without a device call.
from fretwise.devices.headrush_core.client import DeviceIdentity
from fretwise.rig_research.file_inventory import (
    FILE_ACCESS, FILE_ACCESS_METADATA, GUI_OBJECT, IR_OBJECT, RIGS_OBJECT,
    FileInventoryError, collect_file_inventory,
)


class InventoryFixture:
    """Read-only identity and filename fixture; optional mutation simulates another actor."""

    source = "fixture"
    ir_meta = {"properties": {key: {"type": "string", "x-options": {
        "fileType": 2, "startPath": "Impulse Responses"}} for key in ("IR", "IR2")}}

    def __init__(self, client=None):
        self.client = client
        self.gui = {"AppVersion": "5.2.0.2a405ee", "DeviceName": "Test Core"}
        self.rigs = {"product": "HV01", "loadedID": "", "loadedName": "", "dirty": False}
        self.calls = []
        self.after_list = lambda: None

    def meta(self, path):
        self.calls.append(("meta", path))
        if path == FILE_ACCESS:
            return copy.deepcopy(FILE_ACCESS_METADATA)
        if path == IR_OBJECT:
            return copy.deepcopy(self.ir_meta)
        raise AssertionError(f"Unexpected metadata read: {path}")

    def properties(self, path):
        self.calls.append(("properties", path))
        if path not in (GUI_OBJECT, RIGS_OBJECT):
            raise AssertionError(f"Unexpected identity read: {path}")
        if self.client is not None:
            return self.client.properties(path)
        return copy.deepcopy(self.gui if path == GUI_OBJECT else self.rigs)

    def list_names(self, path, file_type):
        self.calls.append(("ls", path, file_type))
        self.after_list()
        if file_type == 0:
            return []
        return ["test.nam"] if path == "Neural Amp Modeler/User" else ["test.wav"]


class EmptySelectionInventoryTests(unittest.TestCase):
    def setUp(self):
        self.transport = InventoryFixture()
        self.identity = DeviceIdentity("5.2.0.2a405ee", "Test Core", "HV01")

    def collect(self, **kwargs):
        return collect_file_inventory(self.transport, expected_device=self.identity,
                                      root_ids=("nam_user", "ir"),
                                      ir_metadata=self.transport.ir_meta, **kwargs)

    def test_default_stays_strict_and_opt_in_reads_names_without_loading_a_rig(self):
        with self.assertRaisesRegex(FileInventoryError, "rig chargé absente"):
            self.collect()
        self.assertFalse(any(call[0] == "ls" for call in self.transport.calls))
        result = self.collect(allow_empty_loaded=True)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["loadedRig"], {"id": "", "name": ""})
        self.assertTrue(result["scopeComplete"])
        self.assertFalse(result["contentKnown"])
        self.assertFalse(result["nativeReady"])
        self.assertEqual([item["path"] for item in result["entries"]],
                         ["Neural Amp Modeler/User/test.nam", "Impulse Responses/test.wav"])

    def test_missing_partial_nonstring_and_whitespace_identities_are_rejected(self):
        for loaded_id, name in ((None, None), (False, False), (0, 0), ([], []),
                                ("", None), (None, ""), ("", "Original"),
                                ("original-id", ""), (" ", " ")):
            with self.subTest(loaded_id=loaded_id, name=name):
                self.transport.rigs.update(loadedID=loaded_id, loadedName=name)
                with self.assertRaisesRegex(FileInventoryError, "rig chargé absente"):
                    self.collect(allow_empty_loaded=True)
        self.transport.rigs.pop("loadedID")
        self.transport.rigs.pop("loadedName")
        with self.assertRaisesRegex(FileInventoryError, "rig chargé absente"):
            self.collect(allow_empty_loaded=True)
        self.assertFalse(any(call[0] == "ls" for call in self.transport.calls))

    def test_empty_requires_known_clean_state_before_and_after_listing(self):
        for dirty in (None, 0, "false", True):
            for change_after in (False, True):
                with self.subTest(dirty=dirty, change_after=change_after):
                    self.transport = InventoryFixture()
                    if change_after:
                        self.transport.after_list = lambda: self.transport.rigs.update(dirty=dirty)
                    else:
                        self.transport.rigs["dirty"] = dirty
                    with self.assertRaisesRegex(FileInventoryError, "état propre") as failure:
                        self.collect(allow_empty_loaded=True)
                    self.assertFalse(failure.exception.partial["scopeComplete"])
        self.transport = InventoryFixture()
        self.transport.rigs.pop("dirty")
        with self.assertRaisesRegex(FileInventoryError, "état propre"):
            self.collect(allow_empty_loaded=True)

    def test_loaded_pair_and_device_identity_remain_pinned_during_listing(self):
        for starts_empty in (False, True):
            with self.subTest(starts_empty=starts_empty):
                self.transport = InventoryFixture()
                initial = ("", "") if starts_empty else ("id", "Original")
                final = ("id", "Original") if starts_empty else ("", "")
                self.transport.rigs.update(loadedID=initial[0], loadedName=initial[1])
                self.transport.after_list = lambda: self.transport.rigs.update(
                    loadedID=final[0], loadedName=final[1])
                with self.assertRaisesRegex(FileInventoryError, "changé pendant"):
                    self.collect(allow_empty_loaded=True)
        self.transport = InventoryFixture()
        self.transport.after_list = lambda: self.transport.gui.update(AppVersion="different")
        with self.assertRaisesRegex(FileInventoryError, "Identité appareil différente"):
            self.collect(allow_empty_loaded=True)

    def test_flag_is_boolean_and_named_identity_preserves_existing_contract(self):
        for value in (None, 0, 1, "true"):
            with self.subTest(value=value), self.assertRaises(FileInventoryError):
                self.collect(allow_empty_loaded=value)
        self.transport.rigs.update(loadedID="id", loadedName="Original")
        self.assertEqual(self.collect()["loadedRig"], {"id": "id", "name": "Original"})


if __name__ == "__main__":
    unittest.main()
