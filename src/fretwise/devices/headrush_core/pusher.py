"""Apply a write plan to a real HeadRush Core, with the gates that make it safe.

The device offers **no transaction and no rollback**: provisioning a rig is N
separate calls, and a failure halfway leaves a real rig half-written. Everything
here exists because of that.

**Three independent locks**, each covering a different way to write by accident:

1. ``FRETWISE_HEADRUSH_ALLOW_WRITE`` in the environment — the script launched by
   mistake, or a test that wandered onto the LAN;
2. an explicit ``confirm=True`` — the interactive typo;
3. a ``confirm_token`` computed from the plan — the race. The device is re-read
   immediately before the first write and the token recomputed; if the instrument
   moved between planning and applying, :class:`DeviceBusy` is raised instead of
   writing over whatever is there now.

**Two guards on what may be touched at all**: the loaded rig's name must carry the
reserved prefix (so the blast radius on hand-made rigs is zero), and the pending
save dialog must be closed (a pending change silently blocks rig loads and makes
every subsequent read report the *previous* rig).

**Closed-loop verification**: after the parameter writes, every value is read back
and re-denormalized. An error beyond one ``grid`` step means the curve or the value
was wrong, and it is caught mechanically rather than by ear.

``saveRig`` is called only when asked, and only after verification passes — because
a PUT alone does not persist (the Program Change reverts on the next rig load) while
``dirty`` does not reliably flag that it needs saving.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import time
from dataclasses import dataclass, field
from typing import Any

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.devices.headrush_core.client import DeviceError, DeviceWriteTransport
from fretwise.devices.headrush_core.compatibility import catalog_compatibility_errors
from fretwise.devices.headrush_core.params import round_trip_error, to_display, within_grid
from fretwise.devices.headrush_core.plan import (
    GENERATED_PREFIX,
    OWNED_PREFIXES,
    Plan,
    Step,
)
from fretwise.devices.headrush_core.scene_ownership import (
    SceneManifest,
    assignment_keys,
    assignment_properties,
    device_maintained_change,
    neutral_assignment,
    observational_properties,
    safe_assignment_errors,
    scene_manifest,
    validate_scene_manifest,
)
from fretwise.devices.headrush_core.scenes import (
    FOOTSWITCH_PATH,
    derived_properties,
    unused_assignment_errors,
)

#: Environment variable that must be set for any write to happen.
WRITE_ENV_VAR = "FRETWISE_HEADRUSH_ALLOW_WRITE"

#: Objects the applier is allowed to write to. Anything else is a bug in a plan.
#: ``FootSwitch`` holds the whole scene model and is part of the rig, so writing
#: it needs the same locks as a parameter — and the neutrality check below, since
#: a footswitch a musician assigned by hand must never be overwritten in silence.
_WRITABLE_ROOTS = (
    "/Evil/Engine/Patch/",
    "/Evil/API/Rigs",
    "/Evil/Engine/Tempo",
    FOOTSWITCH_PATH,
)

#: Rig output object, muted while files load so a half-built chain never reaches
#: a speaker at full level.
_OUTPUT_PATH = "/Evil/Engine/Patch/Output"
_RIG_VOLUME = "RigVolume"

#: How long a file selection may take to load before the result is called
#: uncertain. The device clears ``FileMissing`` when it has the file; observed
#: loads settle in about two seconds.
FILE_LOAD_TIMEOUT_S = 10.0
FILE_POLL_S = 0.5


class WriteRefused(DeviceError):
    """A safety gate rejected the write."""


class DeviceBusy(DeviceError):
    """The instrument changed between planning and applying."""


class VerificationFailed(DeviceError):
    """A value read back does not match what was written."""


class FileNotLoaded(DeviceError):
    """A selected library file never reported as loaded; the result is uncertain."""


def _check_rig_identity(transport: DeviceWriteTransport, expected_rig_id: str) -> None:
    actual = transport.properties("/Evil/API/Rigs").get("loadedID")
    if actual != expected_rig_id:
        raise DeviceBusy(
            f"GUID chargé {actual!r}, attendu {expected_rig_id!r} : opération refusée"
        )


@dataclass(frozen=True)
class _RigScopedTransport:
    """Check the target GUID at every transport boundary; never switch back or retry.

    The device has no transaction: these checks detect observable changes, but
    cannot make the separate identity read and native mutation atomic.
    """

    transport: DeviceWriteTransport
    rig_id: str

    # Any follows the native transport's heterogeneous JSON boundary unchanged.
    def subtree(self, path: str) -> dict[str, Any]:
        _check_rig_identity(self.transport, self.rig_id)
        return self.transport.subtree(path)

    def meta(self, path: str) -> dict[str, Any]:
        _check_rig_identity(self.transport, self.rig_id)
        return self.transport.meta(path)

    def properties(self, path: str) -> dict[str, Any]:
        if path == "/Evil/API/Rigs":
            values = self.transport.properties(path)
            if values.get("loadedID") != self.rig_id:
                raise DeviceBusy(
                    f"GUID chargé {values.get('loadedID')!r}, attendu {self.rig_id!r}"
                )
            return values
        _check_rig_identity(self.transport, self.rig_id)
        return self.transport.properties(path)

    def query(self, path: str, method: str, arguments: list[Any]) -> Any:
        _check_rig_identity(self.transport, self.rig_id)
        return self.transport.query(path, method, arguments)

    def set_properties(self, path: str, values: dict[str, Any]) -> None:
        _check_rig_identity(self.transport, self.rig_id)
        self.transport.set_properties(path, values)

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        _check_rig_identity(self.transport, self.rig_id)
        if method == "loadRigConfirm" and arguments != [self.rig_id, ""]:
            raise DeviceBusy("rechargement d'un autre GUID refusé dans une écriture ciblée")
        return self.transport.invoke(path, method, arguments)


def rig_scoped_transport(
    transport: DeviceWriteTransport, expected_rig_id: str | None
) -> DeviceWriteTransport:
    """Restrict an operation to its reviewed GUID when the caller knows its target."""
    if expected_rig_id is None:
        return transport
    if not expected_rig_id:
        raise WriteRefused("GUID cible vide : écriture refusée")
    return _RigScopedTransport(transport, expected_rig_id)


@dataclass
class ApplyReport:
    """What an apply run did, and what it checked."""

    dry_run: bool
    rig_name: str
    applied: list[str] = field(default_factory=list)
    verified: list[str] = field(default_factory=list)
    mismatches: list[str] = field(default_factory=list)
    saved: bool = False
    scene_properties: SceneManifest = field(default_factory=dict)
    footswitch_before: dict[str, object] = field(default_factory=dict, repr=False)
    owned_scene_indices: set[int] = field(default_factory=set, repr=False)

    @property
    def ok(self) -> bool:
        """Return True when everything applied and verified."""
        return not self.mismatches

    def render(self) -> str:
        """Render the run as a report."""
        head = "SIMULATION (aucune écriture)" if self.dry_run else "APPLIQUÉ"
        lines = [f"{head} — {self.rig_name!r}", ""]
        lines += [f"  {i:>3}. {a}" for i, a in enumerate(self.applied, start=1)]
        if self.verified:
            lines += ["", f"  Relectures conformes : {len(self.verified)}"]
        if self.mismatches:
            lines += ["", "  ÉCARTS À LA RELECTURE :"] + [f"   - {m}" for m in self.mismatches]
        lines += ["", f"  saveRig() : {'oui' if self.saved else 'non'}"]
        return "\n".join(lines)


def write_allowed(write_enabled: bool | None = None) -> bool:
    """Return whether lock 1 is open.

    Args:
        write_enabled: The installation's own opt-in (the web app's "allow writes"
            setting). ``None`` means the caller has no such setting, and only the
            environment variable counts. Either one opens the lock; neither is on
            by default.
    """
    return bool(write_enabled) or bool(os.environ.get(WRITE_ENV_VAR))


def plan_token(plan: Plan) -> str:
    """Return a digest of a plan's steps, used to detect a stale plan."""
    payload = json.dumps(
        {
            "steps": [[s.kind, s.path, s.method, s.payload] for s in plan.steps],
            "previousScenes": plan.previous_scenes,
            "inventoryDevice": plan.inventory_device,
        },
        sort_keys=True,
        ensure_ascii=False,
    )
    return hashlib.sha256(payload.encode()).hexdigest()


