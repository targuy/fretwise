"""Bounded GP-150 preset protocol, independent of the Bluetooth byte transport.

This implementation is written for RigStudio from observed wire fields, rather
than incorporating third-party implementation code. Protocol facts were checked
against the public GP-180 USB capture corpus (commit 11edfe521f7d43bf9489855fdedec7dab1de8462).
The USB corpus validates framing only. BLE framing and initialization were also
checked against official Valeton Suite Android 2.1.0. GP-150 firmware 1.1.1 was
then qualified live with full preset read, upload, stored/edit readback, and exact
restoration. See docs/GP150_BLUETOOTH.md for evidence and remaining limits.
This module uses canonical SysEx internally; the BLE adapter sends bare HT bytes.
"""

from __future__ import annotations

import asyncio
import hashlib
import struct
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TypedDict

MAX_MESSAGE = 16383
PACKET_BYTES = 119
PRST_SIZE = 1128
EDIT_BUFFER = 65535
PRESET_NAMES = 0x1010
IR_NAMES = 0x1042
SNAPTONE_NAMES = 0x1052
STATE = 0x1070
DEVICE_ID = 0x1080
NAM_NAMES = 0x1092
GLOBALS = 0x2000
PATCH = 0x3011
PATCH_STATE = 0x3070
QUERY = 3
UPLOAD = 1
DONE = 9


class ProtocolError(RuntimeError):
    """Malformed, mismatched or incomplete device protocol exchange."""


class ProtocolTimeout(ProtocolError):
    """Device failed to complete an operation within its finite deadline."""


class NameEntry(TypedDict):
    """Device-reported name and exact numeric index; never inferred filename."""

    slot: int
    name: str
    empty: bool


@dataclass(frozen=True)
class Frame:
    """Checked transport frame; total zero distinguishes a control frame."""

    total: int
    offset: int
    seq: int
    index: int
    data: bytes
    control: int = -1
    argument: int = 0


@dataclass(frozen=True)
class Message:
    """Checked logical message; command and direction are independent fields."""

    operation: int
    category: int
    command: int
    payload: bytes


def crc8(data: bytes) -> int:
    """Return unreflected CRC-8 polynomial 0x31, initial and final XOR zero."""
    register = 0
    for value in data:
        register ^= value
        for _ in range(8):
            register = ((register << 1) ^ (0x31 if register & 128 else 0)) & 255
    return register


def _seven(value: int) -> bytes:
    if not 0 <= value <= MAX_MESSAGE:
        raise ProtocolError("14-bit protocol value out of range")
    return bytes((value & 127, value >> 7))


def _frame_body(header: bytes, body: bytes) -> bytes:
    combined = header + body
    return b"\xf0\x7f" + bytes((crc8(combined) & 127,)) + combined + b"\xf7"


def encode_control(control: int, argument: int = 0, seq: int = 0,
                   index: int = 0, data: bytes = b"") -> bytes:
    """Encode ACK(0), hello(1), hello reply(2), or requested retransmission(3)."""
    if control not in range(4) or any(v not in range(128) for v in (argument, seq, index)):
        raise ProtocolError("Invalid control frame")
    if any(value > 127 for value in data):
        raise ProtocolError("Control frame contains a non-MIDI byte")
    return _frame_body(bytes((0, 0, control, argument, seq, index)), data)


def encode_packet(total: int, offset: int, seq: int, index: int, data: bytes) -> bytes:
    """Encode a fragment, storing each payload byte as high/low nibbles."""
    if not data or not 0 < total <= MAX_MESSAGE or offset + len(data) > total:
        raise ProtocolError("Invalid fragment bounds")
    if seq not in range(128) or index not in range(128):
        raise ProtocolError("Invalid fragment sequence")
    wire = bytes(part for value in data for part in (value >> 4, value & 15))
    return _frame_body(_seven(total) + _seven(offset) + bytes((seq, index)), wire)


