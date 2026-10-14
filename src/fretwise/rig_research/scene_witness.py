"""Read-only witness for three previously authorized remaining human gestures.

The old uncertain trial is immutable. This module owns no device writer and
cannot restore anything. Its small indicator envelope is an experimental
hypothesis, not evidence of the indicators' meaning or native qualification.
"""

from __future__ import annotations

import hashlib
import json
import os
import time
import uuid
from copy import deepcopy
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Protocol, cast

from fretwise.rig_research import (
    dossier,
    history,
    qualification,
    resources,
    scene_qualification,
    scene_repair,
)
from fretwise.rig_research.dossier import decode_document, read_bounded, write_document
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import _safe
from fretwise.rig_research.scene_qualification import (
    MAX_BYTES,
    SceneHumanObservation,
    SceneTrialRefused,
    _backups,
    _d,
    _event,
    _hash,
    _human_report,
    _lock,
    _persist,
    _pin,
    _seal,
    _sha,
    _stable,
    _state,
    _text,
)

PLAN_SCHEMA = "headrush.scene-witness.plan.v1"
REPAIRED_PLAN_SCHEMA = "headrush.scene-witness.repaired-plan.v1"
JOURNAL_SCHEMA = "headrush.scene-witness.journal.v1"
ENVELOPE: dict[str, object] = {
    "LastScene": {"type": "integer", "values": [-1, 0, 1], "basis": "hypothesis"},
    **{
        key: {"type": "boolean", "basis": "hypothesis"}
        for key in (
            "SceneActive1",
            "SceneActive2",
            "FootSwitchOn1",
            "FootSwitchOn2",
        )
    },
}
REPAIRED_ENVELOPE: dict[str, object] = {
    "LastScene": {"type": "integer", "values": [-1, 6, 7], "basis": "hypothesis"},
    **{
        key: {"type": "boolean", "basis": "hypothesis"}
        for index in range(1, 11)
        for key in (f"SceneActive{index}", f"FootSwitchOn{index}")
    },
}
SEQUENCE = [
    {"action": action, "On": value}
    for action, value in (
        ("off", False),
        ("on", True),
        ("off_again", False),
    )
]
BUDGETS = {
    "gestures": 3,
    "reads": 38,
    "loads": 0,
    "puts": 0,
    "save": 0,
    "discard": 0,
    "settleReads": 12,
    "settleSeconds": 8,
}
_PLAN_FIELDS = (
    "schemaVersion mode reviewHash priorReviewHash priorAuthorizationHash software "
    "oldUnknownJournal baseline sourceBackup metadata target access sequence envelope budgets"
)
_REPAIRED_PLAN_FIELDS = _PLAN_FIELDS.replace(
    "oldUnknownJournal baseline sourceBackup", "verifiedRepairJournal baseline"
)
_JOURNAL_FIELDS = (
    "schemaVersion mode planPath planFileHash plan reviewHash reservationHash authorization "
    "state nextStep challenge events gestures readCount failure nativeReady hardwareQualified "
    "journalHash"
)
SETTLE_INTERVAL_SECONDS = 0.25


class SceneWitnessReader(Protocol):
    """Read-only dependency: no write, load, invoke, save or compensation method."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Return the complete current headrush.load-observation.v1 payload."""


@dataclass(frozen=True)
class SceneWitnessAuthorization:
    """Attest the referenced three-gesture consent and a genuine physical-label report.

    The old plan references its unused v2 consent. A repaired plan requires a
    new human agreement for assignments 7/8, naming the repair review. Consent
    for the repair's two PUTs alone never supplies the three-gesture attestation.
    """

    prior_review_hash: str
    scope: str
    physical_labels_confirmed: bool
    three_short_presses_confirmed: bool
    operator: str


@dataclass
class _Witness:
    plan: dict[str, object]
    baseline: dict[str, object]
    pins: dict[Path, str]
    envelope: dict[str, object]
    sequence: list[dict[str, object]]
    parent_path: Path


def _software_paths() -> list[Path]:
    return [
        Path(__file__),
        *(
            Path(str(module.__file__))
            for module in (
                dossier,
                history,
                qualification,
                resources,
                scene_qualification,
                scene_repair,
            )
        ),
        Path(__file__).with_name("scene_reader.py"),
        Path(__file__).parents[1] / "devices" / "headrush_core" / "client.py",
        Path(__file__).parents[1] / "devices" / "headrush_core" / "snapshot.py",
    ]


def software_hashes() -> dict[str, str]:
    """Return observer, helper and read-only transport identities for the review."""
    return {
        path.name: hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest()
        for path in _software_paths()
    }


