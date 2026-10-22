"""Generic file observations; no GP-150 layout assumptions or preset writes."""

import math
import re
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

from .files import identity, read_bounded

MAX_STRINGS = 80
MAX_STRING_CHARS = 120
MAX_DIFF_SPANS = 128
MAX_HEX_BYTES = 32


def _string_ranges(data: bytes, wide: bool) -> Iterator[tuple[int, int]]:
    if not wide:
        for ascii_match in re.finditer(rb"[\x20-\x7e]{4,}", data):
            yield ascii_match.start(), ascii_match.end()
        return
    # An unbounded repeated regex group allocates a backtracking stack proportional
    # to the full UTF-16 string. Find a fixed-size prefix, then scan in constant space.
    pattern = re.compile(rb"(?:[\x20-\x7e]\x00){4}")
    cursor = 0
    while (match := pattern.search(data, cursor)) is not None:
        end = match.end()
        while end + 1 < len(data) and 32 <= data[end] <= 126 and data[end + 1] == 0:
            end += 2
        yield match.start(), end
        cursor = end


def _strings(data: bytes, wide: bool) -> dict[str, object]:
    matches: list[dict[str, object]] = []
    total = 0
    width = 2 if wide else 1
    for start, end in _string_ranges(data, wide):
        total += 1
        if len(matches) < MAX_STRINGS:
            length = end - start
            excerpt = data[start : start + min(length, MAX_STRING_CHARS * width)]
            matches.append({
                "offset": start,
                "length_bytes": length,
                "text": excerpt.decode("utf-16-le" if wide else "ascii"),
                "text_truncated": length > MAX_STRING_CHARS * width,
            })
    return {"total": total, "shown": matches, "truncated": total > MAX_STRINGS}


def inspect_file(path: Path) -> dict[str, object]:
    """Report bounded signatures, entropy and strings without inferring a schema."""
    data = read_bounded(path)
    counts = Counter(data)
    entropy = -sum((n / len(data)) * math.log2(n / len(data)) for n in counts.values())
    signatures = [
        (b"MZ", "DOS/PE candidate"),
        (b"\x7fELF", "ELF candidate"),
        (b"PK\x03\x04", "ZIP candidate"),
        (b"\x1f\x8b", "gzip candidate"),
    ]
    recognized = [name for prefix, name in signatures if data.startswith(prefix)]
    return {
        "schema": "valeton-lab.inspect.v1",
        "source": identity(path, data),
        "format_status": "unknown",
        "header_hex": data[:64].hex(),
        "signature_candidates": recognized,
        "entropy_bits_per_byte": round(entropy, 6),
        "byte_histogram": [counts[i] for i in range(256)],
        "ascii": _strings(data, False),
        "utf16le_ascii_subset": _strings(data, True),
        "interpretation": "Signatures and entropy do not establish format or encryption.",
    }


def diff_files(left: Path, right: Path) -> dict[str, object]:
    """Compare byte positions with bounded output and explicit unequal-size semantics."""
    before, after = read_bounded(left), read_bounded(right)
    common_size = min(len(before), len(after))
    prefix = 0
    while prefix < common_size and before[prefix] == after[prefix]:
        prefix += 1
    suffix = 0
    while suffix < common_size - prefix and before[-suffix - 1] == after[-suffix - 1]:
        suffix += 1
    spans: list[dict[str, object]] = []
    start: int | None = None
    span_count = 0
    changed = 0

    def record_span(end: int) -> None:
        nonlocal span_count
        assert start is not None
        span_count += 1
        if len(spans) < MAX_DIFF_SPANS:
            spans.append({
                "start": start,
                "end_exclusive": end,
                "before_hex": before[start : min(end, start + MAX_HEX_BYTES)].hex(),
                "after_hex": after[start : min(end, start + MAX_HEX_BYTES)].hex(),
                "excerpt_truncated": end - start > MAX_HEX_BYTES,
            })

    for offset, (a, b) in enumerate(zip(before, after, strict=False)):
        if a != b:
            changed += 1
            if start is None:
                start = offset
        elif start is not None:
            record_span(offset)
            start = None
    if start is not None:
        record_span(common_size)
    tail_length = abs(len(before) - len(after))
    if tail_length:
        start = common_size
        record_span(max(len(before), len(after)))
    return {
        "schema": "valeton-lab.diff.v1",
        "left": identity(left, before),
        "right": identity(right, after),
        "identical": before == after,
        "comparison": "positional_not_sequence_alignment",
        "size_changed": len(before) != len(after),
        "size_delta": len(after) - len(before),
        "common_prefix_bytes": prefix,
        "common_suffix_bytes": suffix,
        "changed_positions_in_overlap": changed,
        "unpaired_tail_bytes": tail_length,
        "span_count": span_count,
        "spans": spans,
        "truncated": span_count > MAX_DIFF_SPANS,
        "interpretation": (
            "Different sizes may shift fields; positional differences do not locate insertions."
            if tail_length else "Changed positions alone do not establish field meaning."
        ),
    }
