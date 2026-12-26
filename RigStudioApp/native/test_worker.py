"""Worker authority and failure tests. All device transports are local fakes."""

from __future__ import annotations

import copy
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import worker
from fretwise.devices.headrush_core.catalog import ParamSchema
from fretwise.devices.headrush_core.params import (
    MAX_FILE_PATH, ParamError, file_value, to_display, to_normalized,
)
from fretwise.devices.headrush_core.plan import build_plan
from fretwise.rig_research.file_inventory import FileInventoryError
from test_file_inventory import InventoryFixture


def binding() -> dict:
    return {"schemaVersion": "fretwise.device.binding.v2",
            "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
            "rig": {"name": "#RS Test"}, "song": {"artist": "Test", "title": "Test"},
            "blocks": [{"module": "Amp", "params": {"On": True, "Type": "82 Lead 800 100W", "GainA": 62}},
                       {"module": "Cab", "params": {"On": True, "CabType": "4x12 Green 25W"}}]}


class DescendingRangeTests(unittest.TestCase):
    def test_revalver_proximity_keeps_native_direction(self) -> None:
        param = ParamSchema(name="Proximity", type="number", minimum=3, maximum=-3,
                            normalize_algo=0, grid=0.1)
        for display, normalized in [(3, 0), (0, 0.5), (-3, 1), (1.5, 0.25)]:
            self.assertAlmostEqual(to_normalized(param, display), normalized)
            self.assertAlmostEqual(to_display(param, normalized), display)
        for value in [-3.1, 3.1, float("nan")]:
            with self.assertRaises(ParamError):
                to_normalized(param, value)

    def test_descending_nonlinear_range_is_not_guessed(self) -> None:
        param = ParamSchema(name="Unknown", type="number", minimum=3, maximum=-3,
                            normalize_algo=5)
        with self.assertRaisesRegex(ParamError, "not qualified"):
            to_normalized(param, 0)


# The HeadRush tests also run in FretWise's own suite, where the locked GP-150
# Bluetooth runtime is not installed; the native environment always has it.
@unittest.skipUnless(importlib.util.find_spec("bleak"), "Bluetooth runtime not installed")
class BluetoothPackagingTests(unittest.TestCase):
    def test_ping_resolves_bluetooth_runtime_without_discovery_or_connection(self) -> None:
        with patch("bleak.BleakScanner.discover", side_effect=AssertionError("No device scan")), \
                patch("bleak.BleakClient.connect", side_effect=AssertionError("No connection")):
            result = worker.Worker().dispatch({"action": "ping", "checkGp150Runtime": True})
        self.assertTrue(result["gp150Runtime"]["ok"])
        self.assertFalse(result["gp150Runtime"]["hardwareRequests"])


class FakeClient:
    def __init__(self) -> None:
        self.gui = {"AppVersion": "5.2.0.2a405ee", "DeviceName": "Test Core"}
        self.rigs = {"product": "HV01", "loadedID": "original-id", "loadedName": "Original",
                     "dirty": False, "AllRigIds": ["original-id", "scratch-id"],
                     "AllRigNames": ["Original", "#FW - SCRATCH"], "availableProgMIDICC": [1, 2]}
        self.dialog = {"displayDialog": False}
        self.effects_started = False
        self.on_effect = lambda: None

    def properties(self, path: str) -> dict:
        if path == worker.RIGS:
            return copy.deepcopy(self.rigs)
        if path == "/Evil/Gui":
            return copy.deepcopy(self.gui)
        if path == "/Evil/API/RigSaveDialog":
            return copy.deepcopy(self.dialog)
        return {}

    def effect(self) -> None:
        self.on_effect()
        self.effects_started = True


class WorkerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.client = FakeClient()
        self.now = 10.0
        self.write_clients = 0
        self.worker = worker.Worker(read_factory=lambda _: self.client,
                                    write_factory=self.writer, clock=lambda: self.now)
        self.request = {"host": "192.168.0.5", "dataDir": self.directory.name, "allowWrite": True,
                        "connectionRevision": 1, "binding": binding(), "rigId": "test-id"}
        self.compatibility = patch.object(worker, "catalog_compatibility_errors", return_value=[])
        self.compatibility.start()
        self.addCleanup(self.compatibility.stop)

    def writer(self, host, callback):
        self.write_clients += 1
        self.client.on_effect = callback
        return self.client

    def preview(self):
        return self.worker.dispatch({**self.request, "action": "preview"})

    def apply(self, preview, **overrides):
        return self.worker.dispatch({**self.request, "action": "apply", "confirm": True,
                                    "previewId": preview["previewId"], **overrides})

    def test_validate_and_preview_never_create_writer_or_stage_library(self):
        validation = self.worker.dispatch({"action": "validate", "binding": binding()})
        self.assertTrue(validation["applicable"])
        preview = self.preview()
        self.assertEqual(preview["preview"]["mode"], "create")
        self.assertEqual([p["slot"] for p in preview["preview"]["placements"]], [6, 7])
        self.assertEqual(self.write_clients, 0)
        self.assertEqual(list(Path(self.directory.name).iterdir()), [])

    def test_offline_nam_and_ir_exportable_without_claiming_presence(self):
        for module, selector, path in (
            ("Neural Amp Modeler", "LoadedClone", "Neural Amp Modeler/User/test.nam"),
            ("IR", "IR", "Impulse Responses/User/test.wav"),
        ):
            with self.subTest(module=module):
                document = binding()
                document["blocks"] = [{"module": module, "files": {selector: path}}]
                result = self.worker.dispatch({"action": "validate", "binding": document})
                self.assertTrue(result["exportable"], result["errors"])
                self.assertTrue(result["inventoryRequired"])
                self.assertFalse(result["applicable"])
                self.assertIn("non vérifiée hors ligne", " ".join(result["warnings"]))
                self.assertTrue(result["errors"])
                self.assertFalse(any(step["kind"] == "file" for step in result["steps"]))
        self.assertEqual(self.write_clients, 0)

    def test_offline_file_export_rejects_invalid_path_selector_and_parameter(self):
        for files, params in (
            ({"IR": "Other/User/test.wav"}, {}),
            ({"IR": "Impulse Responses/User/../test.wav"}, {}),
            ({"MissingSelector": "Impulse Responses/User/test.wav"}, {}),
            ({"IR": "Impulse Responses/User/test.wav"}, {"On": "yes"}),
        ):
            with self.subTest(files=files, params=params):
                document = binding()
                document["blocks"] = [{"module": "IR", "files": files, "params": params}]
                result = self.worker.dispatch({"action": "validate", "binding": document})
                self.assertFalse(result["exportable"])
                self.assertFalse(result["applicable"])
        self.assertEqual(self.write_clients, 0)

    def test_literal_hash_file_names_require_exact_inventory_before_application(self):
        for module, selector, path in (
            ("Neural Amp Modeler", "LoadedClone",
             "Neural Amp Modeler/User/[AMP] BE100 Deluxe #01.nam"),
            ("IR", "IR", "Impulse Responses/User/Marshall 4x12 #01.wav"),
        ):
            with self.subTest(module=module):
                document = binding()
                document["blocks"] = [{"module": module, "files": {selector: path}}]
                result = self.worker.dispatch({"action": "validate", "binding": document})
                self.assertTrue(result["exportable"], result["errors"])
                self.assertTrue(result["inventoryRequired"])
                self.assertFalse(result["applicable"])
                self.assertFalse(any(step["kind"] == "file" for step in result["steps"]))
                param = self.worker.catalog.block(module).param(selector)
                self.assertEqual(file_value(param, path), path)
                inventory = {
                    "schemaVersion": "headrush.file-inventory.v1",
                    "device": {"app_version": self.worker.catalog.app_version,
                               "device_name": "Test Core", "product": "HV01"},
                    "entries": [{"kind": "file", "fileType": param.file_type,
                                 "path": path.replace("#01", "#02")}],
                }
                missing = build_plan(document, self.worker.catalog, file_inventory=inventory)
                self.assertFalse(missing.is_applicable)
                self.assertFalse(any(step.kind == "file" for step in missing.steps))
                inventory["entries"][0]["path"] = path
                present = build_plan(document, self.worker.catalog, file_inventory=inventory)
                self.assertTrue(present.is_applicable, present.errors)
                selections = [step.payload for step in present.steps if step.kind == "file"]
                self.assertEqual(selections, [{selector: path}])
        self.assertEqual(self.write_clients, 0)

    def test_literal_hash_does_not_relax_other_file_path_guards(self):
        param = self.worker.catalog.block("Neural Amp Modeler").param("LoadedClone")
        root = "Neural Amp Modeler/User/"
        for path in (
            "Other/User/test#01.nam", root + "../test#01.nam",
            root + "./test#01.nam", root + "/test#01.nam",
            root + "test%2301.nam", root + "test?01.nam", root + "test\\01.nam",
            root + "test\x00#01.nam", root + "test\n#01.nam",
            " " + root + "test#01.nam", root + "test#01.nam ",
            root + "x" * MAX_FILE_PATH + "#01.nam",
        ):
            with self.subTest(path=path), self.assertRaises(ParamError):
                file_value(param, path)

    def test_literal_hash_selector_is_serialized_in_json_not_the_request_url(self):
        from io import BytesIO
        from urllib.parse import urlsplit

        path = "Neural Amp Modeler/User/[AMP] BE100 Deluxe #01.nam"
        transport = worker.BoundedWriteClient("localhost", lambda: None)
        # Network and rig-state guards are mocked only for this transport encoding
        # test. Authority checks retain their independent tests below.
        response = BytesIO(b"")
        response.status = 204
        response.headers = {}
        with patch.object(transport, "_check_remaining_slots"), \
             patch.object(transport, "_verify_target"), \
             patch.object(transport._opener, "open", return_value=response) as opened:
            transport.set_properties("/Evil/Engine/Patch/NeuralAmpModeler", {"LoadedClone": path})
        request = opened.call_args.args[0]
        self.assertEqual(request.method, "PUT")
        self.assertEqual(urlsplit(request.full_url).path,
                         "/api/v1/object-properties/Evil/Engine/Patch/NeuralAmpModeler")
        self.assertEqual(urlsplit(request.full_url).fragment, "")
        self.assertEqual(json.loads(request.data), {"LoadedClone": path})
        self.assertIn(b"#01.nam", request.data)
        self.assertNotIn(b"%23", request.data)
        self.assertEqual(self.write_clients, 0)

    def test_unknown_dirty_and_dialog_are_refused(self):
        for field, container in (("dirty", self.client.rigs), ("displayDialog", self.client.dialog)):
            for value in (None, 0, "false", True):
                with self.subTest(field=field, value=value):
                    container[field] = value
                    with self.assertRaisesRegex(worker.WorkerError, "état inconnu"):
                        self.preview()
                container[field] = False
        self.assertEqual(self.write_clients, 0)

    def test_status_exposes_unknown_not_false(self):
        del self.client.rigs["dirty"]
        status = self.worker.dispatch({**self.request, "action": "status"})
        self.assertIsNone(status["loadedDirty"])
        self.assertFalse(status["uncertainWrite"])

    def test_clean_empty_loaded_pair_allows_preview_without_writer(self):
        self.client.rigs.update(loadedID="", loadedName="")
        preview = self.preview()
        self.assertEqual(preview["preview"]["mode"], "create")
        self.assertEqual(preview["preview"]["device"]["loadedId"], "")
        self.assertEqual(preview["preview"]["device"]["loadedRig"], "")
        record = self.worker.pending[preview["previewId"]]
        self.assertEqual((record.device["loadedId"], record.device["loadedRig"]), ("", ""))
        self.assertEqual(self.write_clients, 0)
        self.assertEqual(list(Path(self.directory.name).iterdir()), [])

    def file_binding(self):
        document = binding()
        document["blocks"] = [
            {"module": "Neural Amp Modeler", "params": {"On": True, "Doubling": False},
             "files": {"LoadedClone": "Neural Amp Modeler/User/test.nam"}},
            {"module": "IR", "params": {"On": True, "Doubling": False},
             "files": {"IR": "Impulse Responses/test.wav"}},
        ]
        return document

    def test_clean_empty_selection_previews_real_nam_ir_inventory_without_writer(self):
        self.client.rigs.update(loadedID="", loadedName="")
        self.request["binding"] = self.file_binding()
        inventory = InventoryFixture(self.client)
        with patch.object(worker, "CoreFileInventoryTransport", return_value=inventory):
            preview = self.preview()
        self.assertTrue(preview["preview"]["applicable"])
        self.assertEqual(preview["preview"]["mode"], "create")
        paths = {value for step in preview["preview"]["steps"] if step["kind"] == "file"
                 for value in step["payload"].values()}
        self.assertEqual(paths, {"Neural Amp Modeler/User/test.nam", "Impulse Responses/test.wav"})
        record = self.worker.pending[preview["previewId"]]
        self.assertEqual((record.device["loadedId"], record.device["loadedRig"]), ("", ""))
        self.assertTrue(any(call[0] == "ls" for call in inventory.calls))
        self.assertEqual(self.write_clients, 0)
        self.assertEqual(list(Path(self.directory.name).iterdir()), [])

    def test_empty_file_inventory_never_relaxes_pre_read_guards(self):
        self.client.rigs.update(loadedID="", loadedName="")
        self.request["binding"] = self.file_binding()
        for container, field, invalid in ((self.client.rigs, "dirty", None),
                                         (self.client.dialog, "displayDialog", True),
                                         (self.client.rigs, "loadedID", None)):
            with self.subTest(field=field):
                original = container[field]
                container[field] = invalid
                with patch.object(worker, "CoreFileInventoryTransport") as transport, \
                     self.assertRaises(worker.WorkerError):
                    self.preview()
                transport.assert_not_called()
                container[field] = original
        self.assertEqual(self.write_clients, 0)
        self.assertEqual(self.worker.pending, {})

    def test_empty_file_inventory_rechecks_loaded_pair_dirty_and_dialog(self):
        self.request["binding"] = self.file_binding()
        for field in ("loaded", "dirty", "dialog"):
            with self.subTest(field=field):
                self.client.rigs.update(loadedID="", loadedName="", dirty=False)
                self.client.dialog["displayDialog"] = False
                inventory = InventoryFixture(self.client)

                def change():
                    if field == "loaded":
                        self.client.rigs.update(loadedID="original-id", loadedName="Original")
                    elif field == "dirty":
                        self.client.rigs["dirty"] = True
                    else:
                        self.client.dialog["displayDialog"] = True

                inventory.after_list = change
                with patch.object(worker, "CoreFileInventoryTransport", return_value=inventory), \
                     self.assertRaises((FileInventoryError, worker.WorkerError)):
                    self.preview()
                self.assertEqual(self.worker.pending, {})
        self.assertEqual(self.write_clients, 0)

    def test_empty_loaded_pair_does_not_relax_dirty_dialog_or_device_identity(self):
        self.client.rigs.update(loadedID="", loadedName="")
        for field, container in (("dirty", self.client.rigs), ("displayDialog", self.client.dialog)):
            for value in (None, 0, "false", True):
                with self.subTest(field=field, value=value):
                    container[field] = value
                    with self.assertRaisesRegex(worker.WorkerError, "état inconnu"):
                        self.preview()
                container[field] = False
        self.client.gui["DeviceName"] = ""
        with self.assertRaisesRegex(worker.WorkerError, "Identité HeadRush inconnue"):
            self.preview()
        self.assertEqual(self.write_clients, 0)

    def test_missing_partial_or_nonstring_loaded_identity_is_not_clean_empty(self):
        for loaded_id, loaded_name in ((None, None), (0, 0), (False, False), ([], []),
                                      ("", None), (None, ""), ("", "Original"), ("original-id", "")):
            with self.subTest(loaded_id=loaded_id, loaded_name=loaded_name):
                self.client.rigs.update(loadedID=loaded_id, loadedName=loaded_name)
                with self.assertRaisesRegex(worker.WorkerError, "rig chargé inconnue ou incomplète"):
                    self.preview()
        self.client.rigs.pop("loadedID")
        self.client.rigs.pop("loadedName")
        with self.assertRaisesRegex(worker.WorkerError, "rig chargé inconnue ou incomplète"):
            self.preview()
        self.assertEqual(self.write_clients, 0)

    def test_empty_loaded_identity_is_pinned_until_apply(self):
        self.client.rigs.update(loadedID="", loadedName="")
        preview = self.preview()
        self.client.rigs.update(loadedID="original-id", loadedName="Original")
        with self.assertRaisesRegex(worker.WorkerError, "depuis"):
            self.apply(preview)
        self.client.rigs.update(loadedID="", loadedName="")
        with self.assertRaisesRegex(worker.WorkerError, "Aperçu absent"):
            self.apply(preview)
        self.assertEqual(self.write_clients, 0)

    def test_engine_loads_and_verifies_scratch_before_parameter_application_from_empty(self):
        from fretwise.devices.headrush_core import provision
        for load_succeeds in (True, False):
            with self.subTest(load_succeeds=load_succeeds):
                self.client.rigs.update(loadedID="", loadedName="")
                events = []

                def invoke(path, method, arguments):
                    events.append((path, method, arguments))
                    if load_succeeds:
                        self.client.rigs.update(loadedID="scratch-id", loadedName="#FW - SCRATCH")
                    return True  # acknowledged either way; only the readback proves the load

                def apply_parameters(*args, **kwargs):
                    self.assertEqual(self.client.rigs["loadedID"], "scratch-id")
                    self.assertEqual(self.client.rigs["loadedName"], "#FW - SCRATCH")
                    raise worker.WorkerError("parameter application reached after verified load")

                with patch.object(self.client, "invoke", side_effect=invoke, create=True), \
                     patch.object(provision, "catalog_compatibility_errors", return_value=[]), \
                     patch.object(provision, "apply_plan", side_effect=apply_parameters) as apply_plan:
                    expected_error = worker.WorkerError if load_succeeds else provision.DeviceBusy
                    with self.assertRaisesRegex(expected_error, "verified load" if load_succeeds else "n'a pas été chargé"):
                        provision.provision_rig(self.worker._document(self.request), self.worker.catalog,
                            self.client, worker.AtomicBindingStore(Path(self.directory.name) / "unused.json"),
                            known=None, confirm=True, write_enabled=True, load_wait_s=0, settle_s=0)
                    self.assertEqual(apply_plan.call_count, 1 if load_succeeds else 0)
                self.assertEqual(events, [(worker.RIGS, "loadRigConfirm", ["scratch-id", ""])])
        self.assertEqual(self.write_clients, 0)

    def test_changed_guid_same_name_consumes_preview_without_write(self):
        preview = self.preview()
        self.client.rigs["loadedID"] = "other-id"
        with self.assertRaisesRegex(worker.WorkerError, "depuis l’aperçu"):
            self.apply(preview)
        self.client.rigs["loadedID"] = "original-id"
        with self.assertRaisesRegex(worker.WorkerError, "Aperçu absent"):
            self.apply(preview)
        self.assertEqual(self.write_clients, 0)

    def test_expired_and_changed_binding_refused(self):
        preview = self.preview()
        self.now += 301
        with self.assertRaisesRegex(worker.WorkerError, "Aperçu absent"):
            self.apply(preview)
        preview = self.preview()
        changed = binding()
        changed["blocks"][0]["params"]["GainA"] = 20
        with self.assertRaisesRegex(worker.WorkerError, "Aperçu absent"):
            self.apply(preview, binding=changed)
        self.assertEqual(self.write_clients, 0)

    def test_connection_or_authorization_changes_invalidate_tokens(self):
        for changes in ({"connectionRevision": 2}, {"host": "192.168.0.6"}, {"allowWrite": False}):
            preview = self.preview()
            with self.assertRaises(worker.WorkerError):
                self.apply(preview, **changes)
        self.assertEqual(self.write_clients, 0)

    def test_missing_confirmation_never_creates_writer(self):
        preview = self.preview()
        with self.assertRaisesRegex(worker.WorkerError, "Confirmation"):
            self.apply(preview, confirm=False)
        self.assertEqual(self.write_clients, 0)

    def test_failed_effect_remains_uncertain_across_restart_and_needs_acknowledgment(self):
        preview = self.preview()
        def failure(document, catalog, client, store, **options):
            client.effect()
            raise TimeoutError("réponse perdue")
        with patch.object(worker, "provision_rig", side_effect=failure):
            with self.assertRaisesRegex(worker.WorkerError, "non confirmé"):
                self.apply(preview)
        new_worker = worker.Worker(read_factory=lambda _: self.client, write_factory=self.writer)
        status = new_worker.dispatch({**self.request, "action": "status"})
        self.assertTrue(status["uncertainWrite"])
        with self.assertRaisesRegex(worker.WorkerError, "précédent incertain"):
            new_worker.dispatch({**self.request, "action": "preview"})
        with self.assertRaisesRegex(worker.WorkerError, "Confirmation"):
            new_worker.dispatch({**self.request, "action": "acknowledge"})
        self.client.rigs["dirty"] = True
        with self.assertRaises(worker.WorkerError):
            new_worker.dispatch({**self.request, "action": "acknowledge", "confirm": True})
        self.client.rigs["dirty"] = False
        response = new_worker.dispatch({**self.request, "action": "acknowledge", "confirm": True})
        self.assertTrue(response["ok"])
        self.assertEqual(len(list(Path(self.directory.name).rglob("acknowledged-*.ack.json"))), 1)
        self.assertEqual(self.write_clients, 1)

    def test_create_saved_is_normalized_only_after_final_readback(self):
        from fretwise.devices.headrush_core.provision import ProvisionResult
        from fretwise.devices.headrush_core.pusher import ApplyReport
        preview = self.preview()
        def success(document, catalog, client, store, **options):
            client.effect()
            client.rigs.update(loadedID="new-id", loadedName="#RS Test")
            return ProvisionResult("create", "new-id", "#RS Test", None,
                report=ApplyReport(False, "#RS Test", verified=["GainA"], saved=False))
        with patch.object(worker, "provision_rig", side_effect=success):
            result = self.apply(preview)
        self.assertTrue(result["saved"])
        self.assertTrue(result["ok"])
        self.assertEqual(result["mismatches"], [])
        self.assertFalse(list(Path(self.directory.name).rglob("uncertain.json")))
        with self.assertRaisesRegex(worker.WorkerError, "Aperçu absent"):
            self.apply(preview)

    def test_known_rig_forces_full_readback_not_cached_unchanged(self):
        state = self.worker._state(self.client, self.request["host"], True)
        path, _, _ = self.worker._paths(Path(self.directory.name), state)
        store = worker.AtomicBindingStore(path)
        from fretwise.devices.headrush_core.bindings import binding_hash
        store.record("RigStudioApp", "test-id", rig_id="known-id", rig_name="#RS Test",
                     binding_hash=binding_hash(self.worker._document(self.request)),
                     app_version=self.worker.catalog.app_version)
        store.save()
        self.client.rigs["AllRigIds"].append("known-id")
        self.client.rigs["AllRigNames"].append("#RS Test")
        preview = self.preview()
        self.assertEqual(preview["preview"]["mode"], "update")
        with patch.object(worker, "provision_rig", side_effect=worker.WorkerError("stop")) as provision:
            with self.assertRaisesRegex(worker.WorkerError, "stop"):
                self.apply(preview)
        self.assertEqual(provision.call_args.kwargs["known"].binding_hash, "")
        self.client.rigs["AllRigNames"][-1] = "#FW - Renamed on Core"
        with self.assertRaisesRegex(worker.WorkerError, "ne renomme pas"):
            self.preview()

    def test_atomic_store_roundtrip_and_conflicting_process_lock(self):
        path = Path(self.directory.name) / "bindings.json"
        store = worker.AtomicBindingStore(path)
        store.record("RigStudioApp", "abc", rig_id="123", rig_name="#FW - Test", binding_hash="hash", app_version="5")
        store.save()
        self.assertEqual(worker.BindingStore.load(path).get("RigStudioApp", "abc").rig_id, "123")
        lock = path.with_suffix(".lock")
        with worker.writer_lock(lock):
            with self.assertRaisesRegex(worker.WorkerError, "autre envoi"):
                with worker.writer_lock(lock):
                    self.fail("A second writer obtained the lock")

    def test_transport_rejects_redirects_bad_hosts_and_unknown_mutations(self):
        for value in ("https://example.com", "user@example.com", "localhost/evil", "localhost:99999"):
            with self.assertRaises((worker.WorkerError, ValueError)):
                worker.BoundedReadClient(value)
        with self.assertRaises(worker.DeviceProtocolError):
            worker.NoRedirect().redirect_request(None, None, None, None, None, None)
        transport = worker.BoundedWriteClient("localhost", lambda: self.fail("effect hook called"))
        with self.assertRaises(worker.UnsafeMethodError):
            transport.invoke(worker.RIGS, "deleteRig", ["abc"])
        with self.assertRaises(worker.UnsafeMethodError):
            transport.set_properties("/Evil/Settings", {"factoryReset": True})

    def test_write_transport_waits_for_a_chain_rebuild_that_reads_never_wait_for(self):
        # A placement right after a rig load once answered after more than 5 s; the
        # timed-out write left the Core uncertain although every module was placed.
        writer = worker.BoundedWriteClient("localhost", lambda: None)
        self.assertGreaterEqual(writer.timeout, 20.0)
        self.assertEqual(worker.BoundedReadClient("localhost").timeout, 5.0)

    def transport_fixture(self):
        events = []
        transport = worker.BoundedWriteClient("localhost", lambda: events.append(("journal", transport.effect_phase)))
        transport.target_id, transport.target_name = "scratch-id", worker.SANDBOX_NAME
        transport.output_name = "#RS Test"
        transport.planned_slots = {6, 7}
        transport.planned_modules = {6: 1, 7: 7}
        chain = {f"ModuleType{slot}": 0 for slot in range(1, 15)}
        rigs = {"loadedID": "scratch-id", "loadedName": worker.SANDBOX_NAME, "dirty": False,
                "AllRigIds": ["scratch-id"], "AllRigNames": [worker.SANDBOX_NAME]}

        def properties(path):
            return copy.deepcopy(chain if path == worker.CHAIN else rigs if path == worker.RIGS
                                 else {"displayDialog": False})

        def request(endpoint, method="GET", body=None, **kwargs):
            events.append((endpoint, body))
            if endpoint.endswith("/setModuleTypeInternal"):
                slot, module = body["arguments"]
                chain[f"ModuleType{slot+1}"] = module
                rigs["dirty"] = True
            return {"methodReturnValue": None}

        transport.properties = properties
        transport._request = request
        return transport, chain, rigs, events

    def test_chain_cleanup_only_outside_plan_zero_based_then_full_readback_before_save(self):
        transport, chain, rigs, events = self.transport_fixture()
        chain.update(ModuleType3=1, ModuleType4=7)
        transport._check_remaining_slots()
        self.assertEqual(transport.cleared_slots, [3, 4])
        self.assertEqual([entry[1]["arguments"] for entry in events if entry[0].endswith("setModuleTypeInternal")], [[2, 0], [3, 0]])
        self.assertEqual(events[0], ("journal", "clear-chain"))
        self.assertEqual(rigs["AllRigNames"], [worker.SANDBOX_NAME])
        transport.invoke(worker.CHAIN, "setModuleTypeInternal", [5, 1])
        transport.invoke(worker.CHAIN, "setModuleTypeInternal", [6, 7])
        with self.assertRaisesRegex(worker.WorkerError, "SCRATCH"):
            transport.invoke(worker.RIGS, "saveRig", [])
        chain["ModuleType12"] = 42
        with self.assertRaisesRegex(worker.WorkerError, "14 slots"):
            transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
        chain["ModuleType12"] = 0
        chain["ModuleType6"] = 8
        with self.assertRaisesRegex(worker.WorkerError, "14 slots"):
            transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
        chain["ModuleType6"] = 1
        transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
        self.assertEqual(events[-1][1], {"arguments": ["#RS Test", -1]})
        self.assertFalse(any(entry[0].endswith("/saveRig") for entry in events))

    def test_cleanup_rejects_wrong_target_dirty_unknown_chain_and_failed_readback(self):
        for defect in ("target", "dirty", "unknown", "readback", "unrelated-change"):
            transport, chain, rigs, events = self.transport_fixture()
            chain["ModuleType3"] = 1
            if defect == "target":
                rigs["loadedID"] = "personal-id"
            elif defect == "dirty":
                rigs["dirty"] = True
            elif defect == "unknown":
                chain["ModuleType14"] = False
            else:
                original = transport._request
                def failed(endpoint, method="GET", body=None, **kwargs):
                    result = original(endpoint, method, body, **kwargs)
                    if defect == "readback":
                        chain["ModuleType3"] = 1
                    else:
                        chain["ModuleType14"] = 42
                    return result
                transport._request = failed
            with self.subTest(defect=defect), patch.object(worker.time, "monotonic", side_effect=[0, 4]):
                with self.assertRaises(worker.WorkerError):
                    transport._check_remaining_slots()
            self.assertFalse(transport._chain_checked)
            self.assertEqual(transport.effects_started, defect in ("readback", "unrelated-change"))
            self.assertFalse(any(entry[0].endswith("/saveRigAs") for entry in events))

    def test_transport_guards_each_parameter_load_save_and_name_collision(self):
        transport, chain, rigs, events = self.transport_fixture()
        chain.update(ModuleType6=1, ModuleType7=7)
        transport._check_remaining_slots()
        rigs["loadedID"] = "personal-id"
        with self.assertRaisesRegex(worker.WorkerError, "GUID cible"):
            transport.set_properties("/Evil/Engine/Patch/Amp", {"On": True})
        with self.assertRaisesRegex(worker.WorkerError, "GUID différent"):
            transport.invoke(worker.RIGS, "loadRigConfirm", ["personal-id", ""])
        rigs["loadedID"] = "scratch-id"
        rigs["AllRigNames"].append("#RS Test")
        rigs["AllRigIds"].append("collision-id")
        with self.assertRaisesRegex(worker.WorkerError, "déjà ce nom"):
            transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
        with self.assertRaisesRegex(worker.WorkerError, "absent du plan"):
            transport.invoke(worker.CHAIN, "setModuleTypeInternal", [2, 0])
        self.assertEqual(events, [])

    def test_preview_pins_scratch_guid_and_refuses_collision_or_duplicate_scratch(self):
        preview = self.preview()
        self.assertEqual(preview["preview"]["targetRig"], {"id": "scratch-id", "name": worker.SANDBOX_NAME})
        self.client.rigs["AllRigIds"][1] = "replaced-scratch-id"
        with self.assertRaisesRegex(worker.WorkerError, "depuis"):
            self.apply(preview)
        self.client.rigs["AllRigIds"].append("duplicate-scratch-id")
        self.client.rigs["AllRigNames"].append(worker.SANDBOX_NAME)
        with self.assertRaisesRegex(worker.WorkerError, "unique modèle"):
            self.preview()
        self.client.rigs["AllRigNames"][-1] = "#RS Test"
        with self.assertRaisesRegex(worker.WorkerError, "déjà ce nom"):
            self.preview()
        self.assertEqual(self.write_clients, 0)

    def test_legacy_fw_only_allowed_for_exact_known_binding_never_scratch_or_personal(self):
        self.request["binding"]["rig"]["name"] = "#FW - Legacy"
        with self.assertRaisesRegex(worker.WorkerError, "nouveau rig"):
            self.preview()
        state = self.worker._state(self.client, self.request["host"], True)
        path, _, _ = self.worker._paths(Path(self.directory.name), state)
        store = worker.AtomicBindingStore(path)
        store.record("RigStudioApp", "test-id", rig_id="legacy-id", rig_name="#FW - Legacy",
                     binding_hash="old", app_version=self.worker.catalog.app_version)
        store.save()
        self.client.rigs["AllRigIds"].append("legacy-id")
        self.client.rigs["AllRigNames"].append("#FW - Legacy")
        self.assertEqual(self.preview()["preview"]["mode"], "update")
        self.request["binding"]["rig"]["name"] = "#RS Legacy"
        migrated = self.preview()["preview"]
        self.assertEqual(migrated["rigName"], "#FW - Legacy")
        self.assertIn("ancien nom physique", " ".join(migrated["warnings"]))
        for rig_id, name in (("scratch-id", worker.SANDBOX_NAME), ("original-id", "Original")):
            store.record("RigStudioApp", "test-id", rig_id=rig_id, rig_name=name,
                         binding_hash="old", app_version=self.worker.catalog.app_version)
            store.save()
            with self.assertRaisesRegex(worker.WorkerError, "hors espace"):
                self.preview()
        self.assertEqual(self.write_clients, 0)

    def test_cleanup_failure_retains_durable_phase_and_target_without_save(self):
        transport, chain, _, events = self.transport_fixture()
        chain["ModuleType3"] = 1
        self.worker.write_factory = lambda host, callback: transport

        def factory(host, callback):
            transport._on_effect = callback
            return transport

        self.worker.write_factory = factory
        def failed_cleanup(document, catalog, writer, store, **options):
            writer._check_remaining_slots()
            raise TimeoutError("after cleanup")
        preview = self.preview()
        with patch.object(worker, "provision_rig", side_effect=failed_cleanup):
            with self.assertRaisesRegex(worker.WorkerError, "non confirmé"):
                self.apply(preview)
        marker = next(Path(self.directory.name).rglob("uncertain.json"))
        evidence = json.loads(marker.read_text(encoding="utf-8"))
        self.assertEqual(evidence["phase"], "clear-chain")
        self.assertEqual(evidence["targetRig"], {"id": "scratch-id", "name": worker.SANDBOX_NAME})
        self.assertFalse(any(entry[0].endswith("/saveRigAs") for entry in events))
        self.assertFalse(list(Path(self.directory.name).rglob("bindings.json")))

    def test_capture_mute_precedes_cleanup_and_restore_does_not_retry_failed_cleanup(self):
        transport, chain, rigs, events = self.transport_fixture()
        chain["ModuleType3"] = 1
        properties = transport.properties
        transport.properties = lambda path: {"RigVolume": 0.72} if path.endswith("/Output") else properties(path)
        transport.set_properties("/Evil/Engine/Patch/Output", {"RigVolume": 0.0})
        self.assertEqual(events[0], ("journal", "mute-output"))
        self.assertEqual(chain["ModuleType3"], 1)
        rigs["dirty"] = True  # muting may mark the working copy dirty
        transport._check_remaining_slots()
        self.assertEqual(chain["ModuleType3"], 0)
        self.assertGreater(events.index(("journal", "clear-chain")), 1)
        transport._chain_checked = False  # exercise pusher finally after a preparation failure
        count = len(events)
        transport.set_properties("/Evil/Engine/Patch/Output", {"RigVolume": 0.72})
        self.assertEqual(events[count], ("journal", "restore-output"))
        self.assertEqual(len(events), count + 2)

    def test_save_requires_full_known_library_and_exact_numeric_modules(self):
        for invalid in (None, {}, [None]):
            transport, chain, rigs, events = self.transport_fixture()
            chain.update(ModuleType6=1, ModuleType7=7)
            transport._check_remaining_slots()
            rigs["AllRigNames"] = invalid
            with self.assertRaisesRegex(worker.WorkerError, "Liste des rigs"):
                transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
            self.assertEqual(events, [])
        transport, chain, _, events = self.transport_fixture()
        chain.update(ModuleType6=1, ModuleType7=7)
        with self.assertRaisesRegex(worker.WorkerError, "absent du plan"):
            transport.invoke(worker.CHAIN, "setModuleTypeInternal", [5, True])
        self.assertEqual(events, [])

    def test_transport_bounds_body_and_disables_proxy(self):
        from io import BytesIO
        transport = worker.BoundedReadClient("localhost")
        response = BytesIO(b"x" * (worker.MAX_RESPONSE + 1))
        response.status = 200
        response.headers = {}
        with patch.object(transport._opener, "open", return_value=response):
            with self.assertRaisesRegex(worker.DeviceProtocolError, "volumineuse"):
                transport.properties(worker.RIGS)
        proxy_handlers = [handler for handler in transport._opener.handlers
                          if isinstance(handler, worker.urllib.request.ProxyHandler)]
        self.assertTrue(all(handler.proxies == {} for handler in proxy_handlers))

    def test_acknowledgment_refuses_changed_firmware_and_preserves_evidence(self):
        state = self.worker._state(self.client, self.request["host"], True)
        _, _, marker = self.worker._paths(Path(self.directory.name), state)
        worker.atomic_json(marker, {"device": {**self.worker._identity(state), "appVersion": "old-version"}})
        with self.assertRaisesRegex(worker.WorkerError, "Identité HeadRush différente"):
            self.worker.dispatch({**self.request, "action": "acknowledge", "confirm": True})
        self.assertTrue(marker.exists())

    def test_uncertainty_survives_network_alias_and_device_label_changes(self):
        preview = self.preview()
        state = self.worker._state(self.client, self.request["host"], True)
        _, _, marker = self.worker._paths(Path(self.directory.name), state)
        worker.atomic_json(marker, {"device": self.worker._identity(state), "state": "uncertain"})
        alias = {**self.request, "host": "headrushcore.local", "connectionRevision": 2}
        self.assertTrue(self.worker.dispatch({**alias, "action": "status"})["uncertainWrite"])
        with self.assertRaisesRegex(worker.WorkerError, "précédent incertain"):
            self.worker.dispatch({**alias, "action": "preview"})
        with self.assertRaises(worker.WorkerError):
            self.worker.dispatch({**alias, "action": "apply", "confirm": True,
                                  "previewId": preview["previewId"]})
        with self.assertRaisesRegex(worker.WorkerError, "Restaurer l’adresse"):
            self.worker.dispatch({**alias, "action": "acknowledge", "confirm": True})
        self.client.gui["DeviceName"] = "Renamed Core"
        self.assertTrue(self.worker.dispatch({**alias, "action": "status"})["uncertainWrite"])
        self.assertTrue(marker.exists())
        self.assertEqual(self.write_clients, 0)

    def test_status_reports_what_the_blocked_send_failed_on(self):
        state = self.worker._state(self.client, self.request["host"], True)
        _, _, marker = self.worker._paths(Path(self.directory.name), state)
        worker.atomic_json(marker, {"device": self.worker._identity(state), "state": "uncertain",
                                    "phase": "restore-output",
                                    "error": "Relecture ou sauvegarde finale non confirmée : "
                                             "Amp.Gain : écrit 5.0, relu 4.8"})
        status = self.worker.dispatch({**self.request, "action": "status"})
        self.assertTrue(status["uncertainWrite"])
        self.assertIn("Amp.Gain", status["uncertainCause"])
        self.assertIn("restore-output", status["uncertainCause"])

    def test_status_tolerates_a_blocked_send_journal_without_a_cause(self):
        state = self.worker._state(self.client, self.request["host"], True)
        _, _, marker = self.worker._paths(Path(self.directory.name), state)
        worker.atomic_json(marker, {"device": self.worker._identity(state), "state": "uncertain"})
        self.assertEqual(self.worker.dispatch({**self.request, "action": "status"})["uncertainCause"], "")

    def test_bindings_and_lock_paths_survive_ipv4_mdns_alias(self):
        state = self.worker._state(self.client, self.request["host"], True)
        paths = self.worker._paths(Path(self.directory.name), state)
        store = worker.AtomicBindingStore(paths[0])
        store.record("RigStudioApp", "test-id", rig_id="known-id", rig_name="#RS Test",
                     binding_hash="previous", app_version=self.worker.catalog.app_version)
        store.save()
        self.client.rigs["AllRigIds"].append("known-id")
        self.client.rigs["AllRigNames"].append("#RS Test")
        original = self.preview()
        alias = {**self.request, "host": "headrushcore.local", "connectionRevision": 2}
        aliased = self.worker.dispatch({**alias, "action": "preview"})
        self.assertEqual(original["preview"]["mode"], "update")
        self.assertEqual(aliased["preview"]["mode"], "update")
        self.assertEqual(aliased["preview"]["knownRigId"], original["preview"]["knownRigId"])
        alias_state = self.worker._state(self.client, alias["host"], True)
        self.assertEqual(paths, self.worker._paths(Path(self.directory.name), alias_state))
        self.client.rigs["AllRigIds"].remove("known-id")
        self.client.rigs["AllRigNames"].remove("#RS Test")
        with self.assertRaisesRegex(worker.WorkerError, "précédemment créé absent"):
            self.worker.dispatch({**alias, "action": "preview"})
        self.assertEqual(self.write_clients, 0)


