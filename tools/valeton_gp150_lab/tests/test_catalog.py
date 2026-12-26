"""Synthetic catalog tests; no vendor data or device connections are needed."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import cast

import pytest

from valeton_gp150_lab import catalog
from valeton_gp150_lab.catalog import CatalogError, analyze_catalog


def _parameter(**updates: object) -> dict[str, object]:
    result: dict[str, object] = {
        "name": "Mode",
        "algId": "7",
        "sync": "-1",
        "defaultValue": "1",
        "valueRange": "Clean、Drive",
        "min": "0",
        "max": "1",
        "step": 1,
        "code": "UnknownConversion_900",
        "widgetType": 2,
        "show": [
            {
                "code": "UnknownConversion_901",
                "min": "0",
                "max": "1",
                "range": "0~1",
                "showValue": "Clean, Drive",
                "unmapped_display": {"bytes": [0, 255]},
            }
        ],
        "unmapped_parameter": "kept",
    }
    result.update(updates)
    return result


def _document(parameters: list[object] | None = None) -> dict[str, object]:
    return {
        "unmapped_root": {"long_text": "z" * 10000},
        "modules": [
            {
                "moduleId": "5",
                "name": "SYNTHETIC",
                "unmapped_module": [None, True, 12.5],
                "module": [
                    {
                        "fxid": "100663299",
                        "fxtitle": "Synthetic FX",
                        "name": "SYN",
                        "type": "Synthetic",
                        "origin": "Test fixture",
                        "unknown_variant": {"value": "preserved"},
                        "alg": parameters if parameters is not None else [_parameter()],
                    }
                ],
            }
        ],
    }


def _write(tmp_path: Path, document: object) -> Path:
    path = tmp_path / "module150_data.json"
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    return path


def _parameters(report: dict[str, object]) -> list[dict[str, object]]:
    modules = cast(list[dict[str, object]], report["modules"])
    variants = cast(list[dict[str, object]], modules[0]["variants"])
    return cast(list[dict[str, object]], variants[0]["parameters"])


def _codes(report: dict[str, object]) -> set[str]:
    return {str(issue["code"]) for issue in cast(list[dict[str, object]], report["anomalies"])}


def test_catalog_preserves_unknown_fields_and_source_bytes(tmp_path: Path) -> None:
    document = _document()
    path = _write(tmp_path, document)
    before = path.read_bytes()

    report = analyze_catalog(path)

    assert report["source_document"] == document
    assert path.read_bytes() == before
    source = cast(dict[str, object], report["source"])
    assert source["sha256"] == hashlib.sha256(before).hexdigest()
    assert source["size_bytes"] == len(before)
    assert source["path"] == str(path.resolve())
    assert json.loads(json.dumps(report, allow_nan=False))["source_document"] == document
    assert report["summary"] == {
        "module_count": 1,
        "variant_count": 1,
        "parameter_count": 1,
        "anomaly_count": 0,
    }
    assert report["device_model"] is None
    assert report["prst_encoding_status"] == "unverified"


def test_catalog_normalizes_metadata_without_inventing_enum_or_conversion(tmp_path: Path) -> None:
    report = analyze_catalog(_write(tmp_path, _document()))
    parameter = _parameters(report)[0]

    assert parameter["alg_id"] == 7
    assert parameter["minimum"] == 0
    assert parameter["maximum"] == 1
    assert parameter["default"] == 1
    assert parameter["step"] == 1
    assert parameter["sync"] == -1
    assert parameter["conversion_code"] == "UnknownConversion_900"
    assert parameter["enum_mapping_status"] == "unverified"
    assert parameter["conversion_semantics_status"] == "unverified"
    candidates = cast(list[dict[str, object]], parameter["enum_label_candidates"])
    assert [candidate["labels"] for candidate in candidates] == [
        ["Clean", "Drive"],
        ["Clean", "Drive"],
    ]
    assert all("values" not in candidate for candidate in candidates)


def test_catalog_fractions_and_numeric_ranges_are_not_split_as_enums(tmp_path: Path) -> None:
    parameter = _parameter(valueRange="1/4", show=[], min="-24", max="0", defaultValue="-12")
    normalized = _parameters(analyze_catalog(_write(tmp_path, _document([parameter]))))[0]
    assert normalized["enum_label_candidates"] == []
    assert normalized["default"] == -12


def test_catalog_fractional_defaults_remain_numeric(tmp_path: Path) -> None:
    parameter = _parameter(
        valueRange="0.10Hz-10.00Hz",
        min="0.10",
        max="10.00",
        defaultValue="0.50",
        step="0.1",
        show=[],
    )
    normalized = _parameters(analyze_catalog(_write(tmp_path, _document([parameter]))))[0]
    assert normalized["minimum"] == 0.1
    assert normalized["default"] == 0.5
    assert normalized["step"] == 0.1


def test_catalog_reports_contradictory_metadata_without_repairing_source(tmp_path: Path) -> None:
    parameter = _parameter(min="2", max="1", defaultValue="9", step="0")
    document = _document([parameter, _parameter()])
    report = analyze_catalog(_write(tmp_path, document))

    assert {
        "reversed_bounds",
        "default_outside_bounds",
        "non_positive_step",
        "duplicate_identifier",
    } <= _codes(report)
    assert report["source_document"] == document
    assert _parameters(report)[0]["minimum"] == 2


def test_catalog_rejects_bool_as_identifier_and_numeric_value(tmp_path: Path) -> None:
    report = analyze_catalog(_write(tmp_path, _document([_parameter(algId=True, min=False)])))
    normalized = _parameters(report)[0]
    assert normalized["alg_id"] is None
    assert normalized["minimum"] is None
    assert {"invalid_integer_field", "invalid_numeric_field"} <= _codes(report)


def test_catalog_keeps_invalid_shapes_and_reports_their_locations(tmp_path: Path) -> None:
    document = _document([None, _parameter(show="not an array")])
    report = analyze_catalog(_write(tmp_path, document))
    assert {"invalid_object", "invalid_array"} <= _codes(report)
    assert report["source_document"] == document
    issues = cast(list[dict[str, object]], report["anomalies"])
    assert any(issue["path"] == "$.modules[0].module[0].alg[0]" for issue in issues)
    assert len(_parameters(report)) == 1


def test_catalog_reports_enum_count_mismatch_and_empty_labels(tmp_path: Path) -> None:
    report = analyze_catalog(_write(tmp_path, _document([_parameter(valueRange="A,,B,C")])))
    assert {"enum_cardinality_mismatch", "empty_enum_label"} <= _codes(report)


@pytest.mark.parametrize(
    "payload",
    [
        b'{"modules": [], "modules": []}',
        b'{"modules": [], "nested": {"duplicate": 1, "duplicate": 2}}',
        b'{"modules": [], "value": NaN}',
        b'{"modules": [], "value": Infinity}',
        b'{"modules": [], "value": 1e9999}',
        b"[]",
        b"broken JSON",
        b"\xff",
    ],
)
def test_catalog_rejects_ambiguous_or_invalid_json(tmp_path: Path, payload: bytes) -> None:
    path = tmp_path / "invalid.json"
    path.write_bytes(payload)
    with pytest.raises(CatalogError):
        analyze_catalog(path)
    assert path.read_bytes() == payload


def test_catalog_reports_non_finite_numeric_strings(tmp_path: Path) -> None:
    document = _document([_parameter(defaultValue="NaN", min="1e9999")])
    report = analyze_catalog(_write(tmp_path, document))
    assert "invalid_numeric_field" in _codes(report)
    assert _parameters(report)[0]["default"] is None
    assert report["source_document"] == document
    json.dumps(report, allow_nan=False)


def test_catalog_accepts_utf8_bom_and_hashes_exact_input(tmp_path: Path) -> None:
    path = tmp_path / "catalog.json"
    payload = b'\xef\xbb\xbf{"modules": []}'
    path.write_bytes(payload)
    source = cast(dict[str, object], analyze_catalog(path)["source"])
    assert source["sha256"] == hashlib.sha256(payload).hexdigest()


def test_catalog_rejects_oversized_input(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(catalog, "MAX_CATALOG_BYTES", 8)
    with pytest.raises(CatalogError, match="exceeds 8 bytes"):
        analyze_catalog(_write(tmp_path, {"modules": []}))


def test_catalog_rejects_deep_unknown_fields(tmp_path: Path) -> None:
    nested: object = "leaf"
    for _ in range(catalog.MAX_JSON_DEPTH + 1):
        nested = [nested]
    with pytest.raises(CatalogError, match="nesting exceeds"):
        analyze_catalog(_write(tmp_path, {"modules": [], "unknown": nested}))


def test_catalog_missing_file_raises_domain_error(tmp_path: Path) -> None:
    with pytest.raises(CatalogError, match="Cannot analyze catalog"):
        analyze_catalog(tmp_path / "absent.json")


def test_catalog_rejects_excessive_node_count_before_normalization(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(catalog, "MAX_JSON_NODES", 10)
    with pytest.raises(CatalogError, match="exceeds 10 nodes"):
        analyze_catalog(_write(tmp_path, {"modules": [None] * 20}))


def test_catalog_rejects_excessive_anomaly_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(catalog, "MAX_CATALOG_ISSUES", 2)
    with pytest.raises(CatalogError, match="exceeds 2 anomalies"):
        analyze_catalog(_write(tmp_path, {"modules": [None] * 3}))
