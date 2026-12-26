"""Independent adversarial checks for the local-only Tone3000 resource bridge."""

from __future__ import annotations

import hashlib
import json
import os
import socket
from collections.abc import Iterator
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import tone3000_assets as module
from fretwise.rig_research.resources import content_hash, resolve_resources
from fretwise.tone3000.client import Tone3000Client
from fretwise.tone3000.library import ModelRecord, Tone3000Library
from tests.test_rig_tone3000_assets import _build, _case

Case = tuple[dict[str, object], Path, Path, Path]


def _row(case: Case) -> dict[str, object]:
    return cast(dict[str, object], json.loads(case[2].read_bytes()))


def _write(case: Case, row: dict[str, object]) -> None:
    case[2].write_text(json.dumps(row), encoding="utf-8")


def _second(case: Case) -> Path:
    row = _row(case)
    row.update(model_id="second", filename="second.nam")
    content = case[3].read_bytes()
    (case[1] / "nam" / "second.nam").write_bytes(content)
    sidecar = case[1] / "index" / "second.json"
    sidecar.write_text(json.dumps(row), encoding="utf-8")
    return sidecar


def _reseal(report: dict[str, object]) -> None:
    report["importHash"] = content_hash({k: v for k, v in report.items() if k != "importHash"})


def test_local_bytes_and_installation_declaration_do_not_resolve_core_asset(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path)
    row = _row(case)
    row.update(devices={"headrush-core": True}, architecture_version="2", size="full")
    _write(case, row)
    before = deepcopy(case[0])
    files = {p: p.read_bytes() for p in case[1].rglob("*") if p.is_file()}

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("network, device and permissive library readers are forbidden")

    for owner, name in (
        (socket, "create_connection"),
        (socket.socket, "connect"),
        (CoreClient, "__init__"),
        (Tone3000Client, "__init__"),
        (Tone3000Library, "records"),
        (ModelRecord, "from_payload"),
    ):
        monkeypatch.setattr(owner, name, forbidden)
    report = _build(case)
    entry = report["entries"][0]
    child = report["resources"]
    asset = next(a for a in child["assets"] if a["id"] == entry["assetId"])
    resolution = resolve_resources(child, asset_ids=[asset["id"]])
    assert resolution["ready"] is False
    assert asset["id"] in resolution["unknown"]
    assert entry["localContentVerified"] is True
    assert entry["presentOnDevice"] is None
    assert asset["availability"] == "unknown"
    assert asset["metadata"]["role"] == asset["metadata"]["quality"] == "unknown"
    assert asset["metadata"]["calibration"] is None
    assert asset["contentHash"] == hashlib.sha256(case[3].read_bytes()).hexdigest()
    assert report["nativeReady"] is False
    assert case[0] == before and child is not case[0]
    assert all(p.read_bytes() == data for p, data in files.items())


def test_selected_corruption_aborts_whole_import_without_changing_parent(tmp_path: Path) -> None:
    case = _case(tmp_path)
    second = _second(case)
    second.write_text('{"broken":', encoding="utf-8")
    before = deepcopy(case[0])
    assert _build(case)["entries"]  # Unselected corruption is not silently auto-imported.
    with pytest.raises(ValueError):
        module.build_tone3000_import(case[0], library_root=case[1], sidecars=[case[2], second])
    assert case[0] == before


@pytest.mark.parametrize(
    "raw_fragment",
    [
        '"size_bytes": true',
        '"size_bytes": "1"',
        '"size_bytes": 1e999',
        '"devices": {"core": "false"}',
        '"devices": {"core": 0}',
        '"model_id": 123',
        '"sha256": "zero", "sha256": "zero"',
    ],
)
def test_selected_json_never_uses_coercive_library_decoder(
    tmp_path: Path,
    raw_fragment: str,
) -> None:
    case = _case(tmp_path)
    key = raw_fragment.split('"')[1]
    row = _row(case)
    row.pop(key)
    encoded = json.dumps(row)[:-1] + ", " + raw_fragment + "}"
    case[2].write_text(encoded, encoding="utf-8")
    with pytest.raises(ValueError):
        _build(case)


def test_sidecar_ads_is_rejected_before_any_asset_read(tmp_path: Path) -> None:
    case = _case(tmp_path)
    ads = case[2].with_name(case[2].name + ":hidden.json")
    with pytest.raises(ValueError):
        module.build_tone3000_import(case[0], library_root=case[1], sidecars=[ads])


def test_reparse_asset_directory_cannot_escape_library(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path)
    original = Path.lstat

    def reparse(path: Path) -> object:
        value = original(path)
        if path == case[3].parent:
            return SimpleNamespace(st_mode=value.st_mode, st_file_attributes=0x400)
        return value

    monkeypatch.setattr(Path, "lstat", reparse)
    with pytest.raises(ValueError, match="analyse|reparse"):
        _build(case)


