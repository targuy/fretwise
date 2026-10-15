"""Calculate a bounded native preview from an intention and audited local evidence.

No transport, authorization or executable performance profile is produced. Existing
semantic commands remain intact; separate coverage records assertions, proposed
property changes and explicit refusals. The first scope is the observed pair of
single-state Amp bypass scenes on the same rig, device and firmware.
"""

from __future__ import annotations

import hashlib
import inspect
import re
from copy import deepcopy
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import cast

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.devices.headrush_core.plan import build_plan
from fretwise.rig_research import scene_finish, scene_witness
from fretwise.rig_research.design import validate_candidates
from fretwise.rig_research.dossier import DossierError, decode_document, read_bounded
from fretwise.rig_research.history import content_hash, object_fields, text_value
from fretwise.rig_research.performance import compile_performance, validate_performance_intent
from fretwise.rig_research.qualification import _safe, _stable_content
from fretwise.rig_research.resources import validate_resources_document
from fretwise.rig_research.scene_evidence import _timestamp, build_scene_evidence
from fretwise.rig_research.scene_qualification import MAX_BYTES, _d, _pin, _stable, _state
from fretwise.rig_research.scene_repair import _meta_value

SCHEMA_VERSION = "headrush.native-preparation.v1"
_FS = "/Evil/Engine/FootSwitch"
_DISPUTES_PATH = Path(__file__).with_name("evidence_disputes.json")
_MAX_DISPUTES_BYTES = 64 * 1024


def _load_disputes(pins: dict[Path, str]) -> tuple[list[dict[str, object]], str]:
    """Read mandatory current exclusions without rewriting historical observations."""
    path = _DISPUTES_PATH
    _safe(path)
    raw = read_bounded(path, _MAX_DISPUTES_BYTES)
    document = object_fields(decode_document(raw), "schemaVersion disputes", "evidencePolicy")
    if document["schemaVersion"] != "headrush.evidence-disputes.v1":
        raise DossierError("evidencePolicy.schemaVersion: version inconnue")
    rows = document["disputes"]
    if not isinstance(rows, list) or len(rows) > 64:
        raise DossierError("evidencePolicy.disputes: liste de 64 conflits maximum requise")
    identifiers: set[str] = set()
    journals: set[str] = set()
    disputes: list[dict[str, object]] = []
    for index, value in enumerate(rows):
        location = f"evidencePolicy.disputes[{index}]"
        row = object_fields(value, "id status finishJournalHash paths reason provenance", location)
        identifier = text_value(row["id"], location + ".id", 80)
        digest = row["finishJournalHash"]
        if identifier != row["id"] or re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,79}", identifier) is None:
            raise DossierError(f"{location}.id: identifiant invalide")
        if not isinstance(digest, str) or re.fullmatch(r"[a-f0-9]{64}", digest) is None:
            raise DossierError(f"{location}.finishJournalHash: SHA256 requis")
        if identifier in identifiers or digest in journals:
            raise DossierError(f"{location}: conflit ou journal répété")
        identifiers.add(identifier)
        journals.add(digest)
        if row["status"] != "disputed":
            raise DossierError(f"{location}.status: disputed requis, aucune levée implicite")
        paths = row["paths"]
        allowed = {"access.off.button", "access.on.button"}
        if (
            not isinstance(paths, list)
            or not 1 <= len(paths) <= 2
            or any(not isinstance(item, str) or item not in allowed for item in paths)
            or len(set(paths)) != len(paths)
        ):
            raise DossierError(f"{location}.paths: positions contestées distinctes requises")
        text_value(row["reason"], location + ".reason", 1000)
        provenance = object_fields(
            row["provenance"], "kind reportedOn statement", location + ".provenance"
        )
        if provenance["kind"] != "project_user_report":
            raise DossierError(f"{location}.provenance.kind: déclaration utilisateur requise")
        day = provenance["reportedOn"]
        try:
            valid_day = isinstance(day, str) and date.fromisoformat(day).isoformat() == day
        except ValueError:
            valid_day = False
        if not valid_day:
            raise DossierError(f"{location}.provenance.reportedOn: date ISO requise")
        text_value(provenance["statement"], location + ".provenance.statement", 2000)
        disputes.append(row)
    pins[path.resolve()] = hashlib.sha256(raw).hexdigest()
    return disputes, content_hash(document)


