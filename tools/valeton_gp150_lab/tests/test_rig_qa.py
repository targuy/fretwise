"""Independent composition checks using synthetic records and optional local evidence."""

import copy
import hashlib
import json
import struct
from pathlib import Path

import pytest

from valeton_gp150_lab.rig import RigBank

_NONE = 0x06000003
_AMP = 0x07000001
_DONOR = 0x07000003
_DELAY = 0x0B00001F


def _seal(data: bytearray) -> bytes:
    """Compute the independent, non-reflected representation of MODBUS CRC."""
    data[14:16] = b"\0\0"
    crc = 0xFFFF
    for value in data[12:1124]:
        reflected = int(f"{value:08b}"[::-1], 2)
        crc ^= reflected << 8
        for _ in range(8):
            crc = ((crc << 1) ^ (0x8005 if crc & 0x8000 else 0)) & 0xFFFF
    data[14:16] = int(f"{crc:016b}"[::-1], 2).to_bytes(2, "big")
    return bytes(data)


def _source(*, donor: bool = False) -> bytes:
    data = bytearray(1128)
    struct.pack_into("<7H", data, 0, 0x3011, 1124, 17, 0, 0x3010, 1112, 0x1500)
    for offset, size, tag in ((16, 16, 0xFFFF), (32, 84, 0x3020), (116, 832, 0x3030),
                              (948, 16, 0x3050), (964, 116, 0x3060),
                              (1080, 8, 0x3070), (1088, 40, 0x3080)):
        struct.pack_into("<HH", data, offset, tag, size - 4)
    data[44:60] = b"QA BASE\0" + bytes(8)
    data[120:132] = bytes(range(12))
    for index in range(12):
        struct.pack_into("<HHI", data, 132 + 68 * index, int(index in (4, 9, 11)), 0, _NONE)
    struct.pack_into("<I3f", data, 408, _DONOR if donor else _AMP, 73 if donor else 50, 50, 50)
    struct.pack_into("<I", data, 748, _DELAY)
    struct.pack_into("<f", data, 756, 500)
    # Hidden NaN payload and negative zero must survive without float reserialization.
    struct.pack_into("<II", data, 464, 0x7FC12345 if donor else 0x7FC54321, 0x80000000)
    data[64:80] = bytes(range(16))
    data[1000:1032] = bytes(range(32))
    struct.pack_into("<I", data, 1092, (1 << 4) | (1 << 9) | (1 << 11))
    return _seal(data)


def _parameter(index: int, name: str, **extra: object) -> dict[str, object]:
    return {"algId": index, "name": name, "min": 0, "max": 100, "step": 1,
            "widgetType": 0, "sync": "-1", **extra}


def _catalogue() -> dict[str, object]:
    modules = [{"moduleId": index, "name": f"module-{index}", "module": [
        {"fxid": _NONE, "name": "Volume" if index == 11 else "None",
         "type": "Volume" if index == 11 else "None", "alg": []}]} for index in range(12)]
    for uid in (_AMP, _DONOR):
        modules[4]["module"].append({"fxid": uid, "name": str(uid), "type": "Clean", "alg": [
            _parameter(0, "Gain"), _parameter(1, "Tone"),
            _parameter(14, "Unknown", widgetType=3)]})
    modules[9]["module"].append({"fxid": _DELAY, "name": "Delay", "type": "Delay", "alg": [
        _parameter(1, "Time", min=20, max=4000, sync="6"),
        _parameter(6, "Sync", max=1, widgetType=1)]})
    return {"modules": modules}


@pytest.fixture
def bank() -> RigBank:
    return RigBank({"base.prst": _source(), "donor.prst": _source(donor=True)}, _catalogue())


def test_donor_identity_is_record_hash_and_preserves_all_unselected_bytes(bank: RigBank) -> None:
    base, donor = _source(), _source(donor=True)
    record = donor[404:472]
    result = bank.compile(base, {"modules": [{"module_index": 4, "fx_uid": _DONOR,
                                             "donor_id": hashlib.sha256(record).hexdigest()}]})
    assert result.data[404:472] == record
    allowed = set(range(14, 16)) | set(range(404, 472))
    assert all(left == right for i, (left, right) in enumerate(zip(base, result.data, strict=True))
               if i not in allowed)
    assert result.report["source_sha256"] == hashlib.sha256(base).hexdigest()
    assert result.report["output_sha256"] == hashlib.sha256(result.data).hexdigest()
    assert result.data == donor