def decode_frame(data: bytes) -> Frame:
    """Decode one complete F0..F7 frame, rejecting all failed integrity checks."""
    if len(data) < 10 or data[:2] != b"\xf0\x7f" or data[-1] != 247:
        raise ProtocolError("Not a complete Valeton SysEx frame")
    if any(value > 127 for value in data[2:-1]):
        raise ProtocolError("Non-MIDI data in Valeton frame")
    if crc8(data[3:-1]) & 127 != data[2]:
        raise ProtocolError("Valeton frame checksum mismatch")
    total = data[3] + (data[4] << 7)
    if total == 0:
        return Frame(0, 0, data[7], data[8], data[9:-1], data[5], data[6])
    wire = data[9:-1]
    if not wire or len(wire) % 2 or any(value > 15 for value in wire):
        raise ProtocolError("Invalid nibble payload")
    payload = bytes((wire[i] << 4) | wire[i + 1] for i in range(0, len(wire), 2))
    offset = data[5] + (data[6] << 7)
    if offset + len(payload) > total:
        raise ProtocolError("Fragment exceeds logical message")
    return Frame(total, offset, data[7], data[8], payload)


def encode_frame(frame: Frame) -> bytes:
    """Re-encode a decoded frame without changing any protocol field."""
    if frame.total:
        return encode_packet(frame.total, frame.offset, frame.seq, frame.index, frame.data)
    return encode_control(frame.control, frame.argument, frame.seq, frame.index, frame.data)


def encode_ble_frame(frame: Frame) -> bytes:
    """Encode bare HT Bluetooth bytes: eight-byte header plus raw payload.

    Suite snapshot 619abb59, getNowSendData 0x540784 and _routeOutgoing
    0x67b640 distinguish BLE raw bytes from USB nibble encoding and F0/F7.
    Header CRC remains masked to seven bits; data CRC stays eight bits.
    """
    if frame.total:
        header = _seven(frame.total) + _seven(frame.offset) + bytes((frame.seq, frame.index))
    else:
        header = bytes((0, 0, frame.control, frame.argument, frame.seq, frame.index))
    body = header + frame.data
    return b"\x7f" + bytes((crc8(body) & 127,)) + body


def decode_ble_frame(data: bytes) -> Frame:
    """Decode one complete HT notification, with raw (not nibble) message bytes."""
    if len(data) < 8 or data[0] != 127 or any(value > 127 for value in data[1:8]):
        raise ProtocolError("Not a bare HT Bluetooth frame")
    if crc8(data[2:]) & 127 != data[1]:
        raise ProtocolError("HT Bluetooth frame checksum mismatch")
    total = data[2] + (data[3] << 7)
    if total == 0:
        return Frame(0, 0, data[6], data[7], data[8:], data[4], data[5])
    offset = data[4] + (data[5] << 7)
    payload = data[8:]
    if not payload or offset + len(payload) > total:
        raise ProtocolError("HT Bluetooth fragment exceeds message bounds")
    return Frame(total, offset, data[6], data[7], payload)


def sysex_to_ble(data: bytes) -> bytes:
    """Adapt checked canonical session frames to the bare HT BLE transport."""
    return encode_ble_frame(decode_frame(data))


def ble_to_sysex(data: bytes) -> bytes:
    """Adapt a checked complete HT BLE notification for the canonical session."""
    return encode_frame(decode_ble_frame(data))


def encode_message(operation: int, command: int, payload: bytes = b"",
                   category: int | None = None) -> bytes:
    """Wrap logical payload with command, byte length and complete CRC-8."""
    category = command >> 12 if category is None else category
    body = struct.pack("<BBH", operation, category, command) + payload
    if len(body) + 4 > MAX_MESSAGE:
        raise ProtocolError("Logical message too large")
    return bytes((1, crc8(body))) + struct.pack("<H", len(body)) + body


def decode_message(data: bytes) -> Message:
    """Decode a complete logical message, requiring length and CRC equality."""
    if len(data) < 8 or data[0] != 1 or int.from_bytes(data[2:4], "little") != len(data) - 4:
        raise ProtocolError("Invalid logical message length")
    if crc8(data[4:]) != data[1]:
        raise ProtocolError("Logical message checksum mismatch")
    return Message(data[4], data[5], int.from_bytes(data[6:8], "little"), data[8:])


def packetize(message: bytes, seq: int, from_host: bool = True) -> list[bytes]:
    """Split logical bytes into protocol fragments, using host/device indexing."""
    if not message or len(message) > MAX_MESSAGE:
        raise ProtocolError("Logical message length out of range")
    return [encode_packet(len(message), offset, seq, index + int(not from_host),
                          message[offset:offset + PACKET_BYTES])
            for index, offset in enumerate(range(0, len(message), PACKET_BYTES))]


