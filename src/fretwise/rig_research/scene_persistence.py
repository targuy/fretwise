"""One explicitly authorized Scratch save and two-load persistence experiment.

H12 proves only the reviewed rig configuration after an observed round trip.
There is no resume, retry, compensation, PUT, discard, gesture or power cycle.
Every uncertain outcome remains terminal, even when an effect probably happened.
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
from typing import Protocol, cast

from fretwise.rig_research import scene_finish, scene_witness
from fretwise.rig_research.dossier import decode_document, read_bounded, write_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import _safe, _stable_content
from fretwise.rig_research.scene_qualification import (
    MAX_BYTES,
    SceneTrialRefused,
    _backups,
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
from fretwise.rig_research.scene_witness import SceneWitnessReader

PLAN_SCHEMA = "headrush.scene-persistence.plan.v1"
JOURNAL_SCHEMA = "headrush.scene-persistence.journal.v1"
PROJECTION: dict[str, object] = {
    "always": ["snapshot.capturedAt", "snapshot.cpuPercent"],
    "afterReloadOnly": {
        "dirty": {"type": "boolean", "basis": "observation_only"},
        "footswitch": deepcopy(scene_witness.REPAIRED_ENVELOPE),
    },
    "allOtherFields": "exact",
    "doubleRead": "complete_state_stable_including_observed_indicators",
}
BUDGETS = {
    "save": 1,
    "loads": 2,
    "reads": 42,
    "puts": 0,
    "discard": 0,
    "gestures": 0,
    "compensation": 0,
    "postReads": 12,
    "postSeconds": 8,
}
METHODS: dict[str, dict[str, object]] = {
    "saveRig": {"argumentsMeta": [], "resultMeta": {"type": "boolean"}},
    "loadRigConfirm": {
        "argumentsMeta": [{"type": "string"}, {"type": "string"}],
        "resultMeta": {"type": "boolean"},
    },
}
SETTLE_INTERVAL_SECONDS = 0.25
_RIGS = "/Evil/API/Rigs"
_PLAN_FIELDS = (
    "schemaVersion mode reviewHash software parentFinishJournal baseline "
    "destinationBackup destinationAlternates methodMetadata operations projection budgets"
)
logger = logging.getLogger(__name__)


class ScenePersistenceTransport(Protocol):
    """Only complete reads and the three reviewed native method calls are exposed."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Read the full native state without mutation."""

    def invoke_operation(self, operation: dict[str, object]) -> object:
        """Issue the one exact reviewed operation and return its raw acknowledgement."""


class _Invoker(Protocol):
    def invoke(self, path: str, method: str, arguments: list[object]) -> object: ...


@dataclass(frozen=True)
class ScenePersistenceAuthorization:
    """New explicit consent to overwrite saved Scratch and make the two exact loads."""

    review_hash: str
    scope: str
    save_scratch_confirmed: bool
    two_loads_confirmed: bool
    operator: str


@dataclass
class _Persistence:
    plan: dict[str, object]
    scratch: dict[str, object]
    destination: dict[str, object]
    destination_alternates: list[dict[str, object]]
    operations: list[dict[str, object]]
    pins: dict[Path, str]
    parent_path: Path


def _software_paths() -> list[Path]:
    return [Path(__file__), Path(str(scene_finish.__file__)), *scene_witness._software_paths()]


def software_hashes() -> dict[str, str]:
    """Pin this experiment, the audited parent chain and native reader/client code."""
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


def _rig(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(state["snapshot"])["rig"])


def _operations(
    scratch: dict[str, object], destination: dict[str, object]
) -> list[dict[str, object]]:
    return [
        {"path": _RIGS, "method": "saveRig", "arguments": []},
        {"path": _RIGS, "method": "loadRigConfirm", "arguments": [_rig(destination)["id"], ""]},
        {"path": _RIGS, "method": "loadRigConfirm", "arguments": [_rig(scratch)["id"], ""]},
    ]


def _final_capture_paths(parent: dict[str, object], path: Path) -> list[Path]:
    captures = [
        _d(event["data"])
        for event in cast(list[dict[str, object]], parent["events"])
        if event["kind"] == "capture" and _d(event["data"])["action"] == "off_again"
    ]
    if len(captures) < 2:
        raise SceneTrialRefused("Deux captures finales du parent requises")
    return [(path.parent / str(item["file"])).resolve() for item in captures[-2:]]


