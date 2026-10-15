"""One newly consented return after an audition stopped before any load.

The stopped parent stays immutable. Its target was observed already loaded;
this module never invents a completed outward journey or resumes that trial.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from copy import deepcopy
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import cast

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import existing_rig_trial as prior
from fretwise.rig_research.dossier import decode_document, read_bounded, write_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import _safe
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

PLAN_SCHEMA = "headrush.existing-rig-return.plan.v1"
JOURNAL_SCHEMA = "headrush.existing-rig-return.journal.v1"
BUDGETS = {**prior.BUDGETS, "loads": 1, "reads": 14, "readRequests": 500}
SETTLE_INTERVAL_SECONDS = 0.25
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ReturnAuthorization:
    """New authorization for one return; the parent's agreement is not reused."""

    review_hash: str
    scope: str
    one_load_confirmed: bool
    operator: str


@dataclass
class _Return:
    plan: dict[str, object]
    current: dict[str, object]
    expected: dict[str, object]
    parent: prior._Trial
    pins: dict[Path, str]
    parent_path: Path


def software_hashes() -> dict[str, str]:
    """Pin this small adapter and every frozen helper used by its parent audit."""
    return {
        **prior.software_hashes(),
        Path(__file__).name: hashlib.sha256(read_bounded(Path(__file__), MAX_BYTES)).hexdigest(),
    }


def _pins(compiled: _Return) -> None:
    for path, digest in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve, parent ou logiciel modifié")


def _pair(value: object, pins: dict[Path, str]) -> tuple[dict[str, object], list[Path]]:
    if not isinstance(value, list) or len(value) != 2:
        raise SceneTrialRefused("Deux captures complètes requises")
    paths = [Path(_text(_d(item)["path"])).resolve() for item in value]
    first, second = [_state(_pin(item, pins)) for item in value]
    if (
        paths[0] == paths[1]
        or _stable(first) != _stable(second)
        or prior._date(_d(first["snapshot"])["capturedAt"])
        >= prior._date(_d(second["snapshot"])["capturedAt"])
    ):
        raise SceneTrialRefused("Captures distinctes, stables et chronologiques requises")
    prior._ready(first)
    return first, paths


def _compile(value: object) -> _Return:
    plan = object_fields(
        value,
        "schemaVersion mode parentJournal current currentEvidence expectedReturn "
        "source destination operation software budgets reviewHash",
        "returnPlan",
    )
    if (
        plan["schemaVersion"] != PLAN_SCHEMA
        or plan["reviewHash"] != _seal(plan, "reviewHash")
        or _hash(plan["budgets"]) != _hash(BUDGETS)
    ):
        raise SceneTrialRefused("Plan de retour seul exact requis")
    software = software_hashes()
    if _hash(plan["software"]) != _hash(software):
        raise SceneTrialRefused("Logiciel différent de la revue")
    pins: dict[Path, str] = {Path(__file__).resolve(): software[Path(__file__).name]}
    pinned_parent = _d(_pin(plan["parentJournal"], pins))
    parent_path = Path(_text(_d(plan["parentJournal"])["path"])).resolve()
    record, parent, _ = prior._read(parent_path)
    if (
        _hash(record) != _hash(pinned_parent)
        or record["state"] != "unknown"
        or _hash([record[k] for k in ("loads", "completed", "reads")]) != _hash([0, 0, 1])
        or record["pending"] is not None
        or record["checkpoint"] is not None
        or record["failure"] != "not_proven"
        or plan["mode"] != record["mode"]
    ):
        raise SceneTrialRefused("Parent arrêté avant tout chargement, une observation, requis")
    pins.update(parent.pins)
    captures = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], record["events"])
        if event["kind"] == "capture"
    ]
    if len(captures) != 1 or captures[0]["phase"] != "guard:0":
        raise SceneTrialRefused("Observation initiale du parent absente")
    observed = _state(
        decode_document(read_bounded(parent_path.parent / "capture-00.json", MAX_BYTES))
    )
    if _hash(observed) != captures[0]["hash"] or prior._identity(observed) != parent.plan["target"]:
        raise SceneTrialRefused("Cible déjà chargée non démontrée par le parent")
    prior._same_environment(observed, parent)
    current, paths = _pair(plan["current"], pins)
    basis = (
        "parent_observation_plus_confirmation"
        if _hash(current) == _hash(observed)
        else "two_post_parent_captures"
    )
    if (
        plan["currentEvidence"] != basis
        or paths[1] in parent.pins
        or _stable(current) != _stable(observed)
        or (
            basis == "two_post_parent_captures"
            and prior._date(_d(current["snapshot"])["capturedAt"])
            <= prior._date(_d(observed["snapshot"])["capturedAt"])
        )
    ):
        raise SceneTrialRefused("Observation parent et confirmation ultérieure exactes requises")
    expected, _ = _pair(plan["expectedReturn"], pins)
    if _stable(expected) != _stable(parent.source):
        raise SceneTrialRefused("Retour différent de la sauvegarde source originale")
    operation = {
        "path": prior._RIGS,
        "method": prior._METHOD,
        "arguments": [prior._identity(expected)["id"], ""],
    }
    if (
        plan["source"] != prior._identity(current)
        or plan["destination"] != prior._identity(expected)
        or _hash(plan["operation"]) != _hash(operation)
    ):
        raise SceneTrialRefused("Seul le retour exact à la source originale est permis")
    compiled = _Return(deepcopy(plan), current, expected, parent, pins, parent_path)
    _pins(compiled)
    return compiled


