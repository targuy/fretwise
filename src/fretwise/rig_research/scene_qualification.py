"""Bounded scene RAM trials with human checkpoints and no built-in device client.

Plans are experiments, not hardware qualification certificates. Exact metadata,
backups, declared deltas and separate human consent admit an experiment. Every
unknown effect stops it; no replay, save, discard or blind compensation exists.
Only the inverse/reload return strategy is implemented in this first harness.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol, cast

from fretwise.rig_research.dossier import decode_document, read_bounded, write_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import _safe, _snapshot, _stable_content
from fretwise.rig_research.resources import content_hash

PLAN_SCHEMA = "headrush.scene-trial.plan.v1"
JOURNAL_SCHEMA = "headrush.scene-trial.journal.v1"
MAX_BYTES = 4 * 1024 * 1024
MAX_SETTLE_READS = 12
MAX_SETTLE_SECONDS = 8.0
SETTLE_INTERVAL_SECONDS = 0.25
_FS = "/Evil/Engine/FootSwitch"
_AMP = "/Evil/Engine/Patch/Amp"
_STEPS = (
    "load_scratch",
    "bypass_off",
    "bypass_on",
    "configure",
    "gesture_off",
    "gesture_on",
    "gesture_off_again",
    "restore_on",
    "restore_footswitch",
    "reload_scratch",
    "return_source",
)
_BUDGET = {"loads": 3, "puts": 5, "gestures": 3, "save": 0, "discard": 0}
_PLAN_FIELDS = (
    "schemaVersion mode ready target access backups metadata editorBundle derived "
    "returnStrategy budgets reviewHash"
)
_JOURNAL_FIELDS = (
    "schemaVersion planPath planFileHash plan reviewHash mode state nextStep pending "
    "challenge expectedHash counts authorization events lastError nativeReady "
    "trialObservationComplete sourceReturned scratchReloadVerified reservationHash journalHash"
)


class SceneTrialRefused(ValueError):
    """A plan, checkpoint or exact observation does not admit this operation."""


class _RestorationUnavailable(SceneTrialRefused):
    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


class SceneTrialTransport(Protocol):
    """Injected transport; no network implementation is supplied by this module."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Return a complete headrush.load-observation.v1 observation."""

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        """Write the exact bounded payload once; successful return is not proof."""

    def load_rig(self, rig_id: str) -> bool:
        """Select one explicit rig and return its native boolean acknowledgement."""


@dataclass(frozen=True)
class SceneTrialAuthorization:
    """Caller-provided human consent, distinct from the old load-only consent."""

    review_hash: str
    scope: str
    source_saved_confirmed: bool
    scratch_saved_confirmed: bool
    experimental_scene_changes_confirmed: bool
    operator: str


@dataclass(frozen=True)
class SceneHumanObservation:
    """An operator's action report; device readback still proves the state change."""

    action: str
    bank: str
    off_button: str
    on_button: str
    off_label: str
    on_label: str
    released: bool
    operator: str


@dataclass
class _Compiled:
    plan: dict[str, object]
    source: dict[str, object]
    scratch: dict[str, object]
    expected: list[dict[str, object]]
    payload: dict[str, object]
    inverse: dict[str, object]
    pins: dict[Path, str]


def _d(value: object) -> dict[str, object]:
    if not isinstance(value, dict):
        raise SceneTrialRefused("Objet requis")
    return cast(dict[str, object], value)


def _text(value: object) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 500:
        raise SceneTrialRefused("Texte explicite borné requis")
    return value


def _hash(value: object) -> str:
    return content_hash(value)


def _sha(value: object) -> str:
    if not isinstance(value, str) or re.fullmatch("[a-f0-9]{64}", value) is None:
        raise SceneTrialRefused("Empreinte SHA256 requise")
    return value


def _seal(document: dict[str, object], field: str) -> str:
    return _hash({key: value for key, value in document.items() if key != field})


def _state(value: object) -> dict[str, object]:
    state = object_fields(
        value,
        "schemaVersion snapshot catalogHash dialogOpen dirty chainProperties library",
        "state",
    )
    if state["schemaVersion"] != "headrush.load-observation.v1":
        raise SceneTrialRefused("Version observation inconnue")
    snap = _snapshot(state["snapshot"])
    _sha(state["catalogHash"])
    if type(state["dirty"]) is not bool or type(state["dialogOpen"]) is not bool:
        raise SceneTrialRefused("Gardes dirty/dialogue inconnues")
    chain = _d(state["chainProperties"])
    if not {"Routing", "Tails"} <= chain.keys():
        raise SceneTrialRefused("Chaîne brute incomplète")
    for row in cast(list[dict[str, object]], snap["chain"]):
        native = chain.get(f"ModuleType{row['slot']}")
        if type(native) is not int or native != row["moduleType"]:
            raise SceneTrialRefused("ModuleType chaîne incohérent")
    library = state["library"]
    if not isinstance(library, list) or not 1 <= len(library) <= 10000:
        raise SceneTrialRefused("Bibliothèque complète requise")
    ids = []
    for raw in library:
        rig = object_fields(raw, "id name", "library.rig")
        ids.append(_text(rig["id"]))
        _text(rig["name"])
    if len(ids) != len(set(ids)):
        raise SceneTrialRefused("GUID répété dans bibliothèque")
    _hash(state)
    return deepcopy(state)


def _stable(state: dict[str, object]) -> str:
    return _hash(_stable_content(state))


