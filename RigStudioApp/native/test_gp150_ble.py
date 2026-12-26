"""Radio boundary regressions; no real scanner or pedal is used by these tests."""
from __future__ import annotations

import asyncio
import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from gp150_ble import BluetoothTransport, DATA_CHARACTERISTIC, run
from gp150_protocol import ProtocolError, encode_control, sysex_to_ble
from test_gp150_transaction import preset


class _ConnectedTransport:
    """Radio-free context used only to inspect dispatch and error boundaries."""

    name = "GP-150"
    wire_log_error = "wire log unavailable"
    send = AsyncMock()
    recv = AsyncMock()

    def __init__(self, *_args: object) -> None:
        pass

    async def __aenter__(self) -> _ConnectedTransport:
        return self

    async def __aexit__(self, *_args: object) -> None:
        pass


class _QualifiedSession:
    def __init__(self, *_args: object) -> None:
        pass

    async def connect(self) -> dict[str, object]:
        return {"product": "GP-150", "productVerified": True}


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_observed_bare_hello_is_received_as_checked_frame(self) -> None:
        radio = BluetoothTransport("D0:38:18:E8:68:1C")
        radio.notification(None, bytearray.fromhex("7f4d000002030000"))
        self.assertEqual(await radio.recv(0.1), encode_control(2, 3))

    async def test_malformed_notification_surfaces_without_silent_timeout(self) -> None:
        radio = BluetoothTransport("D0:38:18:E8:68:1C")
        radio.notification(None, bytearray.fromhex("7f4c000002030000"))
        with self.assertRaises(ProtocolError):
            await radio.recv(0.1)

    async def test_optional_wire_disk_failure_cannot_stop_receive_or_restore_send(self) -> None:
        class Characteristic:
            max_write_without_response_size = 509

        class Services:
            def get_characteristic(self, _uuid: str) -> Characteristic:
                return Characteristic()

        class Client:
            is_connected = True
            services = Services()
            write_gatt_char = AsyncMock()

        with tempfile.TemporaryDirectory() as directory:
            radio = BluetoothTransport("D0:38:18:E8:68:1C", Path(directory) / "wire.jsonl")
            radio.client = Client()
            with patch.object(Path, "open", side_effect=OSError("disk full")):
                radio.notification(None, bytearray.fromhex("7f4d000002030000"))
                await radio.send(encode_control(0, seq=1))
            self.assertEqual(await radio.recv(0.1), encode_control(2, 3))
            radio.client.write_gatt_char.assert_awaited_once_with(
                DATA_CHARACTERISTIC, sysex_to_ble(encode_control(0, seq=1)), response=False)
            self.assertIn("disk full", radio.wire_log_error)

    async def test_notification_overflow_fails_instead_of_losing_integrity(self) -> None:
        radio = BluetoothTransport("D0:38:18:E8:68:1C")
        for _ in range(257):
            radio.notification(None, bytearray.fromhex("7f4d000002030000"))
        with self.assertRaises(ProtocolError):
            await radio.recv(0.1)

    async def test_unconfirmed_or_invalid_test_never_opens_radio(self) -> None:
        with patch("gp150_ble.BleakScanner.find_device_by_filter", new_callable=AsyncMock) as connect:
            for request in (
                {"action": "gp150.test", "address": "D0:38:18:E8:68:1C", "slot": 199},
                {"action": "gp150.test", "address": "invalid", "slot": 199, "confirmed": True},
            ):
                result = await run(request)
                self.assertTrue(result["preflightFailed"])
                self.assertFalse(result["writeStarted"])
            connect.assert_not_awaited()

    async def test_invalid_save_names_confirmation_slot_or_crc_never_open_radio(self) -> None:
        candidate = preset(199, b"BIBNAM8")
        with tempfile.TemporaryDirectory() as directory:
            request = {"action": "gp150.save", "address": "D0:38:18:E8:68:1C", "slot": 199,
                       "name": "BIBNAM8", "confirmed": True, "evidenceDir": directory,
                       "prstBase64": base64.b64encode(candidate).decode("ascii")}
            corrupted = bytearray(candidate)
            corrupted[45] ^= 1
            cases = [{"confirmed": False}, {"slot": 200}, {"slot": 198}, {"name": None},
                     {"name": "OTHER"}, {"name": " BIBNAM8"}, {"name": "BIBNAM8 "},
                     {"name": "LONGERTHAN8"}, {"name": "ÉTOILE"},
                     {"prstBase64": base64.b64encode(corrupted).decode("ascii")}]
            with patch("gp150_ble.BleakScanner.find_device_by_filter", new_callable=AsyncMock) as connect:
                for change in cases:
                    result = await run({**request, **change})
                    self.assertTrue(result["preflightFailed"])
                    self.assertFalse(result["writeStarted"])
                connect.assert_not_awaited()

    async def test_save_routes_only_to_permanent_transaction_and_preserves_receipt_warnings(self) -> None:
        candidate = preset(199, b"BIBNAM8")
        with tempfile.TemporaryDirectory() as directory:
            request = {"action": "gp150.save", "address": "D0:38:18:E8:68:1C", "slot": 199,
                       "name": "BIBNAM8", "confirmed": True, "evidenceDir": directory,
                       "prstBase64": base64.b64encode(candidate).decode("ascii")}
            result = {"ok": False, "saved": True, "verified": True, "restored": False,
                      "recoveryRequired": True, "warnings": ["report incomplete"]}
            with (patch("gp150_ble.BluetoothTransport", _ConnectedTransport),
                  patch("gp150_ble.GP150Session", _QualifiedSession),
                  patch("gp150_ble.save_rig", new_callable=AsyncMock, return_value=result) as save,
                  patch("gp150_ble.test_rig", new_callable=AsyncMock) as temporary):
                returned = await run(request)
            save.assert_awaited_once()
            arguments = save.await_args.args
            self.assertEqual(arguments[1:], (candidate, 199, request["address"],
                                            Path(directory), "BIBNAM8"))
            temporary.assert_not_awaited()
            self.assertEqual(returned["warnings"], ["report incomplete", "wire log unavailable"])
            self.assertTrue(returned["saved"])

    async def test_resource_deletion_routes_to_separate_transaction_and_preserves_uncertainty(self) -> None:
        request = {"action": "gp150.resource.delete.apply", "address": "D0:38:18:E8:68:1C"}
        result = {"ok": True, "mode": "delete", "deleted": True, "verified": True}
        with (patch("gp150_ble.BluetoothTransport", _ConnectedTransport),
              patch("gp150_ble.GP150Session", _QualifiedSession),
              patch("gp150_ble.apply_delete", new_callable=AsyncMock, return_value=result) as delete,
              patch("gp150_ble.apply_resource", new_callable=AsyncMock) as upload):
            self.assertEqual(await run(request), result)
            delete.assert_awaited_once()
            upload.assert_not_awaited()
        with (patch("gp150_ble.BluetoothTransport", _ConnectedTransport),
              patch("gp150_ble.GP150Session", _QualifiedSession),
              patch.object(_QualifiedSession, "connect", new_callable=AsyncMock,
                           side_effect=ProtocolError("not connected"))):
            refused = await run(request)
            self.assertTrue(refused["preflightFailed"])
            self.assertFalse(refused["writeStarted"])
        with (patch("gp150_ble.BluetoothTransport", _ConnectedTransport),
              patch("gp150_ble.GP150Session", _QualifiedSession),
              patch("gp150_ble.apply_delete", new_callable=AsyncMock,
                    side_effect=ProtocolError("lost deletion result"))):
            with self.assertRaisesRegex(ProtocolError, "lost deletion result"):
                await run(request)

    async def test_save_connection_failure_is_no_write_but_lost_transaction_result_is_uncertain(self) -> None:
        candidate = preset(199, b"BIBNAM8")
        with tempfile.TemporaryDirectory() as directory:
            request = {"action": "gp150.save", "address": "D0:38:18:E8:68:1C", "slot": 199,
                       "name": "BIBNAM8", "confirmed": True, "evidenceDir": directory,
                       "prstBase64": base64.b64encode(candidate).decode("ascii")}
            with (patch("gp150_ble.BluetoothTransport", _ConnectedTransport),
                  patch("gp150_ble.GP150Session", _QualifiedSession),
                  patch.object(_QualifiedSession, "connect", new_callable=AsyncMock,
                               side_effect=ProtocolError("not connected")),
                  patch("gp150_ble.save_rig", new_callable=AsyncMock) as save):
                refused = await run(request)
                self.assertTrue(refused["preflightFailed"])
                self.assertFalse(refused["writeStarted"])
                save.assert_not_awaited()
            with (patch("gp150_ble.BluetoothTransport", _ConnectedTransport),
                  patch("gp150_ble.GP150Session", _QualifiedSession),
                  patch("gp150_ble.save_rig", new_callable=AsyncMock,
                        side_effect=ProtocolError("lost result after write"))):
                with self.assertRaisesRegex(ProtocolError, "lost result after write"):
                    await run(request)


if __name__ == "__main__":
    unittest.main()
