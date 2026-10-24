"""Durable GP-150 resource uploads with honest name-level device verification.

There is no qualified resource binary download. Occupied destinations therefore
require an immutable prior RigStudio upload or an explicitly attested original
local file. The preview states that provenance limitation. Never query upload opcodes.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from gp150_protocol import GP150Session, ProtocolError, preset_name, validate_prst
from gp150_resources import (MAX_SOURCE_BYTES, NAME_LIMITS, PreparedResource,
                             kind_for_extension, prepare_resource,
                             preset_resource_references, resource_wire_slot,
                             validate_resource_data, validate_resource_name)
from gp150_transaction import (GP150PreflightError, _assert_no_pending, _device,
                               _durable, _error, _json, _marker, _sha, _state)

PREVIEW_SECONDS = 600
TABLES = {"nam": "nams", "ir": "irs", "snaptone": "snaptones"}


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, ensure_ascii=True,
                      allow_nan=False, separators=(",", ":")).encode("ascii")


def _root(value: object) -> Path:
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ProtocolError("Dossier de sauvegarde Bluetooth absolu requis.")
    root = Path(value).resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def _read_file(path: Path, maximum: int = MAX_SOURCE_BYTES) -> bytes:
    if path.is_symlink() or not path.is_file():
        raise ProtocolError("Fichier local régulier requis.")
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        if not 0 < before.st_size <= maximum:
            raise ProtocolError("Fichier local vide ou trop volumineux.")
        data = stream.read(maximum + 1)
        after = os.fstat(stream.fileno())
    if (len(data) != before.st_size or before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns):
        raise ProtocolError("Fichier local modifié pendant sa lecture.")
    return data


def _source(request: dict[str, object], name: str = "RSFILE", slot: int = 1
            ) -> tuple[bytes, PreparedResource, dict[str, object]]:
    path, expected, extension = request.get("sourcePath"), request.get("sourceSha256"), request.get("sourceFormat")
    if (not isinstance(path, str) or not Path(path).is_absolute()
            or not isinstance(expected, str) or not re.fullmatch("[a-f0-9]{64}", expected)
            or not isinstance(extension, str)):
        raise ProtocolError("Référence de fichier local invalide.")
    data = _read_file(Path(path))
    if _sha(data) != expected:
        raise ProtocolError("Le fichier local ne correspond plus à son empreinte.")
    kind = kind_for_extension(extension)
    prepared = prepare_resource(kind, data, extension, name, slot)
    source_name = request.get("sourceName", Path(path).name)
    if not isinstance(source_name, str) or not 0 < len(source_name) <= 512:
        raise ProtocolError("Nom du fichier source invalide.")
    info = {"name": source_name, "kind": kind, "format": extension.lstrip("."),
            "byteLength": len(data), "sha256": expected,
            "preparedSha256": prepared.data_sha256,
            "conversion": prepared.conversion, "warnings": list(prepared.warnings)}
    return data, prepared, info


def inspect_resource(request: dict[str, object]) -> dict[str, object]:
    """Validate and convert a trusted local source without any device access."""
    _data, _prepared, source = _source(request)
    return {"source": source, "warnings": source["warnings"]}


def _checked_inventory(value: dict[str, object]) -> dict[str, object]:
    for key, count in (("presets", 200), ("nams", 101), ("irs", 20), ("snaptones", 101)):
        entries = value.get(key)
        if (not isinstance(entries, list) or len(entries) != count
                or any(not isinstance(e, dict) for e in entries)
                or {e.get("slot") for e in entries} != set(range(count))):
            raise ProtocolError("Inventaire GP-150 incomplet : " + key)
        for entry in entries:
            if not isinstance(entry.get("name"), str) or not isinstance(entry.get("empty"), bool):
                raise ProtocolError("Inventaire GP-150 invalide : " + key)
    return {key: value[key] for key in ("presets", "nams", "irs", "snaptones")}


def _qualified_device(session: GP150Session) -> dict[str, object]:
    if (session.identity.get("productVerified") is not True
            or session.identity.get("productCode") != "0x1500"
            or session.identity.get("firmware") != "1.1.1"):
        raise ProtocolError("Upload de fichiers qualifié uniquement pour GP-150, firmware 1.1.1.")
    return {key: session.identity.get(key) for key in ("product", "productCode", "firmware")}


async def _snapshot(session: GP150Session, kind: str, slot: int
                    ) -> tuple[dict[str, object], dict[int, bytes], bytes]:
    identity = _qualified_device(session)
    initial = _state(await session.read_current_state())
    inventory = _checked_inventory(await session.inventory())
    stored: dict[int, bytes] = {}
    references: list[dict[str, object]] = []
    for index in range(200):
        data = validate_prst(await session.read_preset(index), True)
        if int.from_bytes(data[4:8], "little") != index:
            raise ProtocolError("Preset relu dans un autre emplacement.")
        stored[index] = data
        for reference in preset_resource_references(data):
            if reference.kind == kind and reference.slot == slot:
                references.append({"slot": index, "name": preset_name(data),
                                   "enabled": reference.enabled, "module": reference.module})
    current = _state(await session.read_current_state())
    if current != initial or stored[initial["slot"]] != initial["preset"]:
        raise ProtocolError("Le preset courant a changé pendant l'analyse. Refaire l'aperçu.")
    if _checked_inventory(await session.inventory()) != inventory:
        raise ProtocolError("Les fichiers ou presets ont changé pendant l'analyse. Refaire l'aperçu.")
    snapshot = {"identity": identity, "inventory": inventory,
                "presetHashes": {str(key): _sha(value) for key, value in stored.items()},
                "currentSlot": initial["slot"], "currentSha256": _sha(initial["preset"]),
                "dependentPresets": references, "presetsScanned": 200}
    return snapshot, stored, initial["preset"]


def _entry(snapshot: dict[str, object], kind: str, slot: int) -> dict[str, object]:
    wire_slot = resource_wire_slot(kind, slot)
    inventory = snapshot["inventory"]
    return next(e for e in inventory[TABLES[kind]] if e["slot"] == wire_slot)


def _previous(root: Path, address: str, kind: str, slot: int,
              current: dict[str, object]) -> tuple[bytes, str] | None:
    """Local lineage only, never a claim to have downloaded remote audio bytes."""
    # A deletion invalidates the previous upload lineage, even if another app
    # later installs a different file under the same name in that slot.
    reports = sorted([*root.glob("resource-upload-*/report.json"),
                      *root.glob("resource-delete-*/report.json")],
                     key=lambda path: path.parent.name.split("-", 2)[2], reverse=True)
    if len(reports) > 10000:
        raise ProtocolError("Trop de journaux de fichiers GP-150 à inspecter.")
    for path in reports:
        try:
            report = json.loads(_read_file(path, 128 * 1024))
        except (OSError, ValueError, ProtocolError) as error:
            # Cannot know which slot an unreadable newer transaction changed.
            # Never silently revive an older copy after an uncertain deletion.
            raise ProtocolError("Journal de fichier GP-150 illisible. Fournissez et confirmez le fichier original.") from error
        if (report.get("address") != address or report.get("kind") != kind
                or report.get("slot") != slot):
            continue
        if path.parent.name.startswith("resource-delete-"):
            return None
        # Only the most recent attempt may establish recoverable provenance.
        if (report.get("ok") is not True or report.get("recoveryRequired") is True
                or report.get("name") != current["name"]):
            return None
        candidate = _read_file(path.parent / "candidate.bin", 8192)
        if _sha(candidate) != report.get("preparedSha256"):
            raise ProtocolError("La copie du précédent fichier GP-150 a été modifiée.")
        validate_resource_data(kind, candidate)
        return candidate, str(path)
    return None


async def preview_resource(session: GP150Session, request: dict[str, object],
                           device: dict[str, object]) -> dict[str, object]:
    """Archive exact preset dependencies and prepared file, but perform no upload."""
    root = _root(request.get("evidenceDir"))
    _assert_no_pending(root)
    address = _device(str(request.get("address")))
    slot, name = request.get("slot"), request.get("name")
    if type(slot) is not int or not isinstance(name, str):
        raise ProtocolError("Choisissez le slot et le nom du fichier GP-150.")
    original, prepared, source = _source(request, name, slot)
    snapshot, presets, current = await _snapshot(session, prepared.kind, slot)
    entry = _entry(snapshot, prepared.kind, slot)
    occupied = entry["empty"] is not True
    previous = (_previous(root, address, prepared.kind, slot, entry)
                if occupied and request.get("backupConfirmed") is not True else None)
    backup_source: dict[str, object] | None = None
    backup_original: bytes | None = None
    previous_name = entry["name"]
    backup_kind = "previous-rigstudio-upload" if previous else "empty-slot" if not occupied else "unavailable"
    if occupied and request.get("backupConfirmed") is True:
        backup_request = {"source" + key: request.get("backupSource" + key)
                          for key in ("Path", "Sha256", "Format", "Name")}
        try:
            validate_resource_name(prepared.kind, previous_name)
        except ProtocolError:
            # A corrupt remote name is not usable for rollback. The explicit
            # supplied original filename supplies a visibly reported repair name.
            previous_name = re.sub(r"[^\x21-\x7e]|[/\\]", "", Path(str(backup_request["sourceName"])).stem)[:NAME_LIMITS[prepared.kind]] or "RSBACKUP"
        backup_original, backup_prepared, backup_source = _source(backup_request, previous_name, slot)
        if backup_prepared.kind != prepared.kind:
            raise ProtocolError("Le fichier de sauvegarde doit être du même type que le fichier remplacé.")
        previous = (backup_prepared.data, "user-supplied-original")
        backup_kind = "user-supplied-original"
    allowed = not occupied or previous is not None
    token = str(uuid.uuid4())
    run = root / ("resource-preview-" + token)
    run.mkdir()
    _durable(run / "source.bin", original)
    _durable(run / "candidate.bin", prepared.data)
    _durable(run / "initial-current.prst", current)
    (run / "presets").mkdir()
    for index, data in presets.items():
        _durable(run / "presets" / f"{index:03d}.prst", data)
    if previous:
        _durable(run / "previous.bin", previous[0])
    if backup_original is not None:
        _durable(run / "previous-source.bin", backup_original)
    _durable(run / "snapshot.json", _json(snapshot))
    warnings = list(prepared.warnings) + [
        "Vérification après envoi : acquittement et relecture du nom et du slot. Le contenu binaire n'est pas relu."]
    if previous:
        warnings.append("La sauvegarde provient du fichier original que vous avez confirmé. Elle n'a pas été téléchargée depuis le GP-150." if backup_source else "La sauvegarde provient d'un précédent envoi RigStudio. Si une autre application a remplacé le fichier sous le même nom, cette copie ne représente plus son contenu actuel.")
    if backup_source:
        warnings.extend(backup_source["warnings"])
    if snapshot["dependentPresets"]:
        warnings.append("Ce slot est référencé par des presets, y compris des blocs désactivés. Leur son peut changer.")
    expires = time.time() + PREVIEW_SECONDS
    plan = {"schema": "rigstudio.gp150.resource-preview.v1", "nativePreviewId": token,
            "address": address, "kind": prepared.kind, "slot": slot, "name": name,
            "source": source, "sourceFormat": request["sourceFormat"], "device": device,
            "expires": expires, "snapshotSha256": _sha(_canonical(snapshot)),
            "preparedSha256": prepared.data_sha256, "occupied": occupied,
            "allowed": allowed, "previousName": entry["name"],
            "previousSha256": _sha(previous[0]) if previous else None,
            "previousReport": previous[1] if previous else None,
            "previousRestoreName": previous_name, "backupSource": backup_source,
            "backupKind": backup_kind}
    plan_bytes = _json(plan)
    _durable(run / "plan.json", plan_bytes)
    return {"nativePreviewId": token, "nativePlanSha256": _sha(plan_bytes), "expiresAt": datetime.fromtimestamp(expires, timezone.utc).isoformat(),
            "source": source, "device": device, "slot": slot, "displaySlot": slot,
            "name": name, "replacedName": entry["name"], "occupied": occupied,
            "backupAvailable": not occupied or previous is not None,
            "backupKind": backup_kind, "backupSource": backup_source,
            "backupRestoreName": previous_name if previous else None,
            "dependentPresets": snapshot["dependentPresets"], "presetsScanned": 200,
            "allowed": allowed, "verificationLevel": "name", "contentVerified": False,
            "warnings": warnings, "backupPath": str(run), "reportPath": str(run / "plan.json"),
            **({"blockedReason": "Slot occupé : aucune copie récupérable du fichier précédent. Choisissez un slot libre."} if not allowed else {})}


def _plan(root: Path, token: object) -> tuple[Path, dict[str, object], dict[str, object]]:
    if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9-]{36}", token):
        raise ProtocolError("Aperçu de fichier GP-150 invalide.")
    run = root / ("resource-preview-" + token)
    plan = json.loads(_read_file(run / "plan.json", 128 * 1024))
    snapshot = json.loads(_read_file(run / "snapshot.json", 1024 * 1024))
    if plan.get("nativePreviewId") != token or plan.get("schema") != "rigstudio.gp150.resource-preview.v1":
        raise ProtocolError("Aperçu de fichier GP-150 invalide.")
    if _sha(_canonical(snapshot)) != plan.get("snapshotSha256"):
        raise ProtocolError("L'aperçu sauvegardé a été modifié.")
    return run, plan, snapshot


async def apply_resource(session: GP150Session, request: dict[str, object]) -> dict[str, object]:
    """Send once after matching fresh evidence; never automatically repeat a write."""
    try:
        root = _root(request.get("evidenceDir"))
        _assert_no_pending(root)
        run, plan, original_snapshot = _plan(root, request.get("nativePreviewId"))
        if _sha(_read_file(run / "plan.json", 128 * 1024)) != request.get("nativePlanSha256"):
            raise ProtocolError("L'aperçu ne correspond plus à la confirmation affichée.")
        if request.get("confirmed") is not True or plan.get("allowed") is not True:
            raise ProtocolError("Confirmez un aperçu autorisé avant l'envoi.")
        if (plan["occupied"] or original_snapshot["dependentPresets"]) and request.get("acknowledgementOccupied") is not True:
            raise ProtocolError("Confirmez le remplacement et son effet sur les presets concernés.")
        if time.time() >= plan["expires"] or _device(str(request.get("address"))) != plan["address"]:
            raise ProtocolError("Aperçu expiré ou appareil différent. Refaire l'aperçu.")
        if (run / "consumed.json").exists():
            raise ProtocolError("Cet aperçu a déjà été utilisé. Aucun nouvel envoi automatique.")
        kind, slot, name = plan["kind"], plan["slot"], plan["name"]
        data = _read_file(run / "candidate.bin", 8192)
        validate_resource_name(kind, name)
        validate_resource_data(kind, data)
        if _sha(data) != plan["preparedSha256"]:
            raise ProtocolError("Fichier préparé modifié depuis l'aperçu.")
        source = _read_file(run / "source.bin")
        if _sha(source) != plan["source"]["sha256"]:
            raise ProtocolError("La sauvegarde du fichier source a été modifiée.")
        # Every original preset backup is checked before any resource mutation.
        for index, expected in original_snapshot["presetHashes"].items():
            if _sha(_read_file(run / "presets" / f"{int(index):03d}.prst", 1128)) != expected:
                raise ProtocolError("Une sauvegarde de preset a été modifiée.")
        previous = _read_file(run / "previous.bin", 8192) if plan["previousSha256"] else None
        if previous is not None and _sha(previous) != plan["previousSha256"]:
            raise ProtocolError("La copie du précédent fichier a été modifiée.")
        if plan.get("backupSource") and _sha(_read_file(run / "previous-source.bin")) != plan["backupSource"]["sha256"]:
            raise ProtocolError("La sauvegarde du fichier d'origine a été modifiée.")
        current_snapshot, _presets, _current = await _snapshot(session, kind, slot)
        if current_snapshot != original_snapshot:
            raise ProtocolError("L'état du GP-150 a changé depuis l'aperçu. Aucun fichier envoyé.")
        upload = root / ("resource-upload-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "-" + str(uuid.uuid4()))
        upload.mkdir()
        _durable(upload / "candidate.bin", data)
        _durable(upload / "source.bin", source)
        if previous is not None:
            _durable(upload / "previous.bin", previous)
        report: dict[str, object] = {"schema": "rigstudio.gp150.resource-upload.v1",
            "address": plan["address"], "kind": kind, "slot": slot, "name": name,
            "preparedSha256": _sha(data), "sourceSha256": _sha(source),
            "previewId": plan["nativePreviewId"], "backupPath": str(run),
            "reportPath": str(upload / "report.json"), "occupied": plan["occupied"],
            "verificationLevel": "none", "contentVerified": False,
            "ok": False, "uploaded": False, "verified": False, "restored": False,
            "recoveryRequired": True, "presetsScanned": 200}
        _durable(run / "consumed.json", _json({"upload": str(upload), "time": time.time()}))
        _assert_no_pending(root)
        _durable(_marker(root), _json({**report, "mode": "resource-upload"}))
    except (Exception, asyncio.CancelledError) as error:
        raise GP150PreflightError(str(error)) from error
    safe = False
    try:
        entry = await session.write_resource(kind, slot, name, data)
        report.update({"uploaded": True, "verified": True, "verificationLevel": "name", "observed": entry})
        final_snapshot, _presets, _current = await _snapshot(session, kind, slot)
        expected = json.loads(_canonical(original_snapshot))
        target = _entry(expected, kind, slot)
        target.update({"name": name, "empty": False})
        if final_snapshot != expected:
            raise ProtocolError("Un autre fichier, preset ou état a changé pendant l'envoi.")
        _durable(upload / "after.json", _json(final_snapshot))
        report.update({"ok": True, "recoveryRequired": False,
            "message": "Fichier envoyé. Nom et emplacement relus ; contenu binaire non relu.",
            "warnings": ["La vérification du nom ne prouve pas l'identité du contenu audio."]})
        safe = True
    except (Exception, asyncio.CancelledError) as error:
        # A timeout may have completed the upload. Never repeat the candidate.
        # One rollback is allowed only to the archived, explicitly accepted
        # original copy; its verification level remains name/slot, not binary.
        report.update({"message": "Résultat d'envoi incertain. Conservez les sauvegardes et vérifiez le GP-150 avant un nouvel envoi.",
                       "error": _error(error), "pendingPath": str(_marker(root)), "recoveryRequired": True})
        if previous is not None:
            try:
                await session.write_resource(kind, slot, plan["previousRestoreName"], previous)
                restored_snapshot, _presets, _current = await _snapshot(session, kind, slot)
                expected_restore = json.loads(_canonical(original_snapshot))
                _entry(expected_restore, kind, slot).update({"name": plan["previousRestoreName"], "empty": False})
                if restored_snapshot != expected_restore:
                    raise ProtocolError("La vérification après restauration ne correspond pas à l'état attendu.")
                _durable(upload / "restored.json", _json(restored_snapshot))
                report.update({"uploaded": False, "verified": False, "verificationLevel": "none",
                    "restored": True, "recoveryRequired": False,
                    "restorationVerificationLevel": "name", "backupKind": plan["backupKind"],
                    "message": "Envoi échoué. La copie d'origine a été réenvoyée ; son nom et son emplacement ont été relus, sans relecture du contenu binaire."})
                report.pop("pendingPath", None)
                safe = True
            except (Exception, asyncio.CancelledError) as restore_error:
                report["restoreError"] = _error(restore_error)
    report_published = False
    try:
        _durable(upload / "report.json", _json(report))
        report_published = True
        if safe:
            _marker(root).unlink()
    except OSError as error:
        if not report_published:
            report.pop("reportPath", None)
        report.update({"ok": False, "recoveryRequired": True, "pendingPath": str(_marker(root)),
                       "message": "Envoi effectué, mais son journal ne peut pas être finalisé. Vérifiez le GP-150 avant un nouvel envoi.",
                       "error": _error(error)})
    return report
