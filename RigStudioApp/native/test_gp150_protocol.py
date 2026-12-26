"""Offline GP-150 codec checks and deterministic hostile transport scenarios."""

from __future__ import annotations

import asyncio
import json
import struct
import unittest
from pathlib import Path

from gp150_protocol import (
    DEVICE_ID, DONE, EDIT_BUFFER, GLOBALS, IR_NAMES, NAM_NAMES, PATCH, PATCH_STATE,
    PRESET_NAMES, QUERY, SNAPTONE_NAMES, STATE, UPLOAD, GP150Session, Message,
    ProtocolError, ProtocolTimeout, Reassembly, crc8, decode_frame, decode_message,
    decode_names, encode_control, encode_frame, encode_message, encode_packet,
    packetize, preset_equal, preset_slot, preset_modified, query_message, validate_prst,
    _prst_crc, ble_to_sysex, sysex_to_ble, decode_ble_frame,
)

APP = Path(__file__).resolve().parents[1]
TEMPLATE = APP / "resources/valeton-gp150/v1/template.prst"
CORPUS = APP / "artifacts/research-gp150-bluetooth/gp180-rev-eng/sysex-corpus.jsonl"


def fixture(slot: int = 0, name: bytes | None = None) -> bytes:
    """Use the repository's measured GP-150 template, never synthetic product facts."""
    data = bytearray(TEMPLATE.read_bytes())
    data[4:8] = struct.pack("<I", slot)
    if name is not None:
        data[44:116] = name.ljust(72, b"\0")
        data[14:16] = _prst_crc(data).to_bytes(2, "big")
    return bytes(data)


class FakePedal:
    """Deterministic full protocol transport, with optional stale read responses."""

    def __init__(self) -> None:
        self.incoming: asyncio.Queue[bytes] = asyncio.Queue()
        self.assembly = Reassembly()
        self.sequence = 40
        self.sent: list[bytes] = []
        self.commands: list[Message] = []
        self.presets = {slot: fixture(slot) for slot in range(200)}
        self.active = 105
        self.stale_slot: int | None = None
        self.readback_damage = False
        self.modified = False
        self.drop_all = False
        self.current_read = False
        self.require_mobile_initialization = False

    def reply(self, message: bytes) -> None:
        for frame in packetize(message, self.sequence, from_host=False):
            self.incoming.put_nowait(frame)
        self.sequence = self.sequence % 127 + 1

    async def send(self, raw: bytes) -> None:
        self.sent.append(raw)
        if self.drop_all:
            return
        frame = decode_frame(raw)
        if not frame.total:
            if frame.control == 1:
                self.incoming.put_nowait(encode_control(2, 3))
            return
        complete = self.assembly.push(frame)
        if complete is None:
            return
        request = decode_message(complete)
        self.commands.append(request)
        self.incoming.put_nowait(encode_control(0, seq=frame.seq))
        command = request.command
        is_current = (command == PATCH and request.operation == QUERY
                      and request.payload[4:7] == b"\xff\xff\x01")
        if self.require_mobile_initialization and not self.current_read and not is_current:
            return  # Firmware acknowledges but ignores reads before current buffer.
        self.current_read |= is_current
        if command == PATCH and request.operation == UPLOAD:
            data = validate_prst(request.payload, True)
            if not self.readback_damage:
                self.presets[preset_slot(data)] = data
            self.reply(encode_message(DONE, PATCH))
        elif command == PATCH:
            slot = int.from_bytes(request.payload[4:6], "little")
            if slot == EDIT_BUFFER:
                slot = self.active
            elif request.payload[6] == 0:
                self.active = slot
            if self.stale_slot is not None:
                self.reply(encode_message(QUERY, PATCH, self.presets[self.stale_slot]))
            data = bytearray(self.presets[slot])
            if is_current:
                data[1084:1088] = struct.pack("<I", self.modified)
                data[14:16] = _prst_crc(data).to_bytes(2, "big")
            self.reply(encode_message(QUERY, PATCH, bytes(data)))
        elif command in (PRESET_NAMES, NAM_NAMES, IR_NAMES, SNAPTONE_NAMES):
            slot = 0 if command in (PRESET_NAMES, IR_NAMES) else 8
            name = b"JCM800" if command == NAM_NAMES else b"Factory"
            data = struct.pack("<I", slot) + name.ljust(16, b"\0")
            self.reply(encode_message(QUERY, command, struct.pack("<HH", command, len(data)) + data))
        elif command == GLOBALS:
            self.reply(encode_message(QUERY, command, struct.pack("<HH", command, 8) + b"V1.2.3\0\0"))
        elif command == PATCH_STATE:
            self.reply(encode_message(QUERY, command, struct.pack("<HHI", command, 4, self.modified)))
        elif command in (STATE, DEVICE_ID):
            self.reply(encode_message(QUERY, command, struct.pack("<HHI", command, 4, 0)))

    async def recv(self, timeout: float) -> bytes:
        return await asyncio.wait_for(self.incoming.get(), timeout)