def _pin(raw: object, pins: dict[Path, str], *, binary: bool = False) -> object:
    fields = "path fileSha256" if binary else "path fileSha256 documentSha256"
    pin = object_fields(raw, fields, "pin")
    path = Path(_text(pin["path"]))
    if not path.is_absolute():
        raise SceneTrialRefused("Chemin de preuve absolu requis")
    _safe(path)
    payload = read_bounded(path, MAX_BYTES)
    digest = hashlib.sha256(payload).hexdigest()
    if digest != _sha(pin["fileSha256"]):
        raise SceneTrialRefused("Fichier de preuve modifié")
    pins[path] = digest
    if binary:
        return payload.decode("utf-8")
    document = decode_document(payload)
    if _hash(document) != _sha(pin["documentSha256"]):
        raise SceneTrialRefused("Contenu de preuve modifié")
    return document


def _backups(raw: object, pins: dict[Path, str]) -> dict[str, object]:
    if not isinstance(raw, list) or len(raw) != 2:
        raise SceneTrialRefused("Deux sauvegardes complètes requises")
    paths = [Path(_text(_d(item).get("path"))).resolve() for item in raw]
    if paths[0] == paths[1]:
        raise SceneTrialRefused("Deux fichiers de capture distincts requis")
    first, second = [_state(_pin(item, pins)) for item in raw]
    if _stable(first) != _stable(second):
        raise SceneTrialRefused("Sauvegardes non stables")
    if first["dirty"] is not False or first["dialogOpen"] is not False:
        raise SceneTrialRefused("Sauvegarde initiale dirty ou dialogue")
    return first


def _derived(state: dict[str, object], raw: object, step: str) -> None:
    if not isinstance(raw, list) or len(raw) > 20:
        raise SceneTrialRefused("Deltas dérivés explicites et bornés requis")
    seen = set()
    for item in raw:
        delta = object_fields(item, "scope property before after basis", f"derived.{step}")
        key = (_text(delta["scope"]), _text(delta["property"]))
        if key in seen or delta["basis"] not in {"hypothesis", "observed"}:
            raise SceneTrialRefused("Delta dupliqué ou sans base explicite")
        seen.add(key)
        prop = _text(delta["property"])
        if delta["scope"] == "dirty" and prop == "dirty":
            target = state
            if type(delta["after"]) is not bool:
                raise SceneTrialRefused("dirty dérivé exige un booléen exact")
        elif delta["scope"] == "footswitch" and re.fullmatch(
            r"LastScene(?:State)?|SceneActive[12]|FootSwitch(?:On|Text|Colour)[12]", prop
        ):
            target = _d(_d(state["snapshot"])["footswitch"])
        else:
            raise SceneTrialRefused("Delta dérivé hors périmètre")
        if prop not in target or _hash(target[prop]) != _hash(delta["before"]):
            raise SceneTrialRefused("Valeur initiale du delta dérivé incohérente")
        if type(delta["after"]) is not type(target[prop]):
            raise SceneTrialRefused("Type du delta dérivé incohérent")
        target[prop] = deepcopy(delta["after"])


