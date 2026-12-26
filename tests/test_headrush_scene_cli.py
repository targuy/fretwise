"""Offline CLI regressions for GUID-bound scene updates and durable ownership."""

from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest

from fretwise.devices.headrush_core import cli
from fretwise.devices.headrush_core.bindings import BindingStore, binding_hash, default_store_path
from fretwise.devices.headrush_core.plan import build_plan
from fretwise.devices.headrush_core.pusher import WRITE_ENV_VAR, apply_plan, plan_token
from fretwise.devices.headrush_core.scene_ownership import scene_manifest
from fretwise.devices.headrush_core.scenes import FOOTSWITCH_PATH
from tests.test_headrush_scenes import WriteTransport, _binding, _catalog, _unused_footswitch


def _document(*scenes: dict[str, Any]) -> dict[str, Any]:
    document = _binding(*scenes)
    document["song"] = {"artist": "Artist", "title": "Song"}
    return document


def _prepare(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> tuple[Path, Path, BindingStore, WriteTransport, dict[str, Any]]:
    """Seed a verified previous scene and an unrelated stored song."""
    catalog = _catalog()
    monkeypatch.setattr(cli, "load_catalog", lambda _path: catalog)
    data_root = tmp_path / "data"
    folder = data_root / "devices" / "headrush-core" / "catalog"
    folder.mkdir(parents=True)
    (folder / "5.2.json").write_text("{}", encoding="utf-8")
    old = _document({"name": "Solo", "on": ["BBD Delay"]})
    previous = build_plan(old, catalog)
    footswitch = _unused_footswitch()
    footswitch.update(previous.scenes[0].properties)
    footswitch.update({"Module5": "C2 Chorus", "Operation5": "On"})
    transport = WriteTransport(footswitch)
    transport._values["/Evil/API/Rigs"]["loadedID"] = "owned-guid"
    transport._values["/Evil/Gui"] = {"AppVersion": catalog.app_version}
    store = BindingStore(default_store_path(data_root))
    store.record(
        "Artist", "Song", rig_id="owned-guid", rig_name="#FW - test",
        binding_hash=binding_hash(old), app_version=catalog.app_version,
        scene_properties=scene_manifest(footswitch, [1]),
    )
    store.record(
        "Other", "Song", rig_id="other-guid", rig_name="#FW - Other",
        binding_hash="untouched", app_version=catalog.app_version,
    )
    store.save()
    monkeypatch.setattr(cli, "CoreWriteClient", lambda *args, **kwargs: transport)
    monkeypatch.setenv(WRITE_ENV_VAR, "1")
    monkeypatch.setattr(
        cli, "apply_plan", lambda *args, **kwargs: apply_plan(*args, **kwargs, settle_s=0.0)
    )
    source = tmp_path / "binding.json"
    return source, data_root, store, transport, old


def _args(source: Path, data_root: Path) -> list[str]:
    return [str(source), "--data-root", str(data_root)]


def test_offline_plan_cli_loads_previous_scene_for_removal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    source, data_root, _, transport, _ = _prepare(tmp_path, monkeypatch)
    source.write_text(json.dumps(_document()), encoding="utf-8")

    assert cli.plan_main([*_args(source, data_root), "--json"]) == 0

    payload = json.loads(capsys.readouterr().out)
    assert any(step["kind"] == "scene_reset" for step in payload["steps"])
    assert transport.writes == [] and transport.calls == []


@pytest.mark.parametrize("remove", [False, True])
def test_push_cli_updates_or_removes_owned_scenes_and_persists_manifest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, remove: bool,
) -> None:
    source, data_root, store, transport, _ = _prepare(tmp_path, monkeypatch)
    document = _document() if remove else _document({"name": "Base", "off": ["BBD Delay"]})
    source.write_text(json.dumps(document), encoding="utf-8")
    known = store.get("Artist", "Song")
    assert known is not None
    plan = build_plan(document, _catalog(), previous_scenes=known.scene_properties)
    other = deepcopy(store.get("Other", "Song"))
    foreign = {key: value for key, value in transport.properties(FOOTSWITCH_PATH).items()
               if key.endswith("5") or key.startswith("Scene5_")}

    code = cli.push_main([
        *_args(source, data_root), "--apply", "--confirm", "--save", "--token", plan_token(plan),
    ])

    assert code == 0
    reloaded = BindingStore.load(store.path)
    updated = reloaded.get("Artist", "Song")
    assert updated is not None and updated.rig_id == "owned-guid"
    assert updated.binding_hash == binding_hash(document)
    if remove:
        assert updated.scene_properties == {}
        assert transport.properties(FOOTSWITCH_PATH)["ModeNew1"] == 0
    else:
        assert updated.scene_properties["1"]["UserFootSwitchText1"] == "Base"
    assert reloaded.get("Other", "Song") == other
    observed = transport.properties(FOOTSWITCH_PATH)
    assert all(observed[key] == value for key, value in foreign.items())


