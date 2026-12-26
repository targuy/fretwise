"""One reviewed existing-rig audition: load, durable pause, conditional exact return.

No candidate reconstruction, parameter write, footswitch gesture, save or discard
is available. A JSON backup documents RAM; it is not a native backup or proof
that the source is saved. An uncertain operation never permits replay/rollback.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
import uuid
from collections.abc import Callable
from copy import deepcopy
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol, cast

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research.dossier import decode_document, read_bounded, write_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import CoreLoadOnlyTransport, _guid, _safe
from fretwise.rig_research.scene_qualification import (
    MAX_BYTES,
    SceneTrialRefused,
    _d,
    _event,
    _hash,
    _lock,
    _persist,
    _pin,
    _seal,
    _stable,
    _state,
    _text,
)

PLAN_SCHEMA = "headrush.existing-rig-trial.plan.v1"
JOURNAL_SCHEMA = "headrush.existing-rig-trial.journal.v1"
BUDGETS = {
    "loads": 2,
    "reads": 28,
    "settleReads": 12,
    "settleSeconds": 8,
    "readRequests": 1000,
    "requestTimeoutSeconds": 4,
    "phaseSeconds": 120,
    "puts": 0,
    "save": 0,
    "discard": 0,
    "gestures": 0,
    "compensation": 0,
}
COMPARISON = {
    "ignoredSnapshotFields": ["capturedAt", "cpuPercent"],
    "target": "observe_complete_after_load",
    "return": "exact_source_backup",
    "settling": "valid_complete_source_or_target_only",
}
SETTLE_INTERVAL_SECONDS = 0.25
_RIGS = "/Evil/API/Rigs"
_METHOD = "loadRigConfirm"
logger = logging.getLogger(__name__)


class ExistingRigTrialTransport(Protocol):
    """The only two capabilities used by an audition."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Return a complete load observation, or fail without retry."""

    def load_rig(self, rig_id: str) -> None:
        """Load one exact GUID once; refuse any acknowledgement other than true."""


class _Writer(Protocol):
    host: str
    base_url: str
    timeout: float

    def invoke(self, path: str, method: str, arguments: list[object]) -> object: ...


@dataclass(frozen=True)
class ExistingRigTrialAuthorization:
    """One explicit agreement covers loading and the conditional return."""

    review_hash: str
    scope: str
    two_loads_confirmed: bool
    source_saved_confirmed: bool
    operator: str


@dataclass(frozen=True)
class ExistingRigListeningReport:
    """Operator's listening account, distinct from authorization and measurements."""

    listening_completed: bool
    device_unchanged: bool
    notes: str


@dataclass
class _Trial:
    plan: dict[str, object]
    source: dict[str, object]
    pins: dict[Path, str]
    anchor: Path


def _software_paths() -> list[Path]:
    directory = Path(__file__).parent
    return [
        directory / name
        for name in (
            "existing_rig_trial.py",
            "scene_qualification.py",
            "qualification.py",
            "dossier.py",
            "history.py",
            "resources.py",
        )
    ] + [
        directory.parent / "devices" / "headrush_core" / name
        for name in ("client.py", "snapshot.py")
    ]


def software_hashes() -> dict[str, str]:
    """Identify the code used for this review, including frozen read/validation helpers."""
    return {
        path.name: hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest()
        for path in _software_paths()
    }


def _file_pin(path: Path) -> dict[str, object]:
    _safe(path)
    raw = read_bounded(path, MAX_BYTES)
    return {
        "path": str(path.resolve()),
        "fileSha256": hashlib.sha256(raw).hexdigest(),
        "documentSha256": _hash(decode_document(raw)),
    }


def _identity(state: dict[str, object]) -> dict[str, object]:
    rig = _d(_d(state["snapshot"])["rig"])
    return {key: rig[key] for key in ("id", "name")}


def _operations(source: dict[str, object], target: dict[str, object]) -> list[dict[str, object]]:
    return [
        {"path": _RIGS, "method": _METHOD, "arguments": [rig["id"], ""]} for rig in (target, source)
    ]


def _ready(state: dict[str, object]) -> None:
    if state["dirty"] is not False or state["dialogOpen"] is not False:
        raise SceneTrialRefused("Rig modifié ou dialogue ouvert : aucun chargement")


def _date(value: object) -> datetime:
    date = datetime.fromisoformat(_text(value))
    if date.tzinfo is None or date.utcoffset() is None:
        raise SceneTrialRefused("Horodatage avec fuseau requis")
    return date


