"""Recoverable GP-150 resource deletion, with exact empty-slot readback.

No binary download is available. Deletion requires a prior RigStudio upload
copy or an explicitly attested original, archived before any device mutation.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from gp150_protocol import GP150Session, ProtocolError
from gp150_resource_transaction import (PREVIEW_SECONDS, TABLES, _canonical,
    _entry, _previous, _read_file, _root, _snapshot, _source)
from gp150_resources import (NAME_LIMITS, kind_for_extension, resource_wire_slot,
    validate_resource_data, validate_resource_name)
from gp150_transaction import (GP150PreflightError, _assert_no_pending, _device,
    _durable, _error, _json, _marker, _sha)


def _archive_previous_source(previous_report: str) -> tuple[bytes, dict[str, object]] | None:
    """Keep the user's original as well as restorable device bytes when available."""
    report_path = Path(previous_report)
    report = json.loads(_read_file(report_path, 128 * 1024))
    source_path = report_path.parent / "source.bin"
    if not source_path.exists():
        return None
    source = _read_file(source_path)
    if _sha(source) != report.get("sourceSha256"):
        raise ProtocolError("La source du précédent envoi a été modifiée.")
    token = report.get("previewId")
    if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9-]{36}", token):
        raise ProtocolError("Provenance du fichier d'origine incomplète.")
    plan = json.loads(_read_file(report_path.parent.parent /
        ("resource-preview-" + token) / "plan.json", 128 * 1024))
    info = plan.get("source")
    if (not isinstance(info, dict) or info.get("sha256") != _sha(source)
            or kind_for_extension(str(info.get("format"))) != report.get("kind")):
        raise ProtocolError("Provenance du fichier d'origine incohérente.")
    return source, info


async def preview_delete(session: GP150Session, request: dict[str, object],
                         device: dict[str, object]) -> dict[str, object]:
    """Read dependencies and archive a recoverable copy; never delete here."""
    root = _root(request.get("evidenceDir"))
    _assert_no_pending(root)
    address = _device(str(request.get("address")))
    kind, slot = request.get("kind"), request.get("slot")
    if not isinstance(kind, str) or kind not in TABLES or type(slot) is not int:
        raise ProtocolError("Choisissez le type de fichier et son slot GP-150.")
    resource_wire_slot(kind, slot)
    snapshot, presets, current = await _snapshot(session, kind, slot)
    entry = _entry(snapshot, kind, slot)
    name, occupied = entry["name"], entry["empty"] is not True
    # A newly attested original replaces old local lineage. Damaged old evidence
    # must not prevent recovery using an independently verified original file.
    previous = (_previous(root, address, kind, slot, entry)
                if occupied and request.get("backupConfirmed") is not True else None)
    backup_source = None
    archived_source = _archive_previous_source(previous[1]) if previous else None
    restore_name = name
    backup_kind = "previous-rigstudio-upload" if previous else "unavailable"
    if occupied and request.get("backupConfirmed") is True:
        backup_request = {"source" + key: request.get("backupSource" + key)
                          for key in ("Path", "Sha256", "Format", "Name")}
        try:
            validate_resource_name(kind, restore_name)
        except ProtocolError:
            restore_name = re.sub(r"[^\x21-\x7e]|[/\\]", "",
                Path(str(backup_request["sourceName"])).stem)[:NAME_LIMITS[kind]] or "RSBACKUP"
        original, prepared, backup_source = _source(backup_request, restore_name, slot)
        if prepared.kind != kind:
            raise ProtocolError("Le fichier d'origine doit être du même type que le fichier supprimé.")
        previous = (prepared.data, "user-supplied-original")
        archived_source = (original, backup_source)
        backup_kind = "user-supplied-original"
    valid_restore_name = True
    try:
        validate_resource_name(kind, restore_name)
    except ProtocolError:
        valid_restore_name = False
    allowed = occupied and previous is not None and valid_restore_name
    token = str(uuid.uuid4())
    run = root / ("resource-delete-preview-" + token)
    run.mkdir()
    _durable(run / "initial-current.prst", current)
    (run / "presets").mkdir()
    for index, data in presets.items():
        _durable(run / "presets" / f"{index:03d}.prst", data)
    if previous:
        validate_resource_data(kind, previous[0])
        _durable(run / "previous.bin", previous[0])
    if archived_source:
        _durable(run / ("original-source." + str(archived_source[1]["format"]).lstrip(".")), archived_source[0])
    _durable(run / "snapshot.json", _json(snapshot))
    expires = time.time() + PREVIEW_SECONDS
    plan = {"schema": "rigstudio.gp150.resource-delete-preview.v1", "mode": "delete",
        "nativePreviewId": token, "address": address, "kind": kind, "slot": slot,
        "name": name, "occupied": occupied, "allowed": allowed, "expires": expires,
        "device": device, "snapshotSha256": _sha(_canonical(snapshot)),
        "backupSha256": _sha(previous[0]) if previous else None,
        "backupKind": backup_kind, "backupRestoreName": restore_name,
        "backupSource": backup_source, "archivedSource": archived_source[1] if archived_source else None,
        "previousReport": previous[1] if previous else None}
    plan_bytes = _json(plan)
    _durable(run / "plan.json", plan_bytes)
    warnings = ["La suppression sera vérifiée par relecture du slot vide. Aucun contenu audio n'est téléchargé depuis le GP-150."]
    if previous:
        warnings.append("La sauvegarde est l'original que vous avez confirmé, pas un téléchargement du pédalier." if backup_source else
            "La sauvegarde provient d'un précédent envoi RigStudio. Un remplacement externe sous le même nom ne peut pas être détecté.")
    if backup_source:
        warnings.extend(backup_source["warnings"])
    if snapshot["dependentPresets"]:
        warnings.append("Des presets utilisent ce fichier, y compris des blocs désactivés. Leur son sera affecté ; ils ne seront pas réécrits.")
    reason = ("Ce slot est déjà vide." if not occupied else
              "Suppression bloquée : fournissez et confirmez le fichier original pour disposer d'une copie récupérable."
              if not previous else "Le nom distant ne permet pas une restauration. Fournissez le fichier original.")
    return {"nativePreviewId": token, "nativePlanSha256": _sha(plan_bytes),
        "expiresAt": datetime.fromtimestamp(expires, timezone.utc).isoformat(),
        "device": device, "kind": kind, "slot": slot, "displaySlot": slot,
        "name": name, "occupied": occupied, "allowed": allowed,
        "backupAvailable": previous is not None and valid_restore_name,
        "backupKind": backup_kind, "backupSha256": plan["backupSha256"],
        "backupSource": backup_source, "backupRestoreName": restore_name if previous else None,
        "dependentPresets": snapshot["dependentPresets"], "presetsScanned": 200,
        "verificationLevel": "empty-slot", "contentVerified": False,
        "warnings": warnings, "backupPath": str(run), "reportPath": str(run / "plan.json"),
        **({"blockedReason": reason} if not allowed else {})}


