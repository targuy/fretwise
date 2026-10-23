"""Bounded filename inventory for the observed Core FileAccess.ls contract.

Research architecture §5 requires names, contents and qualification to remain
separate. This reader never opens an editor selector, loads a block, downloads
a resource or changes the frozen CoreClient allow-list. Listed files remain
content-unknown; the browser bundle is evidence of intended listing semantics,
not a general guarantee about the device implementation.
"""

from __future__ import annotations

import json
import math
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from copy import deepcopy
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from typing import Protocol, cast

from fretwise.devices.headrush_core.client import DeviceIdentity
from fretwise.parser.base import FretwiseError
from fretwise.rig_research.history import content_hash

SCHEMA_VERSION = "headrush.file-inventory.v1"
OBSERVED_FIRMWARE = "5.2.0.2a405ee"
OBSERVED_PRODUCT = "HV01"
FILE_ACCESS = "/Evil/API/FileAccess"
IR_OBJECT = "/Evil/Engine/Patch/IR"
GUI_OBJECT = "/Evil/Gui"
RIGS_OBJECT = "/Evil/API/Rigs"
EDITOR_SHA256 = "b15c551f19e30684eea4968a7e8b91045f535f61cea494628e48702285d5e8f8"
FILE_ACCESS_METADATA: dict[str, object] = {
    "properties": None,
    "type": "object",
    "x-methods": {
        "ls": {
            "argumentsMeta": [{"type": "string"}, {"type": "integer"}],
            "resultMeta": {"items": {"type": "string"}, "type": "array"},
        },
    },
}
# Paths and filter numbers are observed, not inferred from file extensions.
# Offsets are Unicode character offsets in the pinned editor bundle.
OBSERVED_ROOTS: dict[str, tuple[str, int, int | None]] = {
    "nam_user": ("Neural Amp Modeler/User", 9, 986498),
    "nam_tone3000": ("Neural Amp Modeler/Tone 3000", 9, 1010547),
    "clone_user": ("Amp Clones/User", 10, 986498),
    "clone_cloud": ("Amp Clones/HeadRush Cloud", 10, 967267),
    "superclone_cloud": ("SuperClones/HeadRush Cloud", 10, 967267),
    "ir": ("Impulse Responses", 2, None),
}


