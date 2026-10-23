"""Standalone HeadRush JSONL worker. Device writes require a fresh, single-use preview.

FretWise's versioned native core owns planning, parameter conversion, provisioning
and readback. This entry point adds process boundaries, bounded transports, atomic
local state, and application confirmation guards. No web server is involved.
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
    sys.path.insert(0, str(NATIVE_ROOT / "vendor"))

from fretwise.devices.headrush_core.binding_contract import validate_binding_document
from fretwise.devices.headrush_core.bindings import BINDINGS_SCHEMA_VERSION, BindingStore
from fretwise.devices.headrush_core.catalog import Catalog, load_catalog
from fretwise.devices.headrush_core.client import (
    PURE_METHODS, CoreClient, DeviceIdentity, DeviceProtocolError, UnsafeMethodError,
)
from fretwise.devices.headrush_core.compatibility import catalog_compatibility_errors
from fretwise.devices.headrush_core.plan import Plan, build_plan
from fretwise.devices.headrush_core.params import ParamError, file_value
from fretwise.devices.headrush_core.provision import SANDBOX_NAME, provision_rig
from fretwise.devices.headrush_core.pusher import plan_token
from fretwise.devices.headrush_core.snapshot import capture_rig
from fretwise.rig_research.file_inventory import (
    OBSERVED_ROOTS, CoreFileInventoryTransport, FileInventoryLimits, collect_file_inventory,
)

MAX_REQUEST = 1024 * 1024
MAX_RESPONSE = 4 * 1024 * 1024
PREVIEW_SECONDS = 300
RIGS = "/Evil/API/Rigs"


class WorkerError(ValueError):
    """A readable refusal with no automatic retry."""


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

    def __init__(self, host: str, on_effect: Callable[[], None]) -> None:
        super().__init__(host)
        self._on_effect = on_effect
        self.effects_started = False
        self.planned_slots: set[int] = set()
        self._chain_checked = False

    def _check_remaining_slots(self) -> None:
        if self._chain_checked:
            return
        chain = self.properties("/Evil/Engine/Patch/Chain")
        for slot in range(1, 15):
            value = chain.get(f"ModuleType{slot}")
            if type(value) is not int or value < 0:
                raise WorkerError("État des slots HeadRush inconnu, modification refusée.")
            if slot not in self.planned_slots and value != 0:
                raise WorkerError(f"Effet restant dans le slot {slot}, absent du nouveau rig. "
                                  "Le supprimer sur le Core avant de refaire l’aperçu.")
        self._chain_checked = True

    def _effect(self) -> None:
        if not self.effects_started:
            self._on_effect()  # durable before the first request can affect hardware
            self.effects_started = True

    def set_properties(self, path: str, values: dict[str, Any]) -> None:
        if not path.startswith(("/Evil/Engine/Patch/", "/Evil/Engine/Tempo", "/Evil/Engine/FootSwitch")) and path != RIGS:
            raise UnsafeMethodError("Objet HeadRush non autorisé en écriture.")
        self._check_remaining_slots()
        self._effect()
        self._request("/object-properties" + urllib.parse.quote(path, safe="/"),
                      "PUT", values, allow_empty=True)

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        allowed = {(RIGS, "loadRigConfirm"), (RIGS, "saveRig"), (RIGS, "saveRigAs"),
                   ("/Evil/Engine/Patch/Chain", "setModuleTypeInternal")}
        if (path, method) not in allowed:
            raise UnsafeMethodError("Méthode HeadRush non autorisée en écriture.")
        if (path, method) != (RIGS, "loadRigConfirm"):
            self._check_remaining_slots()
        self._effect()
        result = self._request("/object-method" + urllib.parse.quote(path, safe="/") + "/" + method,
                               "POST", {"arguments": arguments})
        if not isinstance(result, dict) or "methodReturnValue" not in result:
            raise DeviceProtocolError("Résultat HeadRush incomplet.")
        return result["methodReturnValue"]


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
        roots = tuple(key for key, (root, _, _) in OBSERVED_ROOTS.items()
                      if any(path.startswith(root + "/") for path in paths))
        if not roots:
            raise WorkerError("Ressource absente des bibliothèques HeadRush observées.")
        limits = FileInventoryLimits(max_requests=128, max_depth=3, max_seconds=60)
        transport = CoreFileInventoryTransport(host, limits=limits)
        ir_meta = transport.meta("/Evil/Engine/Patch/IR") if "ir" in roots else None
        return collect_file_inventory(transport,
            expected_device=DeviceIdentity(str(state["appVersion"]), str(state["deviceName"]), str(state["product"])),
            root_ids=roots, ir_metadata=ir_meta, limits=limits)

    @staticmethod
    def _public_plan(plan: Plan) -> dict[str, Any]:
        return {"applicable": plan.is_applicable, "rigName": plan.rig_name,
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
    def _store(path: Path) -> AtomicBindingStore:
        if path.exists() and path.stat().st_size > 4 * 1024 * 1024:
            raise WorkerError("Table des rigs HeadRush trop volumineuse.")
        store = BindingStore.load(path)
        return AtomicBindingStore(store.path, store.entries)

    def dispatch(self, request: dict[str, Any]) -> dict[str, Any]:
        action = request.get("action")
        if action == "ping":
            return {"ok": True, "protocolVersion": 1, "appVersion": self.catalog.app_version}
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
                return state
            except Exception as exc:
                return {"reachable": False, "host": host, "writeEnabled": request["allowWrite"],
                        "loadedDirty": None, "saveDialogOpen": None, "uncertainWrite": marker.exists(),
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
        inventory = self._inventory(host, document, state)
        plan = build_plan(document, self.catalog, file_inventory=inventory)
        if not plan.is_applicable:
            raise WorkerError("Plan HeadRush refusé : " + " · ".join(plan.errors))
        fresh = self._state(client, host, request["allowWrite"], plan)
        self._safe_state(fresh)
        if self._identity(fresh) != self._identity(state):
            raise WorkerError("HeadRush modifié pendant l’aperçu. Recommencer.")
        store = self._store(store_path)
        known = store.get("RigStudioApp", request["rigId"])
        known_hash = digest(known.to_json() if known else None)
        if known:
            rigs = client.properties(RIGS)
            pairs = dict(zip(rigs.get("AllRigIds") or [], rigs.get("AllRigNames") or []))
            if known.rig_id not in pairs or not str(pairs[known.rig_id]).startswith("#FW - "):
                raise WorkerError("Rig précédemment créé absent ou renommé hors espace RigStudio. Vérifier la cible.")
            if pairs[known.rig_id] != plan.rig_name:
                raise WorkerError("Le nom du rig physique diffère. Le noyau HeadRush actuel ne renomme pas les rigs existants : "
                                  "conserver son nom ou dupliquer le rig dans RigStudioApp avant l’envoi.")
        elif fresh["sandboxPresent"] is not True:
            raise WorkerError("Créer d’abord un rig vide nommé #FW - SCRATCH sur le HeadRush.")
        if action == "preview":
            preview_id = str(uuid.uuid4())
            if len(self.pending) >= 32:
                self.pending.pop(next(iter(self.pending)))
            self.pending[preview_id] = Preview(self.clock() + PREVIEW_SECONDS, context, fingerprint,
                self._identity(fresh), plan_token(plan), known_hash)
            preview = {**self._public_plan(plan), "host": host, "device": fresh,
                       "mode": "update" if known else "create", "writeEnabled": request["allowWrite"],
                       "knownRigId": known.rig_id if known else None}
            return {"previewId": preview_id,
                    "expiresAt": datetime.fromtimestamp(time.time() + PREVIEW_SECONDS, UTC).isoformat(),
                    "preview": preview}
        assert record is not None
        if (record.device != self._identity(fresh) or record.token != plan_token(plan)
                or record.known_hash != known_hash):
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
            marker = {"schemaVersion": 1, "host": host, "device": record.device,
                      "rigId": request["rigId"], "planHash": record.token,
                      "startedAt": datetime.now(UTC).isoformat(), "state": "uncertain"}
            writer = self.write_factory(host, lambda: atomic_json(uncertain, marker))
            writer.planned_slots = {placement.slot for placement in plan.placements}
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
                    raise WorkerError("Relecture ou sauvegarde finale non confirmée.")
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
                    raise WorkerError("Résultat d’écriture HeadRush non confirmé. Ne pas relancer : vérifier l’appareil. " + str(exc)) from exc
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
