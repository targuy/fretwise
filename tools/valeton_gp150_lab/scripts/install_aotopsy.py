"""Install one hash-pinned AOTopsy release inside this laboratory only."""

from __future__ import annotations

import hashlib
import io
import json
import os
import stat
import sys
import tempfile
import urllib.request
import zipfile
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
VERSION = "v1.6.0"
ARCHIVE_NAME = "aotopsy_v1.6.0_windows_amd64.zip"
RELEASE_URL = "https://github.com/BroNils/aotopsy/releases/tag/v1.6.0"
BASE_URL = "https://github.com/BroNils/aotopsy/releases/download/v1.6.0/"
ARCHIVE_SHA256 = "5a90bcf27f4aaa281ae393bf3038b6e1e2325386fe61c1a18ed089390983fdc1"
SUMS_SHA256 = "8094a3e0da9a705db51252f1c8bc945bd45dcb8a09cfb287e9594645af780a89"
EXE_SHA256 = "ff79e50eb78ef70223d444b5a57e9f120d41d452d9cfbb8de4a99b653fd1feee"
INSTALL_DIR = ROOT / ".tools" / "aotopsy-v1.6.0-windows-amd64"
MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024
MAX_EXTRACT_BYTES = 64 * 1024 * 1024


def sha256(data: bytes) -> str:
    """Return the hexadecimal SHA256 of supplied bytes."""
    return hashlib.sha256(data).hexdigest()


def download(url: str, expected_sha256: str, limit: int) -> bytes:
    """Download a fixed HTTPS asset, enforcing a byte limit and pinned digest."""
    request = urllib.request.Request(url, headers={"User-Agent": "valeton-gp150-lab/0.1"})
    with urllib.request.urlopen(request, timeout=60) as response:
        received: object = response.read(limit + 1)
    if not isinstance(received, bytes):
        raise ValueError("Expected bytes from release download")
    data = received
    if len(data) > limit:
        raise ValueError(f"Download exceeds {limit} bytes: {url}")
    actual = sha256(data)
    if actual != expected_sha256:
        raise ValueError(f"SHA256 mismatch for {url}: {actual}")
    return data


def safe_extract(data: bytes, destination: Path) -> None:
    """Extract bounded regular ZIP members, rejecting escape paths and symlinks."""
    destination = destination.resolve(strict=True)
    seen: set[str] = set()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        members = archive.infolist()
        if len(members) > 256 or sum(item.file_size for item in members) > MAX_EXTRACT_BYTES:
            raise ValueError("Archive exceeds extraction limits")
        for item in members:
            name = item.filename
            relative = PurePosixPath(name)
            if (
                not name
                or "\\" in name
                or ":" in name
                or relative.is_absolute()
                or any(part in {".", ".."} for part in name.rstrip("/").split("/"))
                or stat.S_ISLNK(item.external_attr >> 16)
            ):
                raise ValueError(f"Unsafe ZIP member: {name!r}")
            folded = name.rstrip("/").casefold()
            if folded in seen:
                raise ValueError(f"Duplicate ZIP member: {name!r}")
            seen.add(folded)
            target = destination.joinpath(*relative.parts).resolve()
            if not target.is_relative_to(destination):
                raise ValueError(f"ZIP member escapes destination: {name!r}")
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(item) as source, target.open("xb") as output:
                remaining = item.file_size
                while chunk := source.read(min(1024 * 1024, remaining + 1)):
                    remaining -= len(chunk)
                    if remaining < 0:
                        raise ValueError(f"ZIP member exceeds declared size: {name!r}")
                    output.write(chunk)
                if remaining:
                    raise ValueError(f"Incomplete ZIP member: {name!r}")


def installed_executable() -> Path:
    """Return a verified installed executable, without running it."""
    if not INSTALL_DIR.resolve(strict=True).is_relative_to(ROOT):
        raise ValueError("Installed tool directory escapes laboratory")
    manifest = json.loads((INSTALL_DIR / "installation.json").read_text(encoding="utf-8"))
    if manifest["archive_sha256"] != ARCHIVE_SHA256 or manifest["version"] != VERSION:
        raise ValueError("Installed manifest does not match pinned release")
    executable = (INSTALL_DIR / "aotopsy.exe").resolve(strict=True)
    if not executable.is_relative_to(INSTALL_DIR.resolve(strict=True)):
        raise ValueError("Installed executable escapes install directory")
    if sha256(executable.read_bytes()) != EXE_SHA256:
        raise ValueError("Installed executable changed since installation")
    return executable


def main() -> int:
    """Download, verify and stage the pinned Windows tool; never install globally."""
    if os.name != "nt":
        raise RuntimeError("This installer is pinned to Windows amd64")
    if INSTALL_DIR.exists():
        print(json.dumps({"status": "already_verified", "executable": str(installed_executable())}))
        return 0
    tools_dir = ROOT / ".tools"
    tools_dir.mkdir(exist_ok=True)
    if not tools_dir.resolve().is_relative_to(ROOT):
        raise ValueError("Tool directory escapes laboratory")
    checksums = download(BASE_URL + "SHA256SUMS.txt", SUMS_SHA256, 64 * 1024)
    expected_line = f"{ARCHIVE_SHA256}  {ARCHIVE_NAME}"
    if expected_line not in checksums.decode("utf-8").splitlines():
        raise ValueError("Pinned checksum is absent from upstream SHA256SUMS.txt")
    archive = download(BASE_URL + ARCHIVE_NAME, ARCHIVE_SHA256, MAX_DOWNLOAD_BYTES)
    with tempfile.TemporaryDirectory(prefix="aotopsy-stage-", dir=tools_dir) as temporary:
        stage = Path(temporary)
        extracted = stage / "installed"
        extracted.mkdir()
        safe_extract(archive, extracted)
        executable = extracted / "aotopsy.exe"
        if not executable.is_file():
            raise ValueError("Pinned archive lacks root aotopsy.exe")
        if sha256(executable.read_bytes()) != EXE_SHA256:
            raise ValueError("Executable differs from pinned release binary")
        manifest = {
            "version": VERSION,
            "release_url": RELEASE_URL,
            "archive_url": BASE_URL + ARCHIVE_NAME,
            "archive_sha256": ARCHIVE_SHA256,
            "checksum_file_url": BASE_URL + "SHA256SUMS.txt",
            "checksum_file_sha256": SUMS_SHA256,
            "digest_provenance": "Official GitHub v1.6.0 asset digests and SHA256SUMS.txt",
            "sigstore_signature_verified": False,
            "executable_sha256": sha256(executable.read_bytes()),
            "installed_utc": datetime.now(UTC).isoformat(),
        }
        (extracted / "SHA256SUMS.txt").write_bytes(checksums)
        (extracted / ARCHIVE_NAME).write_bytes(archive)
        (extracted / "installation.json").write_text(
            json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
        )
        extracted.rename(INSTALL_DIR)
    print(json.dumps({"status": "installed_verified", "executable": str(installed_executable())}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"AOTopsy installation failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
