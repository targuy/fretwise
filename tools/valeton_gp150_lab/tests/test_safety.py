"""Protect source files and bound resource use on adversarial binary inputs."""

import hashlib
import importlib.util
import io
import json
import os
import stat
import tracemalloc
import zipfile
from pathlib import Path
from types import ModuleType

import pytest

from valeton_gp150_lab.binary import MAX_DIFF_SPANS, MAX_STRINGS, diff_files, inspect_file
from valeton_gp150_lab.cli import main, write_report
from valeton_gp150_lab.files import read_bounded


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture
def installer() -> ModuleType:
    """Load installer helpers without executing its CLI or making network requests."""
    path = Path(__file__).resolve().parents[1] / "scripts" / "install_aotopsy.py"
    spec = importlib.util.spec_from_file_location("aotopsy_installer_under_test", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_cli_inspect_refuses_source_as_report_and_preserves_bytes(tmp_path: Path) -> None:
    source = tmp_path / "native-export.bin"
    source.write_bytes(bytes(range(256)) * 4)
    before = _digest(source)

    assert main(["inspect", str(source), "--output", str(source)]) == 2
    assert _digest(source) == before


def test_cli_diff_refuses_hardlinked_source_as_report(tmp_path: Path) -> None:
    left = tmp_path / "left.bin"
    right = tmp_path / "right.bin"
    alias = tmp_path / "report.json"
    left.write_bytes(b"baseline")
    right.write_bytes(b"variant")
    os.link(left, alias)
    before = (_digest(left), _digest(right))

    assert main(["diff", str(left), str(right), "--output", str(alias)]) == 2
    assert (_digest(left), _digest(right)) == before
    assert alias.read_bytes() == b"baseline"


def test_report_refuses_dangling_symlink_without_creating_target(tmp_path: Path) -> None:
    target = tmp_path / "missing-original.bin"
    alias = tmp_path / "report.json"
    try:
        alias.symlink_to(target)
    except OSError as error:
        if getattr(error, "winerror", None) == 1314:
            pytest.skip("Windows account lacks symlink privilege")
        raise

    with pytest.raises(FileExistsError):
        write_report({"source": "synthetic"}, alias)
    assert not target.exists()


def test_cli_report_identity_hashes_analyzed_bytes_and_leaves_source_unchanged(
    tmp_path: Path,
) -> None:
    source = tmp_path / "export.bin"
    output = tmp_path / "report.json"
    data = b"PK\x03\x04synthetic-data-not-a-real-archive"
    source.write_bytes(data)

    assert main(["inspect", str(source), "--output", str(output)]) == 0
    report = json.loads(output.read_text(encoding="utf-8"))
    assert source.read_bytes() == data
    assert report["source"]["sha256"] == hashlib.sha256(data).hexdigest()
    assert report["source"]["size_bytes"] == len(data)
    assert report["format_status"] == "unknown"
    assert sorted(path.name for path in tmp_path.iterdir()) == ["export.bin", "report.json"]


def test_reader_rejects_oversized_input_without_changing_source(tmp_path: Path) -> None:
    source = tmp_path / "oversized.bin"
    source.write_bytes(b"123456789")
    before = _digest(source)

    with pytest.raises(ValueError, match="exceeds"):
        read_bounded(source, limit=8)
    assert _digest(source) == before
    with pytest.raises(ValueError, match="regular file"):
        read_bounded(tmp_path)


def test_diff_report_stays_bounded_with_many_changed_spans(tmp_path: Path) -> None:
    left = tmp_path / "left.bin"
    right = tmp_path / "right.bin"
    span_count = MAX_DIFF_SPANS * 4
    left.write_bytes(b"\x00\x00" * span_count)
    right.write_bytes(b"\x01\x00" * span_count)

    report = diff_files(left, right)
    assert report["span_count"] == span_count
    assert report["changed_positions_in_overlap"] == span_count
    assert report["truncated"] is True
    assert isinstance(report["spans"], list)
    assert len(report["spans"]) == MAX_DIFF_SPANS
    assert len(json.dumps(report)) < 64 * 1024


def test_inspect_report_stays_bounded_with_many_strings(tmp_path: Path) -> None:
    source = tmp_path / "many-strings.bin"
    source.write_bytes(b"long-string-" * 200 + b"\x00word\x00" * (MAX_STRINGS * 4))

    report = inspect_file(source)
    strings = report["ascii"]
    assert isinstance(strings, dict)
    assert strings["total"] == MAX_STRINGS * 4 + 1
    assert strings["truncated"] is True
    assert len(strings["shown"]) == MAX_STRINGS
    assert strings["shown"][0]["text_truncated"] is True
    assert len(json.dumps(report)) < 64 * 1024


def test_long_utf16_string_does_not_amplify_parser_memory(tmp_path: Path) -> None:
    source = tmp_path / "long-utf16.bin"
    source.write_bytes(b"A\x00" * (1024 * 1024))

    tracemalloc.start()
    try:
        report = inspect_file(source)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    strings = report["utf16le_ascii_subset"]
    assert isinstance(strings, dict)
    assert strings["total"] == 1
    assert strings["shown"][0]["length_bytes"] == 2 * 1024 * 1024
    assert peak < 16 * 1024 * 1024


@pytest.mark.parametrize("kind", ["traversal", "symlink", "case-collision"])
def test_tool_archive_rejects_unsafe_members(
    tmp_path: Path, installer: ModuleType, kind: str
) -> None:
    destination = tmp_path / "staging"
    destination.mkdir()
    original = tmp_path / "original.txt"
    original.write_bytes(b"preserve existing source")
    payload = io.BytesIO()
    with zipfile.ZipFile(payload, "w") as archive:
        if kind == "traversal":
            archive.writestr("../original.txt", b"overwrite")
        elif kind == "symlink":
            link = zipfile.ZipInfo("original-link")
            link.create_system = 3
            link.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(link, b"../original.txt")
        else:
            archive.writestr("aotopsy.exe", b"first member")
            archive.writestr("AOTOPSY.EXE", b"colliding member")

    with pytest.raises(ValueError, match="Unsafe ZIP member|Duplicate ZIP member"):
        installer.safe_extract(payload.getvalue(), destination)
    assert original.read_bytes() == b"preserve existing source"
    if kind == "case-collision":
        assert (destination / "aotopsy.exe").read_bytes() == b"first member"


def test_tool_hash_is_pinned_even_when_local_manifest_is_forged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, installer: ModuleType
) -> None:
    install_dir = tmp_path / "tools" / "test-tool"
    install_dir.mkdir(parents=True)
    executable = install_dir / "aotopsy.exe"
    tampered = b"synthetic executable replacement, never executed"
    executable.write_bytes(tampered)
    manifest = {
        "archive_sha256": installer.ARCHIVE_SHA256,
        "version": installer.VERSION,
        "executable_sha256": hashlib.sha256(tampered).hexdigest(),
    }
    (install_dir / "installation.json").write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setattr(installer, "ROOT", tmp_path)
    monkeypatch.setattr(installer, "INSTALL_DIR", install_dir)

    with pytest.raises(ValueError, match="executable changed"):
        installer.installed_executable()
    assert executable.read_bytes() == tampered
