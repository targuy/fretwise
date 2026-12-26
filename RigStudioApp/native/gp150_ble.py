"""GP-150 Bluetooth transport and bounded, backed-up preset experiments."""
from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from bleak import BleakClient, BleakScanner
from bleak.backends.device import BLEDevice
from bleak.backends.scanner import AdvertisementData

from gp150_protocol import (GP150Session, ProtocolError, preset_name, preset_slot,
                            ble_to_sysex, sysex_to_ble, validate_prst)
from gp150_transaction import GP150PreflightError, save_rig, test_rig, validate_save_name
from gp150_resource_transaction import inspect_resource, preview_resource, apply_resource
from gp150_resource_delete import preview_delete, apply_delete

DATA_CHARACTERISTIC = "0000af40-0000-1000-8000-00805f9b34fb"
MIDI_CHARACTERISTIC = "7772e5db-3868-4112-a1a9-f2669d106bf3"


async def scan() -> dict[str, object]:
    """Read advertisements; discovery never connects or writes a characteristic."""
    found = await BleakScanner.discover(timeout=10, return_adv=True)
    return {"devices": [
        {"id": device.address, "name": adv.local_name or device.name or "",
         "rssi": adv.rssi, "services": adv.service_uuids}
        for device, adv in found.values()
        if "gp-150" in (adv.local_name or device.name or "").lower()
    ]}


class BluetoothTransport:
    """One finite BLE connection with captured byte evidence and bounded input."""

    def __init__(self, address: str, evidence: Path | None = None) -> None:
        self.address = address
        self.evidence = evidence
        self.client: BleakClient | None = None
        self.queue: asyncio.Queue[bytes | ProtocolError] = asyncio.Queue(maxsize=256)
        self.fault: str | None = None
        self.wire_log_error: str | None = None
        self.name = "GP-150 BLE"
        self.characteristic = DATA_CHARACTERISTIC

    def record(self, direction: str, data: bytes) -> None:
        """Append actual BLE bytes to the optional local evidence log."""
        if self.evidence and self.wire_log_error is None:
            try:
                self.evidence.parent.mkdir(parents=True, exist_ok=True)
                with self.evidence.open("a", encoding="utf-8") as stream:
                    stream.write(json.dumps({"time": time.time(), "direction": direction,
                                             "characteristic": self.characteristic,
                                             "hex": data.hex()}) + "\n")
            except OSError as error:
                # Advisory wire tracing must never prevent restoration. Required
                # preset backups use their own durable, fail-closed writer.
                self.wire_log_error = "Journal Bluetooth interrompu : " + str(error)

    def notification(self, _sender: object, data: bytearray) -> None:
        """Each proprietary notification is one checked HT fragment, not MIDI."""
        self.record("rx", bytes(data))
        try:
            result: bytes | ProtocolError = ble_to_sysex(bytes(data))
        except ProtocolError as error:
            result = error
        try:
            self.queue.put_nowait(result)
        except asyncio.QueueFull:
            self.fault = "GP-150 notification queue overflow"

    async def __aenter__(self) -> BluetoothTransport:
        matched_name: list[str] = []

        def matches(device: BLEDevice, advertisement: AdvertisementData) -> bool:
            name = advertisement.local_name or device.name or ""
            valid = (device.address.lower() == self.address.lower()
                     and "gp-150" in name.lower())
            if valid:
                matched_name.append(name)
            return valid

        device = await BleakScanner.find_device_by_filter(matches, timeout=12)
        if device is None:
            raise ProtocolError("GP-150 choisi introuvable. Activer Bluetooth et fermer Valeton Suite.")
        self.name = matched_name[-1]
        self.client = BleakClient(device, timeout=20)
        try:
            await self.client.connect()
            characteristic = self.client.services.get_characteristic(self.characteristic)
            if (characteristic is None or "notify" not in characteristic.properties
                    or "write-without-response" not in characteristic.properties):
                raise ProtocolError("Service Bluetooth GP-150 non reconnu")
            await self.client.start_notify(characteristic, self.notification)
            await self.client.read_gatt_char(characteristic)
            await asyncio.sleep(0.2)
        except BaseException:
            await self.client.disconnect()
            raise
        return self

    async def __aexit__(self, *_args: object) -> None:
        if self.client and self.client.is_connected:
            try:
                try:
                    await self.client.stop_notify(self.characteristic)
                finally:
                    await self.client.disconnect()
            except Exception as error:
                # Closing a radio link must not erase an already verified restore
                # report. Keep the teardown failure in evidence instead.
                self.record("disconnect-error", str(error).encode("utf-8"))

    async def send(self, data: bytes) -> None:
        """Transmit one framed protocol packet without arbitrary command injection."""
        if not self.client or not self.client.is_connected:
            raise ProtocolError("GP-150 Bluetooth disconnected")
        wire = sysex_to_ble(data)
        characteristic = self.client.services.get_characteristic(self.characteristic)
        if not characteristic or len(wire) > characteristic.max_write_without_response_size:
            raise ProtocolError("Bluetooth GP-150 : taille de paquet non prise en charge")
        self.record("tx", wire)
        await self.client.write_gatt_char(self.characteristic, wire, response=False)

    async def recv(self, timeout: float) -> bytes:
        """Return next complete frame within the protocol deadline."""
        if self.fault:
            raise ProtocolError(self.fault)
        result = await asyncio.wait_for(self.queue.get(), timeout)
        if isinstance(result, ProtocolError):
            raise result
        return result