def _compile(value: object) -> _Trial:
    plan = object_fields(
        value,
        "schemaVersion mode baseline metadata source target software "
        "operations budgets comparison reviewHash",
        "trial",
    )
    if (
        plan["schemaVersion"] != PLAN_SCHEMA
        or plan["mode"] not in ("hardware", "fixture")
        or plan["reviewHash"] != _seal(plan, "reviewHash")
    ):
        raise SceneTrialRefused("Plan d'audition exact requis")
    software = software_hashes()
    for key, expected in (("software", software), ("budgets", BUDGETS), ("comparison", COMPARISON)):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} différent")
    pins = {path.resolve(): software[path.name] for path in _software_paths()}
    raw_baseline = plan["baseline"]
    if not isinstance(raw_baseline, list) or len(raw_baseline) != 2:
        raise SceneTrialRefused("Deux sauvegardes complètes requises")
    paths = [Path(_text(_d(pin)["path"])) for pin in raw_baseline]
    if paths[0].resolve() == paths[1].resolve() or paths[0].parent != paths[1].parent:
        raise SceneTrialRefused("Deux fichiers distincts dans le même dossier requis")
    first, second = [_state(_pin(pin, pins)) for pin in raw_baseline]
    dates = [_date(_d(item["snapshot"])["capturedAt"]) for item in (first, second)]
    if _stable(first) != _stable(second) or dates[0] >= dates[1]:
        raise SceneTrialRefused("Deux captures stables et chronologiques requises")
    _ready(first)
    for key in ("source", "target"):
        rig = object_fields(plan[key], "id name", key)
        _guid(rig["id"], key + ".id")
        _text(rig["name"])
        if rig not in cast(list[object], first["library"]):
            raise SceneTrialRefused(f"{key} absent de la bibliothèque revue")
    source, target = _d(plan["source"]), _d(plan["target"])
    if (
        _identity(first) != source
        or source["id"] == target["id"]
        or source["name"] == target["name"]
    ):
        raise SceneTrialRefused("Source chargée et cible distinctes requises")
    if _hash(plan["operations"]) != _hash(_operations(source, target)):
        raise SceneTrialRefused("Seuls deux chargements exacts sont permis")
    metadata = object_fields(plan["metadata"], "device rigs", "metadata")
    if _hash(metadata["device"]) != _hash(_d(first["snapshot"])["device"]):
        raise SceneTrialRefused("Métadonnées d'un autre appareil/firmware")
    methods = _d(_d(_pin(metadata["rigs"], pins)).get("x-methods"))
    method = _d(methods.get(_METHOD))
    if (
        _hash(method.get("argumentsMeta")) != _hash([{"type": "string"}, {"type": "string"}])
        or _d(method.get("resultMeta")).get("type") != "boolean"
    ):
        raise SceneTrialRefused("Contrat loadRigConfirm(string,string)->boolean non établi")
    compiled = _Trial(deepcopy(plan), first, pins, paths[0].parent.resolve())
    _pins(compiled)
    return compiled


def prepare_existing_rig_trial(
    baseline: tuple[Path, Path],
    *,
    target: dict[str, object],
    rigs_metadata: Path,
    mode: str = "hardware",
) -> dict[str, object]:
    """Prepare a complete local review; no file is written and no device is contacted."""
    descriptors = [_file_pin(path) for path in baseline]
    source = _state(decode_document(read_bounded(baseline[0], MAX_BYTES)))
    plan: dict[str, object] = {
        "schemaVersion": PLAN_SCHEMA,
        "mode": mode,
        "baseline": descriptors,
        "source": _identity(source),
        "target": deepcopy(target),
        "metadata": {"device": _d(source["snapshot"])["device"], "rigs": _file_pin(rigs_metadata)},
        "software": software_hashes(),
        "operations": _operations(_identity(source), target),
        "budgets": dict(BUDGETS),
        "comparison": deepcopy(COMPARISON),
    }
    plan["reviewHash"] = _seal(plan, "reviewHash")
    return _compile(plan).plan


def validate_existing_rig_trial_plan(value: object) -> list[str]:
    """Validate exact local evidence without reserving or invoking the trial."""
    try:
        _compile(value)
    except (ValueError, OSError, KeyError, TypeError, UnicodeError) as exc:
        return [str(exc)]
    return []


