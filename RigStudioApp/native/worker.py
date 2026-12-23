"""Standalone HeadRush JSONL worker. Device writes require a fresh, single-use preview.

FretWise's HeadRush engine owns planning, parameter conversion, provisioning and
readback. It is imported straight from the repository's ``src/`` tree — the very
modules the FretWise web container runs — and bundled from there by PyInstaller;
Rig Studio keeps no copy. This entry point adds process boundaries, bounded
transports, atomic local state, and application confirmation guards. No web
server is involved.
"""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Callable, Iterator

# JSON and the reused native transport use heterogeneous objects at this boundary.
NATIVE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
if not getattr(sys, "frozen", False):
    # Unfrozen (tests, development): <repository>/src is the single engine source.
    sys.path.insert(0, str(NATIVE_ROOT.parents[1] / "src"))

from fretwise.devices.headrush_core.binding_contract import validate_binding_document
from fretwise.devices.headrush_core.bindings import BINDINGS_SCHEMA_VERSION, BindingStore
from fretwise.devices.headrush_core.catalog import Catalog, load_catalog
from fretwise.devices.headrush_core.client import (
    PURE_METHODS, CoreClient, DeviceIdentity, DeviceProtocolError, UnsafeMethodError,
)
from fretwise.devices.headrush_core.compatibility import catalog_compatibility_errors
from fretwise.devices.headrush_core.plan import STUDIO_PREFIX, Plan, build_plan
from fretwise.devices.headrush_core.params import ParamError, file_value
from fretwise.devices.headrush_core.provision import SANDBOX_NAME, provision_rig
from fretwise.devices.headrush_core.pusher import plan_token
from fretwise.devices.headrush_core.snapshot import capture_rig
from fretwise.rig_research.file_inventory import (
    OBSERVED_ROOTS, CoreFileInventoryTransport, FileInventoryLimits, collect_file_inventory,
)

MAX_REQUEST = 1024 * 1024
MAX_RESPONSE = 4 * 1024 * 1024
# A write request can make the Core rebuild its chain or load a rig before answering;
# round trips up to 2.86 s are measured and one placement after a rig load exceeded 5 s.
# A timed-out write leaves the device uncertain, so writes get the native engine's budget.
WRITE_TIMEOUT_S = 20.0
PREVIEW_SECONDS = 300
RIGS = "/Evil/API/Rigs"
CHAIN = "/Evil/Engine/Patch/Chain"
APP_PREFIX = STUDIO_PREFIX


class WorkerError(ValueError):
    """A readable refusal with no automatic retry."""


def gp150_runtime_selftest() -> dict[str, object]:
    """Resolve Bluetooth backends/projection tables without accessing any device."""
    import gp150_ble
    import gp150_transaction
    import gp150_resource_transaction
    import gp150_resource_delete
    from gp150_protocol import crc8, decode_frame, encode_control
    if sys.platform == "win32":
        from bleak.backends.winrt.client import BleakClientWinRT as Client
        from bleak.backends.winrt.scanner import BleakScannerWinRT as Scanner
        from winrt.windows.devices.bluetooth import BluetoothLEDevice
        from winrt.windows.devices.bluetooth.genericattributeprofile import GattCharacteristic
        from winrt.windows.devices.enumeration import DeviceInformation
        from winrt.windows.devices.radios import Radio
        # Resolving these projected classes reads their bundled _table.pywinrt.
        projections = [BluetoothLEDevice.__name__, GattCharacteristic.__name__,
                       DeviceInformation.__name__, Radio.__name__]
        backend = "winrt"
    elif sys.platform == "darwin":
        from bleak.backends.corebluetooth.client import BleakClientCoreBluetooth as Client
        from bleak.backends.corebluetooth.scanner import BleakScannerCoreBluetooth as Scanner
        projections = []
        backend = "corebluetooth"
    else:
        from bleak.backends.bluezdbus.client import BleakClientBlueZDBus as Client
        from bleak.backends.bluezdbus.scanner import BleakScannerBlueZDBus as Scanner
        projections = []
        backend = "bluezdbus"
    if crc8(b"123456789") != 0xA2 or decode_frame(encode_control(1, 3)).control != 1:
        raise WorkerError("GP-150 codec self-test failed")
    if (not callable(gp150_transaction.test_rig) or not callable(gp150_transaction.save_rig)
            or not gp150_ble.BluetoothTransport or not callable(gp150_resource_transaction.apply_resource)
            or not callable(gp150_resource_delete.apply_delete)):
        raise WorkerError("GP-150 runtime import incomplete")
    return {"ok": True, "backend": backend, "client": Client.__name__,
            "scanner": Scanner.__name__, "projections": projections,
            "codec": True, "transaction": True, "permanentSave": True, "hardwareRequests": False}


def canonical(value: Any) -> bytes:
    """Encode finite JSON deterministically for preview and persistence checks."""
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False,
                      separators=(",", ":")).encode("utf-8")


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def unique_json(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise WorkerError("Clé JSON répétée.")
        result[key] = value
    return result


def valid_host(value: Any) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]{1,253}", value):
        raise WorkerError("Adresse HeadRush invalide.")
    parsed = urllib.parse.urlsplit("http://" + value)
    try:
        if not parsed.hostname or parsed.port == 0 or parsed.path:
            raise ValueError()
    except ValueError as exc:
        raise WorkerError("Adresse ou port HeadRush invalide.") from exc
    return value.lower()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        raise DeviceProtocolError("Redirection HTTP HeadRush refusée.")