def _rows(value: object) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], value)


def _same(left: object, right: object) -> bool:
    return content_hash(left) == content_hash(right)


def _fields(evidence: dict[str, object]) -> dict[str, object]:
    target = _d(_d(evidence["scope"])["target"])
    access = _d(evidence["access"])
    result: dict[str, object] = {}
    for action, mode in (("off", 2), ("on", 1)):
        address = _d(access[action])
        index = address["nativeAssignment"]
        result.update(
            {
                f"ModeNew{index}": 2,
                f"UserFootSwitchText{index}": address["label"],
                f"Scene{index}_{target['slot']}_Mode": mode,
            }
        )
    return result


def _configuration(state: dict[str, object]) -> dict[str, object]:
    """Retain all configuration; separate only explicitly typed observations."""
    result = _stable_content(state)
    result["dirty"] = None
    fs = _d(_d(result["snapshot"])["footswitch"])
    for key, spec in scene_witness.REPAIRED_ENVELOPE.items():
        value = fs.get(key)
        valid = (
            type(value) is int and value in cast(list[int], _d(spec)["values"])
            if key == "LastScene"
            else type(value) is bool
        )
        if not valid:
            raise DossierError(f"observations.snapshot.footswitch.{key}: hors enveloppe observée")
        fs[key] = None
    return result


def _scope_configuration(state: dict[str, object], evidence: dict[str, object]) -> object:
    result = _configuration(state)
    snap = _d(result["snapshot"])
    target = _d(_d(evidence["scope"])["target"])
    _d(_d(snap["blocks"])[str(target["module"])])["On"] = None
    fs = _d(snap["footswitch"])
    for key in _fields(evidence):
        fs[key] = None
    for action in ("off", "on"):
        index = _d(_d(evidence["access"])[action])["nativeAssignment"]
        fs[f"FootSwitchText{index}"] = None
        fs[f"FootSwitchColour{index}"] = None
    return result


@dataclass
class _Proof:
    evidence: dict[str, object]
    state: dict[str, object]
    metadata: dict[str, dict[str, object]]
    pins: dict[Path, str]
    observations: list[dict[str, object]]

    def check(self) -> None:
        for path, digest in self.pins.items():
            _safe(path)
            if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
                raise DossierError(f"proofs: fichier modifié pendant préparation ({path.name})")


