"""Separate read-only campaign for ON/OFF after one interrupted human OFF observation.

Changing dirty is recorded, never interpreted as saving or persistence. The old
unknown campaign stays terminal. Only this new plan and consent permit the two
remaining human reports; no device mutation capability is owned or invoked.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
import uuid
from copy import deepcopy
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import cast

from fretwise.rig_research import scene_witness as prior
from fretwise.rig_research.dossier import decode_document, read_bounded, write_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import _safe
from fretwise.rig_research.scene_qualification import (
    MAX_BYTES,
    SceneHumanObservation,
    SceneTrialRefused,
    _d,
    _event,
    _hash,
    _human_report,
    _lock,
    _persist,
    _pin,
    _seal,
    _stable,
    _state,
    _text,
)
from fretwise.rig_research.scene_witness import SceneWitnessReader

PLAN_SCHEMA = "headrush.scene-finish.plan.v1"
JOURNAL_SCHEMA = "headrush.scene-finish.journal.v1"
SEQUENCE = [{"action": "on", "On": True}, {"action": "off_again", "On": False}]
ENVELOPE = {
    "footswitch": deepcopy(prior.REPAIRED_ENVELOPE),
    "dirty": {"type": "boolean", "basis": "observation_only"},
}
BUDGETS = {
    "gestures": 2,
    "reads": 26,
    "puts": 0,
    "loads": 0,
    "save": 0,
    "discard": 0,
    "compensation": 0,
    "settleReads": 12,
    "settleSeconds": 8,
}
SETTLE_INTERVAL_SECONDS = 0.25
logger = logging.getLogger(__name__)
_PLAN_FIELDS = (
    "schemaVersion mode reviewHash software parentUnknownJournal parentReviewHash "
    "parentAuthorizationHash verifiedRepairJournal baseline metadata target access "
    "sequence envelope budgets"
)
_RECORD_FIELDS = (
    "schemaVersion mode planPath planFileHash plan reviewHash reservationHash authorization "
    "state nextStep challenge events gestures readCount failure nativeReady hardwareQualified "
    "persistenceQualified journalHash"
)
_MARKER_FIELDS = "reviewHash journalDirectory planPath planFileHash authorization reservationHash"


@dataclass(frozen=True)
class SceneFinishAuthorization:
    """New consent bound to this review and the immutable interrupted parent."""

    review_hash: str
    parent_review_hash: str
    scope: str
    physical_labels_confirmed: bool
    two_short_presses_confirmed: bool
    operator: str


@dataclass
class _Finish:
    plan: dict[str, object]
    baseline: dict[str, object]
    pins: dict[Path, str]
    parent_path: Path


def software_hashes() -> dict[str, str]:
    """Pin this observer and all reused auditors, helpers and native read-only code."""
    return {
        path.name: hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest()
        for path in [Path(__file__), *prior._software_paths()]
    }


def _amp(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(_d(state["snapshot"])["blocks"])["Amp"])


def _admissible(raw: object, baseline: dict[str, object]) -> dict[str, object]:
    actual = _state(raw)
    normalized = deepcopy(actual)
    fs = _d(_d(normalized["snapshot"])["footswitch"])
    base_fs = _d(_d(baseline["snapshot"])["footswitch"])
    for key, spec in prior.REPAIRED_ENVELOPE.items():
        value = fs.get(key)
        if not (
            type(value) is int and value in cast(list[int], _d(spec)["values"])
            if key == "LastScene"
            else type(value) is bool
        ):
            raise SceneTrialRefused("Indicateur hors enveloppe revue")
        fs[key] = deepcopy(base_fs[key])
    if type(_amp(actual).get("On")) is not bool or type(actual["dirty"]) is not bool:
        raise SceneTrialRefused("On/dirty doivent être des booléens observés")
    normalized["dirty"] = baseline["dirty"]
    _amp(normalized)["On"] = _amp(baseline)["On"]
    if _stable(normalized) != _stable(baseline):
        raise SceneTrialRefused("Écart complet hors On/dirty/indicateurs explicitement revus")
    return actual


def _compile(value: object) -> _Finish:
    plan = object_fields(value, _PLAN_FIELDS, "finish")
    if (
        plan["schemaVersion"] != PLAN_SCHEMA
        or plan["mode"] not in ("fixture", "hardware")
        or plan["reviewHash"] != _seal(plan, "reviewHash")
    ):
        raise SceneTrialRefused("Nouvelle revue finish distincte requise")
    software = software_hashes()
    for key, expected in (
        ("software", software),
        ("sequence", SEQUENCE),
        ("envelope", ENVELOPE),
        ("budgets", BUDGETS),
    ):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} hors périmètre")
    pins = {
        path.resolve(): software[path.name] for path in [Path(__file__), *prior._software_paths()]
    }
    parent = _d(_pin(plan["parentUnknownJournal"], pins))
    parent_path = Path(_text(_d(plan["parentUnknownJournal"])["path"]))
    audited, compiled, _ = prior._read(parent_path)
    if (
        _hash(parent) != _hash(audited)
        or compiled.plan["schemaVersion"] != prior.REPAIRED_PLAN_SCHEMA
        or parent["state"] != "unknown"
        or parent["challenge"] is not None
        or _hash([parent["gestures"], parent["readCount"], parent["nextStep"]]) != _hash([1, 3, 0])
        or parent["failure"] != "observation_not_proven"
        or plan["parentReviewHash"] != parent["reviewHash"]
        or plan["parentAuthorizationHash"] != _hash(parent["authorization"])
        or plan["mode"] != parent["mode"]
    ):
        raise SceneTrialRefused("Parent attendu : premier OFF rapporté, observation interrompue")
    pins.update(compiled.pins)
    events = cast(list[dict[str, object]], parent["events"])
    if len(events) != 10 or [event["kind"] for event in events[-4:]] != [
        "report",
        "read_attempt",
        "capture",
        "unknown",
    ]:
        raise SceneTrialRefused("Preuve exacte du premier OFF manquante")
    _human_report(events[-4]["data"], "off", compiled.plan)
    item = object_fields(events[-2]["data"], "action file hash deltas", "parent capture")
    if item["action"] != "off" or item["file"] != "capture-02.json":
        raise SceneTrialRefused("Capture du premier OFF requise")
    raw = read_bounded(parent_path.parent / "capture-02.json", MAX_BYTES)
    observed = _state(decode_document(raw))
    if item["hash"] != _hash(observed):
        raise SceneTrialRefused("Capture OFF modifiée")
    expected = deepcopy(compiled.baseline)
    expected["dirty"] = False
    _amp(expected)["On"] = False
    _d(_d(expected["snapshot"])["footswitch"]).update(LastScene=6, SceneActive7=True)
    baselines = plan["baseline"]
    if not isinstance(baselines, list) or len(baselines) != 2:
        raise SceneTrialRefused("Deux captures de réconciliation requises")
    paths = [Path(_text(_d(pin)["path"])).resolve() for pin in baselines]
    first, second = [_state(_pin(pin, pins)) for pin in baselines]
    dates = [
        datetime.fromisoformat(_text(_d(state["snapshot"])["capturedAt"]))
        for state in (observed, first, second)
    ]
    if (
        paths[0] == paths[1]
        or any(path in compiled.pins for path in paths)
        or any(date.tzinfo is None or date.utcoffset() is None for date in dates)
        or not dates[0] < dates[1] < dates[2]
    ):
        raise SceneTrialRefused("Deux réconciliations distinctes postérieures au parent requises")
    if any(_stable(state) != _stable(expected) for state in (first, second, observed)):
        raise SceneTrialRefused("Réconciliation différente des quatre changements OFF observés")
    for key in ("verifiedRepairJournal", "metadata", "target", "access"):
        if _hash(plan[key]) != _hash(compiled.plan[key]):
            raise SceneTrialRefused(f"Origine ou accès {key} différent du parent audité")
    access = _d(plan["access"])
    if access["bank"] != "A" or access["offButton"] != "2" or access["onButton"] != "3":
        raise SceneTrialRefused("Constat physique OFF2/ON3 requis")
    prior._metadata(plan, first, pins, prior.REPAIRED_ENVELOPE)
    _admissible(first, first)
    return _Finish(deepcopy(plan), first, pins, parent_path)


def validate_scene_finish_plan(value: object) -> list[str]:
    """Validate pinned local evidence without reading a device or reserving gestures."""
    try:
        _compile(value)
    except (ValueError, OSError, KeyError, TypeError, UnicodeError) as exc:
        return [str(exc)]
    return []


def _pins(compiled: _Finish) -> None:
    for path, digest in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve, plan ou logiciel modifié pendant observation")


def _consent(value: object, plan: dict[str, object]) -> dict[str, object]:
    consent = object_fields(
        value,
        "review_hash parent_review_hash scope physical_labels_confirmed "
        "two_short_presses_confirmed operator",
        "consent",
    )
    if (
        consent["review_hash"] != plan["reviewHash"]
        or consent["parent_review_hash"] != plan["parentReviewHash"]
        or consent["scope"] != "scene_finish_witness"
        or consent["physical_labels_confirmed"] is not True
        or consent["two_short_presses_confirmed"] is not True
    ):
        raise SceneTrialRefused("Nouvel accord exact pour les deux appuis restants requis")
    _text(consent["operator"])
    return consent


def _capture(
    path: Path,
    record: dict[str, object],
    compiled: _Finish,
    reader: SceneWitnessReader,
    action: str,
    previous: dict[str, object],
) -> dict[str, object]:
    _pins(compiled)
    count = cast(int, record["readCount"])
    if count >= BUDGETS["reads"]:
        raise SceneTrialRefused("Budget de lectures épuisé")
    record["readCount"] = count + 1
    _event(record, "read_attempt", action)
    _persist(path, record)
    raw = reader.read_state()
    target = path.parent / f"capture-{count:02d}.json"
    _safe(target)
    if target.exists():
        raise SceneTrialRefused("Capture existante, aucun rejeu")
    write_document(target, raw)
    try:
        deltas: object = prior._diff(previous, raw)
    except (ValueError, KeyError, TypeError):
        deltas = None
    _event(
        record,
        "capture",
        {
            "action": action,
            "file": target.name,
            "hash": _hash(raw),
            "deltas": deltas,
        },
    )
    _persist(path, record)
    _pins(compiled)
    return raw


def _observe(
    path: Path,
    record: dict[str, object],
    compiled: _Finish,
    reader: SceneWitnessReader,
    action: str,
    previous: dict[str, object],
) -> dict[str, object]:
    initial = action == "initial"
    on = False if initial else SEQUENCE[cast(int, record["nextStep"])]["On"]
    started, last = time.monotonic(), None
    for index in range(2 if initial else BUDGETS["settleReads"]):
        if time.monotonic() - started >= BUDGETS["settleSeconds"]:
            break
        actual = _admissible(
            _capture(path, record, compiled, reader, action, previous), compiled.baseline
        )
        if initial and _stable(actual) != _stable(compiled.baseline):
            raise SceneTrialRefused("Départ différent de la réconciliation revue")
        matches = _amp(actual)["On"] is on and time.monotonic() - started <= 8
        if matches and last is not None and _stable(last) == _stable(actual):
            _event(
                record,
                "observed",
                {
                    "action": action,
                    "stableHash": _stable(actual),
                    "deltas": prior._diff(previous, actual),
                },
            )
            return actual
        last = actual if matches else None
        if not initial and index < 11:
            time.sleep(min(SETTLE_INTERVAL_SECONDS, max(0, 8 - (time.monotonic() - started))))
    raise SceneTrialRefused("État complet attendu non stable dans 12 lectures / 8 secondes")


def _challenge(record: dict[str, object], state: dict[str, object]) -> None:
    challenge: dict[str, object] = {
        "action": SEQUENCE[cast(int, record["nextStep"])]["action"],
        "reviewHash": record["reviewHash"],
        "beforeStateHash": _stable(state),
        "sequence": len(cast(list[object], record["events"])),
        "nonce": uuid.uuid4().hex,
    }
    challenge["token"] = _hash(challenge)
    record.update(state="awaiting_" + str(challenge["action"]), challenge=challenge)
    _event(record, "challenge", deepcopy(challenge))


def _read(path: Path) -> tuple[dict[str, object], _Finish, dict[str, object]]:
    _safe(path)
    record = object_fields(
        decode_document(read_bounded(path, MAX_BYTES)), _RECORD_FIELDS, "journal"
    )
    if (
        record["schemaVersion"] != JOURNAL_SCHEMA
        or record["journalHash"] != _seal(record, "journalHash")
        or any(
            record[key] is not False
            for key in ("nativeReady", "hardwareQualified", "persistenceQualified")
        )
    ):
        raise SceneTrialRefused("Journal finish altéré ou promu")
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
    compiled.pins[plan_path.resolve()] = str(record["planFileHash"])
    _consent(record["authorization"], compiled.plan)
    marker_path = compiled.parent_path.parent / ".scene-finish.started.json"
    _safe(marker_path)
    raw = read_bounded(marker_path, MAX_BYTES)
    marker = object_fields(decode_document(raw), _MARKER_FIELDS, "reservation")
    if (
        marker["reservationHash"] != _seal(marker, "reservationHash")
        or marker["planPath"] != str(plan_path.resolve())
        or marker["journalDirectory"] != str(path.parent.resolve())
        or path.name != "journal.json"
        or any(
            _hash(marker[key]) != _hash(record[key])
            for key in (
                "reviewHash",
                "planPath",
                "planFileHash",
                "authorization",
                "reservationHash",
            )
        )
    ):
        raise SceneTrialRefused("Journal hors réservation d'origine")
    compiled.pins[marker_path.resolve()] = hashlib.sha256(raw).hexdigest()
    return record, compiled, _audit(path, record, compiled)


def _audit(path: Path, record: dict[str, object], compiled: _Finish) -> dict[str, object]:
    events = record["events"]
    if not isinstance(events, list) or len(events) > 80:
        raise SceneTrialRefused("Événements non bornés")
    current, action, phase = deepcopy(compiled.baseline), "initial", "capture"
    captures: list[dict[str, object]] = []
    pending, reads, gestures, completed = False, 0, 0, 0
    challenge: object = None
    for index, raw in enumerate(events):
        event = object_fields(raw, "sequence kind data at", "event")
        if type(event["sequence"]) is not int or event["sequence"] != index:
            raise SceneTrialRefused("Ordre des événements modifié")
        _text(event["at"])
        kind, data = event["kind"], event["data"]
        if kind == "unknown":
            if index != len(events) - 1 or data != "observation_not_proven":
                raise SceneTrialRefused("Incertitude non terminale")
            phase, challenge = "unknown", None
            break
        if kind == "read_attempt" and phase == "capture" and not pending and data == action:
            reads, pending = reads + 1, True
        elif kind == "capture" and phase == "capture" and pending:
            item = object_fields(data, "action file hash deltas", "capture")
            if item["action"] != action or item["file"] != f"capture-{reads - 1:02d}.json":
                raise SceneTrialRefused("Capture hors phase")
            target = path.parent / str(item["file"])
            _safe(target)
            payload = read_bounded(target, MAX_BYTES)
            observed = _d(decode_document(payload))
            try:
                deltas: object = prior._diff(current, observed)
            except (ValueError, KeyError, TypeError):
                deltas = None
            if item["hash"] != _hash(observed) or _hash(item["deltas"]) != _hash(deltas):
                raise SceneTrialRefused("Capture ou différences modifiées")
            compiled.pins[target.resolve()] = hashlib.sha256(payload).hexdigest()
            captures.append(observed)
            pending = False
            if len(captures) > (2 if action == "initial" else 12):
                raise SceneTrialRefused("Budget par geste dépassé")
        elif kind == "observed" and phase == "capture" and not pending:
            item = object_fields(data, "action stableHash deltas", "observed")
            if len(captures) < 2 or item["action"] != action:
                raise SceneTrialRefused("Double preuve absente")
            for observed in captures:
                _admissible(observed, compiled.baseline)
            first, second = captures[-2:]
            on = False if action == "initial" else SEQUENCE[completed]["On"]
            if (
                _stable(first) != _stable(second)
                or item["stableHash"] != _stable(second)
                or _amp(second)["On"] is not on
                or _hash(item["deltas"]) != _hash(prior._diff(current, second))
                or (action == "initial" and _stable(second) != _stable(compiled.baseline))
            ):
                raise SceneTrialRefused("État final ou différences non prouvés")
            current, captures = second, []
            completed += 0 if action == "initial" else 1
            phase = "complete" if completed == 2 else "challenge"
        elif kind == "challenge" and phase == "challenge":
            item = object_fields(
                data, "action reviewHash beforeStateHash sequence nonce token", "challenge"
            )
            action = str(SEQUENCE[completed]["action"])
            if (
                item["action"] != action
                or item["reviewHash"] != record["reviewHash"]
                or type(item["sequence"]) is not int
                or item["sequence"] != index
                or item["beforeStateHash"] != _stable(current)
                or item["token"] != _seal(item, "token")
            ):
                raise SceneTrialRefused("Défi modifié")
            _text(item["nonce"])
            challenge, phase = item, "awaiting_" + action
        elif kind == "report" and phase == "awaiting_" + action:
            _human_report(data, action, compiled.plan)
            gestures += 1
            phase, challenge = "capture", None
        else:
            raise SceneTrialRefused("Événement sans précondition démontrée")
    if (
        _hash([record["readCount"], record["gestures"], record["nextStep"]])
        != _hash([reads, gestures, completed])
        or reads > 26
        or gestures > 2
        or record["state"] != ("unknown" if phase in ("capture", "challenge") else phase)
        or _hash(record["challenge"]) != _hash(challenge)
        or record["failure"] != ("observation_not_proven" if phase == "unknown" else None)
    ):
        raise SceneTrialRefused("Résumé différent des preuves ordonnées")
    return current


def start_scene_finish(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: SceneFinishAuthorization,
    reader: SceneWitnessReader,
) -> dict[str, object]:
    """Reserve one campaign, observe the exact baseline and persist an ON challenge."""
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw))
    consent = _consent(asdict(authorization), compiled.plan)
    if reader.mode != compiled.plan["mode"]:
        raise SceneTrialRefused("Lecteur fixture/matériel différent")
    digest = hashlib.sha256(raw).hexdigest()
    compiled.pins[plan_path.resolve()] = digest
    directory = journal_root / str(compiled.plan["reviewHash"])
    _safe(directory)
    marker: dict[str, object] = {
        "reviewHash": compiled.plan["reviewHash"],
        "journalDirectory": str(directory.resolve()),
        "planPath": str(plan_path.resolve()),
        "planFileHash": digest,
        "authorization": consent,
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    marker_path = compiled.parent_path.parent / ".scene-finish.started.json"
    _safe(marker_path)
    data = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with marker_path.open("xb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused("Campagne déjà réservée ; aucun nouveau budget") from None
    compiled.pins[marker_path.resolve()] = hashlib.sha256(data).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        **{key: value for key, value in marker.items() if key != "journalDirectory"},
        "schemaVersion": JOURNAL_SCHEMA,
        "mode": compiled.plan["mode"],
        "plan": compiled.plan,
        "state": "unknown",
        "nextStep": 0,
        "challenge": None,
        "events": [],
        "gestures": 0,
        "readCount": 0,
        "failure": None,
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
    }
    with _lock(path):
        _persist(path, record)
        try:
            _observe(path, record, compiled, reader, "initial", compiled.baseline)
            _pins(compiled)
            _challenge(record, compiled.baseline)
            _persist(path, record)
        except BaseException as exc:
            result = prior._unknown(path, record)
            logger.exception("Scene finish initial observation stopped")
            if not isinstance(exc, Exception):
                raise
            return result
    return deepcopy(record)


def observe_scene_finish(
    journal_path: Path,
    *,
    checkpoint_token: str,
    human_report: SceneHumanObservation,
    reader: SceneWitnessReader,
) -> dict[str, object]:
    """Record one real human report and corroborate it through complete read-only observations."""
    with _lock(journal_path):
        record, compiled, previous = _read(journal_path)
        events = cast(list[dict[str, object]], record["events"])
        challenge = _d(record["challenge"])
        if (
            reader.mode != compiled.plan["mode"]
            or not events
            or events[-1]["kind"] != "challenge"
            or _hash(events[-1]["data"]) != _hash(challenge)
            or record["state"] != "awaiting_" + human_report.action
            or checkpoint_token != challenge.get("token")
        ):
            raise SceneTrialRefused("Défi absent, périmé ou incertain")
        _human_report(asdict(human_report), str(challenge["action"]), compiled.plan)
        try:
            _pins(compiled)
            record.update(
                state="unknown", challenge=None, gestures=cast(int, record["gestures"]) + 1
            )
            _event(record, "report", asdict(human_report))
            _persist(journal_path, record)
            current = _observe(
                journal_path, record, compiled, reader, human_report.action, previous
            )
            record["nextStep"] = cast(int, record["nextStep"]) + 1
            _pins(compiled)
            if record["nextStep"] == 2:
                record["state"] = "complete"
            else:
                _challenge(record, current)
            _persist(journal_path, record)
        except BaseException as exc:
            result = prior._unknown(journal_path, record)
            logger.exception("Scene finish reported gesture observation stopped")
            if not isinstance(exc, Exception):
                raise
            return result
        return deepcopy(record)