def test_hardlinked_asset_is_not_admitted(tmp_path: Path) -> None:
    case = _case(tmp_path)
    os.link(case[3], tmp_path / "second-link.nam")
    with pytest.raises(ValueError, match="lien|link"):
        _build(case)


def test_selection_count_checked_before_opening_files(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path)
    monkeypatch.setattr(module, "MAX_SIDECARS", 1)

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("selection bound must precede file reads")

    monkeypatch.setattr(module, "_read", forbidden)
    with pytest.raises(ValueError):
        module.build_tone3000_import(case[0], library_root=case[1], sidecars=[case[2], case[2]])


def test_total_byte_budget_is_not_reset_for_second_selected_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path)
    second = _second(case)
    monkeypatch.setattr(module, "MAX_TOTAL_ASSET_BYTES", len(case[3].read_bytes()))
    with pytest.raises(ValueError, match="cumul|Budget|limite"):
        module.build_tone3000_import(case[0], library_root=case[1], sidecars=[case[2], second])


def test_out_of_contract_generator_is_refused_without_consumption(tmp_path: Path) -> None:
    case = _case(tmp_path)
    consumed = False

    def lazy_selection() -> Iterator[Path]:
        nonlocal consumed
        consumed = True
        yield case[2]

    with pytest.raises(ValueError):
        module.build_tone3000_import(
            case[0],
            library_root=case[1],
            sidecars=lazy_selection(),
        )
    assert consumed is False


@pytest.mark.parametrize("target", ["sidecar", "asset", "parent"])
def test_mid_import_changes_prevent_success(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    target: str,
) -> None:
    case = _case(tmp_path)
    original = module._read
    changed = False

    def changing_read(path: Path, limit: int, *, keep: bool = False) -> tuple[str, int, bytes]:
        nonlocal changed
        result = original(path, limit, keep=keep)
        if path == case[3] and not changed:
            changed = True
            if target == "sidecar":
                row = _row(case)
                row["creator"] = "Changed while hashing"
                _write(case, row)
            elif target == "asset":
                case[3].write_bytes(b"x" * len(case[3].read_bytes()))
            else:
                case[0]["capturedAt"] = "2030-01-01T00:00:00Z"
        return result

    monkeypatch.setattr(module, "_read", changing_read)
    with pytest.raises(ValueError, match="modifi|diff|Source|Inventaire"):
        _build(case)


def test_file_replaced_between_stat_and_open_is_refused(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path)
    original = Path.open
    replaced = False

    def replace_then_open(path: Path, *args: object, **kwargs: object) -> object:
        nonlocal replaced
        if path == case[3] and not replaced:
            replaced = True
            payload = path.read_bytes()
            path.rename(path.with_suffix(".previous"))
            path.write_bytes(payload)
        return original(path, *args, **kwargs)

    monkeypatch.setattr(Path, "open", replace_then_open)
    with pytest.raises(ValueError, match="ouverture|replac"):
        _build(case)


def test_changed_content_for_existing_tone_identity_does_not_overwrite_parent(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    parent = _build(case)["resources"]
    before = deepcopy(parent)
    changed = b"different valid local bytes"
    case[3].write_bytes(changed)
    row = _row(case)
    row.update(sha256=hashlib.sha256(changed).hexdigest(), size_bytes=len(changed))
    _write(case, row)
    with pytest.raises(ValueError, match="Conflit"):
        module.build_tone3000_import(parent, library_root=case[1], sidecars=[case[2]])
    assert parent == before


@pytest.mark.parametrize("claim", ["nativeReady", "presentOnDevice", "availability", "quality"])
def test_resealed_report_cannot_promote_local_asset(tmp_path: Path, claim: str) -> None:
    report = _build(_case(tmp_path))
    entry = report["entries"][0]
    asset = next(a for a in report["resources"]["assets"] if a["id"] == entry["assetId"])
    if claim == "nativeReady":
        report[claim] = True
    elif claim == "presentOnDevice":
        entry[claim] = True
    elif claim == "availability":
        asset[claim] = "known"
    else:
        asset["metadata"][claim] = "A2Full"
    _reseal(report)
    assert module.validate_tone3000_import(report)


def test_historical_report_validation_does_not_reread_or_claim_current_presence(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path)
    report = _build(case)
    case[3].write_bytes(b"changed after completed import")

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("historical documentation validation must not perform file I/O")

    monkeypatch.setattr(Path, "open", forbidden)
    assert module.validate_tone3000_import(report) == []
    assert report["entries"][0]["presentOnDevice"] is None
    assert any("not a current device reading" in item for item in report["limitations"])
