"""Recoverable, single-attempt GP-150 preset tests and saves with durable evidence.

The caller supplies an already connected, qualified session. This module never
discovers devices, retries uploads, or uses renderer-controlled backup paths.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import TypedDict

from gp150_protocol import GP150Session, ProtocolError, preset_slot, validate_prst


class GP150PreflightError(ProtocolError):
    """Failure known to precede every preset upload and selection operation."""


class SavedState(TypedDict):
    """Checked slot and its exact saved preset bytes."""

    slot: int
    preset: bytes


class CurrentSnapshot(SavedState):
    """Validated edit buffer and independently read saved preset, without saving either."""

    storedPreset: bytes
    modified: bool


@dataclass(frozen=True)
class _Prepared:
    """Durable preflight context shared by temporary tests and permanent saves."""

    slot: int
    candidate: bytes
    original: bytes
    initial: SavedState
    run: Path
    marker: Path
    intent: dict[str, object]


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _slot(value: object) -> int:
    if type(value) is not int or value not in range(200):
        raise ProtocolError("GP-150 slot must be 0..199")
    return value


def _device(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(
        r"(?:[0-9a-f]{2}(?::[0-9a-f]{2}){5}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})",
        value, re.IGNORECASE,
    ):
        raise ProtocolError("Invalid GP-150 Bluetooth address")
    return value.lower()


def _durable(path: Path, data: bytes) -> None:
    """Exclusive creation; flush bytes to disk before authorizing a device effect."""
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    # Windows does not expose a supported directory fsync through this API.
    if os.name != "nt":
        descriptor = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def _json(value: dict[str, object]) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _snapshot(value: dict[str, object]) -> CurrentSnapshot:
    if type(value.get("modified")) is not bool:
        raise ProtocolError("Current GP-150 modified state is unknown")
    slot = _slot(value.get("slot"))
    edit, stored = value.get("preset"), value.get("storedPreset")
    if not isinstance(edit, bytes) or not isinstance(stored, bytes):
        raise ProtocolError("Current GP-150 state has no complete preset bytes")
    edit, stored = validate_prst(edit, True), validate_prst(stored, True)
    if preset_slot(edit) != slot or preset_slot(stored) != slot:
        raise ProtocolError("Current GP-150 state contains a different preset slot")
    return {"slot": slot, "preset": edit, "storedPreset": stored,
            "modified": value["modified"] is True or edit != stored}


def _state(value: dict[str, object]) -> SavedState:
    snapshot = _snapshot(value)
    if snapshot["modified"]:
        raise ProtocolError("Current GP-150 edit buffer differs from its saved preset")
    return {"slot": snapshot["slot"], "preset": snapshot["preset"]}


def _preset(data: bytes, slot: int) -> bytes:
    result = validate_prst(data, True)
    if preset_slot(result) != slot:
        raise ProtocolError("GP-150 returned a different preset slot")
    return result


def validate_save_name(candidate: bytes, name: object) -> str:
    """Require the explicit printable native name to match the complete PRST name."""
    if (not isinstance(name, str) or not re.fullmatch(r"[\x20-\x7e]{1,8}", name)
            or not name.strip() or name != name.strip()):
        raise ProtocolError("Nom GP-150 : 1 à 8 caractères ASCII imprimables.")
    if candidate[44:116].split(b"\0", 1)[0] != name.encode("ascii"):
        raise ProtocolError("Le nom du preset compilé ne correspond pas au nom demandé.")
    return name


def _marker(directory: Path) -> Path:
    # Observed GP-150 BLE addresses change after reboot. Without a qualified
    # stable identity, an address-scoped lock could be bypassed by power cycling.
    return directory / "pending-gp150.json"


def _assert_no_pending(directory: Path) -> None:
    """Block global and legacy address-scoped markers without altering evidence."""
    existing = next(directory.glob("pending-*.json"), None)
    if existing is not None:
        raise ProtocolError("Uncertain GP-150 transaction remains: verify its saved evidence before another write. "
                            + str(existing))


def _error(error: BaseException) -> str:
    return (type(error).__name__ + ": " + str(error))[:2000]


def _live_evidence(current: CurrentSnapshot, expected: bytes, path: Path,
                   prefix: str) -> dict[str, object]:
    """Record runtime differences without treating them as saved-preset corruption."""
    return {
        prefix + "EditBufferMatchesStored": current["preset"] == expected,
        prefix + "EditBufferPath": str(path),
        prefix + "EditBufferSha256": _sha(current["preset"]),
        prefix + "EditBufferDiffOffsets": [
            index for index, (live, stored) in enumerate(zip(current["preset"], expected))
            if live != stored
        ],
    }


async def _restore(session: GP150Session, slot: int, original: bytes,
                   initial: SavedState, run: Path, *,
                   allow_live_changes: bool = False) -> dict[str, object]:
    """Restore stored bytes/selection once, separating live state for permanent saves."""
    errors: list[str] = []
    device_restored = False
    selection_restored = False
    live_evidence: dict[str, object] = {}
    try:
        await session.write_preset(slot, original)
    except (Exception, asyncio.CancelledError) as error:
        # A lost ACK need not mean the write failed. Read once; never upload again.
        errors.append("restore upload: " + _error(error))
    try:
        reread = _preset(await session.read_preset(slot), slot)
        _durable(run / "restored-slot.prst", reread)
        device_restored = reread == original
        if not device_restored:
            errors.append("restore readback differs from exact backup")
    except (Exception, asyncio.CancelledError) as error:
        errors.append("restore readback: " + _error(error))
    try:
        # Also refresh the edit buffer when the target was the originally selected slot.
        selected = _preset(await session.select_preset(initial["slot"]), initial["slot"])
        current = _snapshot(await session.read_current_state())
        _durable(run / "restored-selection-reply.prst", selected)
        _durable(run / "restored-selection.prst", current["preset"])
        _durable(run / "restored-selection-stored.prst", current["storedPreset"])
        selection_restored = (selected == initial["preset"] and current["slot"] == initial["slot"]
                              and current["storedPreset"] == initial["preset"])
        if allow_live_changes:
            live_evidence = _live_evidence(current, initial["preset"],
                                           run / "restored-selection.prst", "restoredSelection")
        else:
            selection_restored = (selection_restored and not current["modified"]
                                  and current["preset"] == initial["preset"])
        if not selection_restored:
            errors.append("initial selected preset not restored exactly")
    except (Exception, asyncio.CancelledError) as error:
        errors.append("restore selection: " + _error(error))
    # Final stored read after selection prevents a stale selection response from
    # hiding a target-slot mismatch. No second restoration upload is attempted.
    try:
        final = _preset(await session.read_preset(slot), slot)
        _durable(run / "final-slot.prst", final)
        device_restored = device_restored and final == original
    except (Exception, asyncio.CancelledError) as error:
        device_restored = False
        errors.append("final stored read: " + _error(error))
    return {"deviceRestored": device_restored, "selectionRestored": selection_restored,
            "restored": device_restored and selection_restored, "restoreErrors": errors,
            **live_evidence}


async def _prepare(session: GP150Session, candidate: bytes, slot: int, address: str,
                   evidence_dir: Path, mode: str) -> _Prepared:
    """Validate and back up exact states twice before an exclusive mutation marker."""
    try:
        slot, address = _slot(slot), _device(address)
        candidate = _preset(candidate, slot)
        if not evidence_dir.is_absolute():
            raise ProtocolError("GP-150 evidence directory must be absolute")
        evidence_dir = evidence_dir.resolve()
        evidence_dir.mkdir(parents=True, exist_ok=True)
        marker = _marker(evidence_dir)
        _assert_no_pending(evidence_dir)
        snapshot = _snapshot(await session.read_current_state())
        # A permanent save deliberately selects its new rig. Preserve an existing
        # edit locally, never implicitly SAVE it to the pedal. Temporary tests
        # still require an exactly restorable saved edit buffer.
        if mode != "save" and snapshot["modified"]:
            raise ProtocolError("Current GP-150 edit buffer differs from its saved preset")
        initial: SavedState = {"slot": snapshot["slot"], "preset": snapshot["storedPreset"]}
        original = _preset(await session.read_preset(slot), slot)
        if initial["slot"] == slot and original != initial["preset"]:
            raise ProtocolError("Target GP-150 preset changed while reading current state")
        if session.identity.get("productVerified") is not True:
            raise ProtocolError("GP-150 product identity not verified by native preset data")
        run = evidence_dir / (mode + "-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
                              + "-" + str(uuid.uuid4()))
        run.mkdir()
        backup_path, current_path = run / "original-slot.prst", run / "initial-current.prst"
        stored_path = run / "initial-stored.prst"
        _durable(backup_path, original)
        _durable(current_path, snapshot["preset"])
        _durable(stored_path, snapshot["storedPreset"])
        _durable(run / "candidate.prst", candidate)
        # Recheck after local backup work: another application may have changed
        # the pedal during the first observations. No silent overwrite.
        if (_snapshot(await session.read_current_state()) != snapshot
                or _preset(await session.read_preset(slot), slot) != original):
            raise ProtocolError("GP-150 state changed during backup; no preset was sent")
        intent: dict[str, object] = {
            "schema": "rigstudio.gp150.pending.v1", "mode": mode, "address": address, "slot": slot,
            "initialSlot": initial["slot"], "backupPath": str(backup_path),
            "initialPath": str(current_path), "candidatePath": str(run / "candidate.prst"),
            "initialStoredPath": str(stored_path), "initialModified": snapshot["modified"],
            "backupSha256": _sha(original), "initialSha256": _sha(snapshot["preset"]),
            "initialStoredSha256": _sha(snapshot["storedPreset"]),
            "candidateSha256": _sha(candidate), "reportPath": str(run / "report.json"),
        }
        _assert_no_pending(evidence_dir)
        # O_EXCL is the global inter-process lock, including for a randomized MAC.
        _durable(marker, _json(intent))
    except (Exception, asyncio.CancelledError) as error:
        # The native boundary can distinguish an ordinary failed connection or
        # unsaved-preset refusal from a lost response after a memory mutation.
        raise GP150PreflightError(str(error)) from error
    return _Prepared(slot, candidate, original, initial, run, marker, intent)


async def _upload_and_verify(session: GP150Session, prepared: _Prepared) -> dict[str, object]:
    """Verify exact saved bytes and selection; preserve distinct live-buffer evidence."""
    slot, candidate, run = prepared.slot, prepared.candidate, prepared.run
    await session.write_preset(slot, candidate)
    readback = _preset(await session.read_preset(slot), slot)
    _durable(run / "candidate-readback.prst", readback)
    if readback != candidate:
        raise ProtocolError("GP-150 candidate stored readback mismatch")
    selected = _preset(await session.select_preset(slot), slot)
    current = _snapshot(await session.read_current_state())
    _durable(run / "candidate-selection-reply.prst", selected)
    _durable(run / "candidate-selected.prst", current["preset"])
    _durable(run / "candidate-selected-stored.prst", current["storedPreset"])
    if (selected != candidate or current["slot"] != slot
            or current["storedPreset"] != candidate):
        raise ProtocolError("GP-150 candidate selected slot or stored preset mismatch")
    if prepared.intent["mode"] == "save":
        return {"verificationLevel": "stored-preset-and-selection",
                **_live_evidence(current, candidate, run / "candidate-selected.prst", "selected")}
    if current["modified"] or current["preset"] != candidate:
        raise ProtocolError("GP-150 candidate selected edit-buffer mismatch")
    return {}


def _finalize(prepared: _Prepared, report: dict[str, object], safe: bool,
              finalization_message: str) -> dict[str, object]:
    """Publish evidence before retiring the guard; never hide already-created backups."""
    try:
        _durable(prepared.run / "report.json", _json(report))
    except OSError as error:
        report.pop("reportPath", None)
        report.update({"ok": False, "recoveryRequired": True,
                       "pendingPath": str(prepared.marker)})
        warnings = report.get("warnings")
        report["warnings"] = [*(warnings if isinstance(warnings, list) else []),
                              "GP-150 report publication: " + _error(error)]
    else:
        if safe:
            try:
                prepared.marker.unlink()
            except OSError as error:
                # The hardware evidence remains immutable; persistent recovery
                # blocks another transaction even after restarting RigStudio.
                report.update({"ok": False, "recoveryRequired": True,
                               "pendingPath": str(prepared.marker)})
                warnings = report.get("warnings")
                report["warnings"] = [*(warnings if isinstance(warnings, list) else []),
                                      "GP-150 recovery marker cleanup: " + _error(error)]
        else:
            report.update({"recoveryRequired": True, "pendingPath": str(prepared.marker)})
    if report.get("recoveryRequired") and safe:
        report["message"] = finalization_message
    return report


async def test_rig(session: GP150Session, candidate: bytes, slot: int, address: str,
                   evidence_dir: Path) -> dict[str, object]:
    """Back up, upload once, read/select/verify, and always restore original bytes.

    Preflight failures raise before any device mutation. Every later outcome is
    reported; no failure authorizes a retry. The global marker remains until both
    memory and selection restore, even if the Bluetooth address changes.
    """
    prepared = await _prepare(session, candidate, slot, address, evidence_dir, "test")
    verified, test_error = False, None
    restoration: dict[str, object]
    try:
        await _upload_and_verify(session, prepared)
        verified = True
    except (Exception, asyncio.CancelledError) as error:
        test_error = _error(error)
    finally:
        restoration = await _restore(session, prepared.slot, prepared.original,
                                     prepared.initial, prepared.run)
    restored = restoration["restored"] is True
    report: dict[str, object] = {
        **prepared.intent, **restoration, "schema": "rigstudio.gp150.test.v1",
        "ok": verified and restored, "verified": verified, "restored": restored,
        "error": test_error, "candidateUploads": 1, "restorationUploads": 1,
        "message": "Test GP-150 vérifié. Le preset original a été restauré et relu."
        if verified and restored else
        "Le test GP-150 a échoué. Le preset original a été restauré et relu."
        if restored else
        "Restauration GP-150 non confirmée. Conservez la sauvegarde et vérifiez l’appareil avant toute nouvelle tentative.",
    }
    return _finalize(prepared, report, restored,
                     "Le preset original est restauré et relu. Le rapport n’a pas pu être "
                     "finalisé ; un nouveau test reste bloqué.")


async def save_rig(session: GP150Session, candidate: bytes, slot: int, address: str,
                   evidence_dir: Path, name: str) -> dict[str, object]:
    """Save/select one rig; roll back once unless exact stored/selection checks succeed.

    The previous target, saved selection and unsaved edit buffer are backed up
    locally. Unsaved edits are never saved to the device; rollback selects the
    previously stored version and retains the edit backup for manual recovery.
    A successful save deliberately retains the candidate. Runtime edit-buffer
    differences are preserved and reported, never classified as inaudible.
    Only an unsuccessful upload/read/select
    sequence invokes restoration, never a later report-publication failure.
    """
    try:
        name = validate_save_name(validate_prst(candidate), name)
    except (Exception, asyncio.CancelledError) as error:
        raise GP150PreflightError(str(error)) from error
    prepared = await _prepare(session, candidate, slot, address, evidence_dir, "save")
    saved, save_error = False, None
    verification: dict[str, object] = {}
    restoration: dict[str, object] = {"restored": False, "restoreErrors": []}
    try:
        verification = await _upload_and_verify(session, prepared)
        saved = True
    except (Exception, asyncio.CancelledError) as error:
        save_error = _error(error)
    finally:
        if not saved:
            restoration = await _restore(session, prepared.slot, prepared.original,
                                         prepared.initial, prepared.run, allow_live_changes=True)
    restored = restoration["restored"] is True
    report: dict[str, object] = {
        **prepared.intent, **restoration, **verification, "schema": "rigstudio.gp150.save.v1",
        "ok": saved, "saved": saved, "verified": saved, "restored": restored, "name": name,
        "error": save_error, "candidateUploads": 1, "restorationUploads": 0 if saved else 1,
        "message": "Rig GP-150 enregistré et relu. Le nouveau rig reste sélectionné sur le pédalier."
        if saved else
        "L’enregistrement GP-150 a échoué. Le preset original a été restauré et relu."
        if restored else
        "Enregistrement GP-150 non confirmé. Conservez la sauvegarde et vérifiez l’appareil avant toute nouvelle tentative.",
    }
    warnings: list[str] = []
    if (verification.get("selectedEditBufferMatchesStored") is False
            or restoration.get("restoredSelectionEditBufferMatchesStored") is False):
        warnings.append(
            "Le buffer actif diffère du preset enregistré ; cette différence a été conservée "
            "dans le rapport. "
            "Le rendu sonore exact n’est pas confirmé."
        )
    if prepared.intent["initialModified"]:
        report["initialEditBufferRestored"] = (
            restored and restoration.get("restoredSelectionEditBufferSha256")
            == prepared.intent["initialSha256"]
        )
        warnings.append(
            "Les modifications du preset précédent ont été conservées dans une copie locale, "
            "sans être enregistrées sur le pédalier : " + str(prepared.intent["initialPath"])
        )
    if warnings:
        report["warnings"] = warnings
    return _finalize(prepared, report, saved or restored,
        "Le rig est enregistré et relu, mais le rapport n’a pas pu être finalisé. Un nouvel envoi reste bloqué."
        if saved else
        "Le preset original est restauré et relu, mais le rapport n’a pas pu être finalisé. Un nouvel envoi reste bloqué.")