def _changed(before: object, after: object, path: str = "state") -> list[dict[str, object]]:
    if isinstance(before, dict) and isinstance(after, dict) and before.keys() == after.keys():
        return [
            delta
            for key in sorted(before)
            for delta in _changed(before[key], after[key], path + "." + key)
        ]
    if isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        return [
            delta
            for i, (left, right) in enumerate(zip(before, after, strict=True))
            for delta in _changed(left, right, f"{path}[{i}]")
        ]
    return (
        [] if _hash(before) == _hash(after) else [{"path": path, "before": before, "after": after}]
    )


def _diff(before: dict[str, object], after: dict[str, object]) -> list[dict[str, object]]:
    return _changed(qualification._stable_content(before), qualification._stable_content(after))


def _admissible(
    raw: object, baseline: dict[str, object], envelope: dict[str, object]
) -> dict[str, object]:
    actual = _state(raw)
    normalized = deepcopy(actual)
    fs = _d(_d(normalized["snapshot"])["footswitch"])
    base_fs = _d(_d(baseline["snapshot"])["footswitch"])
    for key, specification in envelope.items():
        value = fs.get(key)
        if key == "LastScene":
            valid = type(value) is int and value in cast(list[int], _d(specification)["values"])
        else:
            valid = type(value) is bool
        if not valid:
            raise SceneTrialRefused("Indicateur hors enveloppe expérimentale")
        fs[key] = deepcopy(base_fs[key])
    amp = _d(_d(_d(normalized["snapshot"])["blocks"])["Amp"])
    if type(amp.get("On")) is not bool:
        raise SceneTrialRefused("Amp.On non booléen")
    amp["On"] = True
    if _stable(normalized) != _stable(baseline):
        raise SceneTrialRefused("Écart complet hors On et enveloppe déclarée")
    return actual


def _compile_witness(value: object) -> _Witness:
    if _d(value).get("schemaVersion") == REPAIRED_PLAN_SCHEMA:
        return _compile_repaired_witness(value)
    plan = object_fields(value, _PLAN_FIELDS, "witness")
    if plan["schemaVersion"] != PLAN_SCHEMA or plan["mode"] not in ("fixture", "hardware"):
        raise SceneTrialRefused("Plan témoin distinct requis")
    if _sha(plan["reviewHash"]) != _seal(plan, "reviewHash"):
        raise SceneTrialRefused("Revue modifiée")
    software = software_hashes()
    for key, expected in (
        ("software", software),
        ("sequence", SEQUENCE),
        ("envelope", ENVELOPE),
        ("budgets", BUDGETS),
    ):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} différent de la revue")
    pins: dict[Path, str] = {}
    for path in _software_paths():
        _safe(path)
        pins[path.resolve()] = software[path.name]
    old = _d(_pin(plan["oldUnknownJournal"], pins))
    if (
        old.get("schemaVersion") != scene_qualification.JOURNAL_SCHEMA
        or old.get("state") != "unknown"
        or old.get("nativeReady") is not False
        or old.get("journalHash") != _seal(old, "journalHash")
        or _hash(old.get("pending")) != _hash({"step": "configure", "index": 3})
        or _hash(old.get("counts")) != _hash({"loads": 1, "puts": 3, "gestures": 0})
    ):
        raise SceneTrialRefused("Référence attendue : ancien essai configure incertain, immuable")
    old_path = Path(_text(_d(plan["oldUnknownJournal"])["path"]))
    audited_old, compiled = scene_qualification._read_trial(old_path)
    if (
        _hash(audited_old) != _hash(old)
        or plan["priorReviewHash"] != old["reviewHash"]
        or plan["priorAuthorizationHash"] != _hash(old["authorization"])
    ):
        raise SceneTrialRefused("Origine de l'accord v2 non démontrée")
    pins.update(compiled.pins)
    if compiled.plan["mode"] != plan["mode"]:
        raise SceneTrialRefused("Mode ancien essai différent")
    source = _backups(plan["sourceBackup"], pins)
    if _stable(source) != _stable(compiled.source):
        raise SceneTrialRefused("Sauvegarde source différente")
    raw_baselines = plan["baseline"]
    if not isinstance(raw_baselines, list) or len(raw_baselines) != 2:
        raise SceneTrialRefused("Deux captures actuelles requises")
    paths = [Path(_text(_d(pin).get("path"))).resolve() for pin in raw_baselines]
    if paths[0] == paths[1]:
        raise SceneTrialRefused("Deux captures distinctes requises")
    first, second = [_state(_pin(pin, pins)) for pin in raw_baselines]
    expected = deepcopy(compiled.expected[3])
    expected["dirty"] = True
    _d(_d(expected["snapshot"])["footswitch"]).update(
        {
            "FootSwitchText1": "FW QA OFF",
            "FootSwitchText2": "FW QA ON",
            "FootSwitchColour1": 1,
            "FootSwitchColour2": 1,
        }
    )
    if _stable(first) != _stable(second) or _stable(first) != _stable(expected):
        raise SceneTrialRefused("Baseline différente de la configuration réconciliée exacte")
    if _hash(plan["target"]) != _hash(compiled.plan["target"]):
        raise SceneTrialRefused("Cible différente de Amp.On déjà configuré")
    access = object_fields(
        plan["access"],
        "bank offButton onButton offLabel onLabel tempoReservation tunerReservation",
        "access",
    )
    if _hash(access) != _hash(compiled.plan["access"]):
        raise SceneTrialRefused("Accès différent du périmètre des gestes déjà autorisés")
    for item in access.values():
        _text(item)
    if (
        access["offButton"] == access["onButton"]
        or access["offLabel"] != "FW QA OFF"
        or access["onLabel"] != "FW QA ON"
    ):
        raise SceneTrialRefused("Accès physique explicite requis")
    _metadata(plan, first, pins, ENVELOPE)
    _admissible(first, first, ENVELOPE)
    return _Witness(deepcopy(plan), first, pins, deepcopy(ENVELOPE), deepcopy(SEQUENCE), old_path)