def query_message(command: int, args: bytes = b"") -> bytes:
    """Encode only the read/query command shape used by qualified operations."""
    if command not in (PRESET_NAMES, IR_NAMES, SNAPTONE_NAMES, STATE, DEVICE_ID,
                       NAM_NAMES, GLOBALS, PATCH, PATCH_STATE):
        raise ProtocolError("Command outside the qualified read-only allowlist")
    return encode_message(QUERY, command, struct.pack("<HH", command, 2) + args)


class Reassembly:
    """Bounded sparse fragment assembly, detecting conflicting duplicates."""

    def __init__(self) -> None:
        self._messages: dict[int, tuple[bytearray, bytearray]] = {}

    def push(self, frame: Frame) -> bytes | None:
        """Accept a packet; return a message only once every byte is present."""
        if not frame.total:
            raise ProtocolError("Control frame cannot be reassembled")
        if frame.seq not in self._messages:
            if len(self._messages) >= 8:
                self._messages.pop(next(iter(self._messages)))
            self._messages[frame.seq] = (bytearray(frame.total), bytearray(frame.total))
        data, seen = self._messages[frame.seq]
        if len(data) != frame.total:
            del self._messages[frame.seq]
            raise ProtocolError("Conflicting totals for one sequence")
        for offset, value in enumerate(frame.data, frame.offset):
            if seen[offset] and data[offset] != value:
                del self._messages[frame.seq]
                raise ProtocolError("Conflicting duplicate packet")
            data[offset] = value
            seen[offset] = 1
        if all(seen):
            del self._messages[frame.seq]
            return bytes(data)
        return None

    def missing(self, seq: int) -> tuple[int, int] | None:
        """Return first missing offset and its bounded retransmission length."""
        if seq not in self._messages:
            return None
        _, seen = self._messages[seq]
        offset = seen.index(0)
        return offset, min(PACKET_BYTES, len(seen) - offset)


def _name(data: bytes) -> str:
    return data.split(b"\0", 1)[0].decode("utf-8", errors="replace").strip()


def decode_names(command: int, payload: bytes) -> list[NameEntry]:
    """Read exact reported list indices; reject partial or duplicate records."""
    if len(payload) < 4 or int.from_bytes(payload[:2], "little") != command:
        raise ProtocolError("Name-list record has a mismatched command")
    data = payload[4:]
    if len(data) % 20:
        raise ProtocolError("Incomplete name-list record")
    output: list[NameEntry] = []
    seen: set[int] = set()
    for offset in range(0, len(data), 20):
        slot = int.from_bytes(data[offset:offset + (4 if command == PRESET_NAMES else 2)], "little")
        if slot in seen:
            raise ProtocolError("Duplicate index in name list")
        seen.add(slot)
        output.append({"slot": slot, "name": _name(data[offset + 4:offset + 20]),
                       "empty": command != PRESET_NAMES and data[offset + 2:offset + 4] == b"\x01\0"})
    return output


def _prst_crc(data: bytes) -> int:
    register = 65535
    covered = bytearray(data[12:1124])
    covered[2:4] = b"\0\0"
    for value in covered:
        register ^= value
        for _ in range(8):
            register = (register >> 1) ^ (0xa001 if register & 1 else 0)
    return register


