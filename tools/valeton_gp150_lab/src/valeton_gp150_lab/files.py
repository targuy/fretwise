"""Bounded reads and immutable source identities."""

import hashlib
from pathlib import Path

MAX_FILE_BYTES = 64 * 1024 * 1024


def read_bounded(path: Path, limit: int = MAX_FILE_BYTES) -> bytes:
    """Read a regular file, rejecting excessive size before and during the read."""
    if limit < 1:
        raise ValueError("File size limit must be positive")
    if not path.is_file():
        raise ValueError(f"Not a regular file: {path}")
    expected_size = path.stat().st_size
    if expected_size > limit:
        raise ValueError(f"File exceeds {limit} bytes: {path}")
    with path.open("rb") as stream:
        # Allocate for this file, not the 64 MiB ceiling, and detect growth with one extra byte.
        data = stream.read(expected_size + 1)
    if len(data) > limit:
        raise ValueError(f"File grew beyond {limit} bytes while reading: {path}")
    if len(data) != expected_size:
        raise ValueError(f"File changed size while reading: {path}")
    return data


def identity(path: Path, data: bytes) -> dict[str, object]:
    """Describe exactly the bytes analyzed, rather than re-reading the source."""
    return {
        "path": str(path.resolve()),
        "size_bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
