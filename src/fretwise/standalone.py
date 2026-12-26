"""Server process of the installable FretWise application.

The desktop shell (``FretWiseApp/``) starts this process, reads one JSON line from
its standard output to learn the port, and keeps its standard input open. When the
shell goes away, however it ends, that pipe closes and the server stops with it.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import socket
import sys
import threading
import time
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import uvicorn

logger = logging.getLogger(__name__)

HOST = "127.0.0.1"
#: Tried first: the browser storage (mixer levels, view options) belongs to an
#: origin, port included, so a port that changes would lose it at every start.
PREFERRED_PORT = 47821

_START_TIMEOUT_S = 60.0


def bundle_root() -> Path:
    """Return the directory that holds ``data/`` in a checkout and once frozen."""
    return Path(__file__).resolve().parents[2]


def bind_loopback(preferred: int = PREFERRED_PORT) -> socket.socket:
    """Bind the preferred loopback port, or any free one when it is taken.

    Args:
        preferred: Port to try first.

    Returns:
        A bound socket, handed over as is so that nobody can take the port between
        the choice and the start of the server.
    """
    for port in (preferred, 0):
        candidate = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        # Windows lets two sockets share a port unless one claims it exclusively.
        exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
        if exclusive is not None:
            candidate.setsockopt(socket.SOL_SOCKET, exclusive, 1)
        try:
            candidate.bind((HOST, port))
        except OSError:
            candidate.close()
            if port == 0:
                raise
            logger.info("Port %d is taken; using a free one", preferred)
            continue
        return candidate
    raise AssertionError("unreachable")


def prepare_first_start(config_dir: Path, library: Path, root: Path | None = None) -> bool:
    """Create the settings, score library and soundfont folder of a new user.

    Everything the user may change lives outside the installation, which updates
    replace. Existing settings are never touched.

    Args:
        config_dir: Folder of ``config.json``.
        library: Score library proposed by default; stays editable in the settings.
        root: Directory holding the bundled ``data/``.

    Returns:
        True when the settings were created.
    """
    config_file = config_dir / "config.json"
    if config_file.exists():
        return False
    soundfonts = config_dir / "soundfonts"
    for directory in (config_dir, library, soundfonts):
        directory.mkdir(parents=True, exist_ok=True)
    bundled = (root or bundle_root()) / "data" / "sounds"
    for source in sorted(bundled.glob("*.sf3")):
        target = soundfonts / source.name
        if not target.exists():
            shutil.copyfile(source, target)
    config_file.write_text(
        json.dumps(
            {"partitions_dir": str(library), "soundfonts_dir": str(soundfonts)},
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return True


def _emit(message: dict[str, object]) -> None:
    """Send one JSON line to the shell."""
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def _stop_with_parent(server: uvicorn.Server) -> None:
    """Block until the shell closes our standard input, then stop the server."""
    while sys.stdin.buffer.read(4096):
        pass
    server.should_exit = True


def _announce(server: uvicorn.Server, port: int) -> None:
    """Tell the shell the port once requests are accepted."""
    deadline = time.monotonic() + _START_TIMEOUT_S
    while not server.started and time.monotonic() < deadline:
        if server.should_exit:
            return
        time.sleep(0.05)
    if server.started:
        _emit({"event": "ready", "port": port})


def main(argv: Sequence[str] | None = None) -> int:
    """Run the server until the shell closes standard input.

    Args:
        argv: Command line, without the program name.

    Returns:
        Process exit code.
    """
    parser = argparse.ArgumentParser(description="Serveur de l'application FretWise")
    parser.add_argument("--config-dir", type=Path, required=True)
    parser.add_argument("--library", type=Path, required=True)
    parser.add_argument("--port", type=int, default=PREFERRED_PORT)
    arguments = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, stream=sys.stderr)
    config_dir: Path = arguments.config_dir.resolve()
    os.environ["FRETWISE_CONFIG_DIR"] = str(config_dir)
    os.environ["FRETWISE_RUNTIME_PROFILE"] = "standalone"
    os.environ.setdefault("FRETWISE_SECRETS_FILE", str(config_dir / "secrets.json"))
    # A package without its fingering models is broken: say so instead of quietly
    # serving the weaker rule-based fingerings.
    os.environ.setdefault("FRETWISE_REQUIRE_ML_MODELS", "1")
    try:
        prepare_first_start(config_dir, arguments.library.resolve())
        # Imported late: the settings module reads the environment when imported.
        import uvicorn

        from fretwise.web.app import create_app

        application = create_app()
        listener = bind_loopback(arguments.port)
    except Exception as error:
        logger.exception("FretWise could not start")
        _emit({"event": "error", "message": str(error)})
        return 1
    server = uvicorn.Server(
        uvicorn.Config(application, log_level="warning", timeout_graceful_shutdown=2)
    )
    port = int(listener.getsockname()[1])
    threading.Thread(target=_stop_with_parent, args=(server,), daemon=True).start()
    threading.Thread(target=_announce, args=(server, port), daemon=True).start()
    server.run(sockets=[listener])
    return 0
