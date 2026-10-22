"""Meaningful generic observations independent of any Valeton schema."""

import hashlib
from pathlib import Path

from hypothesis import given
from hypothesis import strategies as st

from valeton_gp150_lab.binary import diff_files, inspect_file


def test_inspect_reports_exact_source_and_two_string_encodings(tmp_path: Path) -> None:
    data = b"\x00MZ-not-a-header\x00" + "GAIN".encode("utf-16-le")
    source = tmp_path / "unknown.prst"
    source.write_bytes(data)
    report = inspect_file(source)
    assert report["source"] == {
        "path": str(source.resolve()),
        "size_bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    assert report["signature_candidates"] == []
    assert report["format_status"] == "unknown"
    assert "GAIN" in str(report["utf16le_ascii_subset"])
    assert source.read_bytes() == data


def test_diff_does_not_mislabel_insertion_as_single_parameter(tmp_path: Path) -> None:
    left, right = tmp_path / "before", tmp_path / "after"
    left.write_bytes(b"ABCDEF")
    right.write_bytes(b"ABxCDEF")
    report = diff_files(left, right)
    assert report["size_delta"] == 1
    assert report["common_prefix_bytes"] == 2
    assert report["common_suffix_bytes"] == 4
    assert report["changed_positions_in_overlap"] == 4
    assert report["comparison"] == "positional_not_sequence_alignment"
    assert report["unpaired_tail_bytes"] == 1


def test_empty_file_has_no_entropy_or_strings(tmp_path: Path) -> None:
    source = tmp_path / "empty"
    source.write_bytes(b"")
    result = inspect_file(source)
    assert result["entropy_bits_per_byte"] == 0
    assert result["ascii"] == {"total": 0, "shown": [], "truncated": False}


@given(st.binary(max_size=300))
def test_identical_bytes_have_no_diff(data: bytes) -> None:
    # Each example owns a temporary directory; no function-scoped Hypothesis fixture state.
    from tempfile import TemporaryDirectory

    with TemporaryDirectory() as directory:
        left, right = Path(directory) / "left", Path(directory) / "right"
        left.write_bytes(data)
        right.write_bytes(data)
        result = diff_files(left, right)
        assert result["identical"] is True
        assert result["span_count"] == 0
        assert result["changed_positions_in_overlap"] == 0
        assert result["common_prefix_bytes"] == len(data)