def prepare_return(
    current_pair: tuple[Path, Path],
    expected_return_pair: tuple[Path, Path],
    stopped_parent_journal: Path,
) -> dict[str, object]:
    """Prepare only from local files; do not reserve, resume or contact a device."""
    current = [prior._file_pin(path) for path in current_pair]
    expected = [prior._file_pin(path) for path in expected_return_pair]
    parent = prior._file_pin(stopped_parent_journal)
    record = _d(decode_document(read_bounded(stopped_parent_journal, MAX_BYTES)))
    source = _state(decode_document(read_bounded(current_pair[0], MAX_BYTES)))
    target = _state(decode_document(read_bounded(expected_return_pair[0], MAX_BYTES)))
    observed = _state(
        decode_document(read_bounded(stopped_parent_journal.parent / "capture-00.json", MAX_BYTES))
    )
    plan: dict[str, object] = {
        "schemaVersion": PLAN_SCHEMA,
        "mode": record["mode"],
        "parentJournal": parent,
        "current": current,
        "expectedReturn": expected,
        "currentEvidence": (
            "parent_observation_plus_confirmation"
            if _hash(source) == _hash(observed)
            else "two_post_parent_captures"
        ),
        "source": prior._identity(source),
        "destination": prior._identity(target),
        "operation": {
            "path": prior._RIGS,
            "method": prior._METHOD,
            "arguments": [prior._identity(target)["id"], ""],
        },
        "software": software_hashes(),
        "budgets": dict(BUDGETS),
    }
    plan["reviewHash"] = _seal(plan, "reviewHash")
    return _compile(plan).plan


def validate_return_plan(value: object) -> list[str]:
    """Validate evidence and the single-load scope without performing any I/O on Core."""
    try:
        _compile(value)
    except (ValueError, OSError, TypeError, KeyError, UnicodeError) as exc:
        return [str(exc)]
    return []


class CoreExistingRigReturnTransport(prior.CoreExistingRigTrialTransport):
    """Reuse the audited read/connection boundary, restricted to one destination GUID."""

    def __init__(self, reader: CoreClient, writer: prior._Writer, plan: dict[str, object]) -> None:
        """Validate local evidence only; no client construction or network activity."""
        self._return = _compile(plan)
        super().__init__(reader, writer, self._return.parent.plan)
        self._guids = [str(_d(plan["destination"])["id"])]

    def load_rig(self, rig_id: str) -> None:
        """Issue only the return, once, including after an uncertain acknowledgement."""
        if self._issued != 0:
            raise SceneTrialRefused("Retour déjà consommé, aucun rejeu")
        _pins(self._return)
        super().load_rig(rig_id)


