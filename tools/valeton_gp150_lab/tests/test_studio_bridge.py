"""Exercise strict JSON boundaries and the actual in-memory RigBank contract."""

import base64
import io
import json
import math
import struct
import subprocess
import sys
from pathlib import Path

import pytest

from valeton_gp150_lab import studio_bridge
from valeton_gp150_lab.prst import crc16_modbus


def _source(*, sync: float = 0, gain_word: int | None = None) -> bytes:
    data = bytearray(1128)
    struct.pack_into("<7H", data, 0, 0x3011, 1124, 0, 0, 0x3010, 1112, 0x1500)
    for offset, tag, size in [(16, 0xFFFF, 16), (32, 0x3020, 84), (116, 0x3030, 832),
                              (948, 0x3050, 16), (964, 0x3060, 116),
                              (1080, 0x3070, 8), (1088, 0x3080, 40)]:
        struct.pack_into("<HH", data, offset, tag, size - 4)
    data[44:60] = b"BRIDGE".ljust(16, b"\0")
    data[120:132] = bytes(range(12))
    for module in range(12):
        struct.pack_into("<HHI15f", data, 132 + 68 * module,
                         1, 0, 100, 50, sync, 500, *([0] * 12))
    if gain_word is not None:
        struct.pack_into("<I", data, 140, gain_word)
    struct.pack_into("<I", data, 1092, 0xFFF)
    data[14:16] = crc16_modbus(bytes(data[12:1124])).to_bytes(2, "big")
    return bytes(data)


def _catalogue() -> dict[str, object]:
    return {"modules": [
        {"moduleId": index, "name": f"MODULE{index}", "module": [{
            "fxid": 100, "name": "Stock", "type": "Clean", "alg": [
                {"algId": 0, "name": "Gain", "min": 0, "max": 100,
                 "step": 1, "widgetType": 0, "sync": "-1"},
                {"algId": 1, "name": "Sync", "min": 0, "max": 1,
                 "step": 1, "widgetType": 1, "sync": "-1"},
                {"algId": 2, "name": "Time", "min": 20, "max": 4000,
                 "step": 1, "widgetType": 0, "sync": "1"},
            ],
        }]} for index in range(12)
    ]}


@pytest.fixture
def payload(tmp_path: Path) -> dict[str, object]:
    catalogue = tmp_path / "catalogue.json"
    catalogue.write_text(json.dumps(_catalogue()), encoding="utf-8")
    return {"action": "choices", "catalogue": str(catalogue),
            "sources": {"base.prst": base64.b64encode(_source()).decode("ascii")}}


def test_choices_inspect_compile_match_actual_engine(payload: dict[str, object]) -> None:
    choices = studio_bridge.dispatch(payload)["choices"]
    assert choices["source_count"] == 1
    inspected = studio_bridge.dispatch({**payload, "action": "inspect", "base": "base.prst"})
    assert inspected["order"] == list(range(12))
    assert len(inspected["modules"]) == 12
    assert inspected["modules"][4]["parameters"][0]["value"] == 50
    assert inspected["catalogue_canonical_sha256"] == choices["catalogue_canonical_sha256"]
    result = studio_bridge.dispatch({
        **payload, "action": "compile", "base": "base.prst", "plan": {
            "name": "COMPILE", "modules": [{"module_index": 4, "parameters": {"0": 73}}]
        },
    })
    compiled = base64.b64decode(result["data"], validate=True)
    assert len(compiled) == 1128
    assert struct.unpack_from("<f", compiled, 412)[0] == 73
    assert result["modules"][4]["parameters"][0]["value"] == 73
    assert result["report"]["catalogue_canonical_sha256"] == choices["catalogue_canonical_sha256"]
    assert result["report"]["status"] == "offline_candidate_not_device_validated"
    assert payload["sources"]["base.prst"] == base64.b64encode(_source()).decode("ascii")


@pytest.mark.parametrize("count", [32, 200])
def test_full_and_partial_bank_sizes_are_supported(payload: dict[str, object], count: int) -> None:
    source = payload["sources"]["base.prst"]
    request = {**payload, "sources": {f"{index}.prst": source for index in range(count)}}
    assert studio_bridge.dispatch(request)["choices"]["source_count"] == count


def test_inspection_qualifies_sync_controls_and_serializes_nonfinite_words(
    payload: dict[str, object],
) -> None:
    source = _source(sync=1, gain_word=0x7FA12345)
    request = {**payload, "action": "inspect", "base": "base.prst",
               "sources": {"base.prst": base64.b64encode(source).decode("ascii")}}
    result = studio_bridge.dispatch(request)
    parameters = result["modules"][0]["parameters"]
    assert parameters[0]["value"] is None
    assert parameters[0]["classification"] == "nan"
    assert parameters[0]["editable"] is False
    assert parameters[1]["editable"] is False
    assert parameters[2]["editable"] is False
    assert "Sync" in parameters[2]["reason"]
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize("patch", [
    {"action": "unknown"}, {"action": []}, {"extra": 1}, {"base": "base.prst"},
    {"sources": {}}, {"sources": []}, {"sources": {"a": None}},
    {"sources": {"a": "!" * 1504}}, {"sources": {"a": "AA=="}},
    {"sources": {"a": "A" * 1500 + "AA=="}},
    {"sources": {"": "A" * 1504}}, {"sources": {"a\n": "A" * 1504}},
    {"catalogue": 1}, {"catalogue": ""}, {"catalogue": "\0"},
    {"catalogue": "//remote/catalogue.json"},
    {"catalogue": "\\\\remote\\catalogue.json"},
    {"action": "inspect", "base": "missing"},
    {"action": "compile", "base": "base.prst", "plan": []},
    {"action": "compile", "base": "base.prst", "plan": {"name": math.nan}},
    {"resources": []},
])
def test_invalid_requests_fail_without_catalogue_io(
    payload: dict[str, object], patch: dict[str, object], monkeypatch: pytest.MonkeyPatch,
) -> None:
    def forbidden_read(path: Path) -> dict[str, object]:
        raise AssertionError(f"Validation should fail before reading {path}")

    monkeypatch.setattr(studio_bridge, "analyze_catalog", forbidden_read)
    with pytest.raises(ValueError):
        studio_bridge.dispatch({**payload, **patch})