def _compile(value: object, *, require_ready: bool) -> _Compiled:
    plan = object_fields(value, _PLAN_FIELDS, "sceneTrial")
    if plan["schemaVersion"] != PLAN_SCHEMA or plan["mode"] not in {"fixture", "hardware"}:
        raise SceneTrialRefused("Plan scène distinct requis ; load-only refusé")
    if type(plan["ready"]) is not bool or (require_ready and plan["ready"] is not True):
        raise SceneTrialRefused("Plan non prêt : preuves, accès et protocole à compléter")
    if _sha(plan["reviewHash"]) != _seal(plan, "reviewHash"):
        raise SceneTrialRefused("Empreinte du plan modifiée")
    if plan["returnStrategy"] != "inverse_reload" or _hash(plan["budgets"]) != _hash(_BUDGET):
        raise SceneTrialRefused(
            "Seul retour inverse/reload borné est supporté ; aucun discard/save"
        )
    pins: dict[Path, str] = {}
    backups = object_fields(plan["backups"], "source scratch", "backups")
    source, scratch = (_backups(backups[key], pins) for key in ("source", "scratch"))
    source_snap, snap = _d(source["snapshot"]), _d(scratch["snapshot"])
    source_rig, rig = _d(source_snap["rig"]), _d(snap["rig"])
    if rig["name"] != "#FW - SCRATCH" or rig["id"] == source_rig["id"]:
        raise SceneTrialRefused("Scratch dédié et source distincte requis")
    if (
        _hash(source_snap["device"]) != _hash(snap["device"])
        or source["catalogHash"] != scratch["catalogHash"]
        or _hash(source["library"]) != _hash(scratch["library"])
    ):
        raise SceneTrialRefused("Identité appareil/catalogue/bibliothèque différente")
    for identity in (rig, source_rig):
        if {"id": identity["id"], "name": identity["name"]} not in cast(
            list[object], source["library"]
        ):
            raise SceneTrialRefused("GUID/nom absent de la bibliothèque")
    target = object_fields(plan["target"], "module slot path", "target")
    if (
        target["module"] != "Amp"
        or target["path"] != _AMP
        or type(target["slot"]) is not int
        or not 1 <= target["slot"] <= 14
    ):
        raise SceneTrialRefused("Ce harnais initial accepte uniquement Amp.On déjà présent")
    slot = target["slot"]
    row = next(r for r in cast(list[dict[str, object]], snap["chain"]) if r["slot"] == slot)
    if row["module"] != "Amp" or row["moduleType"] == 0:
        raise SceneTrialRefused("Amp absent du slot déclaré")
    amp = _d(_d(snap["blocks"])["Amp"])
    if amp.get("On") is not True:
        raise SceneTrialRefused("Amp.On initial true requis pour prouver OFF puis ON")
    access = object_fields(
        plan["access"],
        "bank offButton onButton offLabel onLabel tempoReservation tunerReservation",
        "access",
    )
    for item in access.values():
        _text(item)
    if (
        access["offButton"] == access["onButton"]
        or access["offLabel"] != "FW QA OFF"
        or access["onLabel"] != "FW QA ON"
    ):
        raise SceneTrialRefused("Deux boutons et libellés distincts explicites requis")
    metadata = object_fields(plan["metadata"], "device amp footswitch", "metadata")
    if _hash(metadata["device"]) != _hash(snap["device"]):
        raise SceneTrialRefused("Métadonnées d'un autre appareil/firmware")
    amp_meta, fs_meta = (_d(_pin(metadata[k], pins)) for k in ("amp", "footswitch"))
    if _d(_d(amp_meta.get("properties")).get("On")).get("type") != "boolean":
        raise SceneTrialRefused("Métadonnée actuelle Amp.On boolean requise")
    properties = _d(fs_meta.get("properties"))
    fs = _d(snap["footswitch"])
    payload: dict[str, object] = {
        "ModeNew1": 2,
        "ModeNew2": 2,
        "UserFootSwitchText1": "FW QA OFF",
        "UserFootSwitchText2": "FW QA ON",
        f"Scene1_{slot}_Mode": 2,
        f"Scene2_{slot}_Mode": 1,
    }
    for i in (1, 2):
        if _d(properties.get(f"ModeNew{i}")).get("x-options") != {
            "strings": ["Toggle", "Hold", "Scene"]
        }:
            raise SceneTrialRefused("Enum ModeNew actuelle non établie")
        if _d(properties.get(f"UserFootSwitchText{i}")).get("type") != "string":
            raise SceneTrialRefused("Métadonnée label absente")
        mode_meta = _d(properties.get(f"Scene{i}_{slot}_Mode"))
        if (mode_meta.get("type"), mode_meta.get("minimum"), mode_meta.get("maximum")) != (
            "integer",
            0,
            2,
        ):
            raise SceneTrialRefused("Métadonnée mode scène non établie")
        if any(
            type(fs.get(key)) is not int or fs[key] != expected
            for key, expected in ((f"SceneNumberOfStates{i}", 1), (f"SceneState{i}", 0))
        ):
            raise SceneTrialRefused("Scènes à un état neutre requises")
        for name in ("DoubleSwitch", "PathSwitch", "ExtAmp"):
            if type(fs.get(f"Scene{name}{i}")) is not int or fs[f"Scene{name}{i}"] != 0:
                raise SceneTrialRefused("Sélecteur scène non neutre")
        if fs.get(f"SceneMIDIOut{i}") != "":
            raise SceneTrialRefused("MIDI scène non neutre")
        for item in cast(list[dict[str, object]], snap["chain"]):
            n = item["slot"]
            sentinel = "" if item["moduleType"] == 0 else "No Preset"
            if (
                type(fs.get(f"Scene{i}_{n}_Mode")) is not int
                or fs[f"Scene{i}_{n}_Mode"] != 0
                or fs.get(f"Scene{i}_{n}_Effect") != item["module"]
                or fs.get(f"Scene{i}Slot{n}Preset") != sentinel
            ):
                raise SceneTrialRefused("Scène non neutre : aucun changement implicite autorisé")
    if any(k not in fs for k in payload):
        raise SceneTrialRefused("Valeur initiale d'assignation absente")
    inverse = {k: deepcopy(fs[k]) for k in payload}
    if any(
        type(inverse[k]) is not int or inverse[k] != 0 for k in payload if k.startswith("ModeNew")
    ):
        raise SceneTrialRefused("Assignations1/2 doivent être en mode initial0")
    bundle = cast(str, _pin(plan["editorBundle"], pins, binary=True))
    if 'e[e["NO CHANGE"]=0]="NO CHANGE",e[e.ON=1]="ON",e[e.OFF=2]="OFF"' not in bundle:
        raise SceneTrialRefused("Enum scène absente du code éditeur capturé")
    derived = object_fields(plan["derived"], " ".join(_STEPS), "derived")
    expected: list[dict[str, object]] = []
    current = deepcopy(scratch)
    for step in _STEPS:
        if step in {"load_scratch", "reload_scratch", "return_source"}:
            if derived[step] != []:
                raise SceneTrialRefused("Aucune dérive de rechargement masquée")
            current = deepcopy(source if step == "return_source" else scratch)
        elif step in {"configure", "restore_footswitch"}:
            _d(_d(current["snapshot"])["footswitch"]).update(
                payload if step == "configure" else inverse
            )
        else:
            _d(_d(_d(current["snapshot"])["blocks"])["Amp"])["On"] = step in {
                "bypass_on",
                "gesture_on",
                "restore_on",
            }
        _derived(current, derived[step], step)
        if current["dialogOpen"] is not False:
            raise SceneTrialRefused("Un dialogue attendu ne permet pas de continuer")
        expected.append(deepcopy(current))
    return _Compiled(deepcopy(plan), source, scratch, expected, payload, inverse, pins)


