"""Worker authority and failure tests. All device transports are local fakes."""

from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import worker


def binding() -> dict:
    return {"schemaVersion": "fretwise.device.binding.v2",
            "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
            "rig": {"name": "#FW - Test"}, "song": {"artist": "Test", "title": "Test"},
            "blocks": [{"module": "Amp", "params": {"On": True, "Type": "82 Lead 800 100W", "GainA": 62}},
                       {"module": "Cab", "params": {"On": True, "CabType": "4x12 Green 25W"}}]}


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

    def test_vendor_loads_and_verifies_scratch_before_parameter_application_from_empty(self):
        from fretwise.devices.headrush_core import provision
        for load_succeeds in (True, False):
            with self.subTest(load_succeeds=load_succeeds):
                self.client.rigs.update(loadedID="", loadedName="")
                events = []

                def invoke(path, method, arguments):
                    events.append((path, method, arguments))
                    if load_succeeds:
                        self.client.rigs.update(loadedID="scratch-id", loadedName="#FW - SCRATCH")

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
            client.rigs.update(loadedID="new-id", loadedName="#FW - Test")
            return ProvisionResult("create", "new-id", "#FW - Test", None,
                report=ApplyReport(False, "#FW - Test", verified=["GainA"], saved=False))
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
        store.record("RigStudioApp", "test-id", rig_id="known-id", rig_name="#FW - Test",
                     binding_hash=binding_hash(self.worker._document(self.request)),
                     app_version=self.worker.catalog.app_version)
        store.save()
        self.client.rigs["AllRigIds"].append("known-id")
        self.client.rigs["AllRigNames"].append("#FW - Test")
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

    def test_chain_guard_allows_replacement_but_refuses_orphan_without_effect(self):
        transport = worker.BoundedWriteClient("localhost", lambda: self.fail("effect started"))
        chain = {f"ModuleType{slot}": 0 for slot in range(1, 15)}
        chain["ModuleType6"] = 42
        transport.planned_slots = {6, 7}
        with patch.object(transport, "properties", return_value=chain):
            transport._check_remaining_slots()
        transport._chain_checked = False
        chain["ModuleType12"] = 42
        with patch.object(transport, "properties", return_value=chain):
            with self.assertRaisesRegex(worker.WorkerError, "slot 12"):
                transport._check_remaining_slots()
        self.assertFalse(transport.effects_started)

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

    def test_bindings_and_lock_paths_survive_ipv4_mdns_alias(self):
        state = self.worker._state(self.client, self.request["host"], True)
        paths = self.worker._paths(Path(self.directory.name), state)
        store = worker.AtomicBindingStore(paths[0])
        store.record("RigStudioApp", "test-id", rig_id="known-id", rig_name="#FW - Test",
                     binding_hash="previous", app_version=self.worker.catalog.app_version)
        store.save()
        self.client.rigs["AllRigIds"].append("known-id")
        self.client.rigs["AllRigNames"].append("#FW - Test")
        original = self.preview()
        alias = {**self.request, "host": "headrushcore.local", "connectionRevision": 2}
        aliased = self.worker.dispatch({**alias, "action": "preview"})
        self.assertEqual(original["preview"]["mode"], "update")
        self.assertEqual(aliased["preview"]["mode"], "update")
        self.assertEqual(aliased["preview"]["knownRigId"], original["preview"]["knownRigId"])
        alias_state = self.worker._state(self.client, alias["host"], True)
        self.assertEqual(paths, self.worker._paths(Path(self.directory.name), alias_state))
        self.client.rigs["AllRigIds"].remove("known-id")
        self.client.rigs["AllRigNames"].remove("#FW - Test")
        with self.assertRaisesRegex(worker.WorkerError, "précédemment créé absent"):
            self.worker.dispatch({**alias, "action": "preview"})
        self.assertEqual(self.write_clients, 0)


if __name__ == "__main__":
    unittest.main()