def device_token(transport: DeviceWriteTransport) -> str:
    """Return a digest of the device state a plan was built against."""
    rigs = transport.properties("/Evil/API/Rigs")
    chain = transport.properties("/Evil/Engine/Patch/Chain")
    payload = json.dumps(
        {
            "loadedID": rigs.get("loadedID"),
            "loadedName": rigs.get("loadedName"),
            "chain": [chain.get(f"ModuleType{s}") for s in range(1, 15)],
        },
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode()).hexdigest()


def check_inventory_device(transport: DeviceWriteTransport, plan: Plan) -> None:
    """Reject another Core's file inventory before any load or mutation."""
    if not plan.inventory_device:
        return
    gui = transport.properties("/Evil/Gui")
    rigs = transport.properties("/Evil/API/Rigs")
    for key, actual in (
        ("device_name", gui.get("DeviceName")),
        ("product", rigs.get("product")),
    ):
        if actual != plan.inventory_device.get(key):
            raise WriteRefused(f"inventaire d'un autre appareil : {key}={actual!r}")


def _check_gates(
    transport: DeviceWriteTransport,
    plan: Plan,
    catalog: Catalog,
    *,
    confirm: bool,
    confirm_token: str | None,
    write_enabled: bool | None = None,
    expected_rig_id: str | None = None,
) -> None:
    """Raise unless every safety gate is satisfied."""
    if not plan.is_applicable:
        raise WriteRefused(
            "le plan porte des erreurs : " + " · ".join(plan.errors)
        )
    if not write_allowed(write_enabled):
        raise WriteRefused(
            f"écriture désactivée ({WRITE_ENV_VAR} absent, option non cochée) — "
            "verrou 1/3, aucune écriture"
        )
    if not confirm:
        raise WriteRefused("confirm=False — verrou 2/3, aucune écriture")
    if expected_rig_id is not None:
        _check_rig_identity(transport, expected_rig_id)

    expected = plan_token(plan)
    if confirm_token is not None and confirm_token != expected:
        raise WriteRefused(
            f"jeton de confirmation périmé (attendu {expected[:12]}…) — verrou 3/3"
        )

    compatibility_errors = catalog_compatibility_errors(transport, catalog, plan)
    if compatibility_errors:
        raise WriteRefused(" · ".join(compatibility_errors))

    dialog = transport.properties("/Evil/API/RigSaveDialog")
    if dialog.get("displayDialog"):
        raise WriteRefused(
            "un dialogue de sauvegarde est ouvert sur l'appareil : il bloque les "
            "chargements de rig et fausse toute relecture. Le résoudre à la main "
            "(Save ou Discard) avant de relancer"
        )

    rigs = transport.properties("/Evil/API/Rigs")
    check_inventory_device(transport, plan)
    loaded = str(rigs.get("loadedName", ""))
    if not loaded.startswith(OWNED_PREFIXES):
        raise WriteRefused(
            f"le rig chargé est {loaded!r} : l'applicateur n'écrit que dans un rig "
            f"dont le nom commence par {GENERATED_PREFIX!r}. Charger le bac à sable."
        )


