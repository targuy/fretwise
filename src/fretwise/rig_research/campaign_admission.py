"""Admit an operator write campaign by its exact bytes, long after it ran.

A campaign is a directory of artifacts produced by one-off operator scripts: the
rigs they created, the states they read back and the reports they wrote. Those
directories are **not versioned**, so nothing in the repository proves what they
contain. This module closes that gap without pretending to more:

* :func:`build_campaign_record` derives a small, deterministic record from the
  archive — identity, window, rigs, controller mapping, and the size plus SHA256
  of **every** file in it.
* the record's own SHA256 must appear in :data:`ADMISSIONS_PATH`, a reviewed
  source file. An archive therefore cannot admit itself: changing one byte
  changes the record, which no longer matches the admission the project reviewed.
* :func:`verify_campaign_archive` rehashes the files that are still on disk. A
  pruned archive is reported absent, never verified.
* :class:`ArchiveTransport` replays an archived state dump through the existing
  read-only :class:`~fretwise.devices.headrush_core.client.DeviceTransport`
  contract, so :func:`~fretwise.devices.headrush_core.snapshot.capture_rig`
  rebuilds snapshots with the tested code path instead of a second parser.

Nothing here contacts a device, writes to one, or qualifies a capability. A rig
this module describes was observed on hardware; its sound, its footswitch
behaviour and its persistence beyond the archived reload remain unproven.
"""

from __future__ import annotations

import hashlib
import json
import re
from copy import deepcopy
from datetime import datetime
from pathlib import Path, PureWindowsPath
from typing import Any, cast

from fretwise.devices.headrush_core.snapshot import RigSnapshot, capture_rig
from fretwise.rig_research.dossier import DossierError, decode_document, read_bounded
from fretwise.rig_research.history import content_hash, object_fields, text_value
from fretwise.rig_research.qualification import _safe
from fretwise.rig_research.resources import rig_resource_from_snapshot

CAMPAIGN_SCHEMA = "headrush.device-campaign.v1"
ADMISSIONS_SCHEMA = "headrush.device-campaign-admissions.v1"

#: Reviewed pins. Only a record listed here may be loaded.
ADMISSIONS_PATH = Path(__file__).with_name("campaign_admissions.json")

#: One archived state dump: whole-subtree reads are large, far past the 2 MiB
#: documents the dossier store accepts.
MAX_STATE_BYTES = 8 * 1024 * 1024

#: Files whose bytes are hashed but never decoded, and directories skipped.
_SKIPPED_DIRS = frozenset({"__pycache__", ".git"})

#: Limits every report of this campaign must carry. Written here so a caller
#: cannot quietly drop them while reusing the record.
_LIMITS: tuple[str, ...] = (
    "Admettre des archives ne qualifie aucune capacité de l'appareil.",
    "Aucun essai physique au pied n'a été réalisé pendant la campagne.",
    "Aucune écoute, aucun niveau relatif et aucune latence n'ont été qualifiés.",
    "L'origine des captures NAM et des IR n'est pas réauthentifiée depuis leur nom.",
    "La CPU relevée est une mesure ponctuelle après chargement, pas un budget soutenu.",
    "Un rechargement archivé ne prouve pas la persistance après redémarrage.",
)

_FLAGS = ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified")
_SHA = re.compile(r"[a-f0-9]{64}")
_RIG_FIELDS = "name rigId slot programChange cpuPercent saved reloadedVerified nam ir"


class CampaignError(DossierError):
    """An archive, a record or an admission cannot be trusted as evidence."""


def _text(value: object, path: str, maximum: int = 500) -> str:
    try:
        return text_value(value, path, maximum)
    except DossierError as exc:
        raise CampaignError(str(exc)) from None


def _sha(value: object, path: str) -> str:
    if not isinstance(value, str) or _SHA.fullmatch(value) is None:
        raise CampaignError(f"{path} : empreinte SHA256 minuscule requise")
    return value


def _stamp(value: object, path: str) -> str:
    text = _text(value, path, 64)
    try:
        datetime.fromisoformat(text)
    except ValueError:
        raise CampaignError(f"{path} : horodatage ISO 8601 requis") from None
    return text


