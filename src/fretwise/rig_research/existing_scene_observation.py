"""Observe one human press on the existing Test nam scene, without device writes.

This is a bounded experiment, not a general scene/NAM/persistence qualification.
Dirty is retained as an observation in every capture, never as proof of saving.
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
from fretwise.rig_research.qualification import CoreLoadOnlyTransport, _safe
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

PLAN_SCHEMA = "headrush.existing-scene-observation.plan.v1"
JOURNAL_SCHEMA = "headrush.existing-scene-observation.journal.v1"
RIG = {"id": "595a80c7-5da8-4430-8fed-6bf3b4f7b8d6", "name": "Test nam"}
LABEL = "SCENE 6"
EXPECTED_ON = {"Amp": False, "Cab": False, "Neural_Amp_Modeler": True, "Cab_2": True}
SLOTS = {"Amp": 6, "Cab": 7, "Neural_Amp_Modeler": 8, "Cab_2": 9}
MODES = [0, 0, 0, 0, 0, 2, 2, 1, 1, 0, 0, 0, 0, 0]
INDICATORS = [f"{prefix}{i}" for prefix in ("SceneActive", "FootSwitchOn") for i in range(1, 11)]
ENVELOPE = {
    "LastScene": [-1, 5],
    "booleanIndicators": INDICATORS,
    "dirty": "boolean_observation_only",
    "attribution": "LastScene=5_hypothesis",
}
BUDGETS = {
    "gestures": 1,
    "reads": 4,
    "readRequests": 104,
    "phaseSeconds": 60,
    "requestTimeoutSeconds": 4,
    "puts": 0,
    "loads": 0,
    "save": 0,
    "discard": 0,
    "compensation": 0,
}
_PLAN_FIELDS = (
    "schemaVersion mode baseline metadata device rig scene expectedOn effectiveChanges "
    "envelope budgets software reviewHash"
)
_FLAGS = ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified")
_RECORD_FIELDS = (
    "reviewHash planPath planFileHash journalDirectory authorization schemaVersion mode state "
    "events reads readRequests gestures reportedPressCount challenge failure diagnostic "
    "parametersObserved sceneAttributionCorroborated nativeReady hardwareQualified "
    "persistenceQualified audioQualified journalHash"
)
logger = logging.getLogger(__name__)


class SceneObservationReader(Protocol):
    """Only a complete read capability; no device action belongs to this protocol."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Read the complete native state, or fail without retry."""


@dataclass(frozen=True)
class ExistingSceneAuthorization:
    """Explicit consent to this exact single-press observation and backup confirmation."""

    review_hash: str
    scope: str
    operator: str
    backup_confirmed: bool
    one_press_confirmed: bool
    low_volume_confirmed: bool
    physical_label_confirmed: bool


@dataclass(frozen=True)
class ScenePressReport:
    """Human report; preserved before validation, never inferred from a timer."""

    label: str
    press_count: int
    short_press: bool
    released: bool
    low_volume: bool
    notes: str | None = None


@dataclass
class _Compiled:
    plan: dict[str, object]
    baseline: dict[str, object]
    pins: dict[Path, str]
    marker: Path


