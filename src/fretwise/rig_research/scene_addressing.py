"""Read explicitly admitted operator archives; never execute their collector code.

Admission is a project review of exact archive bytes, not a signature, fresh device
observation or general capability qualification. Hardware archives cannot admit
themselves by recalculating their checksums. Historical disputed access is unused.
"""

from __future__ import annotations

import hashlib
import re
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import cast

from fretwise.rig_research import scene_persistence
from fretwise.rig_research.dossier import DossierError, decode_document, read_bounded
from fretwise.rig_research.history import content_hash, object_fields, text_value
from fretwise.rig_research.qualification import _safe
from fretwise.rig_research.scene_evidence import _timestamp
from fretwise.rig_research.scene_qualification import MAX_BYTES, _d, _pin, _stable, _state

SCHEMA_VERSION = "headrush.scene-addressing-evidence.v1"
ARCHIVE_SCHEMA = "headrush.scene-addressing-archive.v1"
_ADMISSIONS_PATH = Path(__file__).with_name("scene_addressing_admissions.json")
_FLAGS = ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified")


def _require(condition: bool, location: str) -> None:
    if not condition:
        raise DossierError("addressing: " + location)


def _same(left: object, right: object) -> bool:
    return content_hash(left) == content_hash(right)


def _rows(value: object) -> list[dict[str, object]]:
    _require(isinstance(value, list), "liste requise")
    return [_d(item) for item in cast(list[object], value)]


def _sha(value: object) -> str:
    _require(
        isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None, "SHA256 requis"
    )
    return cast(str, value)


def _time(value: object) -> datetime:
    return datetime.fromisoformat(_timestamp(value))


def _read(path: Path, pins: dict[Path, str], expected: str | None = None) -> dict[str, object]:
    _safe(path)
    raw = read_bounded(path, MAX_BYTES)
    digest = hashlib.sha256(raw).hexdigest()
    previous = pins.get(path.resolve())
    _require(
        previous in (None, digest) and expected in (None, digest),
        "empreinte de fichier différente: " + path.name,
    )
    pins[path.resolve()] = digest
    return _d(decode_document(raw))


def _admit(h15: str, off: str, pins: dict[Path, str]) -> dict[str, object]:
    document = object_fields(_read(_ADMISSIONS_PATH, pins), "schemaVersion entries", "admission")
    _require(
        document["schemaVersion"] == "headrush.scene-addressing-admissions.v1",
        "version admission inconnue",
    )
    rows = _rows(document["entries"])
    _require(0 < len(rows) <= 16, "admission vide ou excessive")
    identifiers: set[str] = set()
    journals: set[str] = set()
    selected = None
    for value in rows:
        row = object_fields(value, "id mode reviewedOn h15 off h12", "admission.entry")
        identifier = text_value(row["id"], "admission.id", 100)
        _require(
            identifier not in identifiers and row["mode"] in ("hardware", "fixture"),
            "admission répétée ou mode invalide",
        )
        identifiers.add(identifier)
        day = datetime.fromisoformat(str(row["reviewedOn"]))
        _require(day.date().isoformat() == row["reviewedOn"], "date admission invalide")
        for key in ("h15", "off", "h12"):
            _sha(row[key])
        _require(
            row["h15"] not in journals and row["off"] not in journals,
            "journal admis plusieurs fois",
        )
        journals.update((str(row["h15"]), str(row["off"])))
        if (row["h15"], row["off"]) == (h15, off):
            selected = row
    _require(selected is not None, "archives non admises par revue du projet")
    return cast(dict[str, object], selected)


def _pair(
    directory: Path, rows: list[dict[str, object]], stage: str, pins: dict[Path, str], *, h15: bool
) -> tuple[dict[str, object], list[dict[str, object]]]:
    _require(len(rows) == 2, "deux captures requises: " + stage)
    states, references = [], []
    names: set[str] = set()
    previous_time: datetime | None = None
    for row in rows:
        object_fields(row, "file sha256 phase at" if h15 else "file fileSha256 stage at", stage)
        name = text_value(row["file"], "capture.file", 200)
        _require(
            Path(name).name == name and name not in names and "/" not in name and "\\" not in name,
            "nom capture invalide ou répété",
        )
        names.add(name)
        _require(row["phase" if h15 else "stage"] == stage, "ordre des phases")
        state = _state(_read(directory / name, pins, _sha(row["sha256" if h15 else "fileSha256"])))
        stamp = _time(_d(state["snapshot"])["capturedAt"])
        stored = _time(row["at"])
        _require(
            stamp <= stored and (stored - stamp).total_seconds() <= 10,
            "horodatage capture incohérent",
        )
        _require(previous_time is None or stored > previous_time, "ordre des lectures")
        previous_time = stored
        _require(state["dirty"] is False and state["dialogOpen"] is False, "dirty/dialogue")
        states.append(state)
        references.append(
            {
                "fileName": name,
                "fileSha256": pins[(directory / name).resolve()],
                "capturedAt": _timestamp(_d(state["snapshot"])["capturedAt"]),
                "storedAt": row["at"],
                "stableStateHash": _stable(state),
            }
        )
    _require(_stable(states[0]) == _stable(states[1]), "paire instable: " + stage)
    return states[1], references