def _metadata(
    plan: dict[str, object],
    first: dict[str, object],
    pins: dict[Path, str],
    envelope: dict[str, object],
) -> None:
    metadata = object_fields(plan["metadata"], "device amp footswitch", "metadata")
    if _hash(metadata["device"]) != _hash(_d(first["snapshot"])["device"]):
        raise SceneTrialRefused("Métadonnées appareil différentes")
    amp = _d(_d(_pin(metadata["amp"], pins)).get("properties"))
    fs = _d(_d(_pin(metadata["footswitch"], pins)).get("properties"))
    if _d(amp.get("On")).get("type") != "boolean":
        raise SceneTrialRefused("Métadonnées Amp.On absentes")
    for key in envelope:
        meta = _d(fs.get(key))
        if key == "LastScene":
            if (
                meta.get("type") != "integer"
                or type(meta.get("minimum")) not in (int, float)
                or meta["minimum"] != -1
                or type(meta.get("maximum")) not in (int, float)
                or meta["maximum"] != 9
            ):
                raise SceneTrialRefused("Domaine natif LastScene non établi")
        elif meta.get("type") != "boolean":
            raise SceneTrialRefused("Type natif indicateur non établi")


def _audited_repair(
    reference: object, pins: dict[Path, str]
) -> tuple[Path, dict[str, object], scene_repair._Repair, list[Path]]:
    """Reconstruct a verified repair from its immutable reservation and every raw capture."""
    record = object_fields(
        _pin(reference, pins),
        "schemaVersion reviewHash planPath planFileHash journalDirectory authorization "
        "reservationHash plan mode state events reads puts completed pending failure "
        "configurationVerified physicalMappingQualified nativeReady hardwareQualified "
        "gestures loads save discard compensation journalHash",
        "repair journal",
    )
    path = Path(_text(_d(reference)["path"]))
    if (
        path.name != "journal.json"
        or record["schemaVersion"] != scene_repair.JOURNAL_SCHEMA
        or record["journalHash"] != _seal(record, "journalHash")
        or record["state"] != "verified"
        or record["configurationVerified"] is not True
        or record["pending"] is not None
        or record["failure"] is not None
        or any(
            record[key] is not False
            for key in ("physicalMappingQualified", "nativeReady", "hardwareQualified")
        )
        or any(type(record[key]) is not int or record[key] != 2 for key in ("puts", "completed"))
        or any(
            type(record[key]) is not int or record[key] != 0
            for key in ("gestures", "loads", "save", "discard", "compensation")
        )
    ):
        raise SceneTrialRefused("Réparation complètement prouvée requise ; aucun parent unknown")
    plan_path = Path(_text(record["planPath"]))
    _safe(plan_path)
    payload = read_bounded(plan_path, MAX_BYTES)
    if hashlib.sha256(payload).hexdigest() != record["planFileHash"]:
        raise SceneTrialRefused("Plan de réparation modifié")
    compiled = scene_repair._compile_repair(decode_document(payload))
    if (
        _hash(compiled.plan) != _hash(record["plan"])
        or compiled.plan["reviewHash"] != record["reviewHash"]
        or compiled.plan["mode"] != record["mode"]
    ):
        raise SceneTrialRefused("Journal lié à une autre réparation")
    consent = object_fields(
        record["authorization"], "review_hash scope two_puts_confirmed operator", "repair consent"
    )
    if (
        consent["review_hash"] != record["reviewHash"]
        or consent["scope"] != "scene_ram_repair"
        or consent["two_puts_confirmed"] is not True
    ):
        raise SceneTrialRefused("Accord exact de réparation absent")
    _text(consent["operator"])
    marker_path = compiled.anchor / ".scene-repair.started.json"
    _safe(marker_path)
    marker_raw = read_bounded(marker_path, MAX_BYTES)
    marker = object_fields(
        decode_document(marker_raw),
        "schemaVersion reviewHash planPath planFileHash journalDirectory "
        "authorization reservationHash",
        "repair reservation",
    )
    if (
        marker["schemaVersion"] != "headrush.scene-repair.reservation.v1"
        or marker["reservationHash"] != _seal(marker, "reservationHash")
        or marker["planPath"] != str(plan_path.resolve())
        or marker["journalDirectory"] != str(path.parent.resolve())
        or any(
            _hash(value) != _hash(record[key])
            for key, value in marker.items()
            if key != "schemaVersion"
        )
    ):
        raise SceneTrialRefused("Réparation hors réservation d'origine")
    pins.update(compiled.pins)
    pins[plan_path.resolve()] = hashlib.sha256(payload).hexdigest()
    pins[marker_path.resolve()] = hashlib.sha256(marker_raw).hexdigest()
    events = record["events"]
    if not isinstance(events, list) or len(events) > 100:
        raise SceneTrialRefused("Événements de réparation non bornés")
    cursor, reads = 0, 0

    def take(kind: str) -> object:
        nonlocal cursor
        if cursor >= len(events):
            raise SceneTrialRefused("Preuve de réparation manquante")
        event = object_fields(events[cursor], "sequence kind data at", "repair event")
        if (
            type(event["sequence"]) is not int
            or event["sequence"] != cursor
            or event["kind"] != kind
        ):
            raise SceneTrialRefused("Ordre des preuves de réparation modifié")
        _text(event["at"])
        cursor += 1
        return event["data"]

    final_paths: list[Path] = []
    for index in range(2):
        before = compiled.baseline if index == 0 else compiled.expected[index - 1]
        for phase in ("guard", "after"):
            label = f"{phase}:{index}"
            expected = before if phase == "guard" else compiled.expected[index]
            captures: list[dict[str, object]] = []
            capture_paths: list[Path] = []
            while cursor < len(events) and _d(events[cursor]).get("kind") == "read_attempt":
                if take("read_attempt") != label:
                    raise SceneTrialRefused("Lecture de réparation hors phase")
                item = object_fields(
                    take("capture"), "label file hash differences", "repair capture"
                )
                if item["label"] != label or item["file"] != f"capture-{reads:02d}.json":
                    raise SceneTrialRefused("Capture de réparation hors phase")
                target = path.parent / str(item["file"])
                _safe(target)
                raw = read_bounded(target, MAX_BYTES)
                state = _state(decode_document(raw))
                if item["hash"] != _hash(state) or _hash(item["differences"]) != _hash(
                    _diff(expected, state)
                ):
                    raise SceneTrialRefused("Capture ou différences de réparation modifiées")
                if phase == "guard":
                    if _stable(state) != _stable(expected):
                        raise SceneTrialRefused("Garde de réparation non prouvée")
                else:
                    scene_repair._partial(state, before, expected, index, compiled)
                pins[target.resolve()] = hashlib.sha256(raw).hexdigest()
                captures.append(state)
                capture_paths.append(target.resolve())
                reads += 1
                if len(captures) > (2 if phase == "guard" else 12):
                    raise SceneTrialRefused("Budget de réparation dépassé")
            if len(captures) < 2 or any(
                _stable(state) != _stable(expected) for state in captures[-2:]
            ):
                raise SceneTrialRefused("Deux captures finales exactes de réparation requises")
            if phase == "guard":
                if _hash(take("guard_verified")) != _hash(
                    {"label": label, "stableHash": _stable(before)}
                ):
                    raise SceneTrialRefused("Garde de réparation altérée")
                if _hash(take("put_attempt")) != _hash(
                    {"index": index, "operation": compiled.operations[index]}
                ):
                    raise SceneTrialRefused("PUT de réparation hors portée")
            else:
                if _hash(take("post_verified")) != _hash(
                    {"index": index, "stableHash": _stable(expected)}
                ):
                    raise SceneTrialRefused("Publication de réparation non prouvée")
                if _hash(take("completed")) != _hash(index):
                    raise SceneTrialRefused("Fin de PUT de réparation altérée")
                final_paths = capture_paths[-2:]
    if (
        take("verified") is not None
        or cursor != len(events)
        or type(record["reads"]) is not int
        or record["reads"] != reads
        or reads > scene_repair.BUDGETS["reads"]
    ):
        raise SceneTrialRefused("Résumé de réparation différent des preuves ordonnées")
    return path, record, compiled, final_paths


