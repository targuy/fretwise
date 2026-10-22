"""Synthetic PRST boundary, integrity and read-only regression tests."""

import json
from pathlib import Path

import pytest

from valeton_gp150_lab.cli import main
from valeton_gp150_lab.prst import crc16_modbus, inspect_prst, patch_identity, validate_prst


def _synthetic_prst() -> bytes:
    """Construct deterministic test bytes, never copied from a native preset."""
    data = bytearray((i * 17 + 3) % 256 for i in range(1128))
    for offset, value in [
        (0, 0x3011), (2, 1124), (4, 0), (6, 0),
        (8, 0x3010), (10, 1112), (12, 0x1500),
    ]:
        data[offset : offset + 2] = value.to_bytes(2, "little")
    for offset, size, tag in [
        (16, 16, 0xFFFF), (32, 84, 0x3020), (116, 832, 0x3030),
        (948, 16, 0x3050), (964, 116, 0x3060), (1080, 8, 0x3070),
        (1088, 40, 0x3080),
    ]:
        data[offset : offset + 2] = tag.to_bytes(2, "little")
        data[offset + 2 : offset + 4] = (size - 4).to_bytes(2, "little")
    data[-4:] = bytes(4)
    # Independently calculated with MSB-first polynomial 0x8005 and bit reflection.
    # This fixed expectation prevents the production CRC from blessing its own fixture.
    data[14:16] = b"\x58\xfe"
    return bytes(data)


def _failed_checks(report: dict[str, object]) -> set[str]:
    checks = report["checks"]
    assert isinstance(checks, list)
    return {str(check["name"]) for check in checks if not check["passed"]}


def test_crc16_modbus_matches_standard_check_vector() -> None:
    assert crc16_modbus(b"123456789") == 0x4B37
    assert crc16_modbus(b"") == 0xFFFF


def test_valid_synthetic_profile_preserves_all_unknown_bytes(tmp_path: Path) -> None:
    source = tmp_path / "synthetic.prst"
    original = _synthetic_prst()
    source.write_bytes(original)
    before = source.stat()
    report = inspect_prst(source)
    after = source.stat()
    assert report["valid"] is True
    assert _failed_checks(report) == set()
    assert report["warnings"] == []
    assert bytes.fromhex(str(report["raw_hex"])) == original
    assert source.read_bytes() == original
    assert (before.st_mtime_ns, before.st_size) == (after.st_mtime_ns, after.st_size)


@pytest.mark.parametrize("size", [0, 1, 8, 15, 16, 1127])
def test_truncation_returns_failed_size_without_decoding(size: int) -> None:
    original = _synthetic_prst()[:size]
    report = validate_prst(original)
    assert report["valid"] is False
    assert report["checksum"] is None
    assert report["header"] is None
    assert _failed_checks(report) == {"size"}
    assert bytes.fromhex(str(report["raw_hex"])) == original


def test_excess_bytes_are_rejected_before_file_read(tmp_path: Path) -> None:
    source = tmp_path / "oversized.prst"
    source.write_bytes(_synthetic_prst() + b"x")
    with pytest.raises(ValueError, match="exceeds"):
        inspect_prst(source)
    with pytest.raises(ValueError, match="exceeds"):
        validate_prst(_synthetic_prst() + b"x")


@pytest.mark.parametrize(
    ("offset", "value", "check"),
    [
        (0, 0x3010, "outer_tag"),
        (2, 1128, "outer_length"),
        (4, 200, "slot"),
        (4, 65535, "slot"),
        (8, 0x3011, "inner_tag"),
        (10, 1116, "inner_length"),
        (10, 65535, "inner_length"),
        (12, 0x1800, "product"),
        (16, 0, "definition_tag"),
        (34, 84, "info_length"),
        (118, 65535, "effects_length"),
        (1090, 40, "footswitch_length"),
    ],
)
def test_headers_ranges_and_lengths_fail_explicit_checks(
    offset: int, value: int, check: str
) -> None:
    data = bytearray(_synthetic_prst())
    data[offset : offset + 2] = value.to_bytes(2, "little")
    report = validate_prst(bytes(data))
    assert report["valid"] is False
    assert check in _failed_checks(report)


@pytest.mark.parametrize("offset", [14, 15, 44, 947, 1123])
def test_checksum_detects_stored_crc_and_covered_payload_corruption(offset: int) -> None:
    data = bytearray(_synthetic_prst())
    data[offset] ^= 1
    report = validate_prst(bytes(data))
    assert report["valid"] is False
    assert "checksum" in _failed_checks(report)


def test_checksum_storage_is_big_endian() -> None:
    data = bytearray(_synthetic_prst())
    data[14:16] = data[14:16][::-1]
    assert _failed_checks(validate_prst(bytes(data))) == {"checksum"}


def test_valid_last_slot_does_not_change_crc() -> None:
    data = bytearray(_synthetic_prst())
    data[4:6] = (199).to_bytes(2, "little")
    assert validate_prst(bytes(data))["valid"] is True


@pytest.mark.parametrize("offset", [6, 7, 1124, 1127])
def test_unknown_bytes_outside_crc_are_preserved_and_warned(offset: int) -> None:
    data = bytearray(_synthetic_prst())
    data[offset] = 0xFE
    report = validate_prst(bytes(data))
    assert report["valid"] is False  # Outside the captured profile despite a matching CRC.
    checksum = report["checksum"]
    assert isinstance(checksum, dict)
    assert checksum["valid"] is True
    assert report["warnings"]
    assert bytes.fromhex(str(report["raw_hex"])) == bytes(data)


def test_cli_reports_invalid_profile_and_nonzero_exit_without_modifying_input(
    tmp_path: Path,
) -> None:
    source, output = tmp_path / "invalid.prst", tmp_path / "report.json"
    data = bytearray(_synthetic_prst())
    data[44] ^= 1
    source.write_bytes(data)
    assert main(["prst", str(source), "--output", str(output)]) == 1
    assert json.loads(output.read_text(encoding="utf-8"))["valid"] is False
    assert source.read_bytes() == bytes(data)


def test_cli_refuses_to_replace_source_or_existing_report(tmp_path: Path) -> None:
    source, output = tmp_path / "valid.prst", tmp_path / "report.json"
    original = _synthetic_prst()
    source.write_bytes(original)
    assert main(["prst", str(source), "--output", str(output)]) == 0
    original_report = output.read_bytes()
    assert main(["prst", str(source), "--output", str(output)]) == 2
    assert output.read_bytes() == original_report
    assert main(["prst", str(source), "--output", str(source)]) == 2
    assert source.read_bytes() == original


def test_patch_identity_changes_slot_name_and_recomputes_crc() -> None:
    source = _synthetic_prst()
    patched = patch_identity(source, slot=199, name="AI RIG FINAL")
    assert int.from_bytes(patched[4:6], "little") == 199
    assert patched[44:60].split(b"\0", 1)[0] == b"AI RIG FINAL"
    assert patched[14:16] != source[14:16]
    assert validate_prst(patched)["valid"] is True


@pytest.mark.parametrize("slot", [-1, 200, True])
def test_patch_identity_rejects_invalid_slot(slot: object) -> None:
    with pytest.raises(ValueError, match="slot"):
        patch_identity(_synthetic_prst(), slot=slot, name="RIG")  # type: ignore[arg-type]


@pytest.mark.parametrize("name", ["", "12345678901234567", "bad\nname"])
def test_patch_identity_rejects_invalid_name(name: str) -> None:
    with pytest.raises(ValueError, match="name"):
        patch_identity(_synthetic_prst(), slot=0, name=name)
