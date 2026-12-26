"""Independent writer checks: synthetic adversarial data and optional native witnesses.

No proprietary bytes are embedded. Native comparisons use ignored capture_01 files
when available; neither these checks nor a matching CRC qualify device behavior.
"""

import hashlib
import json
import os
import struct
from pathlib import Path

import pytest

from valeton_gp150_lab import writer
from valeton_gp150_lab.writer import patch_prst, write_candidate


def _reference_crc(data: bytes) -> int:
    """Calculate MODBUS via reflected input and an MSB-first 0x8005 register."""
    register = 0xFFFF
    for octet in data:
        reflected = int(f"{octet:08b}"[::-1], 2)
        register ^= reflected << 8
        for _ in range(8):
            register = ((register << 1) ^ (0x8005 if register & 0x8000 else 0)) & 0xFFFF
    return int(f"{register:016b}"[::-1], 2)


def _seal(data: bytearray) -> bytes:
    """Set integrity independently of the production parser and writer."""
    payload = bytes(data[12:14]) + b"\0\0" + bytes(data[16:1124])
    data[14:16] = _reference_crc(payload).to_bytes(2, "big")
    return bytes(data)


@pytest.fixture
def synthetic(monkeypatch: pytest.MonkeyPatch) -> bytes:
    """Build a documented structural profile with distinctive opaque bytes."""
    data = bytearray((index * 37 + 11) % 256 for index in range(1128))
    for offset, value in (
        (0, 0x3011), (2, 1124), (4, 199), (6, 0),
        (8, 0x3010), (10, 1112), (12, 0x1500),
    ):
        struct.pack_into("<H", data, offset, value)
    for offset, size, tag in (
        (16, 16, 0xFFFF), (32, 84, 0x3020), (116, 832, 0x3030),
        (948, 16, 0x3050), (964, 116, 0x3060), (1080, 8, 0x3070),
        (1088, 40, 0x3080),
    ):
        struct.pack_into("<HH", data, offset, tag, size - 4)
    data[44:53] = b"QAABCDEF\0"
    data[120:132] = bytes((5, 0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11))
    for index in range(12):
        struct.pack_into("<I", data, 132 + 68 * index, int(index in (4, 9, 11)))
    struct.pack_into("<I", data, 408, 0x07000001)
    struct.pack_into("<I", data, 748, 0x0B00001F)
    for offset, value in ((412, 50), (416, 50), (420, 50), (756, 500), (776, 0)):
        struct.pack_into("<f", data, offset, value)
    struct.pack_into("<I", data, 1092, 0xA10)
    data[-4:] = bytes(4)
    sealed = _seal(data)
    profile = writer.TemplateProfile(
        name="qa_synthetic_only",
        masked_sha256=writer.masked_template_sha256(sealed),
        reference_sha256=hashlib.sha256(sealed).hexdigest(),
        catalog_sha256="0" * 64,
    )
    monkeypatch.setattr(writer, "SUPPORTED_PROFILES", (profile,))
    return sealed


def test_qa_crc_reference_matches_known_vectors() -> None:
    assert _reference_crc(b"123456789") == 0x4B37
    assert _reference_crc(b"") == 0xFFFF


def test_writer_preserves_opaque_bytes_and_updates_exact_dependencies(synthetic: bytes) -> None:
    result = patch_prst(synthetic, {
        "name": "QALABXYZ", "amp_gain": 73, "amp_tone": 51,
        "delay_time_ms": 256, "amp_enabled": False,
    })
    allowed = {14, 15, *range(44, 53), *range(404, 406), *range(412, 420),
               *range(756, 760), *range(1092, 1096)}
    changed = {index for index, pair in enumerate(zip(synthetic, result.data, strict=True))
               if pair[0] != pair[1]}
    assert changed <= allowed
    assert result.data[44:53] == b"QALABXYZ\0"
    assert struct.unpack_from("<fff", result.data, 412) == (73.0, 51.0, 50.0)
    assert struct.unpack_from("<f", result.data, 756)[0] == 256.0
    assert result.data[404:408] == bytes(4)
    assert struct.unpack_from("<I", result.data, 1092)[0] == 0xA00
    assert int.from_bytes(result.data[14:16], "big") == _reference_crc(
        result.data[12:14] + b"\0\0" + result.data[16:1124]
    )


def test_writer_noop_and_reversible_changes_are_byte_exact(synthetic: bytes) -> None:
    assert patch_prst(synthetic, {}).data == synthetic
    patched = patch_prst(synthetic, {"amp_gain": 73, "amp_enabled": False}).data
    assert patch_prst(patched, {"amp_gain": 50, "amp_enabled": True}).data == synthetic


def test_template_fingerprint_masks_only_documented_bytes(synthetic: bytes) -> None:
    normalized = bytearray(synthetic)
    for start, end in ((14, 16), (44, 53), (404, 406), (412, 420), (756, 760)):
        normalized[start:end] = bytes(end - start)
    normalized[1092] &= 0xEF
    assert writer.masked_template_sha256(synthetic) == hashlib.sha256(normalized).hexdigest()


