"""Protocol regressions preventing stale readback and post-restore write replay."""

from __future__ import annotations

import unittest

from gp150_protocol import (UPLOAD, GP150Session, ProtocolError,
                            ProtocolTimeout, decode_frame, encode_control,
                            packetize)
from test_gp150_protocol import FakePedal, fixture


class DuplicatePedal(FakePedal):
    def __init__(self) -> None:
        super().__init__()
        self.saved_reply: list[bytes] = []
        self.duplicate_next = False

    def reply(self, message: bytes) -> None:
        current = packetize(message, self.sequence, from_host=False)
        if self.duplicate_next:
            self.duplicate_next = False
            for frame in self.saved_reply:
                self.incoming.put_nowait(frame)
        super().reply(message)
        self.saved_reply = current


class RecoveryProtocolTests(unittest.IsolatedAsyncioTestCase):
    async def test_delayed_same_slot_reply_is_acknowledged_but_not_new_readback(self) -> None:
        pedal = DuplicatePedal()
        session = GP150Session(pedal.send, pedal.recv, timeout=0.1)
        old = await session.read_preset(199)
        pedal.presets[199] = fixture(199, b"NEW")
        pedal.duplicate_next = True
        result = await session.read_preset(199)
        self.assertNotEqual(result, old)
        self.assertEqual(result, pedal.presets[199])
        self.assertEqual(session._assembly._messages, {})

    async def test_same_content_new_sequence_remains_a_valid_read(self) -> None:
        pedal = FakePedal()
        session = GP150Session(pedal.send, pedal.recv, timeout=0.1)
        first = await session.read_preset(199)
        second = await session.read_preset(199)
        self.assertEqual(first, second)
        self.assertEqual(len(session._completed), 2)

    async def test_failed_reply_ack_does_not_make_old_bytes_fresh_again(self) -> None:
        pedal = DuplicatePedal()
        reject_ack = True

        async def send(raw: bytes) -> None:
            nonlocal reject_ack
            frame = decode_frame(raw)
            if not frame.total and frame.control == 0 and reject_ack:
                reject_ack = False
                raise ProtocolError("ACK send failed")
            await pedal.send(raw)

        session = GP150Session(send, pedal.recv, timeout=0.1)
        with self.assertRaisesRegex(ProtocolError, "ACK send failed"):
            await session.read_preset(199)
        self.assertEqual(len(session._completed), 1)
        pedal.presets[199] = fixture(199, b"NEW")
        pedal.duplicate_next = True
        self.assertEqual(await session.read_preset(199), pedal.presets[199])
        self.assertEqual(session._sent, {})

    async def test_completed_cache_is_bounded_and_allows_legitimate_sequence_wrap(self) -> None:
        pedal = FakePedal()
        pedal.sequence = 125
        session = GP150Session(pedal.send, pedal.recv, timeout=0.1)
        for _ in range(140):
            self.assertEqual(await session.read_preset(199), pedal.presets[199])
        self.assertEqual(len(session._completed), 8)
        self.assertEqual(session._sent, {})

    async def test_recent_sequence_with_different_payload_is_rejected(self) -> None:
        pedal = FakePedal()
        session = GP150Session(pedal.send, pedal.recv, timeout=0.1)
        await session.read_preset(199)
        pedal.sequence = 40
        pedal.presets[199] = fixture(199, b"CONFLICT")
        with self.assertRaisesRegex(ProtocolError, "recently completed"):
            await session.read_preset(199)
        self.assertEqual(session._sent, {})

    async def test_lone_duplicate_tail_does_not_poison_future_reassembly(self) -> None:
        pedal = DuplicatePedal()
        session = GP150Session(pedal.send, pedal.recv, timeout=0.1)
        await session.read_preset(199)
        pedal.incoming.put_nowait(pedal.saved_reply[-1])
        self.assertEqual(await session.read_preset(199), pedal.presets[199])
        self.assertEqual(session._assembly._messages, {})

    async def test_old_upload_fragment_cannot_be_resent_after_restore(self) -> None:
        pedal = FakePedal()
        session = GP150Session(pedal.send, pedal.recv, timeout=0.1)
        original = await session.read_preset(199)
        await session.write_preset(199, fixture(199, b"RSTEST"))
        candidate_frames = [frame for frame in map(decode_frame, pedal.sent)
                            if frame.total and frame.offset == 0 and frame.data[4] == UPLOAD]
        self.assertEqual(len(candidate_frames), 1)
        sequence = candidate_frames[0].seq
        await session.write_preset(199, original)
        before = list(pedal.sent)
        # A valid resend control requesting offset zero of the retired upload.
        extra = b"\x01\0\0\0\x77\0\0\0"
        pedal.incoming.put_nowait(encode_control(3, 6, sequence, data=extra))
        with self.assertRaisesRegex(ProtocolError, "unknown transmitted"):
            await session.read_preset(199)
        transmitted = pedal.sent[len(before):]
        self.assertFalse(any(frame.total and frame.seq == sequence
                             for frame in map(decode_frame, transmitted)))
        self.assertEqual(pedal.presets[199], original)
        self.assertEqual(session._sent, {})

    async def test_active_exchange_still_honors_one_requested_fragment_resend(self) -> None:
        pedal = FakePedal()
        requested = False

        async def send(raw: bytes) -> None:
            nonlocal requested
            frame = decode_frame(raw)
            if frame.total and not requested:
                requested = True
                pedal.sent.append(raw)
                pedal.incoming.put_nowait(encode_control(3, 6, frame.seq,
                    data=b"\x01\0\0\0\x77\0\0\0"))
                return
            await pedal.send(raw)

        session = GP150Session(send, pedal.recv, timeout=0.1)
        self.assertEqual(await session.read_preset(199), pedal.presets[199])
        self.assertEqual(len([frame for frame in map(decode_frame, pedal.sent) if frame.total]), 2)
        self.assertEqual(session._sent, {})

    async def test_timeout_and_send_failure_retire_active_transmission(self) -> None:
        pedal = FakePedal()
        session = GP150Session(pedal.send, pedal.recv, timeout=0.01)
        pedal.drop_all = True
        with self.assertRaises(ProtocolTimeout):
            await session.read_preset(199)
        self.assertEqual(session._sent, {})
        async def failed_send(_data: bytes) -> None:
            raise ProtocolError("send failed")
        session.send = failed_send
        with self.assertRaisesRegex(ProtocolError, "send failed"):
            await session.read_preset(199)
        self.assertEqual(session._sent, {})


if __name__ == "__main__":
    unittest.main()