class BoundedReadClient(CoreClient):
    """Native client semantics with no proxies, redirects, downloads or retries."""

    def __init__(self, host: str, timeout: float = 5.0) -> None:
        super().__init__(valid_host(host), timeout=timeout)
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def _request(self, endpoint: str, method: str = "GET", body: Any = None,
                 *, allow_empty: bool = False) -> Any:
        request = urllib.request.Request(self.base_url + endpoint,
            data=canonical(body) if body is not None else None, method=method,
            headers={"Content-Type": "application/json"})
        with self._opener.open(request, timeout=self.timeout) as response:
            if response.status not in (200, 204):
                raise DeviceProtocolError("Réponse HTTP HeadRush refusée.")
            length = response.headers.get("Content-Length")
            if length is not None and int(length) > MAX_RESPONSE:
                raise DeviceProtocolError("Réponse HeadRush trop volumineuse.")
            raw = response.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise DeviceProtocolError("Réponse HeadRush trop volumineuse.")
        if not raw and allow_empty:
            return None
        return json.loads(raw, object_pairs_hook=unique_json,
                          parse_constant=lambda _: (_ for _ in ()).throw(WorkerError("JSON non fini.")))

    def _get(self, endpoint: str, path: str) -> Any:
        return self._request("/" + endpoint + urllib.parse.quote(path, safe="/"))

    def query(self, path: str, method: str, arguments: list[Any]) -> Any:
        if (path, method) not in PURE_METHODS:
            raise UnsafeMethodError("Méthode absente du contrat de lecture.")
        result = self._request("/object-method" + urllib.parse.quote(path, safe="/") + "/" + method,
                               "POST", {"arguments": arguments})
        if not isinstance(result, dict) or "methodReturnValue" not in result:
            raise DeviceProtocolError("Résultat HeadRush incomplet.")
        return result["methodReturnValue"]

    def file(self, path: str) -> bytes:
        raise UnsafeMethodError("Téléchargement de fichiers désactivé dans ce worker.")


