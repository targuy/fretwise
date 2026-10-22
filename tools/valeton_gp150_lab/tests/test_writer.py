"""Strict change requests and transactional file creation with synthetic data."""

import hashlib
import json
import struct
from pathlib import Path

import pytest

from valeton_gp150_lab import writer
from valeton_gp150_lab.prst import crc16_modbus


@pytest.fixture
def source_bytes(monkeypatch: pytest.MonkeyPatch) -> bytes:
    """Create a synthetic profile without embedding any vendor preset bytes."""
    data = bytearray(1128)
    for offset, value in (
        (0, 0x3011), (2, 1124), (4, 199), (8, 0x3010), (10, 1112), (12, 0x1500),
    ):
        struct.pack_into("<H", data, offset, value)
    for offset, size, tag in (
        (16, 16, 0xFFFF), (32, 84, 0x3020), (116, 832, 0x3030),
        (948, 16, 0x3050), (964, 116, 0x3060), (1080, 8, 0x3070), (1088, 40, 0x3080),
    ):
        struct.pack_into("<HH", data, offset, tag, size - 4)
    data[44:53] = b"SYNTHETI\0"
    data[500:510] = b"OPAQUEKEEP"
    for index in (4, 9, 11):
        struct.pack_into("<H", data, 132 + 68 * index, 1)
    struct.pack_into("<I", data, 408, 0x07000001)
    struct.pack_into("<I", data, 748, 0x0B00001F)
    struct.pack_into("<fff", data, 412, 50, 50, 50)
    struct.pack_into("<f", data, 756, 500)
    struct.pack_into("<I", data, 1092, 0xA10)
    data[14:16] = crc16_modbus(bytes(data[12:1124])).to_bytes(2, "big")
    source = bytes(data)
    profile = writer.TemplateProfile(
        name="unit_test_synthetic",
        masked_sha256=writer.masked_template_sha256(source),
        reference_sha256=hashlib.sha256(source).hexdigest(),
        catalog_sha256="0" * 64,
    )
    monkeypatch.setattr(writer, "SUPPORTED_PROFILES", (profile,))
    return source


@pytest.mark.parametrize("text", [
    '{"amp_gain":50,"amp_gain":51}',
    '{"amp_gain":NaN}', '{"amp_gain":Infinity}', '{"amp_gain":-Infinity}',
    '{"amp_gain":1e9999}', '{"amp_gain":null}', '{"amp_gain":{"value":73}}',
    '{"amp_enabled":1}', '{"name":[]}', '{"unknown":{}}', '[]', 'null', '{',
])
def test_changes_json_rejects_ambiguity_and_unsupported_types(text: str) -> None:
    """Malformed or ambiguous requests must fail before any output exists."""
    with pytest.raises(ValueError):
        writer.parse_changes_json(text)


def test_changes_json_is_bounded_and_normalizes_numeric_values() -> None:
    """Integral floats are equivalent requests; oversized JSON is refused."""
    assert writer.parse_changes_json(
        '{"amp_gain":73.0,"amp_enabled":false,"name":"LAB TEST"}'
    ) == {"amp_gain": 73, "amp_enabled": False, "name": "LAB TEST"}
    with pytest.raises(ValueError, match="16 KiB"):
        writer.parse_changes_json(" " * writer.MAX_CHANGES_BYTES + "{}")


def test_load_changes_accepts_utf8_bom_and_preserves_source(tmp_path: Path) -> None:
    """The JSON reader has no write side effect and accepts a standard UTF-8 BOM."""
    path = tmp_path / "changes.json"
    original = b'\xef\xbb\xbf{"amp_gain":73}'
    path.write_bytes(original)
    assert writer.load_changes(path) == {"amp_gain": 73}
    assert path.read_bytes() == original


def test_explicit_semantic_noop_keeps_every_byte(source_bytes: bytes) -> None:
    """Explicit current values do not normalize data or rewrite checksum bytes."""
    result = writer.patch_prst(source_bytes, {
        "name": "SYNTHETI", "amp_gain": 50.0, "amp_tone": 50,
        "delay_time_ms": 500, "amp_enabled": True,
    })
    assert result.data == source_bytes
    assert result.report["no_op"] is True
    assert result.report["applied_changes"] == []
    assert result.report["diff"] == {"changed_byte_count": 0, "changed_offsets": [], "spans": []}


def test_source_name_suffix_is_not_silently_discarded(source_bytes: bytes) -> None:
    """Unknown bytes behind an early NUL cannot be overwritten as assumed padding."""
    data = bytearray(source_bytes)
    data[44:53] = b"AB\0OPAQUE"
    data[14:16] = bytes(2)
    data[14:16] = crc16_modbus(bytes(data[12:1124])).to_bytes(2, "big")
    with pytest.raises(ValueError, match="zero-padded"):
        writer.patch_prst(bytes(data), {"name": "NEW NAME"})


@pytest.mark.parametrize("fail_at", [1, 2])
def test_failed_fsync_removes_only_this_writers_new_outputs(
    tmp_path: Path, source_bytes: bytes, monkeypatch: pytest.MonkeyPatch, fail_at: int,
) -> None:
    """Either payload failing durability must leave the original and foreign data intact."""
    source, output, report = [tmp_path / name for name in ("source.prst", "out.prst", "out.json")]
    foreign = tmp_path / "foreign.txt"
    source.write_bytes(source_bytes)
    foreign.write_bytes(b"keep")
    original_fsync = writer.os.fsync
    calls = 0

    def fail_sync(descriptor: int) -> None:
        nonlocal calls
        calls += 1
        if calls == fail_at:
            raise OSError("synthetic fsync failure")
        original_fsync(descriptor)

    monkeypatch.setattr(writer.os, "fsync", fail_sync)
    with pytest.raises(OSError, match="synthetic fsync"):
        writer.write_candidate(source, {"amp_gain": 73}, output, report_path=report)
    assert not output.exists()
    assert not report.exists()
    assert source.read_bytes() == source_bytes
    assert foreign.read_bytes() == b"keep"


@pytest.mark.parametrize("alias", ["source", "candidate"])
def test_report_alias_is_rejected_before_candidate_creation(
    tmp_path: Path, source_bytes: bytes, alias: str,
) -> None:
    """Candidate and report cannot alias each other or the source."""
    source, output = tmp_path / "source.prst", tmp_path / "out.prst"
    source.write_bytes(source_bytes)
    report = source if alias == "source" else output
    with pytest.raises(ValueError):
        writer.write_candidate(source, {"amp_gain": 73}, output, report_path=report)
    assert not output.exists()
    assert source.read_bytes() == source_bytes


def test_candidate_report_reproduces_hashes_and_exact_differences(
    tmp_path: Path, source_bytes: bytes,
) -> None:
    """A saved report must describe exactly the created file and original input."""
    source, output, report_path = [
        tmp_path / name for name in ("source.prst", "out.prst", "out.json")
    ]
    source.write_bytes(source_bytes)
    report = writer.write_candidate(source, {"amp_gain": 73}, output, report_path=report_path)
    actual = output.read_bytes()
    assert json.loads(report_path.read_text(encoding="utf-8")) == report
    assert report["output"] == {
        "path": str(output.resolve()), "size_bytes": 1128,
        "sha256": hashlib.sha256(actual).hexdigest(),
    }
    diff = report["diff"]
    assert isinstance(diff, dict)
    assert diff["changed_offsets"] == [
        i for i, (a, b) in enumerate(zip(source_bytes, actual, strict=True)) if a != b
    ]
    assert actual[500:510] == b"OPAQUEKEEP"
    assert source.read_bytes() == source_bytes