def test_overlarge_bank_and_json_budgets_fail_before_analysis(
    payload: dict[str, object],
) -> None:
    source = payload["sources"]["base.prst"]
    with pytest.raises(ValueError, match="200"):
        studio_bridge.dispatch({**payload, "sources": {str(i): source for i in range(201)}})
    nested: object = []
    for _ in range(studio_bridge.MAX_JSON_DEPTH + 1):
        nested = [nested]
    with pytest.raises(ValueError, match="budget"):
        studio_bridge.dispatch({**payload, "nested": nested})
    with pytest.raises(ValueError, match="budget"):
        studio_bridge.dispatch({**payload, "many": [0] * studio_bridge.MAX_JSON_NODES})


@pytest.mark.parametrize("raw", [
    b'{"x":1,"x":2}', b'{"x":{"a":1,"a":2}}', b'{"x":NaN}',
    b'{"x":Infinity}', b'{"x":-Infinity}', b'{"x":1e999}',
    b'[]', b'{', b'\xff', b'{"action":"choices"}',
])
def test_bad_json_returns_one_error_envelope_without_traceback(raw: bytes) -> None:
    response = json.loads(studio_bridge._respond(raw))
    assert response["ok"] is False
    assert 0 < len(response["error"]) <= studio_bridge.MAX_ERROR_CHARS
    assert "Traceback" not in response["error"]


def test_oversize_input_and_unexpected_faults_are_bounded_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    response = json.loads(studio_bridge._respond(b" " * (studio_bridge.MAX_INPUT + 1)))
    assert response["ok"] is False

    def fault(request: dict[str, object]) -> dict[str, object]:
        raise RuntimeError("Private detail that must not enter the protocol")

    monkeypatch.setattr(studio_bridge, "dispatch", fault)
    response = json.loads(studio_bridge._respond(b"{}"))
    assert response == {"ok": False, "error": "Bridge internal error: RuntimeError"}


def test_protocol_main_reads_once_and_emits_no_other_output(
    payload: dict[str, object], monkeypatch: pytest.MonkeyPatch,
) -> None:
    source = io.TextIOWrapper(io.BytesIO(json.dumps(payload).encode("utf-8")))
    sink = io.TextIOWrapper(io.BytesIO())
    monkeypatch.setattr(studio_bridge.sys, "stdin", source)
    monkeypatch.setattr(studio_bridge.sys, "stdout", sink)
    assert studio_bridge.main() == 0
    result = json.loads(sink.buffer.getvalue())
    assert result["ok"] is True
    assert result["result"]["choices"]["source_count"] == 1


def test_subprocess_module_protocol_with_current_pixi_python(payload: dict[str, object]) -> None:
    process = subprocess.run(
        [sys.executable, "-m", "valeton_gp150_lab.studio_bridge"],
        input=json.dumps(payload).encode("utf-8"), capture_output=True, timeout=20, check=False,
    )
    assert process.returncode == 0
    assert process.stderr == b""
    assert json.loads(process.stdout)["ok"] is True


def test_resource_registry_is_used_in_choices_inspection_and_compilation(
    payload: dict[str, object],
) -> None:
    catalogue = _catalogue()
    catalogue["modules"][3]["module"] = [
        {"fxid": 0x10000000 + slot, "name": f"NAM Slot {slot + 1}", "type": "A2 Lite",
         "alg": [{"algId": index, "name": name, "min": 0, "max": 100, "step": 1,
                  "widgetType": 0, "sync": "-1"} for index, name in enumerate(
                      ("Gain", "VOL", "Bass", "Middle", "Treble", "Presence"))]}
        for slot in range(20)
    ]
    Path(payload["catalogue"]).write_text(json.dumps(catalogue), encoding="utf-8")
    donor = bytearray(_source())
    struct.pack_into("<H", donor, 42, 1)
    struct.pack_into("<I6f", donor, 340, 0x10000003, *([50] * 6))
    donor[14:16] = bytes(2)
    donor[14:16] = crc16_modbus(bytes(donor[12:1124])).to_bytes(2, "big")
    resources = {
        "schemaVersion": 1, "device": "gp150", "revision": 1, "entries": [{
            "kind": "nam", "slot": 20, "name": "Observed NAM", "status": "observed",
            "observedAt": "2026-10-22T16:20:00Z", "provenance": "Synthetic Suite observation",
        }],
    }
    request = {**payload, "resources": resources, "sources": {
        **payload["sources"], "donor.prst": base64.b64encode(donor).decode("ascii"),
    }}
    models = studio_bridge.dispatch(request)["choices"]["modules"][3]["models"]
    choice = next(model for model in models if model["fx_uid"] == 0x10000013)
    assert choice["available"] is True
    assert choice["resource"]["slot"] == 20
    result = studio_bridge.dispatch({
        **request, "action": "compile", "base": "base.prst",
        "plan": {"modules": [{"module_index": 3, "fx_uid": 0x10000013}]},
    })
    assert result["preset_nam"] == 1
    assert result["modules"][3]["resource"]["name"] == "Observed NAM"
    assert result["resource_registry"] == result["report"]["resource_registry"]
    assert result["report"]["module_edits"][0]["donor"]["strategy"] == (
        "native_family_uid_substitution"
    )
