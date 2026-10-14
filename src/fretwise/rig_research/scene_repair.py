"""One reviewed two-PUT scene configuration repair, with no resume or compensation.

The physical placement of assignments 7/8 remains a hypothesis. Configuration
readback proves only the complete observed native properties, never that a
physical button recalls a scene. No gesture, load, save or discard is exposed.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import time
from copy import deepcopy
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Protocol, cast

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
    _sha,
    _stable,
    _state,
    _text,
)

PLAN_SCHEMA = "headrush.scene-repair.plan.v1"
JOURNAL_SCHEMA = "headrush.scene-repair.journal.v1"
_AMP = "/Evil/Engine/Patch/Amp"
_FS = "/Evil/Engine/FootSwitch"
MAPPING = {
    "offAssignment": 7,
    "onAssignment": 8,
    "bank": "A",
    "offPosition": "central2",
    "onPosition": "central3",
    "basis": "hypothesis",
}
PUBLICATION = {
    "FootSwitchText7": "FW QA OFF",
    "FootSwitchText8": "FW QA ON",
    "FootSwitchColour7": 1,
    "FootSwitchColour8": 1,
}
BUDGETS = {
    "puts": 2,
    "reads": 28,
    "gestures": 0,
    "loads": 0,
    "save": 0,
    "discard": 0,
    "compensation": 0,
    "postReads": 12,
    "postSeconds": 8,
}
SETTLE_INTERVAL_SECONDS = 0.25
logger = logging.getLogger(__name__)


class SceneRepairTransport(Protocol):
    """Only the two reviewed property PUTs and complete reads are available."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Read the full headrush.load-observation.v1 state."""

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        """Issue a single exact property payload; acknowledgement does not prove its effect."""


class _Reader(Protocol):
    mode: str

    def read_state(self) -> dict[str, object]: ...


class _PropertyWriter(Protocol):
    # Deliberately no invoke method, client constructor or rig-loading capability.
    def set_properties(self, path: str, values: dict[str, object]) -> None: ...


@dataclass(frozen=True)
class SceneRepairAuthorization:
    """Explicit new authorization for this exact two-PUT repair review."""

    review_hash: str
    scope: str
    two_puts_confirmed: bool
    operator: str


@dataclass
class _Repair:
    plan: dict[str, object]
    baseline: dict[str, object]
    expected: list[dict[str, object]]
    operations: list[dict[str, object]]
    pins: dict[Path, str]
    anchor: Path


def _software_paths() -> list[Path]:
    directory = Path(__file__).parent
    return [
        directory / name
        for name in (
            "scene_repair.py",
            "scene_qualification.py",
            "qualification.py",
            "scene_reader.py",
            "dossier.py",
            "history.py",
            "resources.py",
        )
    ] + [
        directory.parent / "devices" / "headrush_core" / name
        for name in ("client.py", "snapshot.py")
    ]


def software_hashes() -> dict[str, str]:
    """Return observer, writer-boundary and reused helper file identities for a review."""
    return {
        path.name: hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest()
        for path in _software_paths()
    }


def _operations(slot: int) -> list[dict[str, object]]:
    return [
        {"path": _AMP, "values": {"On": True}},
        {
            "path": _FS,
            "values": {
                "UserFootSwitchText1": "",
                "UserFootSwitchText2": "",
                f"Scene1_{slot}_Mode": 0,
                f"Scene2_{slot}_Mode": 0,
                "ModeNew7": 2,
                "ModeNew8": 2,
                "UserFootSwitchText7": "FW QA OFF",
                "UserFootSwitchText8": "FW QA ON",
                f"Scene7_{slot}_Mode": 2,
                f"Scene8_{slot}_Mode": 1,
            },
        },
    ]


def _fs(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(state["snapshot"])["footswitch"])


def _amp(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(_d(state["snapshot"])["blocks"])["Amp"])


def _meta_value(raw: object, value: object) -> None:
    meta = _d(raw)
    expected_type = {bool: "boolean", int: "integer", str: "string"}.get(type(value))
    if meta.get("type") != expected_type or expected_type is None:
        raise SceneTrialRefused("Type natif de propriété non établi")
    if type(value) is int:
        bounds = [meta.get(key) for key in ("minimum", "maximum")]
        if any(
            type(bound) not in (int, float) or not math.isfinite(cast(float, bound))
            for bound in bounds
        ):
            raise SceneTrialRefused("Bornes natives entières absentes")
        if not cast(float, bounds[0]) <= value <= cast(float, bounds[1]):
            raise SceneTrialRefused("Valeur hors bornes natives")


