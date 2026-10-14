"""Portable descriptive evidence from audited, immutable scene campaigns only.

This report is not a capability profile accepted by the native compiler. It owns
no transport and does not qualify persistence, audio, other rigs or other gestures.
"""

from __future__ import annotations

import hashlib
from copy import deepcopy
from datetime import datetime
from pathlib import Path
from typing import cast

from fretwise.rig_research import scene_finish, scene_witness
from fretwise.rig_research.dossier import decode_document, read_bounded
from fretwise.rig_research.qualification import _safe
from fretwise.rig_research.scene_qualification import (
    MAX_BYTES,
    SceneTrialRefused,
    _d,
    _hash,
    _pin,
    _stable,
    _state,
    _text,
)

SCHEMA_VERSION = "headrush.scene-evidence.v1"
PRODUCER_VERSION = "1"
LIMITATIONS = [
    "observations_scoped_to_this_device_firmware_rig_target_and_short_press_sequence",
    "bank_A_is_a_plan_target_not_a_visually_attested_letter",
    "physical_positions_and_labels_are_human_reports_correlated_with_native_readback",
    "native_indicators_are_recorded_without_general_semantic_qualification",
    "parent_unknown_is_preserved_not_promoted_to_success",
    "dirty_false_does_not_prove_save_or_persistence",
    "persistence_audio_disconnected_play_and_other_gestures_not_qualified",
    "not_a_native_compiler_profile_or_authorization_for_further_actions",
]


def _timestamp(value: object) -> str:
    text = _text(value)
    parsed = datetime.fromisoformat(text)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise SceneTrialRefused("Horodatage avec fuseau explicite requis")
    return text


def _read_pinned(path: Path, pins: dict[Path, str]) -> dict[str, object]:
    _safe(path)
    raw = read_bounded(path, MAX_BYTES)
    if hashlib.sha256(raw).hexdigest() != pins.get(path.resolve()):
        raise SceneTrialRefused("Preuve non auditée ou modifiée pendant consolidation")
    return _d(decode_document(raw))


def _capture(
    path: Path,
    pins: dict[Path, str],
    source: str,
) -> tuple[dict[str, object], dict[str, object]]:
    state = _state(_read_pinned(path, pins))
    return state, {
        "source": source,
        "fileName": path.name,
        "fileSha256": pins[path.resolve()],
        "documentSha256": _hash(state),
        "capturedAt": _timestamp(_d(state["snapshot"])["capturedAt"]),
        "stableStateHash": _stable(state),
    }


def _campaign(record: dict[str, object], path: Path, pins: dict[Path, str]) -> dict[str, object]:
    return {
        "schemaVersion": record["schemaVersion"],
        "mode": record["mode"],
        "reviewHash": record["reviewHash"],
        "journalHash": record["journalHash"],
        "journalFileSha256": pins[path.resolve()],
        "authorizationHash": _hash(record["authorization"]),
        "state": record["state"],
        "gestures": record["gestures"],
        "reads": record.get("readCount", record.get("reads")),
    }


def _observation(
    action: str,
    report: dict[str, object],
    before: dict[str, object],
    after: dict[str, object],
    capture_refs: list[dict[str, object]],
    basis: str,
) -> dict[str, object]:
    human = _d(report["data"])
    fs = _d(_d(after["snapshot"])["footswitch"])
    return {
        "action": action,
        "basis": basis,
        # The serialized bank is copied from the reviewed plan, not a visual finding.
        "humanReport": {key: deepcopy(value) for key, value in human.items() if key != "bank"},
        "humanReportHash": _hash(human),
        "reportedAt": _timestamp(report["at"]),
        "observedAt": capture_refs[-1]["capturedAt"],
        "beforeStateHash": _stable(before),
        "afterStateHash": _stable(after),
        "ampOn": scene_finish._amp(after)["On"],
        "dirty": after["dirty"],
        "indicators": {key: deepcopy(fs[key]) for key in scene_witness.REPAIRED_ENVELOPE},
        "stableReadCount": 2,
        "captureRefs": capture_refs,
    }