@pytest.mark.parametrize(("field", "value"), [
    ("amp_gain", True), ("amp_gain", -1), ("amp_gain", 101), ("amp_gain", 0.5),
    ("amp_gain", float("nan")), ("amp_gain", float("inf")), ("amp_gain", "73"),
    ("amp_tone", False), ("amp_tone", -1), ("amp_tone", 101),
    ("delay_time_ms", 19), ("delay_time_ms", 4001), ("delay_time_ms", 255.5),
    ("delay_time_ms", True), ("amp_enabled", 0), ("amp_enabled", "false"),
    ("name", ""), ("name", "123456789"), ("name", "A\0B"),
    ("name", "A\nB"), ("name", "café"), ("name", 123),
    ("slot", 0), ("amp_volume", 51),
])
def test_writer_rejects_unsupported_requests(
    synthetic: bytes, field: str, value: object,
) -> None:
    with pytest.raises(ValueError):
        patch_prst(synthetic, {field: value})


@pytest.mark.parametrize(("offset", "replacement"), [
    (0, b"\x10\x30"), (4, b"\xc8\0"), (6, b"\x01\0"),
    (10, b"\x5c\x04"), (12, b"\0\x18"), (118, b"\xff\xff"),
    (132, b"\x02\0"), (406, b"\x01\0"), (1092, b"\x00\x0a\0\0"),
    (1124, b"\x01"),
])
def test_valid_crc_does_not_authorize_bad_source_profile(
    synthetic: bytes, offset: int, replacement: bytes,
) -> None:
    source = bytearray(synthetic)
    source[offset:offset + len(replacement)] = replacement
    with pytest.raises(ValueError):
        patch_prst(_seal(source), {"amp_gain": 73})


@pytest.mark.parametrize("offset", [14, 44, 412, 1123])
def test_writer_never_repairs_a_bad_source_checksum(synthetic: bytes, offset: int) -> None:
    source = bytearray(synthetic)
    source[offset] ^= 1
    with pytest.raises(ValueError):
        patch_prst(bytes(source), {"amp_gain": 73})


@pytest.mark.parametrize("size", [0, 16, 1127, 1129])
def test_writer_refuses_truncation_or_extra_bytes(synthetic: bytes, size: int) -> None:
    source = (synthetic + b"x")[:size]
    with pytest.raises(ValueError):
        patch_prst(source, {"amp_gain": 73})


@pytest.mark.parametrize("name", [b"123456789", b"\xffABCDEF\0\0", b"AB\nCDEF\0\0"])
def test_writer_refuses_unqualified_existing_name(synthetic: bytes, name: bytes) -> None:
    source = bytearray(synthetic)
    source[44:53] = name
    with pytest.raises(ValueError):
        patch_prst(_seal(source), {"name": "QALABXYZ"})


@pytest.mark.parametrize(("offset", "changes"), [
    (408, {"amp_gain": 73}), (408, {"amp_tone": 51}),
    (408, {"amp_enabled": False}), (748, {"delay_time_ms": 256}),
])
def test_writer_never_applies_a_parameter_to_another_model(
    synthetic: bytes, offset: int, changes: dict[str, object],
) -> None:
    source = bytearray(synthetic)
    struct.pack_into("<I", source, offset, 0x06000003)
    with pytest.raises(ValueError):
        patch_prst(_seal(source), changes)


def test_writer_refuses_milliseconds_when_delay_sync_is_enabled(synthetic: bytes) -> None:
    source = bytearray(synthetic)
    struct.pack_into("<f", source, 776, 1)
    with pytest.raises(ValueError):
        patch_prst(_seal(source), {"delay_time_ms": 256})


@pytest.mark.parametrize("offset", [20, 76, 120, 400, 500, 770, 888, 1093])
def test_writer_refuses_unknown_template_changes_despite_valid_crc(
    synthetic: bytes, offset: int,
) -> None:
    source = bytearray(synthetic)
    source[offset] ^= 1
    with pytest.raises(ValueError):
        patch_prst(_seal(source), {"amp_gain": 73})


@pytest.mark.parametrize(("offset", "value"), [
    (412, float("nan")), (412, -1), (412, 101), (412, 50.5),
    (416, float("inf")), (756, 19), (756, 4001), (756, 255.5),
])
def test_writer_refuses_invalid_existing_exposed_values(
    synthetic: bytes, offset: int, value: float,
) -> None:
    source = bytearray(synthetic)
    struct.pack_into("<f", source, offset, value)
    with pytest.raises(ValueError):
        patch_prst(_seal(source), {"name": "QALABXYZ"})


@pytest.mark.parametrize("change", [{"amp_gain": 73}, {"name": "QALABXYZ"}])
def test_candidate_write_preserves_source_and_uses_fresh_paths(
    tmp_path: Path, synthetic: bytes, change: dict[str, object],
) -> None:
    source, output, report = (tmp_path / name for name in ("source.prst", "new.prst", "new.json"))
    source.write_bytes(synthetic)
    before = source.stat().st_mtime_ns
    result = write_candidate(source, change, output, report_path=report)
    assert source.read_bytes() == synthetic
    assert source.stat().st_mtime_ns == before
    assert output.read_bytes() == patch_prst(synthetic, change).data
    assert json.loads(report.read_text(encoding="utf-8")) == result


