"""Synthetic composition tests; no proprietary export bytes are fixtures."""

import copy
import math
import struct
from pathlib import Path

import pytest

from valeton_gp150_lab.prst import crc16_modbus, validate_prst
from valeton_gp150_lab.rig import RigBank


def _crc(data: bytearray) -> bytes:
    data[14:16] = bytes(2)
    data[14:16] = crc16_modbus(bytes(data[12:1124])).to_bytes(2, "big")
    return bytes(data)


def _native(uid: int = 101, *, module: int = 4, slot: int = 0) -> bytes:
    data = bytearray(1128)
    struct.pack_into("<HHHHHHH", data, 0, 0x3011, 1124, slot, 0, 0x3010, 1112, 0x1500)
    blocks = [(16, 16, 0xFFFF), (32, 84, 0x3020), (116, 832, 0x3030),
              (948, 16, 0x3050), (964, 116, 0x3060), (1080, 8, 0x3070),
              (1088, 40, 0x3080)]
    for offset, size, tag in blocks:
        struct.pack_into("<HH", data, offset, tag, size - 4)
    data[44:60] = b"LONG BASE NAME".ljust(16, b"\0")
    data[120:132] = bytes(range(12))
    for index in range(12):
        struct.pack_into("<HHI15f", data, 132 + 68 * index, 0, 0, 100, *([50.0] * 15))
    struct.pack_into("<I", data, 136 + 68 * module, uid)
    struct.pack_into("<f", data, 140 + 68 * module + 4, 0.0)
    data[70:75] = b"INFO!"
    data[1000:1005] = b"EXPR!"
    return _crc(data)


def _param(index: int, name: str, minimum: int = 0, maximum: int = 100,
           step: float = 1, widget: int = 0, sync: int = -1) -> dict[str, object]:
    return {"algId": index, "name": name, "min": minimum, "max": maximum,
            "step": step, "widgetType": widget, "sync": str(sync)}


def _catalogue() -> dict[str, object]:
    return {"modules": [
        {"moduleId": index, "name": f"M{index}", "module": [
            {"fxid": 100, "name": "None", "type": "None", "alg": []},
            {"fxid": 101, "name": "Stock A", "type": "Clean", "alg": [
                _param(0, "Gain"), _param(1, "Sync", 0, 1, widget=1),
                _param(2, "Time", 20, 4000, sync=1), _param(5, "Decimal", 0, 10, 0.1),
                _param(7, "Unqualified", widget=3)]},
            {"fxid": 102, "name": "Stock B", "type": "Clean", "alg": [
                _param(0, "Gain"), _param(1, "Sync", 0, 1, widget=1),
                _param(2, "Time", 20, 4000, sync=1)]},
        ]} for index in range(12)
    ]}


def _bank() -> RigBank:
    return RigBank({"a.prst": _native(), "b.prst": _native(102, slot=1)}, _catalogue())


def test_empty_plan_is_exact_and_renaming_preserves_opaque_base() -> None:
    base = _native()
    bank = _bank()
    empty = bank.compile(base, {})
    assert empty.data == base
    assert empty.report["noop"] is True
    renamed = bank.compile(base, {"name": "NEW RIG"})
    assert renamed.data[44:60] == b"NEW RIG\0" + bytes(8)
    assert renamed.data[60:] == base[60:]
    assert validate_prst(renamed.data)["valid"] is True
    assert base == _native()


def test_donor_composition_preserves_hidden_float_bits_and_base_assignments() -> None:
    donor = bytearray(_native(102, slot=1))
    # Hidden NaN payload and unusual float: never regenerate from catalogue defaults.
    struct.pack_into("<II", donor, 140 + 68 * 4 + 4 * 10, 0x7FA12345, 0x80000000)
    native_donor = _crc(donor)
    bank = RigBank({"base": _native(), "donor": native_donor}, _catalogue())
    plan = {"name": "RIFF", "order": list(reversed(range(12))), "modules": [
        {"module_index": 4, "fx_uid": 102, "enabled": True, "parameters": {"0": 73}}
    ]}
    result = bank.compile(_native(), plan)
    assert struct.unpack_from("<I", result.data, 408)[0] == 102
    assert struct.unpack_from("<f", result.data, 412)[0] == 73
    assert result.data[452:460] == native_donor[452:460]
    assert result.data[1000:1005] == b"EXPR!"
    assert result.data[120:132] == bytes(reversed(range(12)))
    assert struct.unpack_from("<I", result.data, 1092)[0] == 1 << 4
    assert validate_prst(result.data)["valid"] is True
    assert result.report["opaque_base_bytes_preserved"] is True
    assert result.report["module_edits"][0]["donor"]["source"] == "donor"


