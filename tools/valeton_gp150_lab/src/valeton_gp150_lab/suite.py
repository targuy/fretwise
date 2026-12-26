"""Static inventory of selected Valeton Suite artifacts; never executes target code."""

from pathlib import Path

import pefile

from .files import identity, read_bounded

ARTIFACTS = (
    "Valeton Suite.exe",
    "data/app.so",
    "flutter_windows.dll",
    "minilzo_plugin.dll",
    "device_manager_plugin.dll",
    "assets/5868USB.dll",
    "data/flutter_assets/assets/data/module150_data.json",
    "data/flutter_assets/assets/data/module50_data.json",
    "data/flutter_assets/assets/data/module_data.json",
)


def _text(value: bytes | str | None) -> str:
    return value.decode("utf-8", errors="replace") if isinstance(value, bytes) else str(value or "")


def _pe_metadata(data: bytes) -> dict[str, object]:
    pe = pefile.PE(data=data, fast_load=True)
    try:
        pe.parse_data_directories(directories=[
            pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_IMPORT"],
            pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_EXPORT"],
            pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_RESOURCE"],
        ])
        exports = getattr(getattr(pe, "DIRECTORY_ENTRY_EXPORT", None), "symbols", [])
        imports = getattr(pe, "DIRECTORY_ENTRY_IMPORT", [])
        version: dict[str, str] = {}
        for group in getattr(pe, "FileInfo", []):
            for entry in group:
                for table in getattr(entry, "StringTable", []):
                    for key, value in table.entries.items():
                        version[_text(key)] = _text(value)
        return {
            "machine": hex(int(pe.FILE_HEADER.Machine)),
            "pe_timestamp_raw": int(pe.FILE_HEADER.TimeDateStamp),
            "version_strings": version,
            "sections": [
                {
                    "name": _text(section.Name).rstrip("\x00"),
                    "rva": int(section.VirtualAddress),
                    "raw_offset": int(section.PointerToRawData),
                    "raw_size": int(section.SizeOfRawData),
                } for section in pe.sections[:96]
            ],
            "export_count": len(exports),
            "exports": [
                {"name": _text(symbol.name), "rva": int(symbol.address)}
                for symbol in exports[:200]
            ],
            "exports_truncated": len(exports) > 200,
            "imports": [
                {
                    "library": _text(entry.dll),
                    "symbol_count": len(entry.imports),
                    "symbols": [_text(symbol.name) for symbol in entry.imports[:100]],
                    "symbols_truncated": len(entry.imports) > 100,
                } for entry in imports[:64]
            ],
            "imports_truncated": len(imports) > 64,
        }
    finally:
        pe.close()


def inventory_suite(root: Path) -> dict[str, object]:
    """Hash and inspect known installed artifacts without launching Suite or loading DLLs."""
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise ValueError(f"Suite root is not a directory: {root}")
    artifacts: list[dict[str, object]] = []
    missing: list[str] = []
    for relative in ARTIFACTS:
        path = root / relative
        if not path.exists():
            missing.append(relative)
            continue
        if not path.resolve().is_relative_to(root):
            raise ValueError(f"Artifact escapes Suite root through a link: {path}")
        data = read_bounded(path)
        artifact = identity(path, data)
        artifact["relative_path"] = relative
        if data.startswith(b"MZ"):
            try:
                artifact["pe"] = _pe_metadata(data)
            except pefile.PEFormatError as error:
                artifact["pe_error"] = str(error)
        elif data.startswith(b"\x7fELF"):
            artifact["container"] = "ELF"
        else:
            artifact["container"] = "JSON" if path.suffix == ".json" else "unclassified"
        artifacts.append(artifact)
    return {
        "schema": "valeton-lab.suite-inventory.v1",
        "suite_root": str(root),
        "mode": "static_file_reads_only",
        "artifacts": artifacts,
        "missing": missing,
        "limits": [
            "Only listed artifacts are inventoried; this is not a full installation audit.",
            "A library or symbol name does not prove use in the GP-150 preset serializer.",
            "No firmware version or connected device identity is inferred.",
        ],
    }
