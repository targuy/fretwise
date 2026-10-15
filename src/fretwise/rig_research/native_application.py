"""Apply only a reviewed reconstruction of the admitted Scratch scene pair in RAM.

This is not a general native compiler or scene recall interface. The six-property
transaction is proposed, not historically qualified. No load, save, gesture or
automatic compensation is available. A no-op records existing configuration.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from collections.abc import Callable
from copy import deepcopy
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Protocol, cast

from fretwise.devices.headrush_core.catalog import (
    CATALOG_SCHEMA_VERSION,
    BlockSchema,
    Catalog,
    ParamSchema,
)
from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import native_preparation as native
from fretwise.rig_research.dossier import (
    _invalid_number,
    _pairs,
    decode_document,
    read_bounded,
    write_document,
)
from fretwise.rig_research.existing_rig_trial import _date, _file_pin
from fretwise.rig_research.history import object_fields
from fretwise.rig_research.qualification import CoreLoadOnlyTransport, _safe
from fretwise.rig_research.scene_qualification import (
    MAX_BYTES,
    SceneTrialRefused,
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

PLAN_SCHEMA = "headrush.native-application.plan.v1"
JOURNAL_SCHEMA = "headrush.native-application.journal.v1"
SCOPE = "native_scene_ram_application"
FIELDS = {
    "ModeNew7": 2,
    "ModeNew8": 2,
    "UserFootSwitchText7": "FW QA OFF",
    "UserFootSwitchText8": "FW QA ON",
    "Scene7_3_Mode": 2,
    "Scene8_3_Mode": 1,
}
PUBLICATION = {
    "FootSwitchText7": "FW QA OFF",
    "FootSwitchText8": "FW QA ON",
    "FootSwitchColour7": 1,
    "FootSwitchColour8": 1,
}
BUDGETS = {
    "puts": 1,
    "reads": 14,
    "readRequests": 500,
    "requestTimeoutSeconds": 4,
    "phaseSeconds": 120,
    "postReads": 12,
    "postSeconds": 8,
    "loads": 0,
    "gestures": 0,
    "save": 0,
    "discard": 0,
    "compensation": 0,
}
SETTLE_INTERVAL_SECONDS = 0.25
logger = logging.getLogger(__name__)


class NativeApplicationTransport(Protocol):
    """Only full reads and the single reviewed property payload are available."""

    mode: str

    def read_state(self) -> dict[str, object]:
        """Read the complete load-observation state."""

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        """Send exactly the reviewed payload once; no retry after uncertainty."""


class _PropertyWriter(Protocol):
    host: str
    base_url: str
    timeout: float

    def set_properties(self, path: str, values: dict[str, object]) -> None: ...


@dataclass(frozen=True)
class NativeApplicationAuthorization:
    """Exact new RAM-only agreement, including zero or one permitted PUT."""

    review_hash: str
    scope: str
    put_count: int
    ram_only_confirmed: bool
    operator: str


@dataclass
class _Application:
    plan: dict[str, object]
    before: dict[str, object]
    expected: list[dict[str, object]]
    pins: dict[Path, str]
    anchor: Path

    def check(self) -> None:
        for path, digest in self.pins.items():
            _safe(path)
            if hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest() != digest:
                raise SceneTrialRefused("Preuve, politique ou logiciel modifié")


def _software_paths() -> list[Path]:
    directory = Path(__file__).parent
    return [
        directory / name
        for name in (
            "native_application.py",
            "native_preparation.py",
            "performance.py",
            "design.py",
            "existing_rig_trial.py",
            "resources.py",
            "dossier.py",
            "history.py",
            "qualification.py",
            "scene_qualification.py",
        )
    ] + [
        directory.parent / "devices" / "headrush_core" / name
        for name in (
            "client.py",
            "snapshot.py",
            "catalog.py",
            "plan.py",
            "params.py",
            "chain.py",
            "binding_contract.py",
        )
    ]


def software_hashes() -> dict[str, str]:
    """Identify this executor and its calculation/read dependencies, without I/O on Core."""
    return {
        path.name: hashlib.sha256(read_bounded(path, MAX_BYTES)).hexdigest()
        for path in _software_paths()
    }


def _catalog(raw: object) -> Catalog:
    value = object_fields(
        raw,
        "schemaVersion appVersion deviceName product contractHash "
        "moduleTypes categories categoryBlocks blocks",
        "inputs.catalog",
    )
    if value["schemaVersion"] != CATALOG_SCHEMA_VERSION:
        raise SceneTrialRefused("Version de catalogue inconnue")
    blocks = []
    for item in cast(list[object], value["blocks"]):
        row = object_fields(item, "name path labels order params", "catalog.block")
        params = []
        for param in cast(list[object], row["params"]):
            fields = deepcopy(_d(param))
            # The legacy catalog dataclass accepts JSON defaults. Constructor rejects
            # unknown fields; retain JSON lists (including enum options) because
            # its serializer does not convert tuples back to JSON arrays.
            params.append(ParamSchema(**fields))  # type: ignore[arg-type]
        blocks.append(
            BlockSchema(
                name=_text(row["name"]),
                path=_text(row["path"]),
                params=tuple(params),
                labels=tuple(cast(list[str], row["labels"])),
                order=tuple(cast(list[str], row["order"])),
            )
        )
    catalog = Catalog(
        schema_version=str(value["schemaVersion"]),
        app_version=_text(value["appVersion"]),
        device_name=_text(value["deviceName"]),
        product=_text(value["product"]),
        module_types=tuple(cast(list[str], value["moduleTypes"])),
        categories=tuple(cast(list[str], value["categories"])),
        blocks=tuple(blocks),
        category_blocks={
            key: tuple(cast(list[str], items)) for key, items in _d(value["categoryBlocks"]).items()
        },
    )
    if _hash(catalog.to_json()) != _hash(value):
        raise SceneTrialRefused("Catalogue non représentable sans transformation")
    return catalog


def _fs(state: dict[str, object]) -> dict[str, object]:
    return _d(_d(state["snapshot"])["footswitch"])


def _derive(raw_inputs: object) -> _Application:
    inputs = deepcopy(
        object_fields(
            raw_inputs, "intent resources catalog observations addressingArchive", "inputs"
        )
    )
    pins: dict[Path, str] = {}
    observations = inputs["observations"]
    if not isinstance(observations, list) or len(observations) != 2:
        raise SceneTrialRefused("Deux captures complètes requises")
    before, second = [_state(_pin(row, pins)) for row in observations]
    paths = tuple(Path(_text(_d(row)["path"])).resolve() for row in observations)
    if (
        paths[0].parent != paths[1].parent
        or paths[0] == paths[1]
        or (
            _date(_d(before["snapshot"])["capturedAt"])
            > _date(_d(second["snapshot"])["capturedAt"])
        )
    ):
        raise SceneTrialRefused(
            "Deux captures distinctes, dates non décroissantes, dans le même dossier requises"
        )
    _pin(inputs["addressingArchive"], pins)
    archive = Path(_text(_d(inputs["addressingArchive"])["path"])).resolve()
    preview = native.prepare_native_intent(
        _d(inputs["intent"]),
        resources=_d(inputs["resources"]),
        catalog=_catalog(inputs["catalog"]),
        observations=(paths[0], paths[1]),
        addressing_archive=archive,
    )
    if preview["status"] != "prepared_offline" or preview["refusals"]:
        raise SceneTrialRefused(
            "Préparation native refusée : " + json.dumps(preview["refusals"], ensure_ascii=False)
        )
    target, access = _d(_d(preview["scope"])["target"]), _d(preview["access"])
    if _hash(target) != _hash(
        {"module": "Amp", "path": "/Evil/Engine/Patch/Amp", "slot": 3}
    ) or any(
        _d(access[action])["button"] != button or _d(access[action])["nativeAssignment"] != index
        for action, button, index in (("off", "3", 7), ("on", "4", 8))
    ):
        raise SceneTrialRefused("Seuls Amp slot3 et accès OFF3/ON4 observés sont permis")
    for row in cast(list[dict[str, object]], preview["proofFiles"]):
        path, digest = Path(str(row["path"])), str(row["sha256"])
        if path in pins and pins[path] != digest:
            raise SceneTrialRefused("Preuve remplacée entre validations")
        pins[path] = digest
    software = software_hashes()
    for path in _software_paths():
        digest = software[path.name]
        resolved = path.resolve()
        if resolved in pins and pins[resolved] != digest:
            raise SceneTrialRefused("Logiciel modifié entre préparation et application")
        pins[resolved] = digest
    changes = cast(list[dict[str, object]], preview["operations"])
    final = deepcopy(before)
    expected = [final]
    operation = None
    if changes:
        neutral = {key: "" if key.startswith("User") else 0 for key in FIELDS}
        if (
            len(changes) != 6
            or {str(row["property"]) for row in changes} != set(FIELDS)
            or any(
                row["path"] != native._FS
                or _hash(row["before"]) != _hash(neutral[str(row["property"])])
                or _hash(row["after"]) != _hash(FIELDS[str(row["property"])])
                for row in changes
            )
        ):
            raise SceneTrialRefused(
                "Deux colonnes entièrement neutres requises ; aucun PUT partiel"
            )
        operation = {"path": native._FS, "before": neutral, "values": dict(FIELDS)}
        _fs(final).update({**FIELDS, **PUBLICATION})
        expected = [deepcopy(final), deepcopy(final)]
        expected[0]["dirty"], expected[1]["dirty"] = False, True
    elif any(
        _hash(_fs(before).get(key)) != _hash(value)
        for key, value in {**FIELDS, **PUBLICATION}.items()
    ):
        raise SceneTrialRefused("Configuration sans écriture non intégralement présente")
    if _hash(native._configuration(final)) != _hash(preview["expectedConfiguration"]):
        raise SceneTrialRefused("État final reconstruit différent de la préparation")
    plan: dict[str, object] = {
        "schemaVersion": PLAN_SCHEMA,
        "mode": preview["mode"],
        "scope": SCOPE,
        "inputs": inputs,
        "preparation": preview,
        "operation": operation,
        "expectedStates": expected,
        "baselineStateHash": _stable(before),
        "publication": dict(PUBLICATION) if operation else {},
        "comparison": {
            "ignored": ["snapshot.capturedAt", "snapshot.cpuPercent"],
            "dirty": "observed_boolean_only" if operation else "unchanged_false",
            "otherIndicators": "unchanged",
            "final": "two_identical_complete_states",
        },
        "budgets": dict(BUDGETS),
        "software": software,
        "proofFiles": [
            {"path": str(path), "sha256": digest}
            for path, digest in sorted(pins.items(), key=lambda pair: str(pair[0]))
        ],
        "limitations": [
            "Local archives are not current state; timestamps may have second precision.",
            "Six-field reconstruction is proposed, not a previously qualified transaction.",
            "RAM only; dirty is observed and proves neither save nor persistence.",
            "No current mapping, sound, scene recall or general qualification is inferred.",
        ],
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    plan["reviewHash"] = _seal(plan, "reviewHash")
    result = _Application(plan, before, expected, pins, paths[0].parent)
    result.check()
    return result


def prepare_native_application(
    intent: dict[str, object],
    *,
    resources: dict[str, object],
    catalog: Catalog,
    observations: tuple[Path, Path],
    addressing_archive: Path,
) -> dict[str, object]:
    """Recompile loaded-rig inputs and propose one exact RAM payload, using local files only."""
    return _derive(
        {
            "intent": intent,
            "resources": resources,
            "catalog": decode_document(json.dumps(catalog.to_json(), allow_nan=False).encode()),
            "observations": [_file_pin(path) for path in observations],
            "addressingArchive": _file_pin(addressing_archive),
        }
    ).plan


def _compile(value: object) -> _Application:
    plan = _d(value)
    compiled = _derive(plan.get("inputs"))
    if _hash(plan) != _hash(compiled.plan):
        raise SceneTrialRefused("Plan différent de la recompilation intégrale des entrées")
    return compiled


def validate_native_application_plan(value: object) -> list[str]:
    """Validate the complete self-contained proposal and every pinned dependency offline."""
    try:
        _compile(value)
    except (ValueError, OSError, TypeError, KeyError, UnicodeError, AttributeError) as exc:
        return [str(exc)]
    return []


def decode_native_application_plan(raw: bytes) -> dict[str, object]:
    """Decode at most 4 MiB of plan JSON; retain duplicate and finite-number guards."""
    if len(raw) > MAX_BYTES:
        raise SceneTrialRefused("Plan JSON trop volumineux (maximum 4 Mio)")
    try:
        value = _d(json.loads(raw, object_pairs_hook=_pairs, parse_constant=_invalid_number))
        _hash(value)  # Also rejects exponent overflow such as 1e999 -> float infinity.
        return value
    except (ValueError, UnicodeError, RecursionError) as exc:
        raise SceneTrialRefused(f"Plan JSON invalide : {exc}") from exc


class CoreNativeApplicationTransport:
    """Injected Core reader and single-payload writer, with no load/invoke capability."""

    mode = "hardware"

    def __init__(
        self, reader: CoreClient, writer: _PropertyWriter, plan: dict[str, object]
    ) -> None:
        """Validate local evidence and connection equality; perform no network I/O."""
        self._compiled = _compile(plan)
        if (
            plan["mode"] != self.mode
            or not isinstance(reader, CoreClient)
            or type(reader.timeout) not in (float, int)
            or not 0 < reader.timeout <= 4
            or type(writer.timeout) not in (float, int)
            or reader.timeout != writer.timeout
            or reader.host != writer.host
            or reader.base_url != writer.base_url
        ):
            raise SceneTrialRefused("Même hôte et délais <=4s requis pour lecture et écriture")
        self._reader, self._writer = reader, writer
        self._connection = (reader.host, reader.base_url, reader.timeout)
        self._callback: Callable[[str], None] | None = None
        self._failed, self._issued = False, False

    def _guard(self) -> None:
        if self._failed or self._callback is None:
            raise SceneTrialRefused("Transport sans journal actif ou arrêté")
        if any(
            (client.host, client.base_url, client.timeout) != self._connection
            for client in (self._reader, self._writer)
        ):
            raise SceneTrialRefused("Connexion modifiée après revue")

    def _bind(self, callback: Callable[[str], None], plan_hash: str) -> None:
        if (
            self._callback is not None
            or self._failed
            or self._compiled.plan["reviewHash"] != plan_hash
        ):
            raise SceneTrialRefused("Transport consommé ou lié à un autre plan")
        self._callback = callback

    def _properties(self, path: str) -> dict[str, object]:
        try:
            self._guard()
            assert self._callback is not None
            self._callback(path)
            return cast(dict[str, object], self._reader.properties(path))
        except BaseException:
            self._failed = True
            raise

    def read_state(self) -> dict[str, object]:
        """Reuse the complete getter; a swallowed block error still stops all further requests."""

        class ClientView:
            properties = self._properties

        class View:
            client = ClientView()

        result = CoreLoadOnlyTransport.read_state(cast(CoreLoadOnlyTransport, View()))
        if self._failed:
            raise SceneTrialRefused("Lecture native incertaine")
        return result

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        """Consume precisely the one authorized payload, even if its response is lost."""
        self._guard()
        operation = self._compiled.plan["operation"]
        if (
            self._issued
            or operation is None
            or path != _d(operation)["path"]
            or _hash(values) != _hash(_d(operation)["values"])
        ):
            raise SceneTrialRefused("PUT hors périmètre ou déjà consommé")
        self._compiled.check()
        self._issued = True
        try:
            self._writer.set_properties(path, deepcopy(values))
        except BaseException:
            self._failed = True
            raise


def apply_native_application(
    plan_path: Path,
    *,
    journal_root: Path,
    authorization: NativeApplicationAuthorization,
    transport: NativeApplicationTransport,
) -> dict[str, object]:
    """Verify complete guards, optionally send one RAM PUT, then require exact stable readback.

    Unknown is terminal. Request deadlines are checked before each GET and after
    each capture; one blocking request may overrun by its timeout (at most 4s).
    """
    _safe(plan_path)
    raw = read_bounded(plan_path, MAX_BYTES)
    compiled = _compile(decode_native_application_plan(raw))
    operation = compiled.plan["operation"]
    count = int(operation is not None)
    if (
        authorization.review_hash != compiled.plan["reviewHash"]
        or authorization.scope != SCOPE
        or type(authorization.put_count) is not int
        or authorization.put_count != count
        or authorization.ram_only_confirmed is not True
    ):
        raise SceneTrialRefused("Accord RAM exact lié au plan et au nombre de PUT requis")
    _text(authorization.operator)
    if transport.mode != compiled.plan["mode"] or (
        transport.mode == "hardware" and not isinstance(transport, CoreNativeApplicationTransport)
    ):
        raise SceneTrialRefused("Transport borné conforme au mode requis")
    compiled.pins[plan_path.resolve()] = hashlib.sha256(raw).hexdigest()
    directory = (journal_root / str(compiled.plan["reviewHash"])).absolute()
    _safe(directory)
    reservation: dict[str, object] = {
        "reviewHash": compiled.plan["reviewHash"],
        "planPath": str(plan_path.resolve()),
        "planFileHash": compiled.pins[plan_path.resolve()],
        "journalDirectory": str(directory.resolve()),
        "authorization": asdict(authorization),
    }
    reservation["reservationHash"] = _seal(reservation, "reservationHash")
    marker = compiled.anchor / ".native-application.started.json"
    _safe(marker)
    payload = json.dumps(reservation, sort_keys=True, allow_nan=False).encode()
    try:
        with marker.open("xb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
    except FileExistsError:
        raise SceneTrialRefused(
            "Capture déjà réservée : aucune reprise ou nouvelle copie du plan"
        ) from None
    compiled.pins[marker.resolve()] = hashlib.sha256(payload).hexdigest()
    directory.mkdir(parents=True, exist_ok=False)
    path = directory / "journal.json"
    record: dict[str, object] = {
        **reservation,
        "schemaVersion": JOURNAL_SCHEMA,
        "mode": transport.mode,
        "state": "unknown",
        "events": [],
        "reads": 0,
        "readRequests": 0,
        "puts": 0,
        "pending": False,
        "failure": None,
        "configurationObserved": False,
        "simulationVerified": False,
        "applied": False,
        "nativeReady": False,
        "hardwareQualified": False,
        "persistenceQualified": False,
        "audioQualified": False,
    }
    started, post_started = time.monotonic(), None

    def check() -> None:
        compiled.check()
        if time.monotonic() - started > BUDGETS["phaseSeconds"] or (
            post_started is not None and time.monotonic() - post_started > BUDGETS["postSeconds"]
        ):
            raise SceneTrialRefused("Durée bornée dépassée")

    def request(native_path: str) -> None:
        check()
        number = cast(int, record["readRequests"])
        if number >= BUDGETS["readRequests"]:
            raise SceneTrialRefused("Budget GET épuisé")
        record["readRequests"] = number + 1
        _event(record, "get_attempt", {"number": number + 1, "path": native_path})
        _persist(path, record)

    def capture(phase: str) -> dict[str, object]:
        check()
        number = cast(int, record["reads"])
        if number >= BUDGETS["reads"]:
            raise SceneTrialRefused("Budget captures épuisé")
        record["reads"] = number + 1
        _event(record, "read_attempt", phase)
        _persist(path, record)
        value = transport.read_state()
        output = directory / f"capture-{number:02d}.json"
        _safe(output)
        if output.exists():
            raise SceneTrialRefused("Capture existante")
        write_document(output, value)
        _event(record, "capture", {"phase": phase, "file": output.name, "hash": _hash(value)})
        _persist(path, record)
        raw = read_bounded(output, MAX_BYTES)
        if _hash(decode_document(raw)) != _hash(value):
            raise SceneTrialRefused("Capture modifiée avant admission")
        compiled.pins[output.resolve()] = hashlib.sha256(raw).hexdigest()
        check()
        return _state(value)

    def finish(state: str) -> dict[str, object]:
        check()
        record.update(
            state=state,
            pending=False,
            applied=bool(count) and transport.mode == "hardware",
            configurationObserved=transport.mode == "hardware",
            simulationVerified=transport.mode == "fixture",
        )
        _event(record, state)
        _persist(path, record)
        return deepcopy(record)

    with _lock(path):
        _persist(path, record)
        try:
            if isinstance(transport, CoreNativeApplicationTransport):
                transport._bind(request, str(compiled.plan["reviewHash"]))
            for _ in range(2):
                if _stable(capture("guard")) != _stable(compiled.before):
                    raise SceneTrialRefused("Garde complète différente des captures revues")
            if operation is None:
                return finish("asserted_existing")
            check()
            record.update(puts=1, pending=True)
            _event(record, "put_attempt", operation)
            _persist(path, record)
            check()
            transport.set_properties(
                str(_d(operation)["path"]), deepcopy(_d(_d(operation)["values"]))
            )
            _event(record, "put_ack")
            _persist(path, record)
            post_started, last, matches = time.monotonic(), None, 0
            expected_hashes = {_stable(value) for value in compiled.expected}
            for attempt in range(BUDGETS["postReads"]):
                actual = capture("post")
                normalized = deepcopy(actual)
                if type(normalized["dirty"]) is not bool:
                    raise SceneTrialRefused("dirty observé doit être booléen")
                normalized["dirty"] = compiled.before["dirty"]
                for key, desired in {**FIELDS, **PUBLICATION}.items():
                    old = _fs(compiled.before)[key]
                    if _hash(_fs(normalized).get(key)) not in {_hash(old), _hash(desired)}:
                        raise SceneTrialRefused("Publication hors valeurs avant/après revues")
                    _fs(normalized)[key] = old
                if _stable(normalized) != _stable(compiled.before):
                    raise SceneTrialRefused(
                        "Écart complet hors six champs et publication explicite"
                    )
                digest = _stable(actual)
                matches = (
                    matches + 1
                    if digest in expected_hashes and digest == last
                    else int(digest in expected_hashes)
                )
                last = digest
                if matches == 2:
                    return finish(
                        "configuration_observed"
                        if transport.mode == "hardware"
                        else "configuration_simulated"
                    )
                if attempt < BUDGETS["postReads"] - 1:
                    time.sleep(SETTLE_INTERVAL_SECONDS)
            raise SceneTrialRefused("Configuration finale non stable dans 12 lectures / 8 secondes")
        except BaseException as exc:
            record.update(
                state="unknown",
                failure="not_proven",
                configurationObserved=False,
                simulationVerified=False,
                applied=False,
            )
            _event(record, "unknown", "not_proven")
            _persist(path, record)
            try:
                logger.exception("Native RAM application stopped; no replay or compensation")
            except Exception:
                pass  # Failure remains durable if a logging handler itself fails.
            if not isinstance(exc, Exception):
                raise
            return deepcopy(record)