def _software_paths() -> list[Path]:
    directory = Path(__file__).parent
    return [
        directory / name
        for name in (
            "existing_scene_observation.py",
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
    """Pin this observer and the reused read-only getter/validation implementation."""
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


def _pins(compiled: _Compiled) -> None:
    for path, digest in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve, capture, logiciel ou plan modifié")


def _stable_observation(state: dict[str, object]) -> str:
    normalized = deepcopy(state)
    normalized["dirty"] = False
    return _stable(normalized)


def _fs(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(state["snapshot"])["footswitch"])


def _blocks(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(state["snapshot"])["blocks"])


def _date(value: object) -> datetime:
    date = datetime.fromisoformat(_text(value))
    if date.tzinfo is None or date.utcoffset() is None:
        raise SceneTrialRefused("Horodatage avec fuseau requis")
    return date


def _configuration(state: dict[str, object]) -> None:
    snap, fs = _d(state["snapshot"]), _fs(state)
    rig, device = _d(snap["rig"]), _d(snap["device"])
    if (
        {key: rig[key] for key in RIG} != RIG
        or state["dialogOpen"] is not False
        or device["appVersion"] != "5.2.0.2a405ee"
        or device["product"] != "HV01"
    ):
        raise SceneTrialRefused("Rig Test nam / Core 5.2 exact et dialogue fermé requis")
    _date(snap["capturedAt"])
    integer_fields = {
        "ModeNew6": 2,
        "SceneNumberOfStates6": 1,
        "LastSceneState": 0,
        "SceneDoubleSwitch6": 0,
        "ScenePathSwitch6": 0,
        "SceneExtAmp6": 0,
    }
    integer_fields.update({f"SceneState{i}": 0 for i in range(1, 11)})
    if any(
        type(fs.get(key)) is not int or fs[key] != value for key, value in integer_fields.items()
    ):
        raise SceneTrialRefused("SCENE 6 simple : modes/états/path/double/extamp incompatibles")
    if (
        fs.get("FootSwitchText6") != LABEL
        or fs.get("UserFootSwitchText6") != LABEL
        or fs.get("SceneMIDIOut6") != ""
        or [i for i in range(1, 11) if fs.get(f"FootSwitchText{i}") == LABEL] != [6]
    ):
        raise SceneTrialRefused("Libellé SCENE 6 exact unique et MIDI vide requis")
    if any(fs.get(f"FootswitchHeld{i}") is not False for i in range(1, 11)):
        raise SceneTrialRefused("Dix FootswitchHeld explicitement false requis")
    if (
        type(fs.get("LastScene")) is not int
        or fs["LastScene"] not in (-1, 5)
        or any(type(fs.get(key)) is not bool for key in INDICATORS)
    ):
        raise SceneTrialRefused("Indicateurs hors enveloppe explicite SCENE 6")
    rows = cast(list[dict[str, object]], snap["chain"])
    if len(rows) != 14:
        raise SceneTrialRefused("Quatorze positions de chaîne requises")
    for row in rows:
        slot, name = cast(int, row["slot"]), str(row["module"])
        key = f"Scene6_{slot}_Mode"
        if (
            type(fs.get(key)) is not int
            or fs[key] != MODES[slot - 1]
            or fs.get(f"Scene6_{slot}_Effect") != name
            or fs.get(f"Scene6Slot{slot}Preset") != ("" if name == "Empty Slot" else "No Preset")
        ):
            raise SceneTrialRefused(f"SCENE 6 slot {slot} : bypass/no-preset exact requis")
    for module, slot in SLOTS.items():
        if (
            rows[slot - 1]["module"] != module.replace("_", " ")
            or type(_d(_blocks(state).get(module)).get("On")) is not bool
        ):
            raise SceneTrialRefused(f"Instance {module} slot {slot} / On bool requise")


def _compile(value: object) -> _Compiled:
    plan = object_fields(value, _PLAN_FIELDS, "sceneObservation")
    if (
        plan["schemaVersion"] != PLAN_SCHEMA
        or plan["mode"] not in ("fixture", "hardware")
        or plan["reviewHash"] != _seal(plan, "reviewHash")
    ):
        raise SceneTrialRefused("Plan distinct/scellé requis")
    software = software_hashes()
    for key, expected in (
        ("software", software),
        ("budgets", BUDGETS),
        ("envelope", ENVELOPE),
        ("expectedOn", EXPECTED_ON),
        ("scene", {"index": 6, "label": LABEL, "modes": MODES}),
    ):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} modifié")
    pins = {path.resolve(): software[path.name] for path in _software_paths()}
    baseline = plan["baseline"]
    if not isinstance(baseline, list) or len(baseline) != 2:
        raise SceneTrialRefused("Deux fichiers complets distincts requis")
    paths = [Path(_text(_d(pin)["path"])).resolve() for pin in baseline]
    first, second = [_state(_pin(pin, pins)) for pin in baseline]
    for state in (first, second):
        _configuration(state)
    if (
        paths[0] == paths[1]
        or _stable_observation(first) != _stable_observation(second)
        or _date(_d(first["snapshot"])["capturedAt"]) > _date(_d(second["snapshot"])["capturedAt"])
    ):
        raise SceneTrialRefused("Deux observations archivées stables/ordonnées requises")
    snap = _d(first["snapshot"])
    changes = [
        {"module": key, "slot": SLOTS[key], "before": _d(_blocks(first)[key])["On"], "after": value}
        for key, value in EXPECTED_ON.items()
        if _d(_blocks(first)[key])["On"] is not value
    ]
    if (
        _hash(plan["effectiveChanges"]) != _hash(changes)
        or _hash(plan["device"]) != _hash(snap["device"])
        or _hash(plan["rig"]) != _hash(snap["rig"])
    ):
        raise SceneTrialRefused("Identité ou transitions effectives mal déclarées")
    metadata = object_fields(plan["metadata"], "footswitch nam nam2", "metadata")
    metas = {key: _d(_d(_pin(pin, pins))["properties"]) for key, pin in metadata.items()}
    for key in ("nam", "nam2"):
        if _d(metas[key].get("On")).get("type") != "boolean":
            raise SceneTrialRefused("Métadonnée NAM.On boolean requise")
    for key in [*INDICATORS, *(f"FootswitchHeld{i}" for i in range(1, 11))]:
        if _d(metas["footswitch"].get(key)).get("type") != "boolean":
            raise SceneTrialRefused(f"Métadonnée {key} boolean requise")
    for key in ("LastScene", "LastSceneState", "ModeNew6", "SceneNumberOfStates6"):
        if _d(metas["footswitch"].get(key)).get("type") != "integer":
            raise SceneTrialRefused(f"Métadonnée {key} integer requise")
    compiled = _Compiled(
        deepcopy(plan), first, pins, paths[0].parent / ".existing-scene6-observation.started.json"
    )
    _pins(compiled)
    return compiled


def prepare_existing_scene_observation(
    baseline: tuple[Path, Path],
    *,
    metadata: dict[str, Path],
    mode: str = "hardware",
) -> dict[str, object]:
    """Prepare local pinned evidence; neither a reservation nor a device read occurs."""
    descriptors = [_file_pin(path) for path in baseline]
    source = _state(decode_document(read_bounded(baseline[0], MAX_BYTES)))
    snap = _d(source["snapshot"])
    plan: dict[str, object] = {
        "schemaVersion": PLAN_SCHEMA,
        "mode": mode,
        "baseline": descriptors,
        "metadata": {key: _file_pin(path) for key, path in metadata.items()},
        "device": deepcopy(snap["device"]),
        "rig": deepcopy(snap["rig"]),
        "scene": {"index": 6, "label": LABEL, "modes": list(MODES)},
        "expectedOn": dict(EXPECTED_ON),
        "effectiveChanges": [
            {
                "module": key,
                "slot": SLOTS[key],
                "before": _d(_blocks(source)[key])["On"],
                "after": value,
            }
            for key, value in EXPECTED_ON.items()
            if _d(_blocks(source)[key])["On"] is not value
        ],
        "envelope": deepcopy(ENVELOPE),
        "budgets": dict(BUDGETS),
        "software": software_hashes(),
    }
    plan["reviewHash"] = _seal(plan, "reviewHash")
    return _compile(plan).plan


def validate_existing_scene_observation_plan(value: object) -> list[str]:
    """Validate local scope and pins without constructing clients or reserving a gesture."""
    try:
        _compile(value)
    except (ValueError, OSError, TypeError, KeyError, UnicodeError) as exc:
        return [str(exc)]
    return []


class CoreExistingSceneReader:
    """Read-only bounded adapter: no mutator and no I/O during construction."""

    mode = "hardware"

    def __init__(self, client: CoreClient) -> None:
        """Accept a read client with a finite positive timeout no greater than four seconds."""
        if (
            not isinstance(client, CoreClient)
            or type(client.timeout) not in (int, float)
            or not 0 < client.timeout <= 4
        ):
            raise SceneTrialRefused("CoreClient lecture seule avec timeout <=4s requis")
        self._client, self._failed = client, False
        self._connection = (client.host, client.base_url, client.timeout)
        self._before: Callable[[str], None] | None = None

    def _properties(self, path: str) -> dict[str, object]:
        if self._failed or self._before is None:
            raise SceneTrialRefused("Lecteur arrêté ou sans journal actif")
        try:
            if (self._client.host, self._client.base_url, self._client.timeout) != self._connection:
                raise SceneTrialRefused("Connexion ou timeout modifié")
            self._before(path)
            return cast(dict[str, object], self._client.properties(path))
        except BaseException:
            self._failed = True
            raise

    def read_state(self) -> dict[str, object]:
        """Reuse only the complete getter, retaining swallowed block-read failures."""

        class ClientView:
            properties = self._properties

        class View:
            client = ClientView()

        result = CoreLoadOnlyTransport.read_state(cast(CoreLoadOnlyTransport, View()))
        if self._failed:
            raise SceneTrialRefused("Lecture native incertaine ; aucun GET supplémentaire")
        return result


def _reader(reader: SceneObservationReader, plan: dict[str, object]) -> None:
    if reader.mode != plan["mode"] or (
        reader.mode == "hardware" and not isinstance(reader, CoreExistingSceneReader)
    ):
        raise SceneTrialRefused("Lecteur borné conforme au mode requis")


def _consent(value: object, plan: dict[str, object]) -> None:
    item = object_fields(
        value,
        "review_hash scope operator backup_confirmed one_press_confirmed "
        "low_volume_confirmed physical_label_confirmed",
        "authorization",
    )
    if (
        item["review_hash"] != plan["reviewHash"]
        or item["scope"] != "existing_scene_single_observation"
        or any(
            item[key] is not True
            for key in (
                "backup_confirmed",
                "one_press_confirmed",
                "low_volume_confirmed",
                "physical_label_confirmed",
            )
        )
    ):
        raise SceneTrialRefused("Accord exact, sauvegarde humaine et unique appui requis")
    _text(item["operator"])


def _report(value: object) -> None:
    item = object_fields(value, "label press_count short_press released low_volume notes", "report")
    if (
        item["label"] != LABEL
        or type(item["press_count"]) is not int
        or item["press_count"] != 1
        or any(item[key] is not True for key in ("short_press", "released", "low_volume"))
        or (
            item["notes"] is not None
            and (not isinstance(item["notes"], str) or len(item["notes"]) > 4000)
        )
    ):
        raise SceneTrialRefused("Un seul appui court relâché SCENE 6 à bas volume requis")


def _admissible(raw: object, baseline: dict[str, object], *, post: bool) -> dict[str, object]:
    actual = _state(raw)
    _configuration(actual)
    normalized = deepcopy(actual)
    if post:
        for key, expected in EXPECTED_ON.items():
            if _d(_blocks(actual)[key])["On"] is not expected:
                raise SceneTrialRefused(f"État attendu {key}.On non observé")
            _d(_blocks(normalized)[key])["On"] = _d(_blocks(baseline)[key])["On"]
        for key in [*INDICATORS, "LastScene"]:
            _fs(normalized)[key] = _fs(baseline)[key]
    if _stable_observation(normalized) != _stable_observation(baseline):
        raise SceneTrialRefused(
            "Écart complet hors quatre On/indicateurs/dirty explicitement revus"
        )
    return actual


def _exclusive(path: Path, value: object) -> str:
    _safe(path)
    payload = json.dumps(value, sort_keys=True, allow_nan=False).encode()
    try:
        with path.open("xb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused(
            "Observation déjà réservée ou geste consommé ; aucun rejeu"
        ) from None
    return hashlib.sha256(payload).hexdigest()


class _Run:
    def __init__(
        self,
        path: Path,
        record: dict[str, object],
        compiled: _Compiled,
        reader: SceneObservationReader,
    ) -> None:
        self.path, self.record, self.compiled, self.reader = path, record, compiled, reader
        self.started = time.monotonic()
        if isinstance(reader, CoreExistingSceneReader):
            if reader._failed:
                raise SceneTrialRefused("Lecteur terminal")
            reader._before = self.request

    def check(self) -> None:
        _pins(self.compiled)
        if time.monotonic() - self.started > BUDGETS["phaseSeconds"]:
            raise SceneTrialRefused("Délai de phase 60s dépassé (hors pause humaine)")

    def request(self, native_path: str) -> None:
        self.check()
        number = cast(int, self.record["readRequests"]) + 1
        if number > BUDGETS["readRequests"]:
            raise SceneTrialRefused("Budget GET épuisé")
        self.record["readRequests"] = number
        _event(self.record, "get_attempt", {"number": number, "path": native_path})
        _persist(self.path, self.record)

    def pair(self, *, post: bool) -> list[dict[str, object]]:
        states = []
        for _ in range(2):
            self.check()
            count = cast(int, self.record["reads"])
            if count >= 4:
                raise SceneTrialRefused("Budget captures épuisé")
            self.record["reads"] = count + 1
            _event(self.record, "read_attempt", "post" if post else "before")
            _persist(self.path, self.record)
            raw = self.reader.read_state()
            target = self.path.parent / f"capture-{count:02d}.json"
            _safe(target)
            if target.exists():
                raise SceneTrialRefused("Capture déjà présente")
            write_document(target, raw)
            _event(self.record, "capture", {"file": target.name, "hash": _hash(raw)})
            _persist(self.path, self.record)
            data = read_bounded(target, MAX_BYTES)
            if _hash(decode_document(data)) != _hash(raw):
                raise SceneTrialRefused("Capture modifiée avant admission")
            self.compiled.pins[target.resolve()] = hashlib.sha256(data).hexdigest()
            self.check()
            states.append(_admissible(raw, self.compiled.baseline, post=post))
        if _stable_observation(states[0]) != _stable_observation(states[1]):
            raise SceneTrialRefused("Deux captures non stables hors dirty/date/CPU")
        return states


def _unknown(path: Path, record: dict[str, object], exc: BaseException) -> dict[str, object]:
    events = cast(list[dict[str, object]], record["events"])
    record.update(
        state="unknown",
        challenge=None,
        failure="observation_not_proven",
        # Class and stage only: arbitrary transport messages may contain response
        # bodies, credentials or other private data. The local log retains traceback.
        diagnostic={
            "exceptionClass": type(exc).__name__[:80],
            "phase": record["state"],
            "lastEvent": str(events[-1]["kind"])[:64] if events else None,
            "capturesAttempted": record["reads"],
            "requestsAttempted": record["readRequests"],
        },
        parametersObserved=False,
        sceneAttributionCorroborated=False,
    )
    _event(record, "unknown", "observation_not_proven")
    _persist(path, record)
    try:
        logger.exception("Existing scene observation stopped; no replay or compensation")
    except Exception:
        pass  # Terminal journal remains durable even if a logging handler is broken.
    if not isinstance(exc, Exception):
        raise exc
    return deepcopy(record)


def start_existing_scene_observation(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: ExistingSceneAuthorization,
    reader: SceneObservationReader,
) -> dict[str, object]:
    """Reserve one human gesture and verify two states before issuing its challenge.

    Each 60-second phase is checked before every GET and after each capture; an
    already blocked GET can overrun by its timeout, then acceptance is refused.
    """
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw))
    consent = asdict(authorization)
    _consent(consent, compiled.plan)
    _reader(reader, compiled.plan)
    compiled.pins[plan_path.resolve()] = hashlib.sha256(raw).hexdigest()
    directory = (journal_root / str(compiled.plan["reviewHash"])).absolute()
    _safe(directory)
    marker: dict[str, object] = {
        "reviewHash": compiled.plan["reviewHash"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": compiled.pins[plan_path.resolve()],
        "journalDirectory": str(directory.resolve()),
        "authorization": consent,
    }
    _pins(compiled)
    compiled.pins[compiled.marker] = _exclusive(compiled.marker, marker)
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        **marker,
        "schemaVersion": JOURNAL_SCHEMA,
        "mode": compiled.plan["mode"],
        "state": "observing_before",
        "events": [],
        "reads": 0,
        "readRequests": 0,
        "gestures": 0,
        "reportedPressCount": None,
        "challenge": None,
        "failure": None,
        "diagnostic": None,
        "parametersObserved": False,
        "sceneAttributionCorroborated": False,
        **dict.fromkeys(_FLAGS, False),
    }
    with _lock(path):
        _persist(path, record)
        try:
            run = _Run(path, record, compiled, reader)
            states = run.pair(post=False)
            run.check()
            challenge = {
                "reviewHash": compiled.plan["reviewHash"],
                "label": LABEL,
                "beforeHash": _stable_observation(states[-1]),
                "nonce": uuid.uuid4().hex,
            }
            challenge["token"] = _hash(challenge)
            record.update(state="awaiting_human", challenge=challenge)
            _event(record, "challenge", deepcopy(challenge))
            _persist(path, record)
            _exclusive(directory / "checkpoint.json", record)
            return deepcopy(record)
        except BaseException as exc:
            return _unknown(path, record, exc)
        finally:
            if isinstance(reader, CoreExistingSceneReader):
                reader._before = None


