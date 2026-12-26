"""CLI boundaries exercise real local orchestration and a read-only fake device."""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner, Result

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.devices.headrush_core.client import DeviceError
from fretwise.rig_research import workbench_cli as module
from fretwise.rig_research.dossier import decode_document
from fretwise.rig_research.research_workflow import validate_research_request
from fretwise.rig_research.resources import validate_resources_document
from fretwise.rig_research.workbench import Workbench
from tests.test_devices_headrush_core import FakeWriteTransport, _plan_and_catalog
from tests.test_rig_research_context import _write_gp
from tests.test_rig_resources import PassiveTransport


def _d(value: object) -> dict[str, object]:
    return cast(dict[str, object], value)


def _l(value: object) -> list[object]:
    return cast(list[object], value)


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("No network or device construction allowed for offline run")


@dataclass
class _Setup:
    root: Path
    catalog_path: Path
    catalog: Catalog
    store: Path
    workbench: Workbench
    dossier: dict[str, object]
    resources: dict[str, object]
    brief: dict[str, object]


@pytest.fixture
def setup(tmp_path: Path) -> _Setup:
    _, catalog = _plan_and_catalog(FakeWriteTransport())
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(catalog.to_json()), encoding="utf-8")
    store = tmp_path / "store"
    workbench = Workbench(store, catalog)
    source = _write_gp(tmp_path / "synthetic.gp")
    dossier, _ = workbench.dossiers.extract(
        source.read_bytes(),
        source.name,
        artist="QA",
        title="Reference",
        version="Studio",
        part="Lead",
        track_id=42,
    )
    resources = workbench.resources()
    brief = workbench.template(str(dossier["id"]))
    _d(brief["player"]).update({"guitar": "Synthetic", "pickups": "Bridge", "monitoring": "FRFR"})
    return _Setup(tmp_path, catalog_path, catalog, store, workbench, dossier, resources, brief)


def _run(setup: _Setup, action: str, payload: object, *, output: Path | None = None) -> Result:
    request = setup.root / "request.json"
    request.write_text(json.dumps(payload), encoding="utf-8")
    output = output or setup.root / "output.json"
    return CliRunner().invoke(
        module.rig_workbench,
        [
            "run",
            action,
            str(request),
            "--catalog",
            str(setup.catalog_path),
            "--store",
            str(setup.store),
            "--output",
            str(output),
        ],
    )


def _output(setup: _Setup) -> dict[str, object]:
    return decode_document((setup.root / "output.json").read_bytes())


def _snapshot(root: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(root)): path.read_bytes() for path in root.rglob("*") if path.is_file()
    }


def test_run_resources_and_template_use_actual_store_without_transport(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "CoreClient", _forbidden)
    before = setup.catalog_path.read_bytes()
    response = _run(setup, "resources", {"document": None, "parentId": None})
    assert response.exit_code == 0, response.output
    record = _output(setup)
    assert record == setup.resources
    assert "Aucune écriture appareil ni validation sonore" in response.output
    response = _run(setup, "template", {"dossierId": setup.dossier["id"]})
    assert response.exit_code == 0, response.output
    assert _output(setup)["schemaVersion"] == "tone.brief.v1"
    assert setup.catalog_path.read_bytes() == before


def test_run_design_simulate_and_qualification_remain_offline(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "CoreClient", _forbidden)
    response = _run(
        setup,
        "design",
        {
            "dossierId": setup.dossier["id"],
            "resourceId": setup.resources["id"],
            "brief": setup.brief,
            "parentId": None,
        },
    )
    assert response.exit_code == 0, response.output
    design = _output(setup)
    candidates = _l(_d(design["document"])["candidates"])
    assert candidates
    for row in candidates:
        assert _d(row)["hardwareReady"] is False
    candidate = _d(candidates[0])
    configuration = _d(_l(candidate["configurations"])[0])
    intent = _d(configuration["performance"])
    scene = _d(_l(intent["scenes"])[0])
    response = _run(
        setup, "simulate", {"intent": intent, "actions": [{"kind": "scene", "id": scene["id"]}]}
    )
    assert response.exit_code == 0, response.output
    assert _d(_output(setup)["final"])["sceneId"] == scene["id"]
    response = _run(
        setup,
        "qualification",
        {
            "designId": design["id"],
            "candidateId": candidate["id"],
            "configurationId": configuration["id"],
        },
    )
    assert response.exit_code == 0, response.output
    qualification = _output(setup)
    assert qualification["authorizationReady"] is qualification["hardwareVerified"] is False
    assert qualification["targetRigId"] is qualification["backup"] is None


def test_run_research_packet_and_manual_import_preserve_original_dossier(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "CoreClient", _forbidden)
    response = _run(setup, "research-request", {"dossierId": setup.dossier["id"]})
    assert response.exit_code == 0, response.output
    packet = _output(setup)
    assert validate_research_request(packet) == []
    result = {
        "schemaVersion": "rig.research.result.v1",
        "requestHash": packet["requestHash"],
        "dependencyHash": packet["dependencyHash"],
        "reference": _d(setup.dossier["context"])["reference"],
        "calls": [
            {
                "id": "offline-declaration",
                "moduleId": "musical_context",
                "provider": "declared-only",
                "model": "fixture",
                "operation": "generation",
                "createdAt": None,
                "webSearch": False,
                "searchCount": 0,
                "inputTokens": 100,
                "outputTokens": 10,
                "sources": [],
            }
        ],
        "claims": [],
        "limitations": ["Synthetic import without any actual provider call"],
    }
    response = _run(
        setup,
        "research-import",
        {"dossierId": setup.dossier["id"], "request": packet, "result": result},
    )
    assert response.exit_code == 0, response.output
    imported = _output(setup)
    assert imported["id"] != setup.dossier["id"]
    assert setup.workbench.dossiers.load(str(setup.dossier["id"])) == setup.dossier
    assert setup.workbench.dossiers.load(str(imported["id"])) == imported