def _pins(compiled: _Trial) -> None:
    for path, digest in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve, plan ou logiciel modifié")


class CoreExistingRigTrialTransport:
    """Bound an injected reader and writer to this ordered pair of GUIDs.

    Construction performs local validation only. GET counters/deadlines are
    installed by the journal runner before any read. The 8-second settling limit
    is checked before each request; a blocking request can overrun it by its
    configured timeout (at most four seconds), then the observation is refused.
    """

    mode = "hardware"

    def __init__(self, reader: CoreClient, writer: _Writer, plan: dict[str, object]) -> None:
        """Construct no client, invoke nothing, and reject an unbounded read timeout."""
        compiled = _compile(plan)
        if (
            plan["mode"] != self.mode
            or not isinstance(reader, CoreClient)
            or type(reader.timeout) not in (int, float)
            or not 0 < reader.timeout <= 4
            or type(writer.timeout) not in (int, float)
            or not 0 < writer.timeout <= 4
            or reader.timeout != writer.timeout
            or reader.host != writer.host
            or reader.base_url != writer.base_url
        ):
            raise SceneTrialRefused(
                "Lecteur/writer même hôte, timeouts <=4s et plan hardware requis"
            )
        self._reader, self._writer = reader, writer
        self._connection = (reader.host, reader.base_url, reader.timeout, writer.timeout)
        self._guids = [str(_d(plan[key])["id"]) for key in ("target", "source")]
        self._issued = 0
        self._before_request: Callable[[str], None] | None = None
        self._failed = False
        self._pins = compiled

    def _bind(self, callback: Callable[[str], None], issued: int) -> None:
        if self._issued not in (0, issued) or self._failed:
            raise SceneTrialRefused("Transport déjà consommé ou incertain")
        self._issued, self._before_request = issued, callback

    def _properties(self, path: str) -> dict[str, object]:
        if self._failed or self._before_request is None:
            raise SceneTrialRefused("Transport sans journal actif ou arrêté")
        try:
            self._connection_guard()
            self._before_request(path)
            return cast(dict[str, object], self._reader.properties(path))
        except BaseException:
            self._failed = True
            raise

    def _connection_guard(self) -> None:
        host, base_url, read_timeout, write_timeout = self._connection
        if (
            self._reader.host != host
            or self._writer.host != host
            or self._reader.base_url != base_url
            or self._writer.base_url != base_url
            or self._reader.timeout != read_timeout
            or self._writer.timeout != write_timeout
        ):
            raise SceneTrialRefused("Hôte ou timeout du transport modifié")

    def read_state(self) -> dict[str, object]:
        """Reuse the complete getter, retaining errors swallowed by legacy block capture."""

        # The getter uses only self.client.properties; this private view supplies
        # no write method. The cast changes typing, not runtime capabilities.
        class ClientView:
            properties = self._properties

        class View:
            client = ClientView()

        result = CoreLoadOnlyTransport.read_state(cast(CoreLoadOnlyTransport, View()))
        if self._failed:
            raise SceneTrialRefused("Lecture de bloc incertaine, aucun GET supplémentaire")
        return result

    def load_rig(self, rig_id: str) -> None:
        """Consume the next reviewed load before invocation; an uncertain ACK is terminal."""
        if (
            self._before_request is None
            or self._failed
            or self._issued >= 2
            or rig_id != self._guids[self._issued]
        ):
            raise SceneTrialRefused("Chargement hors ordre/périmètre ou déjà consommé")
        _pins(self._pins)
        self._connection_guard()
        self._issued += 1
        try:
            if self._writer.invoke(_RIGS, _METHOD, [rig_id, ""]) is not True:
                raise SceneTrialRefused("Acquittement loadRigConfirm différent de true")
        except BaseException:
            self._failed = True
            raise


def _consent(value: object, plan: dict[str, object]) -> dict[str, object]:
    consent = object_fields(
        value,
        "review_hash scope two_loads_confirmed source_saved_confirmed operator",
        "authorization",
    )
    if (
        consent["review_hash"] != plan["reviewHash"]
        or consent["scope"] != "existing_rig_audition"
        or consent["two_loads_confirmed"] is not True
        or consent["source_saved_confirmed"] is not True
    ):
        raise SceneTrialRefused("Accord exact deux chargements et source sauvegardée requis")
    _text(consent["operator"])
    return consent