class BoundedWriteClient(BoundedReadClient):
    """Write transport created only after all application gates pass."""

    def __init__(self, host: str, on_effect: Callable[[], None],
                 timeout: float = WRITE_TIMEOUT_S) -> None:
        super().__init__(host, timeout=timeout)
        self._on_effect = on_effect
        self.effects_started = False
        self.effect_phase = "not-started"
        self.planned_slots: set[int] = set()
        self.planned_modules: dict[int, int] = {}
        self.planned_routing: int | None = None
        self.target_id = ""
        self.target_name = ""
        self.output_name = ""
        self.allow_save_existing = False
        self._created_name = ""
        self.cleared_slots: list[int] = []
        self._chain_checked = False
        self._pre_mute_chain: dict[int, int] | None = None
        self._pre_mute_level: float | None = None

    def _verify_target(self) -> None:
        rigs = self.properties(RIGS)
        if (not self.target_id or not self.target_name
                or rigs.get("loadedID") != self.target_id
                or rigs.get("loadedName") != self.target_name):
            raise WorkerError("Le rig chargé ne correspond pas au GUID cible de l’aperçu.")
        if self.properties("/Evil/API/RigSaveDialog").get("displayDialog") is not False:
            raise WorkerError("Dialogue de sauvegarde ouvert ou inconnu avant modification.")

    def _read_chain(self) -> dict[int, int]:
        chain = self.properties(CHAIN)
        values = {slot: chain.get(f"ModuleType{slot}") for slot in range(1, 15)}
        if any(type(value) is not int or value < 0 for value in values.values()):
            raise WorkerError("État des 14 slots HeadRush inconnu, modification refusée.")
        return values

    def _method_effect(self, path: str, method: str, arguments: list[Any], phase: str) -> Any:
        self._effect(phase)
        result = self._request("/object-method" + urllib.parse.quote(path, safe="/") + "/" + method,
                               "POST", {"arguments": arguments})
        if not isinstance(result, dict) or "methodReturnValue" not in result:
            raise DeviceProtocolError("Résultat HeadRush incomplet.")
        if result["methodReturnValue"] is False:
            raise DeviceProtocolError("Méthode HeadRush refusée : " + method)
        return result["methodReturnValue"]

    def _check_remaining_slots(self) -> None:
        if self._chain_checked:
            return
        if (not self.planned_slots or self.planned_slots != set(self.planned_modules)
                or any(type(slot) is not int or slot not in range(1, 15)
                       or type(module) is not int or module <= 0
                       for slot, module in self.planned_modules.items())):
            raise WorkerError("Plan de chaîne cible absent ou invalide.")
        self._verify_target()
        if self._pre_mute_chain is None and self.properties(RIGS).get("dirty") is not False:
            raise WorkerError("Rig cible modifié avant préparation de la chaîne.")
        chain = self._read_chain()
        if self._pre_mute_chain is not None and chain != self._pre_mute_chain:
            raise WorkerError("Chaîne modifiée entre la sourdine et sa préparation.")
        for slot in range(1, 15):
            if slot in self.planned_slots or chain[slot] == 0:
                continue
            self._verify_target()
            expected = {**chain, slot: 0}
            # Native API uses a zero-based slot and module 0 = Empty Slot.
            # This changes only the loaded working copy, never the source rig in flash.
            self._method_effect(CHAIN, "setModuleTypeInternal", [slot - 1, 0], "clear-chain")
            deadline = time.monotonic() + 3.0
            while True:
                self._verify_target()
                observed = self._read_chain()
                if observed == expected:
                    chain = observed
                    self.cleared_slots.append(slot)
                    break
                if any(observed[other] != expected[other] for other in range(1, 15) if other != slot):
                    raise WorkerError("Autre slot modifié pendant le nettoyage de la chaîne.")
                if time.monotonic() >= deadline:
                    raise WorkerError(f"Vidage du slot {slot} non confirmé à la relecture.")
                time.sleep(0.05)
        self._chain_checked = True

    def _verify_final_chain(self) -> None:
        self._verify_target()
        rigs = self.properties(RIGS)
        ids, names = rigs.get("AllRigIds"), rigs.get("AllRigNames")
        if (not isinstance(ids, list) or not isinstance(names, list) or len(ids) != len(names)
                or any(not isinstance(value, str) or not value for value in [*ids, *names])
                or len(ids) != len(set(ids)) or dict(zip(ids, names)).get(self.target_id) != self.target_name):
            raise WorkerError("Liste des rigs ou GUID source inconnus avant sauvegarde.")
        chain = self._read_chain()
        expected = {slot: self.planned_modules.get(slot, 0) for slot in range(1, 15)}
        if chain != expected:
            raise WorkerError("Les 14 slots ne correspondent pas au plan ; sauvegarde refusée.")
        if self.planned_routing is not None:
            routing = self.properties(CHAIN).get("Routing")
            if type(routing) is not int or routing != self.planned_routing:
                raise WorkerError("Le routage série n'est pas confirmé ; sauvegarde refusée.")

    def _effect(self, phase: str = "parameters") -> None:
        self.effect_phase = phase
        self._on_effect()  # durable phase before every request that can affect hardware
        self.effects_started = True

    def set_properties(self, path: str, values: dict[str, Any]) -> None:
        if not path.startswith(("/Evil/Engine/Patch/", "/Evil/Engine/Tempo", "/Evil/Engine/FootSwitch")) and path != RIGS:
            raise UnsafeMethodError("Objet HeadRush non autorisé en écriture.")
        volume_only = path == "/Evil/Engine/Patch/Output" and set(values) == {"RigVolume"}
        if volume_only and not self._chain_checked and self._pre_mute_chain is None and values["RigVolume"] == 0.0:
            # The native pusher requests muting before capture/IR work. Preserve
            # that order: mute first, then clear slots before the first chain step.
            self._verify_target()
            if self.properties(RIGS).get("dirty") is not False:
                raise WorkerError("Rig cible modifié avant sourdine.")
            previous = self.properties(path).get("RigVolume")
            if type(previous) not in (int, float):
                raise WorkerError("Niveau de sortie inconnu avant sourdine.")
            self._pre_mute_chain = self._read_chain()
            self._pre_mute_level = float(previous)
            self._effect("mute-output")
            self._request("/object-properties" + urllib.parse.quote(path, safe="/"), "PUT", values, allow_empty=True)
            return
        if volume_only and self._pre_mute_level is not None and values["RigVolume"] == self._pre_mute_level:
            # Restore the exact volume even if cleanup failed; never retry cleanup
            # from pusher's finally block, and never unmute a different loaded rig.
            self._verify_target()
            self._effect("restore-output")
            self._request("/object-properties" + urllib.parse.quote(path, safe="/"), "PUT", values, allow_empty=True)
            return
        self._check_remaining_slots()
        self._verify_target()
        if path == CHAIN:
            if self.planned_routing != 0 or values != {"Routing": 0}:
                raise WorkerError("Routage absent du plan validé.")
            before = self._read_chain()
            self._effect("serial-routing")
            self._request("/object-properties" + CHAIN, "PUT", values, allow_empty=True)
            deadline = time.monotonic() + 3.0
            while True:
                self._verify_target()
                routing = self.properties(CHAIN).get("Routing")
                if type(routing) is int and routing == 0 and self._read_chain() == before:
                    return
                if time.monotonic() >= deadline:
                    raise WorkerError("Routage série non confirmé à la relecture.")
                time.sleep(0.05)
        self._effect()
        self._request("/object-properties" + urllib.parse.quote(path, safe="/"),
                      "PUT", values, allow_empty=True)

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        allowed = {(RIGS, "loadRigConfirm"), (RIGS, "saveRig"), (RIGS, "saveRigAs"),
                   ("/Evil/Engine/Patch/Chain", "setModuleTypeInternal")}
        if (path, method) not in allowed:
            raise UnsafeMethodError("Méthode HeadRush non autorisée en écriture.")
        if (path, method) == (RIGS, "loadRigConfirm"):
            if self._created_name:
                # The engine proves persistence by reloading, in place, the rig it has
                # just created. Once that save happened nothing else may be loaded.
                rigs = self.properties(RIGS)
                loaded = rigs.get("loadedID")
                if (not isinstance(loaded, str) or not loaded or loaded == self.target_id
                        or arguments != [loaded, ""]
                        or rigs.get("loadedName") != self._created_name
                        or rigs.get("dirty") is not False):
                    raise WorkerError("Rechargement de contrôle refusé : le rig créé n’est plus le rig chargé.")
                return self._method_effect(path, method, arguments, "verify-created-rig")
            if not self.target_id or arguments != [self.target_id, ""]:
                raise WorkerError("Chargement d’un GUID différent de la cible refusé.")
            return self._method_effect(path, method, arguments, "load-target")
        self._check_remaining_slots()
        self._verify_target()
        if path == RIGS:
            self._verify_final_chain()
            if method == "saveRig":
                if not self.allow_save_existing or self.target_name == SANDBOX_NAME or arguments:
                    raise WorkerError("Sauvegarde du modèle SCRATCH ou d’une cible non liée refusée.")
            elif method == "saveRigAs":
                if (self.allow_save_existing or len(arguments) != 2
                        or arguments[0] != self.output_name or not self.output_name.startswith(APP_PREFIX)):
                    raise WorkerError("Création hors du nom #RS validé refusée.")
                names = self.properties(RIGS).get("AllRigNames")
                if not isinstance(names, list) or any(not isinstance(name, str) or not name for name in names):
                    raise WorkerError("Liste des noms inconnue avant création du rig.")
                if self.output_name in names:
                    raise WorkerError("Un rig porte déjà ce nom #RS ; choisir un autre nom.")
            result = self._method_effect(path, method, arguments, "save-rig")
            if method == "saveRigAs" and result is True:
                self._created_name = self.output_name
            return result
        if (len(arguments) != 2 or type(arguments[0]) is not int or type(arguments[1]) is not int
                or self.planned_modules.get(arguments[0] + 1) != arguments[1]):
            raise WorkerError("Placement de module absent du plan validé.")
        return self._method_effect(path, method, arguments, "place-module")


