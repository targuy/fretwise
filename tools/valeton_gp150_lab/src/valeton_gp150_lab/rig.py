"""Compose offline PRST candidates from complete native effect-record donors.

Catalogue values are raw file values. This module does not infer display-unit
conversions, external-resource identities or device acceptance. It never writes.
"""

import hashlib
import json
import math
import struct
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import cast

from .catalog import analyze_catalog
from .effects import decode_effects
from .files import read_bounded
from .prst import PRST_SIZE, crc16_modbus, validate_prst

_COUNT = 12
_START = 132
_SIZE = 68
_MAX_SOURCES = 4096


@dataclass(frozen=True)
class RigResult:
    """An immutable candidate byte string and its JSON-compatible provenance."""

    data: bytes
    report: dict[str, object]


@dataclass(frozen=True)
class _Donor:
    source: str
    source_sha256: str
    record: bytes
    preset_nam: int

    @property
    def donor_id(self) -> str:
        return _sha(self.record)

    @property
    def source_uid(self) -> int:
        return int(struct.unpack_from("<I", self.record, 4)[0])


@dataclass(frozen=True)
class _Resource:
    kind: str
    slot: int
    name: str
    metadata: dict[str, object]

    @property
    def key(self) -> tuple[int, int]:
        return (3, 0x10000000 + self.slot - 1) if self.kind == "nam" else (
            6, 0x0A100000 + self.slot - 1
        )

    def report(self) -> dict[str, object]:
        return {**self.metadata, "fx_uid": self.key[1],
                "file_identity_verified": False,
                "identity_scope": "Device-specific slot/name declaration; no resource file hash"}


@dataclass(frozen=True)
class _Parameter:
    index: int
    name: str
    minimum: float
    maximum: float
    step: float
    widget: int
    sync: int
    editable: bool
    reason: str | None

    def report(self) -> dict[str, object]:
        return {
            "alg_id": self.index, "name": self.name,
            "min": self.minimum, "max": self.maximum, "step": self.step,
            "widget_type": self.widget, "sync_alg_id": self.sync if self.sync >= 0 else None,
            "editable": self.editable, "reason": self.reason,
            "value_semantics": "raw_file_value",
        }


@dataclass(frozen=True)
class _Model:
    module: int
    uid: int
    name: str
    kind: str
    parameters: tuple[_Parameter, ...]
    reason: str | None


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _mapping(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, Mapping) or any(not isinstance(key, str) for key in value):
        raise ValueError(f"{label} must be an object with string keys")
    return dict(cast(Mapping[str, object], value))


def _uint(value: object, maximum: int, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= maximum:
        raise ValueError(f"{label} must be an integer in 0..{maximum}")
    return value


def _catalog_int(value: object, label: str) -> int:
    if isinstance(value, str):
        try:
            return int(value)
        except ValueError as exc:
            raise ValueError(f"Invalid catalogue {label}") from exc
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"Invalid catalogue {label}")
    return value


def _number(value: object, label: str, *, catalogue: bool = False) -> float:
    if catalogue and isinstance(value, str):
        try:
            value = float(value)
        except ValueError as exc:
            raise ValueError(f"{label} must be a finite number") from exc
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ValueError(f"{label} must be a finite number, not a boolean or string")
    try:
        result = float(value)
    except OverflowError as exc:
        raise ValueError(f"{label} is too large") from exc
    if not math.isfinite(result):
        raise ValueError(f"{label} must be finite")
    return result


def _check_source(data: bytes, label: str) -> None:
    if not isinstance(data, bytes) or validate_prst(data)["valid"] is not True:
        raise ValueError(f"{label}: valid native 1128-byte PRST profile and CRC required")
    if sorted(data[120:132]) != list(range(_COUNT)):
        raise ValueError(f"{label}: chain order must be a permutation of 0..11")
    mask = 0
    for index in range(_COUNT):
        enabled, secondary = struct.unpack_from("<HH", data, _START + _SIZE * index)
        if enabled not in (0, 1) or secondary != 0:
            raise ValueError(f"{label}: unsupported activation or secondary flag in module {index}")
        mask |= enabled << index
    if struct.unpack_from("<I", data, 1092)[0] != mask:
        raise ValueError(f"{label}: activation mask disagrees with effect records")