@pytest.mark.parametrize("occupied", ["source", "existing-output", "hardlink", "report"])
def test_writer_refuses_clobber_without_leaving_partial_output(
    tmp_path: Path, synthetic: bytes, occupied: str,
) -> None:
    source, output, report = (tmp_path / name for name in ("source.prst", "new.prst", "new.json"))
    source.write_bytes(synthetic)
    if occupied == "source":
        output = source
    elif occupied == "existing-output":
        output.write_bytes(b"existing artifact")
    elif occupied == "hardlink":
        os.link(source, output)
    else:
        report.write_bytes(b"existing report")
    before = {path.name: path.read_bytes() for path in tmp_path.iterdir()}
    with pytest.raises((ValueError, OSError)):
        write_candidate(source, {"amp_gain": 73}, output, report_path=report)
    assert {path.name: path.read_bytes() for path in tmp_path.iterdir()} == before


@pytest.mark.parametrize("changed_read", [2, 3])
def test_source_change_before_or_after_write_aborts_without_candidate(
    tmp_path: Path, synthetic: bytes, monkeypatch: pytest.MonkeyPatch, changed_read: int,
) -> None:
    source, output, report = (tmp_path / name for name in ("source.prst", "new.prst", "new.json"))
    source.write_bytes(synthetic)
    original_reader = writer.read_bounded
    source_reads = 0

    def raced_read(path: Path, limit: int = 1128) -> bytes:
        nonlocal source_reads
        observed = original_reader(path, limit=limit)
        if path.resolve() == source.resolve():
            source_reads += 1
            if source_reads == changed_read:
                return observed[:-1] + bytes((observed[-1] ^ 1,))
        return observed

    monkeypatch.setattr(writer, "read_bounded", raced_read)
    with pytest.raises(ValueError, match="Source changed"):
        write_candidate(source, {"amp_gain": 73}, output, report_path=report)
    assert source.read_bytes() == synthetic
    assert not output.exists()
    assert not report.exists()


def test_report_created_after_preflight_survives_and_candidate_is_removed(
    tmp_path: Path, synthetic: bytes, monkeypatch: pytest.MonkeyPatch,
) -> None:
    source, output, report = (tmp_path / name for name in ("source.prst", "new.prst", "new.json"))
    source.write_bytes(synthetic)
    original_fresh_path = writer._fresh_path

    def raced_fresh_path(path: Path, original: Path) -> Path:
        checked = original_fresh_path(path, original)
        if path == report:
            path.write_bytes(b"unrelated concurrent report")
        return checked

    monkeypatch.setattr(writer, "_fresh_path", raced_fresh_path)
    with pytest.raises(FileExistsError):
        write_candidate(source, {"amp_gain": 73}, output, report_path=report)
    assert source.read_bytes() == synthetic
    assert not output.exists()
    assert report.read_bytes() == b"unrelated concurrent report"


@pytest.mark.parametrize(("capture", "changes"), [
    ("04_name_BAAA", {"name": "LABXbAAA"}),
    ("05_name_ABAA", {"name": "LABXAbAA"}),
    ("06_gain_000", {"amp_gain": 0}), ("07_gain_001", {"amp_gain": 1}),
    ("08_gain_049", {"amp_gain": 49}), ("09_gain_051", {"amp_gain": 51}),
    ("10_gain_100", {"amp_gain": 100}), ("11_tone_051", {"amp_tone": 51}),
    ("12_amp_disabled", {"amp_enabled": False}),
    ("13_delay_0255", {"delay_time_ms": 255}),
    ("14_delay_0256", {"delay_time_ms": 256}),
    ("15_name_short", {"name": "LABXAAA"}),
    ("16_validation_gain_073", {"amp_gain": 73}),
])
def test_native_capture_reproduction_is_exact_when_private_corpus_exists(
    capture: str, changes: dict[str, object],
) -> None:
    root = Path(__file__).resolve().parents[1] / "samples/capture_01/native"
    base = root / "01_base/200-LABXAAAA.prst"
    if not base.exists():
        pytest.skip("Private native capture_01 is not present; synthetic checks remain active")
    original = base.read_bytes()
    assert hashlib.sha256(original).hexdigest() == (
        "5e2a1d108a579f92e02fd61ed6f4f0957992c3a709a2b01a920b80702bf67744"
    )
    assert writer.masked_template_sha256(original) == (
        "02e453412214ed1b5af6bfabbad9b71210d444ef6d1ef9b922424196de96ef3d"
    )
    witnesses = list((root / capture).glob("*.prst"))
    assert len(witnesses) == 1
    witness = witnesses[0].read_bytes()
    assert patch_prst(original, changes).data == witness
    assert base.read_bytes() == original
    assert witnesses[0].read_bytes() == witness