def _transition(state: dict[str, object], enabled: bool) -> dict[str, object]:
    result = deepcopy(state)
    snap = _d(result["snapshot"])
    _d(_d(snap["blocks"])["Amp"])["On"] = enabled
    _d(snap["footswitch"]).update(
        LastScene=7 if enabled else 6, SceneActive7=not enabled, SceneActive8=enabled
    )
    return result


def _press(row: dict[str, object], position: int, label: str, *, h15: bool) -> None:
    _require(
        _same(
            [
                row.get("position"),
                row.get("label"),
                row.get("pressCount"),
                row.get("shortReleased"),
            ],
            [position, label, 1, True],
        ),
        "déclaration d'appui incompatible",
    )
    text_value(row.get("statement" if h15 else "confirmation"), "report.statement", 2000)
    _time(row.get("recordedAt"))
    if h15:
        _require(
            row.get("ampOnVisible") is None or row.get("ampOnVisible") is (position == 4),
            "déclaration visuelle contradictoire",
        )


@dataclass
class _Addressing:
    evidence: dict[str, object]
    state: dict[str, object]
    metadata: dict[str, dict[str, object]]
    pins: dict[Path, str]

    def check(self) -> None:
        for path, digest in self.pins.items():
            _safe(path)
            _require(
                hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() == digest,
                "preuve modifiée pendant audit: " + path.name,
            )