def _proof(
    scene_journal: Path | None,
    observations: tuple[Path, Path],
    addressing_archive: Path | None = None,
) -> _Proof:
    if (scene_journal is None) == (addressing_archive is None):
        raise DossierError("Choisir exclusivement scene_journal ou addressing_archive")
    if addressing_archive is not None:
        from fretwise.rig_research.scene_addressing import _read_archive

        admitted = _read_archive(addressing_archive)
        evidence, historical, pins = admitted.evidence, admitted.state, admitted.pins
        native_metadata = admitted.metadata
    else:
        assert scene_journal is not None
        evidence = build_scene_evidence(scene_journal)
        record, compiled, historical = scene_finish._read(scene_journal)
        finish = _d(_d(evidence["provenance"])["finish"])
        if record["journalHash"] != finish["journalHash"]:
            raise DossierError("scene_journal: journal changé entre audits")
        pins = dict(compiled.pins)
        pins[scene_journal.resolve()] = str(finish["journalFileSha256"])
        producer = _d(_d(evidence["provenance"])["producer"])
        from fretwise.rig_research import scene_evidence

        pins[Path(str(scene_evidence.__file__)).resolve()] = str(producer["sha256"])
        metadata = _d(compiled.plan["metadata"])
        native_metadata = {
            "amp": _d(_d(_pin(metadata["amp"], pins))["properties"]),
            "footswitch": _d(_d(_pin(metadata["footswitch"], pins))["properties"]),
        }
    if len(observations) != 2 or observations[0].resolve() == observations[1].resolve():
        raise DossierError("observations: deux fichiers distincts requis")
    states = []
    references: list[dict[str, object]] = []
    for path in observations:
        _safe(path)
        payload = read_bounded(path, MAX_BYTES)
        digest = hashlib.sha256(payload).hexdigest()
        if path.resolve() in pins and digest != pins[path.resolve()]:
            raise DossierError("observations: preuve historique modifiée")
        pins[path.resolve()] = digest
        states.append(_state(decode_document(payload)))
        references.append(
            {
                "path": str(path.resolve()),
                "fileSha256": digest,
                "capturedAt": _timestamp(_d(states[-1]["snapshot"])["capturedAt"]),
                "stableStateHash": _stable(states[-1]),
            }
        )
    state = states[1]
    if _stable(states[0]) != _stable(state):
        raise DossierError("observations: états complets non stables")
    if state["dirty"] is not False or state["dialogOpen"] is not False:
        raise DossierError("observations: dirty=false et dialogue fermé requis")
    scope = _d(evidence["scope"])
    snap = _d(state["snapshot"])
    for key in ("device", "rig"):
        if not _same(snap[key], scope[key]):
            raise DossierError(f"observations.snapshot.{key}: hors portée des preuves")
    if not _same(_scope_configuration(state, evidence), _scope_configuration(historical, evidence)):
        raise DossierError("observations: configuration hors portée, paramètres/chaîne modifiés")
    fs = _d(snap["footswitch"])
    for action, mode in (("off", 2), ("on", 1)):
        address = _d(_d(evidence["access"])[action])
        index = address["nativeAssignment"]
        keys = [
            f"ModeNew{index}",
            f"UserFootSwitchText{index}",
            f"Scene{index}_{_d(scope['target'])['slot']}_Mode",
            f"FootSwitchText{index}",
            f"FootSwitchColour{index}",
        ]
        actual = [fs.get(key) for key in keys]
        if not any(
            _same(actual, known)
            for known in (
                [0, "", 0, "", -1],
                [2, address["label"], mode, address["label"], 1],
            )
        ):
            raise DossierError(
                f"observations.snapshot.footswitch.Scene{index}: colonne partielle ou inconnue"
            )
    result = _Proof(
        evidence,
        state,
        native_metadata,
        pins,
        references,
    )
    result.check()
    return result


@dataclass
class _Review:
    proof: _Proof
    expected: dict[str, object]
    coverage: list[dict[str, object]] = field(default_factory=list)
    operations: list[dict[str, object]] = field(default_factory=list)
    refusals: list[dict[str, object]] = field(default_factory=list)

    def refuse(self, path: str, code: str, message: str) -> None:
        self.refusals.append({"path": path, "code": code, "message": message})

    def property(self, row: dict[str, object], path: str, key: str, value: object) -> None:
        target = _d(_d(self.proof.evidence["scope"])["target"])
        snap = _d(self.expected["snapshot"])
        is_amp = path == target["path"]
        values = _d(_d(snap["blocks"])[str(target["module"])]) if is_amp else _d(snap["footswitch"])
        meta = self.proof.metadata["amp" if is_amp else "footswitch"]
        _meta_value(meta.get(key), value)
        before = deepcopy(values[key])
        if _same(before, value):
            cast(list[object], row["assertions"]).append(
                {
                    "path": path,
                    "property": key,
                    "equals": value,
                    "basis": "pinned_complete_observation",
                }
            )
            return
        operation: dict[str, object] = {
            "id": f"change-{len(self.operations) + 1:03d}",
            "commandId": row["commandId"],
            "path": path,
            "property": key,
            "before": before,
            "after": value,
            "readback": {"path": path, "property": key, "value": value},
            "evidenceId": self.proof.evidence["evidenceId"],
        }
        self.operations.append(operation)
        cast(list[object], row["operationIds"]).append(operation["id"])
        values[key] = value