def _project(raw: object, *, after_reload: bool) -> dict[str, object]:
    actual = _state(raw)
    if actual["dialogOpen"] is not False:
        raise SceneTrialRefused("Dialogue ouvert ou inconnu")
    if after_reload:
        fs = _d(_d(actual["snapshot"])["footswitch"])
        for key, spec in scene_witness.REPAIRED_ENVELOPE.items():
            value = fs.get(key)
            valid = (
                type(value) is int and value in cast(list[int], _d(spec)["values"])
                if key == "LastScene"
                else type(value) is bool
            )
            if not valid:
                raise SceneTrialRefused("Indicateur de rechargement hors enveloppe expérimentale")
            fs[key] = None
        actual["dirty"] = None
    return _stable_content(actual)


def _compile(value: object) -> _Persistence:
    plan = object_fields(value, _PLAN_FIELDS, "persistence")
    if (
        plan["schemaVersion"] != PLAN_SCHEMA
        or plan["mode"] not in ("fixture", "hardware")
        or plan["reviewHash"] != _seal(plan, "reviewHash")
    ):
        raise SceneTrialRefused("Nouvelle revue de sauvegarde et rechargement requise")
    software = software_hashes()
    for key, expected in (("software", software), ("projection", PROJECTION), ("budgets", BUDGETS)):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} différent de la revue")
    pins = {path.resolve(): software[path.name] for path in _software_paths()}
    for path in pins:
        _safe(path)
    parent = _d(_pin(plan["parentFinishJournal"], pins))
    parent_path = Path(_text(_d(plan["parentFinishJournal"])["path"]))
    audited, prior, scratch = scene_finish._read(parent_path)
    if (
        _hash(audited) != _hash(parent)
        or parent["state"] != "complete"
        or _hash([parent["gestures"], parent["nextStep"]]) != _hash([2, 2])
        or parent["challenge"] is not None
        or parent["failure"] is not None
        or parent["mode"] != plan["mode"]
        or scratch["dirty"] is not False
        or scratch["dialogOpen"] is not False
        or scene_finish._amp(scratch).get("On") is not False
        or _rig(scratch)["name"] != "#FW - SCRATCH"
    ):
        raise SceneTrialRefused("Parent terminé audité, Scratch exact ampli OFF, requis")
    pins.update(prior.pins)
    baselines = plan["baseline"]
    if (
        not isinstance(baselines, list)
        or len(baselines) != 2
        or [Path(_text(_d(pin)["path"])).resolve() for pin in baselines]
        != _final_capture_paths(parent, parent_path)
    ):
        raise SceneTrialRefused("Deux dernières captures réelles du parent obligatoires")
    first, second = [_state(_pin(pin, pins)) for pin in baselines]
    if _stable(first) != _stable(second) or _stable(first) != _stable(scratch):
        raise SceneTrialRefused("Départ différent de la dernière double preuve complète")
    destination = _backups(plan["destinationBackup"], pins)
    if (
        _rig(destination)["id"] == _rig(scratch)["id"]
        or _hash(_d(destination["snapshot"])["device"]) != _hash(_d(scratch["snapshot"])["device"])
        or destination["catalogHash"] != scratch["catalogHash"]
        or _hash(destination["library"]) != _hash(scratch["library"])
    ):
        raise SceneTrialRefused("Deux GUID distincts sur le même appareil/catalogue requis")
    library = {_d(row)["id"]: _d(row)["name"] for row in cast(list[object], scratch["library"])}
    if any(
        library.get(_rig(state)["id"]) != _rig(state)["name"] for state in (scratch, destination)
    ):
        raise SceneTrialRefused("GUID et nom doivent correspondre à la bibliothèque revue")
    alternate_pins = plan["destinationAlternates"]
    if not isinstance(alternate_pins, list) or len(alternate_pins) > 1:
        raise SceneTrialRefused("Au plus une autre paire historique explicite admise")
    alternates = [_backups(pair, pins) for pair in alternate_pins]
    for alternate in alternates:
        initial = _d(destination["chainProperties"]).get("EffectType4")
        variant = _d(alternate["chainProperties"]).get("EffectType4")
        if type(initial) is not int or type(variant) is not int or {initial, variant} != {0, 3}:
            raise SceneTrialRefused(
                "Seules les deux valeurs observées EffectType4 0/3 sont admises"
            )
        for state in (destination, alternate):
            row = next(
                row
                for row in cast(list[dict[str, object]], _d(state["snapshot"])["chain"])
                if row["slot"] == 4
            )
            if (
                row["moduleType"] != 0
                or row["module"] != "Empty Slot"
                or _d(state["chainProperties"])["ModuleType4"] != 0
            ):
                raise SceneTrialRefused(
                    "Variante EffectType4 admise seulement sur emplacement vide"
                )
        normalized = deepcopy(alternate)
        _d(normalized["chainProperties"])["EffectType4"] = initial
        if _stable(normalized) != _stable(destination):
            raise SceneTrialRefused("Autre différence dans la paire historique : refus")
    metadata = _d(_pin(plan["methodMetadata"], pins))
    methods = _d(metadata.get("x-methods"))
    for method, contract in METHODS.items():
        native = _d(methods.get(method))
        if _hash({key: native.get(key) for key in contract}) != _hash(contract):
            raise SceneTrialRefused("Métadonnées natives save/load absentes ou différentes")
    operations = _operations(scratch, destination)
    if _hash(plan["operations"]) != _hash(operations):
        raise SceneTrialRefused("Un saveScratch puis deux chargements exacts uniquement")
    # Validate declared transient domains in both complete archived rigs as well.
    for state in (scratch, destination, *alternates):
        _project(state, after_reload=True)
    return _Persistence(
        deepcopy(plan), scratch, destination, alternates, operations, pins, parent_path
    )