def _verify_chain(transport: DeviceWriteTransport, plan: Plan, catalog: Catalog) -> list[str]:
    """Return mismatches between the intended chain and what the device now holds."""
    chain = transport.properties("/Evil/Engine/Patch/Chain")
    problems: list[str] = []
    for placement in plan.placements:
        actual_id = chain.get(f"ModuleType{placement.slot}")
        expected_id = catalog.module_type_id(placement.module)
        if actual_id != expected_id:
            actual_name = (
                catalog.module_types[actual_id]
                if isinstance(actual_id, int) and 0 <= actual_id < len(catalog.module_types)
                else str(actual_id)
            )
            problems.append(
                f"slot {placement.slot} : attendu {placement.module!r}, trouvé "
                f"{actual_name!r} — un type déjà présent a pu être DÉPLACÉ"
            )
    return problems


def _verify_params(transport: DeviceWriteTransport, plan: Plan, catalog: Catalog) -> tuple[
    list[str], list[str]
]:
    """Read back every written parameter and check it against the intent."""
    verified: list[str] = []
    mismatches: list[str] = []
    for step in plan.steps:
        if step.kind == "routing":
            actual = transport.properties(step.path).get("Routing")
            if type(actual) is not int or actual != step.payload.get("Routing"):
                mismatches.append(f"Chain.Routing : attendu 0 (série), relu {actual!r}")
            else:
                verified.append("Chain.Routing")
            continue
        if step.kind != "put" or not step.path.startswith("/Evil/Engine/Patch/"):
            continue
        block_name = step.path.rsplit("/", 1)[-1]
        block = catalog.block(block_name)
        if block is None:
            continue
        actual = transport.properties(step.path)
        for key, written in step.payload.items():
            param = block.param(key)
            if param is None:
                continue
            got = actual.get(key)
            if param.type == "boolean" or param.options:
                if got != written:
                    mismatches.append(f"{block_name}.{key} : écrit {written!r}, relu {got!r}")
                else:
                    verified.append(f"{block_name}.{key}")
                continue
            if not isinstance(got, (int, float)) or not isinstance(written, (int, float)):
                mismatches.append(f"{block_name}.{key} : type inattendu à la relecture")
                continue
            intended = to_display(param, float(written))
            error = round_trip_error(param, intended)
            if abs(float(got) - float(written)) > 1e-4 or not within_grid(param, error):
                mismatches.append(
                    f"{block_name}.{key} : écrit {written:.6f}, relu {float(got):.6f} "
                    f"(écart affiché {error:.4g})"
                )
            else:
                verified.append(f"{block_name}.{key}")
    return verified, mismatches


