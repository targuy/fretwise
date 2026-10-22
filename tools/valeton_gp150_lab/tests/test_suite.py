"""Inventory treats executable-looking files as data, including malformed inputs."""

from pathlib import Path

from valeton_gp150_lab.suite import inventory_suite


def test_inventory_reports_missing_inputs_and_invalid_pe(tmp_path: Path) -> None:
    target = tmp_path / "Valeton Suite.exe"
    original = b"MZ" + b"\x00" * 64
    target.write_bytes(original)
    result = inventory_suite(tmp_path)
    assert result["mode"] == "static_file_reads_only"
    assert "data/app.so" in result["missing"]
    assert "pe_error" in result["artifacts"][0]
    assert target.read_bytes() == original