def _translate(
    intent: dict[str, object], semantic: dict[str, object], review: _Review, catalog: Catalog
) -> None:
    evidence, state = review.proof.evidence, review.proof.state
    scope, access = _d(evidence["scope"]), _d(evidence["access"])
    target, snap = _d(scope["target"]), _d(state["snapshot"])
    instances = {str(row["id"]): row for row in _rows(intent["instances"])}
    controls = {str(row["id"]): row for row in _rows(intent["controls"])}
    chain = {row["slot"]: row for row in _rows(snap["chain"])}
    if intent["groups"]:
        review.refuse("groups", "unsupported_group", "Groupes natifs hors portée observée")
    scene_controls = [row for row in controls.values() if row["owner"] == "scenes"]
    native_controls: set[tuple[object, object]] = set()
    for control in controls.values():
        path = f"controls.{control['id']}"
        instance = instances[str(control["instanceId"])]
        native_control = (instance["module"], control["kind"])
        if native_control in native_controls:
            review.refuse(
                path, "native_control_alias", "Deux identités désignent le même contrôle natif"
            )
        native_controls.add(native_control)
        if control["kind"] != "bypass" or control["effects"]:
            review.refuse(path, "unsupported_control", "Bypass sans effets indirects seulement")
        elif control["owner"] == "scenes" and (
            instance["module"] != target["module"] or instance["slot"] != target["slot"]
        ):
            review.refuse(
                path, "unobserved_control", "Seul Amp.On de l'instance observée est établi"
            )
        elif control["owner"] not in ("scenes", "fixed"):
            review.refuse(path, "unsupported_owner", "Propriétaire natif non couvert")
    if len(scene_controls) != 1 or len(_rows(intent["scenes"])) != 2:
        review.refuse("scenes", "unsupported_scope", "Deux scènes du même bypass observé requises")
    expected_layout = {
        "mode": "preserve_current",
        "banks": [_d(access["bank"])["value"]],
        "buttons": [int(str(_d(access[action])["button"])) for action in ("off", "on")],
        "reserved": [],
    }
    if not _same(intent["layout"], expected_layout):
        review.refuse(
            "layout", "unobserved_layout", "Conserver accès courant ; aucun mode/banque déduit"
        )
    assignments = _rows(intent["assignments"])
    scene_addresses: dict[str, tuple[dict[str, object], bool]] = {}
    for assignment in assignments:
        path = f"assignments.{assignment['id']}"
        match = next(
            (
                action
                for action in ("off", "on")
                if assignment["button"] == int(str(_d(access[action])["button"]))
                and assignment["bank"] == _d(access["bank"])["value"]
            ),
            None,
        )
        if (
            match is None
            or assignment["gesture"] != "direct"
            or assignment["targetType"] != "scene"
            or assignment["state"] is not None
        ):
            review.refuse(
                path, "unobserved_address", "Seuls les deux rappels directs observés sont couverts"
            )
            continue
        address = _d(access[match])
        if assignment["label"] != address["label"]:
            review.refuse(
                path + ".label", "unobserved_label", "Conserver le libellé physiquement confirmé"
            )
        if str(assignment["targetId"]) in scene_addresses:
            review.refuse(path, "ambiguous_scene", "Une scène doit correspondre à un accès unique")
        scene_addresses[str(assignment["targetId"])] = (address, match == "on")
    if len(assignments) != 2 or len(scene_addresses) != 2:
        review.refuse(
            "assignments", "incomplete_addresses", "Deux scènes et accès distincts requis"
        )
    for command in _rows(semantic["commands"]):
        row: dict[str, object] = {
            "commandId": command["id"],
            "sourcePaths": deepcopy(command["sourcePaths"]),
            "status": "asserted",
            "assertions": [],
            "operationIds": [],
            "refusals": [],
        }
        review.coverage.append(row)
        start = len(review.refusals)
        payload, kind = _d(command["payload"]), command["kind"]
        path = str(cast(list[str], command["sourcePaths"])[0])
        if kind == "configure_instance":
            native = chain.get(payload["slot"])
            if payload["assetIds"]:
                review.refuse(
                    path + ".assetIds", "unsupported_assets", "NAM/IR et sélecteurs hors portée"
                )
            if (
                native is None
                or native["module"] != payload["module"]
                or native["moduleType"] != catalog.module_type_id(str(payload["module"]))
            ):
                review.refuse(
                    path,
                    "instance_not_present",
                    "Instance absente ou déplacée ; aucune relocalisation implicite",
                )
            else:
                cast(list[object], row["assertions"]).append(
                    {"source": path, "nativeSlot": deepcopy(native)}
                )
        elif kind == "configure_layout":
            cast(list[object], row["assertions"]).append(
                {"preserveCurrentAccess": deepcopy(access)}
            )
        elif kind == "define_scene":
            scene_address = scene_addresses.get(str(payload["id"]))
            if scene_address is None or len(scene_controls) != 1:
                review.refuse(path, "unmapped_scene", "Scène sans accès et contrôle observés")
            else:
                location, enabled = scene_address
                control_id = str(scene_controls[0]["id"])
                if payload["label"] != location["label"] or not _same(
                    payload["values"], {control_id: enabled}
                ):
                    review.refuse(
                        path,
                        "unobserved_scene",
                        "Conserver valeur et libellé de chaque scène observée",
                    )
                else:
                    index = location["nativeAssignment"]
                    review.property(
                        row, _FS, f"Scene{index}_{target['slot']}_Mode", 1 if enabled else 2
                    )
        elif kind == "assign":
            scene_address = scene_addresses.get(str(payload["targetId"]))
            if scene_address is not None:
                index = scene_address[0]["nativeAssignment"]
                review.property(row, _FS, f"ModeNew{index}", 2)
                review.property(row, _FS, f"UserFootSwitchText{index}", scene_address[0]["label"])
                fs = _d(_d(review.expected["snapshot"])["footswitch"])
                fs[f"FootSwitchText{index}"] = scene_address[0]["label"]
                fs[f"FootSwitchColour{index}"] = 1
        elif kind == "set_initial":
            for control_id, desired in _d(payload["values"]).items():
                control = controls[control_id]
                instance = instances[str(control["instanceId"])]
                if control["kind"] != "bypass":
                    continue
                if (
                    control["owner"] == "scenes"
                    and instance["module"] == target["module"]
                    and instance["slot"] == target["slot"]
                ):
                    if not _same(scene_finish._amp(state)["On"], desired):
                        review.refuse(
                            path + f".values.{control_id}",
                            "initial_state_change",
                            "L'état initial doit déjà correspondre ; aucune activation implicite",
                        )
                    else:
                        review.property(row, str(target["path"]), "On", desired)
                else:
                    native_value = _d(_d(snap["blocks"]).get(str(instance["module"]), {})).get("On")
                    if not _same(native_value, desired):
                        review.refuse(
                            path + f".values.{control_id}",
                            "fixed_control_change",
                            "Contrôle hors portée : conservation exacte requise",
                        )
                    else:
                        cast(list[object], row["assertions"]).append(
                            {"controlId": control_id, "equals": desired}
                        )
            cast(list[object], row["assertions"]).append(
                {
                    "logicalSceneId": payload["sceneId"],
                    "nativeSceneRecall": "not_requested_not_proven",
                }
            )
        else:
            review.refuse(path, "unsupported_command", "Commande native hors sous-ensemble")
        row["refusals"] = deepcopy(review.refusals[start:])
        row["status"] = (
            "refused" if row["refusals"] else "operations" if row["operationIds"] else "asserted"
        )