def execute_return(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: ReturnAuthorization,
    listening_report: prior.ExistingRigListeningReport,
    transport: prior.ExistingRigTrialTransport,
) -> dict[str, object]:
    """Reserve a new one-load return, preserving the stopped parent unchanged forever.

    No resume API exists. The post-load window is checked before each native GET
    and after each full capture; one stalled request can exceed eight seconds by
    its timeout (maximum four seconds), then the operation remains unknown.
    """
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw))
    consent = asdict(authorization)
    if (
        authorization.review_hash != compiled.plan["reviewHash"]
        or authorization.scope != "existing_rig_return_only"
        or authorization.one_load_confirmed is not True
    ):
        raise SceneTrialRefused("Nouvel accord exact pour un seul retour requis")
    _text(authorization.operator)
    if transport.mode != compiled.plan["mode"] or (
        transport.mode == "hardware" and not isinstance(transport, CoreExistingRigReturnTransport)
    ):
        raise SceneTrialRefused("Transport de retour borné conforme au mode requis")
    compiled.pins[plan_path.resolve()] = hashlib.sha256(raw).hexdigest()
    directory = (journal_root / str(compiled.plan["reviewHash"])).absolute()
    _safe(directory)
    marker: dict[str, object] = {
        "reviewHash": compiled.plan["reviewHash"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": compiled.pins[plan_path.resolve()],
        "journalDirectory": str(directory.resolve()),
        "parentJournalHash": _d(decode_document(read_bounded(compiled.parent_path, MAX_BYTES)))[
            "journalHash"
        ],
        "authorization": consent,
        "listeningReport": asdict(listening_report),
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    marker_path = compiled.parent_path.parent / ".existing-rig-return.started.json"
    _safe(marker_path)
    data = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with marker_path.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused(
            "Retour déjà réservé pour ce parent ; aucune copie ni reprise"
        ) from None
    compiled.pins[marker_path.resolve()] = hashlib.sha256(data).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        **marker,
        "schemaVersion": JOURNAL_SCHEMA,
        "mode": compiled.plan["mode"],
        "plan": compiled.plan,
        "state": "unknown",
        "events": [],
        "loads": 0,
        "reads": 0,
        "readRequests": 0,
        "pending": False,
        "failure": None,
        "parentLoads": 0,
        "outwardJourneyProven": False,
        "sourceReturned": False,
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    started, post_started = time.monotonic(), None

    def check() -> None:
        _pins(compiled)
        if time.monotonic() - started > BUDGETS["phaseSeconds"]:
            raise SceneTrialRefused("Délai global de retour dépassé")
        if post_started is not None and time.monotonic() - post_started > BUDGETS["settleSeconds"]:
            raise SceneTrialRefused("Délai de stabilisation dépassé")

    def request(native_path: str) -> None:
        check()
        count = cast(int, record["readRequests"])
        if count >= BUDGETS["readRequests"]:
            raise SceneTrialRefused("Budget GET épuisé")
        record["readRequests"] = count + 1
        _event(record, "get_attempt", {"number": count + 1, "path": native_path})
        _persist(path, record)

    def capture(phase: str) -> dict[str, object]:
        check()
        count = cast(int, record["reads"])
        if count >= BUDGETS["reads"]:
            raise SceneTrialRefused("Budget captures épuisé")
        record["reads"] = count + 1
        _event(record, "read_attempt", phase)
        _persist(path, record)
        value = transport.read_state()
        capture_path = path.parent / f"capture-{count:02d}.json"
        _safe(capture_path)
        if capture_path.exists():
            raise SceneTrialRefused("Capture déjà présente")
        write_document(capture_path, value)
        _event(record, "capture", {"phase": phase, "file": capture_path.name, "hash": _hash(value)})
        _persist(path, record)
        payload = read_bounded(capture_path, MAX_BYTES)
        if _hash(decode_document(payload)) != _hash(value):
            raise SceneTrialRefused("Capture modifiée avant admission")
        compiled.pins[capture_path.resolve()] = hashlib.sha256(payload).hexdigest()
        check()
        state = _state(value)
        prior._same_environment(state, compiled.parent)
        return state

    with _lock(path):
        _persist(path, record)
        try:
            prior._report(asdict(listening_report))
            if isinstance(transport, CoreExistingRigReturnTransport):
                transport._bind(request, 0)
            for _ in range(2):
                if _stable(capture("guard")) != _stable(compiled.current):
                    raise SceneTrialRefused("État actuel différent de la réconciliation revue")
            _event(record, "guard_verified", _stable(compiled.current))
            check()
            record.update(loads=1, pending=True)
            _event(record, "load_attempt", deepcopy(compiled.plan["operation"]))
            _persist(path, record)
            check()
            transport.load_rig(str(_d(compiled.plan["destination"])["id"]))
            _event(record, "load_ack")
            _persist(path, record)
            post_started, matches = time.monotonic(), 0
            for attempt in range(BUDGETS["settleReads"]):
                state = capture("post")
                if prior._identity(state) == prior._identity(compiled.current):
                    if _stable(state) != _stable(compiled.current):
                        raise SceneTrialRefused("Rig quitté modifié pendant publication")
                matches = matches + 1 if _stable(state) == _stable(compiled.expected) else 0
                if matches == 2:
                    check()
                    record.update(state="returned_verified", pending=False, sourceReturned=True)
                    _event(record, "return_verified", _stable(state))
                    _persist(path, record)
                    return deepcopy(record)
                if attempt < BUDGETS["settleReads"] - 1:
                    time.sleep(SETTLE_INTERVAL_SECONDS)
            raise SceneTrialRefused("Source exacte non stable dans 12 lectures / 8 secondes")
        except BaseException as exc:
            record.update(state="unknown", sourceReturned=False, failure="not_proven")
            _event(record, "unknown", "not_proven")
            _persist(path, record)
            try:
                logger.exception("Existing rig return stopped; no retry or compensation")
            except Exception:
                pass  # Terminal proof is already durable even with a broken logging handler.
            if not isinstance(exc, Exception):
                raise
            return deepcopy(record)