def validate_scene_trial_plan(document: object) -> list[str]:
    """Validate local proof files, exact transitions and scope without contacting a device."""
    try:
        _compile(document, require_ready=True)
    except (ValueError, OSError, UnicodeError, KeyError, TypeError) as exc:
        return [str(exc)]
    return []


def _unchanged(compiled: _Compiled) -> None:
    for path, expected in compiled.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != expected:
            raise SceneTrialRefused("Preuve modifiée pendant essai")


def _persist(path: Path, record: dict[str, object]) -> None:
    _safe(path)
    record["journalHash"] = _seal(record, "journalHash")
    write_document(path, record)


@contextmanager
def _lock(path: Path) -> Iterator[None]:
    lock = path.with_suffix(".lock")
    _safe(lock)
    try:
        handle = lock.open("xb")
    except FileExistsError:
        raise SceneTrialRefused("Essai occupé ou interrompu ; aucune reprise concurrente") from None
    try:
        handle.write(b"scene-trial\n")
        handle.flush()
        os.fsync(handle.fileno())
        yield
    finally:
        handle.close()
        lock.unlink(missing_ok=True)


def _event(record: dict[str, object], kind: str, data: object = None) -> None:
    events = cast(list[object], record["events"])
    events.append(
        {
            "sequence": len(events),
            "kind": kind,
            "data": data,
            "at": datetime.now(UTC).isoformat(timespec="microseconds"),
        }
    )


def _capture(
    path: Path, record: dict[str, object], transport: SceneTrialTransport, label: str
) -> tuple[dict[str, object], str]:
    raw = transport.read_state()
    prefix = "observation" if path.name == "journal.json" else path.stem + "-observation"
    filename = f"{prefix}-{len(cast(list[object], record['events'])):03d}.json"
    observed_path = path.parent / filename
    _safe(observed_path)
    if observed_path.exists():
        raise SceneTrialRefused("Capture déjà présente : reprise refusée")
    # Persist even an incoherent native publication before interpreting it.
    write_document(observed_path, raw)
    _event(record, "capture", {"label": label, "file": filename, "hash": _hash(raw)})
    _persist(path, record)
    return raw, filename


def _pair(
    transport: SceneTrialTransport, path: Path, record: dict[str, object], label: str
) -> tuple[dict[str, object], str]:
    first_raw, _ = _capture(path, record, transport, label)
    second_raw, filename = _capture(path, record, transport, label)
    first, second = _state(first_raw), _state(second_raw)
    if _stable(first) != _stable(second):
        raise SceneTrialRefused("Double lecture instable")
    return second, filename


def _load_safety(raw: object, expected: dict[str, object], previous: dict[str, object]) -> None:
    state = _d(raw)
    snap = _d(state.get("snapshot"))
    allowed_rigs = [_d(item["snapshot"])["rig"] for item in (expected, previous)]
    if (
        state.get("dirty") is not False
        or state.get("dialogOpen") is not False
        or _hash(snap.get("rig")) not in {_hash(rig) for rig in allowed_rigs}
        or _hash(snap.get("device")) != _hash(_d(expected["snapshot"])["device"])
        or state.get("catalogHash") != expected["catalogHash"]
        or _hash(state.get("library")) != _hash(expected["library"])
    ):
        raise SceneTrialRefused("Chargement : identité/dirty/dialogue dangereux ou inconnu")


def _settled(
    path: Path,
    record: dict[str, object],
    transport: SceneTrialTransport,
    expected: dict[str, object],
    previous: dict[str, object],
    label: str,
) -> tuple[dict[str, object], str]:
    started = time.monotonic()
    matches = 0
    for index in range(MAX_SETTLE_READS):
        if time.monotonic() - started >= MAX_SETTLE_SECONDS:
            break
        raw, filename = _capture(path, record, transport, label)
        _load_safety(raw, expected, previous)
        try:
            state = _state(raw)
        except (ValueError, KeyError, TypeError):
            matches = 0
        else:
            matches = matches + 1 if _stable(state) == _stable(expected) else 0
            if matches == 2 and time.monotonic() - started <= MAX_SETTLE_SECONDS:
                return state, filename
        if index < MAX_SETTLE_READS - 1:
            remaining = MAX_SETTLE_SECONDS - (time.monotonic() - started)
            if remaining > 0:
                time.sleep(min(SETTLE_INTERVAL_SECONDS, remaining))
    raise SceneTrialRefused("Chargement non stabilisé dans 12 lectures / 8 secondes")


def _observe(
    path: Path,
    record: dict[str, object],
    transport: SceneTrialTransport,
    expected: dict[str, object],
    label: str,
    *,
    previous: dict[str, object] | None = None,
) -> None:
    actual, filename = (
        _pair(transport, path, record, label)
        if previous is None
        else _settled(path, record, transport, expected, previous, label)
    )
    if _stable(actual) != _stable(expected):
        raise SceneTrialRefused("État complet différent de l'attendu ; aucun delta implicite")
    _event(
        record,
        "observation",
        {"label": label, "file": filename, "hash": _hash(actual), "stableHash": _stable(actual)},
    )
    record["expectedHash"] = _stable(expected)