def test_push_cli_refuses_a_different_loaded_guid_before_mutation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    source, data_root, store, transport, old = _prepare(tmp_path, monkeypatch)
    source.write_text(json.dumps(old), encoding="utf-8")
    transport._values["/Evil/API/Rigs"]["loadedID"] = "third-party-guid"
    before = store.path.read_bytes()

    assert cli.push_main([*_args(source, data_root), "--apply", "--confirm", "--save"]) == 1

    assert "n'est pas le GUID possédé" in capsys.readouterr().out
    assert transport.writes == [] and transport.calls == []
    assert store.path.read_bytes() == before


@pytest.mark.parametrize("known_without_manifest", [False, True])
def test_push_cli_refuses_save_scenes_without_ownership_before_constructing_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
    known_without_manifest: bool,
) -> None:
    source, data_root, store, _, old = _prepare(tmp_path, monkeypatch)
    source.write_text(json.dumps(old), encoding="utf-8")
    if known_without_manifest:
        known = store.get("Artist", "Song")
        assert known is not None
        known.scene_properties = {}
    else:
        store.entries.pop("artist__song")
    store.save()
    before = store.path.read_bytes()

    def forbidden_client(*args: object, **kwargs: object) -> None:
        raise AssertionError("No device client may be constructed for this refusal")

    monkeypatch.setattr(cli, "CoreWriteClient", forbidden_client)

    assert cli.push_main([*_args(source, data_root), "--apply", "--confirm", "--save"]) == 1

    assert "device_provision" in capsys.readouterr().out
    assert store.path.read_bytes() == before


def test_push_cli_dry_run_never_updates_ownership(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    source, data_root, store, transport, _ = _prepare(tmp_path, monkeypatch)
    source.write_text(json.dumps(_document()), encoding="utf-8")
    before = store.path.read_bytes()

    assert cli.push_main(_args(source, data_root)) == 0

    assert store.path.read_bytes() == before
    assert transport.writes == [] and transport.calls == []


def test_push_cli_failed_save_does_not_replace_previous_manifest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    source, data_root, store, transport, _ = _prepare(tmp_path, monkeypatch)
    document = _document({"name": "Base", "off": ["BBD Delay"]})
    source.write_text(json.dumps(document), encoding="utf-8")
    known = store.get("Artist", "Song")
    assert known is not None
    plan = build_plan(document, _catalog(), previous_scenes=known.scene_properties)
    before = store.path.read_bytes()
    original_invoke = transport.invoke

    def failed_save(path: str, method: str, arguments: list[Any]) -> Any:
        return False if method == "saveRig" else original_invoke(path, method, arguments)

    monkeypatch.setattr(transport, "invoke", failed_save)

    assert cli.push_main([
        *_args(source, data_root), "--apply", "--confirm", "--save", "--token", plan_token(plan),
    ]) == 2

    assert store.path.read_bytes() == before