def _compile_repair(value: object) -> _Repair:
    plan = object_fields(
        value,
        "schemaVersion mode reviewHash software baseline originalScratch "
        "metadata target mapping operations publication budgets",
        "repair",
    )
    if plan["schemaVersion"] != PLAN_SCHEMA or plan["mode"] not in ("fixture", "hardware"):
        raise SceneTrialRefused("Plan réparation distinct requis")
    if _sha(plan["reviewHash"]) != _seal(plan, "reviewHash"):
        raise SceneTrialRefused("Revue modifiée")
    software = software_hashes()
    for key, expected in (
        ("software", software),
        ("mapping", MAPPING),
        ("publication", PUBLICATION),
        ("budgets", BUDGETS),
    ):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} différent du périmètre permis")
    pins = {path.resolve(): software[path.name] for path in _software_paths()}
    for path in pins:
        _safe(path)
    original = _backups(plan["originalScratch"], pins)
    snap = _d(original["snapshot"])
    if _d(snap["rig"])["name"] != "#FW - SCRATCH" or _amp(original).get("On") is not True:
        raise SceneTrialRefused("Sauvegarde Scratch original, ampli allumé, requise")
    target = object_fields(plan["target"], "module path slot", "target")
    slot = target["slot"]
    if (
        target["module"] != "Amp"
        or target["path"] != _AMP
        or type(slot) is not int
        or not 1 <= slot <= 14
    ):
        raise SceneTrialRefused("Cible Amp.On existante requise")
    row = next(row for row in cast(list[dict[str, object]], snap["chain"]) if row["slot"] == slot)
    if row["module"] != "Amp" or row["moduleType"] == 0:
        raise SceneTrialRefused("Amp absent du slot revu")
    original_fs = _fs(original)
    for index in (1, 2, 7, 8):
        neutral = {
            f"Module{index}": "Unassigned",
            f"Operation{index}": "",
            f"ModeNew{index}": 0,
            f"UserFootSwitchText{index}": "",
            f"FootSwitchText{index}": "",
            f"FootSwitchColour{index}": -1,
            f"SceneNumberOfStates{index}": 1,
            f"SceneState{index}": 0,
            f"SceneDoubleSwitch{index}": 0,
            f"ScenePathSwitch{index}": 0,
            f"SceneExtAmp{index}": 0,
            f"SceneMIDIOut{index}": "",
        }
        for item in cast(list[dict[str, object]], snap["chain"]):
            n = item["slot"]
            neutral.update(
                {
                    f"Scene{index}_{n}_Mode": 0,
                    f"Scene{index}_{n}_Effect": item["module"],
                    f"Scene{index}Slot{n}Preset": "" if item["moduleType"] == 0 else "No Preset",
                }
            )
        if any(
            key not in original_fs or _hash(original_fs[key]) != _hash(expected)
            for key, expected in neutral.items()
        ):
            raise SceneTrialRefused("Assignation originale non neutre ; aucune remise implicite")
    raw_baselines = plan["baseline"]
    if not isinstance(raw_baselines, list) or len(raw_baselines) != 2:
        raise SceneTrialRefused("Deux captures actuelles distinctes requises")
    paths = [Path(_text(_d(pin).get("path"))).resolve() for pin in raw_baselines]
    if paths[0] == paths[1] or paths[0].parent != paths[1].parent:
        raise SceneTrialRefused("Deux fichiers distincts dans un dossier de preuve commun requis")
    first, second = [_state(_pin(pin, pins)) for pin in raw_baselines]
    baseline = deepcopy(original)
    baseline["dirty"] = True
    _amp(baseline)["On"] = False
    _fs(baseline).update(
        {
            "UserFootSwitchText1": "FW QA OFF",
            "UserFootSwitchText2": "FW QA ON",
            f"Scene1_{slot}_Mode": 2,
            f"Scene2_{slot}_Mode": 1,
        }
    )
    if _stable(first) != _stable(second) or _stable(first) != _stable(baseline):
        raise SceneTrialRefused("Baseline différente des seuls résidus revus")
    operations = _operations(slot)
    if _hash(plan["operations"]) != _hash(operations):
        raise SceneTrialRefused("Les deux payloads exacts sont obligatoires")
    metadata = object_fields(plan["metadata"], "device amp footswitch", "metadata")
    if _hash(metadata["device"]) != _hash(snap["device"]):
        raise SceneTrialRefused("Métadonnées appareil/firmware différentes")
    amp_meta = _d(_d(_pin(metadata["amp"], pins)).get("properties"))
    fs_meta = _d(_d(_pin(metadata["footswitch"], pins)).get("properties"))
    _meta_value(amp_meta.get("On"), True)
    for key, after in {**_d(operations[1]["values"]), **PUBLICATION}.items():
        _meta_value(fs_meta.get(key), after)
        _meta_value(fs_meta.get(key), _fs(first)[key])
    for index in (7, 8):
        if _d(_d(fs_meta[f"ModeNew{index}"]).get("x-options")).get("strings") != [
            "Toggle",
            "Hold",
            "Scene",
        ]:
            raise SceneTrialRefused("Enum native Scene non établie")
    amp_on = deepcopy(first)
    _amp(amp_on)["On"] = True
    configured = deepcopy(amp_on)
    _fs(configured).update(_d(operations[1]["values"]))
    _fs(configured).update(PUBLICATION)
    return _Repair(deepcopy(plan), first, [amp_on, configured], operations, pins, paths[0].parent)