def _compile_repaired_witness(value: object) -> _Witness:
    plan = object_fields(value, _REPAIRED_PLAN_FIELDS, "repaired witness")
    if plan["mode"] not in ("fixture", "hardware") or _sha(plan["reviewHash"]) != _seal(
        plan, "reviewHash"
    ):
        raise SceneTrialRefused("Revue réparée modifiée")
    software = software_hashes()
    for key, expected in (
        ("software", software),
        ("sequence", SEQUENCE),
        ("envelope", REPAIRED_ENVELOPE),
        ("budgets", BUDGETS),
    ):
        if _hash(plan[key]) != _hash(expected):
            raise SceneTrialRefused(f"Contrat {key} différent de la revue")
    pins = {path.resolve(): software[path.name] for path in _software_paths()}
    for path in pins:
        _safe(path)
    parent_path, record, repaired, final_paths = _audited_repair(
        plan["verifiedRepairJournal"], pins
    )
    if (
        plan["priorReviewHash"] != record["reviewHash"]
        or plan["priorAuthorizationHash"] != _hash(record["authorization"])
        or plan["mode"] != record["mode"]
        or _hash(plan["target"]) != _hash(repaired.plan["target"])
        or _hash(plan["metadata"]) != _hash(repaired.plan["metadata"])
    ):
        raise SceneTrialRefused("Origine de la réparation ou cible différente")
    baselines = plan["baseline"]
    if (
        not isinstance(baselines, list)
        or len(baselines) != 2
        or [Path(_text(_d(pin).get("path"))).resolve() for pin in baselines] != final_paths
    ):
        raise SceneTrialRefused("Les deux dernières captures de réparation sont requises")
    first, second = [_state(_pin(pin, pins)) for pin in baselines]
    if (
        _stable(first) != _stable(second)
        or _stable(first) != _stable(repaired.expected[1])
        or first["dirty"] is not True
        or first["dialogOpen"] is not False
        or scene_repair._amp(first).get("On") is not True
    ):
        raise SceneTrialRefused("Baseline réparé complet stable avec ampli ON requis")
    access = object_fields(
        plan["access"],
        "bank offButton onButton offLabel onLabel tempoReservation tunerReservation",
        "access",
    )
    if (
        access["bank"] != "A"
        or access["offButton"] not in ("2", "3", "4")
        or access["onButton"] not in ("2", "3", "4")
        or access["offButton"] == access["onButton"]
        or access["offLabel"] != "FW QA OFF"
        or access["onLabel"] != "FW QA ON"
    ):
        raise SceneTrialRefused(
            "Deux boutons centraux distincts réellement confirmés en banque A requis"
        )
    for item in access.values():
        _text(item)
    _metadata(plan, first, pins, REPAIRED_ENVELOPE)
    _admissible(first, first, REPAIRED_ENVELOPE)
    return _Witness(
        deepcopy(plan), first, pins, deepcopy(REPAIRED_ENVELOPE), deepcopy(SEQUENCE), parent_path
    )