def _integer(value: object, path: str, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise CampaignError(f"{path} : entier entre {low} et {high} requis")
    return value


def _decode_state(path: Path) -> dict[str, object]:
    """Decode one archived whole-subtree dump with the strict document guards."""
    _safe(path)
    return _decode_state_bytes(read_bounded(path, MAX_STATE_BYTES), path.name)


def _decode_state_bytes(raw: bytes, name: str) -> dict[str, object]:
    """Decode the exact bytes just authenticated, without reopening the file."""
    try:
        value: object = json.loads(
            raw.decode("utf-8"),
            object_pairs_hook=_unique_pairs,
            parse_constant=_reject_constant,
        )
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise CampaignError(f"{name} : JSON invalide : {exc}") from exc
    if not isinstance(value, dict):
        raise CampaignError(f"{name} : objet JSON attendu")
    return cast(dict[str, object], value)


def _unique_pairs(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise CampaignError(f"Clé JSON répétée : {key}")
        result[key] = value
    return result


def _reject_constant(value: str) -> object:
    raise CampaignError(f"Nombre JSON non fini : {value}")


def _archive_files(root: Path) -> list[Path]:
    _safe(root)
    if not root.is_dir():
        raise CampaignError(f"Archive absente : {root}")
    found: list[Path] = []
    for path in sorted(root.rglob("*")):
        if any(part in _SKIPPED_DIRS for part in path.relative_to(root).parts):
            continue
        if path.is_symlink():
            raise CampaignError(f"Lien symbolique dans l'archive : {path.name}")
        _safe(path)
        if path.is_file():
            found.append(path)
    if not found:
        raise CampaignError(f"Archive vide : {root}")
    return found


def _digest(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            size += len(chunk)
            digest.update(chunk)
    return size, digest.hexdigest()


def _relative_name(name: str) -> bool:
    """Accept canonical archive paths on both Windows and POSIX hosts."""
    return (
        bool(name)
        and not PureWindowsPath(name).drive
        and "\\" not in name
        and ":" not in name
        and not any(ord(char) < 32 for char in name)
        and all(
            part not in ("", ".", "..")
            and part == part.strip()
            and not part.endswith(".")
            for part in name.split("/")
        )
    )


def _archive_path(root: Path, name: str) -> Path:
    """Keep every dependency inside the archive, without links or reparse points."""
    if not _relative_name(name):
        raise CampaignError(f"Chemin d'archive non relatif ou non canonique : {name}")
    path = root / name
    if not path.resolve().is_relative_to(root.resolve()):
        raise CampaignError(f"Chemin hors de l'archive : {name}")
    try:
        _safe(path)
    except ValueError as exc:
        raise CampaignError(f"Chemin d'archive refusé : {name} : {exc}") from exc
    return path


def _document(root: Path, name: str) -> dict[str, object]:
    path = _archive_path(root, name)
    if not path.is_file():
        raise CampaignError(f"Fichier de campagne absent : {name}")
    _safe(path)
    try:
        return decode_document(read_bounded(path, MAX_STATE_BYTES))
    except DossierError:
        return _decode_state(path)


def _rig_rows(root: Path, plan: dict[str, object]) -> list[dict[str, object]]:
    """Pair each archived result with the NAM/IR its plan selected."""
    selectors: dict[str, dict[str, str | None]] = {}
    declared = plan.get("rigs")
    for raw in cast(list[object], declared) if isinstance(declared, list) else []:
        entry = cast(dict[str, object], raw) if isinstance(raw, dict) else {}
        name = entry.get("name")
        chain = entry.get("chain")
        files: dict[str, str | None] = {"nam": None, "ir": None}
        for block in cast(list[object], chain) if isinstance(chain, list) else []:
            values = block.get("parameters") if isinstance(block, dict) else None
            if not isinstance(values, dict):
                continue
            for key, slot in (("LoadedClone", "nam"), ("IR", "ir")):
                selected = values.get(key)
                if isinstance(selected, str) and selected:
                    files[slot] = selected
        if isinstance(name, str):
            selectors[name] = files
    rows: list[dict[str, object]] = []
    for path in sorted(root.glob("*-result.json")):
        result = _document(root, path.name)
        name = _text(result.get("name"), f"{path.name}.name", 100)
        files = selectors.get(name, {"nam": None, "ir": None})
        rows.append(
            {
                "name": name,
                "rigId": _text(result.get("id"), f"{path.name}.id", 100),
                "slot": _text(result.get("slot"), f"{path.name}.slot", 16),
                "programChange": _integer(
                    result.get("programChange"), f"{path.name}.programChange", 0, 127
                ),
                "cpuPercent": float(cast(float, result.get("cpuPercent", 0.0))),
                "saved": result.get("saved") is True,
                "reloadedVerified": result.get("reloadedVerified") is True,
                "nam": files["nam"],
                "ir": files["ir"],
            }
        )
    if not rows:
        raise CampaignError("Aucun rig : aucun fichier *-result.json dans l'archive")
    return rows


def build_campaign_record(
    root: Path,
    *,
    campaign_id: str,
    preflight: str = "preflight.json",
    delivery: str = "delivery.json",
    plan: str = "bank-plan.json",
    controller: str | None = "chocolate/programmed-mapping.json",
) -> dict[str, object]:
    """Derive the admissible record of one archived write campaign.

    Every value comes from the archive: nothing about the campaign's outcome is
    inferred, and the four qualification flags stay false whatever the archive
    reports about itself.

    Raises:
        CampaignError: The archive is missing, unreadable, or does not carry the
            identity, window and results a record must state.
    """
    files = _archive_files(root)
    pre = _document(root, preflight)
    identity = pre.get("snapshot")
    identity = identity.get("identity") if isinstance(identity, dict) else None
    if not isinstance(identity, dict):
        raise CampaignError(f"{preflight} : identité d'appareil absente")
    done = _document(root, delivery)
    rows = _rig_rows(root, _document(root, plan))
    mapping: list[dict[str, object]] = []
    if controller is not None and (root / controller).is_file():
        declared = _document(root, controller)
        slots = declared.get("slots") if isinstance(declared.get("slots"), list) else []
        for raw in cast(list[object], slots):
            slot = raw if isinstance(raw, dict) else {}
            mapping.append(
                {
                    "slot": _text(slot.get("slot"), "controller.slot", 16),
                    "programChange": _integer(
                        slot.get("pc"), "controller.programChange", 0, 127
                    ),
                }
            )
    record: dict[str, object] = {
        "schemaVersion": CAMPAIGN_SCHEMA,
        "id": _text(campaign_id, "id", 100),
        "mode": "hardware",
        "device": {
            "deviceId": "headrush-core",
            "appVersion": _text(identity.get("app_version"), "device.appVersion", 64),
            "deviceName": _text(identity.get("device_name"), "device.deviceName", 64),
            "product": _text(identity.get("product"), "device.product", 32),
        },
        "window": {
            "startedAt": _stamp(pre.get("captured_at"), "window.startedAt"),
            "completedAt": _stamp(done.get("completedAt"), "window.completedAt"),
        },
        "rigs": rows,
        "controller": {
            "declaredIn": controller if mapping else None,
            "slots": mapping,
        },
        "flags": dict.fromkeys(_FLAGS, False),
        "limits": list(_LIMITS),
        "files": [
            {
                "name": path.relative_to(root).as_posix(),
                "bytes": size,
                "sha256": digest,
            }
            for path, (size, digest) in ((p, _digest(p)) for p in files)
        ],
    }
    errors = validate_campaign_record(record)
    if errors:
        raise CampaignError("\n".join(errors))
    return record


def validate_campaign_record(document: object) -> list[str]:
    """Return contract errors; a valid record is evidence of bytes, not of sound."""
    try:
        record = object_fields(
            document,
            "schemaVersion id mode device window rigs controller flags limits files",
            "campaign",
        )
        if record["schemaVersion"] != CAMPAIGN_SCHEMA:
            raise CampaignError("schemaVersion de campagne inconnue")
        _text(record["id"], "id", 100)
        if record["mode"] not in ("hardware", "fixture"):
            raise CampaignError("mode : hardware ou fixture requis")
        device = object_fields(record["device"], "deviceId appVersion deviceName product", "device")
        if device["deviceId"] != "headrush-core":
            raise CampaignError("device.deviceId doit être 'headrush-core'")
        for key in ("appVersion", "deviceName", "product"):
            _text(device[key], f"device.{key}", 64)
        window = object_fields(record["window"], "startedAt completedAt", "window")
        started = _stamp(window["startedAt"], "window.startedAt")
        completed = _stamp(window["completedAt"], "window.completedAt")
        if datetime.fromisoformat(completed) < datetime.fromisoformat(started):
            raise CampaignError("window : fin antérieure au début")
        rigs = record["rigs"]
        if not isinstance(rigs, list) or not 0 < len(rigs) <= 128:
            raise CampaignError("rigs : entre 1 et 128 entrées requises")
        names: set[str] = set()
        identifiers: set[str] = set()
        changes: set[int] = set()
        for index, raw in enumerate(cast(list[object], rigs)):
            row = object_fields(raw, _RIG_FIELDS, f"rigs[{index}]")
            name = _text(row["name"], f"rigs[{index}].name", 100)
            identifier = _text(row["rigId"], f"rigs[{index}].rigId", 100)
            change = _integer(row["programChange"], f"rigs[{index}].programChange", 0, 127)
            if name in names or identifier in identifiers:
                raise CampaignError(f"rigs[{index}] : nom ou GUID répété")
            if change in changes:
                raise CampaignError(f"rigs[{index}] : Program Change {change} attribué deux fois")
            names.add(name)
            identifiers.add(identifier)
            changes.add(change)
            _text(row["slot"], f"rigs[{index}].slot", 16)
            cpu = row["cpuPercent"]
            if isinstance(cpu, bool) or not isinstance(cpu, (int, float)):
                raise CampaignError(f"rigs[{index}].cpuPercent : nombre requis")
            if not 0.0 <= float(cpu) <= 100.0:
                raise CampaignError(f"rigs[{index}].cpuPercent hors domaine")
            for key in ("saved", "reloadedVerified"):
                if type(row[key]) is not bool:
                    raise CampaignError(f"rigs[{index}].{key} : booléen requis")
            for key in ("nam", "ir"):
                if row[key] is not None:
                    _text(row[key], f"rigs[{index}].{key}", 400)
        controller = object_fields(record["controller"], "declaredIn slots", "controller")
        if controller["declaredIn"] is not None:
            _text(controller["declaredIn"], "controller.declaredIn", 200)
        slots = controller["slots"]
        if not isinstance(slots, list):
            raise CampaignError("controller.slots : liste requise")
        for index, raw in enumerate(cast(list[object], slots)):
            slot = object_fields(raw, "slot programChange", f"controller.slots[{index}]")
            _text(slot["slot"], f"controller.slots[{index}].slot", 16)
            _integer(slot["programChange"], f"controller.slots[{index}].programChange", 0, 127)
        flags = object_fields(record["flags"], " ".join(_FLAGS), "flags")
        if any(flags[key] is not False for key in _FLAGS):
            raise CampaignError("flags : une admission d'archive ne qualifie rien")
        limits = record["limits"]
        if not isinstance(limits, list) or [str(item) for item in limits] != list(_LIMITS):
            raise CampaignError("limits : les limites exactes de la campagne sont obligatoires")
        files = record["files"]
        if not isinstance(files, list) or not 0 < len(files) <= 4096:
            raise CampaignError("files : entre 1 et 4096 fichiers requis")
        seen: set[str] = set()
        for index, raw in enumerate(cast(list[object], files)):
            entry = object_fields(raw, "name bytes sha256", f"files[{index}]")
            name = _text(entry["name"], f"files[{index}].name", 400)
            if name in seen or name != entry["name"] or not _relative_name(name):
                raise CampaignError(f"files[{index}].name : chemin répété ou non relatif")
            seen.add(name)
            _integer(entry["bytes"], f"files[{index}].bytes", 0, 1 << 34)
            _sha(entry["sha256"], f"files[{index}].sha256")
    except (CampaignError, DossierError, ValueError, TypeError) as exc:
        return [str(exc)]
    return []


def admitted_records(admissions_path: Path | None = None) -> dict[str, str]:
    """Return ``{campaign id: admitted record SHA256}`` from the reviewed pins."""
    path = admissions_path or ADMISSIONS_PATH
    _safe(path)
    document = object_fields(
        decode_document(read_bounded(path, 64 * 1024)), "schemaVersion entries", "admissions"
    )
    if document["schemaVersion"] != ADMISSIONS_SCHEMA:
        raise CampaignError("Version d'admission inconnue")
    entries = document["entries"]
    if not isinstance(entries, list) or not 0 < len(entries) <= 64:
        raise CampaignError("admissions.entries : entre 1 et 64 entrées requises")
    pins: dict[str, str] = {}
    for index, raw in enumerate(cast(list[object], entries)):
        entry = object_fields(raw, "id mode reviewedOn record", f"admissions.entries[{index}]")
        identifier = _text(entry["id"], "admissions.id", 100)
        if identifier in pins:
            raise CampaignError("Admission répétée")
        if entry["mode"] not in ("hardware", "fixture"):
            raise CampaignError("admissions.mode : hardware ou fixture requis")
        day = _text(entry["reviewedOn"], "admissions.reviewedOn", 10)
        if datetime.fromisoformat(day).date().isoformat() != day:
            raise CampaignError("admissions.reviewedOn : date du jour attendue")
        pins[identifier] = _sha(entry["record"], "admissions.record")
    return pins


def load_campaign(path: Path, *, admissions_path: Path | None = None) -> dict[str, object]:
    """Read one campaign record and require the project to have admitted its bytes.

    Raises:
        CampaignError: The record is invalid, unknown to the admissions file, or
            its bytes differ from the admitted ones.
    """
    _safe(path)
    raw = read_bounded(path, 4 * 1024 * 1024)
    digest = hashlib.sha256(raw).hexdigest()
    record = decode_document(raw)
    errors = validate_campaign_record(record)
    if errors:
        raise CampaignError("\n".join(errors))
    identifier = str(record["id"])
    pins = admitted_records(admissions_path)
    admitted = pins.get(identifier)
    if admitted is None:
        raise CampaignError(f"Campagne {identifier} non admise : revue de projet requise")
    if admitted != digest:
        raise CampaignError(
            f"Campagne {identifier} : empreinte {digest} différente de l'admission {admitted}"
        )
    return record


def verify_campaign_archive(record: dict[str, object], root: Path) -> dict[str, object]:
    """Rehash the archived files still on disk; an absent archive is never verified.

    Returns:
        ``status`` is ``verified`` only when every listed file matches byte for
        byte and the archive holds nothing else. ``absent``, ``incomplete`` and
        ``mismatched`` are distinct outcomes, never merged into a failure flag.
    """
    errors = validate_campaign_record(record)
    if errors:
        raise CampaignError("\n".join(errors))
    files = cast(list[dict[str, object]], record["files"])
    report: dict[str, object] = {
        "schemaVersion": "headrush.device-campaign-verification.v1",
        "campaignId": record["id"],
        "root": str(root),
        "expected": len(files),
        "matched": [],
        "mismatched": [],
        "missing": [],
        "unlisted": [],
        "status": "absent",
    }
    if not root.is_dir():
        return report
    present = {path.relative_to(root).as_posix() for path in _archive_files(root)}
    matched = cast(list[str], report["matched"])
    for entry in files:
        name = str(entry["name"])
        path = _archive_path(root, name)
        if not path.is_file():
            cast(list[str], report["missing"]).append(name)
            continue
        size, digest = _digest(path)
        if size == entry["bytes"] and digest == entry["sha256"]:
            matched.append(name)
        else:
            cast(list[str], report["mismatched"]).append(name)
    report["unlisted"] = sorted(present - {str(entry["name"]) for entry in files})
    if report["mismatched"]:
        report["status"] = "mismatched"
    elif report["missing"] or report["unlisted"]:
        report["status"] = "incomplete"
    elif len(matched) == len(files):
        report["status"] = "verified"
    return report


class ArchiveTransport:
    """Replay one archived state dump as a read-only device transport.

    The dump is ``{"rigs": …, "patch": {objectPath: {"meta", "value"}}, …}``, the
    shape the operator scripts saved. Serving it through ``DeviceTransport`` lets
    :func:`capture_rig` rebuild the snapshot with the code the product already
    tests, instead of a second interpretation of the same bytes.

    Unknown paths return an empty mapping, exactly as an absent object would, so
    a partial archive produces a snapshot marked partial rather than a complete
    one with invented values. ``query`` always refuses: an archive cannot answer
    a method call.
    """

    def __init__(self, state: dict[str, object], *, blocks: dict[str, object] | None = None,
                 gui: dict[str, object] | None = None) -> None:
        self._patch = cast(dict[str, object], state.get("patch") or {})
        self._objects: dict[str, dict[str, Any]] = {
            "/Evil/API/Rigs": cast(dict[str, Any], state.get("rigs") or {}),
            "/Evil/Engine/FootSwitch": cast(dict[str, Any], state.get("footswitch") or {}),
            "/Evil/Engine/CPUMeter": cast(dict[str, Any], state.get("cpu") or {}),
            "/Evil/API/Blocks": cast(dict[str, Any], blocks or {}),
            "/Evil/Gui": cast(dict[str, Any], gui or {}),
        }

    def _entry(self, path: str) -> dict[str, Any]:
        value = self._patch.get(path)
        return cast(dict[str, Any], value) if isinstance(value, dict) else {}

    def subtree(self, path: str) -> dict[str, Any]:
        """Return the archived objects under ``path``."""
        prefix = path.rstrip("/")
        return {
            key: cast(dict[str, Any], value)
            for key, value in self._patch.items()
            if key == prefix or key.startswith(prefix + "/")
        }

    def meta(self, path: str) -> dict[str, Any]:
        """Return the archived ``object-meta`` of one object, or an empty mapping."""
        entry = self._entry(path)
        meta = entry.get("meta")
        return cast(dict[str, Any], meta) if isinstance(meta, dict) else {}

    def properties(self, path: str) -> dict[str, Any]:
        """Return the archived values of one object, or an empty mapping."""
        if path in self._objects:
            return dict(self._objects[path])
        entry = self._entry(path)
        value = entry.get("value")
        return dict(cast(dict[str, Any], value)) if isinstance(value, dict) else {}

    def query(self, path: str, method: str, arguments: list[Any]) -> Any:
        """Refuse every method call: an archive is bytes, not a device."""
        raise CampaignError(f"{path}/{method} : une archive ne répond à aucune méthode")


def campaign_snapshot(
    record: dict[str, object],
    root: Path,
    rig_name: str,
    *,
    suffix: str = "-reloaded.json",
    blocks: str | None = "blocks-api.json",
) -> RigSnapshot:
    """Rebuild one archived rig state as a snapshot, timestamped by the campaign.

    The capture time is the campaign's own ``completedAt``; no current date is
    invented for an observation that happened in the past.

    Raises:
        CampaignError: The named rig is absent, or a consumed result, state or
            block catalog is missing, unlisted, changed or outside the archive.

    The record must first be admitted with :func:`load_campaign`. Every consumed
    dependency is then authenticated against its file table before decoding.
    """
    errors = validate_campaign_record(record)
    if errors:
        raise CampaignError("\n".join(errors))
    if not suffix or any(part in suffix for part in ("/", "\\", ":")):
        raise CampaignError("Suffixe d'état : nom de fichier sans chemin requis")
    rows = {
        str(row["name"]): row for row in cast(list[dict[str, object]], record["rigs"])
    }
    if rig_name not in rows:
        raise CampaignError(f"Rig absent de la campagne : {rig_name}")
    listed = {str(entry["name"]): entry for entry in cast(list[dict[str, object]], record["files"])}
    tag = _state_tag(root, listed, rows[rig_name], suffix)
    state = _admitted_document(root, listed, tag, kind="État")
    device = cast(dict[str, object], record["device"])
    transport = ArchiveTransport(
        state,
        blocks=_admitted_document(root, listed, blocks) if blocks is not None else None,
        gui={
            "AppVersion": device["appVersion"],
            "DeviceName": device["deviceName"],
        },
    )
    window = cast(dict[str, object], record["window"])
    return capture_rig(transport, now=datetime.fromisoformat(str(window["completedAt"])))


def _admitted_document(
    root: Path,
    listed: dict[str, dict[str, object]],
    name: str,
    *,
    kind: str = "Fichier",
) -> dict[str, object]:
    """Read once, authenticate size and SHA256, then decode those same bytes."""
    path = _archive_path(root, name)
    entry = listed.get(name)
    if entry is None:
        raise CampaignError(f"{kind} non listé dans l'admission : {name}")
    if not path.is_file():
        raise CampaignError(f"{kind} de campagne absent : {name}")
    try:
        raw = read_bounded(path, MAX_STATE_BYTES)
    except (OSError, DossierError) as exc:
        raise CampaignError(f"{kind} de campagne illisible : {name} : {exc}") from exc
    if len(raw) != entry["bytes"] or hashlib.sha256(raw).hexdigest() != entry["sha256"]:
        raise CampaignError(f"{kind} modifié depuis l'admission : {name}")
    return _decode_state_bytes(raw, name)


def _state_tag(
    root: Path, listed: dict[str, dict[str, object]], row: dict[str, object], suffix: str
) -> str:
    """Return the archived state file of one rig, matched through its result file."""
    identifier = str(row["rigId"])
    names = sorted(name for name in listed if "/" not in name and name.endswith("-result.json"))
    unlisted = {path.name for path in root.glob("*-result.json")} - set(names)
    if unlisted:
        raise CampaignError(f"Résultat non listé dans l'admission : {', '.join(sorted(unlisted))}")
    matches: list[str] = []
    for name in names:
        result = _admitted_document(root, listed, name, kind="Résultat")
        if result.get("id") == identifier:
            matches.append(name[: -len("-result.json")] + suffix)
    if len(matches) > 1:
        raise CampaignError(f"Résultat archivé ambigu pour le rig {identifier}")
    if matches:
        return matches[0]
    raise CampaignError(f"Aucun résultat archivé pour le rig {identifier}")


def campaign_rig_resources(
    record: dict[str, object],
    root: Path,
    *,
    suffix: str = "-reloaded.json",
) -> list[dict[str, object]]:
    """Turn archived rig states into ``rigs`` resource records.

    ``captureStatus`` stays ``partial`` whenever the archive did not hold every
    block of the chain: an inventory must not claim a complete capture it cannot
    show. The provenance names the campaign, so a later reader can tell an
    archived observation from a fresh device read.
    """
    resources: list[dict[str, object]] = []
    for row in cast(list[dict[str, object]], record["rigs"]):
        snapshot = campaign_snapshot(record, root, str(row["name"]), suffix=suffix)
        resources.append(
            rig_resource_from_snapshot(
                snapshot,
                origin="device_read",
                reference=f"campaign:{record['id']}:{row['name']}",
            )
        )
    return resources


def campaign_summary(record: dict[str, object]) -> dict[str, object]:
    """Summarize what the campaign shows, with its limits attached."""
    rows = cast(list[dict[str, object]], record["rigs"])
    with_nam = [row for row in rows if row["nam"]]
    with_ir = [row for row in rows if row["ir"]]
    return {
        "campaignId": record["id"],
        "recordHash": content_hash(record),
        "device": deepcopy(record["device"]),
        "window": deepcopy(record["window"]),
        "rigs": len(rows),
        "saved": sum(1 for row in rows if row["saved"]),
        "reloadVerified": sum(1 for row in rows if row["reloadedVerified"]),
        "withNam": len(with_nam),
        "withIr": len(with_ir),
        "cpuPercentRange": [
            min(float(cast(float, row["cpuPercent"])) for row in rows),
            max(float(cast(float, row["cpuPercent"])) for row in rows),
        ]
        if rows
        else [],
        "controllerSlots": len(cast(list[object], cast(dict[str, object],
                                                       record["controller"])["slots"])),
        "files": len(cast(list[object], record["files"])),
        "flags": deepcopy(record["flags"]),
        "limits": list(_LIMITS),
    }
