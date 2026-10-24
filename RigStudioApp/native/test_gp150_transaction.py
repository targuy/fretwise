"""Offline hostile-state checks for the backup/write/read/restore transaction."""

from __future__ import annotations

import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gp150_protocol import ProtocolError, _prst_crc, validate_prst
from gp150_transaction import GP150PreflightError, test_rig


def preset(slot: int, name: bytes) -> bytes:
    data = bytearray((Path(__file__).resolve().parents[1]
                      / "resources/valeton-gp150/v1/template.prst").read_bytes())
    data[4:8] = slot.to_bytes(4, "little")
    data[44:116] = name.ljust(72, b"\0")
    data[14:16] = _prst_crc(data).to_bytes(2, "big")
    return validate_prst(bytes(data))


class FakeSession:
    """Independent in-memory device with mutation and lost-reply injection."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory
        self.identity = {"productVerified": True}
        self.active = 12
        self.presets = {12: preset(12, b"CURRENT"), 199: preset(199, b"ORIGINAL")}
        self.modified: bool | None = False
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
                "preset": value, "storedPreset": value}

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
        assert Path(intent["initialPath"]).read_bytes() == expected_current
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


if __name__ == "__main__":
    unittest.main()