async def run(request: dict[str, object]) -> dict[str, object]:
    """Separate known no-effect preflight errors from uncertain write outcomes."""
    transaction_entered = [False]
    try:
        return await _run(request, transaction_entered)
    except GP150PreflightError as error:
        return {"preflightFailed": True, "writeStarted": False, "message": str(error)}
    except Exception as error:
        if request.get("action") in ("gp150.test", "gp150.save", "gp150.resource.apply",
                                    "gp150.resource.delete.apply") and not transaction_entered[0]:
            return {"preflightFailed": True, "writeStarted": False, "message": str(error)}
        raise


async def _run(request: dict[str, object], transaction_entered: list[bool]) -> dict[str, object]:
    """Dispatch allowlisted operations; writing is separately implemented/guarded."""
    action = request.get("action")
    if action == "gp150.scan":
        return await scan()
    if action == "gp150.resource.inspect":
        return inspect_resource(request)
    if action not in ("gp150.inventory", "gp150.read", "gp150.test", "gp150.save",
                      "gp150.resource.preview", "gp150.resource.apply",
                      "gp150.resource.delete.preview", "gp150.resource.delete.apply"):
        raise ValueError("Opération Bluetooth GP-150 non disponible")
    address = request.get("address")
    if not isinstance(address, str) or not re.fullmatch(
            r"(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}|[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}", address):
        raise ValueError("Adresse Bluetooth GP-150 requise")
    slot = request.get("slot")
    if action in ("gp150.read", "gp150.test", "gp150.save") and (type(slot) is not int or slot not in range(200)):
        raise ValueError("Slot GP-150 attendu entre 0 et 199")
    evidence_dir = request.get("evidenceDir")
    candidate: bytes | None = None
    if action in ("gp150.test", "gp150.save"):
        if request.get("confirmed") is not True:
            raise ValueError("Confirmation de l’enregistrement GP-150 requise"
                             if action == "gp150.save" else "Confirmation du test GP-150 requise")
        if not isinstance(evidence_dir, str) or not Path(evidence_dir).is_absolute():
            raise ValueError("Dossier de sauvegarde Bluetooth absolu requis")
        encoded = request.get("prstBase64")
        if not isinstance(encoded, str) or len(encoded) != 1504:
            raise ValueError("Preset Bluetooth GP-150 incomplet")
        candidate = validate_prst(base64.b64decode(encoded, validate=True))
        if preset_slot(candidate) != slot:
            raise ValueError("Le preset compilé ne correspond pas au slot demandé")
        if action == "gp150.save":
            validate_save_name(candidate, request.get("name"))
    observed_at = datetime.now(timezone.utc).isoformat()
    evidence = (Path(str(evidence_dir)) / "wire" /
                (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + ".jsonl")) if evidence_dir else None
    async with BluetoothTransport(address, evidence) as transport:
        session = GP150Session(transport.send, transport.recv)
        identity = await session.connect()
        device = {"id": address, "name": transport.name, **identity}
        if action == "gp150.resource.delete.preview":
            return await preview_delete(session, request, device)
        if action == "gp150.resource.delete.apply":
            transaction_entered[0] = True
            return await apply_delete(session, request)
        if action == "gp150.resource.preview":
            return await preview_resource(session, request, device)
        if action == "gp150.resource.apply":
            transaction_entered[0] = True
            return await apply_resource(session, request)
        if action == "gp150.inventory":
            result = await session.inventory()
            return {**result, "device": device, "observedAt": observed_at,
                    "warnings": [transport.wire_log_error] if transport.wire_log_error else []}
        if action == "gp150.read":
            prst = await session.read_preset(slot)
            return {"slot": preset_slot(prst), "name": preset_name(prst),
                    "prstBase64": base64.b64encode(prst).decode("ascii"),
                    "device": {**device, **session.identity}}
        if action in ("gp150.test", "gp150.save") and candidate is not None:
            transaction_entered[0] = True
            if action == "gp150.save":
                result = await save_rig(session, candidate, slot, address, Path(str(evidence_dir)),
                                        str(request["name"]))
            else:
                result = await test_rig(session, candidate, slot, address, Path(str(evidence_dir)))
            if transport.wire_log_error:
                result["warnings"] = [*result.get("warnings", []), transport.wire_log_error]
            return result
        raise ValueError("Opération Bluetooth GP-150 non disponible")


def dispatch(request: dict[str, object]) -> dict[str, object]:
    """Synchronous worker boundary; one event loop and connection per request."""
    return asyncio.run(run(request))