def build_scene_evidence(journal_path: Path) -> dict[str, object]:
    """Audit a complete two-gesture finish and describe its preceding OFF evidence.

    Reads only local files. Raises ValueError/OSError for missing, changed or
    inconsistent proofs. Repeating the same build produces the same evidence ID.
    """
    _safe(journal_path)
    initial_bytes = read_bounded(journal_path, MAX_BYTES)
    producer_path = Path(__file__).resolve()
    producer_hash = hashlib.sha256(read_bounded(producer_path, MAX_BYTES)).hexdigest()
    record, compiled, final_state = scene_finish._read(journal_path)
    if (
        _hash(record) != _hash(decode_document(initial_bytes))
        or record["state"] != "complete"
        or _hash([record["gestures"], record["nextStep"]]) != _hash([2, 2])
        or record["challenge"] is not None
        or record["failure"] is not None
    ):
        raise SceneTrialRefused("Deux derniers gestes complètement audités requis")
    pins = compiled.pins
    pins[journal_path.resolve()] = hashlib.sha256(initial_bytes).hexdigest()
    pins[producer_path] = producer_hash
    scene_finish._pins(compiled)
    plan = compiled.plan
    parent_path = compiled.parent_path
    parent = _read_pinned(parent_path, pins)
    parent_plan = _d(parent["plan"])
    repair_ref = _d(plan["verifiedRepairJournal"])
    repair_path = Path(str(repair_ref["path"]))
    repair = _read_pinned(repair_path, pins)
    parent_events = cast(list[dict[str, object]], parent["events"])
    first_report = next(event for event in parent_events if event["kind"] == "report")
    first_baseline_ref = cast(list[object], parent_plan["baseline"])[0]
    before = _state(_pin(first_baseline_ref, pins))
    _, original_ref = _capture(parent_path.parent / "capture-02.json", pins, "parent_off")
    references = [original_ref]
    for reference in cast(list[dict[str, object]], plan["baseline"]):
        reconciled, capture_ref = _capture(Path(str(reference["path"])), pins, "reconciliation")
        references.append(capture_ref)
    observations = [
        _observation(
            "off", first_report, before, reconciled, references, "reconciled_parent_unknown"
        )
    ]
    current = reconciled
    report: dict[str, object] | None = None
    captures: list[dict[str, object]] = []
    for event in cast(list[dict[str, object]], record["events"]):
        if event["kind"] == "report":
            report, captures = event, []
        elif event["kind"] == "capture" and report is not None:
            item = _d(event["data"])
            observed, reference = _capture(journal_path.parent / str(item["file"]), pins, "finish")
            captures.append(reference)
        elif event["kind"] == "observed" and report is not None:
            observations.append(
                _observation(
                    str(_d(event["data"])["action"]),
                    report,
                    current,
                    observed,
                    captures,
                    "double_read_verified",
                )
            )
            current, report = observed, None
    if [row["action"] for row in observations] != ["off", "on", "off_again"] or _stable(
        current
    ) != _stable(final_state):
        raise SceneTrialRefused("Séquence corroborée incomplète")
    access = _d(plan["access"])
    mapping = _d(_d(repair["plan"])["mapping"])
    snapshot = _d(current["snapshot"])
    result: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "mode": record["mode"],
        "status": "observed_only" if record["mode"] == "hardware" else "simulated_only",
        "scope": {
            "device": deepcopy(snapshot["device"]),
            "rig": deepcopy(snapshot["rig"]),
            "target": deepcopy(plan["target"]),
        },
        "access": {
            "bank": {"value": access["bank"], "basis": "plan_target", "displayConfirmed": False},
            **{
                action: {
                    "button": access[action + "Button"],
                    "label": access[action + "Label"],
                    "nativeAssignment": mapping[action + "Assignment"],
                    "positionBasis": "human_report",
                    "assignmentBasis": "campaign_correlation",
                }
                for action in ("off", "on")
            },
        },
        "observations": observations,
        "provenance": {
            "producer": {
                "name": "fretwise.scene_evidence",
                "version": PRODUCER_VERSION,
                "sha256": producer_hash,
            },
            "software": deepcopy(plan["software"]),
            "finish": _campaign(record, journal_path, pins),
            "parent": _campaign(parent, parent_path, pins),
            "repair": _campaign(repair, repair_path, pins),
            "proofFiles": sorted(
                ({"fileName": path.name, "sha256": digest} for path, digest in pins.items()),
                key=lambda item: (item["fileName"], item["sha256"]),
            ),
        },
        "limitations": list(LIMITATIONS),
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    result["evidenceId"] = _hash(result)
    scene_finish._pins(compiled)
    return result