def atomic_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = canonical(payload)
    descriptor, temporary = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(raw)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


class AtomicBindingStore(BindingStore):
    def save(self) -> Path:
        atomic_json(self.path, {"schemaVersion": BINDINGS_SCHEMA_VERSION, "rigs": [
            {"key": entry.key, "artist": entry.artist, "title": entry.title,
             "rigId": entry.rig_id, "rigName": entry.rig_name,
             "programChange": entry.program_change, "bindingHash": entry.binding_hash,
             "appVersion": entry.app_version, "updatedAt": entry.updated_at}
            for entry in sorted(self.entries.values(), key=lambda item: item.key)]})
        return self.path


@contextmanager
def writer_lock(path: Path) -> Iterator[None]:
    """OS lock released on crash; uncertainty is retained in a separate journal."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as stream:
        if path.stat().st_size == 0:
            stream.write(b"0")
            stream.flush()
        stream.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise WorkerError("Un autre envoi HeadRush est en cours.") from exc
        try:
            yield
        finally:
            stream.seek(0)
            if os.name == "nt":
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


@dataclass
class Preview:
    expires: float
    context: str
    fingerprint: str
    device: dict[str, Any]
    token: str
    known_hash: str
    target: dict[str, str]


class Worker:
    def __init__(self, catalog: Catalog | None = None,
                 read_factory: Callable[..., Any] = BoundedReadClient,
                 write_factory: Callable[..., Any] = BoundedWriteClient,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.catalog = catalog or load_catalog(NATIVE_ROOT / "catalog.json")
        self.read_factory, self.write_factory, self.clock = read_factory, write_factory, clock
        self.pending: dict[str, Preview] = {}
        self.context: str | None = None

    def _context(self, request: dict[str, Any]) -> tuple[str, Path, str]:
        host = valid_host(request.get("host"))
        data = request.get("dataDir")
        revision = request.get("connectionRevision", 0)
        if not isinstance(data, str) or not Path(data).is_absolute() or type(revision) is not int or revision < 0:
            raise WorkerError("Configuration native incomplète.")
        if type(request.get("allowWrite")) is not bool:
            raise WorkerError("Autorisation d’écriture explicite absente.")
        root = Path(data).resolve()
        context = digest({"host": host, "dataDir": str(root), "revision": revision,
                          "allowWrite": request["allowWrite"]})
        if self.context != context:
            self.pending.clear()
            self.context = context
        return host, root, context

    def _binding(self, request: dict[str, Any]) -> dict[str, Any]:
        binding = request.get("binding")
        if not isinstance(binding, dict) or len(canonical(binding)) > MAX_REQUEST:
            raise WorkerError("Binding HeadRush absent ou trop grand.")
        errors = validate_binding_document(binding, require_blocks=True)
        if errors:
            raise WorkerError("Binding HeadRush invalide : " + " · ".join(errors))
        return copy.deepcopy(binding)

    def _document(self, request: dict[str, Any]) -> dict[str, Any]:
        document = self._binding(request)
        rig_id = request.get("rigId")
        if not isinstance(rig_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", rig_id):
            raise WorkerError("Identifiant de rig RigStudioApp invalide.")
        # Stable identity survives renaming and cannot collide with FretWise songs.
        document["song"] = {"artist": "RigStudioApp", "title": rig_id}
        return document

    def _state(self, client: Any, host: str, allow_write: bool, plan: Plan | None = None) -> dict[str, Any]:
        gui = client.properties("/Evil/Gui")
        rigs = client.properties(RIGS)
        dialog = client.properties("/Evil/API/RigSaveDialog")
        errors = catalog_compatibility_errors(client, self.catalog, plan)
        dirty, opened = rigs.get("dirty"), dialog.get("displayDialog")
        return {"reachable": True, "host": host, "appVersion": gui.get("AppVersion"),
                "deviceName": gui.get("DeviceName"), "product": rigs.get("product"),
                "firmwareMatches": gui.get("AppVersion") == self.catalog.app_version,
                "catalogCompatible": not errors, "compatibilityErrors": errors,
                "loadedRig": rigs.get("loadedName"), "loadedId": rigs.get("loadedID"),
                "loadedDirty": dirty if type(dirty) is bool else None,
                "saveDialogOpen": opened if type(opened) is bool else None,
                "writeEnabled": allow_write, "sandboxPresent": SANDBOX_NAME in (rigs.get("AllRigNames") or []),
                "rigCount": len(rigs.get("AllRigIds") or []),
                "availableProgramChanges": [pc for pc in (rigs.get("availableProgMIDICC") or []) if type(pc) is int and 0 <= pc <= 127]}

    @staticmethod
    def _identity(state: dict[str, Any]) -> dict[str, Any]:
        return {key: state.get(key) for key in ("host", "appVersion", "deviceName", "product", "loadedId", "loadedRig")}

    @staticmethod
    def _target(client: Any, known: Any, output_name: str) -> dict[str, str]:
        rigs = client.properties(RIGS)
        ids, names = rigs.get("AllRigIds"), rigs.get("AllRigNames")
        if (not isinstance(ids, list) or not isinstance(names, list) or len(ids) != len(names)
                or any(not isinstance(item, str) or not item for item in [*ids, *names])
                or len(ids) != len(set(ids))):
            raise WorkerError("Liste des GUID et noms HeadRush inconnue ou incohérente.")
        pairs = dict(zip(ids, names))
        if known:
            current = pairs.get(known.rig_id)
            if (not isinstance(current, str) or current == SANDBOX_NAME
                    or not current.startswith((APP_PREFIX, "#FW - "))):
                raise WorkerError("Rig précédemment créé absent ou renommé hors espace RigStudio. Vérifier la cible.")
            if current != known.rig_name or current != output_name:
                raise WorkerError("Le nom du rig physique diffère. Le noyau HeadRush actuel ne renomme pas les rigs existants : "
                                  "conserver son nom ou dupliquer le rig dans RigStudioApp avant l’envoi.")
            target = {"id": known.rig_id, "name": current}
        else:
            if not output_name.startswith(APP_PREFIX) or not output_name[len(APP_PREFIX):].strip():
                raise WorkerError("Un nouveau rig RigStudio doit porter un nom commençant par #RS .")
            matches = [(rig_id, name) for rig_id, name in pairs.items() if name == SANDBOX_NAME]
            if len(matches) != 1:
                raise WorkerError("Un unique modèle nommé #FW - SCRATCH est nécessaire sur le HeadRush.")
            target = {"id": matches[0][0], "name": matches[0][1]}
        if any(name == output_name and rig_id != (known.rig_id if known else None)
               for rig_id, name in pairs.items()):
            raise WorkerError("Un autre rig porte déjà ce nom. Choisir un nom court #RS distinct.")
        return target

    @staticmethod
    def _safe_state(state: dict[str, Any]) -> None:
        if state.get("firmwareMatches") is not True or state.get("catalogCompatible") is not True:
            raise WorkerError("Firmware ou contrat HeadRush incompatible : " + " · ".join(state.get("compatibilityErrors", [])))
        if any(not isinstance(state.get(key), str) or not state[key]
               for key in ("host", "appVersion", "deviceName", "product")):
            raise WorkerError("Identité HeadRush inconnue.")
        loaded_id, loaded_name = state.get("loadedId"), state.get("loadedRig")
        # A clean Core may expose no loaded named rig as the exact pair ("", "").
        # Keep that pair in preview identity; provision_rig loads and verifies the
        # sandbox/known target before applying parameters. Missing/partial values
        # remain unknown, and dirty/dialog checks below are still mandatory.
        if (not isinstance(loaded_id, str) or not isinstance(loaded_name, str)
                or bool(loaded_id) != bool(loaded_name)):
            raise WorkerError("Identité du rig chargé inconnue ou incomplète.")
        if state.get("loadedDirty") is not False or state.get("saveDialogOpen") is not False:
            raise WorkerError("Rig modifié, dialogue de sauvegarde ouvert ou état inconnu. Sauvegarder ou annuler sur le HeadRush.")

    def _inventory(self, host: str, document: dict[str, Any], state: dict[str, Any]) -> dict[str, Any] | None:
        paths = [path for block in document.get("blocks", []) for path in (block.get("files") or {}).values()]
        if not paths:
            return None
        # Only this guarded standalone workflow opts into an explicitly empty,
        # clean selection. The collector rechecks dirty and GUID/name before/after;
        # dispatch rechecks the full state, including the save dialog, afterwards.
        self._safe_state(state)
        roots = tuple(key for key, (root, _, _) in OBSERVED_ROOTS.items()
                      if any(path.startswith(root + "/") for path in paths))
        if not roots:
            raise WorkerError("Ressource absente des bibliothèques HeadRush observées.")
        limits = FileInventoryLimits(max_requests=128, max_depth=3, max_seconds=60)
        transport = CoreFileInventoryTransport(host, limits=limits)
        ir_meta = transport.meta("/Evil/Engine/Patch/IR") if "ir" in roots else None
        return collect_file_inventory(transport,
            expected_device=DeviceIdentity(str(state["appVersion"]), str(state["deviceName"]), str(state["product"])),
            root_ids=roots, ir_metadata=ir_meta, limits=limits,
            allow_empty_loaded=state["loadedId"] == "" and state["loadedRig"] == "")

    @staticmethod
    def _public_plan(plan: Plan) -> dict[str, Any]:
        return {"applicable": plan.is_applicable, "rigName": plan.rig_name,
                "chainOrder": plan.chain_order,
                "routing": 0 if any(step.kind == "routing" for step in plan.steps) else None,
                "errors": plan.errors, "warnings": plan.warnings,
                "steps": [asdict(step) for step in plan.steps],
                "placements": [asdict(placement) for placement in plan.placements]}

    def _validate_export(self, document: dict[str, Any]) -> dict[str, Any]:
        """Validate an offline recipe without claiming its selected files exist.

        Only exact missing-inventory errors may be deferred. Selector names, paths,
        parameter ranges and module placement still use the unchanged native core.
        No synthetic inventory is created, and the plan remains non-applicable.
        """
        plan = build_plan(document, self.catalog)
        inventory_required = any(block.get("files") for block in document.get("blocks", []))
        deferred = {"des blocs sélectionnent des fichiers : fournir l'inventaire "
                    "headrush.file-inventory.v1 de cet appareil"}
        for requested in document.get("blocks", []):
            block = self.catalog.block(requested.get("module", ""))
            if block is None:
                continue
            for selector, path in (requested.get("files") or {}).items():
                param = block.param(selector)
                if param is None or not param.is_file:
                    continue
                try:
                    file_value(param, path)
                except ParamError:
                    continue
                deferred.add(f"{block.name}.{selector} : inventaire de fichiers requis — une sélection "
                             "n'est jamais écrite sur la foi de son seul nom")
        export_errors = [error for error in plan.errors if error not in deferred]
        result = self._public_plan(plan)
        result.update(exportable=not export_errors, inventoryRequired=bool(inventory_required))
        if inventory_required:
            result["warnings"] = [*result["warnings"],
                "Présence des fichiers NAM/IR non vérifiée hors ligne. Un aperçu connecté est requis avant l’envoi au HeadRush."]
        return result

    def _paths(self, root: Path, _state: dict[str, Any]) -> tuple[Path, Path, Path]:
        # RigStudioApp owns one configured connection. Network aliases or device
        # labels must never hide uncertainty, split the lock, or lose rig GUIDs.
        # Device identity and GUID checks remain mandatory before using the store.
        directory = root / "headrush"
        return directory / "bindings.json", directory / "writer.lock", directory / "uncertain.json"

    @staticmethod
    def _marker_cause(marker: Path) -> str:
        """Return what the blocked send reported, so the block can be explained."""
        try:
            if marker.stat().st_size > MAX_REQUEST:
                return ""
            payload = json.loads(marker.read_text(encoding="utf-8"),
                                 object_pairs_hook=unique_json)
        except (OSError, ValueError):
            return ""
        if not isinstance(payload, dict):
            return ""
        phase = payload.get("phase")
        error = payload.get("error")
        parts = [str(error)[:1600]] if isinstance(error, str) and error else []
        if isinstance(phase, str) and phase:
            parts.append("dernière étape matérielle : " + phase[:80])
        return " · ".join(parts)

    @staticmethod
    def _store(path: Path) -> AtomicBindingStore:
        if path.exists() and path.stat().st_size > 4 * 1024 * 1024:
            raise WorkerError("Table des rigs HeadRush trop volumineuse.")
        store = BindingStore.load(path)
        return AtomicBindingStore(store.path, store.entries)

    def dispatch(self, request: dict[str, Any]) -> dict[str, Any]:
        action = request.get("action")
        if isinstance(action, str) and action.startswith("gp150."):
            from gp150_ble import dispatch
            return dispatch(request)
        if action == "ping":
            result = {"ok": True, "protocolVersion": 1, "appVersion": self.catalog.app_version}
            if request.get("checkGp150Runtime") is True:
                result["gp150Runtime"] = gp150_runtime_selftest()
            return result
        if action == "validate":
            return self._validate_export(self._binding(request))
        if action not in {"status", "preview", "apply", "readCurrentRig", "acknowledge"}:
            raise WorkerError("Action native inconnue.")
        host, root, context = self._context(request)
        client = self.read_factory(host)
        if action == "status":
            marker = self._paths(root, {})[2]
            try:
                state = self._state(client, host, request["allowWrite"])
                state["uncertainWrite"] = marker.exists()
                if marker.exists():
                    state["uncertainDetail"] = "Un envoi précédent reste non confirmé. Vérifier le Core puis confirmer la levée du blocage."
                    state["uncertainCause"] = self._marker_cause(marker)
                return state
            except Exception as exc:
                return {"reachable": False, "host": host, "writeEnabled": request["allowWrite"],
                        "loadedDirty": None, "saveDialogOpen": None, "uncertainWrite": marker.exists(),
                        "uncertainCause": self._marker_cause(marker) if marker.exists() else "",
                        "error": str(exc)[:1600]}
        if action == "readCurrentRig":
            return capture_rig(client).to_json()
        if action == "acknowledge":
            if request.get("confirm") is not True:
                raise WorkerError("Confirmation de vérification manuelle requise.")
            state = self._state(client, host, request["allowWrite"])
            self._safe_state(state)
            _, lock_path, marker = self._paths(root, state)
            with writer_lock(lock_path):
                if not marker.exists():
                    return {"ok": True, "uncertainWrite": False, "message": "Aucun envoi en attente de vérification."}
                if marker.stat().st_size > MAX_REQUEST:
                    raise WorkerError("Journal de l’envoi invalide.")
                previous = json.loads(marker.read_text(encoding="utf-8"), object_pairs_hook=unique_json)
                pinned = previous.get("device", {})
                if pinned.get("host") != state.get("host"):
                    raise WorkerError("Adresse HeadRush différente de l’envoi incertain. Restaurer l’adresse utilisée lors de cet envoi avant de confirmer la vérification.")
                if any(pinned.get(key) != state.get(key) for key in ("host", "appVersion", "deviceName", "product")):
                    raise WorkerError("Identité HeadRush différente de l’envoi incertain.")
                after = self._state(client, host, request["allowWrite"])
                self._safe_state(after)
                if self._identity(after) != self._identity(state):
                    raise WorkerError("État HeadRush modifié pendant la vérification.")
                archive = marker.with_name("acknowledged-" + str(uuid.uuid4()) + ".json")
                os.replace(marker, archive)
                atomic_json(archive.with_suffix(".ack.json"), {"acknowledgedAt": datetime.now(UTC).isoformat(),
                    "userConfirmed": True, "observedDevice": after, "automaticReadbackQualified": False})
                self.pending.clear()
                return {"ok": True, "uncertainWrite": False,
                        "message": "Vérification manuelle enregistrée. Un nouvel aperçu est nécessaire."}
        document = self._document(request)
        fingerprint = digest({"binding": request["binding"], "rigId": request["rigId"]})
        record: Preview | None = None
        if action == "apply":
            if request.get("confirm") is not True or request["allowWrite"] is not True:
                raise WorkerError("Confirmation et activation des écritures HeadRush requises.")
            preview_id = request.get("previewId")
            record = self.pending.pop(preview_id, None) if isinstance(preview_id, str) else None
            if not record or record.expires < self.clock() or record.context != context or record.fingerprint != fingerprint:
                raise WorkerError("Aperçu absent, expiré ou modifié. Refaire l’aperçu.")
        self.pending = {key: value for key, value in self.pending.items() if value.expires >= self.clock()}
        state = self._state(client, host, request["allowWrite"])
        self._safe_state(state)
        store_path, lock_path, uncertain = self._paths(root, state)
        if uncertain.exists():
            raise WorkerError("Résultat d’un envoi précédent incertain. Vérification manuelle requise avant tout nouvel envoi : " + str(uncertain))
        store = self._store(store_path)
        known = store.get("RigStudioApp", request["rigId"])
        known_hash = digest(known.to_json() if known else None)
        legacy_name_preserved = bool(known and known.rig_name.startswith("#FW - ")
                                     and document.get("rig", {}).get("name") != known.rig_name)
        if legacy_name_preserved:
            document["rig"]["name"] = known.rig_name
        inventory = self._inventory(host, document, state)
        plan = build_plan(document, self.catalog, file_inventory=inventory)
        if legacy_name_preserved:
            plan.warnings.append("Mise à jour d’un rig déjà lié : son ancien nom physique "
                                 + known.rig_name + " est conservé. Dupliquer le rig pour créer un nouveau nom #RS.")
        if not plan.is_applicable:
            raise WorkerError("Plan HeadRush refusé : " + " · ".join(plan.errors))
        fresh = self._state(client, host, request["allowWrite"], plan)
        self._safe_state(fresh)
        if self._identity(fresh) != self._identity(state):
            raise WorkerError("HeadRush modifié pendant l’aperçu. Recommencer.")
        target = self._target(client, known, plan.rig_name)
        if action == "preview":
            preview_id = str(uuid.uuid4())
            if len(self.pending) >= 32:
                self.pending.pop(next(iter(self.pending)))
            self.pending[preview_id] = Preview(self.clock() + PREVIEW_SECONDS, context, fingerprint,
                self._identity(fresh), plan_token(plan), known_hash, target)
            preview = {**self._public_plan(plan), "host": host, "device": fresh,
                       "mode": "update" if known else "create", "writeEnabled": request["allowWrite"],
                       "knownRigId": known.rig_id if known else None, "targetRig": target,
                       "chainPreparation": "Les slots hors du nouveau plan seront vidés en mémoire après chargement de la cible. Le modèle SCRATCH enregistré est conservé."}
            return {"previewId": preview_id,
                    "expiresAt": datetime.fromtimestamp(time.time() + PREVIEW_SECONDS, UTC).isoformat(),
                    "preview": preview}
        assert record is not None
        if (record.device != self._identity(fresh) or record.token != plan_token(plan)
                or record.known_hash != known_hash or record.target != target):
            raise WorkerError("État, plan ou table des rigs modifiés depuis l’aperçu.")
        with writer_lock(lock_path):
            current_entries = {key: value.to_json() for key, value in self._store(store_path).entries.items()}
            old_entries = {key: value.to_json() for key, value in store.entries.items()}
            if uncertain.exists() or digest(current_entries) != digest(old_entries):
                raise WorkerError("État local changé depuis l’aperçu.")
            final_state = self._state(client, host, request["allowWrite"], plan)
            self._safe_state(final_state)
            if self._identity(final_state) != record.device:
                raise WorkerError("Rig chargé modifié avant l’envoi.")
            if self._target(client, known, plan.rig_name) != record.target:
                raise WorkerError("GUID cible modifié avant l’envoi.")
            marker = {"schemaVersion": 1, "host": host, "device": record.device,
                      "rigId": request["rigId"], "planHash": record.token,
                      "targetRig": target,
                      "startedAt": datetime.now(UTC).isoformat(), "state": "uncertain"}
            writer = self.write_factory(host, lambda: atomic_json(uncertain, {**marker,
                "phase": getattr(writer, "effect_phase", "unknown"),
                "clearedSlots": getattr(writer, "cleared_slots", [])}))
            writer.planned_slots = {placement.slot for placement in plan.placements}
            writer.planned_modules = {placement.slot: self.catalog.module_type_id(placement.module)
                                      for placement in plan.placements}
            writer.planned_routing = 0 if any(step.kind == "routing" for step in plan.steps) else None
            writer.target_id, writer.target_name = target["id"], target["name"]
            writer.output_name = plan.rig_name
            writer.allow_save_existing = known is not None
            try:
                result = provision_rig(document, self.catalog, writer, store,
                    # Always verify the device; persisted hashes cannot prove its live state.
                    known=replace(known, binding_hash="") if known else None,
                    confirm=True, confirm_token=record.token, write_enabled=True,
                    file_inventory=inventory)
                report = result.to_json()
                actual = writer.properties(RIGS)
                saved = (report["ok"] is True and not report["mismatches"]
                         and actual.get("loadedID") == result.rig_id
                         and actual.get("loadedName") == result.rig_name
                         and actual.get("dirty") is False
                         and writer.properties("/Evil/API/RigSaveDialog").get("displayDialog") is False)
                if not saved:
                    # Name what diverged. Without this the musician only learns that
                    # "the save is not confirmed" and cannot tell a readback mismatch
                    # from a rig that was never promoted.
                    reasons = [str(value)[:300] for value in report["mismatches"][:8]]
                    reasons += [str(note)[:300] for note in report["notes"][:4]]
                    if actual.get("loadedID") != result.rig_id:
                        reasons.append("GUID chargé " + repr(actual.get("loadedID"))
                                       + ", attendu " + repr(result.rig_id))
                    if actual.get("loadedName") != result.rig_name:
                        reasons.append("rig chargé " + repr(actual.get("loadedName"))
                                       + ", attendu " + repr(result.rig_name))
                    if actual.get("dirty") is not False:
                        reasons.append("rig encore modifié (dirty="
                                       + repr(actual.get("dirty")) + ")")
                    dialog_shown = writer.properties("/Evil/API/RigSaveDialog").get("displayDialog")
                    if dialog_shown is not False:
                        reasons.append("dialogue de sauvegarde ouvert sur l’appareil")
                    raise WorkerError("Relecture ou sauvegarde finale non confirmée : "
                                      + (" · ".join(reasons)
                                         or "aucun écart rapporté, mode " + str(report["mode"])))
                # FretWise create uses saveRigAs after ApplyReport(save=False).
                # Promotion verifies a new GUID; expose that confirmed save accurately.
                report["saved"] = True
                report["effectState"] = "confirmed"
                report["message"] = "Rig HeadRush enregistré et contrôlé : " + result.rig_name
                if uncertain.exists():
                    uncertain.unlink()
                return report
            except Exception as exc:
                if getattr(writer, "effects_started", False) or uncertain.exists():
                    detail = str(exc)[:1600]
                    # The dialog that carries this text is dismissed; the journal is
                    # what is still here on the next launch. Keep the cause in it.
                    if uncertain.exists() and uncertain.stat().st_size <= MAX_REQUEST:
                        try:
                            previous = json.loads(uncertain.read_text(encoding="utf-8"),
                                                  object_pairs_hook=unique_json)
                        except (OSError, ValueError):
                            previous = None
                        if isinstance(previous, dict):
                            atomic_json(uncertain, {**previous, "error": detail})
                    raise WorkerError("Résultat d’écriture HeadRush non confirmé. Ne pas relancer : vérifier l’appareil. " + detail) from exc
                raise


def main() -> None:
    worker = Worker()
    while True:
        raw = sys.stdin.buffer.readline(MAX_REQUEST + 1)
        if not raw:
            return
        if len(raw) > MAX_REQUEST or not raw.endswith(b"\n"):
            # Framing lost: end this child instead of interpreting another fragment.
            print(json.dumps({"id": None, "error": "Requête native trop grande ou incomplète."}), flush=True)
            return
        request_id: Any = None
        try:
            request = json.loads(raw, object_pairs_hook=unique_json,
                                 parse_constant=lambda _: (_ for _ in ()).throw(WorkerError("JSON non fini.")))
            if not isinstance(request, dict) or not isinstance(request.get("id"), str):
                raise WorkerError("Requête native invalide.")
            request_id = request["id"]
            response = {"id": request_id, "result": worker.dispatch(request)}
            encoded = canonical(response)
            if len(encoded) > MAX_RESPONSE:
                raise WorkerError("Réponse native trop grande.")
        except Exception as exc:
            encoded = canonical({"id": request_id, "error": str(exc)[:3000]})
        sys.stdout.buffer.write(encoded + b"\n")
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