def validate_scene_witness_plan(value: object) -> list[str]:
    """Validate only local evidence and reviewed hypothesis; never read a device."""
    try:
        _compile_witness(value)
    except (ValueError, OSError, KeyError, TypeError, UnicodeError) as exc:
        return [str(exc)]
    return []


def _pins(witness: _Witness) -> None:
    for path, digest in witness.pins.items():
        _safe(path)
        if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
            raise SceneTrialRefused("Preuve ou logiciel modifié pendant observation")


def _consent(value: object, plan: dict[str, object]) -> dict[str, object]:
    consent = object_fields(
        value,
        "prior_review_hash scope physical_labels_confirmed three_short_presses_confirmed operator",
        "authorization",
    )
    if (
        consent["prior_review_hash"] != plan["priorReviewHash"]
        or consent["scope"] != "scene_human_witness"
        or consent["physical_labels_confirmed"] is not True
        or consent["three_short_presses_confirmed"] is not True
    ):
        raise SceneTrialRefused("Accord des trois gestes référencé et constat physique réel requis")
    _text(consent["operator"])
    return consent


def _capture(
    path: Path,
    record: dict[str, object],
    reader: SceneWitnessReader,
    action: str,
    previous: dict[str, object],
) -> dict[str, object]:
    count = cast(int, record["readCount"])
    if count >= BUDGETS["reads"]:
        raise SceneTrialRefused("Budget de lectures épuisé")
    record["readCount"] = count + 1
    _event(record, "read_attempt", action)
    _persist(path, record)  # A failed read consumes its budget as well.
    raw = reader.read_state()
    filename = f"capture-{count:02d}.json"
    target = path.parent / filename
    _safe(target)
    if target.exists():
        raise SceneTrialRefused("Capture existante : aucun rejeu")
    write_document(target, raw)
    try:
        deltas: object = _diff(previous, raw)
    except (ValueError, TypeError, KeyError):
        deltas = None  # Malformed publication still has its complete immutable payload.
    _event(
        record,
        "capture",
        {"action": action, "file": filename, "hash": _hash(raw), "deltas": deltas},
    )
    _persist(path, record)
    return raw