def prepare_scene_persistence_plan(
    *,
    parent_finish_journal: Path,
    destination_backup: tuple[Path, Path],
    method_metadata: Path,
    destination_alternates: tuple[tuple[Path, Path], ...] = (),
) -> dict[str, object]:
    """Build and validate a review using local evidence only; write and reserve nothing."""
    parent, _, scratch = scene_finish._read(parent_finish_journal)
    destination = _state(decode_document(read_bounded(destination_backup[0], MAX_BYTES)))
    plan: dict[str, object] = {
        "schemaVersion": PLAN_SCHEMA,
        "mode": parent["mode"],
        "software": software_hashes(),
        "parentFinishJournal": _file_pin(parent_finish_journal),
        "baseline": [
            _file_pin(path) for path in _final_capture_paths(parent, parent_finish_journal)
        ],
        "destinationBackup": [_file_pin(path) for path in destination_backup],
        "destinationAlternates": [
            [_file_pin(path) for path in pair] for pair in destination_alternates
        ],
        "methodMetadata": _file_pin(method_metadata),
        "operations": _operations(scratch, destination),
        "projection": deepcopy(PROJECTION),
        "budgets": dict(BUDGETS),
    }
    plan["reviewHash"] = _seal(plan, "reviewHash")
    _compile(plan)
    return plan


def validate_scene_persistence_plan(value: object) -> list[str]:
    """Check the entire pinned local proof chain without device I/O or reservations."""
    try:
        _compile(value)
    except (ValueError, KeyError, TypeError, OSError, UnicodeError) as exc:
        return [str(exc)]
    return []


class CoreScenePersistenceTransport:
    """Restrict injected dependencies to the exact save/load/load sequence once."""

    mode = "hardware"

    def __init__(
        self, reader: SceneWitnessReader, writer: _Invoker, plan: dict[str, object]
    ) -> None:
        """Validate local evidence only; construct no client and issue no network call."""
        compiled = _compile(plan)
        if compiled.plan["mode"] != self.mode or reader.mode != self.mode:
            raise SceneTrialRefused("Lecteur et plan matériel explicites requis")
        self._reader, self._writer = reader, writer
        self._operations, self._issued = deepcopy(compiled.operations), 0
        self._uncertain = False

    def read_state(self) -> dict[str, object]:
        """Delegate one complete passive capture."""
        return self._reader.read_state()

    def invoke_operation(self, operation: dict[str, object]) -> object:
        """Consume each exact call once before invocation, including lost replies."""
        if (
            self._uncertain
            or self._issued >= 3
            or _hash(operation) != _hash(self._operations[self._issued])
        ):
            raise SceneTrialRefused("Opération hors ordre, hors portée ou déjà consommée")
        self._issued += 1
        self._uncertain = True
        result = self._writer.invoke(
            str(operation["path"]),
            str(operation["method"]),
            deepcopy(cast(list[object], operation["arguments"])),
        )
        if result is not True:
            raise SceneTrialRefused("Acquittement strict true absent ; transport arrêté")
        self._uncertain = False
        return result


