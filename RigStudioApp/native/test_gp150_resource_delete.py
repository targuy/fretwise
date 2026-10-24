"""Stateful offline checks for recoverable deletion and stale backup lineage."""
from __future__ import annotations

import asyncio
import copy
import json
import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from gp150_protocol import ProtocolError, ProtocolTimeout
from gp150_resource_delete import apply_delete, preview_delete
from gp150_resource_transaction import _previous
from gp150_resources import prepare_resource, resource_wire_slot
from gp150_transaction import GP150PreflightError, _durable
from test_gp150_resource_transaction import ResourceSession, sha
from test_gp150_resources import nam_fixture, resource_prst, snap_fixture, wav_fixture


class DeleteSession(ResourceSession):
    """Independent mutator asserts persistent backups before any device effect."""

    def __init__(self, root: Path) -> None:
        super().__init__(root)
        self.deletes: list[tuple[str, int]] = []

    def proof(self) -> Path:
        marker = self.root / "pending-gp150.json"
        assert marker.is_file(), "mutation without durable journal"
        backup = Path(json.loads(marker.read_text(encoding="utf8"))["backupPath"])
        assert len(list((backup / "presets").glob("*.prst"))) == 200
        assert (backup / "previous.bin").stat().st_size == 8192
        assert (backup / "consumed.json").is_file()
        return backup

    def entry(self, kind: str, slot: int) -> dict[str, object]:
        return self.banks[{"ir": "irs", "nam": "nams", "snaptone": "snaptones"}[kind]][
            resource_wire_slot(kind, slot)]

    async def delete_resource(self, kind: str, slot: int) -> dict[str, object]:
        self.proof()
        self.deletes.append((kind, slot))
        self.entry(kind, slot).update(name="Empty", empty=True)
        if self.mode in ("lost_ack", "restore_fails"):
            raise ProtocolTimeout("delete ACK lost")
        if self.mode == "cancel":
            raise asyncio.CancelledError("cancelled after mutation")
        if self.mode == "occupied":
            self.entry(kind, slot).update(empty=False)
        if self.mode == "other_changed":
            self.banks["irs"][19].update(name="UNRELATED", empty=False)
        return dict(self.entry(kind, slot))

    async def write_resource(self, kind: str, slot: int, name: str, data: bytes) -> dict[str, object]:
        backup = self.proof()
        assert (backup / "previous.bin").read_bytes() == data
        self.writes.append((kind, slot, name, data))
        if self.mode == "restore_fails":
            raise ProtocolTimeout("restore failed")
        self.entry(kind, slot).update(name=name, empty=False)
        return dict(self.entry(kind, slot))


class ResourceDeleteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        asyncio.get_running_loop().slow_callback_duration = 5
        self.temporary = tempfile.TemporaryDirectory(prefix="rigstudio-delete-qa-")
        self.root = Path(self.temporary.name)
        self.address = "AA:BB:CC:DD:EE:FF"
        self.session = DeleteSession(self.root)
        self.device = {"id": self.address, "name": "GP-150 BLE", "firmware": "1.1.1"}

    async def asyncTearDown(self) -> None:
        self.temporary.cleanup()

    def lineage(self, kind: str = "snaptone", slot: int = 51, name: str = "RS SNAP TEST",
                stamp: str = "20261024T010101Z") -> bytes:
        extension, source = {"ir": ("wav", wav_fixture([11, -7, 20])),
                             "nam": ("nam", nam_fixture()),
                             "snaptone": ("clo", snap_fixture())}[kind]
        prepared = prepare_resource(kind, source, extension, name, slot).data
        token = str(uuid.uuid4())
        preview = self.root / ("resource-preview-" + token)
        preview.mkdir()
        (preview / "plan.json").write_text(json.dumps({"source": {
            "format": extension, "sha256": sha(source)}}), encoding="utf8")
        run = self.root / ("resource-upload-" + stamp + "-" + token)
        run.mkdir()
        (run / "candidate.bin").write_bytes(prepared)
        (run / "source.bin").write_bytes(source)
        (run / "report.json").write_text(json.dumps({"address": self.address.lower(),
            "kind": kind, "slot": slot, "name": name, "preparedSha256": sha(prepared),
            "sourceSha256": sha(source), "previewId": token,
            "ok": True, "recoveryRequired": False}), encoding="utf8")
        self.session.entry(kind, slot).update(name=name, empty=False)
        return prepared

    async def preview(self, kind: str = "snaptone", slot: int = 51,
                      **updates: object) -> dict[str, object]:
        return await preview_delete(self.session, {"address": self.address,
            "evidenceDir": str(self.root), "kind": kind, "slot": slot, **updates}, self.device)

    async def apply(self, preview: dict[str, object], **updates: object) -> dict[str, object]:
        return await apply_delete(self.session, {"address": self.address,
            "evidenceDir": str(self.root), "nativePreviewId": preview["nativePreviewId"],
            "nativePlanSha256": preview["nativePlanSha256"], "confirmed": True, **updates})

    async def test_all_namespaces_delete_exact_slot_once_keep_original_and_200_presets(self) -> None:
        presets = copy.deepcopy(self.session.presets)
        for kind, slot, name in (("snaptone", 51, "RS SNAP TEST"), ("ir", 1, "CAB"),
                                 ("nam", 8, "JCM800")):
            with self.subTest(kind=kind):
                prepared = self.lineage(kind, slot, name)
                before = copy.deepcopy(self.session.banks)
                preview = await self.preview(kind, slot)
                self.assertTrue(preview["allowed"])
                self.assertEqual(preview["presetsScanned"], 200)
                self.assertFalse(self.session.entry(kind, slot)["empty"])
                report = await self.apply(preview)
                self.assertTrue(report["ok"])
                self.assertTrue(report["deleted"])
                self.assertTrue(report["verified"])
                self.assertEqual(report["verificationLevel"], "empty-slot")
                self.assertFalse(report["contentVerified"])
                self.assertFalse(report["recoveryRequired"])
                self.assertEqual(self.session.deletes[-1], (kind, slot))
                self.assertEqual(self.session.writes, [])
                backup = Path(report["backupPath"])
                self.assertEqual((backup / "previous.bin").read_bytes(), prepared)
                self.assertEqual(len(list(backup.glob("original-source.*"))), 1)
                table = {"ir": "irs", "nam": "nams", "snaptone": "snaptones"}[kind]
                before[table][resource_wire_slot(kind, slot)].update(name="Empty", empty=True)
                self.assertEqual(self.session.banks, before)
                self.assertEqual(self.session.presets, presets)
                self.assertFalse((self.root / "pending-gp150.json").exists())
                self.assertEqual(json.loads(Path(report["reportPath"]).read_text(encoding="utf8")), report)
                with self.assertRaisesRegex(GP150PreflightError, "utilisé"):
                    await self.apply(preview)
        self.assertEqual(len(self.session.deletes), 3)

    async def test_empty_and_unknown_copy_block_even_with_confirmation(self) -> None:
        preview = await self.preview()
        self.assertFalse(preview["allowed"])
        self.session.entry("snaptone", 51).update(name="UNKNOWN", empty=False)
        preview = await self.preview()
        self.assertFalse(preview["backupAvailable"])
        with self.assertRaises(GP150PreflightError):
            await self.apply(preview)
        self.assertEqual(self.session.deletes, [])

    async def test_manual_original_requires_attestation_and_archives_source(self) -> None:
        path = self.root / "Original.clo"
        path.write_bytes(snap_fixture())
        self.session.entry("snaptone", 51).update(name="ORIGINAL", empty=False)
        backup = {"backupSourcePath": str(path), "backupSourceSha256": sha(path.read_bytes()),
                  "backupSourceFormat": "clo", "backupSourceName": path.name}
        self.assertFalse((await self.preview(**backup))["allowed"])
        preview = await self.preview(**backup, backupConfirmed=True)
        self.assertEqual(preview["backupKind"], "user-supplied-original")
        self.assertIn("pas un téléchargement", " ".join(preview["warnings"]))
        report = await self.apply(preview)
        self.assertTrue(report["ok"])
        self.assertEqual((Path(report["backupPath"]) / "original-source.clo").read_bytes(), path.read_bytes())

    async def test_active_and_bypassed_references_need_acknowledgement(self) -> None:
        self.lineage()
        for index, enabled in ((4, True), (199, False)):
            data = bytearray(resource_prst(nam_uid=0x0F000032, nam_enabled=enabled))
            data[4:8] = index.to_bytes(4, "little")
            self.session.presets[index] = bytes(data)
        preview = await self.preview()
        self.assertEqual([r["slot"] for r in preview["dependentPresets"]], [4, 199])
        self.assertEqual([r["enabled"] for r in preview["dependentPresets"]], [True, False])
        with self.assertRaisesRegex(GP150PreflightError, "presets concernés"):
            await self.apply(preview)
        self.assertEqual(self.session.deletes, [])
        self.assertTrue((await self.apply(preview, acknowledgementUsed=True))["ok"])

    async def test_new_original_recovers_from_corrupt_or_missing_previous_evidence(self) -> None:
        self.lineage()
        source = self.root / "recover.clo"
        source.write_bytes(snap_fixture())
        backup = {"backupSourcePath": str(source), "backupSourceSha256": sha(source.read_bytes()),
                  "backupSourceFormat": "clo", "backupSourceName": source.name,
                  "backupConfirmed": True}
        folder = next(self.root.glob("resource-upload-*"))
        for path in (folder / "candidate.bin", folder / "source.bin",
                     next(self.root.glob("resource-preview-*")) / "plan.json"):
            original = path.read_bytes()
            try:
                path.write_bytes(b"corrupt")
                with self.subTest(path=path.name):
                    with self.assertRaises((ProtocolError, ValueError)):
                        await self.preview()
                    preview = await self.preview(**backup)
                    self.assertTrue(preview["allowed"])
                    self.assertEqual(preview["backupKind"], "user-supplied-original")
            finally:
                path.write_bytes(original)
        self.assertEqual(self.session.deletes, [])

    async def test_unreadable_newer_journal_does_not_revive_old_upload(self) -> None:
        self.lineage()
        folder = self.root / "resource-delete-99999999-broken"
        folder.mkdir()
        (folder / "report.json").write_bytes(b"broken")
        with self.assertRaisesRegex(ProtocolError, "Journal.*illisible"):
            await self.preview()
        self.assertEqual(self.session.deletes, [])

    async def test_tampering_any_backup_or_confirmation_prevents_mutation(self) -> None:
        self.lineage()
        preview = await self.preview()
        folder = Path(preview["backupPath"])
        for filename in ("plan.json", "snapshot.json", "previous.bin", "original-source.clo",
                         "initial-current.prst", "presets/199.prst"):
            path = folder / filename
            original = path.read_bytes()
            try:
                changed = bytearray(original); changed[-1] ^= 1
                path.write_bytes(changed)
                with self.subTest(filename=filename), self.assertRaises(GP150PreflightError):
                    await self.apply(preview)
            finally:
                path.write_bytes(original)
        for updates in ({"confirmed": False}, {"address": "11:22:33:44:55:66"},
                        {"nativePlanSha256": "0" * 64}, {"nativePreviewId": "../elsewhere"}):
            with self.subTest(updates=updates), self.assertRaises(GP150PreflightError):
                await self.apply(preview, **updates)
        with patch("gp150_resource_delete.time.time", return_value=9e12):
            with self.assertRaisesRegex(GP150PreflightError, "expiré"):
                await self.apply(preview)
        self.assertEqual(self.session.deletes, [])

    async def test_stale_inventory_or_active_preset_blocks_without_deletion(self) -> None:
        self.lineage()
        preview = await self.preview()
        self.session.active = 13
        with self.assertRaisesRegex(GP150PreflightError, "changé"):
            await self.apply(preview)
        self.session.active = 12
        self.session.entry("ir", 20).update(name="Other", empty=False)
        with self.assertRaisesRegex(GP150PreflightError, "changé"):
            await self.apply(preview)
        self.assertEqual(self.session.deletes, [])

    async def test_missing_ack_cancel_or_still_occupied_restores_once(self) -> None:
        for mode in ("lost_ack", "cancel", "occupied"):
            with self.subTest(mode=mode):
                prepared = self.lineage(stamp="20261024T999999Z" + mode)
                preview = await self.preview()
                self.session.mode = mode
                report = await self.apply(preview)
                self.assertFalse(report["ok"])
                self.assertFalse(report["deleted"])
                self.assertTrue(report["restored"])
                self.assertEqual(report["restorationVerificationLevel"], "name")
                self.assertFalse(report["recoveryRequired"])
                self.assertEqual(self.session.writes[-1], ("snaptone", 51, "RS SNAP TEST", prepared))
                self.assertFalse((self.root / "pending-gp150.json").exists())
        self.assertEqual(len(self.session.deletes), 3)
        self.assertEqual(len(self.session.writes), 3)

    async def test_failed_restore_keeps_global_lock_and_no_retry(self) -> None:
        self.lineage()
        preview = await self.preview()
        self.session.mode = "restore_fails"
        report = await self.apply(preview)
        self.assertTrue(report["recoveryRequired"])
        self.assertFalse(report["restored"])
        self.assertTrue(Path(report["pendingPath"]).exists())
        with self.assertRaises(GP150PreflightError):
            await self.apply(preview)
        self.assertEqual(len(self.session.deletes), 1)
        self.assertEqual(len(self.session.writes), 1)

    async def test_unrelated_change_never_reported_as_verified_restore(self) -> None:
        self.lineage()
        preview = await self.preview()
        self.session.mode = "other_changed"
        report = await self.apply(preview)
        self.assertFalse(report["ok"])
        self.assertFalse(report["restored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertEqual(self.session.entry("snaptone", 51)["name"], "RS SNAP TEST")
        self.assertTrue(Path(report["pendingPath"]).exists())

    async def test_disk_failure_before_mutation_never_deletes(self) -> None:
        self.lineage()
        preview = await self.preview()
        with patch("gp150_resource_delete._durable", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(GP150PreflightError, "disk full"):
                await self.apply(preview)
        self.assertEqual(self.session.deletes, [])

    async def test_receipt_failure_preserves_empty_readback_and_pending_guard(self) -> None:
        self.lineage()
        preview = await self.preview()
        def fail_report(path: Path, data: bytes) -> None:
            if path.name == "report.json":
                raise OSError("disk full")
            _durable(path, data)
        with patch("gp150_resource_delete._durable", side_effect=fail_report):
            report = await self.apply(preview)
        self.assertFalse(report["ok"])
        self.assertTrue(report["deleted"])
        self.assertTrue(report["verified"])
        self.assertTrue(report["recoveryRequired"])
        self.assertNotIn("reportPath", report)
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertEqual(self.session.writes, [])

    async def test_delete_tombstone_prevents_reusing_stale_upload_copy(self) -> None:
        self.lineage()
        preview = await self.preview()
        self.assertTrue((await self.apply(preview))["ok"])
        self.session.entry("snaptone", 51).update(name="RS SNAP TEST", empty=False)
        self.assertFalse((await self.preview())["backupAvailable"])
        fresh = self.lineage(stamp="99999999T999999Z")
        result = _previous(self.root, self.address.lower(), "snaptone", 51,
                           self.session.entry("snaptone", 51))
        self.assertEqual(result[0], fresh)


if __name__ == "__main__":
    unittest.main()
