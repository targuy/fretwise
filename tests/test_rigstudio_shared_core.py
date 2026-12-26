"""Rig Studio runs this repository's HeadRush engine as-is: guard that contract.

``RigStudioApp/native/worker.py`` imports ``fretwise.*`` straight from ``src/``
and is frozen by PyInstaller without FastAPI, numpy or any score parser. These
tests fail in the FretWise suite, before a broken worker is ever packaged, when:

* an engine module starts needing a third-party package;
* an engine change breaks the worker's own test suite;
* the firmware catalog shipped with the worker drifts from its capture.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest

from fretwise.devices.headrush_core import (
    GENERATED_PREFIX,
    OWNED_PREFIXES,
    STUDIO_PREFIX,
    Catalog,
)
from fretwise.devices.headrush_core.plan import FILE_INVENTORY_SCHEMA, file_inventory_index

REPOSITORY = Path(__file__).resolve().parents[1]
APP = REPOSITORY / "RigStudioApp"

needs_rig_studio = pytest.mark.skipif(
    not (APP / "native" / "worker.py").is_file(),
    reason="RigStudioApp is not part of this checkout",
)


def _python(*arguments: str, cwd: Path) -> subprocess.CompletedProcess[str]:
    """Run this interpreter and capture its output as text."""
    return subprocess.run(
        [sys.executable, *arguments],
        cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False,
    )


@needs_rig_studio
def test_shared_core_imported_without_site_packages_loads() -> None:
    done = _python(str(APP / "scripts" / "shared-core.py"), "--check", cwd=REPOSITORY)
    assert done.returncode == 0, done.stderr or done.stdout
    assert '"sharedCoreVerified": true' in done.stdout


@needs_rig_studio
def test_worker_suite_against_repository_engine_passes() -> None:
    done = _python("-m", "unittest", "test_worker", "test_file_inventory", cwd=APP / "native")
    assert done.returncode == 0, done.stderr[-4000:]


@needs_rig_studio
def test_worker_catalog_projection_matches_capture() -> None:
    done = _python(str(APP / "scripts" / "project-catalog.py"), "--check", cwd=REPOSITORY)
    assert done.returncode == 0, done.stderr or done.stdout


def test_owned_prefixes_cover_fretwise_and_rig_studio_only() -> None:
    assert OWNED_PREFIXES == (GENERATED_PREFIX, STUDIO_PREFIX)
    assert (GENERATED_PREFIX, STUDIO_PREFIX) == ("#FW - ", "#RS ")


def _inventory(device: dict[str, str]) -> dict[str, object]:
    return {
        "schemaVersion": FILE_INVENTORY_SCHEMA,
        "device": device,
        "entries": [{"kind": "file", "fileType": 2, "path": "User/test.wav"}],
    }


def _catalog(device_name: str) -> Catalog:
    stub = SimpleNamespace(app_version="5.2.0", device_name=device_name, product="HV01")
    return cast(Catalog, stub)


def test_file_inventory_index_unit_catalog_other_unit_rejected() -> None:
    device = {"app_version": "5.2.0", "device_name": "Other Core", "product": "HV01"}
    _, errors = file_inventory_index(_inventory(device), _catalog("My Core"))
    assert any("device.device_name='Other Core'" in error for error in errors)


def test_file_inventory_index_firmware_catalog_any_named_unit_accepted() -> None:
    device = {"app_version": "5.2.0", "device_name": "Other Core", "product": "HV01"}
    pairs, errors = file_inventory_index(_inventory(device), _catalog(""))
    assert errors == []
    assert pairs == frozenset({(2, "User/test.wav")})


def test_file_inventory_index_firmware_catalog_unnamed_unit_rejected() -> None:
    device = {"app_version": "5.2.0", "device_name": " ", "product": "HV01"}
    _, errors = file_inventory_index(_inventory(device), _catalog(""))
    assert errors == ["l'inventaire doit identifier device.device_name"]


def test_file_inventory_index_firmware_catalog_other_product_rejected() -> None:
    device = {"app_version": "5.2.0", "device_name": "Other Core", "product": "HV02"}
    _, errors = file_inventory_index(_inventory(device), _catalog(""))
    assert any("device.product='HV02'" in error for error in errors)