class CodecTests(unittest.TestCase):
    def test_logical_read_queries_match_captured_usb_bytes(self) -> None:
        # usb-connect.pcapng frames 67 and subsequent preset-list request.
        # The CRC is over the logical command, independently of outer framing.
        expected = {
            STATE: "015308000301701070100200",
            PRESET_NAMES: "018e08000301101010100200",
            PATCH: "01820b000303113011300200ffff01",
        }
        for command, golden in expected.items():
            args = b"\xff\xff\x01" if command == PATCH else b""
            encoded = query_message(command, args)
            self.assertEqual(encoded.hex(), golden)
            self.assertEqual(decode_message(bytes.fromhex(golden)).command, command)

    def test_preset_upload_completion_matches_observed_wire_message(self) -> None:
        # Two independent preset imports in the public USB trace completed with
        # this exact message. Transport ACK alone is insufficient for upload.
        observed = bytes.fromhex("0112040009031130")
        self.assertEqual(encode_message(DONE, PATCH), observed)
        self.assertEqual(decode_message(observed), Message(DONE, 3, PATCH, b""))

    def test_observed_gp150_bluetooth_hello_and_raw_data(self) -> None:
        # User's GP-150 AF40 characteristic answered this exact eight-byte hello.
        self.assertEqual(sysex_to_ble(encode_control(1, 3)).hex(), "7f51000001030000")
        observed = bytes.fromhex("7f4d000002030000")
        self.assertEqual(decode_ble_frame(observed).control, 2)
        self.assertEqual(decode_frame(ble_to_sysex(observed)).argument, 3)
        source = encode_message(QUERY, NAM_NAMES, bytes(range(256)))
        frames = packetize(source, 7)
        for frame in frames:
            bare = sysex_to_ble(frame)
            decoded = decode_frame(frame)
            self.assertEqual(bare[8:], decoded.data)
            self.assertEqual(ble_to_sysex(bare), frame)
            corrupt = bytearray(bare)
            corrupt[-1] ^= 1
            with self.assertRaisesRegex(ProtocolError, "checksum"):
                decode_ble_frame(bytes(corrupt))

    def test_known_crc_and_handshake(self) -> None:
        self.assertEqual(crc8(b"123456789"), 0xa2)
        hello = decode_frame(encode_control(1, 3))
        self.assertEqual((hello.total, hello.control, hello.argument), (0, 1, 3))

    def test_reassembly_handles_reordering_and_duplicate_without_early_completion(self) -> None:
        message = encode_message(QUERY, NAM_NAMES, bytes(range(256)) * 4)
        fragments = [decode_frame(f) for f in packetize(message, 17, False)]
        assembly = Reassembly()
        self.assertIsNone(assembly.push(fragments[-1]))
        self.assertIsNone(assembly.push(fragments[-1]))
        self.assertEqual(assembly.missing(17)[0], 0)
        for fragment in fragments[:-2]:
            self.assertIsNone(assembly.push(fragment))
        self.assertEqual(assembly.push(fragments[-2]), message)

    def test_conflicting_duplicate_rejected(self) -> None:
        assembly = Reassembly()
        first = decode_frame(encode_packet(3, 0, 1, 0, b"AB"))
        bad = decode_frame(encode_packet(3, 0, 1, 0, b"AC"))
        assembly.push(first)
        with self.assertRaisesRegex(ProtocolError, "Conflicting"):
            assembly.push(bad)

    def test_crc_length_and_payload_corruption_rejected(self) -> None:
        frame = bytearray(packetize(query_message(NAM_NAMES), 1)[0])
        frame[-2] ^= 1
        with self.assertRaisesRegex(ProtocolError, "checksum"):
            decode_frame(bytes(frame))
        message = bytearray(query_message(NAM_NAMES))
        message[-1] ^= 1
        with self.assertRaisesRegex(ProtocolError, "checksum"):
            decode_message(bytes(message))
        with self.assertRaises(ProtocolError):
            decode_frame(b"\xf0\x7f\0\xf7")
        with self.assertRaises(ProtocolError):
            encode_packet(1, 0, 0, 0, b"AB")
        with self.assertRaisesRegex(ProtocolError, "allowlist"):
            query_message(0x2080)

    def test_observed_template_crc_product_chain_and_slot(self) -> None:
        original = fixture(199)
        self.assertEqual(validate_prst(original), original)
        transmitted = bytearray(original)
        transmitted[10:12] = struct.pack("<H", 1116)
        self.assertTrue(preset_equal(original, bytes(transmitted)))
        other_slot = fixture(198)
        self.assertFalse(preset_equal(original, other_slot))
        transmitted[12:14] = b"\0\x18"
        with self.assertRaisesRegex(ProtocolError, "product"):
            validate_prst(bytes(transmitted), True)
        damaged = bytearray(original)
        damaged[200] ^= 1
        with self.assertRaisesRegex(ProtocolError, "CRC"):
            validate_prst(bytes(damaged))

    def test_list_indices_and_empty_flags_preserved(self) -> None:
        records = b"\x08\0\0\0" + b"JCM800".ljust(16, b"\0")
        records += b"\x09\0\x01\0" + bytes(16)
        parsed = decode_names(NAM_NAMES, struct.pack("<HH", NAM_NAMES, len(records)) + records)
        self.assertEqual(parsed, [{"slot": 8, "name": "JCM800", "empty": False},
                                  {"slot": 9, "name": "", "empty": True}])
        with self.assertRaisesRegex(ProtocolError, "Incomplete"):
            decode_names(NAM_NAMES, struct.pack("<HH", NAM_NAMES, 1) + b"x")

    @unittest.skipUnless(CORPUS.exists(), "Public USB corpus not bundled with application")
    def test_all_8980_captured_usb_frames_round_trip_exactly(self) -> None:
        count = 0
        read_queries = 0
        preset_uploads = 0
        preset_completions = 0
        assemblies: dict[tuple[str, str], Reassembly] = {}
        for line in CORPUS.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            raw = bytes.fromhex(row["raw"])
            frame = decode_frame(raw)
            self.assertEqual(encode_frame(frame), raw,
                             f'{row["capture"]}:{row["frame"]}')
            if (row["direction"] == "host-to-device" and frame.total
                    and frame.total == len(frame.data)
                    and int.from_bytes(frame.data[6:8], "little") in (STATE, PRESET_NAMES)):
                message = decode_message(frame.data)
                self.assertEqual(query_message(message.command), frame.data)
                read_queries += 1
            if frame.total:
                key = (row["capture"], row["direction"])
                complete = assemblies.setdefault(key, Reassembly()).push(frame)
                if complete is not None:
                    message = decode_message(complete)
                    if message.command == PATCH and message.operation == UPLOAD:
                        self.assertEqual(len(message.payload), 1128)
                        self.assertEqual(message.payload[10:12], struct.pack("<H", 1116))
                        self.assertEqual(encode_message(UPLOAD, PATCH, message.payload), complete)
                        preset_uploads += 1
                    elif message.command == PATCH and message.operation == DONE:
                        self.assertEqual(complete.hex(), "0112040009031130")
                        preset_completions += 1
            count += 1
        self.assertEqual(count, 8980)
        self.assertEqual(read_queries, 9)
        self.assertEqual(preset_uploads, 2)
        self.assertEqual(preset_completions, 2)


class SessionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.pedal = FakePedal()
        self.session = GP150Session(self.pedal.send, self.pedal.recv, timeout=0.2)

    async def test_connect_and_inventory_never_select_or_write(self) -> None:
        self.pedal.require_mobile_initialization = True
        identity = await self.session.connect()
        self.assertEqual(identity["firmware"], "1.2.3")
        self.assertTrue(identity["productVerified"])
        self.assertEqual(identity["currentSlot"], 105)
        self.assertFalse(identity["modified"])
        inventory = await self.session.inventory()
        self.assertEqual(inventory["nams"][0]["slot"], 8)
        self.assertEqual(self.pedal.active, 105)
        self.assertEqual([m.command for m in self.pedal.commands],
                         [PATCH, GLOBALS, PRESET_NAMES, NAM_NAMES, IR_NAMES, SNAPTONE_NAMES])
        self.assertTrue(all(m.operation == QUERY for m in self.pedal.commands))
        self.assertEqual(self.pedal.commands[0].payload[4:], b"\xff\xff\x01")

    async def test_hung_transport_send_has_a_finite_deadline(self) -> None:
        attempts: list[bytes] = []

        async def hung_send(data: bytes) -> None:
            attempts.append(data)
            await asyncio.Event().wait()

        session = GP150Session(hung_send, self.pedal.recv, timeout=0.01)
        with self.assertRaisesRegex(ProtocolTimeout, "send"):
            await session.connect()
        self.assertEqual(len(attempts), 1)

    async def test_stale_preset_is_ignored_not_verified_as_requested(self) -> None:
        self.pedal.stale_slot = 105
        result = await self.session.read_preset(199)
        self.assertEqual(preset_slot(result), 199)
        self.assertEqual(self.pedal.active, 105)
        self.assertTrue(self.session.identity["productVerified"])

    async def test_unverified_product_prevents_any_upload(self) -> None:
        with self.assertRaisesRegex(ProtocolError, "before any memory write"):
            await self.session.write_preset(199, fixture(199))
        self.assertEqual(self.pedal.sent, [])

    async def test_write_reads_requested_slot_and_restoration_matches_bytes(self) -> None:
        backup = await self.session.read_preset(199)
        candidate = fixture(20, b"RS Bluetooth")
        result = await self.session.write_preset(199, candidate)
        self.assertEqual(preset_slot(result), 199)
        self.assertNotEqual(result, backup)
        self.assertEqual(result[44:56], b"RS Bluetooth")
        self.assertEqual(self.pedal.active, 105)
        self.assertTrue(preset_equal(await self.session.write_preset(199, backup), backup))
        writes = [m for m in self.pedal.commands if m.operation == UPLOAD]
        self.assertEqual(len(writes), 2)
        self.assertEqual(writes[0].payload[10:12], struct.pack("<H", 1116))
        reads = [m for m in self.pedal.commands if m.command == PATCH and m.operation == QUERY]
        self.assertTrue(all(m.payload[6] == 1 for m in reads))

    async def test_upload_ack_cannot_hide_unchanged_preset(self) -> None:
        await self.session.read_preset(199)
        self.pedal.readback_damage = True
        with self.assertRaisesRegex(ProtocolError, "readback mismatch"):
            await self.session.write_preset(199, fixture(199, b"RS candidate"))
        self.assertEqual(len([m for m in self.pedal.commands if m.operation == UPLOAD]), 1)

    async def test_current_state_and_explicit_selection(self) -> None:
        state = await self.session.read_current_state()
        self.assertEqual((state["slot"], state["modified"]), (105, False))
        self.pedal.modified = True
        self.assertTrue((await self.session.read_current_state())["modified"])
        self.assertNotIn(PATCH_STATE, [message.command for message in self.pedal.commands])
        await self.session.select_preset(199)
        self.assertEqual(self.pedal.active, 199)

    async def test_unknown_embedded_edit_flag_fails_closed(self) -> None:
        data = bytearray(fixture())
        data[1084:1088] = struct.pack("<I", 2)
        data[14:16] = _prst_crc(data).to_bytes(2, "big")
        with self.assertRaisesRegex(ProtocolError, "modified-state"):
            preset_modified(validate_prst(bytes(data)))

    async def test_timeout_is_finite_and_does_not_replay_upload(self) -> None:
        await self.session.read_preset(199)
        self.pedal.drop_all = True
        self.session.upload_timeout = 0.01
        with self.assertRaises(ProtocolTimeout):
            await self.session.write_preset(199, fixture(199))
        commands = [decode_frame(frame) for frame in self.pedal.sent
                    if decode_frame(frame).total]
        upload_starts = [frame for frame in commands if frame.offset == 0 and frame.data[4] == UPLOAD]
        self.assertEqual(len(upload_starts), 1)


if __name__ == "__main__":
    unittest.main()