class FileInventoryError(FretwiseError):
    """Refuse an ambiguous, changed or over-budget listing without retrying."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.partial: dict[str, object] | None = None


@dataclass(frozen=True)
class FileInventoryLimits:
    """Bound one session; depth zero lists only the selected roots."""

    max_requests: int = 32
    max_entries: int = 4096
    max_depth: int = 0
    max_response_bytes: int = 1_048_576
    max_path_chars: int = 1024
    max_seconds: int = 60

    def __post_init__(self) -> None:
        caps = {
            "max_requests": (1, 128), "max_entries": (1, 16384),
            "max_depth": (0, 3), "max_response_bytes": (1, 1_048_576),
            "max_path_chars": (32, 1024), "max_seconds": (1, 120),
        }
        for name, (low, high) in caps.items():
            value = getattr(self, name)
            if type(value) is not int or not low <= value <= high:
                raise FileInventoryError(f"{name} : entier dans [{low}, {high}] requis")


class FileInventoryTransport(Protocol):
    """Only metadata, identity properties and the fixed listing operation."""

    @property
    def source(self) -> str:
        """Return hardware or fixture; neither grants a qualification."""

    def meta(self, path: str) -> object:
        """Read one allowed object schema."""

    def properties(self, path: str) -> object:
        """Read one allowed identity object."""

    def list_names(self, path: str, file_type: int) -> object:
        """List child names, without selecting or reading their contents."""


def _mapping(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict) or any(not isinstance(key, str) for key in value):
        raise FileInventoryError(f"{label} : objet JSON attendu")
    return cast(dict[str, object], value)


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise FileInventoryError("Clé JSON répétée")
        result[key] = value
    return result


def _ir_metadata(value: object) -> dict[str, object]:
    result = _mapping(value, "IR meta")
    properties = _mapping(result.get("properties"), "IR meta.properties")
    for key in ("IR", "IR2"):
        param = _mapping(properties.get(key), f"IR meta.{key}")
        options = _mapping(param.get("x-options"), f"IR meta.{key}.x-options")
        if (param.get("type") != "string" or type(options.get("fileType")) is not int
                or options.get("fileType") != 2
                or options.get("startPath") != "Impulse Responses"):
            raise FileInventoryError("Racine IR ou filtre non conforme à la métadonnée observée")
    content_hash(result)
    return result


def _name(value: object, label: str) -> str:
    if (not isinstance(value, str) or not value or value != value.strip()
            or len(value) > 255 or value in {".", ".."}
            or any(char in value for char in "/\\:%")
            or any(ord(char) < 32 or ord(char) == 127 for char in value)):
        raise FileInventoryError(f"{label} : nom enfant simple requis")
    return value


def _path(path: str, file_type: int, limits: FileInventoryLimits) -> None:
    if (not isinstance(path, str) or len(path) > limits.max_path_chars
            or type(file_type) is not int):
        raise FileInventoryError("Chemin ou filtre invalide")
    for root, kind, _ in OBSERVED_ROOTS.values():
        if path == root or path.startswith(root + "/"):
            children = path[len(root) + 1:].split("/") if path != root else []
            if file_type not in (0, kind) or len(children) > limits.max_depth:
                raise FileInventoryError("Filtre ou profondeur hors portée observée")
            for child in children:
                _name(child, "path")
            return
    raise FileInventoryError("Racine absente du contrat observé")


def _names(value: object, path: str, limits: FileInventoryLimits) -> list[str]:
    if not isinstance(value, list) or len(value) > limits.max_entries:
        raise FileInventoryError("Liste de noms absente ou trop grande")
    names = [_name(item, "ls") for item in value]
    if len(names) != len(set(names)):
        raise FileInventoryError("Noms dupliqués dans la même liste")
    if any(len(path) + 1 + len(name) > limits.max_path_chars for name in names):
        raise FileInventoryError("Chemin enfant trop long")
    return names


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self, req: urllib.request.Request, fp: object, code: int, msg: str,
        headers: object, newurl: str,
    ) -> None:
        raise FileInventoryError("Redirection HTTP refusée")


class CoreFileInventoryTransport:
    """One bounded HTTP session; construction performs no I/O.

    There is no generic RPC or setter. Each ls requires a previously verified
    live FileAccess schema on this same origin; IR also requires live IR meta.
    Redirects, proxies, retries and file downloads are absent. The total time
    budget is checked around each response; socket timeout bounds stalled reads,
    not an absolute cancellation deadline for a slow streaming response.
    """

    def __init__(
        self, host: str, *, limits: FileInventoryLimits = FileInventoryLimits(),
        timeout: float = 5.0,
    ) -> None:
        if (not isinstance(host, str) or not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]+", host)
                or type(timeout) not in {int, float} or not math.isfinite(timeout)
                or not 0 < timeout <= 10 or not isinstance(limits, FileInventoryLimits)):
            raise FileInventoryError("Hôte explicite et timeout dans ]0, 10] requis")
        try:
            parsed = urllib.parse.urlsplit(f"http://{host}")
            if not parsed.hostname or parsed.port == 0:
                raise ValueError("hôte vide ou port nul")
        except ValueError as exc:
            raise FileInventoryError("Hôte ou port invalide") from exc
        self._base_url = f"http://{host}/api/v1"
        self._limits, self._timeout = limits, float(timeout)
        self._requests = 0
        self._started: float | None = None
        self._failed = False
        self._file_meta_valid = False
        self._ir_meta_valid = False

    @property
    def source(self) -> str:
        """Identify this adapter as an actual HTTP reader, without qualification."""
        return "hardware"

    def _request(self, endpoint: str, arguments: list[object] | None = None) -> object:
        if self._failed or self._requests >= self._limits.max_requests:
            raise FileInventoryError("Session arrêtée ou budget de requêtes épuisé")
        now = time.monotonic()
        if self._started is None:
            self._started = now
        remaining = self._limits.max_seconds - (now - self._started)
        if remaining <= 0:
            self._failed = True
            raise FileInventoryError("Budget de durée épuisé")
        self._requests += 1
        body = None if arguments is None else json.dumps({"arguments": arguments}).encode()
        request = urllib.request.Request(
            self._base_url + endpoint, data=body,
            headers={"Content-Type": "application/json"},
            method="GET" if arguments is None else "POST",
        )
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
            with opener.open(request, timeout=min(self._timeout, remaining)) as response:
                if response.status != 200:
                    raise FileInventoryError("Réponse HTTP autre que 200")
                raw = response.read(self._limits.max_response_bytes + 1)
            if len(raw) > self._limits.max_response_bytes:
                raise FileInventoryError("Réponse HTTP trop grande")
            if time.monotonic() - self._started > self._limits.max_seconds:
                raise FileInventoryError("Réponse hors budget de durée")
            result: object = json.loads(raw, object_pairs_hook=_unique_object)
            content_hash(result)
            return result
        except BaseException as exc:
            self._failed = True
            if not isinstance(exc, Exception):
                raise
            raise FileInventoryError(f"Lecture HTTP interrompue : {exc}") from exc

    def meta(self, path: str) -> object:
        """GET only FileAccess or IR metadata, validating before any ls."""
        if path not in {FILE_ACCESS, IR_OBJECT}:
            raise FileInventoryError("Objet meta hors portée")
        result = self._request("/object-meta" + path)
        if path == FILE_ACCESS:
            self._file_meta_valid = result == FILE_ACCESS_METADATA
            if not self._file_meta_valid:
                self._failed = True
                raise FileInventoryError("Contrat FileAccess modifié")
        else:
            try:
                _ir_metadata(result)
            except FileInventoryError:
                self._failed = True
                raise
            self._ir_meta_valid = True
        return result

    def properties(self, path: str) -> object:
        """GET only the two identity/property objects needed for guards."""
        if path not in {GUI_OBJECT, RIGS_OBJECT}:
            raise FileInventoryError("Objet properties hors portée")
        return self._request("/object-properties" + path)

    def list_names(self, path: str, file_type: int) -> object:
        """POST only FileAccess.ls after metadata verification, never selection."""
        _path(path, file_type, self._limits)
        if not self._file_meta_valid or (path.startswith("Impulse Responses")
                                        and not self._ir_meta_valid):
            raise FileInventoryError("Métadonnée fraîche requise avant ls")
        try:
            result = _mapping(self._request(
                "/object-method" + FILE_ACCESS + "/ls", [path, file_type],
            ), "ls response")
            if set(result) != {"methodReturnValue"}:
                raise FileInventoryError("Enveloppe ls inattendue")
            return _names(result["methodReturnValue"], path, self._limits)
        except FileInventoryError:
            self._failed = True
            raise


def collect_file_inventory(
    transport: FileInventoryTransport, *, expected_device: DeviceIdentity,
    root_ids: tuple[str, ...] = ("nam_user", "nam_tone3000", "clone_user",
                                 "clone_cloud", "superclone_cloud"),
    ir_metadata: dict[str, object] | None = None,
    limits: FileInventoryLimits = FileInventoryLimits(),
    allow_empty_loaded: bool = False,
) -> dict[str, object]:
    """Collect child names into a traceable local-cache document, without writes.

    Identity and loaded GUID/name are compared before/after; this does not prove
    full rig-state stability or atomic filesystem contents. IR requires the
    supplied archival metadata to match both live metadata reads exactly.
    On failure the exception carries a partial, explicitly incomplete document.
    The opt-in empty selection is only the exact pair ("", "") with dirty=False
    on both reads. The caller must separately guard the save dialog and writes.
    """
    if (not isinstance(root_ids, tuple) or not 1 <= len(root_ids) <= 6
            or any(not isinstance(root, str) or root not in OBSERVED_ROOTS for root in root_ids)
            or len(set(root_ids)) != len(root_ids)):
        raise FileInventoryError("Racines observées distinctes requises")
    if (not isinstance(expected_device, DeviceIdentity)
            or not isinstance(limits, FileInventoryLimits)
            or type(allow_empty_loaded) is not bool):
        raise FileInventoryError("Identité et limites typées requises")
    if any(not isinstance(value, str) or not value.strip()
           for value in asdict(expected_device).values()):
        raise FileInventoryError("Identité attendue complète requise")
    if (expected_device.app_version != OBSERVED_FIRMWARE
            or expected_device.product != OBSERVED_PRODUCT):
        raise FileInventoryError("Firmware ou produit hors contrat de l'éditeur observé")
    ir_pin = deepcopy(_ir_metadata(ir_metadata)) if "ir" in root_ids else None
    if ir_metadata is not None and ir_pin is None:
        raise FileInventoryError("Métadonnée IR fournie sans racine IR")
    source = transport.source
    if source not in {"hardware", "fixture"}:
        raise FileInventoryError("Origine transport inconnue")
    observations: list[dict[str, object]] = []
    entries: list[dict[str, object]] = []
    unvisited: list[str] = []
    started = time.monotonic()
    document: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION, "status": "incomplete", "source": source,
        "capturedAt": datetime.now(UTC).isoformat(), "device": asdict(expected_device),
        "roots": [{"id": root, "path": OBSERVED_ROOTS[root][0],
                   "fileType": OBSERVED_ROOTS[root][1],
                   "editorOffset": OBSERVED_ROOTS[root][2]} for root in root_ids],
        "limits": asdict(limits), "observations": observations, "entries": entries,
        "unvisitedDirectories": unvisited, "scopeComplete": False,
        "libraryComplete": False, "contentKnown": False, "nativeReady": False,
        "persistenceQualified": False, "performanceQualified": False,
        "editorSha256": EDITOR_SHA256,
        "irMetadataHash": content_hash(ir_pin) if ir_pin is not None else None,
        "limitations": [
            "Names only; no bytes, content hash, calibration, quality or resource cost observed.",
            "File/directory classification follows the requested filter; no filesystem stat read.",
            "Identity and loaded rig guard only; no full-state or atomic-filesystem proof.",
            "Unselected roots and directories beyond the requested depth remain unknown.",
        ],
    }

    def read(kind: str, path: str, file_type: int | None = None) -> object:
        if (len(observations) >= limits.max_requests
                or time.monotonic() - started >= limits.max_seconds):
            raise FileInventoryError("Budget de collecte épuisé")
        record: dict[str, object] = {"kind": kind, "path": path, "fileType": file_type,
                                    "status": "attempted"}
        observations.append(record)
        if kind == "meta":
            result = transport.meta(path)
        elif kind == "properties":
            result = transport.properties(path)
        else:
            assert file_type is not None
            _path(path, file_type, limits)
            result = transport.list_names(path, file_type)
        if len(json.dumps(result, ensure_ascii=False).encode()) > limits.max_response_bytes:
            raise FileInventoryError("Objet retourné trop grand")
        record.update({"status": "read", "value": deepcopy(result), "hash": content_hash(result)})
        if time.monotonic() - started > limits.max_seconds:
            raise FileInventoryError("Lecture hors budget de durée")
        return result

    def metadata() -> None:
        if read("meta", FILE_ACCESS) != FILE_ACCESS_METADATA:
            raise FileInventoryError("Contrat FileAccess modifié")
        if ir_pin is not None and content_hash(read("meta", IR_OBJECT)) != content_hash(ir_pin):
            raise FileInventoryError("Métadonnée IR différente de la preuve locale")

    def identity() -> dict[str, object]:
        gui = _mapping(read("properties", GUI_OBJECT), "Gui")
        rigs = _mapping(read("properties", RIGS_OBJECT), "Rigs")
        actual = {"app_version": gui.get("AppVersion"), "device_name": gui.get("DeviceName"),
                  "product": rigs.get("product")}
        if actual != asdict(expected_device):
            raise FileInventoryError("Identité appareil différente de la cible")
        loaded = {"id": rigs.get("loadedID"), "name": rigs.get("loadedName")}
        if allow_empty_loaded and loaded == {"id": "", "name": ""}:
            if rigs.get("dirty") is not False:
                raise FileInventoryError("Sélection vide : état propre du Core inconnu ou modifié")
            return loaded
        if any(not isinstance(value, str) or not value.strip() for value in loaded.values()):
            raise FileInventoryError("Identité du rig chargé absente")
        return loaded

    try:
        before = identity()
        metadata()
        queue = deque((root, OBSERVED_ROOTS[root][0], 0) for root in root_ids)
        while queue:
            root_id, path, depth = queue.popleft()
            file_type = OBSERVED_ROOTS[root_id][1]
            folders = _names(read("ls", path, 0), path, limits)
            files = _names(read("ls", path, file_type), path, limits)
            if set(folders).intersection(files):
                raise FileInventoryError("Même nom retourné comme dossier et fichier")
            if len(entries) + len(folders) + len(files) > limits.max_entries:
                raise FileInventoryError("Budget global d'entrées épuisé")
            for names, is_folder in ((folders, True), (files, False)):
                for name in names:
                    child = f"{path}/{name}"
                    entries.append({"rootId": root_id, "path": child, "name": name,
                                    "kind": "directory" if is_folder else "file",
                                    "fileType": 0 if is_folder else file_type,
                                    "content": None, "contentHash": None,
                                    "metadata": None})
                    if is_folder:
                        if depth < limits.max_depth:
                            queue.append((root_id, child, depth + 1))
                        else:
                            unvisited.append(child)
        metadata()
        after = identity()
        if before != after:
            raise FileInventoryError("Rig chargé changé pendant la collecte")
        document.update({"status": "complete", "scopeComplete": True, "loadedRig": before,
                         "completedAt": datetime.now(UTC).isoformat()})
        document["inventoryHash"] = content_hash(document)
        return document
    except Exception as exc:
        error = exc if isinstance(exc, FileInventoryError) else FileInventoryError(str(exc))
        document["failure"] = str(error)
        error.partial = deepcopy(document)
        if error is exc:
            raise
        raise error from exc