def _report(value: object) -> dict[str, object]:
    report = object_fields(value, "listening_completed device_unchanged notes", "humanReport")
    if report["listening_completed"] is not True or report["device_unchanged"] is not True:
        raise SceneTrialRefused("Fin d'écoute et absence de modification non confirmées")
    if not isinstance(report["notes"], str) or len(report["notes"]) > 4000:
        raise SceneTrialRefused("Compte rendu libre borné requis")
    return report


def _same_environment(actual: dict[str, object], compiled: _Trial) -> None:
    _ready(actual)
    for key in ("catalogHash", "library"):
        if _hash(actual[key]) != _hash(compiled.source[key]):
            raise SceneTrialRefused("Catalogue ou bibliothèque modifiés")
    if _hash(_d(actual["snapshot"])["device"]) != _hash(_d(compiled.source["snapshot"])["device"]):
        raise SceneTrialRefused("Appareil/firmware différent")
    if _identity(actual) not in [compiled.plan["source"], compiled.plan["target"]]:
        raise SceneTrialRefused("Rig tiers : arrêt sans retour automatique")


@dataclass
class _Run:
    path: Path
    record: dict[str, object]
    compiled: _Trial
    transport: ExistingRigTrialTransport
    deadline: float
    settle_deadline: float | None = None

    def check(self) -> None:
        _pins(self.compiled)
        if time.monotonic() > self.deadline:
            raise SceneTrialRefused("Durée maximale de phase dépassée")
        if self.settle_deadline is not None and time.monotonic() > self.settle_deadline:
            raise SceneTrialRefused("Délai de stabilisation dépassé")

    def request(self, path: str) -> None:
        self.check()
        count = cast(int, self.record["readRequests"])
        if count >= BUDGETS["readRequests"]:
            raise SceneTrialRefused("Budget GET épuisé")
        self.record["readRequests"] = count + 1
        _event(self.record, "get_attempt", {"number": count + 1, "path": path})
        _persist(self.path, self.record)

    def capture(self, phase: str) -> dict[str, object]:
        self.check()
        count = cast(int, self.record["reads"])
        if count >= BUDGETS["reads"]:
            raise SceneTrialRefused("Budget captures épuisé")
        self.record["reads"] = count + 1
        _event(self.record, "read_attempt", phase)
        _persist(self.path, self.record)
        raw = self.transport.read_state()
        path = self.path.parent / f"capture-{count:02d}.json"
        _safe(path)
        if path.exists():
            raise SceneTrialRefused("Capture déjà présente : aucun rejeu")
        write_document(path, raw)
        _event(self.record, "capture", {"phase": phase, "file": path.name, "hash": _hash(raw)})
        _persist(self.path, self.record)
        payload = read_bounded(path, MAX_BYTES)
        if _hash(decode_document(payload)) != _hash(raw):
            raise SceneTrialRefused("Capture modifiée avant admission de son empreinte")
        self.compiled.pins[path.resolve()] = hashlib.sha256(payload).hexdigest()
        self.check()
        return _state(raw)

    def guard(self, phase: str, expected: dict[str, object]) -> None:
        for _ in range(2):
            actual = self.capture(phase)
            if _stable(actual) != _stable(expected):
                raise SceneTrialRefused("Garde complète différente du rig attendu")
            _same_environment(actual, self.compiled)
        _event(self.record, "observed", {"phase": phase, "stableHash": _stable(expected)})
        _persist(self.path, self.record)

    def load(self, index: int, previous: dict[str, object]) -> dict[str, object]:
        self.check()
        operation = cast(list[dict[str, object]], self.compiled.plan["operations"])[index]
        self.record.update(loads=index + 1, pending=index)
        _event(self.record, "load_attempt", {"index": index, "operation": operation})
        _persist(self.path, self.record)
        self.check()
        self.transport.load_rig(str(cast(list[object], operation["arguments"])[0]))
        _event(self.record, "load_ack", index)
        _persist(self.path, self.record)
        self.settle_deadline = time.monotonic() + BUDGETS["settleSeconds"]
        last: str | None = None
        for attempt in range(BUDGETS["settleReads"]):
            actual = self.capture(f"post:{index}")
            _same_environment(actual, self.compiled)
            expected_id = self.compiled.plan["target" if index == 0 else "source"]
            if _identity(actual) == _identity(previous):
                if _stable(actual) != _stable(previous):
                    raise SceneTrialRefused("Ancien rig modifié pendant publication")
                matches = False
            else:
                matches = _identity(actual) == expected_id
                if index == 1:
                    matches = matches and _stable(actual) == _stable(self.compiled.source)
            digest = _stable(actual)
            if matches and last == digest:
                self.check()
                self.settle_deadline = None
                self.record.update(completed=index + 1, pending=None)
                _event(self.record, "observed", {"phase": f"post:{index}", "stableHash": digest})
                _persist(self.path, self.record)
                return actual
            last = digest if matches else None
            if attempt < BUDGETS["settleReads"] - 1:
                time.sleep(SETTLE_INTERVAL_SECONDS)
        raise SceneTrialRefused("Deux captures finales stables absentes dans 12 lectures / 8s")


