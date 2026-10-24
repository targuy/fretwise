"""Recoverable, single-attempt GP-150 preset experiments with durable evidence.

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
from datetime import datetime, timezone
from pathlib import Path
from typing import TypedDict

from gp150_protocol import GP150Session, ProtocolError, preset_slot, validate_prst


class GP150PreflightError(ProtocolError):
    """Failure known to precede every preset upload and selection operation."""


class SavedState(TypedDict):
    """Checked current slot with identical stored and edit-buffer bytes."""

    slot: int
    preset: bytes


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


def _state(value: dict[str, object]) -> SavedState:
    if value.get("modified") is not False:
        raise ProtocolError("Save the current GP-150 rig before testing: modified state is not false")
    slot = _slot(value.get("slot"))
    edit, stored = value.get("preset"), value.get("storedPreset")
    if not isinstance(edit, bytes) or not isinstance(stored, bytes):
        raise ProtocolError("Current GP-150 state has no complete preset bytes")
    edit, stored = validate_prst(edit, True), validate_prst(stored, True)
    if edit != stored or preset_slot(edit) != slot:
        raise ProtocolError("Current GP-150 edit buffer differs from its saved preset")
    return {"slot": slot, "preset": edit}


def _preset(data: bytes, slot: int) -> bytes:
    result = validate_prst(data, True)
    if preset_slot(result) != slot:
        raise ProtocolError("GP-150 returned a different preset slot")
    return result


def _marker(directory: Path) -> Path:
    # Observed GP-150 BLE addresses change after reboot. Without a qualified
    # stable identity, an address-scoped lock could be bypassed by power cycling.
    return directory / "pending-gp150.json"


def _assert_no_pending(directory: Path) -> None:
    """Block global and legacy address-scoped markers without altering evidence."""
    existing = next(directory.glob("pending-*.json"), None)
    if existing is not None:
        raise ProtocolError("Uncertain GP-150 test remains: restore its exact backup before another test. "
                            + str(existing))


def _error(error: BaseException) -> str:
    return (type(error).__name__ + ": " + str(error))[:2000]


async def _restore(session: GP150Session, slot: int, original: bytes,
                   initial: SavedState, run: Path) -> dict[str, object]:
    """Upload original once, then independently verify slot and initial selection."""
    errors: list[str] = []
    device_restored = False
    selection_restored = False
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
        current = _state(await session.read_current_state())
        _durable(run / "restored-selection.prst", current["preset"])
        selection_restored = (selected == initial["preset"]
                              and current == initial)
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
            "restored": device_restored and selection_restored, "restoreErrors": errors}


async def test_rig(session: GP150Session, candidate: bytes, slot: int, address: str,
                   evidence_dir: Path) -> dict[str, object]:
    """Back up, upload once, read/select/verify, and always restore original bytes.

    Preflight failures raise before any device mutation. After the durable marker
    is created, every outcome is returned as a report; failure never authorizes a
    retry. The global GP-150 marker remains until both memory and selection restore;
    a changed Bluetooth address cannot bypass this guard.
    """
    try:
        slot, address = _slot(slot), _device(address)
        candidate = _preset(candidate, slot)
        if not evidence_dir.is_absolute():
            raise ProtocolError("GP-150 evidence directory must be absolute")
        evidence_dir = evidence_dir.resolve()
        evidence_dir.mkdir(parents=True, exist_ok=True)
        marker = _marker(evidence_dir)
        _assert_no_pending(evidence_dir)
        initial = _state(await session.read_current_state())
        original = _preset(await session.read_preset(slot), slot)
        if initial["slot"] == slot and original != initial["preset"]:
            raise ProtocolError("Target GP-150 preset changed while reading current state")
        if session.identity.get("productVerified") is not True:
            raise ProtocolError("GP-150 product identity not verified by native preset data")
        run = evidence_dir / ("test-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
                              + "-" + str(uuid.uuid4()))
        run.mkdir()
        backup_path, current_path = run / "original-slot.prst", run / "initial-current.prst"
        _durable(backup_path, original)
        _durable(current_path, initial["preset"])
        _durable(run / "candidate.prst", candidate)
        # Recheck after local backup work: another application may have changed
        # the pedal during the first observations. No silent overwrite.
        if (_state(await session.read_current_state()) != initial
                or _preset(await session.read_preset(slot), slot) != original):
            raise ProtocolError("GP-150 state changed during backup; no test was sent")
        intent: dict[str, object] = {
            "schema": "rigstudio.gp150.pending.v1", "address": address, "slot": slot,
            "initialSlot": initial["slot"], "backupPath": str(backup_path),
            "initialPath": str(current_path), "candidatePath": str(run / "candidate.prst"),
            "backupSha256": _sha(original), "initialSha256": _sha(initial["preset"]),
            "candidateSha256": _sha(candidate), "reportPath": str(run / "report.json"),
        }
        _assert_no_pending(evidence_dir)
        # O_EXCL is the global inter-process lock, including for a randomized MAC.
        _durable(marker, _json(intent))
    except (Exception, asyncio.CancelledError) as error:
        # The native boundary can distinguish an ordinary failed connection or
        # unsaved-preset refusal from a lost response after a memory mutation.
        raise GP150PreflightError(str(error)) from error
    verified, test_error = False, None
    restoration: dict[str, object]
    try:
        await session.write_preset(slot, candidate)
        readback = _preset(await session.read_preset(slot), slot)
        _durable(run / "candidate-readback.prst", readback)
        if readback != candidate:
            raise ProtocolError("GP-150 candidate stored readback mismatch")
        selected = _preset(await session.select_preset(slot), slot)
        current = _state(await session.read_current_state())
        _durable(run / "candidate-selected.prst", current["preset"])
        if selected != candidate or current != {"slot": slot, "preset": candidate}:
            raise ProtocolError("GP-150 candidate selected edit-buffer mismatch")
        verified = True
    except (Exception, asyncio.CancelledError) as error:
        test_error = _error(error)
    finally:
        restoration = await _restore(session, slot, original, initial, run)
    restored = restoration["restored"] is True
    report: dict[str, object] = {
        **intent, **restoration, "schema": "rigstudio.gp150.test.v1",
        "ok": verified and restored, "verified": verified, "restored": restored,
        "error": test_error, "candidateUploads": 1, "restorationUploads": 1,
        "message": "Test GP-150 vérifié. Le preset original a été restauré et relu."
        if verified and restored else
        "Le test GP-150 a échoué. Le preset original a été restauré et relu."
        if restored else
        "Restauration GP-150 non confirmée. Conservez la sauvegarde et vérifiez l’appareil avant toute nouvelle tentative.",
    }
    try:
        _durable(run / "report.json", _json(report))
    except OSError as error:
        # Hardware restoration is already complete. A full disk must not hide
        # the existing backup from the user or erase the persistent recovery gate.
        report.pop("reportPath", None)
        report.update({"ok": False, "recoveryRequired": True, "pendingPath": str(marker),
                       "warnings": ["GP-150 report publication: " + _error(error)]})
    else:
        if restored:
            try:
                marker.unlink()
            except OSError as error:
                # Keep the successful hardware evidence immutable. The marker
                # still blocks another transaction, even after application restart.
                report.update({"ok": False, "recoveryRequired": True,
                               "pendingPath": str(marker),
                               "warnings": ["GP-150 recovery marker cleanup: " + _error(error)]})
        else:
            report.update({"recoveryRequired": True, "pendingPath": str(marker)})
    if report.get("recoveryRequired") and restored:
        report["message"] = ("Le preset original est restauré et relu. Le rapport n’a pas pu être "
                             "finalisé ; un nouveau test reste bloqué.")
    return report
