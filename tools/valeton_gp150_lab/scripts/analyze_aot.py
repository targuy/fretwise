"""Run bounded, offline AOTopsy analysis on a verified copy of a Dart snapshot."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

from install_aotopsy import EXE_SHA256, ROOT, VERSION, installed_executable

REPORTS = ROOT / "reports" / "aotopsy"
MAX_SOURCE_BYTES = 256 * 1024 * 1024
MAX_OUTPUT_BYTES = 32 * 1024 * 1024


def file_sha256(path: Path) -> str:
    """Hash at most 256 MiB, refusing an input that grows beyond this bound."""
    digest = hashlib.sha256()
    remaining = MAX_SOURCE_BYTES
    with path.open("rb") as stream:
        while chunk := stream.read(min(1024 * 1024, remaining + 1)):
            remaining -= len(chunk)
            if remaining < 0:
                raise ValueError(f"Hash input exceeds byte limit: {path}")
            digest.update(chunk)
    return digest.hexdigest()


def contained(path: Path) -> Path:
    """Resolve a laboratory output path and reject junction or symlink escapes."""
    resolved = path.resolve()
    if not resolved.is_relative_to(ROOT):
        raise ValueError(f"Output escapes laboratory: {path}")
    return resolved


def copy_snapshot(source: Path) -> tuple[Path, str]:
    """Copy an ELF snapshot once, preserving its digest and original bytes."""
    source = source.resolve(strict=True)
    if not source.is_file() or not 0 < source.stat().st_size <= MAX_SOURCE_BYTES:
        raise ValueError("Snapshot must be a non-empty regular file of at most 256 MiB")
    with source.open("rb") as stream:
        if stream.read(4) != b"\x7fELF":
            raise ValueError("Expected ELF Dart AOT snapshot, not a Windows executable")
    digest = file_sha256(source)
    inputs = contained(REPORTS / "inputs")
    inputs.mkdir(parents=True, exist_ok=True)
    target = contained(inputs / f"{digest}.so")
    if not target.exists():
        remaining = source.stat().st_size
        with source.open("rb") as original, target.open("xb") as output:
            while chunk := original.read(min(1024 * 1024, remaining + 1)):
                remaining -= len(chunk)
                if remaining < 0:
                    raise ValueError("Snapshot grew while copying")
                output.write(chunk)
            if remaining:
                raise ValueError("Snapshot shrank while copying")
    if file_sha256(target) != digest or file_sha256(source) != digest:
        raise ValueError("Snapshot changed while copying, or cached copy failed verification")
    return target, digest


def build_command(
    executable: Path, snapshot: Path, action: str, query: str, address: str, xref: bool
) -> list[str]:
    """Construct only an allowlisted static-analysis command, never target execution."""
    prefix = [str(executable)]
    if action == "doctor":
        return prefix + ["doctor", str(snapshot)]
    if action in {"names", "strings"}:
        command = prefix + ["_debug", "strings", "--lib", str(snapshot), "--find", query]
        if action == "names":
            command += ["--names"]
        if xref:
            command += ["--xref", "--xref-max-scan", "100000"]
        return command
    if action == "find":
        if not query:
            raise ValueError("find requires a non-empty --query")
        return prefix + ["_debug", "decompile-native", "--lib", str(snapshot), "--find", query]
    if action in {"decompile", "disasm", "callers"}:
        if not re.fullmatch(r"0x[0-9a-fA-F]{1,16}", address):
            raise ValueError(f"{action} requires --address 0x... from a prior function finding")
        if action in {"disasm", "callers"}:
            option = "--disasm-func" if action == "disasm" else "--callers-of"
            return prefix + [
                "_debug",
                "x64refs",
                "--lib",
                str(snapshot),
                option,
                address,
                "--max",
                "200",
            ]
        return prefix + [
            "_debug",
            "decompile-native",
            "--lib",
            str(snapshot),
            "--func",
            address,
            "--max-steps",
            "20000",
        ]
    raise ValueError(f"Unsupported action: {action}")


def run_bounded(command: list[str], output_dir: Path, timeout: int) -> tuple[int, str]:
    """Run the analyzer with timeout and monitored log-size limits, without shell.

    Logs can exceed the threshold between polls. Final sizes are always checked;
    an over-limit run never counts as completed successfully. GOMEMLIMIT is soft.
    """
    stdout = output_dir / "stdout.txt"
    stderr = output_dir / "stderr.txt"
    environment = os.environ.copy()
    environment.update({"GOMEMLIMIT": "2GiB", "GOMAXPROCS": "2", "NO_COLOR": "1"})
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    started = time.monotonic()
    reason = "completed"
    with stdout.open("xb") as out, stderr.open("xb") as err:
        process = subprocess.Popen(
            command,
            stdout=out,
            stderr=err,
            stdin=subprocess.DEVNULL,
            cwd=output_dir,
            env=environment,
            shell=False,
            creationflags=creationflags,
        )
        try:
            while process.poll() is None:
                if time.monotonic() - started > timeout:
                    reason = "timeout"
                    process.kill()
                    break
                if stdout.stat().st_size + stderr.stat().st_size > MAX_OUTPUT_BYTES:
                    reason = "output_limit"
                    process.kill()
                    break
                time.sleep(0.1)
            returncode = process.wait(timeout=10)
        finally:
            if process.poll() is None:
                process.kill()
                process.wait(timeout=10)
    if stdout.stat().st_size + stderr.stat().st_size > MAX_OUTPUT_BYTES:
        reason = "output_limit"
    return returncode, reason


def main() -> int:
    """Parse one analysis request and save its reproducible provenance locally."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Original data/app.so path")
    parser.add_argument(
        "--action",
        choices=["doctor", "names", "find", "strings", "decompile", "disasm", "callers"],
        default="doctor",
    )
    parser.add_argument("--query", default="")
    parser.add_argument("--address", default="")
    parser.add_argument("--xref", action="store_true")
    parser.add_argument("--timeout", type=int, default=180)
    arguments = parser.parse_args()
    if not 1 <= arguments.timeout <= 300 or len(arguments.query) > 200:
        raise ValueError("Timeout must be 1..300 seconds and query at most 200 characters")
    executable = installed_executable()
    snapshot, digest = copy_snapshot(arguments.source)
    command = build_command(
        executable, snapshot, arguments.action, arguments.query, arguments.address, arguments.xref
    )
    timestamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
    output_dir = contained(REPORTS / f"{timestamp}-{arguments.action}-{uuid.uuid4().hex[:8]}")
    output_dir.mkdir(parents=True, exist_ok=False)
    manifest = {
        "tool_version": VERSION,
        "tool_executable_sha256": EXE_SHA256,
        "source_path": str(arguments.source.resolve(strict=True)),
        "source_sha256": digest,
        "snapshot_copy": str(snapshot),
        "source_size": snapshot.stat().st_size,
        "action": arguments.action,
        "query": arguments.query,
        "address": arguments.address,
        "command": command,
        "timeout_seconds": arguments.timeout,
        "target_executed": False,
        "pedal_access": False,
        "status": "started",
    }
    manifest_path = output_dir / "run.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    returncode, reason = run_bounded(command, output_dir, arguments.timeout)
    if file_sha256(snapshot) != digest or file_sha256(arguments.source) != digest:
        manifest.update({"status": "input_changed", "exit_code": returncode})
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        raise ValueError("Snapshot original or copy changed during analysis")
    manifest.update(
        {
            "exit_code": returncode,
            "status": reason,
            "stdout_sha256": file_sha256(output_dir / "stdout.txt"),
            "stderr_sha256": file_sha256(output_dir / "stderr.txt"),
        }
    )
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                "report": str(output_dir),
                "exit_code": returncode,
                "status": reason,
                "source_sha256": digest,
            }
        )
    )
    return 0 if returncode == 0 and reason == "completed" else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError) as exc:
        print(f"Static analysis failed: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