def missing_property(selector: str) -> str:
    """Return the ``FileMissing`` property that reports on one selector.

    The device pairs the second channel's selector with the second flag:
    ``LoadedClone`` with ``FileMissing``, ``LoadedClone2`` with ``FileMissing2``,
    and the same for ``IR``/``IR2``.
    """
    return "FileMissing2" if selector.endswith("2") else "FileMissing"


def _load_file(
    transport: DeviceWriteTransport,
    step: Step,
    *,
    timeout_s: float,
    poll_s: float,
) -> str:
    """Write one selector and wait for the device to report the file as loaded.

    Returns:
        A description of the confirmed load.

    Raises:
        FileNotLoaded: The flag never cleared. The selector was written, so the
            rig's state is uncertain: no retry is attempted here.
    """
    selector, path = next(iter(step.payload.items()))
    flag = missing_property(selector)
    transport.set_properties(step.path, {selector: path})
    deadline = time.monotonic() + timeout_s
    seen: object = None
    while time.monotonic() < deadline:
        time.sleep(poll_s)
        current = transport.properties(step.path)
        seen = current.get(flag)
        if current.get(selector) == path and seen == "":
            return f"{step.path.rsplit('/', 1)[-1]}.{selector} chargé : {path}"
    raise FileNotLoaded(
        f"{step.path.rsplit('/', 1)[-1]}.{selector} : {path!r} écrit, mais {flag} vaut "
        f"{seen!r} après {timeout_s:g} s — fichier non chargé, état du rig incertain"
    )