def validate_scene_repair_plan(value: object) -> list[str]:
    """Validate local evidence and exact changes without any device access."""
    try:
        _compile_repair(value)
    except (ValueError, OSError, KeyError, TypeError, UnicodeError, StopIteration) as exc:
        return [str(exc)]
    return []


class CoreSceneRepairTransport:
    """Constrain supplied hardware dependencies to the two reviewed property calls."""

    mode = "hardware"

    def __init__(self, reader: _Reader, writer: _PropertyWriter, plan: dict[str, object]) -> None:
        """Validate local files only; construct no client and perform no network I/O."""
        compiled = _compile_repair(plan)
        if reader.mode != self.mode or plan["mode"] != self.mode:
            raise SceneTrialRefused("Lecteur et plan matériel explicites requis")
        self._reader, self._writer = reader, writer
        self._operations = deepcopy(compiled.operations)
        self._issued = 0

    def read_state(self) -> dict[str, object]:
        """Read the complete native state through the supplied read-only dependency."""
        return self._reader.read_state()

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        """Consume one exact ordered payload once, including after a lost response."""
        operation = {"path": path, "values": values}
        if self._issued >= 2 or _hash(operation) != _hash(self._operations[self._issued]):
            raise SceneTrialRefused("PUT hors ordre/périmètre ou déjà consommé")
        self._issued += 1
        self._writer.set_properties(path, deepcopy(values))


def _pins(compiled: _Repair) -> None:
    for path, digest in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve ou logiciel modifié pendant réparation")


def _diff(before: object, after: object, path: str = "state") -> list[dict[str, object]]:
    if isinstance(before, dict) and isinstance(after, dict) and before.keys() == after.keys():
        return [
            row
            for key in sorted(before)
            for row in _diff(before[key], after[key], path + "." + key)
        ]
    if isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        return [
            row
            for i, (a, b) in enumerate(zip(before, after, strict=True))
            for row in _diff(a, b, f"{path}[{i}]")
        ]
    return (
        [] if _hash(before) == _hash(after) else [{"path": path, "before": before, "after": after}]
    )


def _capture(
    path: Path,
    record: dict[str, object],
    transport: SceneRepairTransport,
    expected: dict[str, object],
    label: str,
) -> dict[str, object]:
    count = cast(int, record["reads"])
    if count >= BUDGETS["reads"]:
        raise SceneTrialRefused("Budget de lectures épuisé")
    record["reads"] = count + 1
    _event(record, "read_attempt", label)
    _persist(path, record)
    raw = transport.read_state()
    filename = f"capture-{count:02d}.json"
    target = path.parent / filename
    _safe(target)
    if target.exists():
        raise SceneTrialRefused("Capture existante : aucun rejeu")
    write_document(target, raw)
    try:
        differences: object = _diff(_stable_content(expected), _stable_content(raw))
    except (ValueError, TypeError, KeyError):
        differences = None
    _event(
        record,
        "capture",
        {"label": label, "file": filename, "hash": _hash(raw), "differences": differences},
    )
    _persist(path, record)
    return raw


def _guard(
    path: Path,
    record: dict[str, object],
    transport: SceneRepairTransport,
    expected: dict[str, object],
    label: str,
) -> None:
    # Persist both raw returns before validating either one.
    raw = [_capture(path, record, transport, expected, label) for _ in range(2)]
    if any(_stable(_state(item)) != _stable(expected) for item in raw):
        raise SceneTrialRefused("Garde complète différente ou instable")
    _event(record, "guard_verified", {"label": label, "stableHash": _stable(expected)})


def _partial(
    raw: object, before: dict[str, object], after: dict[str, object], index: int, compiled: _Repair
) -> dict[str, object]:
    actual = _state(raw)
    normalized = deepcopy(actual)
    target, old, final = (
        (_amp(normalized), _amp(before), _amp(after))
        if index == 0
        else (_fs(normalized), _fs(before), _fs(after))
    )
    keys = ["On"] if index == 0 else [*_d(compiled.operations[1]["values"]), *PUBLICATION]
    for key in keys:
        if key not in target or _hash(target[key]) not in {_hash(old[key]), _hash(final[key])}:
            raise SceneTrialRefused("Publication hors valeurs avant/après revues")
        target[key] = deepcopy(old[key])
    if _stable(normalized) != _stable(before):
        raise SceneTrialRefused("Écart complet hors publication explicitement revue")
    return actual


