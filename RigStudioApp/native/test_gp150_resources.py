"""Offline resource conversion, corpus golden checks and hostile upload replies."""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import struct
import unittest
import zlib
from pathlib import Path

from gp150_protocol import (DONE, QUERY, UPLOAD, GP150Session, ProtocolError,
                            ProtocolTimeout, Reassembly, _prst_crc, decode_frame,
                            decode_message, encode_control, encode_message, packetize,
                            query_message)
from gp150_resources import (IR_SAMPLES, RESOURCE_COMMANDS, RESOURCE_DELETE_COMMANDS,
                            RESOURCE_NAME_COMMANDS, ResourceError, decode_resource_record,
                            encode_resource_delete, encode_resource_record,
                            kind_for_extension, nam_to_namb, prepare_resource,
                            preset_resource_references, validate_namb, validate_resource_data,
                            wav_to_resource)
from test_gp150_protocol import fixture

APP = Path(__file__).resolve().parents[1]
CAPTURES = APP / "artifacts/research-gp150-bluetooth/gp180-rev-eng"


def nam_fixture() -> bytes:
    """Synthetic topology fixture; no user's capture or pretrained audio weights."""
    dilations = [1, 3, 7, 17, 41, 101, 239] * 2 + [1, 13] + [1, 3, 7, 17, 41, 101, 239]
    layer = {"input_size": 1, "condition_size": 1, "channels": 3, "bottleneck": 3,
             "head": {"out_channels": 1, "kernel_size": 16, "bias": True},
             "kernel_sizes": [6] * 14 + [15, 15] + [6] * 7, "dilations": dilations,
             "activation": [{"type": "LeakyReLU", "negative_slope": 0.01}] * 23,
             "head1x1": {"active": False, "out_channels": 1, "groups": 1},
             "layer1x1": {"active": True, "groups": 1}, "groups_input": 1,
             "groups_input_mixin": 1, "gating_mode": ["none"] * 23,
             "secondary_activation": [None] * 23, "slimmable": None}
    for key in ("conv_pre_film", "conv_post_film", "input_mixin_pre_film",
                "input_mixin_post_film", "activation_pre_film", "activation_post_film",
                "layer1x1_post_film", "head1x1_post_film"):
        layer[key] = {"active": False, "shift": True, "groups": 1}
    model = {"version": "0.7.0", "architecture": "WaveNet", "sample_rate": 48000,
             "metadata": {"loudness": -20},
             "config": {"head": None, "head_scale": 0.01, "layers": [layer]},
             "weights": [0.0] * 1870 + [0.01]}
    return json.dumps({"architecture": "SlimmableContainer", "version": "0.7.0",
                       "sample_rate": 48000, "config": {"submodels": [
                           {"max_value": 0.5, "model": model},
                           {"max_value": 1.0, "model": {"architecture": "NotSelected"}}]}}).encode()