def _check_scene_targets(
    transport: DeviceWriteTransport, plan: Plan
) -> tuple[dict[str, object], set[int], set[int]]:
    """Check complete native invariants and compare owned scenes to their baseline.

    Exact legacy matches may be left untouched, but are never adopted. Editing
    or releasing a scene requires the persisted manifest of the previous write.
    """
    observed = transport.properties(FOOTSWITCH_PATH)
    manifest_errors = validate_scene_manifest(plan.previous_scenes)
    if manifest_errors:
        raise WriteRefused(" · ".join(manifest_errors))
    current = {scene.index: scene for scene in plan.scenes}
    indices = set(current) | {int(index) for index in plan.previous_scenes}
    declared = transport.meta(FOOTSWITCH_PATH).get("properties")
    if indices and (not isinstance(declared, dict) or not declared):
        raise WriteRefused("métadonnées FootSwitch absentes : contrat de scène non vérifiable")
    if not isinstance(declared, dict):
        declared = {}
    owned: set[int] = set()
    untouched: set[int] = set()
    for index in sorted(indices):
        problems = safe_assignment_errors(index, observed)
        for key, value in neutral_assignment(index).items():
            schema = declared.get(key)
            expected_type = {str: "string", int: "integer", bool: "boolean"}[type(value)]
            if not isinstance(schema, dict) or schema.get("type") != expected_type:
                problems.append(f"{key} : métadonnées absentes ou type incompatible")
        missing = (
            assignment_keys(index, declared) - observational_properties(index) - set(observed)
        )
        problems.extend(f"{key} absent : métadonnées incomplètes" for key in sorted(missing))
        previous = plan.previous_scenes.get(str(index))
        if previous is not None:
            if assignment_properties(index, observed) != previous:
                problems.append("configuration différente de la dernière écriture FretWise")
            owned.add(index)
        elif index in current:
            scene = current[index]
            if all(observed.get(key) == value for key, value in scene.properties.items()):
                untouched.add(index)
            else:
                problems.extend(unused_assignment_errors(index, observed))
                owned.add(index)
        if problems:
            raise WriteRefused(
                f"assignation {index} déjà occupé ou état non sûr, scène non écrite : "
                + " · ".join(problems)
            )
    return observed, owned & set(current), untouched


def _verify_scenes(transport: DeviceWriteTransport, plan: Plan) -> tuple[list[str], list[str]]:
    """Read back every scene, comparing only what was written.

    The device maintains three things by itself — the displayed label copied from
    the user label, the colour it moves off ``-1``, and the per-slot effect names
    mirroring the chain. They are reported as observations. Treating them as
    expectations is exactly what made the 14 October trial call a successful write
    a failure (docs/headrush_http_api.md §4.2).
    """
    steps = [step for step in plan.steps if step.path == FOOTSWITCH_PATH]
    if not steps:
        return [], []
    observed = transport.properties(FOOTSWITCH_PATH)
    verified: list[str] = []
    mismatches: list[str] = []
    for step in steps:
        wrong = {
            key: observed.get(key)
            for key, value in step.payload.items()
            if observed.get(key) != value
        }
        if wrong:
            mismatches.append(
                f"{step.describe} : relu "
                + ", ".join(f"{k}={v!r}" for k, v in sorted(wrong.items()))
            )
            continue
        scene = next((s for s in plan.scenes if f"ModeNew{s.index}" in step.payload), None)
        if scene is None:
            verified.append(step.describe)
            continue
        derived = {
            key: observed[key] for key in sorted(derived_properties(scene.index)) if key in observed
        }
        label = derived.get(f"FootSwitchText{scene.index}")
        colour = derived.get(f"FootSwitchColour{scene.index}")
        verified.append(
            f"scène {scene.index} {scene.label!r} (affiché {label!r}, couleur {colour!r})"
        )
    return verified, mismatches


def _verify_footswitch_preserved(
    transport: DeviceWriteTransport, plan: Plan, before: dict[str, object]
) -> list[str]:
    """Reject every unexplained configuration mutation, including other assignments."""
    after = transport.properties(FOOTSWITCH_PATH)
    allowed = {key for step in plan.steps if step.path == FOOTSWITCH_PATH for key in step.payload}
    for index in range(1, 11):
        allowed.update(observational_properties(index))
    return [
        f"FootSwitch.{key} modifié hors plan : {before.get(key)!r} -> {after.get(key)!r}"
        for key in sorted((set(before) | set(after)) - allowed)
        if ((key in before) != (key in after) or before.get(key) != after.get(key))
        and not device_maintained_change(key, before.get(key), after.get(key))
    ]


