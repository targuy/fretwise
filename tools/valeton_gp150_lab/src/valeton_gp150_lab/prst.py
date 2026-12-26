"""Read-only validation of the 1128-byte GP-150 native capture profile.

This profile describes capture_01, not every Valeton format or firmware. Passing
these checks does not establish editor acceptance, hardware persistence or audio.
"""

from dataclasses import dataclass
from pathlib import Path

from .files import identity, read_bounded

PRST_SIZE = 1128


@dataclass(frozen=True)
class _Block:
    """A measured block boundary with a statically inferred descriptive name."""

    name: str
    offset: int
    size: int
    tag: int


_BLOCKS = (
    _Block("definition", 16, 16, 0xFFFF),
    _Block("info", 32, 84, 0x3020),
    _Block("effects", 116, 832, 0x3030),
    _Block("quick_knob", 948, 16, 0x3050),
    _Block("expression", 964, 116, 0x3060),
    _Block("preset_change", 1080, 8, 0x3070),
    _Block("footswitch", 1088, 40, 0x3080),
)


@dataclass(frozen=True)
class _Check:
    """A reported comparison, with offsets relative to the original file."""

    name: str
    offset: int | None
    expected: str
    observed: int
    passed: bool

    def as_report(self) -> dict[str, object]:
        """Return primitive JSON values without losing the failed observation."""
        return {
            "name": self.name,
            "offset": self.offset,
            "expected": self.expected,
            "observed": self.observed,
            "passed": self.passed,
        }


def crc16_modbus(data: bytes) -> int:
    """Calculate reflected CRC-16/MODBUS with initial 0xffff and no final XOR.

    Args:
        data: Exact byte sequence covered by the CRC.

    Returns:
        The unsigned 16-bit CRC value, before any storage byte-order conversion.
    """
    value = 0xFFFF
    for octet in data:
        value ^= octet
        for _ in range(8):
            value = (value >> 1) ^ 0xA001 if value & 1 else value >> 1
    return value


def patch_identity(data: bytes, *, slot: int, name: str) -> bytes:
    """Return PRST bytes with 0-based bank slot and display name replaced.

    Slot is the GP-150 header value (0..199); UI labels can present it as
    1..200.  Name occupies measured 16-byte info field and is ASCII only.
    CRC is recomputed after both edits.  Input must already be a valid native
    capture profile, so unknown payload bytes remain untouched.
    """
    if validate_prst(data)["valid"] is not True:
        raise ValueError("Identity patch requires a valid native PRST and CRC")
    if isinstance(slot, bool) or not isinstance(slot, int) or not 0 <= slot <= 199:
        raise ValueError("slot must be an integer between 0 and 199")
    if not isinstance(name, str) or not 1 <= len(name) <= 16:
        raise ValueError("name must contain 1..16 printable ASCII characters")
    if not name.strip() or any(not 32 <= ord(char) <= 126 for char in name):
        raise ValueError("name must contain 1..16 printable ASCII characters")
    result = bytearray(data)
    result[4:6] = slot.to_bytes(2, "little")
    result[44:60] = name.encode("ascii").ljust(16, b"\0")
    covered = bytearray(result[12:1124])
    covered[2:4] = b"\0\0"
    result[14:16] = crc16_modbus(bytes(covered)).to_bytes(2, "big")
    if validate_prst(bytes(result))["valid"] is not True:
        raise ValueError("Identity patch failed native validation")
    return bytes(result)


