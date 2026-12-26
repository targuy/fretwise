"""Synthetic codec, catalogue ambiguity and source-preservation checks."""

import json
import math
import struct
from hashlib import sha256
from pathlib import Path

import pytest

from valeton_gp150_lab import effects
from valeton_gp150_lab.effects import decode_effects, inspect_effects, rebuild_effects_block
from valeton_gp150_lab.prst import crc16_modbus


def _source() -> bytes:
    data = bytearray((index * 23 + 9) % 256 for index in range(1128))
    for offset, value in [(0, 0x3011), (2, 1124), (4, 3), (6, 0),
                          (8, 0x3010), (10, 1112), (12, 0x1500)]:
        struct.pack_into("<H", data, offset, value)
    for offset, size, tag in [(16, 16, 0xFFFF), (32, 84, 0x3020), (116, 832, 0x3030),
                              (948, 16, 0x3050), (964, 116, 0x3060),
                              (1080, 8, 0x3070), (1088, 40, 0x3080)]:
        struct.pack_into("<HH", data, offset, tag, size - 4)
    data[120:132] = bytes(reversed(range(12)))
    for index in range(12):
        start = 132 + index * 68
        struct.pack_into("<HHI", data, start, index % 2, 0x200 + index, 0x07000001 + index)
        for parameter in range(15):
            struct.pack_into("<f", data, start + 8 + 4 * parameter, index * 20 + parameter / 2)
    data[-4:] = bytes(4)
    data[14:16] = bytes(2)
    data[14:16] = crc16_modbus(bytes(data[12:1124])).to_bytes(2, "big")
    return bytes(data)


def _first_record(report: dict[str, object]) -> dict[str, object]:
    records = report["effects"]
    assert isinstance(records, list)
    record = records[0]
    assert isinstance(record, dict)
    return record


def _catalogue() -> dict[str, object]:
    return {
        "modules": [{"moduleId": 0, "name": "PRE", "module": [
            {"fxid": 0x07000001, "name": "synthetic", "unknown": {"keep": [1, 2]},
             "alg": [{"name": "sparse", "algId": "5"}, {"name": "last", "algId": 14}]},
            {"fxid": 0x07000001, "name": "duplicate", "alg": [{"algId": 2}]},
        ]}],
        "unknown_root": ["retain"],
    }


def test_all_effect_bytes_round_trip_without_copying_raw_hex() -> None:
    source = _source()
    report = decode_effects(source)
    assert report["chain_order"] == list(reversed(range(12)))
    assert report["chain_order_is_permutation"] is True
    record = _first_record(report)
    assert record["enable_u16"] == 0
    assert record["module_invalid_raw_u16"] == 0x200
    assert record["fx_uid"] == 0x07000001
    assert bytes.fromhex(str(report["source_raw_hex"])) == source
    report["effects_block_hex"] = "not used by the codec"
    record["raw_hex"] = "not used by the codec"
    assert rebuild_effects_block(report) == source[116:948]


@pytest.mark.parametrize(
    ("raw", "classification"),
    [(0x80000000, "finite"), (0x7F800000, "positive_infinity"),
     (0xFF800000, "negative_infinity"), (0x7FC01234, "nan"), (0x7FA01234, "nan")],
)
def test_nonfinite_payloads_and_negative_zero_keep_exact_bits(
    raw: int, classification: str,
) -> None:
    source = bytearray(_source())
    struct.pack_into("<I", source, 140, raw)
    report = decode_effects(bytes(source))  # Low-level codec deliberately ignores stale CRC.
    parameters = _first_record(report)["parameters"]
    assert isinstance(parameters, list)
    assert parameters[0]["raw_u32"] == raw
    assert parameters[0]["classification"] == classification
    if classification == "finite":
        assert math.copysign(1, parameters[0]["value"]) == -1
    else:
        assert parameters[0]["value"] is None
    json.dumps(report, allow_nan=False)
    assert rebuild_effects_block(report) == source[116:948]


