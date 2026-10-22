"""Conservative offline candidates derived from one demonstrated native template.

No device or editor access is performed. Unknown bytes are immutable, and a
masked template fingerprint prevents extrapolation to arbitrary PRST layouts.
"""

import hashlib
import json
import logging
import math
import os
import struct
from collections.abc import Mapping
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, cast

from .files import identity, read_bounded
from .prst import PRST_SIZE, crc16_modbus, validate_prst

_LOGGER = logging.getLogger(__name__)
MAX_CHANGES_BYTES = 16 * 1024
_NAME_START, _NAME_END = 44, 53
_AMP_ID = 0x07000001
_DELAY_ID = 0x0B00001F
_AMP_BIT = 1 << 4
_MASK_OFFSET = 1092
_MUTABLE_RANGES = ((14, 16), (44, 53), (404, 406), (412, 420), (756, 760))
_NUMERIC_FIELDS = {
    "amp_gain": (412, 0, 100),
    "amp_tone": (416, 0, 100),
    "delay_time_ms": (756, 20, 4000),
}
_ALLOWED_FIELDS = frozenset({"name", "amp_enabled", *_NUMERIC_FIELDS})


class WriterError(ValueError):
    """A source or requested change falls outside the qualified candidate profile."""


@dataclass(frozen=True)
class TemplateProfile:
    """Provenance of an explicitly supported native template family.

    The masked fingerprint covers every bit except the documented mutable fields.
    Future templates require their own evidence and an additional named profile.
    """

    name: str
    masked_sha256: str
    reference_sha256: str
    catalog_sha256: str


SUPPORTED_PROFILES = (
    TemplateProfile(
        name="gp150_capture01_lab_v1",
        masked_sha256="02e453412214ed1b5af6bfabbad9b71210d444ef6d1ef9b922424196de96ef3d",
        reference_sha256="5e2a1d108a579f92e02fd61ed6f4f0957992c3a709a2b01a920b80702bf67744",
        catalog_sha256="a9336803a8ec9739e7f009a854d98fcd6a6645e0c1158368a0ac06617d0d0536",
    ),
)


@dataclass(frozen=True)
class PatchResult:
    """Candidate bytes and a JSON-compatible account of their exact derivation."""

    data: bytes
    report: dict[str, object]


def masked_template_sha256(data: bytes) -> str:
    """Fingerprint immutable bytes and bits of a supported-size template.

    Args:
        data: Exactly 1128 input bytes; this function alone does not validate them.

    Returns:
        SHA256 after neutralizing only the declared mutable fields.

    Raises:
        WriterError: Input length is unsupported.
    """
    if len(data) != PRST_SIZE:
        raise WriterError("Template fingerprint requires exactly 1128 bytes")
    masked = bytearray(data)
    for start, end in _MUTABLE_RANGES:
        masked[start:end] = bytes(end - start)
    mask = int.from_bytes(masked[_MASK_OFFSET : _MASK_OFFSET + 4], "little")
    masked[_MASK_OFFSET : _MASK_OFFSET + 4] = (mask & ~_AMP_BIT).to_bytes(4, "little")
    return hashlib.sha256(masked).hexdigest()


