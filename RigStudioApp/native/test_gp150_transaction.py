"""Offline hostile-state checks for the backup/write/read/restore transaction."""

from __future__ import annotations

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gp150_protocol import ProtocolError, _prst_crc, validate_prst
from gp150_transaction import GP150PreflightError, save_rig, test_rig


def preset(slot: int, name: bytes) -> bytes:
    data = bytearray((Path(__file__).resolve().parents[1]
                      / "resources/valeton-gp150/v1/template.prst").read_bytes())
    data[4:8] = slot.to_bytes(4, "little")
    data[44:116] = name.ljust(72, b"\0")
    data[14:16] = _prst_crc(data).to_bytes(2, "big")
    return validate_prst(bytes(data))


def live_volume(data: bytes) -> bytes:
    """Fixture reproducing a valid runtime volume difference with modified=False."""
    result = bytearray(data)
    result[888:892] = bytes.fromhex("6b588542")
    result[14:16] = _prst_crc(result).to_bytes(2, "big")
    return validate_prst(bytes(result))


class FakeSession:
    """Independent in-memory device with mutation and lost-reply injection."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.identity = {"productVerified": True}
        self.active = 12
        self.presets = {12: preset(12, b"CURRENT"), 199: preset(199, b"ORIGINAL")}
        self.modified: bool | None = False
        self.edit_buffer: bytes | None = None
        self.initial_edit_snapshot: bytes | None = None
        self.uploads: list[tuple[int, bytes]] = []
        self.selections: list[int] = []
        self.fail_candidate = False
        self.fail_restore = False
        self.fail_restore_ack = False
        self.fail_initial_selection = False
        self.mismatch_candidate = False
        self.stale_slot = False
        self.change_during_backup = False
        self.reads = 0

    async def read_current_state(self) -> dict[str, object]:
        value = self.presets[self.active]
        return {"slot": self.active, "modified": self.modified,
                "preset": self.edit_buffer or value, "storedPreset": value}

    async def read_preset(self, slot: int) -> bytes:
        self.reads += 1
        if self.change_during_backup and self.reads == 2:
            self.presets[199] = preset(199, b"EXTERNAL")
        return self.presets[12 if self.stale_slot else slot]

    async def write_preset(self, slot: int, value: bytes) -> bytes:
        # Verify the implementation made the backup and marker durable *before*
        # the first device effect. Their content is independent of the candidate.
        markers = list(self.directory.glob("pending-*.json"))
        assert len(markers) == 1
        intent = json.loads(markers[0].read_text(encoding="utf-8"))
        assert Path(intent["backupPath"]).read_bytes() == preset(199, b"ORIGINAL")
        expected_current = preset(12, b"CURRENT") if intent["initialSlot"] == 12 else preset(199, b"ORIGINAL")
        assert Path(intent.get("initialStoredPath", intent["initialPath"])).read_bytes() == expected_current
        if self.initial_edit_snapshot is None:
            self.initial_edit_snapshot = self.edit_buffer or expected_current
        assert Path(intent["initialPath"]).read_bytes() == self.initial_edit_snapshot
        self.uploads.append((slot, value))
        if len(self.uploads) == 2 and self.fail_restore:
            raise ProtocolError("restore disconnected")
        self.presets[slot] = value
        if len(self.uploads) == 1 and self.mismatch_candidate:
            self.presets[slot] = preset(slot, b"WRONG")
        if len(self.uploads) == 1 and self.fail_candidate:
            raise ProtocolError("candidate ACK lost after device mutation")
        if len(self.uploads) == 2 and self.fail_restore_ack:
            raise ProtocolError("restoration ACK lost after device mutation")
        return self.presets[slot]

    async def select_preset(self, slot: int) -> bytes:
        self.selections.append(slot)
        if slot == 12 and self.fail_initial_selection:
            raise ProtocolError("selection restore failed")
        self.active = slot
        self.edit_buffer = None
        self.modified = False
        return self.presets[slot]


class TransactionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="rigstudio-gp150-transaction-")
        self.directory = Path(self.temporary.name)
        self.session = FakeSession(self.directory)
        self.candidate = preset(199, b"RSTEST")
        self.address = "AA:BB:CC:DD:EE:FF"

    async def asyncTearDown(self) -> None:
        self.temporary.cleanup()

    async def run_test(self) -> dict[str, object]:
        return await test_rig(self.session, self.candidate, 199, self.address, self.directory)

    async def test_success_backs_up_before_effect_and_restores_bytes_and_selection(self) -> None:
        report = await self.run_test()
        self.assertTrue(report["ok"])
        self.assertTrue(report["verified"])
        self.assertTrue(report["deviceRestored"])
        self.assertTrue(report["selectionRestored"])
        self.assertEqual(self.session.active, 12)
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))
        self.assertEqual(len(self.session.uploads), 2)
        self.assertEqual(self.session.uploads[0][1], self.candidate)
        self.assertEqual(self.session.uploads[1][1], preset(199, b"ORIGINAL"))
        self.assertEqual(json.loads(Path(report["reportPath"]).read_text(encoding="utf-8")), report)
        self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_lost_upload_reply_does_not_repeat_candidate_and_always_restores(self) -> None:
        self.session.fail_candidate = True
        report = await self.run_test()
        self.assertFalse(report["ok"])
        self.assertFalse(report["verified"])
        self.assertTrue(report["restored"])
        self.assertEqual(len(self.session.uploads), 2)
        self.assertIn("ACK lost", str(report["error"]))
        self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_target_is_current_slot_and_edit_buffer_is_restored(self) -> None:
        self.session.active = 199
        report = await self.run_test()
        self.assertTrue(report["ok"])
        self.assertEqual(self.session.active, 199)
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))
        self.assertEqual(self.session.selections, [199, 199])

    async def test_lost_restoration_ack_can_be_proved_by_exact_reads_without_retry(self) -> None:
        self.session.fail_restore_ack = True
        report = await self.run_test()
        self.assertTrue(report["restored"])
        self.assertTrue(report["restoreErrors"])
        self.assertEqual(len(self.session.uploads), 2)

    async def test_candidate_mismatch_cannot_be_reported_verified(self) -> None:
        self.session.mismatch_candidate = True
        report = await self.run_test()
        self.assertFalse(report["verified"])
        self.assertTrue(report["restored"])
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))

    async def test_temporary_test_still_requires_exact_live_buffer_and_restoration(self) -> None:
        select = self.session.select_preset

        async def live_selected(slot: int) -> bytes:
            result = await select(slot)
            self.session.edit_buffer = live_volume(result)
            return result

        self.session.select_preset = live_selected
        report = await self.run_test()
        self.assertFalse(report["verified"])
        self.assertTrue(report["deviceRestored"])
        self.assertFalse(report["selectionRestored"])
        self.assertFalse(report["restored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertEqual(len(self.session.uploads), 2)

    async def test_failed_restoration_keeps_marker_and_blocks_new_session_test(self) -> None:
        self.session.fail_restore = True
        report = await self.run_test()
        self.assertTrue(report["verified"])
        self.assertFalse(report["restored"])
        self.assertFalse(report["deviceRestored"])
        self.assertTrue(report["selectionRestored"])
        self.assertEqual(len(list(self.directory.glob("pending-*"))), 1)
        second = FakeSession(self.directory)
        with self.assertRaisesRegex(ProtocolError, "Uncertain"):
            await test_rig(second, self.candidate, 199, self.address, self.directory)
        self.assertEqual(second.uploads, [])
        self.assertTrue(Path(report["backupPath"]).exists())

    async def test_randomized_bluetooth_address_cannot_bypass_pending_recovery(self) -> None:
        self.session.fail_restore = True
        await self.run_test()
        marker = self.directory / "pending-gp150.json"
        before = marker.read_bytes()
        self.assertEqual(json.loads(before)["address"], self.address.lower())
        second = FakeSession(self.directory)
        with self.assertRaisesRegex(ProtocolError, "Uncertain"):
            await test_rig(second, self.candidate, 199, "D0:38:18:E8:68:1C", self.directory)
        self.assertEqual(second.reads, 0)
        self.assertEqual(second.uploads, [])
        self.assertEqual(marker.read_bytes(), before)

    async def test_legacy_address_scoped_marker_blocks_every_new_address(self) -> None:
        marker = self.directory / "pending-legacy-device-address.json"
        evidence = b'{"address":"24:2f:7c:8b:4e:66","backupPath":"retain-exactly"}'
        marker.write_bytes(evidence)
        with self.assertRaisesRegex(ProtocolError, "Uncertain"):
            await test_rig(self.session, self.candidate, 199, "D0:38:18:E8:68:1C", self.directory)
        self.assertEqual(self.session.reads, 0)
        self.assertEqual(self.session.uploads, [])
        self.assertEqual(marker.read_bytes(), evidence)

    async def test_selection_failure_is_distinct_and_keeps_recovery_guard(self) -> None:
        self.session.fail_initial_selection = True
        report = await self.run_test()
        self.assertTrue(report["deviceRestored"])
        self.assertFalse(report["selectionRestored"])
        self.assertFalse(report["restored"])
        self.assertEqual(len(list(self.directory.glob("pending-*"))), 1)

    async def test_unsaved_unknown_changed_and_stale_states_have_zero_mutations(self) -> None:
        for case in ("dirty", "unknown", "changed", "stale", "product"):
            with self.subTest(case=case):
                self.session = FakeSession(self.directory)
                if case == "dirty":
                    self.session.modified = True
                elif case == "unknown":
                    self.session.modified = None
                elif case == "changed":
                    self.session.change_during_backup = True
                elif case == "stale":
                    self.session.stale_slot = True
                else:
                    self.session.identity["productVerified"] = False
                with self.assertRaises(ProtocolError):
                    await self.run_test()
                self.assertEqual(self.session.uploads, [])
                self.assertEqual(self.session.selections, [])
                self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_invalid_input_and_backup_disk_failure_never_reach_effects(self) -> None:
        for candidate, slot, address in ((b"bad", 199, self.address),
                                         (self.candidate, 198, self.address),
                                         (self.candidate, 199, "../foreign")):
            with self.assertRaises(ProtocolError):
                await test_rig(self.session, candidate, slot, address, self.directory)
        with patch("gp150_transaction._durable", side_effect=OSError("disk full")):
            with self.assertRaisesRegex(GP150PreflightError, "disk full"):
                await self.run_test()
        self.assertEqual(self.session.uploads, [])
        self.assertEqual(self.session.selections, [])

    async def test_cancellation_after_upload_still_restores_and_returns_failed_report(self) -> None:
        original_write = self.session.write_preset

        async def cancelled(slot: int, data: bytes) -> bytes:
            result = await original_write(slot, data)
            if len(self.session.uploads) == 1:
                raise asyncio.CancelledError("caller cancelled")
            return result

        self.session.write_preset = cancelled
        report = await self.run_test()
        self.assertFalse(report["verified"])
        self.assertTrue(report["restored"])
        self.assertEqual(len(self.session.uploads), 2)

    async def test_report_disk_failure_returns_backup_and_keeps_persistent_guard(self) -> None:
        from gp150_transaction import _durable

        def publish(path: Path, data: bytes) -> None:
            if path.name == "report.json":
                raise OSError("disk full while publishing report")
            _durable(path, data)

        with patch("gp150_transaction._durable", side_effect=publish):
            report = await self.run_test()
        self.assertFalse(report["ok"])
        self.assertTrue(report["verified"])
        self.assertTrue(report["restored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertNotIn("reportPath", report)
        self.assertEqual(Path(report["backupPath"]).read_bytes(), preset(199, b"ORIGINAL"))
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertIn("disk full", str(report["warnings"]))
        second = FakeSession(self.directory)
        with self.assertRaisesRegex(GP150PreflightError, "Uncertain"):
            await test_rig(second, self.candidate, 199, self.address, self.directory)
        self.assertEqual(second.uploads, [])

    async def test_marker_cleanup_failure_returns_readback_proof_and_keeps_guard(self) -> None:
        unlink = Path.unlink

        def cleanup(path: Path, missing_ok: bool = False) -> None:
            if path.name == "pending-gp150.json":
                raise PermissionError("recovery marker locked")
            unlink(path, missing_ok=missing_ok)

        with patch("pathlib.Path.unlink", autospec=True, side_effect=cleanup):
            report = await self.run_test()
        self.assertFalse(report["ok"])
        self.assertTrue(report["verified"])
        self.assertTrue(report["restored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertTrue(Path(report["backupPath"]).exists())
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertTrue(json.loads(Path(report["reportPath"]).read_text())["restored"])
        self.assertIn("marker locked", str(report["warnings"]))
        self.assertEqual(len(self.session.uploads), 2)


class SaveTransactionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory(prefix="rigstudio-gp150-save-")
        self.directory = Path(self.temporary.name)
        self.session = FakeSession(self.directory)
        self.candidate = preset(199, b"BIBNAM8")
        self.address = "AA:BB:CC:DD:EE:FF"

    async def asyncTearDown(self) -> None:
        self.temporary.cleanup()

    async def run_save(self) -> dict[str, object]:
        return await save_rig(self.session, self.candidate, 199, self.address,
                              self.directory, "BIBNAM8")

    async def test_success_keeps_exact_named_candidate_selected_without_restoration_upload(self) -> None:
        report = await self.run_save()
        self.assertTrue(report["ok"])
        self.assertTrue(report["saved"])
        self.assertTrue(report["verified"])
        self.assertFalse(report["restored"])
        self.assertEqual(report["slot"], 199)
        self.assertEqual(report["name"], "BIBNAM8")
        self.assertEqual(report["mode"], "save")
        self.assertEqual(report["candidateUploads"], 1)
        self.assertEqual(report["restorationUploads"], 0)
        self.assertEqual(self.session.uploads, [(199, self.candidate)])
        self.assertEqual(self.session.selections, [199])
        self.assertEqual(self.session.active, 199)
        self.assertEqual(self.session.presets[199], self.candidate)
        self.assertEqual(Path(report["backupPath"]).read_bytes(), preset(199, b"ORIGINAL"))
        self.assertEqual(json.loads(Path(report["reportPath"]).read_text(encoding="utf-8")), report)
        self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_to_current_slot_keeps_new_edit_buffer_and_old_exact_backup(self) -> None:
        self.session.active = 199
        report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertEqual(self.session.active, 199)
        self.assertEqual(self.session.presets[199], self.candidate)
        self.assertEqual(Path(report["initialPath"]).read_bytes(), preset(199, b"ORIGINAL"))
        self.assertEqual(len(self.session.uploads), 1)

    async def test_save_rejects_corruption_slot_and_name_mismatch_before_mutation(self) -> None:
        corrupted = bytearray(self.candidate)
        corrupted[44] ^= 1
        cases = [(bytes(corrupted), 199, "BIBNAM8"), (self.candidate, 198, "BIBNAM8")]
        cases += [(self.candidate, 199, name) for name in
                  ("DIFFERENT", "OTHER", "", "  ", "BIBNAM8 ", " BIBNAM8", "ÉTOILE", None)]
        for candidate, slot, name in cases:
            with self.subTest(slot=slot, name=name):
                with self.assertRaises(GP150PreflightError):
                    await save_rig(self.session, candidate, slot, self.address, self.directory, name)
        self.assertEqual(self.session.uploads, [])
        self.assertEqual(self.session.selections, [])
        self.assertEqual(self.session.reads, 0)

    async def test_save_unknown_changed_or_unqualified_state_has_zero_effects(self) -> None:
        for case in ("unknown", "changed", "stale", "product"):
            with self.subTest(case=case):
                self.session = FakeSession(self.directory)
                if case == "unknown":
                    self.session.modified = None
                elif case == "changed":
                    self.session.change_during_backup = True
                elif case == "stale":
                    self.session.stale_slot = True
                else:
                    self.session.identity["productVerified"] = False
                with self.assertRaises(GP150PreflightError):
                    await self.run_save()
                self.assertEqual(self.session.uploads, [])
                self.assertEqual(self.session.selections, [])
                self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_dirty_current_keeps_local_edit_without_saving_it_to_pedal(self) -> None:
        for active, modified in ((12, True), (199, True), (12, False)):
            with self.subTest(active=active, modified=modified):
                self.session = FakeSession(self.directory)
                self.session.active = active
                self.session.modified = modified
                edited = preset(active, b"UNSAVED")
                self.session.edit_buffer = edited
                report = await self.run_save()
                self.assertTrue(report["saved"])
                self.assertTrue(report["initialModified"])
                self.assertEqual(Path(report["initialPath"]).read_bytes(), edited)
                self.assertEqual(Path(report["initialStoredPath"]).read_bytes(),
                                 preset(active, b"CURRENT" if active == 12 else b"ORIGINAL"))
                self.assertEqual(self.session.uploads, [(199, self.candidate)])
                self.assertEqual(self.session.presets[12], preset(12, b"CURRENT"))
                self.assertIsNone(self.session.edit_buffer)
                self.assertTrue(report["warnings"])
                self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_dirty_buffer_rolls_back_saved_version_not_unsaved_edit(self) -> None:
        for active in (12, 199):
            with self.subTest(active=active):
                self.session = FakeSession(self.directory)
                self.session.active = active
                self.session.modified = True
                edited = preset(active, b"UNSAVED")
                self.session.edit_buffer = edited
                self.session.fail_candidate = True
                report = await self.run_save()
                self.assertFalse(report["saved"])
                self.assertTrue(report["restored"])
                self.assertFalse(report["initialEditBufferRestored"])
                self.assertEqual(self.session.active, active)
                self.assertEqual(self.session.uploads,
                                 [(199, self.candidate), (199, preset(199, b"ORIGINAL"))])
                self.assertEqual(Path(report["initialPath"]).read_bytes(), edited)
                self.assertTrue(report["warnings"])
                self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_reported_modified_with_equal_bytes_does_not_require_device_save(self) -> None:
        self.session.modified = True
        report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertTrue(report["initialModified"])
        self.assertEqual(self.session.uploads, [(199, self.candidate)])

    async def test_dirty_warning_survives_report_publication_failure(self) -> None:
        from gp150_transaction import _durable

        self.session.edit_buffer = preset(12, b"UNSAVED")

        def publish(path: Path, data: bytes) -> None:
            if path.name == "report.json":
                raise OSError("report disk full")
            _durable(path, data)

        with patch("gp150_transaction._durable", side_effect=publish):
            report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertFalse(report["ok"])
        self.assertEqual(len(report["warnings"]), 2)
        self.assertIn(report["initialPath"], report["warnings"][0])
        self.assertTrue(Path(report["initialPath"]).is_file())

    async def test_dirty_buffer_change_during_backup_has_zero_effects(self) -> None:
        self.session.modified = True
        self.session.edit_buffer = preset(12, b"UNSAVED")
        current = self.session.read_current_state
        observations = 0

        async def changed_current() -> dict[str, object]:
            nonlocal observations
            observations += 1
            if observations == 2:
                self.session.edit_buffer = preset(12, b"CHANGED")
            return await current()

        self.session.read_current_state = changed_current
        with self.assertRaisesRegex(GP150PreflightError, "changed during backup"):
            await self.run_save()
        self.assertEqual(self.session.uploads, [])
        self.assertEqual(self.session.selections, [])

    async def test_dirty_backup_failure_has_zero_effects(self) -> None:
        from gp150_transaction import _durable

        self.session.modified = True
        self.session.edit_buffer = preset(12, b"UNSAVED")

        def publish(path: Path, data: bytes) -> None:
            if path.name == "initial-current.prst":
                raise OSError("edit backup disk full")
            _durable(path, data)

        with patch("gp150_transaction._durable", side_effect=publish):
            with self.assertRaisesRegex(GP150PreflightError, "edit backup disk full"):
                await self.run_save()
        self.assertEqual(self.session.uploads, [])
        self.assertEqual(self.session.selections, [])

    async def test_save_lost_candidate_ack_rolls_back_once_without_replaying_candidate(self) -> None:
        self.session.fail_candidate = True
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertFalse(report["verified"])
        self.assertFalse(report["ok"])
        self.assertTrue(report["restored"])
        self.assertEqual(self.session.uploads,
                         [(199, self.candidate), (199, preset(199, b"ORIGINAL"))])
        self.assertEqual(self.session.active, 12)
        self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_readback_mismatch_restores_before_reporting_unsaved(self) -> None:
        self.session.mismatch_candidate = True
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))
        self.assertEqual(len(self.session.uploads), 2)

    async def test_save_selected_reply_mismatch_rolls_back_even_when_stored_bytes_match(self) -> None:
        select = self.session.select_preset

        async def wrong_selected(slot: int) -> bytes:
            result = await select(slot)
            return preset(slot, b"WRONG") if slot == 199 else result

        self.session.select_preset = wrong_selected
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(self.session.active, 12)
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))

    async def test_save_reported_modified_selected_buffer_keeps_exact_saved_bytes(self) -> None:
        current = self.session.read_current_state

        async def modified_current() -> dict[str, object]:
            result = await current()
            if self.session.active == 199:
                result["modified"] = True
            return result

        self.session.read_current_state = modified_current
        report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertFalse(report["restored"])
        self.assertEqual(self.session.active, 199)
        self.assertTrue(report["selectedEditBufferMatchesStored"])

    async def test_save_live_volume_difference_keeps_saved_candidate_and_full_evidence(self) -> None:
        select = self.session.select_preset

        async def live_selected(slot: int) -> bytes:
            result = await select(slot)
            self.session.edit_buffer = live_volume(result)
            return result

        self.session.select_preset = live_selected
        report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertEqual(report["verificationLevel"], "stored-preset-and-selection")
        self.assertFalse(report["selectedEditBufferMatchesStored"])
        self.assertIn(888, report["selectedEditBufferDiffOffsets"])
        self.assertEqual(Path(report["selectedEditBufferPath"]).read_bytes(), live_volume(self.candidate))
        self.assertEqual(self.session.uploads, [(199, self.candidate)])
        self.assertEqual(self.session.presets[199], self.candidate)
        self.assertTrue(report["warnings"])
        self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_rollback_distinguishes_saved_selection_and_exact_initial_live_buffer(self) -> None:
        self.session.edit_buffer = live_volume(self.session.presets[12])
        self.session.fail_candidate = True
        select = self.session.select_preset

        async def live_selected(slot: int) -> bytes:
            result = await select(slot)
            self.session.edit_buffer = live_volume(result)
            return result

        self.session.select_preset = live_selected
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertTrue(report["selectionRestored"])
        self.assertFalse(report["restoredSelectionEditBufferMatchesStored"])
        self.assertTrue(report["initialEditBufferRestored"])
        self.assertEqual(Path(report["restoredSelectionEditBufferPath"]).read_bytes(),
                         live_volume(preset(12, b"CURRENT")))
        self.assertTrue(report["warnings"])
        self.assertEqual(list(self.directory.glob("pending-*")), [])

    async def test_save_rejects_stored_change_after_select_even_if_live_buffer_matches_candidate(self) -> None:
        select = self.session.select_preset

        async def changed_saved(slot: int) -> bytes:
            result = await select(slot)
            if slot == 199:
                self.session.presets[slot] = preset(slot, b"WRONG")
                self.session.edit_buffer = result
            return result

        self.session.select_preset = changed_saved
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))
        self.assertEqual(len(self.session.uploads), 2)

    async def test_save_rejects_different_current_slot_after_exact_select_reply(self) -> None:
        current = self.session.read_current_state

        async def wrong_active_slot() -> dict[str, object]:
            if self.session.selections and self.session.active == 199:
                other = self.session.presets[12]
                return {"slot": 12, "preset": other, "storedPreset": other, "modified": False}
            return await current()

        self.session.read_current_state = wrong_active_slot
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(self.session.presets[199], preset(199, b"ORIGINAL"))
        self.assertEqual(len(self.session.uploads), 2)

    async def test_save_cancellation_after_upload_rolls_back_and_retains_backup(self) -> None:
        write = self.session.write_preset

        async def cancel_after_upload(slot: int, data: bytes) -> bytes:
            result = await write(slot, data)
            if len(self.session.uploads) == 1:
                raise asyncio.CancelledError("cancelled after mutation")
            return result

        self.session.write_preset = cancel_after_upload
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(len(self.session.uploads), 2)
        self.assertTrue(Path(report["backupPath"]).exists())

    async def test_save_failed_rollback_keeps_global_marker_and_blocks_both_modes(self) -> None:
        self.session.fail_candidate = self.session.fail_restore = True
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertFalse(report["restored"])
        self.assertFalse(report["deviceRestored"])
        self.assertTrue(report["selectionRestored"])
        self.assertTrue(report["recoveryRequired"])
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertEqual(len(self.session.uploads), 2)
        for mode in ("test", "save"):
            other = FakeSession(self.directory)
            with self.assertRaisesRegex(GP150PreflightError, "Uncertain"):
                if mode == "save":
                    await save_rig(other, self.candidate, 199, "00:11:22:33:44:55",
                                   self.directory, "BIBNAM8")
                else:
                    await test_rig(other, self.candidate, 199, "00:11:22:33:44:55", self.directory)
            self.assertEqual(other.uploads, [])

    async def test_save_lost_restore_ack_uses_exact_readback_without_extra_upload(self) -> None:
        self.session.fail_candidate = self.session.fail_restore_ack = True
        report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(len(self.session.uploads), 2)
        self.assertTrue(report["restoreErrors"])

    async def test_save_evidence_failure_before_confirmation_rolls_back(self) -> None:
        from gp150_transaction import _durable

        def publish(path: Path, data: bytes) -> None:
            if path.name == "candidate-selected.prst":
                raise OSError("selected evidence disk full")
            _durable(path, data)

        with patch("gp150_transaction._durable", side_effect=publish):
            report = await self.run_save()
        self.assertFalse(report["saved"])
        self.assertTrue(report["restored"])
        self.assertEqual(len(self.session.uploads), 2)

    async def test_save_report_failure_keeps_confirmed_candidate_and_recovery_marker(self) -> None:
        from gp150_transaction import _durable

        def publish(path: Path, data: bytes) -> None:
            if path.name == "report.json":
                raise OSError("report disk full")
            _durable(path, data)

        with patch("gp150_transaction._durable", side_effect=publish):
            report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertTrue(report["verified"])
        self.assertFalse(report["restored"])
        self.assertFalse(report["ok"])
        self.assertTrue(report["recoveryRequired"])
        self.assertNotIn("reportPath", report)
        self.assertTrue(Path(report["backupPath"]).exists())
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertEqual(self.session.presets[199], self.candidate)
        self.assertEqual(self.session.active, 199)
        self.assertEqual(len(self.session.uploads), 1)

    async def test_save_marker_cleanup_failure_keeps_candidate_and_durable_report(self) -> None:
        unlink = Path.unlink

        def cleanup(path: Path, missing_ok: bool = False) -> None:
            if path.name == "pending-gp150.json":
                raise PermissionError("recovery marker locked")
            unlink(path, missing_ok=missing_ok)

        with patch("pathlib.Path.unlink", autospec=True, side_effect=cleanup):
            report = await self.run_save()
        self.assertTrue(report["saved"])
        self.assertTrue(report["verified"])
        self.assertFalse(report["restored"])
        self.assertFalse(report["ok"])
        self.assertTrue(report["recoveryRequired"])
        self.assertTrue(json.loads(Path(report["reportPath"]).read_text(encoding="utf-8"))["saved"])
        self.assertTrue(Path(report["pendingPath"]).exists())
        self.assertEqual(self.session.presets[199], self.candidate)
        self.assertEqual(len(self.session.uploads), 1)


if __name__ == "__main__":
    unittest.main()