class ListedOrderTests(unittest.TestCase):
    """Use the real compiler, provisioning and guarded transport; no hardware calls."""

    def setUp(self):
        self.engine = worker.Worker()
        self.catalog = self.engine.catalog

    def document(self, modules=("Tri Fuzz", "Graphic EQ", "Amp", "Cab")):
        return {**binding(), "schemaVersion": "rigstudio.headrush.binding.v1",
                "chainOrder": "as-listed", "blocks": [{"module": name} for name in modules]}

    def test_validate_and_preview_preserve_fuzz_eq_amp_cab_order(self):
        document = self.document()
        result = self.engine.dispatch({"action": "validate", "binding": document})
        self.assertTrue(result["applicable"], result["errors"])
        expected = [(1, "Tri Fuzz"), (2, "Graphic EQ"), (3, "Amp"), (4, "Cab")]
        self.assertEqual([(p["slot"], p["module"]) for p in result["placements"]], expected)
        self.assertEqual(result["chainOrder"], "as-listed")
        self.assertEqual(result["routing"], 0)
        client = FakeClient()
        engine = worker.Worker(read_factory=lambda _: client,
            write_factory=lambda *_: self.fail("preview created writer"))
        with tempfile.TemporaryDirectory() as directory, patch.object(
                worker, "catalog_compatibility_errors", return_value=[]):
            preview = engine.dispatch({"action": "preview", "host": "localhost", "dataDir": directory,
                "allowWrite": True, "connectionRevision": 1, "binding": document, "rigId": "ordered"})
        self.assertEqual(preview["preview"]["placements"], result["placements"])

    def test_legacy_contract_unchanged_new_contract_cannot_be_silently_downgraded(self):
        from fretwise.devices.headrush_core.binding_contract import validate_binding_document
        legacy = build_plan(binding(), self.catalog)
        self.assertEqual([p.slot for p in legacy.placements], [6, 7])
        for version, policy in (("fretwise.device.binding.v2", "as-listed"),
                                ("rigstudio.headrush.binding.v1", "anything")):
            document = {**self.document(), "schemaVersion": version, "chainOrder": policy}
            self.assertTrue(validate_binding_document(document))
        document = self.document()
        del document["chainOrder"]
        self.assertTrue(validate_binding_document(document))

    def test_editor_can_choose_unusual_order_twins_and_fourteen_blocks(self):
        from fretwise.devices.headrush_core.chain import assign_listed_slots, ChainError
        modules = ["Cab", "Amp", "Tri Fuzz", "Graphic EQ", "Amp 2"]
        plan = build_plan(self.document(modules), self.catalog)
        self.assertTrue(plan.is_applicable, plan.errors)
        self.assertEqual([p.module for p in plan.placements], modules)
        self.assertEqual(len(assign_listed_slots([(str(i), "Amp") for i in range(14)])), 14)
        for count in (0, 15):
            with self.assertRaises(ChainError):
                assign_listed_slots([(str(i), "Amp") for i in range(count)])
        duplicate = build_plan(self.document(["Amp", "Amp"]), self.catalog)
        self.assertFalse(duplicate.is_applicable)
        self.assertIn("MOVE", " ".join(duplicate.errors))

    def test_nam_keeps_order_and_file_inventory_requirement_without_added_cab(self):
        document = self.document(["Tri Fuzz", "Neural Amp Modeler", "Graphic EQ"])
        document["blocks"][1]["files"] = {"LoadedClone": "Neural Amp Modeler/User/reference.nam"}
        result = self.engine.dispatch({"action": "validate", "binding": document})
        self.assertTrue(result["exportable"], result["errors"])
        self.assertFalse(result["applicable"])
        self.assertTrue(result["inventoryRequired"])
        self.assertEqual([p["module"] for p in result["placements"]],
                         ["Tri Fuzz", "Neural Amp Modeler", "Graphic EQ"])

    def transport(self):
        transport, chain, rigs, events = WorkerTests.transport_fixture(self)
        plan = build_plan(self.document(), self.catalog)
        transport.planned_modules = {p.slot: self.catalog.module_type_id(p.module) for p in plan.placements}
        transport.planned_slots = set(transport.planned_modules)
        transport.planned_routing = 0
        chain["Routing"] = 2  # inherited parallel template must become serial
        # Old reordered rig: both desired modules will be moved by the device.
        chain["ModuleType6"] = self.catalog.module_type_id("Amp")
        chain["ModuleType7"] = self.catalog.module_type_id("Cab")
        rigs["product"] = self.catalog.product
        properties = transport.properties
        transport.properties = lambda path: (
            {"ModuleTypes": list(self.catalog.module_types)} if path == "/Evil/API/Blocks" else
            {"AppVersion": self.catalog.app_version} if path == "/Evil/Gui" else properties(path))
        transport.meta = lambda _: {"properties": {"Routing": {"type": "integer", "minimum": 0.0,
            "maximum": 9.0, "x-options": {"strings": ["S", "SPS-1", "SPS-2", "SPS-3", "PS-1",
                "Vocal", "Dual", "Dual Vox-4", "Dual Vox-2", "DualGuit"]}}}}
        def request(endpoint, method="GET", body=None, **kwargs):
            events.append((endpoint, body))
            if endpoint.endswith("/setModuleTypeInternal"):
                slot, module = body["arguments"]
                if module:
                    for number in range(1, 15):
                        if chain[f"ModuleType{number}"] == module:
                            chain[f"ModuleType{number}"] = 0
                chain[f"ModuleType{slot+1}"] = module
                rigs["dirty"] = True
            elif endpoint == "/object-properties" + worker.CHAIN:
                chain.update(body)
                rigs["dirty"] = True
            elif endpoint.endswith("/saveRigAs"):
                rigs.update(loadedID="new-id", loadedName=body["arguments"][0], dirty=False)
                return {"methodReturnValue": True}  # the engine requires the Core's explicit yes
            elif endpoint.endswith("/loadRigConfirm"):
                return {"methodReturnValue": True}
            return {"methodReturnValue": None}
        transport._request = request
        return transport, chain, rigs, events, plan

    def test_real_provisioning_recompiles_identical_plan_places_and_verifies_in_editor_order(self):
        from fretwise.devices.headrush_core.pusher import plan_token
        transport, chain, rigs, events, plan = self.transport()
        with tempfile.TemporaryDirectory() as directory:
            result = worker.provision_rig(self.document(), self.catalog, transport,
                worker.AtomicBindingStore(Path(directory) / "bindings.json"), known=None,
                confirm=True, confirm_token=plan_token(plan), write_enabled=True,
                settle_s=0, load_wait_s=0)
        self.assertTrue(result.report.ok, result.report.mismatches)
        self.assertEqual(chain["Routing"], 0)
        placed = [e[1]["arguments"] for e in events if e[0].endswith("/setModuleTypeInternal")
                  and e[1]["arguments"][1] != 0]
        self.assertEqual(placed, [[p.slot-1, self.catalog.module_type_id(p.module)] for p in plan.placements])
        self.assertEqual([chain[f"ModuleType{i}"] for i in range(1, 5)], [x[1] for x in placed])
        self.assertEqual(rigs["loadedName"], "#RS Test")
        self.assertIn("Chain.Routing", result.report.verified)
        # Persistence is proven by one in-place reload of the rig just created.
        reloads = [e[1]["arguments"] for e in events if e[0].endswith("/loadRigConfirm")]
        self.assertEqual(reloads, [["new-id", ""]])
        self.assertTrue(result.report.saved)

    def test_after_creation_only_the_created_clean_rig_may_be_reloaded(self):
        transport, _, rigs, events, _ = self.transport()
        transport._created_name = "#RS Test"
        for state in ({"loadedID": "new-id", "loadedName": "Hand made", "dirty": False},
                      {"loadedID": "new-id", "loadedName": "#RS Test", "dirty": True},
                      {"loadedID": transport.target_id, "loadedName": "#RS Test", "dirty": False}):
            rigs.update(state)
            with self.assertRaisesRegex(worker.WorkerError, "Rechargement de contrôle refusé"):
                transport.invoke(worker.RIGS, "loadRigConfirm", [rigs["loadedID"], ""])
        rigs.update(loadedID="new-id", loadedName="#RS Test", dirty=False)
        with self.assertRaisesRegex(worker.WorkerError, "Rechargement de contrôle refusé"):
            transport.invoke(worker.RIGS, "loadRigConfirm", ["other-id", ""])
        self.assertEqual(events, [])
        self.assertIs(transport.invoke(worker.RIGS, "loadRigConfirm", ["new-id", ""]), True)

    def test_missing_or_changed_routing_contract_refuses_before_mutation(self):
        from fretwise.devices.headrush_core.compatibility import catalog_compatibility_errors
        for defect in ({}, {"type": "number"}, {"type": "integer", "minimum": 0, "maximum": 9,
                                                "readOnly": True, "x-options": {"strings": ["S"]}}):
            transport, _, _, events, plan = self.transport()
            transport.meta = lambda _, value=defect: {"properties": {"Routing": value}}
            self.assertTrue(catalog_compatibility_errors(transport, self.catalog, plan))
            self.assertEqual(events, [])

    def test_failed_routing_readback_and_wrong_order_never_save(self):
        from fretwise.devices.headrush_core.pusher import _verify_params
        transport, chain, _, events, plan = self.transport()
        transport._check_remaining_slots()
        original = transport._request
        def ignore_routing(endpoint, *args, **kwargs):
            result = original(endpoint, *args, **kwargs)
            if endpoint == "/object-properties" + worker.CHAIN:
                chain["Routing"] = 2
            return result
        transport._request = ignore_routing
        with patch.object(worker.time, "monotonic", side_effect=[0, 4]):
            with self.assertRaisesRegex(worker.WorkerError, "Routage série"):
                transport.set_properties(worker.CHAIN, {"Routing": 0})
        _, mismatches = _verify_params(transport, plan, self.catalog)
        self.assertTrue(mismatches)
        self.assertFalse(any(e[0].endswith("/saveRigAs") for e in events))
        for p in plan.placements:
            chain[f"ModuleType{p.slot}"] = self.catalog.module_type_id(p.module)
        with self.assertRaisesRegex(worker.WorkerError, "routage série"):
            transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
        chain["Routing"] = 0
        chain["ModuleType1"], chain["ModuleType3"] = chain["ModuleType3"], chain["ModuleType1"]
        with self.assertRaisesRegex(worker.WorkerError, "14 slots"):
            transport.invoke(worker.RIGS, "saveRigAs", ["#RS Test", -1])
        self.assertFalse(any(e[0].endswith("/saveRigAs") for e in events))


if __name__ == "__main__":
    unittest.main()