def _number(value: object, name: str, minimum: int, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise WriterError(f"{name} must be a finite number, not a boolean or string")
    # Compare integer bounds before conversion: very large JSON integers must not overflow float().
    if not minimum <= value <= maximum:
        raise WriterError(f"{name} must lie in [{minimum}, {maximum}]")
    if isinstance(value, float) and (not math.isfinite(value) or not value.is_integer()):
        raise WriterError(f"{name} must be finite and follow the catalog step of 1")
    return int(value)


def _name(value: object) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= 8:
        raise WriterError("name must contain 1 to 8 printable ASCII characters")
    if not value.strip() or any(not 0x20 <= ord(character) <= 0x7E for character in value):
        raise WriterError("name must contain printable ASCII and cannot be blank")
    return value


def _normalize_changes(changes: Mapping[str, object]) -> dict[str, object]:
    if not isinstance(changes, Mapping):
        raise WriterError("Changes must be a JSON object")
    normalized: dict[str, object] = {}
    for key, value in changes.items():
        if key not in _ALLOWED_FIELDS:
            raise WriterError(f"Unsupported change field: {key!r}")
        if key in _NUMERIC_FIELDS:
            _, minimum, maximum = _NUMERIC_FIELDS[key]
            normalized[key] = _number(value, key, minimum, maximum)
        elif key == "name":
            normalized[key] = _name(value)
        else:
            if type(value) is not bool:
                raise WriterError("amp_enabled must be a JSON boolean")
            normalized[key] = value
    return normalized


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise WriterError(f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result


def _reject_constant(value: str) -> object:
    raise WriterError(f"Non-finite JSON constant: {value}")


def parse_changes_json(text: str) -> dict[str, object]:
    """Decode a bounded, flat JSON change request without coercion or duplicate keys.

    Args:
        text: JSON object using only the five supported change keys.

    Returns:
        Validated changes, with numeric fields normalized to integral values.

    Raises:
        WriterError: JSON syntax, type, size, uniqueness or field validation fails.
    """
    try:
        if len(text.encode("utf-8")) > MAX_CHANGES_BYTES:
            raise WriterError("Changes JSON exceeds 16 KiB")
        parsed: object = json.loads(
            text, object_pairs_hook=_unique_object, parse_constant=_reject_constant
        )
        if not isinstance(parsed, dict):
            raise WriterError("Changes JSON must be an object")
        return _normalize_changes(cast(dict[str, object], parsed))
    except (ValueError, RecursionError) as error:
        if isinstance(error, WriterError):
            raise
        raise WriterError(f"Invalid changes JSON: {error}") from error


def load_changes(path: Path) -> dict[str, object]:
    """Read a UTF-8 JSON request of at most 16 KiB without changing the file.

    Args:
        path: Change-request file; UTF-8 BOM is accepted.

    Returns:
        Strictly validated changes.
    """
    return parse_changes_json(read_bounded(path, limit=MAX_CHANGES_BYTES).decode("utf-8-sig"))


def _source_fields(data: bytes) -> tuple[TemplateProfile, dict[str, object]]:
    validation = validate_prst(data)
    if validation["valid"] is not True:
        raise WriterError("Source does not pass the native structure and CRC checks; no repair")
    if int.from_bytes(data[408:412], "little") != _AMP_ID:
        raise WriterError("Source AMP must be the captured Tweedy model (0x07000001)")
    if int.from_bytes(data[748:752], "little") != _DELAY_ID:
        raise WriterError("Source DLY must be the captured Digital Delay S model (0x0B00001F)")
    # Time is expressed in milliseconds only for the captured Sync OFF setting.
    if struct.unpack_from("<f", data, 776)[0] != 0.0:
        raise WriterError("Digital Delay S Sync must be OFF in the supported template")
    states = []
    for index in range(12):
        offset = 132 + 68 * index
        active = int.from_bytes(data[offset : offset + 2], "little")
        secondary = int.from_bytes(data[offset + 2 : offset + 4], "little")
        if active not in (0, 1) or secondary != 0:
            raise WriterError(f"Unsupported activation or secondary flag in module {index}")
        states.append(active)
    mask = int.from_bytes(data[_MASK_OFFSET : _MASK_OFFSET + 4], "little")
    if mask != sum(active << index for index, active in enumerate(states)):
        raise WriterError("Source activation mask is inconsistent; no automatic repair")
    name_window = data[_NAME_START:_NAME_END]
    end = name_window.find(b"\0")
    if end < 1 or name_window[end:] != bytes(len(name_window) - end):
        raise WriterError("Source name must have a zero-padded terminator within the 8-byte limit")
    try:
        source_name = _name(name_window[:end].decode("ascii"))
    except UnicodeError as error:
        raise WriterError("Source name is not ASCII") from error
    fields: dict[str, object] = {"name": source_name, "amp_enabled": bool(states[4])}
    for name, (offset, minimum, maximum) in _NUMERIC_FIELDS.items():
        fields[name] = _number(struct.unpack_from("<f", data, offset)[0], name, minimum, maximum)
    fingerprint = masked_template_sha256(data)
    for profile in SUPPORTED_PROFILES:
        if fingerprint == profile.masked_sha256:
            return profile, fields
    raise WriterError("Source has unknown immutable template bytes; no supported named profile")


def _diff(before: bytes, after: bytes) -> dict[str, object]:
    changed = [index for index, (a, b) in enumerate(zip(before, after, strict=True)) if a != b]
    spans: list[dict[str, object]] = []
    for offset in changed:
        if spans and spans[-1]["end_exclusive"] == offset:
            spans[-1]["end_exclusive"] = offset + 1
        else:
            spans.append({"start": offset, "end_exclusive": offset + 1})
    for span in spans:
        start, end = cast(int, span["start"]), cast(int, span["end_exclusive"])
        span["before_hex"] = before[start:end].hex()
        span["after_hex"] = after[start:end].hex()
    return {"changed_byte_count": len(changed), "changed_offsets": changed, "spans": spans}


def patch_prst(data: bytes, changes: Mapping[str, object]) -> PatchResult:
    """Create candidate bytes in memory from a supported, already valid template.

    Args:
        data: Original native bytes, never altered in place.
        changes: Flat mapping of name, amp_gain, amp_tone, amp_enabled, delay_time_ms.

    Returns:
        Candidate and provenance/diff report. Empty or semantically unchanged
        requests return byte-identical data, including the original valid CRC.

    Raises:
        WriterError: Source or request is outside the demonstrated profile.
    """
    normalized = _normalize_changes(changes)
    profile, before = _source_fields(data)
    candidate = bytearray(data)
    applied: list[dict[str, object]] = []
    for name, value in normalized.items():
        if value == before[name]:
            continue
        if name == "name":
            encoded = cast(str, value).encode("ascii")
            candidate[_NAME_START:_NAME_END] = encoded + bytes(9 - len(encoded))
            ranges = [[44, 53]]
        elif name == "amp_enabled":
            enabled = cast(bool, value)
            candidate[404:406] = int(enabled).to_bytes(2, "little")
            mask = int.from_bytes(candidate[_MASK_OFFSET : _MASK_OFFSET + 4], "little")
            mask = mask | _AMP_BIT if enabled else mask & ~_AMP_BIT
            candidate[_MASK_OFFSET : _MASK_OFFSET + 4] = mask.to_bytes(4, "little")
            ranges = [[404, 406], [1092, 1096]]
        else:
            offset = _NUMERIC_FIELDS[name][0]
            struct.pack_into("<f", candidate, offset, cast(int, value))
            ranges = [[offset, offset + 4]]
        applied.append({"field": name, "before": before[name], "after": value, "ranges": ranges})
    if applied:
        candidate[14:16] = bytes(2)
        candidate[14:16] = crc16_modbus(bytes(candidate[12:1124])).to_bytes(2, "big")
    output = bytes(candidate)
    output_profile, _ = _source_fields(output)
    if output_profile != profile or masked_template_sha256(output) != masked_template_sha256(data):
        raise WriterError("Candidate changed an immutable template bit")
    report: dict[str, object] = {
        "schema": "valeton-lab.prst-candidate.v1",
        "status": "offline_candidate_not_device_validated",
        "profile": {
            "name": profile.name,
            "masked_sha256": profile.masked_sha256,
            "reference_sha256": profile.reference_sha256,
            "catalog_sha256": profile.catalog_sha256,
            "amp": {"name": "Tweedy", "native_id": _AMP_ID, "offset": 408},
            "delay": {"name": "Digital Delay S", "native_id": _DELAY_ID, "offset": 748},
        },
        "source": {"sha256": hashlib.sha256(data).hexdigest(), "size_bytes": len(data)},
        "output": {"sha256": hashlib.sha256(output).hexdigest(), "size_bytes": len(output)},
        "requested_changes": normalized,
        "applied_changes": applied,
        "no_op": output == data,
        "diff": _diff(data, output),
        "unknown_bytes_preserved": True,
        "source_valid": True,
        "output_valid": True,
        "native_observed_values": {
            "amp_gain": [0, 1, 49, 50, 51, 73, 100],
            "amp_tone": [50, 51],
            "delay_time_ms": [255, 256, 500],
            "name_lengths": [7, 8],
            "amp_enabled": [False, True],
        },
        "limits": [
            "Only the named capture_01 template family is supported; not arbitrary GP-150 presets.",
            "Catalog ranges and step 1 bound candidates; unobserved values remain extrapolations.",
            "Multi-field combinations require their own editor, device and audio qualification.",
            "No editor import, device write or audio check is performed by this writer.",
            "External IR/SnapTone assets are not included or modified.",
        ],
    }
    return PatchResult(data=output, report=report)


def _fresh_path(path: Path, source: Path) -> Path:
    resolved = path.resolve()
    if resolved == source:
        raise WriterError("Output must not be the source or its path alias")
    if path.exists() or path.is_symlink():
        raise FileExistsError(f"Refusing to overwrite existing path: {path}")
    return resolved


def write_candidate(
    source: Path,
    changes: Mapping[str, object],
    output: Path,
    *,
    report_path: Path | None = None,
) -> dict[str, object]:
    """Write fresh candidate/report paths only after all source and request checks.

    Args:
        source: Original native preset, opened only for reading.
        changes: Strict flat mapping accepted by ``patch_prst``.
        output: New candidate path; existing files, aliases and links are refused.
        report_path: Optional new JSON report path, created by this function.

    Returns:
        Provenance/diff report, also written to report_path when requested.

    Raises:
        WriterError: Profile, changes, aliases or source stability checks fail.
        OSError: Files cannot be read or exclusively created. Newly created files
            are removed on failure only if their filesystem identity is unchanged.
    """
    source_resolved = source.resolve(strict=True)
    original = read_bounded(source_resolved, limit=PRST_SIZE)
    result = patch_prst(original, changes)
    destination = _fresh_path(output, source_resolved)
    report_destination = None if report_path is None else _fresh_path(report_path, source_resolved)
    if report_destination == destination:
        raise WriterError("Candidate and JSON report must have distinct paths")
    report = dict(result.report)
    report["source"] = identity(source_resolved, original)
    report["output"] = identity(destination, result.data)
    report["source_unchanged_during_checks"] = True
    if report_destination is not None:
        report["report_path"] = str(report_destination)
    report_text = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    report_bytes = report_text.encode("utf-8")
    if read_bounded(source_resolved, limit=PRST_SIZE) != original:
        raise WriterError("Source changed during candidate preparation")
    payloads = [(destination, result.data)]
    if report_destination is not None:
        payloads.append((report_destination, report_bytes))
    created: list[tuple[Path, int, int]] = []
    try:
        with ExitStack() as stack:
            streams: list[tuple[BinaryIO, bytes]] = []
            # Reserve both paths before writing either payload; exclusive opens close TOCTOU races.
            for path, payload in payloads:
                stream = stack.enter_context(path.open("xb"))
                stat = os.fstat(stream.fileno())
                created.append((path, stat.st_dev, stat.st_ino))
                streams.append((stream, payload))
            for output_stream, payload in streams:
                if output_stream.write(payload) != len(payload):
                    raise OSError("Incomplete candidate/report write")
                output_stream.flush()
                os.fsync(output_stream.fileno())
            if read_bounded(source_resolved, limit=PRST_SIZE) != original:
                raise WriterError("Source changed while creating candidate outputs")
            if read_bounded(destination, limit=PRST_SIZE) != result.data:
                raise WriterError("Candidate differs from the prepared bytes")
    except (OSError, ValueError):
        for path, device, inode in reversed(created):
            try:
                current = path.stat(follow_symlinks=False)
                if (current.st_dev, current.st_ino) == (device, inode):
                    path.unlink()
            except OSError:
                _LOGGER.exception("Cannot remove this writer's incomplete output: %s", path)
        raise
    return report