def _observe(
    path: Path,
    record: dict[str, object],
    witness: _Witness,
    reader: SceneWitnessReader,
    action: str,
    previous: dict[str, object],
) -> dict[str, object]:
    initial = action == "initial"
    on = True if initial else cast(bool, witness.sequence[cast(int, record["nextStep"])]["On"])
    started, last = time.monotonic(), None
    for index in range(2 if initial else BUDGETS["settleReads"]):
        if not initial and time.monotonic() - started >= BUDGETS["settleSeconds"]:
            break
        raw = _capture(path, record, reader, action, previous)
        actual = _admissible(raw, witness.baseline, witness.envelope)
        if initial and _stable(actual) != _stable(witness.baseline):
            raise SceneTrialRefused("Départ différent du baseline revu")
        actual_on = _d(_d(_d(actual["snapshot"])["blocks"])["Amp"])["On"]
        matches = actual_on is on and (initial or time.monotonic() - started <= 8)
        if matches and last is not None and _stable(last) == _stable(actual):
            _event(
                record,
                "observed",
                {
                    "action": action,
                    "stableHash": _stable(actual),
                    "deltas": _diff(previous, actual),
                },
            )
            return actual
        last = actual if matches else None
        if not initial and index < BUDGETS["settleReads"] - 1:
            time.sleep(min(SETTLE_INTERVAL_SECONDS, max(0, 8 - (time.monotonic() - started))))
    raise SceneTrialRefused("Effet On et état complet non stabilisés dans le budget")


def _challenge(record: dict[str, object], state: dict[str, object], witness: _Witness) -> None:
    step = cast(int, record["nextStep"])
    challenge: dict[str, object] = {
        "action": witness.sequence[step]["action"],
        "reviewHash": record["reviewHash"],
        "sequence": len(cast(list[object], record["events"])),
        "beforeStateHash": _stable(state),
        "nonce": uuid.uuid4().hex,
    }
    challenge["token"] = _hash(challenge)
    record.update(state="awaiting_" + str(challenge["action"]), challenge=challenge)
    _event(record, "challenge", deepcopy(challenge))


def _unknown(path: Path, record: dict[str, object]) -> dict[str, object]:
    record.update(state="unknown", challenge=None, failure="observation_not_proven")
    _event(record, "unknown", "observation_not_proven")
    _persist(path, record)
    return deepcopy(record)


def _reservation(path: Path, plan_path: Path, record: dict[str, object], witness: _Witness) -> None:
    marker_path = witness.parent_path.parent / ".scene-witness.started.json"
    _safe(marker_path)
    raw = read_bounded(marker_path, MAX_BYTES)
    marker = object_fields(
        decode_document(raw),
        "reviewHash journalDirectory planPath planFileHash authorization reservationHash",
        "reservation",
    )
    if (
        marker["reservationHash"] != _seal(marker, "reservationHash")
        or marker["reservationHash"] != record["reservationHash"]
        or marker["reviewHash"] != record["reviewHash"]
        or marker["planFileHash"] != record["planFileHash"]
        or marker["planPath"] != str(plan_path.resolve())
        or _hash(marker["authorization"]) != _hash(record["authorization"])
        or marker["journalDirectory"] != str(path.parent.resolve())
        or path.name != "journal.json"
    ):
        raise SceneTrialRefused("Journal hors réservation d'origine")
    witness.pins[marker_path.resolve()] = hashlib.sha256(raw).hexdigest()