def validate_prst(data: bytes, allow_transport_length: bool = False) -> bytes:
    """Validate measured GP-150 profile and CRC; return its canonical file form."""
    if len(data) != PRST_SIZE:
        raise ProtocolError("GP-150 preset must contain exactly 1128 bytes")
    expected = {0: 0x3011, 2: 1124, 6: 0, 8: 0x3010, 12: 0x1500,
                16: 0xffff, 18: 12, 32: 0x3020, 34: 80, 116: 0x3030, 118: 828,
                948: 0x3050, 950: 12, 964: 0x3060, 966: 112,
                1080: 0x3070, 1082: 4, 1088: 0x3080, 1090: 36}
    if any(int.from_bytes(data[pos:pos + 2], "little") != value
           for pos, value in expected.items()):
        raise ProtocolError("Unknown preset structure or product; GP-150 0x1500 required")
    allowed_lengths = (1112, 1116) if allow_transport_length else (1112,)
    if int.from_bytes(data[10:12], "little") not in allowed_lengths:
        raise ProtocolError("Unknown GP-150 body length")
    if int.from_bytes(data[4:8], "little") > 199 or data[1124:] != bytes(4):
        raise ProtocolError("Invalid GP-150 slot or footer")
    if int.from_bytes(data[14:16], "big") != _prst_crc(data):
        raise ProtocolError("GP-150 file CRC mismatch")
    if sorted(data[120:132]) != list(range(12)):
        raise ProtocolError("Invalid GP-150 module order")
    mask = 0
    for module in range(12):
        flag = int.from_bytes(data[132 + 68 * module:136 + 68 * module], "little")
        if flag not in (0, 1):
            raise ProtocolError("Unknown module enabled flag")
        mask |= flag << module
    if int.from_bytes(data[1092:1096], "little") != mask:
        raise ProtocolError("Inconsistent GP-150 enabled-module mask")
    canonical = bytearray(data)
    canonical[10:12] = (1112).to_bytes(2, "little")
    return bytes(canonical)


def preset_slot(data: bytes) -> int:
    """Read target index from a previously validated preset."""
    return int.from_bytes(data[4:8], "little")


def preset_name(data: bytes) -> str:
    """Read the native preset name from a previously validated preset."""
    return _name(data[44:116])


def preset_modified(data: bytes) -> bool:
    """Read the embedded 3070 edit flag from a previously validated preset."""
    if data[1080:1084] != b"\x70\x30\x04\0":
        raise ProtocolError("Missing GP-150 embedded modified-state record")
    value = int.from_bytes(data[1084:1088], "little")
    if value not in (0, 1):
        raise ProtocolError("Unknown GP-150 modified-state record")
    return bool(value)


def preset_equal(first: bytes, second: bytes) -> bool:
    """Compare all canonical preset bytes, including slot, opaque fields and CRC."""
    return validate_prst(first, True) == validate_prst(second, True)