def _challenge(record: dict[str, object], action: str) -> None:
    challenge = {
        "action": action,
        "reviewHash": record["reviewHash"],
        "sequence": len(cast(list[object], record["events"])),
        "beforeStateHash": record["expectedHash"],
        "nonce": uuid.uuid4().hex,
    }
    challenge["token"] = _hash(challenge)
    record["challenge"] = challenge
    record["state"] = "awaiting_" + action
    _event(record, "challenge", deepcopy(challenge))


def _fail(path: Path, record: dict[str, object], code: str) -> dict[str, object]:
    record.update(
        state="unknown",
        lastError=code,
        challenge=None,
        trialObservationComplete=False,
        sourceReturned=False,
    )
    _event(record, "unknown", code)
    _persist(path, record)
    return deepcopy(record)


def _run_steps(
    path: Path,
    record: dict[str, object],
    compiled: _Compiled,
    transport: SceneTrialTransport,
    stop: int,
) -> None:
    while cast(int, record["nextStep"]) < stop:
        index = cast(int, record["nextStep"])
        step = _STEPS[index]
        before = compiled.source if index == 0 else compiled.expected[index - 1]
        _unchanged(compiled)
        _observe(path, record, transport, before, "guard:" + step)
        is_load = step in {"load_scratch", "reload_scratch", "return_source"}
        if is_load and (before["dirty"] is not False or before["dialogOpen"] is not False):
            raise _RestorationUnavailable("restoration_dirty_or_dialog_no_discard_authorized")
        if step == "reload_scratch" and _stable(before) != _stable(compiled.scratch):
            raise _RestorationUnavailable("restoration_residual_state_no_safe_reload")
        _unchanged(compiled)
        counter = "loads" if is_load else "puts"
        counts = _d(record["counts"])
        count = cast(int, counts[counter]) + 1
        if count > _BUDGET[counter]:
            raise SceneTrialRefused("Budget mutations épuisé")
        counts[counter] = count
        record.update(state="unknown", pending={"step": step, "index": index}, challenge=None)
        _event(record, "attempt", deepcopy(record["pending"]))
        _persist(path, record)  # A crash or non-atomic PUT can never erase the reservation.
        _unchanged(compiled)
        if is_load:
            target = compiled.source if step == "return_source" else compiled.scratch
            rig_id = str(_d(_d(target["snapshot"])["rig"])["id"])
            if transport.load_rig(rig_id) is not True:
                raise SceneTrialRefused("Acquittement natif de chargement absent")
        elif step in {"configure", "restore_footswitch"}:
            values = compiled.payload if step == "configure" else compiled.inverse
            transport.set_properties(_FS, deepcopy(values))
        else:
            transport.set_properties(_AMP, {"On": step != "bypass_off"})
        _observe(
            path,
            record,
            transport,
            compiled.expected[index],
            "after:" + step,
            previous=before if is_load else None,
        )
        _unchanged(compiled)
        record.update(nextStep=index + 1, pending=None, state="verified")
        if step == "reload_scratch":
            record["scratchReloadVerified"] = True
        _event(record, "completed", step)
        _persist(path, record)


def _adapter(transport: SceneTrialTransport, plan: dict[str, object]) -> None:
    if transport.mode != plan["mode"]:
        raise SceneTrialRefused("Transport fixture/matériel différent du plan")


def _consent(value: object, plan: dict[str, object]) -> dict[str, object]:
    consent = object_fields(
        value,
        "review_hash scope source_saved_confirmed scratch_saved_confirmed "
        "experimental_scene_changes_confirmed operator",
        "authorization",
    )
    if (
        consent["scope"] != "scene_ram_trial"
        or consent["review_hash"] != plan["reviewHash"]
        or any(
            consent[key] is not True
            for key in (
                "source_saved_confirmed",
                "scratch_saved_confirmed",
                "experimental_scene_changes_confirmed",
            )
        )
    ):
        raise SceneTrialRefused("Consentement humain scènes distinct et conservation requis")
    _text(consent["operator"])
    return consent


def _human_report(value: object, action: str, plan: dict[str, object]) -> None:
    report = object_fields(
        value, "action bank off_button on_button off_label on_label released operator", "report"
    )
    access = _d(plan["access"])
    if report["action"] != action or report["released"] is not True:
        raise SceneTrialRefused("Geste ou relâchement différent du défi")
    for field, key in (
        ("bank", "bank"),
        ("off_button", "offButton"),
        ("on_button", "onButton"),
        ("off_label", "offLabel"),
        ("on_label", "onLabel"),
    ):
        if report[field] != access[key]:
            raise SceneTrialRefused("Accès physique différent du plan")
    _text(report["operator"])


