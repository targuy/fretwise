"""Durable, fail-closed execution rehearsal for compiled performance plans.

Only explicitly simulated transports are admitted. A successful rehearsal never
qualifies an instrument, and this module imports no hardware writer. Journals
left started or unknown cannot be replayed: reconciliation only observes them.
"""

from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol, cast

from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    decode_document,
    read_bounded,
    write_document,
)
from fretwise.rig_research.performance import validate_performance_plan

EXECUTION_SCHEMA_VERSION = "performance.execution.v1"
_PLAN_KEYS = {
    "schemaVersion", "intentHash", "resourceSnapshotHash", "profileHash", "observedStateHash",
    "commands", "nativeOperations", "nativeErrors", "nativeReady", "hardwareVerified", "token",
    "preview", "nativeCompilation", "nativeExpectedState", "audioVerified",
}
_RECORD_KEYS = {
    "schemaVersion", "id", "mode", "state", "plan", "backupHash", "confirmationToken",
    "persistRequested", "completedOperations", "pendingOperation", "events", "lastError",
    "hardwareVerified", "persistenceVerified", "reconciliation", "journalHash",
}
_TERMINAL_STATES = {"started", "unknown", "readback_verified", "persisted"}


class ExecutionError(ValueError):
    """An execution document or durable journal is invalid."""


class ExecutionRefused(ExecutionError):
    """A precondition failed before the requested mutation was attempted."""


class SimulationTransport(Protocol):
    """Test adapter with explicit save/reload qualification in simulation only."""

    mode: str
    persistence_qualified: bool

    def read_state(self) -> dict[str, object]:
        """Read the complete relevant state, including rig, properties and assets."""

    def mutate(self, operation: dict[str, object]) -> None:
        """Apply exactly one compiled property operation in the simulator."""

    def save(self) -> bool:
        """Save simulated state; return an explicit acknowledgement."""

    def reload(self) -> dict[str, object]:
        """Reload saved simulated state and return its complete observation."""