@pytest.mark.parametrize("target", ["request", "catalog", "store"])
def test_output_cannot_overwrite_source_or_immutable_store(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
    target: str,
) -> None:
    monkeypatch.setattr(module, "Workbench", _forbidden)
    request = setup.root / "request.json"
    output = {
        "request": request,
        "catalog": setup.catalog_path,
        "store": setup.store / "overwrite.json",
    }[target]
    before = _snapshot(setup.store)
    catalog_before = setup.catalog_path.read_bytes()
    response = _run(setup, "resources", {"document": None, "parentId": None}, output=output)
    assert response.exit_code != 0
    assert "Error:" in response.output
    assert _snapshot(setup.store) == before and setup.catalog_path.read_bytes() == catalog_before


@pytest.mark.parametrize(
    "raw",
    [
        b'{"document":null,"document":{}}',
        b'{"document":NaN}',
        b"[]",
        b"\xff",
    ],
)
def test_invalid_raw_request_fails_before_dispatch_and_preserves_existing_output(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
    raw: bytes,
) -> None:
    monkeypatch.setattr(module, "Workbench", _forbidden)
    request, output = setup.root / "bad.json", setup.root / "output.json"
    request.write_bytes(raw)
    output.write_bytes(b"previous-output")
    before = _snapshot(setup.store)
    response = CliRunner().invoke(
        module.rig_workbench,
        [
            "run",
            "resources",
            str(request),
            "--catalog",
            str(setup.catalog_path),
            "--store",
            str(setup.store),
            "--output",
            str(output),
        ],
    )
    assert response.exit_code != 0
    assert "Error:" in response.output
    assert output.read_bytes() == b"previous-output" and _snapshot(setup.store) == before


def test_unknown_fields_fail_without_success_message_or_new_store_entry(setup: _Setup) -> None:
    before = _snapshot(setup.store)
    response = _run(setup, "resources", {"document": None, "parentId": None, "apply": True})
    assert response.exit_code != 0
    assert "Résultat :" not in response.output
    assert _snapshot(setup.store) == before


def test_run_refuses_source_file_over_budget_before_dispatch(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "MAX_DOCUMENT_BYTES", 4)
    monkeypatch.setattr(module, "Workbench", _forbidden)
    response = _run(setup, "resources", {"document": None, "parentId": None})
    assert response.exit_code != 0
    assert "volumineux" in response.output


@pytest.mark.parametrize("action", ["apply", "push", "saveRig", "delete"])
def test_cli_does_not_offer_any_device_mutation(action: str) -> None:
    response = CliRunner().invoke(module.rig_workbench, ["run", action])
    assert response.exit_code != 0
    assert "Invalid value" in response.output


def test_collect_uses_only_passive_transport_and_retains_unknowns(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transport = PassiveTransport(setup.catalog)
    monkeypatch.setattr(module, "CoreClient", lambda **kwargs: transport)
    output = setup.root / "inventory.json"
    response = CliRunner().invoke(
        module.rig_workbench,
        [
            "collect",
            "--host",
            "offline-fixture",
            "--catalog",
            str(setup.catalog_path),
            "--preset-module",
            "Amp",
            "--output",
            str(output),
        ],
    )
    assert response.exit_code == 0, response.output
    inventory = decode_document(output.read_bytes())
    assert validate_resources_document(inventory) == []
    assert transport.calls and all(call[0] in {"properties", "query"} for call in transport.calls)
    assert all(_d(preset)["content"] is None for preset in _l(inventory["blockPresets"]))
    assert "Inventaire passif" in response.output


def test_collect_output_guard_runs_before_transport_construction(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(module, "CoreClient", _forbidden)
    before = setup.catalog_path.read_bytes()
    response = CliRunner().invoke(
        module.rig_workbench,
        [
            "collect",
            "--host",
            "offline-fixture",
            "--catalog",
            str(setup.catalog_path),
            "--output",
            str(setup.catalog_path),
        ],
    )
    assert response.exit_code != 0
    assert "remplacer" in response.output and setup.catalog_path.read_bytes() == before


def test_collect_transport_failure_is_visible_without_output_file(
    setup: _Setup,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable(*args: object, **kwargs: object) -> None:
        raise DeviceError("fixture-unavailable")

    monkeypatch.setattr(module, "collect_resources", unavailable)
    monkeypatch.setattr(module, "CoreClient", lambda **kwargs: object())
    output = setup.root / "inventory.json"
    response = CliRunner().invoke(
        module.rig_workbench,
        [
            "collect",
            "--host",
            "offline-fixture",
            "--catalog",
            str(setup.catalog_path),
            "--output",
            str(output),
        ],
    )
    assert response.exit_code != 0 and not output.exists()
    assert "Error:" in response.output and "fixture-unavailable" in response.output
