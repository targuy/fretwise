"""Independent offline Studio boundary tests; providers and hardware never run."""

import base64
import copy
import hashlib
import io
import json
import stat
import struct
import subprocess
import uuid
import zipfile
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from fretwise.devices.headrush_core.studio.server import create_studio_app
from fretwise.devices.valeton_gp150 import bridge, service, store
from fretwise.devices.valeton_gp150.store import ValetonError, ValetonStore
from fretwise.rig_ai.providers import GenerationResult

# Any is confined to heterogeneous JSON test boundary payloads.
_NATIVE = bytes(1128)
_DOC = {"presets": [{"label": "Rhythm", "plan": {"name": "QA"}}]}
_REAL_INVOKE = bridge.invoke


def _zip(entries: list[tuple[str | zipfile.ZipInfo, bytes]]) -> bytes:
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in entries:
            archive.writestr(name, content)
    return packed.getvalue()


@pytest.fixture(autouse=True)
def isolated_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRETWISE_VALETON_DIR", str(tmp_path / "banks"))
    monkeypatch.setenv("FRETWISE_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("FRETWISE_RIG_AI_SECRETS_FILE", str(tmp_path / "unused-secrets.json"))
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    for name in ("generate", "repair", "_request"):
        monkeypatch.setattr(
            service.providers, name, lambda *a, **kw: pytest.fail("No live AI permitted in QA")
        )


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    recorded: list[str] = []

    def invoke(action: str, sources: dict[str, bytes], **arguments: Any) -> dict[str, Any]:
        recorded.append(action)
        if action == "choices":
            return {"choices": {"modules": []}}
        if action == "inspect":
            return {"order": list(range(12)), "modules": []}
        assert action == "compile"
        plan = arguments["plan"]
        if "reject" in plan:
            raise ValetonError("invalid_preset", "Plan refusé par le moteur.", 422)
        data = bytearray(sources[arguments["base"]])
        if "name" in plan:
            data[44:60] = plan["name"].encode("ascii").ljust(16, b"\0")
        return {
            "data": base64.b64encode(data).decode("ascii"),
            "order": list(range(12)),
            "modules": [],
            "report": {"status": "offline_candidate_not_device_validated"},
        }

    monkeypatch.setattr(bridge, "invoke", invoke)
    return recorded


@pytest.fixture
def client(calls: list[str]) -> TestClient:
    return TestClient(create_studio_app(), base_url="http://127.0.0.1:8765")


def _bank(client: TestClient) -> dict[str, Any]:
    result = client.post(
        "/api/valeton/banks",
        files=[
            ("files", ("001-Base.prst", _NATIVE, "application/octet-stream")),
            ("files", ("002-Other.prst", bytes([9]) + _NATIVE[1:], "application/octet-stream")),
        ],
    )
    assert result.status_code == 200, result.text
    return result.json()


def _body(bank: dict[str, Any], response: object = _DOC) -> dict[str, Any]:
    return {"bankId": bank["id"], "baseId": bank["presets"][0]["id"], "response": response}


@pytest.mark.parametrize(
    "raw",
    [
        '{"x":1,"x":2}',
        '{"x":{"y":1,"y":2}}',
        '{"x":NaN}',
        '{"x":Infinity}',
        '{"x":1e9999}',
        '{"x":[-1e9999]}',
        "[1]",
        '{"x":' + "[" * 40 + "0" + "]" * 40 + "}",
        '{"x":"\\ud800"}',
        '{"\\udfff":1}',
        '{"x":"\ud800"}',
    ],
)
def test_strict_json_rejects_ambiguous_nonfinite_and_deep_inputs(raw: str) -> None:
    with pytest.raises(ValetonError) as error:
        store.strict_json(raw)
    assert error.value.status == 422


def test_valid_unicode_and_surrogate_pair_remain_supported() -> None:
    assert store.strict_json('{"été":"guitare 🎸"}') == {"été": "guitare 🎸"}
    assert store.strict_json('{"emoji":"\\ud83c\\udfb8"}') == {"emoji": "🎸"}


@pytest.mark.parametrize(
    "name",
    [
        "../x.prst",
        "..\\x.prst",
        "/x.prst",
        "C:\\x.prst",
        "folder/../../x.prst",
        "x.prst:ads",
        "x\x00.prst",
    ],
)
def test_zip_path_attacks_rejected_before_engine(
    client: TestClient, calls: list[str], name: str
) -> None:
    # ZipInfo truncates NUL names when constructed; exercise raw uploads for that case.
    if "\x00" in name:
        with pytest.raises(ValetonError):
            store.unpack_uploads([(name, _NATIVE)])
    else:
        result = client.post(
            "/api/valeton/banks",
            files={"files": ("bank.zip", _zip([(name, _NATIVE)]), "application/zip")},
        )
        assert result.status_code == 400, result.text
    assert calls == []


def test_zip_symlink_and_flattened_case_collision_are_rejected(
    client: TestClient, calls: list[str]
) -> None:
    link = zipfile.ZipInfo("link.prst")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    for entries in ([(link, _NATIVE)], [("one/A.prst", _NATIVE), ("two/a.PRST", _NATIVE)]):
        response = client.post(
            "/api/valeton/banks", files={"files": ("bank.zip", _zip(entries), "application/zip")}
        )
        assert response.status_code == 400, response.text
    assert calls == []


@pytest.mark.parametrize(
    "entries",
    [
        [("large.prst", bytes(1129))],
        [("small.prst", bytes(1127))],
        [("nested.zip", _NATIVE)],
        [(f"{i:03d}.prst", _NATIVE) for i in range(201)],
    ],
)
def test_zip_bounds_and_content_type_rejected_without_storage(
    client: TestClient, calls: list[str], entries: list[tuple[str, bytes]]
) -> None:
    result = client.post(
        "/api/valeton/banks", files={"files": ("bank.zip", _zip(entries), "application/zip")}
    )
    assert result.status_code in (400, 413, 422)
    assert calls == []
    assert client.get("/api/valeton/status").json()["banks"] == []


def test_full_bank_zip_preserves_all_200_uploaded_bytes(client: TestClient) -> None:
    originals = {
        f"bank/{i:03d}-Preset.prst": i.to_bytes(2, "little") + _NATIVE[2:] for i in range(200)
    }
    response = client.post(
        "/api/valeton/banks",
        files={"files": ("backup.zip", _zip(list(originals.items())), "application/zip")},
    )
    assert response.status_code == 200, response.text
    manifest = response.json()
    assert manifest["count"] == 200
    _, sources = client.app.state.valeton_service.store.sources(manifest["id"])
    assert sources == {Path(name).name: data for name, data in originals.items()}


@pytest.mark.parametrize(
    "headers",
    [
        {"Host": "evil.example"},
        {"Origin": "https://evil.example"},
        {"Origin": "http://127.0.0.1:8766"},
        {"Sec-Fetch-Site": "cross-site"},
    ],
)
@pytest.mark.parametrize("route", ["banks", "banks/lab", "generate", "exports"])
def test_host_origin_rejected_before_parsing_or_provider(
    client: TestClient, calls: list[str], headers: dict[str, str], route: str
) -> None:
    result = client.post(f"/api/valeton/{route}", content=b"not-json", headers=headers)
    assert result.status_code == 403
    assert calls == []


def test_upload_and_json_body_limits_stop_before_engine(
    client: TestClient, calls: list[str]
) -> None:
    response = client.post("/api/valeton/banks", files={"files": ("x.prst", bytes(2 * 1024**2))})
    assert response.status_code == 413
    response = client.post("/api/valeton/preview", content=b"x" * (300 * 1024 + 1))
    assert response.status_code == 413
    assert calls == []


def test_preview_writes_nothing_and_repeated_export_creates_new_immutable_bundles(
    client: TestClient,
) -> None:
    bank = _bank(client)
    vault = client.app.state.valeton_service.store
    original = vault.sources(bank["id"])[1]
    preview = client.post("/api/valeton/preview", json=_body(bank))
    assert preview.status_code == 200, preview.text
    assert vault.list_manifests("exports") == []
    exports = [client.post("/api/valeton/exports", json=_body(bank)).json() for _ in range(2)]
    assert exports[0]["id"] != exports[1]["id"]
    for export in exports:
        downloaded = client.get(export["downloadUrl"])
        assert downloaded.status_code == 200
        assert downloaded.headers["x-content-type-options"] == "nosniff"
        with zipfile.ZipFile(io.BytesIO(downloaded.content)) as archive:
            assert {"recipe.json", "validation.json", "manifest.json"} <= set(archive.namelist())
            replacement = archive.read("01-QA.prst")
            with zipfile.ZipFile(io.BytesIO(archive.read("01-QA-banque.zip"))) as bank_archive:
                assert bank_archive.read("001-Base.prst") == replacement
                assert bank_archive.read("002-Other.prst") == original["002-Other.prst"]
    assert vault.sources(bank["id"])[1] == original


def test_failed_second_candidate_leaves_no_export_bundle(client: TestClient) -> None:
    bank = _bank(client)
    document = {"presets": [*_DOC["presets"], {"label": "Bad", "plan": {"reject": True}}]}
    result = client.post("/api/valeton/exports", json=_body(bank, document))
    assert result.status_code == 422
    assert client.app.state.valeton_service.store.list_manifests("exports") == []


def test_modified_source_is_rejected_before_compilation(
    client: TestClient, calls: list[str]
) -> None:
    bank = _bank(client)
    vault = client.app.state.valeton_service.store
    (vault.root / "banks" / bank["id"] / "000.prst").write_bytes(b"x" + _NATIVE[1:])
    result = client.post("/api/valeton/preview", json=_body(bank))
    assert result.status_code == 409
    assert result.json()["detail"]["code"] == "bank_changed"
    assert calls == ["choices"]


def test_uuid_collision_never_overwrites_existing_bank(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(store.uuid, "uuid4", lambda: uuid.UUID(int=13))
    vault = ValetonStore(tmp_path / "vault")
    bank = vault.save_bank({"base.prst": _NATIVE}, {"modules": []})
    with pytest.raises(FileExistsError):
        vault.save_bank({"other.prst": b"x" + _NATIVE[1:]}, {"modules": []})
    assert vault.sources(bank["id"])[1] == {"base.prst": _NATIVE}


def test_duplicate_provider_key_hides_no_secret_and_never_triggers_repair(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    bank = _bank(client)
    sentinel = "FAKE-KEY-NO-REAL-CREDENTIAL"
    text = '{"presets":[],"notes":"' + sentinel + '","notes":"harmless"}'
    monkeypatch.setattr(
        service.providers,
        "generate",
        lambda prompt: GenerationResult(
            text=text, provider="openai", model="fake-model", sources=[], web_search=False
        ),
    )
    result = client.post(
        "/api/valeton/generate",
        json={"bankId": bank["id"], "baseId": "000", "artist": "QA", "title": "QA"},
    )
    assert result.status_code == 422
    assert sentinel not in result.text
    assert result.json()["detail"]["code"] == "invalid_json"
    assert client.app.state.valeton_service.store.list_manifests("exports") == []


def test_generate_uses_shared_provider_once_and_does_not_export(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    bank = _bank(client)
    prompts: list[str] = []

    def generate(prompt: str) -> GenerationResult:
        prompts.append(prompt)
        return GenerationResult(
            text=json.dumps(_DOC),
            provider="openai",
            model="mock-configured",
            sources=[],
            web_search=False,
        )

    monkeypatch.setattr(service.providers, "generate", generate)
    result = client.post(
        "/api/valeton/generate",
        json={"bankId": bank["id"], "baseId": "000", "guidance": "Clean guitar"},
    )
    assert result.status_code == 200, result.text
    assert len(prompts) == 1
    assert result.json()["generation"]["attempts"] == 1
    assert result.json()["generation"]["model"] == "mock-configured"
    assert client.app.state.valeton_service.store.list_manifests("exports") == []


def test_download_detects_modified_output_and_rejects_unlisted_name(client: TestClient) -> None:
    bank = _bank(client)
    result = client.post("/api/valeton/exports", json=_body(bank))
    assert result.status_code == 200
    exported = result.json()
    vault = client.app.state.valeton_service.store
    path = vault.root / "exports" / exported["id"] / "01-QA.prst"
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    path.write_bytes(_NATIVE)
    assert hashlib.sha256(path.read_bytes()).hexdigest() != before
    assert client.get(exported["downloadUrl"]).status_code == 409
    unknown = f"/api/valeton/exports/{exported['id']}/files/secret.json"
    assert client.get(unknown).status_code == 404


def test_failed_repair_is_attempted_only_once_and_saves_nothing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    bank = _bank(client)
    invalid = GenerationResult(
        text=json.dumps({"presets": [{"label": "Invalid", "plan": {"reject": True}}]}),
        provider="openai",
        model="mock-configured",
        sources=[],
        web_search=False,
    )
    repaired: list[str] = []
    monkeypatch.setattr(service.providers, "generate", lambda prompt: invalid)

    def repair(prompt: str, previous: GenerationResult) -> GenerationResult:
        assert previous is invalid
        repaired.append(prompt)
        return invalid

    monkeypatch.setattr(service.providers, "repair", repair)
    result = client.post("/api/valeton/generate", json={"bankId": bank["id"], "baseId": "000"})
    assert result.status_code == 422
    assert len(repaired) == 1
    assert client.app.state.valeton_service.store.list_manifests("exports") == []


def test_bridge_validation_error_keeps_domain_status(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    catalogue = tmp_path / "catalogue.json"
    catalogue.write_text("{}", encoding="utf-8")
    monkeypatch.setenv("FRETWISE_VALETON_CATALOG", str(catalogue))
    monkeypatch.setattr(bridge.shutil, "which", lambda executable: "test-pixi")
    monkeypatch.setattr(
        bridge.subprocess,
        "run",
        lambda *a, **kw: subprocess.CompletedProcess(
            args=[], returncode=0, stdout=b'{"ok":false,"error":"Invalid native CRC"}', stderr=b""
        ),
    )
    with pytest.raises(ValetonError) as error:
        bridge.invoke("choices", {"base.prst": _NATIVE})
    assert error.value.status == 422
    assert error.value.code == "invalid_preset"


def test_corrupted_deflate_archive_returns_validation_error() -> None:
    archive = bytearray(_zip([("bad.prst", _NATIVE)]))
    data_start = 30 + len("bad.prst")
    archive[data_start] = 0x07  # DEFLATE BTYPE=3 is reserved and cannot be decoded.
    with pytest.raises(ValetonError):
        store.unpack_uploads([("invalid.zip", bytes(archive))])


def _resources(client: TestClient) -> dict[str, Any]:
    result = client.put(
        "/api/valeton/resources",
        json={
            "revision": 0,
            "entries": [
                {"kind": "nam", "slot": 11, "name": "QA NAM", "role": "amp"},
                {"kind": "ir", "slot": 10, "name": "QA IR", "role": "cab"},
            ],
        },
    )
    assert result.status_code == 200, result.text
    return result.json()


def _external_document(revision: object = 1) -> dict[str, Any]:
    return {
        "resourceRevision": revision,
        "presets": [
            {
                "label": "External",
                "plan": {
                    "name": "EXTQA",
                    "modules": [
                        {
                            "module_index": 3,
                            "fx_uid": 0x1000000A,
                            "enabled": True,
                            "parameters": {"0": 60},
                        }
                    ],
                },
            }
        ],
    }


@pytest.mark.parametrize(
    "revision,status", [(None, 409), (0, 409), (1, 200), (True, 422), ("1", 422)]
)
def test_external_recipe_requires_current_integer_registry_revision(
    client: TestClient,
    revision: object,
    status: int,
) -> None:
    _resources(client)
    bank = _bank(client)
    document = _external_document(revision)
    if revision is None:
        del document["resourceRevision"]
    result = client.post("/api/valeton/preview", json=_body(bank, document))
    assert result.status_code == status, result.text


@pytest.mark.parametrize("modules", [None, False, {}, 7, "module"])
def test_wrong_modules_container_returns_422_before_engine(
    client: TestClient,
    calls: list[str],
    modules: object,
) -> None:
    bank = _bank(client)
    document = {"presets": [{"label": "Invalid", "plan": {"modules": modules}}]}
    response = client.post("/api/valeton/preview", json=_body(bank, document))
    assert response.status_code == 422
    assert calls == ["choices"]


def test_existing_nam_parameter_edit_without_uid_still_requires_revision(
    client: TestClient,
) -> None:
    _resources(client)
    data = bytearray(_NATIVE)
    struct.pack_into("<I", data, 340, 0x1000000A)
    uploaded = client.post("/api/valeton/banks", files={"files": ("base.prst", bytes(data))})
    assert uploaded.status_code == 200
    bank = uploaded.json()
    document = {
        "presets": [
            {"label": "Gain", "plan": {"modules": [{"module_index": 3, "parameters": {"0": 60}}]}}
        ]
    }
    response = client.post("/api/valeton/preview", json=_body(bank, document))
    assert response.status_code == 409, response.text
    document["resourceRevision"] = 1
    assert client.post("/api/valeton/preview", json=_body(bank, document)).status_code == 200


def test_compilation_and_export_keep_one_registry_snapshot_during_concurrent_update(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    initial = _resources(client)
    bank = _bank(client)
    invoke = bridge.invoke
    revisions: list[int] = []

    def changing(action: str, sources: dict[str, bytes], **arguments: Any) -> dict[str, Any]:
        if action == "compile":
            revisions.append(arguments["resources"]["revision"])
            if len(revisions) == 1:
                edited = copy.deepcopy(initial["entries"])
                edited[0]["name"] = "Renamed while compiling"
                client.app.state.valeton_service.resources.update(
                    {"revision": 1, "entries": edited}
                )
        result = invoke(action, sources, **arguments)
        if action == "compile":
            result["report"]["resource_registry"] = {"revision": arguments["resources"]["revision"]}
        return result

    monkeypatch.setattr(bridge, "invoke", changing)
    document = _external_document()
    document["presets"].append(copy.deepcopy(document["presets"][0]))
    result = client.post("/api/valeton/exports", json=_body(bank, document))
    assert result.status_code == 200, result.text
    assert revisions == [1, 1]
    assert client.get("/api/valeton/resources").json()["revision"] == 2
    with zipfile.ZipFile(io.BytesIO(client.get(result.json()["downloadUrl"]).content)) as archive:
        assert json.loads(archive.read("resources.json")) == initial
        validation = json.loads(archive.read("validation.json"))
        assert all(
            item["report"]["resource_registry"]["revision"] == 1
            for item in validation["candidates"]
        )


def test_prompt_uses_same_registry_for_choices_inspection_and_embedded_inventory(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    initial = _resources(client)
    bank = _bank(client)
    invoke = bridge.invoke
    revisions: list[int] = []

    def changing(action: str, sources: dict[str, bytes], **arguments: Any) -> dict[str, Any]:
        revisions.append(arguments["resources"]["revision"])
        if len(revisions) == 1:
            changed = copy.deepcopy(initial["entries"])
            changed[0]["name"] = "NEW INVENTORY NAME"
            client.app.state.valeton_service.resources.update({"revision": 1, "entries": changed})
        return invoke(action, sources, **arguments)

    monkeypatch.setattr(bridge, "invoke", changing)
    response = client.post("/api/valeton/prompt", json={"bankId": bank["id"], "baseId": "000"})
    assert response.status_code == 200, response.text
    assert revisions and set(revisions) == {1}
    assert response.json()["example"]["resourceRevision"] == 1
    assert "NEW INVENTORY NAME" not in response.json()["prompt"]


@pytest.mark.parametrize("action", ["bank", "source", "preview"])
def test_catalogue_drift_returns_conflict_before_accepting_result(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    invoke = bridge.invoke
    changed = False

    def catalogue(action: str, sources: dict[str, bytes], **arguments: Any) -> dict[str, Any]:
        result = invoke(action, sources, **arguments)
        digest = "b" * 64 if changed else "a" * 64
        if action == "choices":
            result["choices"]["catalogue_canonical_sha256"] = digest
        elif action == "compile":
            result["report"]["catalogue_canonical_sha256"] = digest
        else:
            result["catalogue_canonical_sha256"] = digest
        return result

    monkeypatch.setattr(bridge, "invoke", catalogue)
    bank = _bank(client)
    changed = True
    if action == "preview":
        response = client.post("/api/valeton/preview", json=_body(bank))
    else:
        suffix = "/presets/000" if action == "source" else ""
        response = client.get(f"/api/valeton/banks/{bank['id']}{suffix}")
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "catalogue_changed"


def test_200_files_with_duplicate_slots_are_not_a_complete_backup(client: TestClient) -> None:
    files = [(f"{index:03d}.prst", _NATIVE) for index in range(200)]
    uploaded = client.post("/api/valeton/banks", files={"files": ("bank.zip", _zip(files))})
    assert uploaded.status_code == 200
    bank = client.get(f"/api/valeton/banks/{uploaded.json()['id']}").json()
    assert bank["count"] == 200
    assert bank["coverage"] == {
        "complete": False,
        "duplicateSlots": [1],
        "missingSlots": list(range(2, 201)),
    }


def test_resource_routes_enforce_host_origin_and_cas(client: TestClient) -> None:
    path = "/api/valeton/resources"
    assert client.get(path, headers={"Host": "evil.example"}).status_code == 403
    for headers in ({"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"}):
        assert client.put(path, content=b"malformed", headers=headers).status_code == 403
    assert client.get(path).json()["revision"] == 0
    _resources(client)
    stale = client.put(path, json={"revision": 0, "entries": []})
    assert stale.status_code == 409
    assert client.get(path).json()["revision"] == 1


def test_optional_native_bank_api_exports_nam_ir_candidate_without_touching_originals(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    files = sorted((bridge.LAB_ROOT / "samples/capture_01/backup").glob("*.prst"))
    if len(files) != 200 or not bridge.catalogue_path().is_file():
        pytest.skip("Private native bank and local Suite catalogue are optional QA evidence")
    monkeypatch.setattr(bridge, "invoke", _REAL_INVOKE)
    original = {path.name: path.read_bytes() for path in files}
    _resources(client)
    uploaded = client.post(
        "/api/valeton/banks",
        files={"files": ("native.zip", _zip(list(original.items())), "application/zip")},
    )
    assert uploaded.status_code == 200, uploaded.text
    bank = uploaded.json()
    base = next(item for item in bank["presets"] if item["slot"] == 101)
    document = _external_document()
    document["presets"][0]["plan"]["modules"].append(
        {"module_index": 6, "fx_uid": 0x0A100009, "enabled": True}
    )
    body = {"bankId": bank["id"], "baseId": base["id"], "response": document}
    response = client.post("/api/valeton/exports", json=body)
    assert response.status_code == 200, response.text
    download = client.get(response.json()["downloadUrl"])
    with zipfile.ZipFile(io.BytesIO(download.content)) as archive:
        candidate = archive.read("01-EXTQA.prst")
        assert len(candidate) == 1128
        assert struct.unpack_from("<I", candidate, 340)[0] == 0x1000000A
        assert struct.unpack_from("<I", candidate, 544)[0] == 0x0A100009
        assert struct.unpack_from("<f", candidate, 344)[0] == 60
        assert struct.unpack_from("<H", candidate, 42)[0] == 1
        with zipfile.ZipFile(io.BytesIO(archive.read("01-EXTQA-banque.zip"))) as bank_archive:
            assert len(bank_archive.namelist()) == 200
            for name, data in original.items():
                assert bank_archive.read(name) == (candidate if name == base["fileName"] else data)
    assert {path.name: path.read_bytes() for path in files} == original
