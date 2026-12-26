"""Local asset imports preserve provenance and never install on a device."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, replace
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.rig_research import workbench_cli
from fretwise.rig_research.workbench import Workbench
from fretwise.tone3000.library import ModelRecord
from tests.test_devices_headrush_core import FakeWriteTransport, _plan_and_catalog


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("No Core access during local import")


@dataclass
class Case:
    root: Path
    library: Path
    sidecar: Path
    asset: Path
    catalog: Path
    store: Path
    bench: Workbench
    parent: dict[str, object]


@pytest.fixture
def case(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Case:
    monkeypatch.setattr(workbench_cli, "CoreClient", _forbidden)
    monkeypatch.setattr(workbench_cli, "CoreWriteClient", _forbidden)
    _, catalog = _plan_and_catalog(FakeWriteTransport())
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(catalog.to_json()), encoding="utf-8")
    library = tmp_path / "Tone3000"
    (library / "nam").mkdir(parents=True)
    (library / "index").mkdir()
    asset = library / "nam/test.nam"
    raw = b'{"version":"0.5.0","weights":[]}'
    asset.write_bytes(raw)
    record = ModelRecord(
        tone_id="42", model_id="7", model_format="nam", filename=asset.name,
        sha256=hashlib.sha256(raw).hexdigest(), size_bytes=len(raw),
        tone_title="Synthetic fixture", creator="QA", license_name="CC0",
        architecture_version="1", size="standard",
        public_url="https://www.tone3000.com/tones/42",
        downloaded_at="2026-10-19T12:00:00+00:00",
        devices={"headrush-core": True},
    )
    sidecar = library / "index/42__7.json"
    sidecar.write_text(json.dumps(record.to_payload()), encoding="utf-8")
    store = tmp_path / "store"
    bench = Workbench(store, catalog)
    return Case(tmp_path, library, sidecar, asset, catalog_path, store, bench, bench.resources())


def _snapshot(root: Path) -> dict[str, bytes]:
    return {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}


def _args(case: Case, output: Path) -> list[str]:
    return [
        "import-tone3000", str(case.parent["id"]), "--library", str(case.library),
        "--sidecar", str(case.sidecar), "--catalog", str(case.catalog),
        "--store", str(case.store), "--output", str(output),
    ]


def test_import_saves_child_and_provenance_without_promoting_device_presence(case: Case) -> None:
    before = _snapshot(case.library)
    parent_before = case.bench.artifacts.load(str(case.parent["id"]))
    result = case.bench.import_tone3000_assets(
        str(case.parent["id"]), library_root=case.library, sidecars=[case.sidecar],
    )
    imported = _d(result["import"])
    child = _d(result["resources"])
    report = _d(imported["document"])
    entry = _d(cast(list[object], report["entries"])[0])
    asset = _d(cast(list[object], _d(child["document"])["assets"])[0])
    assert child["parentId"] == case.parent["id"]
    assert _d(child["dependencies"])["importArtifact"] == imported["id"]
    assert report["nativeReady"] is False
    assert entry["localContentVerified"] is True
    assert entry["presentOnDevice"] is None
    assert asset["availability"] == "unknown"
    assert _d(asset["metadata"])["calibration"] is None
    assert _d(entry["declared"])["creator"] == "QA"
    assert _d(entry["declared"])["license"] == "CC0"
    assert case.bench.artifacts.load(str(case.parent["id"])) == parent_before
    assert _snapshot(case.library) == before


def test_same_selected_content_reuses_artifacts_and_retains_archive_after_file_move(
    case: Case,
) -> None:
    first = case.bench.import_tone3000_assets(
        str(case.parent["id"]), library_root=case.library, sidecars=[case.sidecar],
    )
    before = _snapshot(case.store)
    second = case.bench.import_tone3000_assets(
        str(case.parent["id"]), library_root=case.library, sidecars=[case.sidecar],
    )
    assert first == second
    assert _snapshot(case.store) == before
    case.asset.rename(case.asset.with_suffix(".moved"))
    imported = _d(first["import"])
    assert case.bench.artifacts.load(str(imported["id"]), kind="asset-import") == imported
    with pytest.raises((ValueError, OSError)):
        case.bench.import_tone3000_assets(
            str(case.parent["id"]), library_root=case.library, sidecars=[case.sidecar],
        )


def test_cli_imports_using_actual_workbench_and_refuses_existing_output(case: Case) -> None:
    output = case.root / "import.json"
    result = CliRunner().invoke(workbench_cli.rig_workbench, _args(case, output))
    assert result.exit_code == 0, result.output
    assert "Présence sur le Core non établie" in result.output
    document = json.loads(output.read_bytes())
    assert document["resources"]["parentId"] == case.parent["id"]
    before = output.read_bytes()
    again = CliRunner().invoke(workbench_cli.rig_workbench, _args(case, output))
    assert again.exit_code != 0
    assert output.read_bytes() == before


def test_cli_accepts_paths_relative_to_current_directory(
    case: Case, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(case.root)
    arguments = [
        "import-tone3000", str(case.parent["id"]), "--library", "Tone3000",
        "--sidecar", "Tone3000/index/42__7.json", "--catalog", "catalog.json",
        "--store", "store", "--output", "relative-result.json",
    ]
    result = CliRunner().invoke(workbench_cli.rig_workbench, arguments)
    assert result.exit_code == 0, result.output
    document = json.loads((case.root / "relative-result.json").read_bytes())
    assert document["resources"]["parentId"] == case.parent["id"]


@pytest.mark.parametrize("target", ["library", "sidecar", "asset", "store"])
def test_cli_protects_library_and_immutable_store(case: Case, target: str) -> None:
    output = {
        "library": case.library / "import.json", "sidecar": case.sidecar,
        "asset": case.asset, "store": case.store / "import.json",
    }[target]
    before = _snapshot(case.root)
    result = CliRunner().invoke(workbench_cli.rig_workbench, _args(case, output))
    assert result.exit_code != 0
    assert _snapshot(case.root) == before


@pytest.mark.parametrize("store_inside_library", [True, False])
def test_workbench_refuses_overlapping_library_and_store(
    case: Case, store_inside_library: bool,
) -> None:
    store = case.library / "store" if store_inside_library else case.root
    bench = Workbench(store, case.bench.catalog)
    parent = bench.resources()
    before = _snapshot(case.root)
    with pytest.raises(ValueError, match="séparés"):
        bench.import_tone3000_assets(
            str(parent["id"]), library_root=case.library, sidecars=[case.sidecar],
        )
    assert _snapshot(case.root) == before


def test_altered_file_fails_before_any_artifact_is_added(case: Case) -> None:
    case.asset.write_bytes(b"changed")
    before = _snapshot(case.store)
    output = case.root / "result.json"
    result = CliRunner().invoke(workbench_cli.rig_workbench, _args(case, output))
    assert result.exit_code != 0
    assert not output.exists()
    assert _snapshot(case.store) == before


def test_local_path_import_is_not_exposed_by_http_dispatch(case: Case) -> None:
    before = _snapshot(case.store)
    with pytest.raises(ValueError):
        case.bench.dispatch("import-tone3000", {"library": str(case.library)})
    assert _snapshot(case.store) == before


def test_wrong_catalog_is_rejected_before_import(case: Case) -> None:
    case.bench.catalog = replace(
        case.bench.catalog, module_types=(*case.bench.catalog.module_types, "Extra"),
    )
    before = _snapshot(case.store)
    with pytest.raises(ValueError, match="table de modèles"):
        case.bench.import_tone3000_assets(
            str(case.parent["id"]), library_root=case.library, sidecars=[case.sidecar],
        )
    assert _snapshot(case.store) == before