def _parameter(raw: dict[str, object]) -> _Parameter:
    index = _catalog_int(raw.get("algId"), "algId")
    if not 0 <= index < 15:
        raise ValueError("Catalogue algId must address one of 15 stored words")
    name = raw.get("name")
    if not isinstance(name, str) or not name:
        raise ValueError("Catalogue parameter name missing")
    minimum = _number(raw.get("min"), "minimum", catalogue=True)
    maximum = _number(raw.get("max"), "maximum", catalogue=True)
    step = _number(raw.get("step"), "step", catalogue=True)
    if minimum > maximum or step <= 0:
        raise ValueError("Catalogue parameter bounds or step are invalid")
    try:
        bounds = struct.unpack("<2f", struct.pack("<2f", minimum, maximum))
    except (OverflowError, struct.error) as exc:
        raise ValueError("Catalogue bounds exceed finite float32 storage") from exc
    if not all(math.isfinite(value) for value in bounds):
        raise ValueError("Catalogue bounds exceed finite float32 storage")
    if not math.isfinite((maximum - minimum) / step):
        raise ValueError("Catalogue parameter step is too small")
    widget = _catalog_int(raw.get("widgetType"), "widgetType")
    sync = _catalog_int(raw.get("sync", "-1"), "sync")
    if not -1 <= sync < 15 or sync == index:
        raise ValueError("Catalogue Sync binding is unsupported")
    reason = None
    if widget not in (0, 1, 2):
        reason = "Unsupported widget/conversion; native value is preserved"
    if name.casefold() == "sync":
        reason = "Sync transitions and time conversion are not qualified"
    return _Parameter(index, name, minimum, maximum, step, widget, sync, reason is None, reason)


def _model(module: int, uid: int, raw: dict[str, object]) -> _Model:
    name, kind = raw.get("name"), raw.get("type")
    if not isinstance(name, str) or not isinstance(kind, str):
        raise ValueError("Catalogue model name/type missing")
    reason = None
    if module == 3 and uid != 0x06000003:
        reason = "External SnapTone/NAM resource identity is unresolved"
    if "user ir" in (name + " " + kind).casefold() or uid >> 16 == 0x0A10:
        reason = "External user IR resource identity is unresolved"
    raw_parameters = raw.get("alg")
    if not isinstance(raw_parameters, list):
        raise ValueError("Catalogue model alg must be an array")
    parameters = tuple(_parameter(_mapping(item, "catalogue parameter")) for item in raw_parameters)
    if len({parameter.index for parameter in parameters}) != len(parameters):
        raise ValueError("Catalogue model has duplicate algId bindings")
    indices = {parameter.index for parameter in parameters}
    if any(parameter.sync >= 0 and parameter.sync not in indices for parameter in parameters):
        raise ValueError("Catalogue Sync reference has no parameter definition")
    return _Model(module, uid, name, kind, parameters, reason)


def _resource_kind(module: int, uid: int) -> str | None:
    if module == 3 and 0x10000000 <= uid <= 0x10000013:
        return "nam"
    if module == 6 and 0x0A100000 <= uid <= 0x0A100013:
        return "ir"
    return None