def _post(
    path: Path,
    record: dict[str, object],
    transport: SceneRepairTransport,
    before: dict[str, object],
    compiled: _Repair,
    index: int,
) -> None:
    after = compiled.expected[index]
    started, matches = time.monotonic(), 0
    for attempt in range(BUDGETS["postReads"]):
        if time.monotonic() - started >= BUDGETS["postSeconds"]:
            break
        raw = _capture(path, record, transport, after, f"after:{index}")
        actual = _partial(raw, before, after, index, compiled)
        matches = matches + 1 if _stable(actual) == _stable(after) else 0
        if matches == 2 and time.monotonic() - started <= BUDGETS["postSeconds"]:
            _event(record, "post_verified", {"index": index, "stableHash": _stable(actual)})
            return
        if attempt < BUDGETS["postReads"] - 1:
            time.sleep(min(SETTLE_INTERVAL_SECONDS, max(0, 8 - (time.monotonic() - started))))
    raise SceneTrialRefused("Publication finale non stable dans 12 lectures / 8 secondes")


def apply_scene_repair(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: SceneRepairAuthorization,
    transport: SceneRepairTransport,
) -> dict[str, object]:
    """Reserve once, prove each guard, issue at most two PUTs, and prove complete readback.

    There is no continuation API. An uncertain write, interrupted read or altered
    proof leaves a terminal unknown journal and cannot trigger compensation.
    """
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile_repair(decode_document(raw))
    if (
        authorization.review_hash != compiled.plan["reviewHash"]
        or authorization.scope != "scene_ram_repair"
        or authorization.two_puts_confirmed is not True
    ):
        raise SceneTrialRefused("Nouvel accord exact pour deux PUT requis")
    _text(authorization.operator)
    if transport.mode != compiled.plan["mode"]:
        raise SceneTrialRefused("Transport fixture/matériel différent du plan")
    digest = hashlib.sha256(raw).hexdigest()
    compiled.pins[plan_path.resolve()] = digest
    directory = journal_root / str(compiled.plan["reviewHash"])
    _safe(directory)
    marker: dict[str, object] = {
        "schemaVersion": "headrush.scene-repair.reservation.v1",
        "reviewHash": compiled.plan["reviewHash"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": digest,
        "journalDirectory": str(directory.resolve()),
        "authorization": asdict(authorization),
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    marker_path = compiled.anchor / ".scene-repair.started.json"
    _safe(marker_path)
    marker_bytes = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with marker_path.open("xb") as stream:
            stream.write(marker_bytes)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused(
            "Réparation déjà réservée ; aucun rejeu ni nouveau budget par copie"
        ) from None
    compiled.pins[marker_path.resolve()] = hashlib.sha256(marker_bytes).hexdigest()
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
        "puts": 0,
        "completed": 0,
        "pending": None,
        "failure": None,
        "configurationVerified": False,
        "physicalMappingQualified": False,
        "nativeReady": False,
        "hardwareQualified": False,
        "gestures": 0,
        "loads": 0,
        "save": 0,
        "discard": 0,
        "compensation": 0,
    }
    with _lock(path):
        _persist(path, record)
        stage, index = "guard", 0
        try:
            for index, operation in enumerate(compiled.operations):
                before = compiled.baseline if index == 0 else compiled.expected[index - 1]
                stage = "guard"
                _pins(compiled)
                _guard(path, record, transport, before, f"guard:{index}")
                _pins(compiled)
                stage = "put"
                record.update(
                    puts=index + 1, pending={"index": index, "operation": deepcopy(operation)}
                )
                _event(record, "put_attempt", deepcopy(record["pending"]))
                _persist(path, record)
                _pins(compiled)
                transport.set_properties(str(operation["path"]), deepcopy(_d(operation["values"])))
                stage = "post"
                _post(path, record, transport, before, compiled, index)
                _pins(compiled)
                record.update(completed=index + 1, pending=None)
                _event(record, "completed", index)
                _persist(path, record)
            record.update(state="verified", configurationVerified=True)
            _event(record, "verified")
            _persist(path, record)
        except BaseException as exc:
            record.update(
                state="unknown",
                configurationVerified=False,
                failure={"stage": stage, "index": index, "reason": "not_proven"},
            )
            _event(record, "unknown", deepcopy(record["failure"]))
            _persist(path, record)
            # Persist the terminal proof before logging; added context is only stage/index.
            logger.exception("Scene repair stopped (stage=%s, operation=%d)", stage, index)
            if not isinstance(exc, Exception):
                raise
        return deepcopy(record)