def _audit(h15_path: Path, off_path: Path, pins: dict[Path, str] | None = None) -> _Addressing:
    pins = {} if pins is None else pins
    h15, off = _read(h15_path, pins), _read(off_path, pins)
    admission = _admit(pins[h15_path.resolve()], pins[off_path.resolve()], pins)
    producer = Path(__file__).resolve()
    pins[producer] = hashlib.sha256(read_bounded(producer, MAX_BYTES)).hexdigest()
    _require(
        h15.get("schemaVersion") == "operator.h15-wifi-log.v1"
        and off.get("schemaVersion") == "operator.scene-listening-log.v1",
        "versions archives",
    )
    _require(h15.get("mode") == admission["mode"], "mode différent de l'admission")
    _require(
        h15.get("recordHash") == content_hash({k: v for k, v in h15.items() if k != "recordHash"}),
        "checksum H15",
    )
    _require(h15.get("state") == off.get("state") == "complete", "campagnes incomplètes")
    _require(
        _same(
            [
                h15.get(k)
                for k in (
                    "readAttempts",
                    "probeAttempts",
                    "connectedPresses",
                    "offlinePresses",
                    "wifiChanges",
                    "declaredPressCount",
                )
            ],
            [6, 1, 1, 3, 2, 4],
        ),
        "compteurs H15",
    )
    _require(
        _same(
            [off.get(k) for k in ("readAttempts", "gesturesReported", "maxReads", "maxGestures")],
            [6, 2, 6, 2],
        ),
        "compteurs OFF",
    )
    for record, keys in (
        (h15, ("puts", "loads", "save", "discard")),
        (off, ("softwareWrites", "loads", "save", "discard", "networkDisconnect")),
    ):
        _require(_same([record.get(k) for k in keys], [0] * len(keys)), "effets hors portée")
    _require(
        h15.get("actualHumanActionCountKnown") is True
        and h15.get("challenge") is None
        and not any(k in h15 for k in ("failureType", "pendingRead")),
        "H15 arrêté ou incertain",
    )
    _require(
        h15.get("wifiOffConfirmed") is True and h15.get("wifiOnConfirmed") is True,
        "confirmations Wi-Fi absentes",
    )
    for name, digest in _d(h15["pins"]).items():
        path = Path(name)
        _require(path.is_absolute(), "pin absolu requis")
        _safe(path)
        pinned_bytes = read_bounded(path, MAX_BYTES)
        _require(hashlib.sha256(pinned_bytes).hexdigest() == _sha(digest), "pin H15 périmé")
        _require(pins.get(path.resolve(), digest) == digest, "collision pin")
        pins[path.resolve()] = str(digest)
    plan = _read(Path(str(h15["planPath"])), pins, _sha(h15["planHash"]))
    marker = _read(Path(str(h15["marker"])), pins)
    _require(
        marker == {"journal": str(h15_path.resolve()), "planHash": h15["planHash"]},
        "réservation H15 déplacée",
    )
    h12_ref = _d(plan["h12"])
    _require(h12_ref.get("sha256") == admission["h12"], "ancre H12 différente")
    h12_path = Path(str(h12_ref["path"]))
    h12 = _read(h12_path, pins, _sha(admission["h12"]))
    compiled = scene_persistence._compile(h12["plan"])
    _require(
        _same(
            [h12.get(k) for k in ("state", "mode", "save", "loads", "completed")],
            ["complete", admission["mode"], 1, 2, 3],
        ),
        "ancre H12 incomplète",
    )
    _require(
        all(pins.get(p, digest) == digest for p, digest in compiled.pins.items()),
        "preuve modifiée pendant audit historique",
    )
    pins.update(compiled.pins)
    parent = _read(compiled.parent_path, pins)
    parent_plan = _d(parent["plan"])
    target = _d(parent_plan["target"])
    _require(
        target.get("module") == "Amp" and target.get("path") == "/Evil/Engine/Patch/Amp",
        "cible différente du bypass Amp.On",
    )
    hc, oc = _rows(h15["captures"]), _rows(off["captures"])
    _require(len(hc) == len(oc) == 6, "six captures par campagne")
    hp = [
        _pair(h15_path.parent, hc[i : i + 2], stage, pins, h15=True)
        for i, stage in zip((0, 2, 4), ("preflight", "connected_on", "final"), strict=True)
    ]
    op = [
        _pair(off_path.parent, oc[i : i + 2], stage, pins, h15=False)
        for i, stage in zip((0, 2, 4), ("preflight", "off_first", "off_repeat"), strict=True)
    ]
    _require(
        len({str(row["file"]) for row in hc}) == len({str(row["file"]) for row in oc}) == 6,
        "capture réutilisée dans plusieurs phases",
    )
    off_state = hp[0][0]
    _require(_stable(off_state) == _stable(_transition(off_state, False)), "départ OFF strict")
    on_state = _transition(off_state, True)
    _require(
        all(
            _stable(state) == _stable(expected)
            for state, expected in (
                (hp[1][0], on_state),
                (hp[2][0], off_state),
                (op[0][0], on_state),
                (op[1][0], off_state),
                (op[2][0], off_state),
            )
        ),
        "deltas complets hors portée",
    )
    _require(
        _time(op[2][1][-1]["storedAt"]) < _time(hp[0][1][0]["capturedAt"]),
        "chronologie entre campagnes",
    )
    _require(_stable(off_state) == _stable(compiled.scratch), "configuration historique différente")
    hr, oreports = _rows(h15["reports"]), _rows(off["reports"])
    _require(len(hr) == 6 and len(oreports) == 2, "rapports incomplets")
    _require(
        [r.get("action") for r in (hr[0], *hr[2:5])]
        == ["connected_on", "offline_off_1", "offline_on", "offline_off_2"],
        "ordre des gestes",
    )
    _require(
        hr[1].get("wifiEnabled") is False and hr[5].get("wifiEnabled") is True,
        "ordre des déclarations Wi-Fi",
    )
    for row, position in zip((hr[0], *hr[2:5]), (4, 3, 4, 3), strict=True):
        _press(row, position, "FW QA ON" if position == 4 else "FW QA OFF", h15=True)
    for index, row in enumerate(oreports, 1):
        _press(row, 3, "FW QA OFF", h15=False)
        _require(type(row.get("step")) is int and row["step"] == index, "ordre rapports OFF")
    for before, report, after in (
        (hp[0], hr[0], hp[1]),
        (op[0], oreports[0], op[1]),
        (op[1], oreports[1], op[2]),
    ):
        _require(
            _time(before[1][-1]["storedAt"]) < _time(report["recordedAt"])
            and _time(report["recordedAt"]).replace(microsecond=0)
            <= _time(after[1][0]["capturedAt"])
            and _time(report["recordedAt"]) < _time(after[1][0]["storedAt"]),
            "rapport hors intervalle causal",
        )
    _require(
        all(_time(a["recordedAt"]) < _time(b["recordedAt"]) for a, b in zip(hr, hr[1:])),
        "chronologie déclarations H15",
    )
    attempts = _rows(h15["humanAttempts"])
    _require(
        len(attempts) == 6 and all(r.get("status") == "accepted_declaration" for r in attempts),
        "déclaration rejetée ou inconnue",
    )
    _require(
        all(h15.get(key) is False for key in (*_FLAGS, "intermediateNativeStatesObserved")),
        "qualification indue dans archive",
    )
    probe = object_fields(h15["probeResult"], "outcome errorType causeType", "probe")
    _require(
        probe["outcome"] == "unreachable_observed"
        and probe["errorType"] == "WifiUnreachableBeforeHTTP",
        "résultat sonde incompatible",
    )
    for report, attempt in zip(hr, attempts, strict=True):
        raw = _d(attempt.get("raw"))
        expected = (
            {
                "enabled": report["wifiEnabled"],
                "token": raw.get("token"),
                "statement": report["statement"],
            }
            if "wifiEnabled" in report
            else {k: v for k, v in report.items() if k not in ("action", "recordedAt")}
        )
        _require(_same(raw, expected), "rapport différent de la déclaration archivée")
    snap = _d(off_state["snapshot"])
    access = {
        "bank": {
            "value": _d(parent_plan["access"])["bank"],
            "basis": "historical_plan_target",
            "displayConfirmed": False,
        },
        **{
            action: {
                "button": str(button),
                "label": label,
                "nativeAssignment": index,
                "positionBasis": "human_report",
                "assignmentBasis": "campaign_correlation",
            }
            for action, button, index, label in (
                ("off", 3, 7, "FW QA OFF"),
                ("on", 4, 8, "FW QA ON"),
            )
        },
    }
    fs = _d(snap["footswitch"])
    for action, mode in (("off", 2), ("on", 1)):
        row = _d(access[action])
        assignment_index = row["nativeAssignment"]
        _require(
            _same(
                [
                    fs.get(k)
                    for k in (
                        f"ModeNew{assignment_index}",
                        f"UserFootSwitchText{assignment_index}",
                        f"Scene{assignment_index}_{target['slot']}_Mode",
                    )
                ],
                [2, row["label"], mode],
            ),
            "configuration native incompatible",
        )
    evidence: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "mode": admission["mode"],
        "status": "observed_only" if admission["mode"] == "hardware" else "simulated_only",
        "scope": {
            "device": deepcopy(snap["device"]),
            "rig": deepcopy(snap["rig"]),
            "target": deepcopy(target),
        },
        "access": access,
        "observations": [
            {
                "action": action,
                "basis": "human_report_and_exact_double_read",
                "humanReport": deepcopy(report),
                "before": before[1],
                "after": after[1],
                "ampOn": enabled,
            }
            for action, report, before, after, enabled in (
                ("off", oreports[0], op[0], op[1], False),
                ("off_repeat", oreports[1], op[1], op[2], False),
                ("on", hr[0], hp[0], hp[1], True),
            )
        ],
        "wifi": {
            "basis": "human_reports_and_connection_probe",
            "probe": deepcopy(h15["probeResult"]),
            "reports": deepcopy(hr[1:]),
            "finalOff": hp[2][1],
            "intermediateNativeStatesObserved": False,
            "allLinksDisconnectedProven": False,
        },
        "provenance": {
            "basis": "project_admitted_operator_archives_not_signed_device_proofs",
            "admission": deepcopy(admission),
            "archives": {"h15": pins[h15_path.resolve()], "off": pins[off_path.resolve()]},
            "configurationAnchor": admission["h12"],
            "historicalFinishJournalHash": parent["journalHash"],
            "historicalAccessReused": False,
            "producer": {
                "name": "fretwise.scene_addressing",
                "version": "1",
                "sha256": pins[producer],
            },
            "admissionsSha256": pins[_ADMISSIONS_PATH.resolve()],
        },
        "limitations": [
            "Archived observations, not live state or execution permission.",
            "Capture timestamps have second precision; subsecond order is not inferred.",
            "OFF3 and ON4 short released presses on this exact configuration only.",
            "No bank display, generic toggle, hold or arbitrary sequence qualification.",
            "Wi-Fi intermediate native states unknown; final OFF does not reconstruct them.",
            "No general native, audio, persistence or disconnected-control qualification.",
        ],
        **dict.fromkeys(_FLAGS, False),
    }
    evidence["evidenceId"] = content_hash(evidence)
    meta = _d(parent_plan["metadata"])
    result = _Addressing(
        evidence,
        off_state,
        {k: _d(_d(_pin(meta[k], pins))["properties"]) for k in ("amp", "footswitch")},
        pins,
    )
    result.check()
    return result


def build_scene_addressing_evidence(h15_journal: Path, off_journal: Path) -> dict[str, object]:
    """Audit two admitted local campaigns and return deterministic descriptive evidence."""
    return _audit(h15_journal, off_journal).evidence


def _read_archive(path: Path) -> _Addressing:
    pins: dict[Path, str] = {}
    document = object_fields(_read(path, pins), "schemaVersion h15 off", "addressingArchive")
    _require(document["schemaVersion"] == ARCHIVE_SCHEMA, "version descripteur inconnue")
    paths = []
    for key in ("h15", "off"):
        row = object_fields(document[key], "path sha256", "addressingArchive." + key)
        target = Path(text_value(row["path"], key + ".path", 2000))
        _require(target.is_absolute(), "chemin d'archive absolu requis")
        _read(target, pins, _sha(row["sha256"]))
        paths.append(target)
    return _audit(paths[0], paths[1], pins)