def _qualified_resource_model(model: _Model, kind: str) -> bool:
    if _resource_kind(model.module, model.uid) != kind:
        return False
    if kind == "nam":
        if model.kind != "A2 Lite":
            return False
        expected = [(index, name, 0.0, 100.0, 1.0, 0)
                    for index, name in enumerate(("Gain", "VOL", "Bass", "Middle",
                                                  "Treble", "Presence"))]
    else:
        if model.kind != "User IR":
            return False
        expected = [(1, "Volume", 0.0, 100.0, 1.0, 0),
                    (5, "Low Cut", 19.0, 2000.0, 1.0, 0),
                    (6, "High Cut", 2000.0, 20001.0, 1.0, 0),
                    (7, "Precision", 0.0, 1.0, 1.0, 2)]
    actual = [(parameter.index, parameter.name, parameter.minimum, parameter.maximum,
               parameter.step, parameter.widget) for parameter in model.parameters]
    return actual == expected and all(parameter.sync == -1 and parameter.editable
                                     for parameter in model.parameters)


def _resource_text(value: object, label: str, limit: int, *, empty: bool = False) -> str:
    if not isinstance(value, str) or len(value) > limit or (not empty and not value.strip()):
        raise ValueError(f"Resource {label} must be a bounded string")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ValueError(f"Resource {label} contains invalid Unicode") from exc
    if any(ord(char) < 32 and char not in "\n\r\t" for char in value):
        raise ValueError(f"Resource {label} contains control characters")
    return value


def _resource_registry(
    resources: dict[str, object] | None,
) -> tuple[dict[tuple[int, int], _Resource], dict[str, object] | None]:
    if resources is None:
        return {}, None
    raw = _mapping(resources, "resources")
    if _uint(raw.get("schemaVersion"), 1, "resource schemaVersion") != 1:
        raise ValueError("Resource registry schemaVersion must be 1")
    if raw.get("device") != "gp150":
        raise ValueError("Resource registry device must be gp150")
    revision = _uint(raw.get("revision"), 0x7FFFFFFF, "resource revision")
    entries = raw.get("entries")
    if not isinstance(entries, list) or len(entries) > 40:
        raise ValueError("Resource entries must contain at most 40 declared slots")
    result: dict[tuple[int, int], _Resource] = {}
    for value in entries:
        entry = _mapping(value, "resource entry")
        kind = entry.get("kind")
        if kind not in ("nam", "ir"):
            raise ValueError("Resource kind must be nam or ir")
        assert isinstance(kind, str)
        slot = _uint(entry.get("slot"), 20, "resource slot")
        if slot == 0:
            raise ValueError("Resource slots use UI numbering 1..20")
        name = _resource_text(entry.get("name"), "name", 255)
        status = entry.get("status")
        if status not in ("observed", "user"):
            raise ValueError("Resource status must be observed or user")
        role = entry.get("role", "unknown")
        if role not in ("amp", "amp_cab", "cab", "unknown"):
            raise ValueError("Resource role is unsupported")
        metadata: dict[str, object] = {
            "kind": kind, "slot": slot, "name": name, "status": status, "role": role,
            "description": _resource_text(entry.get("description", ""), "description",
                                          4096, empty=True),
            "observedAt": _resource_text(entry.get("observedAt"), "observedAt", 128,
                                         empty=status == "user"),
            "provenance": _resource_text(entry.get("provenance"), "provenance", 1000),
        }
        observed_at = cast(str, metadata["observedAt"])
        if observed_at:
            try:
                timestamp = datetime.fromisoformat(observed_at)
            except ValueError as exc:
                raise ValueError("Resource observedAt must be an ISO UTC timestamp") from exc
            if timestamp.tzinfo is None or timestamp.utcoffset() != timedelta(0):
                raise ValueError("Resource observedAt must be an ISO UTC timestamp")
        for key in ("observedName", "observedSlot"):
            observed = entry.get(key)
            if observed is not None:
                if key == "observedName":
                    observed = _resource_text(observed, key, 255)
                elif _uint(observed, 20, key) == 0:
                    raise ValueError("Observed resource slot must be in 1..20")
            metadata[key] = observed
        if not observed_at and any(metadata[key] is not None
                                   for key in ("observedName", "observedSlot")):
            raise ValueError("An observed name/slot requires its observation timestamp")
        resource = _Resource(kind, slot, name, metadata)
        if resource.key in result:
            raise ValueError("Duplicate resource kind/slot binding")
        result[resource.key] = resource
    try:
        serialized = json.dumps(raw, sort_keys=True, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError, RecursionError) as exc:
        raise ValueError("Resource registry must be finite JSON data") from exc
    if len(serialized) > 256 * 1024:
        raise ValueError("Resource registry exceeds 256 KiB")
    return result, {"schemaVersion": 1, "device": "gp150", "revision": revision,
                    "sha256": _sha(serialized.encode("utf-8")), "entry_count": len(result)}