def _audit_events(path: Path, record: dict[str, object], compiled: _Compiled) -> None:
    """Reconstruct the allowed protocol prefix; checksums alone cannot admit a continuation."""
    grammar: list[tuple[str, object]] = []
    observations: dict[str, tuple[dict[str, object], dict[str, object] | None]] = {}
    for index, step in enumerate(_STEPS):
        before = compiled.source if index == 0 else compiled.expected[index - 1]
        if index in (4, 5, 6):
            if index == 4:
                grammar.extend(
                    [
                        ("challenge", "access"),
                        ("human_report", "access"),
                        ("observation", "human:access"),
                    ]
                )
                observations["human:access"] = (before, None)
            action = {4: "off", 5: "on", 6: "off_again"}[index]
            label = "human:" + action
            grammar.extend(
                [
                    ("challenge", action),
                    ("human_report", action),
                    ("observation", label),
                    ("completed", step),
                ]
            )
            observations[label] = (compiled.expected[index], None)
            continue
        if index == 7:
            grammar.append(("challenge", "restore"))
        grammar.extend(
            [
                ("observation", "guard:" + step),
                ("attempt", {"step": step, "index": index}),
                ("observation", "after:" + step),
                ("completed", step),
            ]
        )
        observations["guard:" + step] = (before, None)
        previous = before if step in {"load_scratch", "reload_scratch", "return_source"} else None
        observations["after:" + step] = (compiled.expected[index], previous)
    grammar.append(("returned_verified", None))
    events = record["events"]
    if not isinstance(events, list) or len(events) > 400:
        raise SceneTrialRefused("Journal événements invalide")
    cursor, completed = 0, 0
    counts = {"loads": 0, "puts": 0, "gestures": 0}
    expected_hash = _stable(compiled.source)
    pending: object = None
    challenge: object = None
    phase = "unknown"
    captures: list[tuple[dict[str, object], str]] = []
    seen_files: set[str] = set()
    terminal_error: object = None
    for index, raw_event in enumerate(events):
        event = object_fields(raw_event, "sequence kind data at", "event")
        if type(event["sequence"]) is not int or event["sequence"] != index:
            raise SceneTrialRefused("Séquence journal incohérente")
        _text(event["at"])
        kind, data = event["kind"], event["data"]
        if kind == "unknown":
            if index != len(events) - 1 or record["state"] != "unknown":
                raise SceneTrialRefused("État incertain terminal requis")
            terminal_error = _text(data)
            phase, challenge = "unknown", None
            break
        if cursor >= len(grammar):
            raise SceneTrialRefused("Événement après fin du protocole")
        wanted_kind, wanted_data = grammar[cursor]
        if kind == "capture":
            info = object_fields(data, "label file hash", "capture")
            if wanted_kind != "observation" or info["label"] != wanted_data:
                raise SceneTrialRefused("Capture hors phase du protocole")
            filename = _text(info["file"])
            if re.fullmatch(r"observation-\d{3}\.json", filename) is None or filename in seen_files:
                raise SceneTrialRefused("Fichier de capture réutilisé ou invalide")
            seen_files.add(filename)
            captured_path = path.parent / filename
            _safe(captured_path)
            captured_bytes = read_bounded(captured_path, MAX_BYTES)
            raw = decode_document(captured_bytes)
            if _hash(raw) != _sha(info["hash"]):
                raise SceneTrialRefused("Capture modifiée")
            compiled.pins[captured_path.resolve()] = hashlib.sha256(captured_bytes).hexdigest()
            captures.append((_d(raw), filename))
            _, previous = observations[str(wanted_data)]
            if len(captures) > (MAX_SETTLE_READS if previous is not None else 2):
                raise SceneTrialRefused("Budget de lectures dépassé")
            continue
        if kind != wanted_kind:
            raise SceneTrialRefused("Progression sans preuves ordonnées")
        if kind == "observation":
            info = object_fields(data, "label file hash stableHash", "observation")
            expected, previous = observations[str(wanted_data)]
            if info["label"] != wanted_data or len(captures) < 2:
                raise SceneTrialRefused("Double capture correspondante absente")
            if previous is not None:
                for raw, _ in captures:
                    _load_safety(raw, expected, previous)
            for raw, _ in captures[-2:]:
                if _stable(_state(raw)) != _stable(expected):
                    raise SceneTrialRefused("Observation complète différente de l'étape prévue")
            raw, filename = captures[-1]
            if (
                info["file"] != filename
                or info["hash"] != _hash(raw)
                or info["stableHash"] != _stable(expected)
            ):
                raise SceneTrialRefused("Observation non liée à ses captures")
            expected_hash = _stable(expected)
            captures.clear()
        elif kind == "attempt":
            if _hash(data) != _hash(wanted_data):
                raise SceneTrialRefused("Tentative hors plan")
            step = str(_d(data)["step"])
            if step in {"reload_scratch", "return_source", "load_scratch"}:
                before = observations["guard:" + step][0]
                if before["dirty"] is not False or before["dialogOpen"] is not False:
                    raise SceneTrialRefused("Tentative de chargement sous garde refusée")
                if step == "reload_scratch" and _stable(before) != _stable(compiled.scratch):
                    raise SceneTrialRefused("Tentative de reload sans inverse complet")
                counts["loads"] += 1
            else:
                counts["puts"] += 1
            pending, phase, challenge = data, "unknown", None
        elif kind == "completed":
            if data != wanted_data or data != _STEPS[completed]:
                raise SceneTrialRefused("Fin d'étape incohérente")
            completed += 1
            pending, phase = None, "verified"
        elif kind == "challenge":
            item = object_fields(
                data, "action reviewHash sequence beforeStateHash nonce token", "challenge"
            )
            if (
                item["action"] != wanted_data
                or item["reviewHash"] != record["reviewHash"]
                or type(item["sequence"]) is not int
                or item["sequence"] != index
                or item["beforeStateHash"] != expected_hash
                or item["token"] != _seal(item, "token")
                or re.fullmatch("[a-f0-9]{32}", _text(item["nonce"])) is None
            ):
                raise SceneTrialRefused("Défi non lié à l'étape démontrée")
            challenge, phase = item, "awaiting_" + str(wanted_data)
        elif kind == "human_report":
            _human_report(data, str(wanted_data), compiled.plan)
            if wanted_data != "access":
                counts["gestures"] += 1
            challenge, phase = None, "unknown"
        else:
            if data is not None:
                raise SceneTrialRefused("Donnée de fin inconnue")
            phase = "returned_verified"
        cursor += 1
    # Every current field is derived from the audited event prefix, not trusted separately.
    returned = phase == "returned_verified"
    if (
        type(record["nextStep"]) is not int
        or record["nextStep"] != completed
        or _hash(record["counts"]) != _hash(counts)
        or record["expectedHash"] != expected_hash
        or _hash(record["pending"]) != _hash(pending)
        or _hash(record["challenge"]) != _hash(challenge)
        or record["state"] != phase
        or record["lastError"] != terminal_error
        or record["sourceReturned"] is not returned
        or record["trialObservationComplete"] is not returned
        or record["scratchReloadVerified"] is not (completed >= 10)
        or any(counts[key] > _BUDGET[key] for key in counts)
    ):
        raise SceneTrialRefused("État courant différent de l'historique démontré")