def test_explicit_same_model_donor_is_exact_before_edits() -> None:
    second = bytearray(_native())
    struct.pack_into("<f", second, 412, 27)
    second_native = _crc(second)
    bank = RigBank({"first": _native(), "second": second_native}, _catalogue())
    choices = bank.choices()
    model = next(item for item in choices["modules"][4]["models"] if item["fx_uid"] == 101)
    donor_id = next(item["donor_id"] for item in model["donors"] if item["source"] == "second")
    result = bank.compile(_native(), {"modules": [{"module_index": 4, "donor_id": donor_id}]})
    assert result.data == second_native


def test_bank_snapshots_caller_mapping_catalogue_and_returns_fresh_choices() -> None:
    sources = {"a": _native()}
    catalogue = _catalogue()
    bank = RigBank(sources, catalogue)
    expected = bank.choices()
    sources.clear()
    catalogue.clear()
    choices = bank.choices()
    choices["modules"].clear()
    assert bank.choices() == expected


@pytest.mark.parametrize("value", [True, False, None, "73", math.nan, math.inf, -1, 101, 73.5])
def test_parameter_invalid_values_fail_without_source_mutation(value: object) -> None:
    base = _native()
    with pytest.raises(ValueError):
        _bank().compile(base, {"modules": [{"module_index": 4, "parameters": {"0": value}}]})
    assert base == _native()


