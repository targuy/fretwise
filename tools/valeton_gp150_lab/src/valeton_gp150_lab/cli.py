"""Offline analysis and bounded preset candidates, with exclusive output creation."""

import argparse
import io
import json
import sys
from pathlib import Path

from .binary import diff_files, inspect_file
from .catalog import analyze_catalog
from .effects import inspect_effects
from .prst import inspect_prst
from .suite import inventory_suite
from .writer import load_changes, write_candidate


def write_report(report: dict[str, object], output: Path | None) -> None:
    """Print JSON or create a new report, refusing to overwrite any existing path."""
    content = json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if output is None:
        sys.stdout.write(content)
    else:
        with output.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write(content)


def main(argv: list[str] | None = None) -> int:
    """Run a bounded analysis command and return a process exit code."""
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Offline GP-150 file research; no hardware access")
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("inspect", "catalog", "prst"):
        command = commands.add_parser(name)
        command.add_argument("path", type=Path)
        command.add_argument("--output", type=Path)
    diff = commands.add_parser("diff")
    diff.add_argument("left", type=Path)
    diff.add_argument("right", type=Path)
    diff.add_argument("--output", type=Path)
    inventory = commands.add_parser("inventory")
    inventory.add_argument("--suite-root", type=Path, required=True)
    inventory.add_argument("--output", type=Path)
    effects = commands.add_parser("effects", help="Decode effect records without changing a preset")
    effects.add_argument("path", type=Path)
    effects.add_argument("--catalog", type=Path)
    effects.add_argument("--output", type=Path)
    patch = commands.add_parser("patch", help="Create a bounded candidate from a native template")
    patch.add_argument("path", type=Path)
    patch.add_argument("--changes", type=Path, required=True)
    patch.add_argument("--output", type=Path, required=True)
    patch.add_argument("--report", type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "patch":
            report = write_candidate(
                args.path, load_changes(args.changes), args.output, report_path=args.report
            )
            write_report(report, None)
            return 0
        elif args.command == "inspect":
            report = inspect_file(args.path)
        elif args.command == "diff":
            report = diff_files(args.left, args.right)
        elif args.command == "catalog":
            report = analyze_catalog(args.path)
        elif args.command == "prst":
            report = inspect_prst(args.path)
        elif args.command == "effects":
            report = inspect_effects(args.path, args.catalog)
        else:
            report = inventory_suite(args.suite_root)
        write_report(report, args.output)
    except (OSError, ValueError, RecursionError) as error:
        print(f"valeton-lab: {error}", file=sys.stderr)
        return 2
    return 1 if args.command == "prst" and report["valid"] is not True else 0
