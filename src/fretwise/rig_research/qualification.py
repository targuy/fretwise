"""Two explicitly approved rig loads, with durable observations and no parameter writer."""

from __future__ import annotations

import hashlib
import json
import os
import re
from copy import deepcopy
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol, cast
from uuid import UUID

from fretwise.devices.headrush_core.client import DeviceWriteTransport
from fretwise.devices.headrush_core.snapshot import SNAPSHOT_SCHEMA_VERSION, capture_rig
from fretwise.rig_research.dossier import decode_document, read_bounded
from fretwise.rig_research.resources import content_hash

PLAN_VERSION = "headrush.load-only.review.v1"
STATE_VERSION = "headrush.load-observation.v1"
JOURNAL_VERSION = "headrush.load-only.journal.v1"
_RIGS = "/Evil/API/Rigs"
_CHAIN = "/Evil/Engine/Patch/Chain"
_METHOD = "loadRigConfirm"
_ENDPOINT = "/api/v1/object-method/Evil/API/Rigs/loadRigConfirm"
_MAX_BYTES = 4 * 1024 * 1024


class QualificationRefused(ValueError):
    """A review, observation or explicit authorization does not permit these loads."""


class LoadOnlyTransport(Protocol):
    """Narrow transport: one observation or one named rig load, never parameter writes."""

    def read_state(self) -> dict[str, object]:
        """Return a complete state using STATE_VERSION; unknown guards remain null."""

    def load_rig(self, rig_id: str) -> None:
        """Request this exact GUID once; only subsequent observation proves selection."""


@dataclass(frozen=True)
class CoreLoadOnlyTransport:
    """Adapt an explicitly supplied Core writer to the two-operation loading protocol.

    Constructing this adapter performs no I/O. The only invocation it exposes is
    ``Rigs.loadRigConfirm([guid, ""])``. No save, discard, property or MIDI write
    is available through this adapter.
    """

    client: DeviceWriteTransport

    def read_state(self) -> dict[str, object]:
        """Read snapshot plus raw routing and guarded identity without changing selection."""
        snapshot = capture_rig(self.client).to_json()
        rigs = self.client.properties(_RIGS)
        gui = self.client.properties("/Evil/Gui")
        modules = self.client.properties("/Evil/API/Blocks").get("ModuleTypes")
        chain = self.client.properties(_CHAIN)
        dialog = self.client.properties("/Evil/API/RigSaveDialog")
        if (
            not isinstance(modules, list)
            or not modules
            or any(not isinstance(module, str) for module in modules)
        ):
            raise QualificationRefused("ModuleTypes incomplet")
        expected_device = {
            "appVersion": gui.get("AppVersion"),
            "deviceName": gui.get("DeviceName"),
            "product": rigs.get("product"),
        }
        if (
            snapshot["device"] != expected_device
            or snapshot["rig"]["id"] != rigs.get("loadedID")
            or snapshot["rig"]["name"] != rigs.get("loadedName")
        ):
            raise QualificationRefused("Identité modifiée pendant la lecture")
        for slot in snapshot["chain"]:
            native = slot["moduleType"]
            if (
                type(native) is not int
                or not 0 <= native < len(modules)
                or slot["module"] != modules[native]
            ):
                raise QualificationRefused("Nom et index de module incohérents")
        ids, names = rigs.get("AllRigIds"), rigs.get("AllRigNames")
        if not isinstance(ids, list) or not isinstance(names, list) or len(ids) != len(names):
            raise QualificationRefused("Bibliothèque incomplète")
        return {
            "schemaVersion": STATE_VERSION,
            "snapshot": snapshot,
            "catalogHash": hashlib.sha256("\n".join(modules).encode()).hexdigest(),
            "dialogOpen": dialog.get("displayDialog"),
            "dirty": rigs.get("dirty"),
            "library": [{"id": rig_id, "name": name} for rig_id, name in zip(ids, names)],
            "chainProperties": {
                key: value
                for key, value in chain.items()
                if key not in {"labels", "order", "disabled"}
            },
        }

    def load_rig(self, rig_id: str) -> None:
        """Issue exactly one approved load request; no retry or automatic save/discard."""
        _guid(rig_id, "rig_id")
        result = self.client.invoke(_RIGS, _METHOD, [rig_id, ""])
        if result is not True:
            raise QualificationRefused("Chargement sans acquittement true : résultat incertain")