def _run(
    path: Path, record: dict[str, object], compiled: _Trial, transport: ExistingRigTrialTransport
) -> _Run:
    if transport.mode != compiled.plan["mode"]:
        raise SceneTrialRefused("Transport différent du mode du plan")
    if transport.mode == "hardware" and not isinstance(transport, CoreExistingRigTrialTransport):
        raise SceneTrialRefused("Adaptateur matériel borné requis")
    run = _Run(path, record, compiled, transport, time.monotonic() + BUDGETS["phaseSeconds"])
    if isinstance(transport, CoreExistingRigTrialTransport):
        transport._bind(run.request, cast(int, record["loads"]))
    return run


def _unknown(path: Path, record: dict[str, object]) -> dict[str, object]:
    record.update(state="unknown", checkpoint=None, sourceReturned=False, failure="not_proven")
    _event(record, "unknown", "not_proven")
    _persist(path, record)
    try:
        logger.exception("Existing rig trial stopped; no retry or automatic return")
    except Exception:
        pass  # The terminal journal takes precedence over a broken logging handler.
    return deepcopy(record)


def start_existing_rig_trial(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: ExistingRigTrialAuthorization,
    transport: ExistingRigTrialTransport,
) -> dict[str, object]:
    """Reserve the entire trial once, load the target, and leave a durable listening pause."""
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw))
    consent = _consent(asdict(authorization), compiled.plan)
    if transport.mode != compiled.plan["mode"]:
        raise SceneTrialRefused("Transport différent du plan")
    digest = hashlib.sha256(raw).hexdigest()
    compiled.pins[plan_path.resolve()] = digest
    directory = (journal_root / str(compiled.plan["reviewHash"])).absolute()
    _safe(directory)
    marker: dict[str, object] = {
        "reviewHash": compiled.plan["reviewHash"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": digest,
        "journalDirectory": str(directory.resolve()),
        "authorization": consent,
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    marker_path = compiled.anchor / ".existing-rig-trial.started.json"
    _safe(marker_path)
    data = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with marker_path.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused("Essai déjà réservé ; copie/rejeu interdits") from None
    compiled.pins[marker_path.resolve()] = hashlib.sha256(data).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        **marker,
        "schemaVersion": JOURNAL_SCHEMA,
        "plan": compiled.plan,
        "mode": compiled.plan["mode"],
        "state": "unknown",
        "events": [],
        "reads": 0,
        "loads": 0,
        "readRequests": 0,
        "completed": 0,
        "pending": None,
        "checkpoint": None,
        "failure": None,
        "sourceReturned": False,
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    with _lock(path):
        _persist(path, record)
        try:
            run = _run(path, record, compiled, transport)
            run.guard("guard:0", compiled.source)
            target = run.load(0, compiled.source)
            run.check()
            checkpoint: dict[str, object] = {
                "reviewHash": record["reviewHash"],
                "targetHash": _stable(target),
                "nonce": uuid.uuid4().hex,
                "sequence": len(cast(list[object], record["events"])),
            }
            checkpoint["token"] = _seal(checkpoint, "token")
            record.update(state="awaiting_listening", checkpoint=checkpoint)
            _event(record, "checkpoint", deepcopy(checkpoint))
            _persist(path, record)
        except BaseException as exc:
            result = _unknown(path, record)
            if not isinstance(exc, Exception):
                raise
            return result
    return deepcopy(record)


def _read(path: Path) -> tuple[dict[str, object], _Trial, dict[str, object]]:
    _safe(path)
    raw_record = read_bounded(path, MAX_BYTES)
    record = object_fields(
        decode_document(raw_record),
        "reviewHash planPath planFileHash journalDirectory authorization reservationHash "
        "schemaVersion plan mode state events reads loads readRequests completed pending "
        "checkpoint "
        "failure sourceReturned nativeReady hardwareQualified persistenceQualified audioQualified "
        "journalHash",
        "journal",
    )
    if (
        record["schemaVersion"] != JOURNAL_SCHEMA
        or record["journalHash"] != _seal(record, "journalHash")
        or any(
            record[key] is not False
            for key in (
                "nativeReady",
                "hardwareQualified",
                "persistenceQualified",
                "audioQualified",
            )
        )
    ):
        raise SceneTrialRefused("Journal altéré ou qualification indue")
    plan_path = Path(_text(record["planPath"]))
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw))
    if (
        hashlib.sha256(raw).hexdigest() != record["planFileHash"]
        or _hash(compiled.plan) != _hash(record["plan"])
        or record["reviewHash"] != compiled.plan["reviewHash"]
        or record["mode"] != compiled.plan["mode"]
    ):
        raise SceneTrialRefused("Journal lié à un autre plan")
    compiled.pins[plan_path.resolve()] = hashlib.sha256(raw).hexdigest()
    _consent(record["authorization"], compiled.plan)
    marker_path = compiled.anchor / ".existing-rig-trial.started.json"
    _safe(marker_path)
    raw = read_bounded(marker_path, MAX_BYTES)
    marker = object_fields(
        decode_document(raw),
        "reviewHash planPath planFileHash journalDirectory authorization reservationHash",
        "reservation",
    )
    if (
        path.name != "journal.json"
        or marker["reservationHash"] != _seal(marker, "reservationHash")
        or marker["journalDirectory"] != str(path.parent.resolve())
        or marker["planPath"] != str(plan_path.resolve())
        or any(_hash(record[key]) != _hash(value) for key, value in marker.items())
    ):
        raise SceneTrialRefused("Journal hors réservation originale")
    compiled.pins[marker_path.resolve()] = hashlib.sha256(raw).hexdigest()
    current = _audit(path, record, compiled)
    _pins(compiled)
    if read_bounded(path, MAX_BYTES) != raw_record:
        raise SceneTrialRefused("Journal modifié pendant audit")
    return record, compiled, current