def _pins(compiled: _Persistence) -> None:
    for path, digest in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve, plan ou logiciel modifié pendant l'expérience")


def _capture(
    path: Path,
    record: dict[str, object],
    compiled: _Persistence,
    transport: ScenePersistenceTransport,
    label: str,
    expected: dict[str, object],
) -> dict[str, object]:
    _pins(compiled)
    count = cast(int, record["reads"])
    if count >= BUDGETS["reads"]:
        raise SceneTrialRefused("Budget de lectures épuisé")
    record["reads"] = count + 1
    _event(record, "read_attempt", label)
    _persist(path, record)
    raw = transport.read_state()
    target = path.parent / f"capture-{count:02d}.json"
    _safe(target)
    if target.exists():
        raise SceneTrialRefused("Capture existante : aucun rejeu")
    write_document(target, raw)
    try:
        differences: object = scene_witness._diff(expected, raw)
    except (ValueError, KeyError, TypeError):
        differences = None
    _event(
        record,
        "capture",
        {
            "label": label,
            "file": target.name,
            "hash": _hash(raw),
            "differences": differences,
        },
    )
    _persist(path, record)
    _pins(compiled)
    return raw


def _guard(
    path: Path,
    record: dict[str, object],
    compiled: _Persistence,
    transport: ScenePersistenceTransport,
    expected: dict[str, object],
    index: int,
) -> None:
    raw = [
        _capture(path, record, compiled, transport, f"guard:{index}", expected) for _ in range(2)
    ]
    if any(
        _stable(_state(item)) != _stable(expected)
        or item["dirty"] is not False
        or item["dialogOpen"] is not False
        for item in raw
    ):
        raise SceneTrialRefused("Garde complète différente ou instable avant effet")
    _event(record, "guard_verified", {"index": index, "stableHash": _stable(expected)})


def _load_safety(raw: object, expected: dict[str, object], previous: dict[str, object]) -> None:
    state = _d(raw)
    snap = _d(state.get("snapshot"))
    if (
        state.get("dialogOpen") is not False
        or type(state.get("dirty")) is not bool
        or _hash(snap.get("rig")) not in {_hash(_rig(expected)), _hash(_rig(previous))}
        or _hash(snap.get("device")) != _hash(_d(expected["snapshot"])["device"])
        or state.get("catalogHash") != expected["catalogHash"]
        or _hash(state.get("library")) != _hash(expected["library"])
    ):
        raise SceneTrialRefused("Publication : identité, métadonnées ou garde inconnue")


def _post(
    path: Path,
    record: dict[str, object],
    compiled: _Persistence,
    transport: ScenePersistenceTransport,
    expected: dict[str, object],
    previous: dict[str, object],
    index: int,
) -> dict[str, object]:
    started, last = time.monotonic(), None
    candidates = [expected, *compiled.destination_alternates] if index == 1 else [expected]
    projected = {_hash(_project(state, after_reload=index > 0)) for state in candidates}
    for attempt in range(BUDGETS["postReads"]):
        if time.monotonic() - started >= BUDGETS["postSeconds"]:
            break
        raw = _capture(path, record, compiled, transport, f"after:{index}", expected)
        _load_safety(raw, expected, previous)
        try:
            actual = _state(raw)
        except (ValueError, KeyError, TypeError):
            if index == 0:
                raise
            last = None  # A known-rig load may publish its raw chain in several steps.
        else:
            actual_projection = _hash(_project(actual, after_reload=index > 0))
            matches = actual_projection in projected
            if index == 0 and not matches:
                raise SceneTrialRefused("Sauvegarde : changement de contenu non revu")
            if matches and last is not None and _stable(last) == _stable(actual):
                if time.monotonic() - started > BUDGETS["postSeconds"]:
                    break
                _event(
                    record,
                    "post_verified",
                    {
                        "index": index,
                        "stableHash": _stable(actual),
                        "projectionHash": actual_projection,
                    },
                )
                return actual
            last = actual if matches else None
        if attempt < BUDGETS["postReads"] - 1:
            time.sleep(min(SETTLE_INTERVAL_SECONDS, max(0, 8 - (time.monotonic() - started))))
    raise SceneTrialRefused("État complet projeté non stable dans 12 lectures / 8 secondes")