def _object(value: object, fields: str, path: str) -> dict[str, object]:
    if not isinstance(value, dict) or set(value) != set(fields.split()):
        raise QualificationRefused(f"{path} : champs inconnus ou manquants")
    return cast(dict[str, object], value)


def _text(value: object, path: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 10000:
        raise QualificationRefused(f"{path} : texte non vide borné requis")
    return value


def _sha(value: object, path: str) -> str:
    if not isinstance(value, str) or re.fullmatch(r"[0-9a-f]{64}", value) is None:
        raise QualificationRefused(f"{path} : SHA256 requis")
    return value


def _guid(value: object, path: str) -> str:
    text = _text(value, path)
    try:
        if str(UUID(text)) != text:
            raise ValueError
    except ValueError:
        raise QualificationRefused(f"{path} : GUID canonique requis") from None
    return text


def _strings(value: object, path: str) -> None:
    if not isinstance(value, list) or len(value) > 100:
        raise QualificationRefused(f"{path} : liste bornée requise")
    for item in value:
        _text(item, path)


def _rig(value: object, path: str) -> dict[str, object]:
    rig = _object(value, "id name", path)
    _guid(rig["id"], f"{path}.id")
    _text(rig["name"], f"{path}.name")
    return rig


def _review(path: Path, confirmation: str) -> tuple[dict[str, object], dict[str, object]]:
    _safe(path)
    plan = _object(
        decode_document(read_bounded(path, _MAX_BYTES)),
        "schemaVersion status summary device catalogHash sourceRig targetRig currentBackup "
        "observedGuards risk authorizationScope preconditions steps onUncertainResponse "
        "qualificationAfterThisProcedure methodMetadata reviewHash",
        "plan",
    )
    if (
        plan["schemaVersion"] != PLAN_VERSION
        or plan["status"] != "prepared-not-authorized-not-executed"
    ):
        raise QualificationRefused("Version ou statut de plan non pris en charge")
    digest = _sha(plan["reviewHash"], "reviewHash")
    if digest != confirmation or digest != content_hash(
        {k: v for k, v in plan.items() if k != "reviewHash"}
    ):
        raise QualificationRefused("Consentement lié à un autre plan ou plan modifié")
    device = _object(plan["device"], "firmware name product", "device")
    for key, value in device.items():
        _text(value, f"device.{key}")
    _sha(plan["catalogHash"], "catalogHash")
    source, target = _rig(plan["sourceRig"], "sourceRig"), _rig(plan["targetRig"], "targetRig")
    if target["name"] != "#FW - SCRATCH" or source["id"] == target["id"]:
        raise QualificationRefused(
            "Scratch explicitement identifié et distinct de la source requis"
        )
    for key in ("summary", "onUncertainResponse"):
        _text(plan[key], key)
    _strings(plan["preconditions"], "preconditions")
    scope = _object(
        plan["authorizationScope"],
        "maxLoadRigCalls parameterWrites saveCalls discardCalls "
        "createDeleteCalls presetMutationCalls midiMessages allowedMethod",
        "scope",
    )
    for key in (
        "parameterWrites",
        "saveCalls",
        "discardCalls",
        "createDeleteCalls",
        "presetMutationCalls",
        "midiMessages",
    ):
        if type(scope[key]) is not int or scope[key] != 0:
            raise QualificationRefused(f"scope.{key} doit être zéro")
    if (
        type(scope["maxLoadRigCalls"]) is not int
        or scope["maxLoadRigCalls"] != 2
        or scope["allowedMethod"] != {"path": _RIGS, "method": _METHOD}
    ):
        raise QualificationRefused("Deux loadRigConfirm seulement sont admis")
    guards = _object(
        plan["observedGuards"],
        "dirty dirtyMeta dialogOpen loadedIdMatchesSource unsavedStateFullyKnown",
        "observedGuards",
    )
    if (
        guards["dirty"] is not False
        or guards["dialogOpen"] is not False
        or guards["loadedIdMatchesSource"] is not True
        or guards["unsavedStateFullyKnown"] is not False
        or guards["dirtyMeta"] != {"type": "boolean"}
    ):
        raise QualificationRefused("Gardes historiques du plan incomplètes")
    risk = _object(
        plan["risk"], "sourceSavedContentsProven reason source requiredBeforeLoad", "risk"
    )
    if risk["sourceSavedContentsProven"] is not False:
        raise QualificationRefused("Le plan ne prouve pas les données sauvegardées")
    for key in ("reason", "source", "requiredBeforeLoad"):
        _text(risk[key], f"risk.{key}")
    qualification = _object(
        plan["qualificationAfterThisProcedure"],
        "scratchContentObserved nativeReady sceneGestures persistence audio reason",
        "qualification",
    )
    if qualification["nativeReady"] is not False or any(
        qualification[key] != "unknown" for key in ("sceneGestures", "persistence", "audio")
    ):
        raise QualificationRefused("Ces lectures ne qualifient aucune performance")
    for key in ("scratchContentObserved", "reason"):
        _text(qualification[key], key)
    if plan["methodMetadata"] != {
        "argumentsMeta": [{"type": "string"}, {"type": "string"}],
        "resultMeta": {"type": "boolean"},
    }:
        raise QualificationRefused("Signature loadRigConfirm différente")
    steps = plan["steps"]
    if not isinstance(steps, list) or len(steps) != 4:
        raise QualificationRefused("Quatre étapes exactes requises")
    for index, rig in ((0, target), (2, source)):
        fields = "kind httpMethod endpoint transport path method arguments payload"
        if index == 0:
            fields += " sourceProof"
        step = _object(steps[index], fields, f"steps[{index}]")
        if (
            step["kind"] != "load_only"
            or step["httpMethod"] != "POST"
            or step["endpoint"] != _ENDPOINT
            or step["transport"] != "CoreWriteClient.invoke"
            or step["path"] != _RIGS
            or step["method"] != _METHOD
            or step["arguments"] != [rig["id"], ""]
            or step["payload"] != {"arguments": [rig["id"], ""]}
        ):
            raise QualificationRefused(f"steps[{index}] : chargement hors périmètre autorisé")
        if index == 0:
            _text(step["sourceProof"], "sourceProof")
    for index in (1, 3):
        step = _object(steps[index], "kind assert action", f"steps[{index}]")
        if step["kind"] != "read_only":
            raise QualificationRefused("Lecture intermédiaire et finale seules admises")
        _text(step["assert"], "assert")
        _text(step["action"], "action")
    backup = _object(
        plan["currentBackup"],
        "path capturedAt fileSha256 documentSha256 "
        "doubleReadCoherent observableStateComplete nativeRestoreQualified",
        "backup",
    )
    if (
        backup["doubleReadCoherent"] is not True
        or backup["observableStateComplete"] is not True
        or backup["nativeRestoreQualified"] is not False
    ):
        raise QualificationRefused(
            "Sauvegarde complète et cohérente requise, restauration non prouvée"
        )
    backup_path = Path(_text(backup["path"], "backup.path"))
    _safe(backup_path)
    if backup_path.resolve().parent != path.resolve().parent:
        raise QualificationRefused("Sauvegarde hors du dossier de revue")
    raw = read_bounded(backup_path, _MAX_BYTES)
    if hashlib.sha256(raw).hexdigest() != _sha(backup["fileSha256"], "backup.fileSha256"):
        raise QualificationRefused("Fichier de sauvegarde modifié")
    snapshot = decode_document(raw)
    if content_hash(snapshot) != _sha(backup["documentSha256"], "backup.documentSha256"):
        raise QualificationRefused("Contenu de sauvegarde modifié")
    _snapshot(snapshot)
    if (
        snapshot["capturedAt"] != backup["capturedAt"]
        or cast(dict[str, object], snapshot["rig"])["id"] != source["id"]
        or cast(dict[str, object], snapshot["rig"])["name"] != source["name"]
    ):
        raise QualificationRefused("Sauvegarde d'un autre rig ou d'une autre lecture")
    return plan, snapshot


def _snapshot(value: object) -> dict[str, object]:
    snap = _object(
        value,
        "schemaVersion capturedAt device rig chain blocks rigSettings footswitch "
        "cpuPercent unresolvedModules",
        "snapshot",
    )
    content_hash(snap)
    if snap["schemaVersion"] != SNAPSHOT_SCHEMA_VERSION or snap["unresolvedModules"] != []:
        raise QualificationRefused("Snapshot incomplet ou de version inconnue")
    _text(snap["capturedAt"], "snapshot.capturedAt")
    device = _object(snap["device"], "appVersion deviceName product", "snapshot.device")
    for key, item in device.items():
        _text(item, key)
    rig = _object(snap["rig"], "id name programChange", "snapshot.rig")
    _guid(rig["id"], "snapshot.rig.id")
    _text(rig["name"], "snapshot.rig.name")
    if rig["programChange"] is not None and (
        type(rig["programChange"]) is not int or not 0 <= rig["programChange"] < 128
    ):
        raise QualificationRefused("Program Change invalide")
    if (
        type(snap["cpuPercent"]) not in {int, float}
        or not 0 <= cast(float, snap["cpuPercent"]) <= 100
    ):
        raise QualificationRefused("Lecture CPU invalide")
    for key in ("blocks", "rigSettings", "footswitch"):
        if not isinstance(snap[key], dict) or (key != "blocks" and not snap[key]):
            raise QualificationRefused(f"snapshot.{key} incomplet")
    chain = snap["chain"]
    if not isinstance(chain, list) or len(chain) != 14:
        raise QualificationRefused("14 emplacements explicites requis")
    slots: set[int] = set()
    blocks = cast(dict[str, object], snap["blocks"])
    for raw in chain:
        entry = _object(raw, "slot moduleType module", "snapshot.chain")
        number, native = entry["slot"], entry["moduleType"]
        if (
            type(number) is not int
            or not 1 <= number <= 14
            or number in slots
            or type(native) is not int
            or native < 0
        ):
            raise QualificationRefused("Emplacement natif incomplet ou incohérent")
        slots.add(number)
        name = _text(entry["module"], "module")
        if native and (
            not isinstance(blocks.get(name.replace(" ", "_")), dict)
            or not blocks[name.replace(" ", "_")]
        ):
            raise QualificationRefused("Paramètres d'un module chargé absents")
    return snap


def _stable_content(state: dict[str, object]) -> dict[str, object]:
    result = deepcopy(state)
    snapshot = cast(dict[str, object], result["snapshot"])
    snapshot.pop("capturedAt")
    snapshot.pop("cpuPercent")
    return result


def _snapshot_content(snapshot: dict[str, object]) -> dict[str, object]:
    return {
        key: value for key, value in snapshot.items() if key not in {"capturedAt", "cpuPercent"}
    }


def _state(value: object, plan: dict[str, object], rig: dict[str, object]) -> dict[str, object]:
    state = _object(
        value,
        "schemaVersion snapshot catalogHash dialogOpen dirty chainProperties library",
        "state",
    )
    if state["schemaVersion"] != STATE_VERSION:
        raise QualificationRefused("Version d'observation inconnue")
    if state["dialogOpen"] is not False or state["dirty"] is not False:
        raise QualificationRefused("Dialogue ouvert, dirty actif ou garde inconnue : arrêt")
    if state["catalogHash"] != plan["catalogHash"]:
        raise QualificationRefused("Contrat catalogue modifié")
    library = state["library"]
    if not isinstance(library, list) or not library or len(library) > 10000:
        raise QualificationRefused("Bibliothèque actuelle complète requise")
    indexed: dict[str, str] = {}
    for raw in library:
        item = _object(raw, "id name", "library")
        rig_id, name = _text(item["id"], "library.id"), _text(item["name"], "library.name")
        if rig_id in indexed:
            raise QualificationRefused("Identité bibliothèque répétée")
        indexed[rig_id] = name
    for key in ("sourceRig", "targetRig"):
        selected = cast(dict[str, object], plan[key])
        if indexed.get(str(selected["id"])) != selected["name"]:
            raise QualificationRefused("GUID/nom source ou scratch absent de la bibliothèque")
    snapshot = _snapshot(state["snapshot"])
    actual_rig = cast(dict[str, object], snapshot["rig"])
    if any(actual_rig[key] != rig[key] for key in ("id", "name")):
        raise QualificationRefused("Rig chargé différent du GUID/nom attendu")
    device = cast(dict[str, object], snapshot["device"])
    expected_device = cast(dict[str, object], plan["device"])
    if device != {
        "appVersion": expected_device["firmware"],
        "deviceName": expected_device["name"],
        "product": expected_device["product"],
    }:
        raise QualificationRefused("Identité ou firmware de l'appareil modifié")
    raw_chain = state["chainProperties"]
    if not isinstance(raw_chain, dict) or not {"Routing", "Tails"} <= set(raw_chain):
        raise QualificationRefused("Chaîne brute sans routage/queues complète requise")
    for slot in cast(list[dict[str, object]], snapshot["chain"]):
        native = raw_chain.get(f"ModuleType{slot['slot']}")
        if type(native) is not int or native != slot["moduleType"]:
            raise QualificationRefused("Chaîne brute différente du snapshot")
    content_hash(state)
    return state


def _safe(path: Path) -> None:
    for component in (path, *path.parents):
        if component.is_symlink():
            raise QualificationRefused("Lien symbolique de stockage refusé")
        try:
            attributes = getattr(component.stat(), "st_file_attributes", 0)
        except FileNotFoundError:
            continue
        if attributes & 0x400:
            raise QualificationRefused("Point de réanalyse de stockage refusé")


def _persist(path: Path, value: dict[str, object]) -> None:
    _safe(path)
    temporary = path.with_suffix(".tmp")
    _safe(temporary)
    encoded = (
        json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False).encode(
            "utf-8"
        )
        + b"\n"
    )
    with temporary.open("xb") as handle:
        handle.write(encoded)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def execute_load_only(
    plan_path: Path,
    *,
    journal_root: Path,
    confirm_review_hash: str,
    source_saved_confirmed: bool,
    transport: LoadOnlyTransport,
) -> dict[str, object]:
    """Execute exactly source → named scratch → source after explicit human confirmation.

    A journal directory is reserved before the first read; any existing run is
    non-replayable, including a crash before the first load. A durable ``unknown``
    event precedes each load. Failures never trigger a retry, save, discard or
    compensating load. Returned journal states are completed, refused or unknown.
    Review/consent errors raise :class:`QualificationRefused` before any I/O to
    the transport. Only the two separately observed rig selections are verified.
    """
    if source_saved_confirmed is not True:
        raise QualificationRefused("Confirmation humaine de sauvegarde/export source requise")
    plan, backup = _review(Path(plan_path), confirm_review_hash)
    _safe(journal_root)
    journal_root.mkdir(parents=True, exist_ok=True)
    directory = journal_root / confirm_review_hash
    _safe(directory)
    # A caller must not evade the reservation by choosing a different journal root.
    reservation = Path(plan_path).parent / f".load-only-{confirm_review_hash}.started.json"
    _safe(reservation)
    try:
        with reservation.open("xb") as handle:
            handle.write(
                json.dumps(
                    {
                        "reviewHash": confirm_review_hash,
                        "journalDirectory": str(directory.resolve()),
                    },
                    sort_keys=True,
                ).encode("utf-8")
            )
            handle.flush()
            os.fsync(handle.fileno())
    except FileExistsError:
        raise QualificationRefused("Plan déjà commencé : aucun autre journal autorisé") from None
    try:
        directory.mkdir()
    except FileExistsError:
        raise QualificationRefused(
            "Plan déjà commencé : aucun rejeu, même après interruption"
        ) from None
    journal_path = directory / "journal.json"
    journal: dict[str, object] = {
        "schemaVersion": JOURNAL_VERSION,
        "plan": deepcopy(plan),
        "reviewHash": confirm_review_hash,
        "state": "started",
        "startedAt": datetime.now(UTC).isoformat(),
        "sourceSavedConfirmed": True,
        "loadCalls": [],
        "observations": [],
        "pending": None,
        "lastError": None,
        "sourceRestored": False,
        "scratchObserved": False,
        "nativeReady": False,
        "hardwareGesturesQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    _persist(journal_path, journal)
    calls = cast(list[dict[str, object]], journal["loadCalls"])
    observations = cast(list[dict[str, object]], journal["observations"])

    def observe(label: str, expected_rig: dict[str, object]) -> dict[str, object]:
        pairs: list[dict[str, object]] = []
        for index in (1, 2):
            state = _state(transport.read_state(), plan, expected_rig)
            filename = f"{label}-{index}.json"
            _persist(directory / filename, state)
            observations.append({"file": filename, "hash": content_hash(state)})
            _persist(journal_path, journal)
            pairs.append(state)
        if content_hash(_stable_content(pairs[0])) != content_hash(_stable_content(pairs[1])):
            raise QualificationRefused(f"Dérive pendant la double lecture {label}")
        return pairs[-1]

    def load(rig: dict[str, object]) -> None:
        if len(calls) >= 2:
            raise QualificationRefused("Limite de deux chargements atteinte")
        event = {
            "sequence": len(calls) + 1,
            "path": _RIGS,
            "method": _METHOD,
            "arguments": [rig["id"], ""],
            "attemptedAt": datetime.now(UTC).isoformat(),
        }
        calls.append(event)
        journal["pending"] = event
        journal["state"] = "unknown"
        _persist(journal_path, journal)
        transport.load_rig(str(rig["id"]))

    try:
        source, target = (
            cast(dict[str, object], plan["sourceRig"]),
            cast(dict[str, object], plan["targetRig"]),
        )
        before = observe("source-before", source)
        current_snapshot = cast(dict[str, object], before["snapshot"])
        if content_hash(_snapshot_content(current_snapshot)) != content_hash(
            _snapshot_content(backup)
        ):
            raise QualificationRefused("État source modifié depuis la sauvegarde approuvée")
        load(target)
        scratch = observe("scratch", target)
        journal["scratchObserved"] = True
        journal["pending"] = None
        _persist(journal_path, journal)
        # Recheck immediately before the return, including any tactile edit after backup.
        pre_return = observe("scratch-pre-return", target)
        if content_hash(_stable_content(scratch)) != content_hash(_stable_content(pre_return)):
            raise QualificationRefused("Scratch modifié après capture : aucun retour automatique")
        load(source)
        after = observe("source-after", source)
        if content_hash(_stable_content(before)) != content_hash(_stable_content(after)):
            raise QualificationRefused(
                "Retour source différent de l'état initial : aucune correction"
            )
        journal["pending"] = None
        journal["sourceRestored"] = True
        journal["state"] = "completed"
    except Exception as exc:
        journal["state"] = "unknown" if calls else "refused"
        journal["lastError"] = f"{type(exc).__name__}: {exc}"
        # The pending call is retained. No compensating mutation is ever inferred.
    _persist(journal_path, journal)
    return deepcopy(journal)