def _donor_strategy(donor: _Donor, uid: int) -> str:
    return "exact_native_record" if donor.source_uid == uid else "native_family_uid_substitution"


class RigBank:
    """Snapshot native exports and catalogue metadata for deterministic composition.

    Args:
        sources: Named immutable PRST bytes. All sources must pass the observed
            profile, CRC, record-flag, order and activation-mask checks.
        catalogue: Raw Suite JSON, not a normalized inspection report.
        resources: Optional observed/user-maintained GP-150 NAM/IR slot registry.
            It identifies slots, not the contents or audio quality of loaded files.

    Bank construction performs no writes. Changes to caller dictionaries after
    construction cannot change the bank's bytes or catalogue interpretation.
    """

    def __init__(
        self, sources: Mapping[str, bytes], catalogue: dict[str, object],
        resources: dict[str, object] | None = None,
    ) -> None:
        if not 1 <= len(sources) <= _MAX_SOURCES:
            raise ValueError(f"Bank requires 1..{_MAX_SOURCES} native exports")
        for name, data in sources.items():
            if not isinstance(name, str) or not name:
                raise ValueError("Bank source names must be nonempty strings")
            _check_source(data, name)
        self._sources = dict(sorted(sources.items()))
        # Reuse the read-only codec's JSON type, depth and node-budget validation.
        decode_effects(next(iter(self._sources.values())), catalogue)
        serialized = json.dumps(catalogue, sort_keys=True, allow_nan=False, separators=(",", ":"))
        self._catalogue_sha256 = _sha(serialized.encode("utf-8"))
        snapshot = _mapping(json.loads(serialized), "catalogue")
        self._models: dict[tuple[int, int], _Model] = {}
        self._reasons: dict[tuple[int, int], str] = {}
        self._module_names: dict[int, str] = {}
        self._donors: dict[tuple[int, int], dict[str, _Donor]] = {}
        self._resources, self._resource_registry = _resource_registry(resources)
        self._resource_errors: dict[tuple[int, int], str] = {}
        self._index_catalogue(snapshot)
        for name, data in self._sources.items():
            source_sha = _sha(data)
            for module in range(_COUNT):
                offset = _START + _SIZE * module
                uid = struct.unpack_from("<I", data, offset + 4)[0]
                donor = _Donor(name, source_sha, data[offset : offset + _SIZE],
                               int.from_bytes(data[42:44], "little"))
                self._donors.setdefault((module, uid), {}).setdefault(donor.donor_id, donor)
        self._bind_resources()

    @classmethod
    def from_directory(
        cls, directory: Path, catalog_path: Path, resources: dict[str, object] | None = None,
    ) -> "RigBank":
        """Read bounded PRST files directly in a directory and a strict catalogue.

        No recursion, editor access, device access or output file is involved.
        """
        if not directory.is_dir():
            raise ValueError("Bank source must be a directory")
        paths = sorted(path for path in directory.iterdir() if path.suffix.lower() == ".prst")
        if not 1 <= len(paths) <= _MAX_SOURCES:
            raise ValueError(f"Bank requires 1..{_MAX_SOURCES} native exports")
        sources = {path.name: read_bounded(path, limit=PRST_SIZE) for path in paths}
        catalogue = _mapping(analyze_catalog(catalog_path)["source_document"], "catalogue")
        return cls(sources, catalogue, resources)

    def _bind_resources(self) -> None:
        native = dict(self._donors)
        for key, resource in self._resources.items():
            model = self._models.get(key)
            if model is None or not _qualified_resource_model(model, resource.kind):
                self._resource_errors[key] = "Resource catalogue schema is not qualified"
                self._donors.setdefault(key, {})
                continue
            compatible: dict[str, _Donor] = {}
            for source_key, donors in sorted(native.items()):
                source_model = self._models.get(source_key)
                if (source_model is None
                        or not _qualified_resource_model(source_model, resource.kind)):
                    continue
                if source_model.parameters != model.parameters:
                    continue
                for donor_id, donor in donors.items():
                    if resource.kind == "nam" and donor.preset_nam != 1:
                        continue
                    compatible.setdefault(donor_id, donor)
            exact = {donor_id: donor for donor_id, donor in native.get(key, {}).items()
                     if resource.kind != "nam" or donor.preset_nam == 1}
            self._donors[key] = exact or compatible
            if not self._donors[key]:
                self._resource_errors[key] = "No compatible native resource-family donor"

    def _index_catalogue(self, catalogue: dict[str, object]) -> None:
        modules = catalogue.get("modules")
        if not isinstance(modules, list):
            raise ValueError("Catalogue modules must be an array")
        seen: set[tuple[int, int]] = set()
        for item in modules:
            module_raw = _mapping(item, "catalogue module")
            module = _catalog_int(module_raw.get("moduleId"), "moduleId")
            if not 0 <= module < _COUNT:
                raise ValueError("Catalogue moduleId must be in 0..11")
            self._module_names[module] = str(module_raw.get("name", module))
            variants = module_raw.get("module")
            if not isinstance(variants, list):
                raise ValueError("Catalogue module variants must be an array")
            for item in variants:
                raw = _mapping(item, "catalogue variant")
                uid = _catalog_int(raw.get("fxid"), "fxid")
                _uint(uid, 0xFFFFFFFF, "catalogue fxid")
                key = module, uid
                if key in seen:
                    self._models.pop(key, None)
                    self._reasons[key] = "Ambiguous duplicate catalogue model ID"
                    continue
                seen.add(key)
                try:
                    self._models[key] = _model(module, uid, raw)
                except ValueError as exc:
                    self._reasons[key] = str(exc)

    def choices(self) -> dict[str, object]:
        """Return fresh compact choices, raw-value bounds and donor provenance."""
        modules: list[dict[str, object]] = []
        for module in range(_COUNT):
            models: list[dict[str, object]] = []
            for key, donors in sorted(self._donors.items()):
                if key[0] != module:
                    continue
                model = self._models.get(key)
                resource = self._resources.get(key)
                reason = self._reason(key)
                donor_list = [
                    {"donor_id": donor.donor_id, "source": donor.source,
                     "source_sha256": donor.source_sha256, "source_fx_uid": donor.source_uid,
                     "strategy": _donor_strategy(donor, key[1])}
                    for donor in donors.values()
                ]
                models.append({
                    "fx_uid": key[1], "name": resource.name if resource else (
                        model.name if model else f"0x{key[1]:08x}"
                    ),
                    "catalogue_name": model.name if model else None,
                    "kind": model.kind if model else "unknown",
                    "available": reason is None, "reason": reason,
                    "donor_count": len(donors), "default_donor_id": next(iter(donors), None),
                    "donors": donor_list,
                    "resource": resource.report() if resource else None,
                    "parameters": [parameter.report() for parameter in model.parameters]
                    if model and reason is None and model.kind.casefold() != "none" else [],
                })
            modules.append({"module_index": module,
                            "module_name": self._module_names.get(module, str(module)),
                            "models": models})
        return {"schema_version": 1, "status": "offline_candidates",
                "source_count": len(self._sources),
                "catalogue_canonical_sha256": self._catalogue_sha256,
                "resource_registry": dict(self._resource_registry)
                if self._resource_registry else None,
                "modules": modules, "limitations": _limitations()}

    def _reason(self, key: tuple[int, int]) -> str | None:
        model = self._models.get(key)
        if model is None:
            return self._reasons.get(key, "No unambiguous catalogue model definition")
        if key in self._resources:
            return self._resource_errors.get(key)
        return model.reason

    def compile(self, base: bytes, plan: Mapping[str, object]) -> RigResult:
        """Compile strict explicit edits into a new candidate, preserving the base.

        Plan keys: ``name`` (ASCII 1..8), ``slot`` (0..199), ``order`` (permutation 0..11), and
        ``modules`` (unique module edits). An edit accepts ``module_index``,
        optional ``fx_uid``, ``donor_id``, ``enabled`` and ``parameters`` mapping
        canonical decimal algId strings to finite numeric raw file values.
        Selecting a different model copies a full same-module donor record first.
        An explicit donor_id also allows selecting a specific native record for
        the current model. Unmentioned data remains byte-identical.
        """
        _check_source(base, "base")
        request = _mapping(plan, "plan")
        if request.keys() - {"name", "slot", "order", "modules"}:
            raise ValueError("Unknown rig plan field")
        result = bytearray(base)
        if "name" in request:
            _patch_name(result, request["name"])
        if "slot" in request:
            _patch_slot(result, request["slot"])
        if "order" in request:
            order = request["order"]
            if not isinstance(order, list) or len(order) != _COUNT:
                raise ValueError("order must contain exactly 12 module indices")
            checked = [_uint(value, 11, "order index") for value in order]
            if sorted(checked) != list(range(_COUNT)):
                raise ValueError("order must be a permutation of 0..11")
            result[120:132] = bytes(checked)
        edits = request.get("modules", [])
        if not isinstance(edits, list) or len(edits) > _COUNT:
            raise ValueError("modules must be an array of at most 12 edits")
        seen: set[int] = set()
        provenance: list[dict[str, object]] = []
        for value in edits:
            edit = _mapping(value, "module edit")
            if edit.keys() - {"module_index", "fx_uid", "donor_id", "enabled", "parameters"}:
                raise ValueError("Unknown module edit field")
            module = _uint(edit.get("module_index"), 11, "module_index")
            if module in seen:
                raise ValueError("Duplicate module edit")
            seen.add(module)
            provenance.append(self._apply_module(result, module, edit))
        mask = sum(struct.unpack_from("<H", result, _START + _SIZE * i)[0] << i
                   for i in range(_COUNT))
        struct.pack_into("<I", result, 1092, mask)
        result[14:16] = bytes(2)
        result[14:16] = crc16_modbus(bytes(result[12:1124])).to_bytes(2, "big")
        candidate = bytes(result)
        _check_source(candidate, "candidate")
        changed = [offset for offset, pair in enumerate(zip(base, candidate, strict=True))
                   if pair[0] != pair[1]]
        allowed = set(range(4, 6)) | set(range(14, 16)) | set(range(44, 60)) | set(range(120, 132))
        allowed |= set(range(1092, 1096))
        for module in seen:
            allowed.update(range(_START + _SIZE * module, _START + _SIZE * (module + 1)))
        if 3 in seen and _resource_kind(3, struct.unpack_from("<I", candidate, 340)[0]) == "nam":
            allowed.update(range(42, 44))
        if not set(changed) <= allowed:
            raise RuntimeError("Internal error: composition changed opaque base data")
        report: dict[str, object] = {
            "schema_version": 1, "status": "offline_candidate_not_device_validated",
            "source_sha256": _sha(base), "output_sha256": _sha(candidate),
            "size_bytes": len(candidate), "noop": candidate == base,
            "catalogue_canonical_sha256": self._catalogue_sha256,
            "resource_registry": dict(self._resource_registry)
            if self._resource_registry else None,
            "changed_offsets": changed, "changed_byte_count": len(changed),
            "module_edits": provenance, "opaque_base_bytes_preserved": True,
            "opaque_base_preservation_scope": (
                "Outside explicitly replaced effect records and qualified edited fields"
            ),
            "preserved_unresolved_modules": [
                {"module_index": module, "fx_uid": uid,
                 "enabled": bool(struct.unpack_from("<H", candidate, _START + _SIZE * module)[0]),
                 "reason": self._reason((module, uid))}
                for module in range(_COUNT)
                if self._reason((module, uid := struct.unpack_from(
                    "<I", candidate, _START + _SIZE * module + 4
                )[0])) is not None
            ],
            "checksum": int.from_bytes(candidate[14:16], "big"),
            "preset_nam_before": int.from_bytes(base[42:44], "little"),
            "preset_nam_after": int.from_bytes(candidate[42:44], "little"),
            "limitations": _limitations(),
        }
        return RigResult(candidate, report)

    def _apply_module(
        self, result: bytearray, module: int, edit: dict[str, object]
    ) -> dict[str, object]:
        offset = _START + _SIZE * module
        original = bytes(result[offset : offset + _SIZE])
        current_uid = struct.unpack_from("<I", original, 4)[0]
        uid = _uint(edit.get("fx_uid", current_uid), 0xFFFFFFFF, "fx_uid")
        key = module, uid
        donor_report: dict[str, object] | None = None
        if uid != current_uid or "donor_id" in edit:
            reason = self._reason(key)
            if reason is not None:
                raise ValueError(f"Module {module} cannot select this model: {reason}")
            donors = self._donors.get(key)
            if not donors:
                raise ValueError(f"Module {module} model has no native donor")
            donor_id = edit.get("donor_id", next(iter(donors)))
            if not isinstance(donor_id, str) or donor_id not in donors:
                raise ValueError("donor_id does not belong to this module and model")
            donor = donors[donor_id]
            result[offset : offset + _SIZE] = donor.record
            # Only a declared slot in a qualified, schema-identical resource family
            # can reuse another slot's native record; no parameter defaults are made.
            if donor.source_uid != uid:
                if key not in self._resources:
                    raise ValueError("Cross-model donor substitution requires a resource binding")
                struct.pack_into("<I", result, offset + 4, uid)
            donor_report = {"donor_id": donor_id, "source": donor.source,
                            "source_sha256": donor.source_sha256,
                            "source_fx_uid": donor.source_uid, "target_fx_uid": uid,
                            "strategy": _donor_strategy(donor, uid),
                            "record_copied_before_explicit_edits": True}
        parameters = _mapping(edit.get("parameters", {}), "parameters")
        if len(parameters) > 15:
            raise ValueError("A module has only 15 parameter words")
        if parameters:
            reason = self._reason(key)
            model = self._models.get(key)
            if reason is not None or model is None:
                raise ValueError(f"Module {module} parameters are unavailable: {reason}")
            if model.kind.casefold() == "none":
                raise ValueError("None model has no exposed editable parameters")
            _patch_parameters(result, offset, model, parameters)
        if "enabled" in edit:
            enabled = edit["enabled"]
            if not isinstance(enabled, bool):
                raise ValueError("enabled must be a boolean")
            old_enabled = struct.unpack_from("<H", result, offset)[0]
            if enabled and not old_enabled and self._reason(key) is not None:
                raise ValueError(
                    "Cannot enable a model with unresolved catalogue/resource identity"
                )
            model = self._models.get(key)
            if enabled and model is not None and model.kind.casefold() == "none":
                raise ValueError("None model cannot be enabled")
            struct.pack_into("<H", result, offset, int(enabled))
        resource = self._resources.get(key)
        if resource and self._reason(key) is None and resource.kind == "nam":
            # Suite's explicit NAM mode callback writes this boolean as uint16.
            # Do not clear it on bypass or unrelated/IR edits: the mode is separate.
            if (donor_report is not None or parameters or "fx_uid" in edit
                    or edit.get("enabled") is True):
                struct.pack_into("<H", result, 42, 1)
        return {"module_index": module, "source_fx_uid": current_uid, "fx_uid": uid,
                "donor": donor_report, "parameters": dict(parameters),
                "resource": resource.report() if resource else None,
                "enabled": bool(struct.unpack_from("<H", result, offset)[0]),
                "record_changed": bytes(result[offset : offset + _SIZE]) != original}