@pytest.mark.parametrize("plan", [
    {"extra": 1}, {"modules": [{"module_index": True}]},
    {"modules": [{"module_index": 4, "fx_uid": True}]},
    {"modules": [{"module_index": 4, "enabled": 1}]},
    {"modules": [{"module_index": 4}, {"module_index": 4}]},
    {"modules": [{"module_index": 4, "parameters": {"00": 1}}]},
    {"modules": [{"module_index": 4, "parameters": {"14": 1}}]},
    {"order": [False] + list(range(1, 12))}, {"order": [0] * 12},
    {"name": "TOO-LONG!"}, {"name": "é"}, {"name": ""}, {"name": "  "},
])
def test_strict_plan_rejects_unsupported_fields_and_types(plan: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        _bank().compile(_native(), plan)


def test_fractional_step_and_sync_gate_are_independent() -> None:
    bank = _bank()
    result = bank.compile(_native(), {"modules": [
        {"module_index": 4, "parameters": {"5": 0.3, "2": 256}}
    ]})
    assert struct.unpack_from("<f", result.data, 432)[0] == pytest.approx(0.3)
    synced = bytearray(_native())
    struct.pack_into("<f", synced, 416, 1)
    synced_bytes = _crc(synced)
    with pytest.raises(ValueError, match="Sync"):
        bank.compile(synced_bytes, {"modules": [{"module_index": 4, "parameters": {"2": 256}}]})
    with pytest.raises(ValueError, match="Sync"):
        bank.compile(synced_bytes, {"modules": [{"module_index": 4, "parameters": {"1": 0}}]})
    with pytest.raises(ValueError, match="Unsupported"):
        bank.compile(_native(), {"modules": [{"module_index": 4, "parameters": {"7": 9}}]})


def test_source_flags_mask_crc_and_order_must_be_consistent() -> None:
    for offset, value, fix_crc in [(406, 1, True), (404, 2, True), (1092, 1, True),
                                   (120, 11, True), (412, 1, False)]:
        bad = bytearray(_native())
        bad[offset] = value
        data = _crc(bad) if fix_crc else bytes(bad)
        with pytest.raises(ValueError):
            RigBank({"bad": data}, _catalogue())
        with pytest.raises(ValueError):
            _bank().compile(data, {})


def test_external_resource_can_be_preserved_or_disabled_but_not_selected() -> None:
    native = _native(101, module=3)
    bank = RigBank({"external": native, "plain": _native()}, _catalogue())
    assert bank.compile(native, {}).data == native
    with pytest.raises(ValueError, match="External"):
        bank.compile(_native(), {"modules": [{"module_index": 3, "fx_uid": 101}]})
    with pytest.raises(ValueError, match="unresolved"):
        bank.compile(native, {"modules": [{"module_index": 3, "enabled": True}]})
    assert bank.compile(native, {"modules": [{"module_index": 3, "enabled": False}]}).data == native


def test_duplicate_catalogue_model_is_unavailable_not_arbitrarily_selected() -> None:
    catalogue = _catalogue()
    variants = catalogue["modules"][4]["module"]
    variants.append(copy.deepcopy(variants[2]))
    bank = RigBank({"base": _native(), "donor": _native(102)}, catalogue)
    model = next(item for item in bank.choices()["modules"][4]["models"] if item["fx_uid"] == 102)
    assert model["available"] is False
    with pytest.raises(ValueError, match="Ambiguous"):
        bank.compile(_native(), {"modules": [{"module_index": 4, "fx_uid": 102}]})


def test_directory_loader_never_modifies_sources(tmp_path: Path) -> None:
    import json

    sample = tmp_path / "a.PRST"
    sample.write_bytes(_native())
    catalogue = tmp_path / "catalogue.json"
    catalogue.write_text(json.dumps(_catalogue()), encoding="utf-8")
    bank = RigBank.from_directory(tmp_path, catalogue)
    bank.compile(sample.read_bytes(), {"name": "COPY"})
    assert sample.read_bytes() == _native()
    assert sorted(path.name for path in tmp_path.iterdir()) == ["a.PRST", "catalogue.json"]


def _resource_catalogue() -> dict[str, object]:
    catalogue = _catalogue()
    catalogue["modules"][3]["module"] = [
        {"fxid": 0x10000000 + slot, "name": f"NAM Slot {slot + 1}", "type": "A2 Lite",
         "alg": [_param(index, name) for index, name in enumerate(
             ("Gain", "VOL", "Bass", "Middle", "Treble", "Presence"))]}
        for slot in range(20)
    ]
    catalogue["modules"][6]["module"] = [
        {"fxid": 0x0A100000 + slot, "name": f"User IR {slot + 1}", "type": "User IR",
         "alg": [_param(1, "Volume"), _param(5, "Low Cut", 19, 2000),
                 _param(6, "High Cut", 2000, 20001), _param(7, "Precision", 0, 1, widget=2)]}
        for slot in range(20)
    ]
    return catalogue


def _resources() -> dict[str, object]:
    return {"schemaVersion": 1, "device": "gp150", "revision": 1,
            "updatedAt": "2026-10-22T16:20:00Z", "warnings": [], "entries": [
                {"kind": kind, "slot": slot, "name": f"My {kind} {slot}",
                 "description": "Observed slot, content hash unknown",
                 "role": "amp" if kind == "nam" else "cab", "status": "observed",
                 "observedAt": "2026-10-22T16:20:00Z", "provenance": "Synthetic UI observation"}
                for kind in ("nam", "ir") for slot in range(1, 21)
            ]}


def _resource_native() -> bytes:
    data = bytearray(_native(0x10000003, module=3))
    struct.pack_into("<H", data, 42, 1)
    struct.pack_into("<6f", data, 344, 40, 50, 50, 50, 50, 50)
    struct.pack_into("<I", data, 400, 0x7FA12345)  # Hidden NAM NaN payload.
    struct.pack_into("<I", data, 544, 0x0A100005)
    struct.pack_into("<f", data, 552, 42)
    struct.pack_into("<3f", data, 568, 19, 20001, 0)
    struct.pack_into("<I", data, 604, 0x80000000)  # Hidden IR negative zero.
    return _crc(data)


@pytest.mark.parametrize("kind,module,first_uid", [("nam", 3, 0x10000000), ("ir", 6, 0x0A100000)])
@pytest.mark.parametrize("slot", [1, 20])
def test_declared_resource_slots_use_native_family_donor(
    kind: str, module: int, first_uid: int, slot: int,
) -> None:
    native = _resource_native()
    bank = RigBank({"base": _native(), "donor": native}, _resource_catalogue(), _resources())
    choice = next(model for model in bank.choices()["modules"][module]["models"]
                  if model["fx_uid"] == first_uid + slot - 1)
    assert choice["available"] is True
    assert choice["name"] == f"My {kind} {slot}"
    assert choice["donors"][0]["strategy"] == "native_family_uid_substitution"
    result = bank.compile(_native(), {"modules": [{
        "module_index": module, "fx_uid": first_uid + slot - 1, "enabled": True,
    }]})
    offset = 132 + 68 * module
    assert struct.unpack_from("<I", result.data, offset + 4)[0] == first_uid + slot - 1
    assert result.data[offset + 8 : offset + 68] == native[offset + 8 : offset + 68]
    assert int.from_bytes(result.data[42:44], "little") == (1 if kind == "nam" else 0)
    assert result.report["module_edits"][0]["resource"]["slot"] == slot
    assert result.report["resource_registry"]["entry_count"] == 40
    assert validate_prst(result.data)["valid"] is True
    assert native == _resource_native()


def test_resource_exact_donor_preserves_record_and_nam_bypass_preserves_mode() -> None:
    bank = RigBank({"native": _resource_native()}, _resource_catalogue(), _resources())
    result = bank.compile(_native(), {"modules": [{"module_index": 3, "fx_uid": 0x10000003}]})
    assert result.data[336:404] == _resource_native()[336:404]
    assert result.report["module_edits"][0]["donor"]["strategy"] == "exact_native_record"
    bypassed = bank.compile(result.data, {"modules": [{"module_index": 3, "enabled": False}]})
    assert bypassed.data[42:44] == b"\x01\x00"
    ir_only = bank.compile(result.data, {"modules": [{"module_index": 6, "fx_uid": 0x0A100013}]})
    assert ir_only.data[42:44] == b"\x01\x00"
    assert bank.compile(result.data, {}).data == result.data


def test_resources_require_registry_and_qualified_catalogue_and_native_donor() -> None:
    catalogue = _resource_catalogue()
    sources = {"native": _resource_native()}
    plan = {"modules": [{"module_index": 3, "fx_uid": 0x10000013}]}
    with pytest.raises(ValueError):
        RigBank(sources, catalogue).compile(_native(), plan)
    catalogue["modules"][3]["module"][19]["alg"][0]["max"] = 99
    bank = RigBank(sources, catalogue, _resources())
    with pytest.raises(ValueError, match="schema"):
        bank.compile(_native(), plan)
    bank = RigBank({"base": _native()}, _resource_catalogue(), _resources())
    with pytest.raises(ValueError, match="donor"):
        bank.compile(_native(), plan)


def test_nam_family_donor_must_already_carry_nam_mode() -> None:
    native = bytearray(_resource_native())
    native[42:44] = bytes(2)
    bank = RigBank({"wrong mode": _crc(native)}, _resource_catalogue(), _resources())
    with pytest.raises(ValueError, match="donor"):
        bank.compile(_native(), {"modules": [{"module_index": 3, "fx_uid": 0x10000000}]})


@pytest.mark.parametrize("patch", [
    {"schemaVersion": True}, {"schemaVersion": 2}, {"device": "headrush"},
    {"revision": True}, {"revision": -1}, {"entries": {}},
])
def test_resource_registry_header_is_strict(patch: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        RigBank({"native": _resource_native()}, _resource_catalogue(), {**_resources(), **patch})


@pytest.mark.parametrize("patch", [
    {"slot": 0}, {"slot": 21}, {"slot": True}, {"kind": "snapTone"},
    {"status": "verified"}, {"provenance": ""}, {"observedAt": "yesterday"},
    {"observedAt": "2026-10-22T16:20:00"}, {"name": "\ud800"}, {"role": "speaker"},
])
def test_resource_registry_entry_is_strict(patch: dict[str, object]) -> None:
    resources = _resources()
    resources["entries"][0].update(patch)
    with pytest.raises(ValueError):
        RigBank({"native": _resource_native()}, _resource_catalogue(), resources)


def test_resource_registry_duplicate_bindings_fail_and_removal_revokes_choices() -> None:
    resources = _resources()
    resources["entries"][1]["slot"] = 1
    with pytest.raises(ValueError, match="Duplicate"):
        RigBank({"native": _resource_native()}, _resource_catalogue(), resources)
    resources = _resources()
    resources["entries"] = resources["entries"][1:]
    bank = RigBank({"native": _resource_native()}, _resource_catalogue(), resources)
    assert not any(model["fx_uid"] == 0x10000000
                   for model in bank.choices()["modules"][3]["models"])
    with pytest.raises(ValueError):
        bank.compile(_native(), {"modules": [{"module_index": 3, "fx_uid": 0x10000000}]})


def test_user_resource_can_be_declared_without_fabricating_an_observation() -> None:
    resources = _resources()
    resources["entries"][0].update({
        "status": "user", "observedAt": "", "provenance": "Saisie utilisateur.",
        "observedName": None, "observedSlot": None,
    })
    bank = RigBank({"native": _resource_native()}, _resource_catalogue(), resources)
    model = next(item for item in bank.choices()["modules"][3]["models"]
                 if item["fx_uid"] == 0x10000000)
    assert model["available"] is True
    assert model["resource"]["status"] == "user"
    assert model["resource"]["observedAt"] == ""
    assert model["resource"]["file_identity_verified"] is False
    resources["entries"][0]["observedSlot"] = 1
    with pytest.raises(ValueError, match="observation timestamp"):
        RigBank({"native": _resource_native()}, _resource_catalogue(), resources)