def _verify_plan(
    transport: DeviceWriteTransport, plan: Plan, catalog: Catalog, report: ApplyReport
) -> None:
    report.mismatches.extend(_verify_chain(transport, plan, catalog))
    for verified, mismatches in (
        _verify_params(transport, plan, catalog),
        _verify_files(transport, plan),
        _verify_scenes(transport, plan),
    ):
        report.verified.extend(verified)
        report.mismatches.extend(mismatches)
    report.mismatches.extend(
        _verify_footswitch_preserved(transport, plan, report.footswitch_before)
    )


def reload_loaded_rig(transport: DeviceWriteTransport, *, wait_s: float = 0.0) -> None:
    """Explicitly reload the saved GUID, even when it is already selected."""
    rigs = transport.properties("/Evil/API/Rigs")
    rig_id = str(rigs.get("loadedID") or "")
    if not rig_id:
        raise VerificationFailed("GUID absent : persistance impossible à vérifier")
    if transport.invoke("/Evil/API/Rigs", "loadRigConfirm", [rig_id, ""]) is not True:
        raise VerificationFailed("rechargement refusé : persistance non vérifiée")
    time.sleep(wait_s)
    actual = transport.properties("/Evil/API/Rigs")
    if actual.get("loadedID") != rig_id or actual.get("loadedName") != rigs.get("loadedName"):
        raise VerificationFailed("identité du rig différente après rechargement")


def verify_persisted_plan(
    transport: DeviceWriteTransport,
    plan: Plan,
    catalog: Catalog,
    report: ApplyReport,
    *,
    wait_s: float = 0.0,
) -> None:
    """Reload and validate all requested state before claiming persistence."""
    reload_loaded_rig(transport, wait_s=wait_s)
    _verify_plan(transport, plan, catalog, report)
    if report.ok:
        report.scene_properties = scene_manifest(
            transport.properties(FOOTSWITCH_PATH), report.owned_scene_indices
        )
        report.saved = True
    else:
        report.saved = False
        report.scene_properties = {}


def _verify_files(transport: DeviceWriteTransport, plan: Plan) -> tuple[list[str], list[str]]:
    """Read every selector back, including its loaded flag."""
    verified: list[str] = []
    mismatches: list[str] = []
    for step in plan.steps:
        if step.kind != "file":
            continue
        selector, path = next(iter(step.payload.items()))
        actual = transport.properties(step.path)
        block = step.path.rsplit("/", 1)[-1]
        flag = missing_property(selector)
        if actual.get(selector) != path:
            mismatches.append(
                f"{block}.{selector} : écrit {path!r}, relu {actual.get(selector)!r}"
            )
        elif actual.get(flag) != "":
            mismatches.append(f"{block}.{selector} : {flag} vaut {actual.get(flag)!r}")
        else:
            verified.append(f"{block}.{selector}")
    return verified, mismatches