def _read(path: Path) -> tuple[dict[str, object], _Compiled]:
    _safe(path)
    record = object_fields(
        decode_document(read_bounded(path, MAX_BYTES)), _RECORD_FIELDS, "journal"
    )
    if (
        record.get("schemaVersion") != JOURNAL_SCHEMA
        or record.get("state") != "awaiting_human"
        or record.get("journalHash") != _seal(record, "journalHash")
        or any(
            record.get(key) is not False
            for key in (*_FLAGS, "parametersObserved", "sceneAttributionCorroborated")
        )
    ):
        raise SceneTrialRefused("Seul checkpoint intact awaiting_human peut être consommé")
    plan_path = Path(_text(record["planPath"]))
    descriptor = _file_pin(plan_path)
    compiled = _compile(decode_document(read_bounded(plan_path, MAX_BYTES)))
    if descriptor["fileSha256"] != record["planFileHash"]:
        raise SceneTrialRefused("Plan modifié")
    compiled.pins[plan_path.resolve()] = str(record["planFileHash"])
    marker = _d(_pin(_file_pin(compiled.marker), compiled.pins))
    expected_marker = {
        key: record[key]
        for key in ("reviewHash", "planPath", "planFileHash", "journalDirectory", "authorization")
    }
    if (
        _hash(marker) != _hash(expected_marker)
        or path.name != "journal.json"
        or marker["journalDirectory"] != str(path.parent.resolve())
        or record["reviewHash"] != compiled.plan["reviewHash"]
        or record["mode"] != compiled.plan["mode"]
    ):
        raise SceneTrialRefused("Checkpoint copié ou réservation incohérente")
    _consent(record["authorization"], compiled.plan)
    checkpoint = _pin(_file_pin(path.parent / "checkpoint.json"), compiled.pins)
    if _hash(checkpoint) != _hash(record):
        raise SceneTrialRefused("Checkpoint déjà consommé ou événements ajoutés")
    events = record["events"]
    if not isinstance(events, list) or len(events) > 110:
        raise SceneTrialRefused("Événements hors budget")
    phase, reads, requests, observed = "read", 0, 0, []
    for i, raw in enumerate(events):
        event = object_fields(raw, "sequence kind data at", "event")
        if type(event["sequence"]) is not int or event["sequence"] != i:
            raise SceneTrialRefused("Événements désordonnés")
        _date(event["at"])
        kind, data = event["kind"], event["data"]
        if kind == "read_attempt" and phase == "read" and reads < 2 and data == "before":
            reads, phase = reads + 1, "capture"
        elif kind == "get_attempt" and phase == "capture":
            item = object_fields(data, "number path", "GET")
            requests += 1
            if type(item["number"]) is not int or item["number"] != requests or requests > 104:
                raise SceneTrialRefused("Compteur GET incohérent")
            _text(item["path"])
        elif kind == "capture" and phase == "capture":
            item = object_fields(data, "file hash", "capture")
            if item["file"] != f"capture-{reads - 1:02d}.json":
                raise SceneTrialRefused("Capture hors ordre")
            value = _pin(_file_pin(path.parent / str(item["file"])), compiled.pins)
            if _hash(value) != item["hash"]:
                raise SceneTrialRefused("Capture altérée")
            observed.append(_admissible(value, compiled.baseline, post=False))
            phase = "read" if reads == 1 else "challenge"
        elif kind == "challenge" and phase == "challenge" and i == len(events) - 1:
            challenge = object_fields(data, "reviewHash label beforeHash nonce token", "challenge")
            if (
                challenge["token"] != _seal(challenge, "token")
                or challenge["beforeHash"] != _stable_observation(observed[-1])
                or challenge["reviewHash"] != record["reviewHash"]
                or challenge["label"] != LABEL
                or _hash(challenge) != _hash(record["challenge"])
            ):
                raise SceneTrialRefused("Défi incohérent")
            _text(challenge["nonce"])
            phase = "done"
        else:
            raise SceneTrialRefused("Checkpoint sans double preuve / avec événement inattendu")
    if (
        phase != "done"
        or _hash([record["reads"], record["readRequests"], record["gestures"]])
        != _hash([2, requests, 0])
        or record["failure"] is not None
        or record["diagnostic"] is not None
        or record["reportedPressCount"] is not None
        or _stable_observation(observed[0]) != _stable_observation(observed[1])
    ):
        raise SceneTrialRefused("Preuves ou compteurs checkpoint incohérents")
    _pins(compiled)
    return record, compiled