def _audit(path: Path, record: dict[str, object], compiled: _Trial) -> dict[str, object]:
    events = record["events"]
    if not isinstance(events, list) or len(events) > 1100:
        raise SceneTrialRefused("Journal d'événements non borné")
    phase, current = "guard:0", compiled.source
    reads = loads = completed = requests = 0
    captures: list[dict[str, object]] = []
    pending_read, pending_load, checkpoint, failure = False, None, None, None
    for index, raw in enumerate(events):
        event = object_fields(raw, "sequence kind data at", "event")
        if type(event["sequence"]) is not int or event["sequence"] != index:
            raise SceneTrialRefused("Séquence altérée")
        _date(event["at"])
        kind, data = event["kind"], event["data"]
        if kind == "unknown" and index == len(events) - 1 and data == "not_proven":
            phase, checkpoint, failure = "unknown", None, "not_proven"
        elif kind == "read_attempt" and phase.startswith(("guard:", "post:")) and not pending_read:
            if data != phase:
                raise SceneTrialRefused("Lecture hors phase")
            reads, pending_read = reads + 1, True
        elif kind == "get_attempt" and pending_read and record["mode"] == "hardware":
            item = object_fields(data, "number path", "get")
            requests += 1
            if type(item["number"]) is not int or item["number"] != requests:
                raise SceneTrialRefused("Compteur GET incohérent")
            _text(item["path"])
        elif kind == "capture" and pending_read:
            item = object_fields(data, "phase file hash", "capture")
            if item["phase"] != phase or item["file"] != f"capture-{reads - 1:02d}.json":
                raise SceneTrialRefused("Capture hors séquence")
            capture_path = path.parent / str(item["file"])
            _safe(capture_path)
            payload = read_bounded(capture_path, MAX_BYTES)
            observed = _d(decode_document(payload))
            if item["hash"] != _hash(observed):
                raise SceneTrialRefused("Capture modifiée")
            compiled.pins[capture_path.resolve()] = hashlib.sha256(payload).hexdigest()
            captures.append(observed)
            pending_read = False
            if len(captures) > (2 if phase.startswith("guard") else 12):
                raise SceneTrialRefused("Budget de phase dépassé")
        elif kind == "observed" and not pending_read and phase.startswith(("guard:", "post:")):
            item = object_fields(data, "phase stableHash", "observed")
            if item["phase"] != phase or len(captures) < 2:
                raise SceneTrialRefused("Double preuve absente")
            for observed in captures:
                _same_environment(_state(observed), compiled)
                if phase.startswith("guard") or _identity(observed) == _identity(current):
                    if _stable(observed) != _stable(current):
                        raise SceneTrialRefused("Ancien rig/garde modifié")
            first, last = captures[-2:]
            expected_id = compiled.plan["target" if phase == "post:0" else "source"]
            if (
                _stable(first) != _stable(last)
                or item["stableHash"] != _stable(last)
                or (phase.startswith("post") and _identity(last) != expected_id)
                or (phase == "post:1" and _stable(last) != _stable(compiled.source))
            ):
                raise SceneTrialRefused("État complet final non prouvé")
            current, captures = last, []
            if phase.startswith("guard"):
                phase = "load:" + phase[-1]
            else:
                completed += 1
                pending_load = None
                phase = "checkpoint" if completed == 1 else "returned_verified"
        elif kind == "load_attempt" and phase == f"load:{loads}":
            expected = {
                "index": loads,
                "operation": cast(list[object], compiled.plan["operations"])[loads],
            }
            if _hash(data) != _hash(expected):
                raise SceneTrialRefused("Opération différente du plan")
            pending_load, loads, phase = loads, loads + 1, "ack"
        elif kind == "load_ack" and phase == "ack" and type(data) is int and data == loads - 1:
            phase = f"post:{data}"
        elif kind == "checkpoint" and phase == "checkpoint":
            item = object_fields(data, "reviewHash targetHash nonce sequence token", "checkpoint")
            if (
                item["reviewHash"] != record["reviewHash"]
                or item["targetHash"] != _stable(current)
                or type(item["sequence"]) is not int
                or item["sequence"] != index
                or item["token"] != _seal(item, "token")
            ):
                raise SceneTrialRefused("Jeton de pause altéré")
            _text(item["nonce"])
            checkpoint, phase = item, "awaiting_listening"
        elif kind == "report" and phase == "awaiting_listening":
            # A rejected report is durable too; only a terminal unknown may follow it.
            checkpoint = None
            try:
                _report(data)
            except ValueError:
                phase = "rejected_report"
            else:
                phase = "guard:1"
        else:
            raise SceneTrialRefused("Événement sans précondition démontrée")
    expected_state = phase if phase in ("awaiting_listening", "returned_verified") else "unknown"
    if (
        _hash([record[k] for k in ("reads", "loads", "completed", "readRequests")])
        != _hash([reads, loads, completed, requests])
        or reads > 28
        or loads > 2
        or requests > 1000
        or record["state"] != expected_state
        or record["failure"] != failure
        or _hash(record["pending"]) != _hash(pending_load)
        or _hash(record["checkpoint"]) != _hash(checkpoint)
        or record["sourceReturned"] is not (phase == "returned_verified")
    ):
        raise SceneTrialRefused("Résumé non démontré par événements/captures")
    return current