class GP150Session:
    """Serialized protocol exchanges over injected complete SysEx send/receive.

    No background reader, unbounded retries, automatic selection, or automatic
    write replay. Receive must honor its timeout argument and yield complete
    F0..F7 bytes. A read-only operation sends queries, ACKs and resend requests.
    Caller owns durable backups, restoration and Bluetooth identity binding.
    """

    def __init__(self, send: Callable[[bytes], Awaitable[None]],
                 recv: Callable[[float], Awaitable[bytes]], timeout: float = 8.0,
                 upload_timeout: float = 20.0) -> None:
        self.send = send
        self.recv = recv
        self.timeout = timeout
        self.upload_timeout = upload_timeout
        self.identity: dict[str, object] = {}
        self.modified: bool | None = None
        self._lock = asyncio.Lock()
        self._seq = 0
        self._assembly = Reassembly()
        self._sent: dict[int, list[bytes]] = {}
        # Eight completed device messages cover delayed retransmissions without
        # treating legitimate 127->1 sequence wrap as an eternal duplicate.
        # Retained canonical bytes also validate a lone duplicate fragment;
        # memory is bounded by 8 * MAX_MESSAGE, not by connection lifetime.
        self._completed: dict[int, tuple[bytes, bytes]] = {}
        self._events: deque[Message] = deque(maxlen=32)

    async def _send_before(self, data: bytes, deadline: float) -> None:
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            raise ProtocolTimeout("GP-150 send deadline expired")
        try:
            await asyncio.wait_for(self.send(data), remaining)
        except TimeoutError as exc:
            raise ProtocolTimeout("GP-150 send did not complete within the deadline") from exc

    async def _receive(self, deadline: float) -> Frame | Message:
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            raise ProtocolTimeout("GP-150 reply deadline expired")
        try:
            raw = await asyncio.wait_for(self.recv(remaining), remaining)
        except TimeoutError as exc:
            raise ProtocolTimeout("GP-150 did not reply within the deadline") from exc
        frame = decode_frame(raw)
        if not frame.total:
            if frame.control == 3:
                if len(frame.data) != 8 or frame.data[:2] != b"\x01\0":
                    raise ProtocolError("Invalid resend request")
                offset = frame.data[2] + (frame.data[3] << 7)
                matching = [packet for packet in self._sent.get(frame.seq, [])
                            if decode_frame(packet).offset == offset]
                if len(matching) != 1:
                    raise ProtocolError("Device requested an unknown transmitted fragment")
                await self._send_before(matching[0], deadline)
            return frame
        previous = self._completed.get(frame.seq)
        if previous is not None:
            previous_bytes, _digest = previous
            if (frame.total != len(previous_bytes)
                    or previous_bytes[frame.offset:frame.offset + len(frame.data)] != frame.data):
                raise ProtocolError("Conflicting payload for a recently completed device sequence")
            # ACK the already completed message, but never offer its bytes to a
            # subsequent query as fresh readback. Do not rebuild partial copies.
            await self._send_before(encode_control(0, seq=frame.seq), deadline)
            return frame
        data = self._assembly.push(frame)
        if data is None:
            missing = self._assembly.missing(frame.seq)
            if missing and missing[0] < frame.offset:
                extra = b"\x01\0" + _seven(missing[0]) + _seven(missing[1]) + b"\0\0"
                await self._send_before(encode_control(3, 6, frame.seq,
                                                      max(0, frame.index - 1), extra), deadline)
            return frame
        message = decode_message(data)
        # Remember reception before attempting the ACK: an ACK send can fail
        # after reaching the pedal and must not make this old message reusable.
        self._completed[frame.seq] = (data, hashlib.sha256(data).digest())
        if len(self._completed) > 8:
            self._completed.pop(next(iter(self._completed)))
        await self._send_before(encode_control(0, seq=frame.seq), deadline)
        if message.command == PATCH_STATE and len(message.payload) >= 8:
            self.modified = int.from_bytes(message.payload[4:8], "little") == 1
        return message

    async def _exchange(self, message: bytes, command: int, operation: int = QUERY,
                        timeout: float | None = None,
                        accept: Callable[[Message], bool] | None = None) -> Message:
        sequence = self._seq
        self._seq = 1 if sequence == 127 else sequence + 1
        frames = packetize(message, sequence)
        # Retransmission is scoped to this exchange only. In particular, a late
        # resend control must never replay candidate bytes after restoration.
        self._sent = {sequence: frames}
        deadline = asyncio.get_running_loop().time() + (timeout or self.timeout)
        try:
            for packet in frames:
                await self._send_before(packet, deadline)
            acknowledged = False
            reply: Message | None = None
            while reply is None or not acknowledged:
                incoming = await self._receive(deadline)
                if isinstance(incoming, Frame):
                    acknowledged |= incoming.total == 0 and incoming.control == 0 and incoming.seq == sequence
                elif (incoming.command == command and incoming.operation == operation
                      and (accept is None or accept(incoming))):
                    reply = incoming
                else:
                    self._events.append(incoming)
            return reply
        finally:
            self._sent.pop(sequence, None)

    async def _send_once_acknowledged(self, message: bytes) -> None:
        """Send one short SET frame and require its exact successful transport ACK.

        Suite SET resource deletion has no DONE response. No retransmission is
        enabled for this one-frame destructive operation: a lost ACK or a resend
        request remains uncertain for the caller's durable recovery transaction.
        """
        sequence = self._seq
        frames = packetize(message, sequence)
        if len(frames) != 1:
            raise ProtocolError("One-frame mutation required")
        self._seq = 1 if sequence == 127 else sequence + 1
        self._sent = {}
        deadline = asyncio.get_running_loop().time() + self.timeout
        try:
            await self._send_before(frames[0], deadline)
            while True:
                incoming = await self._receive(deadline)
                if isinstance(incoming, Frame):
                    if incoming.total == 0 and incoming.control == 0 and incoming.seq == sequence:
                        if incoming.argument or incoming.index or incoming.data:
                            raise ProtocolError("Resource deletion received a non-success ACK")
                        return
                else:
                    self._events.append(incoming)
        finally:
            self._sent = {}

    async def connect(self) -> dict[str, object]:
        """Initialize as Suite mobile: hello, current buffer, then settings.

        GP-150 firmware 1.1.1 acknowledges 1070 but does not answer it. Reading
        the current buffer first also enables subsequent inventory queries.
        The embedded product and CRC qualify identity without changing a slot.
        """
        async with self._lock:
            self.identity = {}
            self.modified = None
            deadline = asyncio.get_running_loop().time() + self.timeout
            await self._send_before(encode_control(1, 3), deadline)
            while True:
                incoming = await self._receive(deadline)
                if isinstance(incoming, Frame) and incoming.control == 2 and incoming.argument == 3:
                    break
            # Match the successfully observed BLE startup, allowing the device
            # to finish negotiation before the first logical read.
            await asyncio.sleep(0.5)
            self._seq = 1
            current = await self._read_preset(EDIT_BUFFER, False)
            self.modified = preset_modified(current)
            globals_reply = await self._exchange(query_message(GLOBALS), GLOBALS)
            firmware = _name(globals_reply.payload[4:12]).lstrip("V")
            self.identity.update({"firmware": firmware, "currentSlot": preset_slot(current),
                                  "currentName": preset_name(current),
                                  "modified": self.modified,
                                  "protocol": "valeton-ht-sysex-v3"})
            return dict(self.identity)

    async def inventory(self) -> dict[str, object]:
        """List preset, NAM, IR and SnapTone names without selecting any preset."""
        async with self._lock:
            output: dict[str, object] = {"identity": dict(self.identity)}
            for name, command in (("presets", PRESET_NAMES), ("nams", NAM_NAMES),
                                  ("irs", IR_NAMES), ("snaptones", SNAPTONE_NAMES)):
                reply = await self._exchange(query_message(command), command)
                output[name] = decode_names(command, reply.payload)
            return output

    async def read_resource_names(self, kind: str) -> list[NameEntry]:
        """Read a fresh resource name table, never binary resource contents."""
        from gp150_resources import RESOURCE_NAME_COMMANDS

        if kind not in RESOURCE_NAME_COMMANDS:
            raise ProtocolError("Unknown resource namespace")
        command = RESOURCE_NAME_COMMANDS[kind]
        async with self._lock:
            result = await self._exchange(query_message(command), command)
            return decode_names(command, result.payload)

    async def delete_resource(self, kind: str, slot: int) -> NameEntry:
        """Delete once; require transport ACK, complete fresh table and empty flag.

        Caller owns explicit confirmation, an immutable original copy, all 200
        preset dependency checks, durable recovery and the Bluetooth lock. This
        proves an observed empty slot, not forensic erasure of its former bytes.
        No speculative read of a mutation opcode and no automatic delete retry.
        """
        from gp150_resources import (RESOURCE_NAME_COMMANDS, encode_resource_delete,
                                     resource_wire_slot)

        message = encode_resource_delete(kind, slot)
        if (self.identity.get("productVerified") is not True
                or self.identity.get("productCode") != "0x1500"
                or self.identity.get("firmware") != "1.1.1"):
            raise ProtocolError("Resource deletion requires verified GP-150 firmware 1.1.1")
        list_command = RESOURCE_NAME_COMMANDS[kind]
        wire_slot = resource_wire_slot(kind, slot)
        async with self._lock:
            await self._send_once_acknowledged(message)
            response = await self._exchange(query_message(list_command), list_command,
                                            accept=lambda reply: reply.category == 1)
            entries = decode_names(list_command, response.payload)
            expected_count = 20 if kind == "ir" else 101
            if (len(entries) != expected_count
                    or {entry["slot"] for entry in entries} != set(range(expected_count))):
                raise ProtocolError("Deletion acknowledged, but fresh name table is incomplete")
            found = next(entry for entry in entries if entry["slot"] == wire_slot)
            if found["empty"] is not True:
                raise ProtocolError("Deletion acknowledged, but target slot is not empty")
            return found

    async def write_resource(self, kind: str, slot: int, name: str, data: bytes) -> NameEntry:
        """Upload once, require DONE and a fresh matching name, not binary readback.

        Caller owns the complete dependency scan, explicit replacement agreement,
        durable source backup and uncertainty journal. No resource-read command is
        inferred from an upload command: even QUERY operation 3 can mutate an IR
        when combined with 1040 on GP-150 1.1.1. Only name-list reads are qualified.
        The returned name proves an observed entry, never the resource's content.
        """
        from gp150_resources import (RESOURCE_COMMANDS, RESOURCE_NAME_COMMANDS,
                                     encode_resource_record, resource_wire_slot)

        payload = encode_resource_record(kind, slot, name, data)
        if self.identity.get("productVerified") is not True:
            raise ProtocolError("Read a valid GP-150 preset before any memory write")
        command = RESOURCE_COMMANDS[kind]
        list_command = RESOURCE_NAME_COMMANDS[kind]
        wire_slot = resource_wire_slot(kind, slot)
        async with self._lock:
            await self._exchange(encode_message(UPLOAD, command, payload), command,
                                 operation=DONE, timeout=self.upload_timeout,
                                 accept=lambda reply: reply.category == 1 and not reply.payload)
            response = await self._exchange(query_message(list_command), list_command)
            entries = decode_names(list_command, response.payload)
            expected_count = 20 if kind == "ir" else 101
            if len(entries) != expected_count or {entry["slot"] for entry in entries} != set(range(expected_count)):
                raise ProtocolError("Resource upload acknowledged, but fresh name table is incomplete")
            found = next(entry for entry in entries if entry["slot"] == wire_slot)
            if found["empty"] or found["name"] != name:
                raise ProtocolError("Resource upload acknowledged, but observed slot/name does not match")
            return found

    async def _read_preset(self, slot: int, select: bool) -> bytes:
        args = struct.pack("<HB", slot, 0 if select else 1)

        def requested(message: Message) -> bool:
            # A queued push for another preset must never masquerade as our reply.
            return len(message.payload) == PRST_SIZE and (slot == EDIT_BUFFER or
                                                          preset_slot(message.payload) == slot)

        result = await self._exchange(query_message(PATCH, args), PATCH, accept=requested)
        preset = validate_prst(result.payload, True)
        self.identity.update({"product": "GP-150", "productCode": "0x1500", "productVerified": True})
        return preset

    async def read_preset(self, slot: int, select: bool = False) -> bytes:
        """Read exact stored slot (0-199) or edit buffer (65535), no implicit selection."""
        if type(slot) is not int or (slot not in range(200) and slot != EDIT_BUFFER):
            raise ProtocolError("Preset slot must be 0..199 or edit buffer 65535")
        if select and slot == EDIT_BUFFER:
            raise ProtocolError("Cannot select edit-buffer sentinel")
        async with self._lock:
            return await self._read_preset(slot, select)

    async def read_current_state(self) -> dict[str, object]:
        """Read active/edit and stored bytes; flag either reported or observed edits.

        The returned bytes are suitable for a durable caller-owned backup. A
        missing modified-state report fails instead of assuming the rig is saved.
        """
        async with self._lock:
            edit = await self._read_preset(EDIT_BUFFER, False)
            slot = preset_slot(edit)
            reported_modified = preset_modified(edit)
            stored = await self._read_preset(slot, False)
            self.modified = reported_modified or edit != stored
            return {"slot": slot, "modified": self.modified, "preset": edit,
                    "storedPreset": stored, "name": preset_name(edit)}

    async def select_preset(self, slot: int) -> bytes:
        """Explicitly select a saved slot, requiring a matching-slot device reply."""
        return await self.read_preset(slot, select=True)

    async def write_preset(self, slot: int, prst: bytes) -> bytes:
        """Upload once and verify exact stored-slot bytes; caller handles backup/restore.

        Only allowed after reading a valid GP-150 preset in this same connection.
        Upload completion is not success until a matching-slot readback compares
        equal. No selection is sent and no timed-out upload is automatically retried.
        """
        if type(slot) is not int or slot not in range(200):
            raise ProtocolError("Preset slot must be 0..199")
        expected = bytearray(validate_prst(prst, True))
        if self.identity.get("productVerified") is not True:
            raise ProtocolError("Read a valid GP-150 preset before any memory write")
        expected[4:8] = struct.pack("<I", slot)
        wire = bytearray(expected)
        wire[10:12] = struct.pack("<H", 1116)
        async with self._lock:
            await self._exchange(encode_message(UPLOAD, PATCH, bytes(wire)), PATCH,
                                 operation=DONE, timeout=self.upload_timeout)
            result = await self._read_preset(slot, False)
            if result != bytes(expected):
                raise ProtocolError("GP-150 readback mismatch: " + hashlib.sha256(result).hexdigest())
            return result