def _json(value: object, depth: int = 0) -> None:
    if depth > 64:
        raise ExecutionError("Structure JSON trop profonde")
    if value is None or isinstance(value, (str, bool, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ExecutionError("Observation ou plan contient un nombre non fini")
        return
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise ExecutionError("Clé JSON non textuelle")
            _json(item, depth + 1)
        return
    if isinstance(value, list):
        for item in value:
            _json(item, depth + 1)
        return
    raise ExecutionError("Valeur non JSON dans le plan ou l'observation")


def _hash(value: object) -> str:
    _json(value)
    try:
        raw = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"),
                         allow_nan=False).encode("utf-8")
    except (ValueError, RecursionError, UnicodeError) as exc:
        raise ExecutionError("Document JSON non sérialisable") from exc
    if len(raw) > MAX_DOCUMENT_BYTES:
        raise ExecutionError("Document trop volumineux")
    return hashlib.sha256(raw).hexdigest()


def _object(value: object, label: str) -> dict[str, object]:
    if not isinstance(value, dict):
        raise ExecutionError(f"{label} doit être un objet")
    return cast(dict[str, object], value)


def _state(value: object, *, writable: bool = True) -> dict[str, object]:
    state = _object(value, "observedState")
    _hash(state)
    rig = _object(state.get("rig"), "observedState.rig")
    if (set(rig) != {"id", "name"} or not isinstance(rig["id"], str) or not rig["id"]
            or not isinstance(rig["name"], str)):
        raise ExecutionError("Identité de rig invalide dans l'observation")
    if writable and not rig["name"].startswith("#FW - "):
        raise ExecutionRefused("Rig identifié #FW - requis ; aucune cible implicite")
    if "dialogOpen" not in state or type(state["dialogOpen"]) not in {bool, type(None)}:
        raise ExecutionError("Observation du dialogue absente ou invalide")
    if writable and state["dialogOpen"] is not False:
        raise ExecutionRefused("Dialogue ouvert ou état du dialogue inconnu")
    properties = _object(state.get("properties"), "observedState.properties")
    for path, values in properties.items():
        if not isinstance(path, str) or not path.startswith("/"):
            raise ExecutionError("Chemin d'observation invalide")
        _object(values, f"properties.{path}")
    return state


def _operations(plan: dict[str, object]) -> list[dict[str, object]]:
    raw = plan.get("nativeOperations")
    if not isinstance(raw, list) or not raw:
        raise ExecutionRefused("Aucune opération native compilée à répéter")
    operations: list[dict[str, object]] = []
    ids: set[str] = set()
    for index, item in enumerate(raw):
        operation = _object(item, f"nativeOperations[{index}]")
        if set(operation) != {"id", "commandId", "path", "property", "value", "scope", "readback"}:
            raise ExecutionError(f"nativeOperations[{index}] : champs inconnus ou manquants")
        identifier, path, prop = operation["id"], operation["path"], operation["property"]
        if not isinstance(identifier, str) or not identifier or identifier in ids:
            raise ExecutionError("Identifiant d'opération vide ou dupliqué")
        ids.add(identifier)
        if (not isinstance(path, str) or not isinstance(prop, str)
                or re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", prop) is None
                or not (path == "/Evil/Engine/FootSwitch"
                        or re.fullmatch(r"/Evil/Engine/Patch/[A-Za-z0-9_]+", path))):
            raise ExecutionError("Opération hors des propriétés natives admises")
        if operation["scope"] != "rig":
            raise ExecutionRefused("Une opération globale ou transitoire n'est pas admise")
        if operation["readback"] != {"path": path, "property": prop, "value": operation["value"]}:
            raise ExecutionError("La relecture ne couvre pas exactement l'opération")
        operations.append(operation)
    return operations


def _validate_plan(plan: object, before: object) -> dict[str, object]:
    document = _object(plan, "plan")
    _hash(document)
    errors = validate_performance_plan(document)
    if errors:
        raise ExecutionError("Plan compilé invalide : " + " ; ".join(errors))
    if set(document) != _PLAN_KEYS or document.get("schemaVersion") != "performance.plan.v1":
        raise ExecutionError("Contrat du plan inconnu ou incomplet")
    token = document.get("token")
    if token != _hash({key: value for key, value in document.items() if key != "token"}):
        raise ExecutionRefused("Empreinte du plan périmée ou altérée")
    if (document["nativeCompilation"] != "fixture" or document["nativeErrors"]
            or document["nativeReady"] is not False or document["hardwareVerified"] is not False
            or document["audioVerified"] is not False):
        raise ExecutionRefused("Plan natif de fixture vérifiée requis pour cette répétition")
    original = _state(before)
    if document["observedStateHash"] != _hash(original):
        raise ExecutionRefused("Le plan ne correspond pas à l'état sauvegardé")
    expected = copy.deepcopy(original)
    properties = _object(expected["properties"], "properties")
    commands = document["commands"]
    if not isinstance(commands, list):
        raise ExecutionError("commands doit être une liste")
    command_ids = [_object(command, "command").get("id") for command in commands]
    if any(not isinstance(value, str) for value in command_ids):
        raise ExecutionError("Identifiant de commande invalide")
    if len(set(cast(list[str], command_ids))) != len(command_ids):
        raise ExecutionError("Identifiants de commande dupliqués")
    for operation in _operations(document):
        if operation["commandId"] not in command_ids:
            raise ExecutionError("Opération sans commande sémantique correspondante")
        path, prop = str(operation["path"]), str(operation["property"])
        target = _object(properties.get(path), f"properties.{path}")
        if prop not in target:
            raise ExecutionRefused(f"Valeur initiale inconnue : {path}.{prop}")
        target[prop] = copy.deepcopy(operation["value"])
    if _hash(expected) != _hash(_state(document["nativeExpectedState"])):
        raise ExecutionRefused("État attendu contient un changement non compilé ou manquant")
    return document


def _path(root: Path, identifier: str, suffix: str = ".json") -> Path:
    if not isinstance(identifier, str) or re.fullmatch(r"[a-f0-9]{32}", identifier) is None:
        raise ExecutionError("Identifiant de journal invalide")
    path = root / f"{identifier}{suffix}"
    if root.is_symlink() or path.is_symlink():
        raise ExecutionError("Lien symbolique refusé dans le journal")
    return path


def _confirmation(record: dict[str, object]) -> str:
    return _hash({"id": record["id"], "mode": record["mode"],
                  "planToken": _object(record["plan"], "plan")["token"],
                  "backupHash": record["backupHash"], "persist": record["persistRequested"]})


def _event(record: dict[str, object], state: str, operation: str | None = None) -> None:
    record["state"] = state
    events = cast(list[object], record["events"])
    events.append({"state": state, "operation": operation,
                   "at": datetime.now(UTC).isoformat(timespec="microseconds")})


def _persist(root: Path, record: dict[str, object]) -> None:
    record["journalHash"] = _hash({key: value for key, value in record.items()
                                   if key != "journalHash"})
    write_document(_path(root, str(record["id"])), record)


@contextmanager
def _lock(root: Path) -> Iterator[None]:
    if root.is_symlink():
        raise ExecutionRefused("Journal symbolique refusé")
    path = root / ".execution.lock"
    try:
        stream = path.open("x", encoding="utf-8")
    except FileExistsError as exc:
        raise ExecutionRefused(
            "Une exécution ou une reprise manuelle du journal est en cours"
        ) from exc
    try:
        with stream:
            stream.write("Exclusive simulated execution; inspect journal before recovering.\n")
        yield
    finally:
        path.unlink(missing_ok=True)


def prepare_execution(
    plan: dict[str, object], observed_state: dict[str, object], *, journal_root: Path,
    persist: bool = False,
) -> dict[str, object]:
    """Persist exact backup and review artifact before granting any execution token."""
    if type(persist) is not bool:
        raise ExecutionError("persist doit être un booléen explicite")
    _validate_plan(plan, observed_state)
    identifier = uuid.uuid4().hex
    record: dict[str, object] = {
        "schemaVersion": EXECUTION_SCHEMA_VERSION, "id": identifier, "mode": "simulation",
        "state": "prepared", "plan": copy.deepcopy(plan), "backupHash": _hash(observed_state),
        "confirmationToken": "", "persistRequested": persist, "completedOperations": [],
        "pendingOperation": None, "events": [], "lastError": None, "hardwareVerified": False,
        "persistenceVerified": False, "reconciliation": None, "journalHash": "",
    }
    record["confirmationToken"] = _confirmation(record)
    _event(record, "prepared")
    write_document(_path(journal_root, identifier, ".backup.json"), copy.deepcopy(observed_state))
    _persist(journal_root, record)
    return copy.deepcopy(record)


def load_execution(journal_root: Path, identifier: str) -> dict[str, object]:
    """Load a strict journal and verify its exact immutable backup and compiled plan."""
    record = decode_document(read_bounded(_path(journal_root, identifier), MAX_DOCUMENT_BYTES))
    if (set(record) != _RECORD_KEYS or record["schemaVersion"] != EXECUTION_SCHEMA_VERSION
            or record["id"] != identifier or record["mode"] != "simulation"
            or record["hardwareVerified"] is not False
            or type(record["persistRequested"]) is not bool
            or not isinstance(record["state"], str)
            or record["state"] not in {"prepared", *_TERMINAL_STATES}):
        raise ExecutionError("Contrat du journal invalide")
    if record["journalHash"] != _hash({key: value for key, value in record.items()
                                       if key != "journalHash"}):
        raise ExecutionError("Intégrité du journal invalide")
    backup = decode_document(read_bounded(_path(journal_root, identifier, ".backup.json"),
                                          MAX_DOCUMENT_BYTES))
    if (record["backupHash"] != _hash(backup)
            or record["confirmationToken"] != _confirmation(record)):
        raise ExecutionRefused("Journal ou sauvegarde modifié depuis la préparation")
    _validate_plan(record["plan"], backup)
    _validate_progress(record)
    return record


def _validate_progress(record: dict[str, object]) -> None:
    operations = [operation["id"] for operation in _operations(_object(record["plan"], "plan"))]
    completed, pending = record["completedOperations"], record["pendingOperation"]
    events, state = record["events"], str(record["state"])
    if (not isinstance(completed, list) or completed != operations[:len(completed)]
            or not isinstance(events, list) or not events
            or type(record["persistenceVerified"]) is not bool):
        raise ExecutionError("Progression du journal incohérente")
    if pending is not None:
        if not isinstance(pending, str):
            raise ExecutionError("Opération en attente invalide")
        if pending in {"save", "reload"}:
            if not record["persistRequested"] or completed != operations:
                raise ExecutionError("Persistance démarrée avant la fin des opérations")
        elif operations[len(completed):len(completed) + 1] != [pending]:
            raise ExecutionError("Opération en attente incohérente")
    for index, raw in enumerate(events):
        event = _object(raw, f"events[{index}]")
        if (set(event) != {"state", "operation", "at"}
                or not isinstance(event["state"], str)
                or event["state"] not in {"prepared", *_TERMINAL_STATES}
                or (event["operation"] is not None
                    and event["operation"] not in [*operations, "save", "reload"])):
            raise ExecutionError("Événement du journal invalide")
        try:
            stamp = event["at"]
            if not isinstance(stamp, str) or "T" not in stamp:
                raise ValueError
            if datetime.fromisoformat(stamp.replace("Z", "+00:00")).tzinfo is None:
                raise ValueError
        except ValueError as exc:
            raise ExecutionError("Horodatage du journal invalide") from exc
    if (cast(dict[str, object], events[0])["state"] != "prepared"
            or cast(dict[str, object], events[0])["operation"] is not None
            or cast(dict[str, object], events[-1])["state"] != state):
        raise ExecutionError("État du journal différent de son historique")
    if record["lastError"] is not None and (
        not isinstance(record["lastError"], str) or not record["lastError"]
    ):
        raise ExecutionError("Erreur de journal invalide")
    if record["persistenceVerified"] is not (state == "persisted"):
        raise ExecutionError("Persistance non démontrée par cet état")
    if state == "prepared" and (
        len(events) != 1 or completed or pending is not None or record["lastError"] is not None
        or record["reconciliation"] is not None
    ):
        raise ExecutionError("Journal préparé contient déjà une exécution")
    if state == "started" and pending is None:
        raise ExecutionError("Exécution démarrée sans opération en attente")
    if state in {"readback_verified", "persisted"} and (
        completed != operations or pending is not None or record["lastError"] is not None
    ):
        raise ExecutionError("Succès déclaré avant la fin des opérations")
    if state == "persisted" and record["persistRequested"] is not True:
        raise ExecutionError("Persistance déclarée sans demande de sauvegarde")
    if record["reconciliation"] is not None:
        reconciliation = _object(record["reconciliation"], "reconciliation")
        if set(reconciliation) != {"observedState", "matchesExpected"} or state != "unknown":
            raise ExecutionError("Réconciliation invalide")
        observed = _state(reconciliation["observedState"], writable=False)
        expected = _object(record["plan"], "plan")["nativeExpectedState"]
        if reconciliation["matchesExpected"] is not (_hash(observed) == _hash(expected)):
            raise ExecutionError("Conclusion de réconciliation incohérente")


def _adapter(transport: SimulationTransport) -> None:
    if transport.mode != "simulation":
        raise ExecutionRefused("Aucun transport matériel admis : qualification réelle non livrée")


def _assert_state(actual: object, expected: object) -> None:
    if _hash(_state(actual)) != _hash(expected):
        raise ExecutionRefused("État différent de l'aperçu : nouvelle lecture et revue requises")


def execute_prepared(
    journal_root: Path, identifier: str, transport: SimulationTransport, *,
    confirm: bool = False, confirm_token: str | None = None, write_enabled: bool = False,
) -> dict[str, object]:
    """Rehearse once, journaling before every mutation and refusing uncertain replay.

    Exceptions after the first attempted mutation return an ``unknown`` journal.
    A durable ``started`` left by process or disk failure is equally non-replayable.
    Save/reload is separate, explicit and never inferred from a write acknowledgement.
    """
    _adapter(transport)
    with _lock(journal_root):
        record = load_execution(journal_root, identifier)
        if record["state"] != "prepared":
            raise ExecutionRefused("Journal déjà démarré : aucun rejeu ; réconciliation requise")
        if confirm is not True or write_enabled is not True:
            raise ExecutionRefused("Autorisation d'écriture et confirmation explicites requises")
        if confirm_token != record["confirmationToken"]:
            raise ExecutionRefused("Jeton de confirmation manquant ou périmé")
        if record["persistRequested"] and transport.persistence_qualified is not True:
            raise ExecutionRefused("Sauvegarde/rechargement non qualifié dans ce simulateur")
        plan = _object(record["plan"], "plan")
        expected = decode_document(read_bounded(_path(journal_root, identifier, ".backup.json"),
                                                MAX_DOCUMENT_BYTES))
        _assert_state(transport.read_state(), expected)
        try:
            for operation in _operations(plan):
                _assert_state(transport.read_state(), expected)
                record["pendingOperation"] = operation["id"]
                _event(record, "started", str(operation["id"]))
                _persist(journal_root, record)
                transport.mutate(copy.deepcopy(operation))
                properties = _object(expected["properties"], "properties")
                target = _object(properties[str(operation["path"])], "target")
                target[str(operation["property"])] = copy.deepcopy(operation["value"])
                _assert_state(transport.read_state(), expected)
                cast(list[object], record["completedOperations"]).append(operation["id"])
                record["pendingOperation"] = None
                _persist(journal_root, record)
            _assert_state(expected, plan["nativeExpectedState"])
            _event(record, "readback_verified")
            _persist(journal_root, record)
            if record["persistRequested"]:
                _assert_state(transport.read_state(), expected)
                record["pendingOperation"] = "save"
                _event(record, "started", "save")
                _persist(journal_root, record)
                if transport.save() is not True:
                    raise ExecutionError("Sauvegarde sans acquittement explicite")
                record["pendingOperation"] = "reload"
                _event(record, "started", "reload")
                _persist(journal_root, record)
                _assert_state(transport.reload(), expected)
                record["pendingOperation"] = None
                record["persistenceVerified"] = True
                _event(record, "persisted")
                _persist(journal_root, record)
        except Exception as exc:
            # A failed write may have taken effect: never infer rollback or retry.
            record["lastError"] = f"{type(exc).__name__}: {exc}"
            record["persistenceVerified"] = False
            _event(record, "unknown", cast(str | None, record["pendingOperation"]))
            try:
                _persist(journal_root, record)
            except (OSError, ValueError) as journal_error:
                raise ExecutionError(
                    "Journal indisponible ; état incertain, aucun rejeu"
                ) from journal_error
        return copy.deepcopy(record)


def reconcile_execution(
    journal_root: Path, identifier: str, transport: SimulationTransport,
) -> dict[str, object]:
    """Observe an uncertain rehearsal without resuming, saving or qualifying it."""
    _adapter(transport)
    with _lock(journal_root):
        record = load_execution(journal_root, identifier)
        if record["state"] not in {"started", "unknown"}:
            raise ExecutionRefused("Seule une exécution incertaine demande une réconciliation")
        observed = _state(transport.read_state(), writable=False)
        expected = _object(record["plan"], "plan")["nativeExpectedState"]
        record["reconciliation"] = {"observedState": copy.deepcopy(observed),
                                     "matchesExpected": _hash(observed) == _hash(expected)}
        _event(record, "unknown")
        _persist(journal_root, record)
        return copy.deepcopy(record)