def _read(path: Path) -> tuple[dict[str, object], _Witness, dict[str, object]]:
    _safe(path)
    record = object_fields(
        decode_document(read_bounded(path, MAX_BYTES)), _JOURNAL_FIELDS, "journal"
    )
    if (
        record["schemaVersion"] != JOURNAL_SCHEMA
        or record["journalHash"] != _seal(record, "journalHash")
        or record["nativeReady"] is not False
        or record["hardwareQualified"] is not False
    ):
        raise SceneTrialRefused("Journal témoin altéré")
    plan_path = Path(_text(record["planPath"]))
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    if hashlib.sha256(raw).hexdigest() != record["planFileHash"]:
        raise SceneTrialRefused("Fichier plan modifié")
    witness = _compile_witness(decode_document(raw))
    if (
        _hash(witness.plan) != _hash(record["plan"])
        or witness.plan["reviewHash"] != record["reviewHash"]
        or witness.plan["mode"] != record["mode"]
    ):
        raise SceneTrialRefused("Journal lié à un autre plan")
    witness.pins[plan_path.resolve()] = str(record["planFileHash"])
    _consent(record["authorization"], witness.plan)
    _reservation(path, plan_path, record, witness)
    state = _audit(path, record, witness)
    return record, witness, state


def _audit(path: Path, record: dict[str, object], witness: _Witness) -> dict[str, object]:
    events = record["events"]
    if not isinstance(events, list) or len(events) > 100:
        raise SceneTrialRefused("Événements non bornés")
    current, action, phase = deepcopy(witness.baseline), "initial", "capture"
    captures: list[dict[str, object]] = []
    read_pending, reads, gestures, completed = False, 0, 0, 0
    challenge: object = None
    for index, raw in enumerate(events):
        event = object_fields(raw, "sequence kind data at", "event")
        if type(event["sequence"]) is not int or event["sequence"] != index:
            raise SceneTrialRefused("Ordre des preuves modifié")
        _text(event["at"])
        kind, data = event["kind"], event["data"]
        if kind == "unknown":
            if index != len(events) - 1 or record["state"] != "unknown":
                raise SceneTrialRefused("Incertitude terminale requise")
            phase, challenge = "unknown", None
            break
        if kind == "read_attempt" and phase == "capture" and not read_pending and data == action:
            reads += 1
            read_pending = True
        elif kind == "capture" and phase == "capture" and read_pending:
            item = object_fields(data, "action file hash deltas", "capture")
            if item["action"] != action or item["file"] != f"capture-{reads - 1:02d}.json":
                raise SceneTrialRefused("Capture hors phase")
            target = path.parent / str(item["file"])
            _safe(target)
            payload = read_bounded(target, MAX_BYTES)
            observed = _d(decode_document(payload))
            if _hash(observed) != _sha(item["hash"]):
                raise SceneTrialRefused("Capture modifiée")
            try:
                deltas: object = _diff(current, observed)
            except (ValueError, TypeError, KeyError):
                deltas = None
            if _hash(item["deltas"]) != _hash(deltas):
                raise SceneTrialRefused("Différences de publication modifiées")
            witness.pins[target.resolve()] = hashlib.sha256(payload).hexdigest()
            captures.append(observed)
            read_pending = False
            if len(captures) > (2 if action == "initial" else 12):
                raise SceneTrialRefused("Budget par geste dépassé")
        elif kind == "observed" and phase == "capture" and not read_pending:
            item = object_fields(data, "action stableHash deltas", "observed")
            if len(captures) < 2 or item["action"] != action:
                raise SceneTrialRefused("Double lecture manquante")
            for observed in captures:
                _admissible(observed, witness.baseline, witness.envelope)
            first, second = captures[-2:]
            on = True if action == "initial" else witness.sequence[completed]["On"]
            if (
                _stable(first) != _stable(second)
                or item["stableHash"] != _stable(second)
                or _d(_d(_d(second["snapshot"])["blocks"])["Amp"])["On"] is not on
                or _hash(item["deltas"]) != _hash(_diff(current, second))
                or (action == "initial" and _stable(second) != _stable(witness.baseline))
            ):
                raise SceneTrialRefused("Effet ou différences non prouvés")
            current = second
            completed += 0 if action == "initial" else 1
            captures.clear()
            phase = "complete" if completed == 3 else "challenge"
        elif kind == "challenge" and phase == "challenge":
            item = object_fields(
                data, "action reviewHash sequence beforeStateHash nonce token", "challenge"
            )
            action = str(witness.sequence[completed]["action"])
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
            _human_report(data, action, witness.plan)
            gestures += 1
            phase, challenge = "capture", None
        else:
            raise SceneTrialRefused("Événement sans précondition démontrée")
    expected_phase = "unknown" if phase in ("capture", "challenge") else phase
    if (
        type(record["nextStep"]) is not int
        or record["nextStep"] != completed
        or type(record["readCount"]) is not int
        or record["readCount"] != reads
        or reads > 38
        or type(record["gestures"]) is not int
        or record["gestures"] != gestures
        or gestures > 3
        or record["state"] != expected_phase
        or _hash(record["challenge"]) != _hash(challenge)
        or record["failure"] != ("observation_not_proven" if phase == "unknown" else None)
    ):
        raise SceneTrialRefused("Résumé différent des preuves ordonnées")
    return current


