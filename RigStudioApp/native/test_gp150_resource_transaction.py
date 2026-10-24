"""Hostile offline tests for resource preview, backup, confirmation and uncertainty."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gp150_protocol import ProtocolError, ProtocolTimeout, preset_name
from gp150_resource_transaction import apply_resource, inspect_resource, preview_resource
from gp150_resources import prepare_resource, resource_wire_slot
from gp150_transaction import GP150PreflightError, _durable
from test_gp150_resources import resource_prst, snap_fixture, wav_fixture


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class ResourceSession:
    """Independent stateful fake; no BLE or production session implementation."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.identity = {"product": "GP-150", "productCode": "0x1500",
                         "productVerified": True, "firmware": "1.1.1"}
        self.presets: dict[int, bytes] = {}
        for slot in range(200):
            value = bytearray(resource_prst())
            value[4:8] = slot.to_bytes(4, "little")
            self.presets[slot] = bytes(value)
        self.active = 12
        self.modified: bool | None = False
        self.reads: list[int] = []
        self.writes: list[tuple[str, int, str, bytes]] = []
        self.mode = "ok"
        self.failed_read: int | None = None
        self.inventory_calls = 0
        self.banks = {key: [{"slot": slot, "name": "None" if slot == 0 else "Empty", "empty": True}
                            for slot in range(count)]
                      for key, count in (("nams", 101), ("irs", 20), ("snaptones", 101))}

    async def read_current_state(self) -> dict[str, object]:
        data = self.presets[self.active]
        return {"slot": self.active, "preset": data, "storedPreset": data,
                "modified": self.modified, "name": preset_name(data)}

    async def inventory(self) -> dict[str, object]:
        self.inventory_calls += 1
        banks = copy.deepcopy(self.banks)
        banks["presets"] = [{"slot": slot, "name": preset_name(data), "empty": False}
                            for slot, data in self.presets.items()]
        if self.mode == "incomplete": banks["irs"].pop()
        if self.mode == "change_during_preview" and self.inventory_calls == 2:
            banks["irs"][2]["name"] = "Other"
        return banks

    async def read_preset(self, slot: int) -> bytes:
        self.reads.append(slot)
        if slot == self.failed_read:
            raise ProtocolTimeout("preset read timeout")
        return self.presets[slot]

    async def write_resource(self, kind: str, slot: int, name: str, data: bytes) -> dict[str, object]:
        # Assert durability at the actual mutation boundary, not only afterward.
        if not (self.root / "pending-gp150.json").is_file():
            raise AssertionError("upload attempted without durable pending marker")
        marker = json.loads((self.root / "pending-gp150.json").read_text(encoding="utf8"))
        backup = Path(marker["backupPath"])
        if len(list((backup / "presets").glob("*.prst"))) != 200:
            raise AssertionError("upload attempted without 200 preset backups")
        archived = backup / ("candidate.bin" if not self.writes else "previous.bin")
        if not archived.is_file() or archived.read_bytes() != data:
            raise AssertionError("uploaded bytes differ from archived bytes")
        self.writes.append((kind, slot, name, data))
        wire = resource_wire_slot(kind, slot)
        table = {"nam": "nams", "ir": "irs", "snaptone": "snaptones"}[kind]
        entry = {"slot": wire, "name": name, "empty": False}
        self.banks[table][wire] = entry
        if self.mode == "lost_done": raise ProtocolTimeout("resource DONE lost")
        if self.mode == "cancel_after_write": raise asyncio.CancelledError("cancelled after upload")
        if self.mode in ("first_done_lost", "rollback_changes_other") and len(self.writes) == 1:
            raise ProtocolTimeout("candidate DONE lost")
        if self.mode == "first_cancel" and len(self.writes) == 1:
            raise asyncio.CancelledError("candidate cancelled after upload")
        if self.mode == "change_other_after_write":
            self.banks["irs"][3] = {"slot": 3, "name": "Changed", "empty": False}
        if self.mode == "rollback_changes_other" and len(self.writes) == 2:
            self.banks["irs"][3] = {"slot": 3, "name": "Changed", "empty": False}
        if self.mode == "change_selection_after_write": self.active = 13
        if self.mode == "dirty_after_write": self.modified = True
        if self.mode == "wrong_name": self.banks[table][wire]["name"] = "Different"
        return dict(entry)


class ResourceTransactionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        asyncio.get_running_loop().slow_callback_duration = 5
        self.temporary = tempfile.TemporaryDirectory(prefix="rigstudio-resource-qa-")
        self.root = Path(self.temporary.name)
        self.source = self.root / "source.wav"
        self.source.write_bytes(wav_fixture([1, -1, 7]))
        self.address = "AA:BB:CC:DD:EE:FF"
        self.session = ResourceSession(self.root)
        self.device = {"id": self.address, "name": "GP-150 BLE", "firmware": "1.1.1"}

    async def asyncTearDown(self) -> None:
        self.temporary.cleanup()

    def request(self, **updates: object) -> dict[str, object]:
        value = {"sourcePath": str(self.source), "sourceSha256": sha(self.source.read_bytes()),
                 "sourceFormat": ".wav", "sourceName": "Original.wav", "address": self.address,
                 "evidenceDir": str(self.root), "slot": 1, "name": "TESTIR"}
        return {**value, **updates}

    async def preview(self, **updates: object) -> dict[str, object]:
        return await preview_resource(self.session, self.request(**updates), self.device)

    async def apply(self, preview: dict[str, object], **updates: object) -> dict[str, object]:
        return await apply_resource(self.session, {"address": self.address,
            "evidenceDir": str(self.root), "nativePreviewId": preview["nativePreviewId"],
            "nativePlanSha256": preview["nativePlanSha256"],
            "confirmed": True, **updates})

    def lineage(self, name: str = "PREVIOUS") -> bytes:
        data = prepare_resource("ir", wav_fixture([4, 5, 6]), ".wav", name, 1).data
        run = self.root / "resource-upload-20261024T010101Z-lineage"
        run.mkdir()
        (run / "candidate.bin").write_bytes(data)
        (run / "report.json").write_text(json.dumps({"address": self.address.lower(),
            "kind": "ir", "slot": 1, "name": name, "preparedSha256": sha(data),
            "ok": True, "recoveryRequired": False}), encoding="utf8")
        self.session.banks["irs"][0] = {"slot": 0, "name": name, "empty": False}
        return data

    def manual_backup(self) -> dict[str, object]:
        path = self.root / "old-original.wav"
        path.write_bytes(wav_fixture([11, 12, -13]))
        self.session.banks["irs"][0] = {"slot": 0, "name": "ORIGINAL", "empty": False}
        return {"backupSourcePath": str(path), "backupSourceSha256": sha(path.read_bytes()),
                "backupSourceFormat": ".wav", "backupSourceName": "Original.wav",
                "backupConfirmed": True}

    async def test_inspection_is_local_only_and_reports_conversion(self) -> None:
        result = inspect_resource(self.request())
        self.assertEqual(result["source"]["sha256"], sha(self.source.read_bytes()))
        self.assertEqual(result["source"]["kind"], "ir")
        self.assertEqual(result["source"]["conversion"]["outputSampleRate"], 44100)
        self.assertEqual(self.session.reads, [])
        self.assertEqual(self.session.writes, [])

    async def test_success_archives_all_200_and_scans_before_and_after_single_upload(self) -> None:
        original = copy.deepcopy(self.session.presets)
        preview = await self.preview()
        self.assertTrue(preview["allowed"])
        self.assertFalse(preview["contentVerified"])
        self.assertEqual(self.session.reads, list(range(200)))
        self.assertEqual(self.session.writes, [])
        report = await self.apply(preview)
        self.assertTrue(report["ok"])
        self.assertTrue(report["uploaded"])
        self.assertTrue(report["verified"])
        self.assertFalse(report["contentVerified"])
        self.assertEqual(report["verificationLevel"], "name")
        self.assertFalse(report["restored"])
        self.assertEqual(self.session.reads, list(range(200)) * 3)
        self.assertEqual(len(self.session.writes), 1)
        self.assertEqual(self.session.presets, original)
        self.assertEqual(self.session.active, 12)
        backup = Path(report["backupPath"])
        self.assertEqual((backup / "source.bin").read_bytes(), self.source.read_bytes())
        for slot, expected in original.items():
            self.assertEqual((backup / "presets" / f"{slot:03d}.prst").read_bytes(), expected)
        self.assertFalse((self.root / "pending-gp150.json").exists())
        self.assertEqual(json.loads(Path(report["reportPath"]).read_text(encoding="utf8")), report)
        with self.assertRaisesRegex(GP150PreflightError, "utilisé"):
            await self.apply(preview)
        self.assertEqual(len(self.session.writes), 1)

    async def test_occupied_unknown_binary_blocks_even_with_confirmation(self) -> None:
        self.session.banks["irs"][0] = {"slot": 0, "name": "UNKNOWN", "empty": False}
        preview = await self.preview()
        self.assertFalse(preview["allowed"])
        self.assertFalse(preview["backupAvailable"])
        self.assertEqual(preview["backupKind"], "unavailable")
        with self.assertRaises(GP150PreflightError):
            await self.apply(preview, acknowledgementOccupied=True)
        self.assertEqual(self.session.writes, [])

    async def test_bypassed_dependency_is_listed_and_requires_explicit_acknowledgement(self) -> None:
        data = bytearray(resource_prst(cab_uid=0x0A100000, cab_enabled=False))
        data[4:8] = (199).to_bytes(4, "little")
        self.session.presets[199] = bytes(data)
        preview = await self.preview()
        self.assertEqual(preview["dependentPresets"], [{"slot": 199,
            "name": preset_name(bytes(data)), "enabled": False, "module": 6}])
        with self.assertRaisesRegex(GP150PreflightError, "presets concernés"):
            await self.apply(preview)
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertTrue(report["ok"])
        self.assertEqual(self.session.presets[199], bytes(data))

    async def test_previous_upload_backup_preserved_but_never_claimed_downloaded(self) -> None:
        previous = self.lineage()
        preview = await self.preview()
        self.assertTrue(preview["allowed"])
        self.assertEqual(preview["backupKind"], "previous-rigstudio-upload")
        self.assertIn("même nom", " ".join(preview["warnings"]))
        with self.assertRaises(GP150PreflightError): await self.apply(preview)
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertTrue(report["ok"])
        self.assertEqual((Path(report["backupPath"]) / "previous.bin").read_bytes(), previous)
        self.assertEqual((Path(report["reportPath"]).parent / "previous.bin").read_bytes(), previous)
        self.assertFalse(report["contentVerified"])

    async def test_latest_failed_lineage_or_changed_remote_name_cannot_authorize_replacement(self) -> None:
        self.lineage()
        self.session.banks["irs"][0]["name"] = "Other"
        self.assertFalse((await self.preview())["allowed"])
        self.session.banks["irs"][0]["name"] = "PREVIOUS"
        path = self.root / "resource-upload-99999999-latest"
        path.mkdir()
        (path / "report.json").write_text(json.dumps({"address": self.address.lower(),
            "kind": "ir", "slot": 1, "name": "PREVIOUS", "ok": False}), encoding="utf8")
        self.assertFalse((await self.preview())["allowed"])

    async def test_changed_remote_slot_after_preview_blocks_without_upload(self) -> None:
        preview = await self.preview()
        self.session.banks["irs"][0] = {"slot": 0, "name": "External", "empty": False}
        with self.assertRaisesRegex(GP150PreflightError, "changé"):
            await self.apply(preview)
        self.assertEqual(self.session.writes, [])

    async def test_incomplete_dirty_or_unknown_reference_blocks_preview(self) -> None:
        for mode in ("incomplete", "dirty", "missing", "change_during_preview", "unknown"):
            with self.subTest(mode=mode):
                self.session = ResourceSession(self.root)
                if mode == "dirty": self.session.modified = True
                elif mode == "missing": self.session.failed_read = 125
                elif mode == "unknown":
                    data = bytearray(resource_prst(nam_uid=0x10000014))
                    data[4:8] = (125).to_bytes(4, "little")
                    self.session.presets[125] = bytes(data)
                else: self.session.mode = mode
                with self.assertRaises(ProtocolError): await self.preview()
                self.assertEqual(self.session.writes, [])

    async def test_changed_current_selection_or_unrelated_preset_invalidates_preview(self) -> None:
        preview = await self.preview()
        self.session.active = 13
        with self.assertRaises(GP150PreflightError): await self.apply(preview)
        self.session.active = 12
        changed = bytearray(resource_prst(cab_uid=0x0A100004))
        changed[4:8] = (45).to_bytes(4, "little")
        self.session.presets[45] = bytes(changed)
        with self.assertRaises(GP150PreflightError): await self.apply(preview)
        self.assertEqual(self.session.writes, [])

    async def test_candidate_source_snapshot_and_preset_tamper_block_before_mutation(self) -> None:
        preview = await self.preview()
        run = Path(preview["backupPath"])
        for relative in ("candidate.bin", "source.bin", "snapshot.json", "presets/199.prst"):
            path = run / relative; original = path.read_bytes()
            try:
                modified = bytearray(original); modified[-1] ^= 1
                path.write_bytes(modified)
                with self.subTest(path=relative), self.assertRaises(GP150PreflightError):
                    await self.apply(preview)
                self.assertEqual(self.session.writes, [])
            finally: path.write_bytes(original)

    async def test_displayed_confirmation_digest_binds_plan_name_slot_and_backup_provenance(self) -> None:
        preview = await self.preview()
        plan_path = Path(preview["backupPath"]) / "plan.json"
        original = plan_path.read_bytes()
        for field, value in (("name", "OTHER"), ("slot", 2), ("occupied", True),
                             ("backupKind", "user-supplied-original")):
            try:
                plan = json.loads(original)
                plan[field] = value
                plan_path.write_text(json.dumps(plan), encoding="utf8")
                with self.subTest(field=field), self.assertRaisesRegex(GP150PreflightError, "confirmation"):
                    await self.apply(preview, acknowledgementOccupied=True)
                self.assertEqual(self.session.writes, [])
            finally:
                plan_path.write_bytes(original)
        with self.assertRaisesRegex(GP150PreflightError, "confirmation"):
            await self.apply(preview, nativePlanSha256=None)

    async def test_explicit_original_backup_is_preserved_and_required_for_occupied_slot(self) -> None:
        backup = self.manual_backup()
        self.assertFalse((await self.preview(**{**backup, "backupConfirmed": False}))["allowed"])
        preview = await self.preview(**backup)
        self.assertTrue(preview["allowed"])
        self.assertEqual(preview["backupKind"], "user-supplied-original")
        self.assertIn("n'a pas été téléchargée", " ".join(preview["warnings"]))
        self.assertEqual(preview["backupSource"]["sha256"], backup["backupSourceSha256"])
        run = Path(preview["backupPath"])
        old_source = Path(backup["backupSourcePath"]).read_bytes()
        self.assertEqual((run / "previous-source.bin").read_bytes(), old_source)
        self.assertEqual((run / "previous.bin").read_bytes(),
                         prepare_resource("ir", old_source, ".wav", "ORIGINAL", 1).data)
        with self.assertRaisesRegex(GP150PreflightError, "remplacement"):
            await self.apply(preview)
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertTrue(report["ok"])
        self.assertFalse(report["contentVerified"])

    async def test_wrong_or_modified_manual_backup_blocks_before_write(self) -> None:
        backup = self.manual_backup()
        with self.assertRaisesRegex(ProtocolError, "empreinte"):
            await self.preview(**{**backup, "backupSourceSha256": "0" * 64})
        wrong = self.root / "other.clo"
        wrong.write_bytes(snap_fixture())
        with self.assertRaisesRegex(ProtocolError, "même type"):
            await self.preview(**{**backup, "backupSourcePath": str(wrong),
                "backupSourceSha256": sha(wrong.read_bytes()), "backupSourceFormat": ".clo"})
        preview = await self.preview(**backup)
        run = Path(preview["backupPath"])
        for relative in ("previous.bin", "previous-source.bin"):
            path = run / relative
            original = path.read_bytes()
            try:
                path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
                with self.subTest(path=relative), self.assertRaises(GP150PreflightError):
                    await self.apply(preview, acknowledgementOccupied=True)
            finally:
                path.write_bytes(original)
        self.assertEqual(self.session.writes, [])

    async def test_failed_candidate_restores_one_local_previous_copy_with_name_only_proof(self) -> None:
        previous = self.lineage()
        self.session.mode = "first_done_lost"
        preview = await self.preview()
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertFalse(report["ok"])
        self.assertTrue(report["restored"])
        self.assertFalse(report["uploaded"])
        self.assertFalse(report["verified"])
        self.assertEqual(report["verificationLevel"], "none")
        self.assertFalse(report["recoveryRequired"])
        self.assertEqual(report["restorationVerificationLevel"], "name")
        self.assertFalse(report["contentVerified"])
        self.assertEqual(len(self.session.writes), 2)
        self.assertEqual(self.session.writes[1], ("ir", 1, "PREVIOUS", previous))
        self.assertEqual(self.session.reads, list(range(200)) * 3)
        self.assertEqual(self.session.active, 12)
        self.assertFalse((self.root / "pending-gp150.json").exists())
        with self.assertRaisesRegex(GP150PreflightError, "utilisé"):
            await self.apply(preview, acknowledgementOccupied=True)
        self.assertEqual(len(self.session.writes), 2)

    async def test_cancelled_candidate_restores_explicit_original_once(self) -> None:
        backup = self.manual_backup()
        preview = await self.preview(**backup)
        self.session.mode = "first_cancel"
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertFalse(report["ok"])
        self.assertTrue(report["restored"])
        self.assertEqual(report["backupKind"], "user-supplied-original")
        self.assertEqual(len(self.session.writes), 2)
        self.assertEqual(self.session.writes[1][2], "ORIGINAL")
        self.assertFalse(report["recoveryRequired"])
        self.assertEqual(self.session.reads, list(range(200)) * 3)

    async def test_failed_restoration_retains_pending_without_third_upload(self) -> None:
        self.lineage()
        preview = await self.preview()
        self.session.mode = "lost_done"
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertFalse(report["ok"])
        self.assertFalse(report["restored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertIn("restoreError", report)
        self.assertEqual(len(self.session.writes), 2)
        self.assertTrue(Path(report["pendingPath"]).exists())
        with self.assertRaises(GP150PreflightError):
            await self.apply(preview, acknowledgementOccupied=True)
        self.assertEqual(len(self.session.writes), 2)

    async def test_restored_name_with_changed_other_slot_remains_uncertain(self) -> None:
        self.lineage()
        preview = await self.preview()
        self.session.mode = "rollback_changes_other"
        report = await self.apply(preview, acknowledgementOccupied=True)
        self.assertFalse(report["ok"])
        self.assertFalse(report["restored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertIn("restoreError", report)
        self.assertEqual(self.session.banks["irs"][0]["name"], "PREVIOUS")
        self.assertEqual(self.session.reads, list(range(200)) * 3)
        self.assertEqual(len(self.session.writes), 2)
        self.assertTrue(Path(report["pendingPath"]).exists())

    async def test_unknown_product_or_firmware_refuses_before_presets_or_upload(self) -> None:
        for change in ({"productVerified": False}, {"productCode": "0x1800"},
                       {"firmware": "1.1.2"}):
            self.session = ResourceSession(self.root)
            self.session.identity.update(change)
            with self.subTest(change=change), self.assertRaisesRegex(ProtocolError, "firmware"):
                await self.preview()
            self.assertEqual(self.session.reads, [])
            self.assertEqual(self.session.writes, [])

    async def test_missing_confirmation_expired_token_and_other_address_do_not_write(self) -> None:
        preview = await self.preview()
        for values in ({"confirmed": False}, {"address": "11:22:33:44:55:66"},
                       {"nativePreviewId": "../elsewhere"}):
            with self.subTest(values=values), self.assertRaises(GP150PreflightError):
                await self.apply(preview, **values)
        with patch("gp150_resource_transaction.time.time", return_value=9e12):
            with self.assertRaisesRegex(GP150PreflightError, "expiré"):
                await self.apply(preview)
        self.assertEqual(self.session.writes, [])

    async def test_lost_done_or_cancel_after_mutation_preserves_global_lock_and_never_retries(self) -> None:
        for mode in ("lost_done", "cancel_after_write"):
            with self.subTest(mode=mode):
                # Separate evidence roots ensure one pending marker does not
                # intentionally prevent the next independent failure scenario.
                with tempfile.TemporaryDirectory(prefix="rigstudio-lost-resource-") as temp:
                    root = Path(temp); session = ResourceSession(root); session.mode = mode
                    request = {**self.request(), "evidenceDir": str(root)}
                    preview = await preview_resource(session, request, self.device)
                    apply = {"address": self.address, "evidenceDir": str(root),
                             "nativePreviewId": preview["nativePreviewId"],
                             "nativePlanSha256": preview["nativePlanSha256"], "confirmed": True}
                    report = await apply_resource(session, apply)
                    self.assertFalse(report["ok"])
                    self.assertTrue(report["recoveryRequired"])
                    self.assertTrue(Path(report["pendingPath"]).exists())
                    self.assertEqual(len(session.writes), 1)
                    self.assertTrue(Path(report["backupPath"]).exists())
                    with self.assertRaises(GP150PreflightError):
                        await apply_resource(session, {**apply, "address": "11:22:33:44:55:66"})
                    self.assertEqual(len(session.writes), 1)

    async def test_unrelated_mutation_after_upload_is_uncertain_without_automatic_rollback(self) -> None:
        self.session.mode = "change_other_after_write"
        preview = await self.preview()
        report = await self.apply(preview)
        self.assertFalse(report["ok"])
        self.assertTrue(report["uploaded"])
        self.assertTrue(report["recoveryRequired"])
        self.assertEqual(len(self.session.writes), 1)
        self.assertTrue(Path(report["pendingPath"]).exists())

    async def test_disk_failure_before_upload_never_mutates_device(self) -> None:
        preview = await self.preview()
        with patch("gp150_resource_transaction._durable", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(GP150PreflightError, "disk full"):
                await self.apply(preview)
        self.assertEqual(self.session.writes, [])

    async def test_failed_report_publication_keeps_proof_paths_but_no_nonexistent_report(self) -> None:
        preview = await self.preview()
        def fail_report(path: Path, data: bytes) -> None:
            if path.name == "report.json": raise OSError("report disk full")
            _durable(path, data)
        with patch("gp150_resource_transaction._durable", side_effect=fail_report):
            report = await self.apply(preview)
        self.assertFalse(report["ok"])
        self.assertTrue(report["uploaded"])
        self.assertTrue(report["recoveryRequired"])
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertTrue(Path(report["backupPath"]).exists())
        self.assertNotIn("reportPath", report)
        self.assertEqual(len(self.session.writes), 1)

    async def test_marker_cleanup_failure_retains_completed_name_receipt_and_lock(self) -> None:
        preview = await self.preview()
        original = Path.unlink
        def fail_marker(path: Path, *args: object, **kwargs: object) -> None:
            if path.name == "pending-gp150.json": raise PermissionError("marker locked")
            original(path, *args, **kwargs)
        with patch.object(Path, "unlink", fail_marker):
            report = await self.apply(preview)
        self.assertFalse(report["ok"])
        self.assertTrue(report["verified"])
        self.assertTrue(report["recoveryRequired"])
        self.assertTrue(Path(report["reportPath"]).exists())
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertEqual(len(self.session.writes), 1)


if __name__ == "__main__":
    unittest.main()