def finish_existing_scene_observation(
    journal_path: Path,
    *,
    challenge_token: str,
    report: ScenePressReport,
    reader: SceneObservationReader,
) -> dict[str, object]:
    """Consume the one report before two post reads; any failure remains terminal.

    ``gestures`` counts admitted reports only. ``reportedPressCount`` and the raw
    report preserve declarations, including invalid counts; zero admitted reports
    never proves that no physical gesture occurred.
    """
    with _lock(journal_path):
        _safe(journal_path)
        record = object_fields(
            decode_document(read_bounded(journal_path, MAX_BYTES)), _RECORD_FIELDS, "journal"
        )
        if (
            record["state"] != "awaiting_human"
            or record["schemaVersion"] != JOURNAL_SCHEMA
            or record["journalHash"] != _seal(record, "journalHash")
            or record["journalDirectory"] != str(journal_path.parent.resolve())
            or journal_path.name != "journal.json"
        ):
            raise SceneTrialRefused("Checkpoint intact à son emplacement original requis")
        _reader(reader, record)
        if challenge_token != _d(record["challenge"])["token"]:
            raise SceneTrialRefused("Jeton de défi exact requis")
        claim = {
            "reviewHash": record["reviewHash"],
            "challengeToken": challenge_token,
            "journalDirectory": str(journal_path.parent.resolve()),
            "report": asdict(report),
        }
        # Consume before rechecking mutable source pins. Restoring a changed proof
        # or the previous journal can never renew this reported physical gesture.
        local_claim = journal_path.parent / "finish-consumed.json"
        claim_hash = _exclusive(local_claim, claim)
        report_stored = False
        try:
            audited, compiled = _read(journal_path)
            if _hash(audited) != _hash(record):
                raise SceneTrialRefused("Checkpoint modifié pendant son admission")
            global_claim = compiled.marker.with_name(".existing-scene6-gesture.consumed.json")
            compiled.pins[global_claim] = _exclusive(global_claim, claim)
            compiled.pins[local_claim.resolve()] = claim_hash
            record.update(
                state="observing_after",
                challenge=None,
                reportedPressCount=report.press_count if type(report.press_count) is int else None,
            )
            _event(record, "report", asdict(report))
            report_stored = True
            _persist(journal_path, record)
            _report(asdict(report))
            record["gestures"] = 1
            _persist(journal_path, record)
            run = _Run(journal_path, record, compiled, reader)
            states = run.pair(post=True)
            run.check()
            record.update(
                state="complete",
                parametersObserved=True,
                sceneAttributionCorroborated=all(_fs(s)["LastScene"] == 5 for s in states),
            )
            _event(
                record,
                "observed",
                {
                    "stableHash": _stable_observation(states[-1]),
                    "dirty": [state["dirty"] for state in states],
                },
            )
            _persist(journal_path, record)
            return deepcopy(record)
        except BaseException as exc:
            if not report_stored:
                record.update(
                    state="observing_after",
                    reportedPressCount=report.press_count
                    if type(report.press_count) is int
                    else None,
                )
                _event(record, "report", asdict(report))
            return _unknown(journal_path, record, exc)
        finally:
            if isinstance(reader, CoreExistingSceneReader):
                reader._before = None