def validate_prst(data: bytes) -> dict[str, object]:
    """Check measured native structure and integrity, preserving every input byte.

    Args:
        data: Input bytes; files larger than the supported profile are rejected.

    Returns:
        JSON-compatible observations, check results and complete original hex.
        ``valid`` concerns this measured profile only, not semantic compatibility.

    Raises:
        ValueError: Input exceeds the supported 1128-byte profile.
    """
    if len(data) > PRST_SIZE:
        raise ValueError(f"PRST input exceeds the supported {PRST_SIZE}-byte profile")
    checks = [_Check("size", None, str(PRST_SIZE), len(data), len(data) == PRST_SIZE)]
    report: dict[str, object] = {
        "profile": "gp150_native_1128_capture_01",
        "valid": False,
        "size_bytes": len(data),
        "raw_hex": data.hex(),
        "header": None,
        "blocks": [],
        "checksum": None,
        "warnings": [],
        "limitations": [
            "Only measured structure and CRC are checked; payload fields remain undecoded.",
            "Editor acceptance, hardware persistence and audio are not validated.",
            "The CRC excludes bytes 0..11 and 1124..1127.",
            "All input bytes, including unknown fields, are preserved in raw_hex.",
        ],
    }
    if len(data) != PRST_SIZE:
        report["checks"] = [check.as_report() for check in checks]
        return report

    fields = (
        ("outer_tag", 0, 0x3011),
        ("outer_length", 2, 1124),
        ("inner_tag", 8, 0x3010),
        ("inner_length", 10, 1112),
        ("product", 12, 0x1500),
    )
    header: dict[str, object] = {}
    for name, offset, expected in fields:
        observed = int.from_bytes(data[offset : offset + 2], "little")
        header[name] = observed
        checks.append(_Check(name, offset, str(expected), observed, observed == expected))
    slot = int.from_bytes(data[4:6], "little")
    header["slot_zero_based"] = slot
    unknown_word = int.from_bytes(data[6:8], "little")
    header["unknown_word_at_6"] = unknown_word
    checks.append(_Check("slot", 4, "0..199 inclusive", slot, 0 <= slot <= 199))
    checks.append(
        _Check("observed_zero_at_6", 6, "0 in capture_01", unknown_word, unknown_word == 0)
    )
    report["header"] = header

    blocks: list[dict[str, object]] = []
    for block in _BLOCKS:
        tag = int.from_bytes(data[block.offset : block.offset + 2], "little")
        length = int.from_bytes(data[block.offset + 2 : block.offset + 4], "little")
        checks.extend(
            [
                _Check(f"{block.name}_tag", block.offset, str(block.tag), tag, tag == block.tag),
                _Check(
                    f"{block.name}_length",
                    block.offset + 2,
                    str(block.size - 4),
                    length,
                    length == block.size - 4,
                ),
            ]
        )
        blocks.append(
            {
                "name_inferred_from_static_analysis": block.name,
                "offset": block.offset,
                "size_bytes": block.size,
                "tag": tag,
                "declared_length": length,
                "payload_hex": data[block.offset + 4 : block.offset + block.size].hex(),
            }
        )
    report["blocks"] = blocks

    # Fixed measured boundaries: never use untrusted length fields to select the CRC range.
    covered = bytearray(data[12:1124])
    covered[2:4] = b"\x00\x00"
    calculated = crc16_modbus(bytes(covered))
    stored = int.from_bytes(data[14:16], "big")
    checks.append(_Check("checksum", 14, str(calculated), stored, stored == calculated))
    report["checksum"] = {
        "algorithm": "CRC-16/MODBUS",
        "initial_value": 0xFFFF,
        "reflected_polynomial": 0xA001,
        "final_xor": 0,
        "start": 12,
        "end_exclusive": 1124,
        "zeroed_absolute_offsets": [14, 15],
        "storage_byte_order": "big",
        "stored": stored,
        "calculated": calculated,
        "valid": stored == calculated,
    }
    warnings: list[str] = []
    tail = int.from_bytes(data[1124:], "little")
    checks.append(_Check("observed_zero_tail", 1124, "0 in capture_01", tail, tail == 0))
    if data[6:8] != b"\x00\x00":
        warnings.append("Unknown word at offset 6 differs from capture_01; outside CRC coverage.")
    if data[1124:] != bytes(4):
        warnings.append("Last four bytes differ from capture_01; outside CRC coverage.")
    report["warnings"] = warnings
    report["checks"] = [check.as_report() for check in checks]
    report["valid"] = all(check.passed for check in checks)
    return report


def inspect_prst(path: Path) -> dict[str, object]:
    """Read one bounded file and attach the identity of the exact bytes analyzed.

    Args:
        path: Original PRST file, opened only for reading.

    Returns:
        Validation observations with absolute source path, size and SHA256.

    Raises:
        OSError: The input cannot be read.
        ValueError: Input is not a regular file, exceeds the limit or changes size.
    """
    data = read_bounded(path, limit=PRST_SIZE)
    report = validate_prst(data)
    report["source"] = identity(path, data)
    return report
