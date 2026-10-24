"""Radio boundary regressions; no real scanner or pedal is used by these tests."""
from __future__ import annotations

import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from gp150_ble import BluetoothTransport, DATA_CHARACTERISTIC, run
from gp150_protocol import ProtocolError, encode_control, sysex_to_ble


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


if __name__ == "__main__":
    unittest.main()