def wav_fixture(values: list[int | float], rate: int = 44100,
                channels: int = 1, bits: int = 24, floating: bool = False) -> bytes:
    """Build valid WAV with an unrelated odd-sized chunk to exercise parsing."""
    pcm = b"".join(struct.pack("<f", value) if floating else
                   int(value).to_bytes(bits // 8, "little", signed=True) for value in values)
    align = channels * bits // 8
    fmt = struct.pack("<HHIIHH", 3 if floating else 1, channels, rate, rate * align, align, bits)
    body = b"WAVEJUNK\x01\0\0\0x\0fmt " + struct.pack("<I", len(fmt)) + fmt
    body += b"data" + struct.pack("<I", len(pcm)) + pcm + bytes(len(pcm) & 1)
    return b"RIFF" + struct.pack("<I", len(body)) + body


def snap_fixture() -> bytes:
    """Synthetic structural VTSI, not a claimed playable trained capture."""
    return b"VTSI\x88\x0a\0\0" + bytes(2688)


def recalculate_namb(data: bytearray) -> bytes:
    struct.pack_into("<I", data, 24, zlib.crc32(data[:24] + data[28:]))
    return bytes(data)


def resource_prst(nam_uid: int = 0x06000003, cab_uid: int = 0x06000003,
                  nam_enabled: bool = False, cab_enabled: bool = False) -> bytes:
    data = bytearray(fixture())
    for module, uid, enabled in ((3, nam_uid, nam_enabled), (6, cab_uid, cab_enabled)):
        struct.pack_into("<II", data, 132 + 68 * module, int(enabled), uid)
    mask = sum(int.from_bytes(data[132 + 68 * i:136 + 68 * i], "little") << i for i in range(12))
    struct.pack_into("<I", data, 1092, mask)
    data[14:16] = _prst_crc(data).to_bytes(2, "big")
    return bytes(data)


class ResourceCodecTests(unittest.TestCase):
    def test_delete_golden_records_from_suite_android_serializer_are_set_not_upload(self) -> None:
        # Derived from the constructor's constants and independently calculated
        # CRC-8. These are offline goldens, not claimed hardware captures.
        vectors = (("ir", 1, "01cc0c00000143104310080000000000"),
                   ("nam", 8, "01320c00000193105310080008000000"),
                   ("snaptone", 51, "01280c00000153105310080033000000"))
        for kind, slot, expected in vectors:
            with self.subTest(kind=kind):
                actual = encode_resource_delete(kind, slot)
                self.assertEqual(actual, bytes.fromhex(expected))
                decoded = decode_message(actual)
                self.assertEqual((decoded.operation, decoded.category), (0, 1))
                self.assertEqual(len(decoded.payload), 8)
                with self.assertRaises(ProtocolError):
                    query_message(decoded.command)

    def test_delete_rejects_none_and_unqualified_slots_without_aliasing_namespaces(self) -> None:
        for kind, slot in (("ir", 0), ("ir", 21), ("nam", 0), ("nam", 21),
                           ("snaptone", 0), ("snaptone", 101), ("NAM", 8),
                           ("unknown", 1), ("nam", True), ("nam", 8.0), ("nam", "8")):
            with self.subTest(kind=kind, slot=slot), self.assertRaises(ResourceError):
                encode_resource_delete(kind, slot)
        ir = decode_message(encode_resource_delete("ir", 20))
        nam = decode_message(encode_resource_delete("nam", 20))
        snap = decode_message(encode_resource_delete("snaptone", 100))
        self.assertEqual(ir.payload, bytes.fromhex("4310080013000000"))
        self.assertEqual(nam.payload, bytes.fromhex("5310080014000000"))
        self.assertEqual(snap.payload, bytes.fromhex("5310080064000000"))
        self.assertEqual((nam.command, snap.command), (0x1093, 0x1053))

    def test_nam_lite_has_valid_crc_exact_topology_and_source_hash(self) -> None:
        source = nam_fixture()
        prepared = prepare_resource("nam", source, ".nam", "JCM800", 8)
        self.assertEqual(len(prepared.data), 8192)
        self.assertEqual(validate_namb(prepared.data), prepared.data[:7980])
        self.assertEqual(prepared.source_sha256, hashlib.sha256(source).hexdigest())
        self.assertEqual(prepared.data_sha256, hashlib.sha256(prepared.data).hexdigest())
        self.assertEqual(prepared.conversion["submodelIndex"], 0)
        self.assertEqual(prepared.conversion["weightCount"], 1871)
        self.assertFalse(prepared.as_dict()["binaryVerified"])
        self.assertNotIn("data", prepared.as_dict())

    def test_name_slot_extension_and_namespace_are_strict(self) -> None:
        cases = [("nam", ".nam", "X", 0), ("nam", ".nam", "X", 21),
                 ("ir", ".wav", "X", 21), ("snaptone", ".clo", "X", 101),
                 ("nam", ".nam", "X", True), ("nam", ".wav", "X", 1),
                 ("nam", ".nam", " X", 1), ("nam", ".nam", "X ", 1),
                 ("nam", ".nam", "é", 1), ("nam", ".nam", "a/b", 1),
                 ("nam", ".nam", "x" * 16, 1), ("ir", ".wav", "x" * 11, 1)]
        for kind, ext, name, slot in cases:
            with self.subTest(kind=kind, name=name, slot=slot), self.assertRaises(ResourceError):
                prepare_resource(kind, nam_fixture(), ext, name, slot)
        self.assertEqual(kind_for_extension("NAMB"), "nam")
        self.assertEqual(kind_for_extension(".vtsi"), "snaptone")

    def test_nam_unsupported_structure_and_nonfinite_weights_rejected(self) -> None:
        for change in ("topology", "nan", "float_overflow", "rate", "count", "version"):
            source = json.loads(nam_fixture())
            model = source["config"]["submodels"][0]["model"]
            if change == "topology": model["config"]["layers"][0]["channels"] = 4
            if change == "nan": model["weights"][0] = float("nan")
            if change == "float_overflow": model["weights"][0] = 1e80
            if change == "rate": model["sample_rate"] = 44100
            if change == "count": model["weights"].pop()
            if change == "version": model["version"] = "0.5.4"
            with self.subTest(change=change), self.assertRaises(ResourceError):
                nam_to_namb(json.dumps(source).encode())
        with self.assertRaisesRegex(ResourceError, "dupliquée"):
            nam_to_namb(b'{"architecture":"WaveNet","architecture":"WaveNet"}')

    def test_observed_fifteen_character_nam_name_keeps_final_nul(self) -> None:
        prepared = prepare_resource("nam", nam_fixture(), ".nam", "Marshall Jcm800", 8)
        message = decode_message(prepared.upload_message)
        self.assertEqual(message.payload[12:28], b"Marshall Jcm800\0")
        self.assertEqual(decode_resource_record("nam", message.payload)["name"], "Marshall Jcm800")

    def test_namb_crc_architecture_finite_values_and_padding_validated(self) -> None:
        valid, _ = nam_to_namb(nam_fixture())
        damaged = bytearray(valid); damaged[500] ^= 1
        with self.assertRaisesRegex(ResourceError, "CRC32"):
            validate_namb(bytes(damaged))
        for offset, replacement in ((80, b"\x02"), (36, struct.pack("<d", 44100)),
                                    (496, struct.pack("<f", float("nan")))):
            changed = bytearray(valid); changed[offset:offset + len(replacement)] = replacement
            with self.assertRaises(ResourceError): validate_namb(recalculate_namb(changed))
        with self.assertRaisesRegex(ResourceError, "Remplissage"):
            validate_namb(valid + bytes(211) + b"\x01")

    def test_snap_container_rejects_wrong_size_magic_and_nonzero_padding(self) -> None:
        prepared = prepare_resource("snaptone", snap_fixture(), ".clo", "SNAP", 100)
        self.assertEqual(prepared.wire_slot, 100)
        for source in (snap_fixture()[:-1], b"BAD!" + snap_fixture()[4:]):
            with self.assertRaises(ResourceError): prepare_resource("snaptone", source, ".clo", "SNAP", 1)
        with self.assertRaises(ResourceError):
            validate_resource_data("snaptone", prepared.data[:-1] + b"\x01")

    def test_upload_records_use_nam_1090_outside_1050_inside(self) -> None:
        for kind, source, ext in (("nam", nam_fixture(), ".nam"),
                                  ("ir", wav_fixture([1, -2, 8388607]), ".wav"),
                                  ("snaptone", snap_fixture(), ".clo")):
            item = prepare_resource(kind, source, ext, "TEST", 1)
            message = decode_message(item.upload_message)
            self.assertEqual((message.operation, message.category, message.command), (1, 1, RESOURCE_COMMANDS[kind]))
            self.assertEqual(len(item.upload_message), 8228)
            self.assertEqual(len(message.payload), 8220)
            self.assertEqual(int.from_bytes(message.payload[:2], "little"), 0x1040 if kind == "ir" else 0x1050)
            decoded = decode_resource_record(kind, message.payload)
            self.assertEqual(decoded["data"], item.data)
            self.assertEqual(decoded["slot"], 1)
            self.assertEqual(decoded["wireSlot"], 0 if kind == "ir" else 1)
        with self.assertRaisesRegex(ProtocolError, "allowlist"):
            query_message(0x1040)
        with self.assertRaisesRegex(ProtocolError, "allowlist"):
            query_message(0x1050)
        with self.assertRaisesRegex(ProtocolError, "allowlist"):
            query_message(0x1090)

    def test_direct_pcm24_preserves_signed_values_and_zero_padding(self) -> None:
        samples = [-8388608, -1, 0, 1, 8388607]
        data, metadata, warnings = wav_to_resource(wav_fixture(samples))
        self.assertEqual(struct.unpack("<5i", data[:20]), tuple(samples))
        self.assertEqual(data[20:], bytes(8192 - 20))
        self.assertEqual(metadata["resampler"], "none")
        self.assertFalse(metadata["cropped"])
        self.assertTrue(warnings)

    def test_ir_downmix_bit_conversion_crop_and_resample_are_exposed(self) -> None:
        data, metadata, warnings = wav_to_resource(wav_fixture([32767, -32767] * 900,
                                                              rate=48000, channels=2, bits=16))
        self.assertEqual(data, bytes(8192))
        self.assertEqual(metadata["outputSamples"], 683)
        self.assertTrue(metadata["cropped"])
        self.assertEqual(metadata["sourceChannels"], 2)
        self.assertFalse(metadata["audioQualified"])
        self.assertIn("mono", " ".join(warnings))
        self.assertIn("48000", " ".join(warnings))

    def test_resampling_is_finite_deterministic_and_bounded(self) -> None:
        values = [int(math.sin(i * 0.1) * 3000000) for i in range(1000)]
        source = wav_fixture(values, rate=96000)
        first = wav_to_resource(source)
        self.assertEqual(first, wav_to_resource(source))
        self.assertLessEqual(first[1]["outputSamples"], IR_SAMPLES)
        validate_resource_data("ir", first[0])
        floats = wav_fixture([0.0, 0.5, -0.5], bits=32, floating=True)
        self.assertEqual(struct.unpack("<3i", wav_to_resource(floats)[0][:12]), (0, 4194304, -4194304))
        ints = wav_fixture([2147483647, -2147483648], bits=32)
        self.assertEqual(struct.unpack("<2i", wav_to_resource(ints)[0][:8]), (8388607, -8388608))

    def test_ir_malformed_chunk_nonfinite_out_of_range_and_truncated_bytes_rejected(self) -> None:
        for source in (b"not wave", wav_fixture([1])[:-1],
                       wav_fixture([float("nan")], bits=32, floating=True),
                       wav_fixture([2.0], bits=32, floating=True),
                       wav_fixture([1], rate=7999)):
            with self.assertRaises(ResourceError): wav_to_resource(source)
        source = bytearray(wav_fixture([1])); source[4:8] = struct.pack("<I", len(source) + 500)
        with self.assertRaises(ResourceError): wav_to_resource(bytes(source))
        with self.assertRaises(ResourceError): validate_resource_data("ir", struct.pack("<i", 8388608) + bytes(8188))

    def test_dependencies_preserve_bypassed_references_and_distinct_slot_namespaces(self) -> None:
        refs = preset_resource_references(resource_prst(0x10000007, 0x0A100000, False, True))
        self.assertEqual([(r.kind, r.slot, r.wire_slot, r.enabled) for r in refs],
                         [("nam", 8, 8, False), ("ir", 1, 0, True)])
        refs = preset_resource_references(resource_prst(0x0F000063))
        self.assertEqual((refs[0].kind, refs[0].slot), ("snaptone", 100))
        with self.assertRaisesRegex(ResourceError, "inconnue"):
            preset_resource_references(resource_prst(0x10000014))
        with self.assertRaisesRegex(ResourceError, "inconnue"):
            preset_resource_references(resource_prst(cab_uid=0x0A100014))

    def test_every_bundled_builtin_cabinet_is_accepted_without_external_dependency(self) -> None:
        catalogue = json.loads((APP / "electron/valeton-catalog.json").read_text(encoding="utf8"))
        for model in catalogue["models"]:
            if model["module"] != 6 or 0x0A100000 <= model["uid"] <= 0x0A100013:
                continue
            with self.subTest(name=model["name"]):
                self.assertEqual(preset_resource_references(resource_prst(cab_uid=model["uid"])), [])

    @unittest.skipUnless(CAPTURES.exists(), "Optional public capture corpus not present")
    def test_public_suite_conversion_pairs_match_exactly_without_shipping_audio(self) -> None:
        files = sorted((CAPTURES / "NAM/nam_to_namb_import").glob("*.nam"))
        self.assertEqual(len(files), 37)
        for path in files:
            with self.subTest(file=path.name):
                result, _ = nam_to_namb(path.read_bytes())
                self.assertEqual(result, path.with_suffix(".namb").read_bytes())
                validate_namb(result)

    @unittest.skipUnless(CAPTURES.exists(), "Optional public capture corpus not present")
    def test_public_set_rename_confirms_operation_zero_and_transport_ack_only(self) -> None:
        # Suite's deletion and rename callers load the same MessageType object
        # (pool 12142) in Android 2.1.0. The independent USB traces establish
        # that type's wire operation and ACK shape. No deletion is in this corpus.
        assemblies = {}
        pending = {}
        acknowledged = []
        rename_commands = (0x1041, 0x1051, 0x1091)
        deletion_count = 0
        for line in (CAPTURES / "sysex-corpus.jsonl").read_text().splitlines():
            record = json.loads(line)
            frame = decode_frame(bytes.fromhex(record["raw"]))
            key = (record["capture"], frame.seq)
            if not frame.total:
                if record["direction"] == "device-to-host" and frame.control == 0 and key in pending:
                    self.assertEqual((frame.argument, frame.index, frame.data), (0, 0, b""))
                    acknowledged.append(pending.pop(key))
                continue
            data = assemblies.setdefault((record["capture"], record["direction"]), Reassembly()).push(frame)
            if data is None:
                continue
            message = decode_message(data)
            deletion_count += message.command in RESOURCE_DELETE_COMMANDS.values()
            if message.command in rename_commands:
                self.assertEqual(record["direction"], "host-to-device")
                self.assertEqual((message.operation, message.category), (0, 1))
                pending[key] = message.command
        self.assertEqual(sorted(acknowledged), [0x1041, 0x1051, 0x1091, 0x1091])
        self.assertEqual(pending, {})
        self.assertEqual(deletion_count, 0)

    @unittest.skipUnless(CAPTURES.exists(), "Optional public capture corpus not present")
    def test_all_resource_uploads_and_done_messages_match_independent_corpus(self) -> None:
        assemblies: dict[tuple[str, str], Reassembly] = {}
        counts = {"nam": 0, "ir": 0, "snaptone": 0}
        dones = {"nam": 0, "ir": 0, "snaptone": 0}
        for line in (CAPTURES / "sysex-corpus.jsonl").read_text().splitlines():
            record = json.loads(line)
            frame = decode_frame(bytes.fromhex(record["raw"]))
            if not frame.total:
                continue
            raw = assemblies.setdefault((record["capture"], record["direction"]), Reassembly()).push(frame)
            if raw is None:
                continue
            message = decode_message(raw)
            kind = next((kind for kind, command in RESOURCE_COMMANDS.items() if command == message.command), None)
            if kind is None:
                continue
            if message.operation == DONE:
                self.assertEqual(raw, encode_message(DONE, message.command))
                dones[kind] += 1
            elif message.operation == UPLOAD:
                decoded = decode_resource_record(kind, message.payload)
                # Legacy capture names may use all sixteen bytes. Compare every
                # other byte through the same strict encoder using a safe label.
                renamed = encode_resource_record(kind, decoded["slot"], "TEST", decoded["data"])
                self.assertEqual(renamed[:12], message.payload[:12])
                self.assertEqual(renamed[28:], message.payload[28:])
                self.assertEqual(raw, encode_message(UPLOAD, message.command, message.payload))
                counts[kind] += 1
        self.assertEqual(counts, {"nam": 26, "ir": 5, "snaptone": 7})
        self.assertEqual(dones, counts)


class ResourcePedal:
    """Offline transport: ACK, DONE and full names, with injected failures."""

    def __init__(self, mode: str = "ok") -> None:
        self.mode = mode
        self.queue: asyncio.Queue[bytes] = asyncio.Queue()
        self.assembly = Reassembly()
        self.sequence = 40
        self.messages = []
        self.upload: dict[str, object] | None = None

    def reply(self, raw: bytes) -> None:
        for frame in packetize(raw, self.sequence, False): self.queue.put_nowait(frame)
        self.sequence += 1

    async def send(self, raw: bytes) -> None:
        frame = decode_frame(raw)
        if not frame.total: return
        raw_message = self.assembly.push(frame)
        if raw_message is None: return
        message = decode_message(raw_message); self.messages.append(message)
        self.queue.put_nowait(encode_control(0, seq=frame.seq))
        kind = next((key for key, command in RESOURCE_COMMANDS.items() if command == message.command), None)
        if kind:
            self.upload = decode_resource_record(kind, message.payload)
            if self.mode == "ack_only": return
            self.reply(encode_message(DONE, message.command, category=2 if self.mode == "wrong_category" else 1))
        else:
            kind = next(key for key, command in RESOURCE_NAME_COMMANDS.items() if command == message.command)
            count = 20 if kind == "ir" else 101
            if self.mode == "partial": count -= 1
            rows = bytearray()
            for slot in range(count):
                selected = self.upload is not None and self.upload["wireSlot"] == slot
                name = self.upload["name"] if selected else "Empty"
                if selected and self.mode == "wrong_name": name = "Previous"
                rows += struct.pack("<HH", slot, int(not selected)) + str(name).encode().ljust(16, b"\0")
            self.reply(encode_message(QUERY, message.command, struct.pack("<HH", message.command, len(rows)) + rows))

    async def recv(self, timeout: float) -> bytes:
        return await asyncio.wait_for(self.queue.get(), timeout)


class ResourceDeletePedal:
    """Independent deletion peer: SET gets transport ACK only, then list query.

    Frames use the separately qualified codec; the mutation body is checked
    against fixed constructor facts without using encode_resource_delete.
    """

    def __init__(self, kind: str = "snaptone", slot: int = 51, mode: str = "ok") -> None:
        self.kind, self.slot, self.mode = kind, slot, mode
        self.queue: asyncio.Queue[bytes] = asyncio.Queue()
        self.sequence = 40
        self.messages = []
        self.deletion_packets = 0
        self.old_list: list[bytes] = []

    def reply(self, raw: bytes) -> None:
        frames = packetize(raw, self.sequence, False)
        self.sequence += 1
        for frame in frames:
            self.queue.put_nowait(frame)

    def name_message(self) -> bytes:
        command = {"ir": 0x1042, "nam": 0x1092, "snaptone": 0x1052}[self.kind]
        wire = self.slot - 1 if self.kind == "ir" else self.slot
        count = 20 if self.kind == "ir" else 101
        if self.mode == "partial": count -= 1
        rows = bytearray()
        for index in range(count):
            is_target = index == wire
            empty = is_target and self.mode not in ("occupied", "wrong_slot", "blank_name_occupied")
            if self.mode == "wrong_slot" and index == wire + 1: empty = True
            name = "" if empty or self.mode == "blank_name_occupied" and is_target else "Original"
            if self.mode == "stale_label" and empty: name = "Previous"
            reported = index - 1 if self.mode == "duplicate" and index == count - 1 else index
            if self.mode == "out_of_range" and index == count - 1: reported = count
            rows += struct.pack("<HH", reported, int(empty)) + name.encode().ljust(16, b"\0")
        return encode_message(QUERY, command, struct.pack("<HH", command, len(rows)) + rows,
                              category=2 if self.mode == "wrong_category" else 1)

    async def send(self, raw: bytes) -> None:
        frame = decode_frame(raw)
        if not frame.total:
            return
        message = decode_message(frame.data)
        self.messages.append(message)
        delete_command = {"ir": 0x1043, "nam": 0x1093, "snaptone": 0x1053}[self.kind]
        if message.command == delete_command:
            self.deletion_packets += 1
            expected = struct.pack("<HHHH", 0x1043 if self.kind == "ir" else 0x1053,
                                   8, self.slot - 1 if self.kind == "ir" else self.slot, 0)
            if (message.operation, message.category, message.payload) != (0, 1, expected):
                raise AssertionError("incorrect deletion wire fields")
            if self.mode == "send_stall":
                await asyncio.sleep(1)
            if self.mode == "no_ack": return
            if self.mode == "done_without_ack":
                self.reply(encode_message(DONE, delete_command))
                return
            if self.mode == "resend":
                extra = bytes.fromhex("0100000010000000")
                self.queue.put_nowait(encode_control(3, 6, frame.seq, data=extra))
                return
            if self.mode == "stale_list":
                self.old_list = packetize(self.name_message(), self.sequence, False)
                self.sequence += 1
                for packet in self.old_list:
                    self.queue.put_nowait(packet)
            self.queue.put_nowait(encode_control(0,
                argument=4 if self.mode == "error_ack" else 0,
                seq=(frame.seq + 1) % 128 if self.mode == "other_ack" else frame.seq,
                index=1 if self.mode == "wrong_ack_index" else 0,
                data=b"\0" if self.mode == "ack_payload" else b""))
        else:
            command = {"ir": 0x1042, "nam": 0x1092, "snaptone": 0x1052}[self.kind]
            if message.operation != QUERY or message.command != command:
                raise AssertionError("only a fresh matching resource list is allowed")
            self.queue.put_nowait(encode_control(0, seq=frame.seq))
            if self.mode == "list_timeout": return
            if self.mode == "stale_list":
                for packet in self.old_list:
                    self.queue.put_nowait(packet)
                return
            self.reply(self.name_message())

    async def recv(self, timeout: float) -> bytes:
        return await asyncio.wait_for(self.queue.get(), timeout)


class ResourceDeleteSessionTests(unittest.IsolatedAsyncioTestCase):
    def session(self, peer: ResourceDeletePedal) -> GP150Session:
        session = GP150Session(peer.send, peer.recv, timeout=0.04)
        session.identity = {"productVerified": True, "productCode": "0x1500", "firmware": "1.1.1"}
        return session

    async def test_delete_each_namespace_once_then_fresh_complete_empty_flag(self) -> None:
        for kind, slot in (("ir", 1), ("nam", 8), ("snaptone", 51)):
            with self.subTest(kind=kind):
                peer = ResourceDeletePedal(kind, slot)
                session = self.session(peer)
                session._seq = 127  # Exercise ACK binding through legitimate sequence wrap.
                observed = await session.delete_resource(kind, slot)
                self.assertEqual(observed, {"slot": slot - 1 if kind == "ir" else slot,
                                            "name": "", "empty": True})
                self.assertEqual([(msg.operation, msg.command) for msg in peer.messages],
                    [(0, RESOURCE_DELETE_COMMANDS[kind]), (QUERY, RESOURCE_NAME_COMMANDS[kind])])
                self.assertEqual(peer.deletion_packets, 1)
                self.assertEqual(session._sent, {})
                self.assertEqual(session._seq, 2)

    async def test_empty_flag_is_authority_not_empty_or_stale_name(self) -> None:
        peer = ResourceDeletePedal(mode="stale_label")
        observed = await self.session(peer).delete_resource("snaptone", 51)
        self.assertTrue(observed["empty"])
        self.assertEqual(observed["name"], "Previous")
        for mode in ("occupied", "blank_name_occupied", "wrong_slot"):
            peer = ResourceDeletePedal(mode=mode)
            with self.subTest(mode=mode), self.assertRaises(ProtocolError):
                await self.session(peer).delete_resource("snaptone", 51)
            self.assertEqual(peer.deletion_packets, 1)

    async def test_missing_wrong_or_error_ack_never_repeats_deletion(self) -> None:
        for mode in ("no_ack", "done_without_ack", "other_ack", "error_ack",
                     "wrong_ack_index", "ack_payload", "resend", "send_stall"):
            peer = ResourceDeletePedal(mode=mode)
            session = self.session(peer)
            with self.subTest(mode=mode), self.assertRaises(ProtocolError):
                await session.delete_resource("snaptone", 51)
            self.assertEqual(peer.deletion_packets, 1)
            self.assertEqual(len(peer.messages), 1)
            self.assertEqual(session._sent, {})

    async def test_partial_mismatched_or_stale_lists_are_never_success(self) -> None:
        for mode in ("partial", "duplicate", "out_of_range", "wrong_category",
                     "list_timeout", "stale_list"):
            peer = ResourceDeletePedal(mode=mode)
            session = self.session(peer)
            with self.subTest(mode=mode), self.assertRaises(ProtocolError):
                await session.delete_resource("snaptone", 51)
            self.assertEqual(peer.deletion_packets, 1)
            self.assertEqual(len(peer.messages), 2)
            self.assertEqual(session._sent, {})

    async def test_identity_firmware_and_invalid_slots_prevent_all_transmission(self) -> None:
        for change in ({"productVerified": False}, {"productCode": "0x1800"},
                       {"firmware": "1.1.2"}, {"productCode": None}):
            peer = ResourceDeletePedal()
            session = self.session(peer)
            session.identity.update(change)
            with self.subTest(change=change), self.assertRaises(ProtocolError):
                await session.delete_resource("snaptone", 51)
            self.assertEqual(peer.messages, [])
        for kind, slot in (("nam", 0), ("nam", 21), ("ir", 0), ("snaptone", 0), ("bad", 1)):
            peer = ResourceDeletePedal()
            with self.subTest(kind=kind, slot=slot), self.assertRaises(ProtocolError):
                await self.session(peer).delete_resource(kind, slot)
            self.assertEqual(peer.messages, [])


class ResourceSessionTests(unittest.IsolatedAsyncioTestCase):
    async def test_write_returns_only_name_evidence_with_one_upload_and_fresh_list(self) -> None:
        pedal = ResourcePedal(); session = GP150Session(pedal.send, pedal.recv, timeout=1)
        session.identity["productVerified"] = True
        prepared = prepare_resource("ir", wav_fixture([1, -1]), ".wav", "TESTIR", 1)
        result = await session.write_resource("ir", 1, "TESTIR", prepared.data)
        self.assertEqual(result, {"slot": 0, "name": "TESTIR", "empty": False})
        self.assertEqual([(m.operation, m.command) for m in pedal.messages], [(1, 0x1040), (3, 0x1042)])
        self.assertNotIn("binaryVerified", result)
        self.assertEqual(session._sent, {})

    async def test_identity_required_before_any_resource_write(self) -> None:
        pedal = ResourcePedal(); session = GP150Session(pedal.send, pedal.recv, timeout=1)
        prepared = prepare_resource("snaptone", snap_fixture(), ".clo", "TEST", 51)
        with self.assertRaisesRegex(ProtocolError, "before any memory write"):
            await session.write_resource("snaptone", 51, "TEST", prepared.data)
        self.assertEqual(pedal.messages, [])

    async def test_ack_wrong_completion_name_or_partial_list_cannot_be_success(self) -> None:
        for mode in ("ack_only", "wrong_category", "wrong_name", "partial"):
            with self.subTest(mode=mode):
                pedal = ResourcePedal(mode)
                # Allow fragmented sends to complete under Windows/asyncio debug
                # scheduling before testing missing DONE or invalid readback.
                session = GP150Session(pedal.send, pedal.recv, timeout=1, upload_timeout=2)
                session.identity["productVerified"] = True
                prepared = prepare_resource("snaptone", snap_fixture(), ".clo", "TEST", 51)
                with self.assertRaises(ProtocolError):
                    await session.write_resource("snaptone", 51, "TEST", prepared.data)
                self.assertEqual(len([m for m in pedal.messages if m.operation == UPLOAD]), 1)
                self.assertEqual(session._sent, {})


if __name__ == "__main__":
    unittest.main()