def _read_trial(path: Path) -> tuple[dict[str, object], _Compiled]:
    _safe(path)
    record = object_fields(
        decode_document(read_bounded(path, MAX_BYTES)), _JOURNAL_FIELDS, "journal"
    )
    if record["schemaVersion"] != JOURNAL_SCHEMA or record["journalHash"] != _seal(
        record, "journalHash"
    ):
        raise SceneTrialRefused("Journal altéré")
    plan_path = Path(_text(record["planPath"]))
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    if hashlib.sha256(raw).hexdigest() != record["planFileHash"]:
        raise SceneTrialRefused("Plan fichier modifié depuis consentement")
    compiled = _compile(record["plan"], require_ready=True)
    if (
        _hash(decode_document(raw)) != _hash(compiled.plan)
        or record["reviewHash"] != compiled.plan["reviewHash"]
    ):
        raise SceneTrialRefused("Journal lié à un autre plan")
    if record["mode"] != compiled.plan["mode"] or record["nativeReady"] is not False:
        raise SceneTrialRefused("Promotion native ou mode incohérent")
    _consent(record["authorization"], compiled.plan)
    marker_path = plan_path.parent / f".scene-trial-{record['reviewHash']}.started.json"
    _safe(marker_path)
    marker_bytes = read_bounded(marker_path, MAX_BYTES)
    marker = object_fields(
        decode_document(marker_bytes),
        "reviewHash journalDirectory planFileHash authorization reservationHash",
        "reservation",
    )
    if (
        marker["reservationHash"] != _seal(marker, "reservationHash")
        or marker["reservationHash"] != record["reservationHash"]
        or marker["reviewHash"] != record["reviewHash"]
        or marker["planFileHash"] != record["planFileHash"]
        or _hash(marker["authorization"]) != _hash(record["authorization"])
        or marker["journalDirectory"] != str(path.parent.resolve())
        or path.name != "journal.json"
    ):
        raise SceneTrialRefused("Journal différent de la réservation originale")
    compiled.pins[plan_path.resolve()] = str(record["planFileHash"])
    compiled.pins[marker_path.resolve()] = hashlib.sha256(marker_bytes).hexdigest()
    _audit_events(path, record, compiled)
    return record, compiled