def apply_plan(
    plan: Plan,
    catalog: Catalog,
    transport: DeviceWriteTransport,
    *,
    dry_run: bool = True,
    confirm: bool = False,
    confirm_token: str | None = None,
    save: bool = False,
    settle_s: float = 1.2,
    file_timeout_s: float = FILE_LOAD_TIMEOUT_S,
    file_poll_s: float = FILE_POLL_S,
    write_enabled: bool | None = None,
    expected_rig_id: str | None = None,
) -> ApplyReport:
    """Apply a plan to the device, or simulate it.

    Args:
        plan: A plan whose ``is_applicable`` is True.
        catalog: The catalog the plan was built against.
        transport: Write-capable transport.
        dry_run: When True (the default) nothing is written; the report lists what
            would have been.
        confirm: Second lock — must be explicitly True.
        confirm_token: Third lock — :func:`plan_token` of the plan as reviewed.
        save: Call ``Rigs.saveRig`` after verification passes. A PUT alone does
            not persist, so leaving this False means the change is live but
            temporary.
        settle_s: Pause after each chain edit, letting the engine rebuild.
        file_timeout_s: How long one library selection may take to report loaded.
        file_poll_s: Interval between reads of that flag.
        write_enabled: First lock as an installation setting; see
            :func:`write_allowed`.
        expected_rig_id: GUID admitted by the caller. When supplied, every
            transport boundary rechecks it; observable changes stop the write.

    Returns:
        An :class:`ApplyReport`.

    Raises:
        WriteRefused: A safety gate rejected the write.
        DeviceBusy: The instrument moved between planning and applying.
        FileNotLoaded: A selected NAM, clone or IR never reported as loaded.
    """
    report = ApplyReport(dry_run=dry_run, rig_name=plan.rig_name)

    if dry_run:
        for step in plan.steps:
            report.applied.append(f"[simulé] {step.describe}")
        return report

    transport = rig_scoped_transport(transport, expected_rig_id)
    before = device_token(transport)
    _check_gates(
        transport,
        plan,
        catalog,
        confirm=confirm,
        confirm_token=confirm_token,
        write_enabled=write_enabled,
        expected_rig_id=expected_rig_id,
    )
    observed, owned, untouched = _check_scene_targets(transport, plan)
    report.footswitch_before = observed
    report.owned_scene_indices = owned

    for step in plan.steps:
        if not any(step.path.startswith(root) for root in _WRITABLE_ROOTS):
            raise WriteRefused(f"le plan vise un objet non autorisé : {step.path}")

    if device_token(transport) != before:
        raise DeviceBusy("l'état de l'appareil a changé pendant les contrôles")
    latest = transport.properties(FOOTSWITCH_PATH)
    if any(
        assignment_properties(index, latest) != assignment_properties(index, observed)
        for index in range(1, 11)
    ):
        raise DeviceBusy("les assignations ont changé pendant les contrôles")

    # Loading a capture rebuilds the chain under the musician's ears. Mute the rig
    # output first and restore the exact previous level afterwards, whatever happens.
    muted: float | None = None
    if any(step.kind == "file" for step in plan.steps):
        previous = transport.properties(_OUTPUT_PATH).get(_RIG_VOLUME)
        if (
            not isinstance(previous, (int, float)) or isinstance(previous, bool)
            or not math.isfinite(float(previous))
        ):
            raise WriteRefused("RigVolume absent ou invalide : chargement sans sourdine refusé")
        muted = float(previous)

    try:
        if muted is not None:
            transport.set_properties(_OUTPUT_PATH, {_RIG_VOLUME: 0.0})
            if transport.properties(_OUTPUT_PATH).get(_RIG_VOLUME) != 0.0:
                raise VerificationFailed("sourdine non confirmée : aucun fichier chargé")
            report.applied.append(f"sourdine du rig (RigVolume {muted:.6f} -> 0)")
        for step in plan.steps:
            if step.path == FOOTSWITCH_PATH and any(
                f"ModeNew{index}" in step.payload for index in untouched
            ):
                report.applied.append(f"[identique, propriété non acquise] {step.describe}")
                continue
            if step.kind == "method" and step.method:
                transport.invoke(step.path, step.method, list(step.payload["arguments"]))
                time.sleep(settle_s)
            elif step.kind == "file":
                report.applied.append(
                    _load_file(
                        transport, step, timeout_s=file_timeout_s, poll_s=file_poll_s
                    )
                )
                continue
            else:
                transport.set_properties(step.path, step.payload)
            report.applied.append(step.describe)
    finally:
        if muted is not None:
            transport.set_properties(_OUTPUT_PATH, {_RIG_VOLUME: muted})
            if transport.properties(_OUTPUT_PATH).get(_RIG_VOLUME) != muted:
                raise VerificationFailed("niveau du rig non rétabli : sauvegarde refusée")
            report.applied.append(f"niveau du rig rétabli (RigVolume {muted:.6f})")

    _verify_plan(transport, plan, catalog, report)

    if save and report.ok:
        if transport.invoke("/Evil/API/Rigs", "saveRig", []) is not True:
            report.mismatches.append("saveRig refusé : aucune persistance confirmée")
        else:
            verify_persisted_plan(transport, plan, catalog, report, wait_s=settle_s)
    return report


