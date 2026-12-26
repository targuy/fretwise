"""Local bytes become unresolved resources, never an installed native asset."""

from __future__ import annotations

import hashlib
import json
import socket
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import BlockSchema, Catalog, ParamSchema
from fretwise.rig_research import tone3000_assets as module
from fretwise.rig_research.resources import (
    content_hash,
    resolve_resources,
    resources_from_catalog,
    validate_resources_document,
)
from fretwise.tone3000.library import ModelRecord


def _case(tmp_path: Path, *, kind: str = "nam") -> tuple[dict[str, object], Path, Path, Path]:
    catalog = Catalog(
        "fretwise.device.catalog.headrush-core.v1",
        "5.2",
        "Core",
        "HV01",
        ("None", "Amp"),
        ("Amps",),
        (BlockSchema("Amp", "/Evil/Engine/Patch/Amp", (ParamSchema("On", "boolean"),)),),
    )
    resources = resources_from_catalog(catalog)
    root = tmp_path / "Tone3000"
    (root / "index").mkdir(parents=True)
    (root / kind).mkdir()
    # Neither payload is claimed to be parsed, calibrated or compatible DSP data.
    content = b'{"architecture":"declared only","weights":[0.1]}' if kind == "nam" else b"RIFFlocal"
    file = root / kind / ("creator__tone__model.nam" if kind == "nam" else "cab.wav")
    file.write_bytes(content)
    record = ModelRecord(
        "4242",
        "m-77",
        kind,
        file.name,
        hashlib.sha256(content).hexdigest(),
        len(content),
        tone_title="Published title",
        creator="Published creator",
        license_name="Declared licence",
        architecture_version="2",
        size="lite",
        public_url="https://www.tone3000.com/tones/4242",
        downloaded_at="2026-10-18T08:00:00+00:00",
        devices={"headrush-core": True},
    )
    sidecar = root / "index" / "4242__m-77.json"
    sidecar.write_text(json.dumps(record.to_payload()), encoding="utf-8")
    return resources, root, sidecar, file


def _build(case: tuple[dict[str, object], Path, Path, Path]) -> dict[str, object]:
    resources, root, sidecar, _ = case
    return module.build_tone3000_import(resources, library_root=root, sidecars=[sidecar])


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _edit(path: Path, **changes: object) -> None:
    row = json.loads(path.read_bytes())
    row.update(changes)
    path.write_text(json.dumps(row), encoding="utf-8")


def _seal(report: dict[str, object]) -> None:
    report["importHash"] = content_hash({k: v for k, v in report.items() if k != "importHash"})