def start_scene_trial(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: SceneTrialAuthorization,
    transport: SceneTrialTransport,
) -> dict[str, object]:
    """Reserve once, check source, load Scratch, test bypass, configure and pause for access.

    Consent covers this experimental scene plan only. Real hardware I/O requires
    a separately supplied adapter; this module never constructs one.
    """
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_document(raw), require_ready=True)
    consent = _consent(asdict(authorization), compiled.plan)
    plan_digest = hashlib.sha256(raw).hexdigest()
    compiled.pins[plan_path.resolve()] = plan_digest
    _adapter(transport, compiled.plan)
    _safe(journal_root)
    journal_root.mkdir(parents=True, exist_ok=True)
    directory = journal_root / authorization.review_hash
    reservation = plan_path.parent / f".scene-trial-{authorization.review_hash}.started.json"
    _safe(reservation)
    marker: dict[str, object] = {
        "reviewHash": authorization.review_hash,
        "journalDirectory": str(directory.resolve()),
        "planFileHash": plan_digest,
        "authorization": consent,
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    reservation_bytes = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with reservation.open("xb") as handle:
            handle.write(reservation_bytes)
            handle.flush()
            os.fsync(handle.fileno())
    except FileExistsError:
        raise SceneTrialRefused("Essai déjà commencé ; aucun autre journal ou rejeu") from None
    compiled.pins[reservation.resolve()] = hashlib.sha256(reservation_bytes).hexdigest()
    _safe(directory)
    directory.mkdir()
    path = directory / "journal.json"
    record: dict[str, object] = {
        "schemaVersion": JOURNAL_SCHEMA,
        "planPath": str(plan_path.resolve()),
        "planFileHash": plan_digest,
        "plan": compiled.plan,
        "reviewHash": authorization.review_hash,
        "mode": compiled.plan["mode"],
        "state": "unknown",
        "nextStep": 0,
        "pending": None,
        "challenge": None,
        "expectedHash": _stable(compiled.source),
        "counts": {"loads": 0, "puts": 0, "gestures": 0},
        "authorization": consent,
        "events": [],
        "lastError": None,
        "nativeReady": False,
        "trialObservationComplete": False,
        "sourceReturned": False,
        "scratchReloadVerified": False,
        "reservationHash": marker["reservationHash"],
    }
    with _lock(path):
        _persist(path, record)
        try:
            _run_steps(path, record, compiled, transport, 4)
            _challenge(record, "access")
            _persist(path, record)
        except Exception:
            return _fail(path, record, "configuration_or_readback_failed")
    return deepcopy(record)


def _checkpoint(record: dict[str, object], token: str, action: str) -> None:
    if record["state"] != "awaiting_" + action or record["pending"] is not None:
        raise SceneTrialRefused("Point d'arrêt absent, incertain ou terminal")
    challenge = object_fields(
        record["challenge"], "action reviewHash sequence beforeStateHash nonce token", "challenge"
    )
    events = cast(list[dict[str, object]], record["events"])
    if (
        not events
        or events[-1]["kind"] != "challenge"
        or _hash(events[-1]["data"]) != _hash(challenge)
        or challenge["sequence"] != len(events) - 1
        or challenge["action"] != action
        or challenge["reviewHash"] != record["reviewHash"]
        or challenge["beforeStateHash"] != record["expectedHash"]
        or challenge["token"] != _seal(challenge, "token")
        or token != challenge["token"]
    ):
        raise SceneTrialRefused("Défi humain périmé ou modifié")


def advance_scene_trial(
    journal_path: Path,
    *,
    checkpoint_token: str,
    human_observation: SceneHumanObservation,
    transport: SceneTrialTransport,
) -> dict[str, object]:
    """Accept one explicit human report and corroborate it with two complete device reads."""
    with _lock(journal_path):
        record, compiled = _read_trial(journal_path)
        _adapter(transport, compiled.plan)
        action = human_observation.action
        if action not in {"access", "off", "on", "off_again"}:
            raise SceneTrialRefused("Geste humain hors ordre")
        _checkpoint(record, checkpoint_token, action)
        report = asdict(human_observation)
        _human_report(report, action, compiled.plan)
        expected_index = {"access": 3, "off": 4, "on": 5, "off_again": 6}[action]
        if record["nextStep"] != (4 if action == "access" else expected_index):
            raise SceneTrialRefused("Progression du défi incohérente")
        try:
            _unchanged(compiled)
            record.update(state="unknown", challenge=None)
            if action != "access":
                _d(record["counts"])["gestures"] = cast(int, _d(record["counts"])["gestures"]) + 1
            _event(record, "human_report", report)
            _persist(journal_path, record)
            _observe(
                journal_path,
                record,
                transport,
                compiled.expected[expected_index],
                "human:" + action,
            )
            _unchanged(compiled)
            if action != "access":
                record["nextStep"] = expected_index + 1
                _event(record, "completed", _STEPS[expected_index])
            following = {"access": "off", "off": "on", "on": "off_again", "off_again": "restore"}[
                action
            ]
            _challenge(record, following)
            _persist(journal_path, record)
        except Exception:
            return _fail(journal_path, record, "human_state_not_proven")
        return deepcopy(record)


def restore_scene_trial(
    journal_path: Path,
    *,
    checkpoint_token: str,
    transport: SceneTrialTransport,
) -> dict[str, object]:
    """Restore On and six fields only after proved OFF/ON/OFF, then guarded reloads.

    Dirty=true or any unexpected state stops before loading. Discard is not a
    fallback. A timeout or failed checkpoint cannot enter this restoration path.
    """
    with _lock(journal_path):
        record, compiled = _read_trial(journal_path)
        _adapter(transport, compiled.plan)
        _checkpoint(record, checkpoint_token, "restore")
        if record["nextStep"] != 7:
            raise SceneTrialRefused("Séquence OFF/ON/OFF incomplète")
        try:
            _run_steps(journal_path, record, compiled, transport, len(_STEPS))
            record.update(
                state="returned_verified",
                sourceReturned=True,
                trialObservationComplete=True,
                challenge=None,
                pending=None,
            )
            _event(record, "returned_verified")
            _persist(journal_path, record)
        except _RestorationUnavailable as exc:
            return _fail(journal_path, record, exc.code)
        except Exception:
            return _fail(journal_path, record, "restore_guard_or_readback_failed")
        return deepcopy(record)


def reconcile_scene_trial(
    journal_path: Path,
    *,
    transport: SceneTrialTransport,
) -> dict[str, object]:
    """Record a separate read-only observation; never resume or clear an unknown journal."""
    record, compiled = _read_trial(journal_path)
    _adapter(transport, compiled.plan)
    if record["state"] != "unknown":
        raise SceneTrialRefused("Réconciliation réservée à un essai incertain")
    path = journal_path.parent / f"reconciliation-{uuid.uuid4().hex}.json"
    # Diagnostic captures have their own journal and never rewrite the terminal trial.
    diagnostic: dict[str, object] = {"events": [], "journalHash": None}
    try:
        observed, _ = _pair(transport, path, diagnostic, "reconciliation")
    except Exception:
        diagnostic["state"] = "unknown"
        _persist(path, diagnostic)
        raise
    result = {
        "schemaVersion": "headrush.scene-trial.reconciliation.v1",
        "journalHash": record["journalHash"],
        "reviewHash": record["reviewHash"],
        "observed": observed,
        "matchesSource": _stable(observed) == _stable(compiled.source),
        "matchesScratch": _stable(observed) == _stable(compiled.scratch),
        "state": "unknown",
        "automaticRetryAllowed": False,
        "nativeReady": False,
        "captures": diagnostic["events"],
    }
    _safe(path)
    write_document(path, result)
    return result