def finish_existing_rig_trial(
    journal_path: Path,
    *,
    checkpoint_token: str,
    human_report: ExistingRigListeningReport,
    transport: ExistingRigTrialTransport,
) -> dict[str, object]:
    """Consume the listening checkpoint, recheck target, then return under the original consent."""
    with _lock(journal_path):
        record, compiled, target = _read(journal_path)
        checkpoint = _d(record["checkpoint"])
        events = cast(list[dict[str, object]], record["events"])
        if (
            record["state"] != "awaiting_listening"
            or not events
            or events[-1]["kind"] != "checkpoint"
            or _hash(events[-1]["data"]) != _hash(checkpoint)
            or checkpoint_token != checkpoint["token"]
        ):
            raise SceneTrialRefused("Pause absente, consommée ou incertaine")
        try:
            _pins(compiled)
            record.update(state="unknown", checkpoint=None)
            _event(record, "report", asdict(human_report))
            _persist(journal_path, record)
            _report(asdict(human_report))
            run = _run(journal_path, record, compiled, transport)
            run.guard("guard:1", target)
            run.load(1, target)
            run.check()
            record.update(state="returned_verified", sourceReturned=True)
            _persist(journal_path, record)
        except BaseException as exc:
            result = _unknown(journal_path, record)
            if not isinstance(exc, Exception):
                raise
            return result
        return deepcopy(record)