@pytest.fixture(autouse=True)
def _offline(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("This bridge must not use a network")

    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(socket, "getaddrinfo", forbidden)


@pytest.mark.parametrize("kind", ["nam", "ir"])
def test_local_bytes_import_retains_metadata_without_hardware_or_readiness(
    tmp_path: Path, kind: str
) -> None:
    case = _case(tmp_path, kind=kind)
    resources, _, sidecar, file = case
    original = deepcopy(resources)
    raw = {p: p.read_bytes() for p in (sidecar, file)}
    report = _build(case)
    assert module.validate_tone3000_import(report) == []
    child = _d(report["resources"])
    assert validate_resources_document(child) == []
    asset = _d(cast(list[object], child["assets"])[0])
    entry = _d(cast(list[object], report["entries"])[0])
    assert asset["contentHash"] == hashlib.sha256(raw[file]).hexdigest()
    assert asset["availability"] == "unknown"
    assert asset["metadata"] == {
        "role": "unknown",
        "quality": "unknown",
        "calibration": None,
        "residentUnits": 1,
    }
    assert _d(asset["provenance"])["capturedAt"] is None
    assert entry["declared"] == json.loads(raw[sidecar])
    assert entry["localContentVerified"] is True and entry["presentOnDevice"] is None
    assert report["nativeReady"] is False
    assert resolve_resources(child, asset_ids=[str(asset["id"])])["unknown"] == [asset["id"]]
    assert resources == original and all(p.read_bytes() == content for p, content in raw.items())
    assert _build(case) == report


def test_doc_validator_does_not_touch_sources_or_imply_freshness(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    report = _build(_case(tmp_path))

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("Historical validation must not reread files")

    monkeypatch.setattr(Path, "open", forbidden)
    monkeypatch.setattr(Path, "stat", forbidden)
    monkeypatch.setattr(Path, "lstat", forbidden)
    assert module.validate_tone3000_import(report) == []


def test_missing_optional_metadata_stays_null_and_is_not_invented(tmp_path: Path) -> None:
    case = _case(tmp_path)
    _edit(
        case[2],
        creator=None,
        license=None,
        public_url=None,
        downloaded_at=None,
        architecture_version=None,
        size=None,
    )
    report = _build(case)
    declared = _d(_d(cast(list[object], report["entries"])[0])["declared"])
    assert all(
        declared[key] is None for key in ("creator", "license", "public_url", "downloaded_at")
    )


@pytest.mark.parametrize(
    "change",
    [
        {"size_bytes": True},
        {"size_bytes": "12"},
        {"size_bytes": 0},
        {"tone_id": 42},
        {"devices": {"headrush-core": "true"}},
        {"source": "other"},
        {"format": "clo"},
        {"architecture_version": 2},
        {"downloaded_at": "2026-10-18T00:00:00"},
        {"public_url": "https://secret@www.tone3000.com/tones/1"},
        {"public_url": "https://other.example/tones/1"},
        {"unexpected": True},
    ],
)
def test_sidecar_types_and_shape_never_coerce(tmp_path: Path, change: dict[str, object]) -> None:
    case = _case(tmp_path)
    _edit(case[2], **change)
    with pytest.raises(ValueError):
        _build(case)


@pytest.mark.parametrize(
    "fragment",
    [
        '"source":"tone3000","source":"tone3000"',
        '"source":NaN',
        '"source":1e999',
    ],
)
def test_invalid_json_never_imports_even_when_last_duplicate_matches(
    tmp_path: Path, fragment: str
) -> None:
    case = _case(tmp_path)
    raw = case[2].read_text()
    case[2].write_text(raw[:-1] + "," + fragment + "}")
    with pytest.raises(ValueError):
        _build(case)


@pytest.mark.parametrize(
    "filename", ["../secret.nam", "x:y.nam", "C:\\private.nam", "CON.nam", "other.wav"]
)
def test_asset_path_escape_ads_reserved_and_wrong_extension_refused(
    tmp_path: Path, filename: str
) -> None:
    case = _case(tmp_path)
    _edit(case[2], filename=filename)
    with pytest.raises(ValueError):
        _build(case)


@pytest.mark.parametrize("fault", ["hash", "size", "missing"])
def test_file_bytes_must_match_declaration(tmp_path: Path, fault: str) -> None:
    case = _case(tmp_path)
    if fault == "hash":
        _edit(case[2], sha256="0" * 64)
    elif fault == "size":
        _edit(case[2], size_bytes=case[3].stat().st_size + 1)
    else:
        case[3].unlink()
    with pytest.raises((ValueError, OSError)):
        _build(case)


def test_selection_is_explicit_unique_and_confined(tmp_path: Path) -> None:
    resources, root, sidecar, _ = _case(tmp_path)
    for chosen in (
        [],
        [sidecar, sidecar],
        [sidecar] * (module.MAX_SIDECARS + 1),
        [root / "index" / ".." / "index" / sidecar.name],
    ):
        with pytest.raises(ValueError):
            module.build_tone3000_import(resources, library_root=root, sidecars=chosen)
    outside = tmp_path / "outside.json"
    outside.write_bytes(sidecar.read_bytes())
    with pytest.raises(ValueError):
        module.build_tone3000_import(resources, library_root=root, sidecars=[outside])


@pytest.mark.parametrize(
    "constant", ["MAX_ASSET_BYTES", "MAX_TOTAL_ASSET_BYTES", "MAX_SIDECAR_BYTES"]
)
def test_import_obeys_each_size_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, constant: str
) -> None:
    case = _case(tmp_path)
    monkeypatch.setattr(module, constant, 3)
    with pytest.raises(ValueError):
        _build(case)


def test_existing_identical_asset_is_reused_but_conflict_is_refused(tmp_path: Path) -> None:
    case = _case(tmp_path)
    first = _build(case)
    parent = _d(first["resources"])
    second = module.build_tone3000_import(parent, library_root=case[1], sidecars=[case[2]])
    assert len(cast(list[object], _d(second["resources"])["assets"])) == 1
    assert second["parentResourcesHash"] == content_hash(parent)
    _edit(case[2], creator="Changed claim")
    with pytest.raises(ValueError, match="Conflit"):
        module.build_tone3000_import(parent, library_root=case[1], sidecars=[case[2]])


@pytest.mark.parametrize("target", ["file", "sidecar", "parent"])
def test_modification_before_final_recheck_cannot_return_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    case = _case(tmp_path)
    read = module._read
    calls = 0

    def changing(path: Path, limit: int, *, keep: bool = False) -> tuple[str, int, bytes]:
        nonlocal calls
        result = read(path, limit, keep=keep)
        calls += 1
        if calls == 2:
            if target == "parent":
                case[0]["limitations"] = ["changed"]
            else:
                file = case[3] if target == "file" else case[2]
                file.write_bytes(file.read_bytes() + b" ")
        return result

    monkeypatch.setattr(module, "_read", changing)
    with pytest.raises(ValueError):
        _build(case)


@pytest.mark.parametrize("fault", ["availability", "device", "native", "role", "units", "pins"])
def test_resealed_report_cannot_promote_or_drop_local_evidence(tmp_path: Path, fault: str) -> None:
    report = _build(_case(tmp_path))
    asset = _d(cast(list[object], _d(report["resources"])["assets"])[0])
    entry = _d(cast(list[object], report["entries"])[0])
    if fault == "availability":
        asset["availability"] = "known"
    elif fault == "device":
        entry["presentOnDevice"] = True
    elif fault == "native":
        report["nativeReady"] = True
    elif fault == "role":
        _d(asset["metadata"])["role"] = "amp_only"
    elif fault == "units":
        _d(asset["metadata"])["residentUnits"] = 2
    else:
        report["proofFiles"] = []
    _seal(report)
    assert module.validate_tone3000_import(report)