def test_catalogue_join_retains_duplicates_sparse_indices_and_unknown_values() -> None:
    catalogue = _catalogue()
    report = decode_effects(_source(), catalogue)
    record = _first_record(report)
    assert record["catalogue_match_status"] == "ambiguous_candidates"
    matches = record["catalogue_matches"]
    assert isinstance(matches, list)
    assert len(matches) == 2
    assert matches[0]["parameter_bindings"][0]["slot_index"] == 5
    assert matches[0]["parameter_bindings"][1]["slot_index"] == 14
    assert matches[0]["variant_raw"]["unknown"] == {"keep": [1, 2]}
    assert report["catalogue_source_document"] == catalogue
    assert rebuild_effects_block(report) == _source()[116:948]
    records = report["effects"]
    assert isinstance(records, list)
    assert records[1]["catalogue_match_status"] == "unmatched"


def test_uid_join_requires_module_index_and_does_not_use_chain_position() -> None:
    document = {"modules": [{"moduleId": 1, "name": "WAH", "module": [
        {"fxid": 0x07000001, "alg": []}]}]}
    report = decode_effects(_source(), document)
    assert _first_record(report)["catalogue_match_status"] == "unmatched"


def test_invalid_chain_order_is_observed_and_preserved() -> None:
    data = bytearray(_source())
    data[120] = 255
    report = decode_effects(bytes(data))
    assert report["chain_order_is_permutation"] is False
    assert rebuild_effects_block(report) == data[116:948]


@pytest.mark.parametrize("size", [0, 116, 948, 1127, 1129])
def test_wrong_file_sizes_are_rejected(size: int) -> None:
    with pytest.raises(ValueError, match="exactly 1128"):
        decode_effects(bytes(size))


def test_inspection_requires_valid_profile_crc_and_preserves_both_sources(tmp_path: Path) -> None:
    source, catalog = tmp_path / "synthetic.prst", tmp_path / "catalog.json"
    source.write_bytes(_source())
    catalog.write_text(json.dumps(_catalogue()), encoding="utf-8")
    before = source.read_bytes(), catalog.read_bytes()
    report = inspect_effects(source, catalog)
    assert report["source_profile_valid"] is True
    identity = report["source"]
    assert isinstance(identity, dict)
    assert identity["sha256"] == sha256(before[0]).hexdigest()
    assert (source.read_bytes(), catalog.read_bytes()) == before
    data = bytearray(before[0])
    data[140] ^= 1
    source.write_bytes(data)
    with pytest.raises(ValueError, match="profile and CRC"):
        inspect_effects(source, catalog)


def test_catalogue_file_rejects_duplicate_json_keys(tmp_path: Path) -> None:
    source, catalog = tmp_path / "synthetic.prst", tmp_path / "catalog.json"
    source.write_bytes(_source())
    catalog.write_text('{"modules":[],"modules":[]}', encoding="utf-8")
    with pytest.raises(ValueError, match="Duplicate"):
        inspect_effects(source, catalog)


@pytest.mark.parametrize("value", [float("inf"), float("nan"), object()])
def test_direct_catalogue_rejects_values_not_safe_for_json(value: object) -> None:
    with pytest.raises(ValueError, match="non-finite|non-JSON"):
        decode_effects(_source(), {"modules": [], "unknown": value})


def test_direct_catalogue_node_budget_is_bounded(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(effects, "_MAX_CATALOGUE_NODES", 10)
    with pytest.raises(ValueError, match="budget"):
        decode_effects(_source(), {"modules": [], "unknown": [None] * 20})


@pytest.mark.parametrize("value", [True, -1, 65536])
def test_rebuild_rejects_invalid_uint16_values(value: object) -> None:
    report = decode_effects(_source())
    _first_record(report)["module_invalid_raw_u16"] = value
    with pytest.raises(ValueError, match="unsigned 16-bit"):
        rebuild_effects_block(report)


def test_rebuild_requires_all_records_and_all_parameter_words() -> None:
    report = decode_effects(_source())
    _first_record(report)["parameters"] = []
    with pytest.raises(ValueError, match="15 parameter"):
        rebuild_effects_block(report)
    report["effects"] = []
    with pytest.raises(ValueError, match="12 records"):
        rebuild_effects_block(report)