def _check_deleted(original: dict[str, object], after: dict[str, object],
                   kind: str, slot: int) -> dict[str, object]:
    """Allow only the chosen entry to become empty, irrespective of empty label."""
    observed = _entry(after, kind, slot)
    if observed["empty"] is not True:
        raise ProtocolError("Le slot supprimé est toujours occupé à la relecture.")
    expected = json.loads(_canonical(original))
    _entry(expected, kind, slot).update(observed)
    if expected != after:
        raise ProtocolError("Un autre fichier, preset ou état a changé pendant la suppression.")
    return observed


async def apply_delete(session: GP150Session, request: dict[str, object]) -> dict[str, object]:
    """Delete once, check all state, or attempt one restore from accepted backup."""
    try:
        root = _root(request.get("evidenceDir"))
        _assert_no_pending(root)
        token = request.get("nativePreviewId")
        if not isinstance(token, str) or not re.fullmatch(r"[a-f0-9-]{36}", token):
            raise ProtocolError("Aperçu de suppression GP-150 invalide.")
        preview = root / ("resource-delete-preview-" + token)
        raw = _read_file(preview / "plan.json", 128 * 1024)
        if _sha(raw) != request.get("nativePlanSha256"):
            raise ProtocolError("La confirmation de suppression ne correspond plus à l'aperçu.")
        plan = json.loads(raw)
        if (plan.get("schema") != "rigstudio.gp150.resource-delete-preview.v1"
                or plan.get("nativePreviewId") != token or plan.get("mode") != "delete"
                or request.get("confirmed") is not True or plan.get("allowed") is not True):
            raise ProtocolError("Confirmez un aperçu de suppression autorisé.")
        if (time.time() >= plan["expires"] or _device(str(request.get("address"))) != plan["address"]
                or (preview / "consumed.json").exists()):
            raise ProtocolError("Aperçu expiré, déjà utilisé ou autre appareil. Refaire l'aperçu.")
        original = json.loads(_read_file(preview / "snapshot.json", 1024 * 1024))
        if _sha(_canonical(original)) != plan["snapshotSha256"]:
            raise ProtocolError("L'inventaire sauvegardé a été modifié.")
        if original["dependentPresets"] and request.get("acknowledgementUsed") is not True:
            raise ProtocolError("Confirmez l'effet de la suppression sur les presets concernés.")
        kind, slot, name = plan["kind"], plan["slot"], plan["name"]
        resource_wire_slot(kind, slot)
        previous = _read_file(preview / "previous.bin", 8192)
        validate_resource_data(kind, previous)
        validate_resource_name(kind, plan["backupRestoreName"])
        if _sha(previous) != plan["backupSha256"]:
            raise ProtocolError("La sauvegarde du fichier à supprimer a été modifiée.")
        if _sha(_read_file(preview / "initial-current.prst", 1128)) != original["currentSha256"]:
            raise ProtocolError("La sauvegarde du preset courant a été modifiée.")
        for index, expected in original["presetHashes"].items():
            if _sha(_read_file(preview / "presets" / f"{int(index):03d}.prst", 1128)) != expected:
                raise ProtocolError("Une sauvegarde de preset a été modifiée.")
        source_info = plan.get("archivedSource")
        source = None
        if source_info:
            extension = str(source_info["format"]).lstrip(".")
            if kind_for_extension(extension) != kind:
                raise ProtocolError("Format de sauvegarde d'origine incohérent.")
            source = _read_file(preview / ("original-source." + extension))
            if _sha(source) != source_info["sha256"]:
                raise ProtocolError("La sauvegarde du fichier original a été modifiée.")
        current, _presets, _active = await _snapshot(session, kind, slot)
        if current != original:
            raise ProtocolError("Le GP-150 a changé depuis l'aperçu. Aucun fichier supprimé.")
        run = root / ("resource-delete-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + "-" + str(uuid.uuid4()))
        run.mkdir()
        _durable(run / "previous.bin", previous)
        if source is not None:
            _durable(run / ("original-source." + extension), source)
        report = {"schema": "rigstudio.gp150.resource-delete.v1", "mode": "delete",
            "address": plan["address"], "kind": kind, "slot": slot, "name": name,
            "backupSha256": _sha(previous), "backupKind": plan["backupKind"],
            "backupRestoreName": plan["backupRestoreName"], "previewId": token,
            "backupPath": str(preview), "reportPath": str(run / "report.json"),
            "ok": False, "deleted": False, "verified": False, "restored": False,
            "recoveryRequired": True, "verificationLevel": "none", "contentVerified": False,
            "presetsScanned": 200}
        _durable(preview / "consumed.json", _json({"delete": str(run), "time": time.time()}))
        _assert_no_pending(root)
        _durable(_marker(root), _json(report))
    except (Exception, asyncio.CancelledError) as error:
        raise GP150PreflightError(str(error)) from error
    safe = False
    try:
        await session.delete_resource(kind, slot)
        after, _presets, _current = await _snapshot(session, kind, slot)
        observed = _check_deleted(original, after, kind, slot)
        _durable(run / "after.json", _json(after))
        report.update({"ok": True, "deleted": True, "verified": True,
            "recoveryRequired": False, "verificationLevel": "empty-slot", "observed": observed,
            "message": "Fichier supprimé. Slot relu vide ; autres fichiers et presets inchangés.",
            "warnings": ["La copie conservée provient d'un fichier local, pas d'un téléchargement du GP-150."]})
        safe = True
    except (Exception, asyncio.CancelledError) as error:
        report.update({"error": _error(error), "pendingPath": str(_marker(root)),
            "message": "Suppression non confirmée. Vérifiez le GP-150 avant toute nouvelle écriture."})
        try:
            await session.write_resource(kind, slot, plan["backupRestoreName"], previous)
            restored, _presets, _current = await _snapshot(session, kind, slot)
            expected = json.loads(_canonical(original))
            _entry(expected, kind, slot).update(name=plan["backupRestoreName"], empty=False)
            if restored != expected:
                raise ProtocolError("L'état relu après restauration ne correspond pas à l'état attendu.")
            _durable(run / "restored.json", _json(restored))
            report.update({"restored": True, "recoveryRequired": False,
                "restorationVerificationLevel": "name",
                "message": "Suppression échouée. Copie d'origine réenvoyée ; nom et slot relus, sans relecture binaire."})
            report.pop("pendingPath", None)
            safe = True
        except (Exception, asyncio.CancelledError) as restore_error:
            report["restoreError"] = _error(restore_error)
    published = False
    try:
        _durable(run / "report.json", _json(report))
        published = True
        if safe:
            _marker(root).unlink()
    except OSError as error:
        if not published:
            report.pop("reportPath", None)
        report.update({"ok": False, "recoveryRequired": True, "pendingPath": str(_marker(root)),
            "message": "Le journal de suppression n'a pas pu être finalisé. Vérifiez le GP-150 avant toute nouvelle écriture.",
            "error": _error(error)})
    return report