def start_scene_witness(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: SceneWitnessAuthorization,
    reader: SceneWitnessReader,
) -> dict[str, object]:
    """Read the exact baseline and durably publish the first human challenge."""
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    witness = _compile_witness(decode_document(raw))
    if reader.mode != witness.plan["mode"]:
        raise SceneTrialRefused("Lecteur fixture/matériel différent")
    consent = _consent(asdict(authorization), witness.plan)
    digest = hashlib.sha256(raw).hexdigest()
    witness.pins[plan_path.resolve()] = digest
    directory = journal_root / str(witness.plan["reviewHash"])
    _safe(directory)
    marker: dict[str, object] = {
        "reviewHash": witness.plan["reviewHash"],
        "journalDirectory": str(directory.resolve()),
        "planFileHash": digest,
        "planPath": str(plan_path.resolve()),
        "authorization": consent,
    }
    marker["reservationHash"] = _seal(marker, "reservationHash")
    marker_path = witness.parent_path.parent / ".scene-witness.started.json"
    _safe(marker_path)
    marker_bytes = json.dumps(marker, sort_keys=True, allow_nan=False).encode()
    try:
        with marker_path.open("xb") as stream:
            stream.write(marker_bytes)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused("Campagne déjà commencée ; aucun rejeu") from None
    witness.pins[marker_path.resolve()] = hashlib.sha256(marker_bytes).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        "schemaVersion": JOURNAL_SCHEMA,
        "mode": witness.plan["mode"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": digest,
        "plan": witness.plan,
        "reviewHash": witness.plan["reviewHash"],
        "reservationHash": marker["reservationHash"],
        "authorization": consent,
        "state": "unknown",
        "nextStep": 0,
        "challenge": None,
        "events": [],
        "gestures": 0,
        "readCount": 0,
        "failure": None,
        "nativeReady": False,
        "hardwareQualified": False,
    }
    with _lock(path):
        _persist(path, record)
        try:
            _pins(witness)
            _observe(path, record, witness, reader, "initial", witness.baseline)
            _pins(witness)
            _challenge(record, witness.baseline, witness)
            _persist(path, record)
        except BaseException as exc:
            result = _unknown(path, record)
            if not isinstance(exc, Exception):
                raise
            return result
    return deepcopy(record)


def observe_scene_witness(
    journal_path: Path,
    *,
    checkpoint_token: str,
    human_report: SceneHumanObservation,
    reader: SceneWitnessReader,
) -> dict[str, object]:
    """Corroborate one reported human press; never trigger it or restore native state."""
    with _lock(journal_path):
        record, witness, previous = _read(journal_path)
        events = cast(list[dict[str, object]], record["events"])
        challenge = _d(record["challenge"])
        if (
            reader.mode != witness.plan["mode"]
            or not events
            or events[-1]["kind"] != "challenge"
            or record["state"] != "awaiting_" + human_report.action
            or _hash(events[-1]["data"]) != _hash(challenge)
            or checkpoint_token != challenge.get("token")
        ):
            raise SceneTrialRefused("Défi absent, périmé ou incertain")
        _human_report(asdict(human_report), str(challenge["action"]), witness.plan)
        try:
            _pins(witness)
            record.update(
                state="unknown", challenge=None, gestures=cast(int, record["gestures"]) + 1
            )
            _event(record, "report", asdict(human_report))
            _persist(journal_path, record)
            current = _observe(journal_path, record, witness, reader, human_report.action, previous)
            record["nextStep"] = cast(int, record["nextStep"]) + 1
            _pins(witness)
            if record["nextStep"] == 3:
                record["state"] = "complete"
            else:
                _challenge(record, current, witness)
            _persist(journal_path, record)
        except BaseException as exc:
            result = _unknown(journal_path, record)
            if not isinstance(exc, Exception):
                raise
            return result
        return deepcopy(record)