def _patch_name(data: bytearray, value: object) -> None:
    if not isinstance(value, str) or not 1 <= len(value) <= 8:
        raise ValueError("name must contain 1..8 printable ASCII characters")
    if not value.strip() or any(not 32 <= ord(char) <= 126 for char in value):
        raise ValueError("name must contain 1..8 printable ASCII characters")
    # Static info-block decoding identifies this complete 16-byte name field.
    # Newly generated names remain inside the exercised ASCII capacity.
    data[44:60] = value.encode("ascii").ljust(16, b"\0")


def _patch_slot(data: bytearray, value: object) -> None:
    """Write GP-150 bank slot as zero-based uint16 (0..199)."""
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 199:
        raise ValueError("slot must be an integer from 0 to 199")
    data[4:6] = value.to_bytes(2, "little")


def _patch_parameters(
    data: bytearray, offset: int, model: _Model, changes: dict[str, object]
) -> None:
    parameters = {str(parameter.index): parameter for parameter in model.parameters}
    for key, value in changes.items():
        parameter = parameters.get(key)
        if parameter is None:
            raise ValueError(f"Unknown or noncanonical algId {key!r}")
        number = _number(value, parameter.name)
        current = struct.unpack_from("<f", data, offset + 8 + 4 * parameter.index)[0]
        if number == current:
            continue  # Preserve exact raw bits and allow an explicit numeric no-op.
        if not parameter.editable:
            raise ValueError(parameter.reason)
        if parameter.sync >= 0:
            sync = struct.unpack_from("<f", data, offset + 8 + 4 * parameter.sync)[0]
            if sync != 0:
                raise ValueError(
                    "Sync must already be OFF; synchronized value conversion is unknown"
                )
        if not parameter.minimum <= number <= parameter.maximum:
            raise ValueError(f"{parameter.name} outside catalogue bounds")
        grid = (number - parameter.minimum) / parameter.step
        if not math.isclose(grid, round(grid), rel_tol=0, abs_tol=1e-6):
            raise ValueError(f"{parameter.name} does not match catalogue step")
        if parameter.widget in (1, 2) and not number.is_integer():
            raise ValueError("Switch/choice raw values must be integral")
        try:
            packed = struct.pack("<f", number)
        except (OverflowError, struct.error) as exc:
            raise ValueError("Parameter cannot be represented as float32") from exc
        if not math.isfinite(struct.unpack("<f", packed)[0]):
            raise ValueError("Parameter cannot be represented as finite float32")
        data[offset + 8 + 4 * parameter.index : offset + 12 + 4 * parameter.index] = packed


def _limitations() -> list[str]:
    return [
        "Candidate composition is not editor, hardware persistence or audio validation.",
        "Stock models require an exact same-module native donor and unique catalogue.",
        "Parameters are raw file values; display-unit conversions are not inferred.",
        "Unlisted donor parameter words are retained, never initialized from defaults.",
        "Sync transitions and unresolved external-resource replacement are refused.",
        "Declared NAM/user IR slots reuse matched native family records; SnapTone is refused.",
        "Slot/name declarations do not verify loaded file contents, freshness or audio quality.",
        "NAM selection sets the separate presetNam mode to 1; bypass/IR edits preserve that mode.",
        "Expression, quick-knob and other opaque base assignments are preserved, not rebound.",
        "New model combinations and chain orders require separate official-editor qualification.",
    ]
