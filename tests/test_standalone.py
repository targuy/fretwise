"""Server process embedded in the installable application."""

from __future__ import annotations

import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest

from fretwise.standalone import HOST, bind_loopback, bundle_root, prepare_first_start

ROOT = Path(__file__).parents[1]


def _bundle(tmp_path: Path) -> Path:
    sounds = tmp_path / "bundle" / "data" / "sounds"
    sounds.mkdir(parents=True)
    (sounds / "bank.sf3").write_bytes(b"sound")
    return tmp_path / "bundle"


def test_bundle_root_in_checkout_holds_runtime_data() -> None:
    assert (bundle_root() / "data" / "patterns" / "scales.yaml").is_file()


def test_prepare_first_start_new_user_gets_library_settings_and_sounds(tmp_path: Path) -> None:
    config, library = tmp_path / "config", tmp_path / "Musique é"

    assert prepare_first_start(config, library, _bundle(tmp_path)) is True

    settings = json.loads((config / "config.json").read_text(encoding="utf-8"))
    assert settings["partitions_dir"] == str(library)
    assert library.is_dir()
    assert (Path(settings["soundfonts_dir"]) / "bank.sf3").read_bytes() == b"sound"


def test_prepare_first_start_existing_settings_are_untouched(tmp_path: Path) -> None:
    config = tmp_path / "config"
    config.mkdir()
    (config / "config.json").write_text('{"partitions_dir": "D:/mine"}', encoding="utf-8")

    assert prepare_first_start(config, tmp_path / "library", _bundle(tmp_path)) is False

    assert (config / "config.json").read_text(encoding="utf-8") == '{"partitions_dir": "D:/mine"}'
    assert not (tmp_path / "library").exists()


def test_bind_loopback_taken_port_falls_back_to_a_free_one() -> None:
    with bind_loopback(0) as first:
        taken = int(first.getsockname()[1])
        first.listen()
        with bind_loopback(taken) as second:
            assert second.getsockname()[0] == HOST
            assert second.getsockname()[1] != taken


def test_server_process_announces_port_and_stops_when_input_closes(tmp_path: Path) -> None:
    pytest.importorskip("uvicorn")
    code = (
        "import os, sys; os.environ['FRETWISE_REQUIRE_ML_MODELS'] = '0';"
        "from fretwise.standalone import main; sys.exit(main(sys.argv[1:]))"
    )
    process = subprocess.Popen(
        [sys.executable, "-c", code, "--config-dir", str(tmp_path / "config"),
         "--library", str(tmp_path / "library"), "--port", "0"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=ROOT,
    )
    try:
        assert process.stdout is not None and process.stdin is not None
        message = json.loads(process.stdout.readline())
        assert message["event"] == "ready"
        with socket.create_connection((HOST, message["port"]), timeout=5) as client:
            client.sendall(
                b"GET /api/runtime HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
            )
            answer = b"".join(iter(lambda: client.recv(4096), b""))
        assert b'"profile":"standalone"' in answer
        process.stdin.close()
        assert process.wait(timeout=15) == 0
    finally:
        process.kill()