@pytest.mark.parametrize("module,uid", [(4, _AMP), (9, _DONOR), (4, 0x07000099)])
def test_donor_cannot_be_reused_for_wrong_model_or_module(
    bank: RigBank, module: int, uid: int
) -> None:
    donor_id = hashlib.sha256(_source(donor=True)[404:472]).hexdigest()
    with pytest.raises(ValueError):
        bank.compile(_source(), {"modules": [{"module_index": module, "fx_uid": uid,
                                               "donor_id": donor_id}]})


def test_catalogue_model_without_native_donor_cannot_be_synthesized() -> None:
    bank = RigBank({"base": _source()}, _catalogue())
    with pytest.raises(ValueError, match="donor"):
        bank.compile(_source(), {"modules": [{"module_index": 4, "fx_uid": _DONOR}]})


def test_explicit_negative_zero_noop_preserves_bits_for_unsupported_control(bank: RigBank) -> None:
    source = _source()
    result = bank.compile(source, {"modules": [{"module_index": 4, "parameters": {"14": 0}}]})
    assert result.data == source
    assert result.data[468:472] == b"\0\0\0\x80"
    assert result.report["noop"] is True


def test_explicit_full_enable_state_noop_includes_volume_with_none_uid(bank: RigBank) -> None:
    plan = {"modules": [{"module_index": i, "enabled": i in (4, 9, 11)} for i in range(12)]}
    assert bank.compile(_source(), plan).data == _source()


def test_bypass_mutates_only_enable_word_mask_and_checksum(bank: RigBank) -> None:
    source = _source()
    result = bank.compile(source, {"modules": [{"module_index": 4, "enabled": False}]})
    assert struct.unpack_from("<H", result.data, 404)[0] == 0
    assert struct.unpack_from("<I", result.data, 1092)[0] == (1 << 9) | (1 << 11)
    assert set(result.report["changed_offsets"]) <= {14, 15, 404, 405, 1092, 1093, 1094, 1095}
    assert result.data[406:472] == source[406:472]


@pytest.mark.parametrize("value", ["-0", "+0", "0.0", "01", " 0", "０", "15", "-1"])
def test_algid_requires_canonical_known_decimal_key(bank: RigBank, value: str) -> None:
    with pytest.raises(ValueError):
        bank.compile(_source(), {"modules": [{"module_index": 4, "parameters": {value: 73}}]})


@pytest.mark.parametrize("field,value", [("module_index", False), ("fx_uid", True),
                                         ("enabled", 1), ("donor_id", 0),
                                         ("parameters", []), ("module_index", 12)])
def test_edit_boundary_rejects_python_json_type_confusion(
    bank: RigBank, field: str, value: object
) -> None:
    with pytest.raises(ValueError):
        bank.compile(_source(), {"modules": [{"module_index": 4, field: value}]})


@pytest.mark.parametrize("change", ["duplicate_alg", "overflow_bound", "tiny_step", "missing_sync"])
def test_ambiguous_or_unrepresentable_catalogue_is_not_editable(change: str) -> None:
    catalogue = _catalogue()
    controls = catalogue["modules"][4]["module"][1]["alg"]
    if change == "duplicate_alg":
        controls.append(copy.deepcopy(controls[0]))
    elif change == "overflow_bound":
        controls[0]["max"] = 1e308
    elif change == "tiny_step":
        controls[0]["step"] = 1e-320
    else:
        controls[0]["sync"] = "12"
    bank = RigBank({"base": _source()}, catalogue)
    assert bank.compile(_source(), {}).data == _source()
    with pytest.raises(ValueError):
        bank.compile(_source(), {"modules": [{"module_index": 4, "parameters": {"0": 73}}]})


def test_sync_on_cannot_be_bypassed_by_combined_plan(bank: RigBank) -> None:
    synced = bytearray(_source())
    struct.pack_into("<f", synced, 776, 1)
    for parameters in ({"6": 0, "1": 256}, {"1": 256, "6": 0}):
        with pytest.raises(ValueError, match="Sync"):
            bank.compile(_seal(synced), {"modules": [{"module_index": 9,
                                                       "parameters": parameters}]})


def test_all_local_backup_presets_have_exact_noop_roundtrip() -> None:
    root = Path(__file__).resolve().parents[1]
    backup = root / "samples/capture_01/backup"
    catalogue_path = root / "reports/catalog-20261022.json"
    files = sorted(backup.glob("*.prst"))
    if len(files) != 200 or not catalogue_path.is_file():
        pytest.skip("Private local corpus is not a distributed test fixture")
    catalogue = json.loads(catalogue_path.read_text(encoding="utf-8"))["source_document"]
    sources = {path.name: path.read_bytes() for path in files}
    bank = RigBank(sources, catalogue)
    for name, source in sources.items():
        result = bank.compile(source, {})
        assert result.data == source, name
        assert result.report["changed_offsets"] == [], name
    assert {path.name: path.read_bytes() for path in files} == sources