def _prepare(
    intent: dict[str, object],
    *,
    resources: dict[str, object],
    catalog: Catalog,
    observations: tuple[Path, Path],
    scene_journal: Path | None,
    origin: dict[str, object],
    candidate: dict[str, object] | None = None,
    addressing_archive: Path | None = None,
) -> dict[str, object]:
    intent, resources = deepcopy(intent), deepcopy(resources)
    errors = validate_performance_intent(intent) + validate_resources_document(resources)
    if errors:
        raise DossierError("\n".join(errors))
    if addressing_archive is not None and origin["kind"] != "loaded_rig":
        raise DossierError("addressing_archive: réservé à une intention explicite loaded_rig")
    proof = _proof(scene_journal, observations, addressing_archive)
    disputes, policy_hash = _load_disputes(proof.pins)
    software = {}
    for function in (_prepare, build_plan, compile_performance, validate_candidates):
        path = Path(inspect.getfile(function)).resolve()
        digest = hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest()
        proof.pins[path] = digest
        software[path.name] = digest
    if addressing_archive is not None:
        for path, digest in proof.pins.items():
            if path.name in ("scene_addressing.py", "scene_addressing_admissions.json"):
                software[path.name] = digest
    semantic = compile_performance(intent, resources=resources)
    review = _Review(proof, deepcopy(proof.state))
    provenance = _d(proof.evidence["provenance"])
    access_sources = (
        list(_d(provenance["archives"]).values())
        if addressing_archive is not None
        else [_d(provenance["finish"])["journalHash"]]
    )
    for dispute in disputes:
        if dispute["finishJournalHash"] in access_sources:
            review.refuse(
                "access.mapping",
                "mapping_disputed",
                f"{dispute['id']}: {dispute['reason']} Aucun remappage automatique.",
            )
    snap, device = _d(proof.state["snapshot"]), _d(resources["device"])
    expected_device = _d(snap["device"])
    if (
        resources["catalogHash"] != catalog.contract_hash
        or resources["catalogHash"] != proof.state["catalogHash"]
    ):
        review.refuse(
            "resources.catalogHash",
            "catalog_mismatch",
            "Table des modules différente des observations",
        )
    if (
        device["id"] != "headrush-core"
        or device["name"] != expected_device["deviceName"]
        or device["product"] != expected_device["product"]
        or device["firmware"] != expected_device["appVersion"]
    ):
        review.refuse(
            "resources.device", "device_mismatch", "Inventaire hors appareil/firmware observés"
        )
    if intent["resourceSnapshotHash"] != content_hash(resources):
        review.refuse(
            "resourceSnapshotHash", "resource_mismatch", "Intention liée à un autre inventaire"
        )
    for message in cast(list[str], semantic["nativeErrors"]):
        if message != "Profil natif qualifié et observation complète requis":
            review.refuse("resources", "unresolved_resources", message)
    if candidate is not None:
        base = build_plan(_d(candidate["binding"]), catalog)
        rebuilt = {
            "steps": [asdict(step) for step in base.steps],
            "errors": base.errors,
            "warnings": base.warnings,
        }
        if not _same(rebuilt, candidate["basePlan"]):
            review.refuse(
                "candidate.basePlan",
                "base_plan_mismatch",
                "Plan de base différent du binding recompilé",
            )
        for message in base.errors:
            review.refuse("candidate.binding", "invalid_base", message)
        for step in base.steps:
            if step.kind == "put":
                values = _d(snap["blocks"]).get(step.path.rsplit("/", 1)[-1], {})
                for key, value in step.payload.items():
                    if not _same(_d(values).get(key), value):
                        review.refuse(
                            f"candidate.basePlan.{step.path}.{key}",
                            "base_change",
                            "Changement de base hors sous-ensemble : aucun réglage implicite",
                        )
            else:
                review.refuse(
                    "candidate.basePlan",
                    "unsupported_base_operation",
                    "Placement natif hors portée ; une méthode peut réinitialiser le bloc",
                )
        for message in cast(list[str], candidate["errors"]):
            review.refuse("candidate.errors", "candidate_needs_revision", message)
    _translate(intent, semantic, review, catalog)
    if review.refusals:
        review.operations.clear()
        for row in review.coverage:
            row.update(status="refused", operationIds=[])
            if not row["refusals"]:
                row["refusals"] = [
                    {
                        "path": "review",
                        "code": "blocked_review",
                        "message": "Préparation entière refusée ; aucune application partielle",
                    }
                ]
    result: dict[str, object] = {
        "schemaVersion": SCHEMA_VERSION,
        "status": "refused" if review.refusals else "prepared_offline",
        "mode": proof.evidence["mode"],
        "origin": deepcopy(origin),
        "scope": deepcopy(proof.evidence["scope"]),
        "access": deepcopy(proof.evidence["access"]),
        "evidenceId": proof.evidence["evidenceId"],
        "observations": {
            "basis": "supplied_local_files_not_live_reads",
            "captures": proof.observations,
        },
        "producer": {"name": "fretwise.native_preparation", "version": "3", "software": software},
        "addressingEvidence": deepcopy(proof.evidence) if addressing_archive is not None else None,
        "evidencePolicy": {
            "hash": policy_hash,
            "disputes": deepcopy(disputes),
            "historicalAccessExcluded": addressing_archive is not None,
        },
        "dependencies": {
            "intent": content_hash(intent),
            "resources": content_hash(resources),
            "catalog": content_hash(catalog.to_json()),
            "evidence": proof.evidence["evidenceId"],
            "evidencePolicy": policy_hash,
            "observation": _stable(proof.state),
        },
        "proofFiles": [
            {"path": str(path), "sha256": digest}
            for path, digest in sorted(proof.pins.items(), key=lambda pair: str(pair[0]))
        ],
        "semanticPlan": semantic,
        "coverage": review.coverage,
        "operations": review.operations,
        "refusals": review.refusals,
        "expectedConfiguration": None if review.refusals else _configuration(review.expected),
        "unpredictedObservations": [
            "dirty",
            "snapshot.capturedAt",
            "snapshot.cpuPercent",
            *[f"snapshot.footswitch.{key}" for key in scene_witness.REPAIRED_ENVELOPE],
        ],
        "limitations": [
            "Offline preview only; no transport, consent or native compiler profile.",
            "Same device, firmware, rig, target and observed two short direct recalls only.",
            "Bank letter is a plan target, not a visually confirmed display or mode.",
            "Initial scene ID is logical; no synthetic native scene recall or indicator write.",
            "Derived labels/colours are expected from this campaign, not universally qualified.",
            "No save, reload, audio, autonomous play or persistence qualification is inferred.",
            "Neutral-column reconstruction is proposed and unexecuted; "
            "it does not replay a qualified transaction.",
        ],
        "applied": False,
        "authorizationReady": False,
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    result["reviewHash"] = content_hash(result)
    proof.check()
    return result


def prepare_native_intent(
    intent: dict[str, object],
    *,
    resources: dict[str, object],
    catalog: Catalog,
    observations: tuple[Path, Path],
    scene_journal: Path | None = None,
    addressing_archive: Path | None = None,
) -> dict[str, object]:
    """Preview an explicit loaded-rig intention without presenting it as a song design."""
    return _prepare(
        intent,
        resources=resources,
        catalog=catalog,
        observations=observations,
        scene_journal=scene_journal,
        addressing_archive=addressing_archive,
        origin={"kind": "loaded_rig", "intentId": intent.get("id")},
    )


def prepare_native_candidate(
    design: dict[str, object],
    candidate_id: str,
    configuration_id: str,
    *,
    resources: dict[str, object],
    catalog: Catalog,
    observations: tuple[Path, Path],
    scene_journal: Path,
) -> dict[str, object]:
    """Recompile a stored candidate; incompatible allocation/layout is refused, never adapted."""
    design = deepcopy(design)
    errors = validate_candidates(design)
    if errors:
        raise DossierError("\n".join(errors))
    candidate = next(
        (row for row in _rows(design["candidates"]) if row["id"] == candidate_id), None
    )
    if candidate is None:
        raise DossierError("candidateId: candidat absent")
    config = next(
        (row for row in _rows(candidate["configurations"]) if row["id"] == configuration_id), None
    )
    if config is None:
        raise DossierError("configurationId: configuration absente")
    return _prepare(
        _d(config["performance"]),
        resources=resources,
        catalog=catalog,
        observations=observations,
        scene_journal=scene_journal,
        candidate=candidate,
        origin={
            "kind": "candidate",
            "designHash": content_hash(design),
            "candidateId": candidate_id,
            "configurationId": configuration_id,
            "reference": deepcopy(design["reference"]),
        },
    )