def summarize_state(transport: DeviceWriteTransport) -> dict[str, Any]:
    """Return the few properties worth showing before and after an apply."""
    rigs = transport.properties("/Evil/API/Rigs")
    cpu = transport.properties("/Evil/Engine/CPUMeter").get("CPUTimeSmoothed", 0.0)
    return {
        "rig": rigs.get("loadedName"),
        "programChange": rigs.get("loadedProgMIDICC"),
        "dirty": rigs.get("dirty"),
        "cpuPercent": round(float(cpu) * 200.0, 1),
    }


def promote_loaded_rig(
    transport: DeviceWriteTransport,
    name: str,
    *,
    colour: int = -1,
    wait_s: float = 2.0,
    expected_rig_id: str | None = None,
) -> str:
    """Save the loaded rig under a new name and return the GUID it was given.

    ``saveRigAs`` always mints a **new** GUID — it is the only call that
    duplicates. That is what makes it the promotion primitive (sandbox becomes a
    named rig) and also why it must never be used to update: re-running it would
    pile up a new rig on every regeneration. Updating goes through
    :func:`apply_plan` on the song's existing GUID followed by ``saveRig``.

    Args:
        transport: Write-capable transport.
        name: Name for the promoted rig; must carry the reserved prefix.
        colour: Device colour index, ``-1`` to keep the current one.
        wait_s: Pause before reading the new rig back; the device writes it to
            flash first.

    Returns:
        The GUID of the newly created rig.

    Raises:
        WriteRefused: The name lacks the guard prefix, or the device declined.
        DeviceBusy: The device did not report the new rig as loaded afterwards.
    """
    if not name.startswith(OWNED_PREFIXES):
        raise WriteRefused(
            f"un rig promu doit être nommé {GENERATED_PREFIX!r}… — reçu {name!r}"
        )
    before = str(transport.properties("/Evil/API/Rigs").get("loadedID", ""))
    scoped = rig_scoped_transport(transport, expected_rig_id)
    if scoped.invoke("/Evil/API/Rigs", "saveRigAs", [name, colour]) is not True:
        raise WriteRefused(f"l'appareil a refusé saveRigAs({name!r})")
    time.sleep(wait_s)
    rigs = transport.properties("/Evil/API/Rigs")
    new_id = str(rigs.get("loadedID", ""))
    if not new_id or new_id == before:
        raise DeviceBusy(
            "saveRigAs n'a pas produit de nouveau rig chargé — état de l'appareil incertain"
        )
    if str(rigs.get("loadedName", "")) != name:
        raise DeviceBusy(
            f"le rig chargé est {rigs.get('loadedName')!r}, attendu {name!r}"
        )
    return new_id


def set_program_change(transport: DeviceWriteTransport, program_change: int) -> None:
    """Assign a MIDI Program Change to the loaded rig and commit it.

    A PUT alone is not persisted for this property — it reverts on the next rig
    load — so ``saveRig`` follows unconditionally. ``dirty`` does not flag it,
    which is why there is no point checking.

    Raises:
        WriteRefused: ``program_change`` is outside 0..127.
    """
    if not 0 <= program_change <= 127:
        raise WriteRefused(f"Program Change hors 0..127 : {program_change}")
    transport.set_properties("/Evil/API/Rigs", {"loadedProgMIDICC": program_change})
    if transport.invoke("/Evil/API/Rigs", "saveRig", []) is not True:
        raise VerificationFailed("saveRig refusé après Program Change")
    reload_loaded_rig(transport)
    actual = transport.properties("/Evil/API/Rigs").get("loadedProgMIDICC")
    if actual != program_change:
        raise VerificationFailed(
            f"Program Change non persisté : attendu {program_change}, relu {actual!r}"
        )
