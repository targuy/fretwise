"""Real artifact preparation and explicit CLI authorization boundaries, without Core I/O."""

from __future__ import annotations

import json
from datetime import timedelta
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.rig_research import existing_rig_trial as prior
from fretwise.rig_research import native_application as native
from fretwise.rig_research import workbench_cli as cli
from fretwise.rig_research.workbench import Workbench
from tests.test_rig_native_application import _case
from tests.test_rig_native_preparation import _bench


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("No Core construction before reviewed authorization")


def test_prepare_uses_stored_intent_and_refuses_output_overwrite(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = _case(tmp_path, monkeypatch)
    pair = cast(tuple[Path, Path], case["observations"])
    second = json.loads(pair[1].read_bytes())
    second["snapshot"]["capturedAt"] = (
        prior._date(second["snapshot"]["capturedAt"]) + timedelta(seconds=1)
    ).isoformat()
    pair[1].write_text(json.dumps(second), encoding="utf-8")
    bench, resource_id, performance_id = _bench(tmp_path, case)
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(
        json.dumps(cast(Catalog, case["catalog"]).to_json()), encoding="utf-8",
    )
    output = tmp_path / "application.json"
    args = [
        "native-application-prepare", performance_id,
        "--resource-id", resource_id, "--store", str(bench.dossiers.root),
        "--catalog", str(catalog_path), "--addressing-archive", str(case["archive"]),
        "--observation", str(pair[0]), "--observation", str(pair[1]), "--output", str(output),
    ]
    monkeypatch.setattr(cli, "CoreClient", _forbidden)
    monkeypatch.setattr(cli, "CoreWriteClient", _forbidden)
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code == 0, result.output
    plan = json.loads(output.read_bytes())
    assert native.validate_native_application_plan(plan) == []
    expected = bench.native_application(
        performance_id, resource_id, observations=pair,
        addressing_archive=cast(Path, case["archive"]),
    )
    assert expected == plan
    before = output.read_bytes()
    assert CliRunner().invoke(cli.rig_workbench, args).exit_code != 0
    assert output.read_bytes() == before
    assert "Aucun accès appareil" in result.output


@pytest.mark.parametrize("action", ["native-apply", "native-application-prepare"])
def test_mutation_routes_are_absent_from_web_dispatch(tmp_path: Path, action: str) -> None:
    from tests.test_devices_headrush_core import FakeWriteTransport, _plan_and_catalog

    _, catalog = _plan_and_catalog(FakeWriteTransport())
    with pytest.raises(ValueError):
        Workbench(tmp_path / "store", catalog).dispatch(action, {})


def _invocation(tmp_path: Path, consent: dict[str, object]) -> list[str]:
    plan_path, auth_path = tmp_path / "plan.json", tmp_path / "authorization.json"
    plan_path.write_text(json.dumps({"reviewHash": "a" * 64}), encoding="utf-8")
    auth_path.write_text(json.dumps(consent), encoding="utf-8")
    return [
        "native-apply", "--plan", str(plan_path), "--authorization", str(auth_path),
        "--journal-root", str(tmp_path / "journal"), "--host", "synthetic.invalid",
    ]


def _consent() -> dict[str, object]:
    return {
        "review_hash": "a" * 64, "scope": "native_scene_ram_application",
        "put_count": 1, "ram_only_confirmed": True, "operator": "Fixture only",
    }


@pytest.mark.parametrize("key,value", [
    ("review_hash", "b" * 64), ("scope", "existing_rig_return_only"),
    ("put_count", True), ("put_count", 2), ("ram_only_confirmed", 1),
    ("operator", " "), ("extra", True),
])
def test_bad_consent_refused_before_client_construction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, key: str, value: object,
) -> None:
    consent = _consent()
    consent[key] = value
    monkeypatch.setattr(native, "validate_native_application_plan", lambda _: [])
    monkeypatch.setattr(cli, "CoreClient", _forbidden)
    monkeypatch.setattr(cli, "CoreWriteClient", _forbidden)
    result = CliRunner().invoke(cli.rig_workbench, _invocation(tmp_path, consent))
    assert result.exit_code != 0
    assert not isinstance(result.exception, AssertionError)
    assert not (tmp_path / "journal").exists()


def test_invalid_plan_refused_before_client_construction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(cli, "CoreClient", _forbidden)
    monkeypatch.setattr(cli, "CoreWriteClient", _forbidden)
    result = CliRunner().invoke(cli.rig_workbench, _invocation(tmp_path, _consent()))
    assert result.exit_code != 0
    assert not isinstance(result.exception, AssertionError)
    assert not (tmp_path / "journal").exists()


@pytest.mark.parametrize("state,exit_code", [("unknown", 1), ("configuration_observed", 0)])
@pytest.mark.parametrize("large_plan", [False, True])
def test_cli_does_not_report_unknown_as_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, state: str, exit_code: int,
    large_plan: bool,
) -> None:
    calls: list[dict[str, object]] = []

    def execute(*args: object, **kwargs: object) -> dict[str, object]:
        calls.append(kwargs)
        return {"state": state, "hardwareQualified": False}

    monkeypatch.setattr(native, "validate_native_application_plan", lambda _: [])
    monkeypatch.setattr(cli, "CoreClient", lambda **kwargs: object())
    monkeypatch.setattr(cli, "CoreWriteClient", lambda **kwargs: object())
    monkeypatch.setattr(native, "CoreNativeApplicationTransport", lambda *args: object())
    monkeypatch.setattr(native, "apply_native_application", execute)
    args = _invocation(tmp_path, _consent())
    if large_plan:
        plan_path = tmp_path / "plan.json"
        plan_path.write_text(json.dumps({
            "reviewHash": "a" * 64, "catalogueFixture": "x" * (2 * 1024 * 1024 + 100),
        }), encoding="utf-8")
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code == exit_code, result.output
    assert len(calls) == 1
    auth = calls[0]["authorization"]
    assert auth.review_hash == "a" * 64 and auth.put_count == 1  # type: ignore[attr-defined]
    assert '"hardwareQualified": false' in result.output