def run_scene_persistence(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: ScenePersistenceAuthorization,
    transport: ScenePersistenceTransport,
) -> dict[str, object]:
    """Save once, observe departure and reload once; stop terminally on any uncertain effect."""
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw))
    if (
        authorization.review_hash != compiled.plan["reviewHash"]
        or authorization.scope != "scene_save_reload"
        or authorization.save_scratch_confirmed is not True
        or authorization.two_loads_confirmed is not True
        or transport.mode != compiled.plan["mode"]
    ):
        raise SceneTrialRefused("Nouvel accord exact saveScratch et deux chargements requis")
    _text(authorization.operator)
    digest = hashlib.sha256(raw).hexdigest()
    compiled.pins[plan_path.resolve()] = digest
    directory = journal_root / str(compiled.plan["reviewHash"])
    _safe(directory)
    marker: dict[str, object] = {
        "reviewHash": compiled.plan["reviewHash"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": digest,
        "journalDirectory": str(directory.resolve()),
        "authorization": asdict(authorization),
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    marker_path = compiled.parent_path.parent / ".scene-persistence.started.json"
    _safe(marker_path)
    encoded = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with marker_path.open("xb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused(
            "Expérience déjà réservée ; aucun nouveau budget par copie"
        ) from None
    compiled.pins[marker_path.resolve()] = hashlib.sha256(encoded).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        **marker,
        "schemaVersion": JOURNAL_SCHEMA,
        "mode": compiled.plan["mode"],
        "plan": compiled.plan,
        "state": "unknown",
        "events": [],
        "reads": 0,
        "save": 0,
        "loads": 0,
        "completed": 0,
        "pending": None,
        "failure": None,
        "puts": 0,
        "discard": 0,
        "gestures": 0,
        "compensation": 0,
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
        "powerCycleQualified": False,
        "persistenceAfterReloadObserved": False,
        "simulationPersistenceVerified": False,
        "persistenceScope": "reviewed_rig_configuration_after_save_and_two_loads_only",
    }
    with _lock(path):
        _persist(path, record)
        previous, stage, index = compiled.scratch, "guard", 0
        try:
            for index, operation in enumerate(compiled.operations):
                stage = "guard"
                _guard(path, record, compiled, transport, previous, index)
                _pins(compiled)
                stage = "invoke"
                record.update(pending={"index": index, "operation": deepcopy(operation)})
                record["save" if index == 0 else "loads"] = 1 if index == 0 else index
                _event(record, "invoke_attempt", deepcopy(record["pending"]))
                _persist(path, record)
                _pins(compiled)
                result = transport.invoke_operation(deepcopy(operation))
                if result is not True:
                    raise SceneTrialRefused("Acquittement strict true absent ; effet incertain")
                _event(record, "acknowledged", index)
                _persist(path, record)
                stage = "post"
                expected = compiled.destination if index == 1 else compiled.scratch
                previous = _post(path, record, compiled, transport, expected, previous, index)
                _pins(compiled)
                record.update(completed=index + 1, pending=None)
                _event(record, "completed", index)
                _persist(path, record)
            record.update(
                state="complete",
                persistenceAfterReloadObserved=compiled.plan["mode"] == "hardware",
                simulationPersistenceVerified=compiled.plan["mode"] == "fixture",
            )
            _event(
                record,
                "complete",
                {"configurationHash": _hash(_project(previous, after_reload=True))},
            )
            _persist(path, record)
        except BaseException as exc:
            record.update(
                state="unknown",
                persistenceAfterReloadObserved=False,
                simulationPersistenceVerified=False,
                failure={"stage": stage, "index": index, "reason": "not_proven"},
            )
            _event(record, "unknown", deepcopy(record["failure"]))
            _persist(path, record)
            logger.exception("Scene save/reload experiment stopped")
            if not isinstance(exc, Exception):
                raise
        return deepcopy(record)
