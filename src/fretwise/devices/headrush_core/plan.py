"""Turn a rig binding document into an ordered, validated write plan — offline.

This is the last step that touches no hardware. It reads a
``fretwise.device.binding.v1`` document plus the generated catalog, resolves every
module name and parameter value against what the device actually offers, and emits
the exact sequence of calls a writer would make.

Producing the plan separately from applying it is what makes the write path
reviewable: a plan is a diffable artifact, it can be read before anything is
touched, and every failure it can detect — an unknown module, an out-of-range
value, a mistyped enum label, an ordering violation, a duplicated module type —
is found here rather than halfway through mutating a real rig, which the device
offers no way to roll back.

The plan deliberately ends **without** ``saveRig``: committing is the applier's
decision, taken after the read-back check.
"""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fretwise.devices.headrush_core.binding_contract import (
    BINDING_SCHEMA_VERSION as BINDING_SCHEMA_VERSION,
)
from fretwise.devices.headrush_core.binding_contract import (
    STUDIO_BINDING_SCHEMA_VERSION,
    SUPPORTED_BINDING_SCHEMAS,
    BindingContractError,
    decode_binding_json,
    validate_binding_document,
)
from fretwise.devices.headrush_core.catalog import BlockSchema, Catalog
from fretwise.devices.headrush_core.chain import (
    Placement,
    assign_listed_slots,
    assign_slots,
    check_relocation,
    placement_calls,
    validate_order,
)
from fretwise.devices.headrush_core.params import (
    ParamError,
    device_value,
    file_value,
    format_display,
)
from fretwise.devices.headrush_core.scene_ownership import (
    reset_scene_properties,
    validate_scene_manifest,
)
from fretwise.devices.headrush_core.scenes import (
    FOOTSWITCH_PATH,
    SceneWrite,
    compile_scenes,
)

#: Schema id of the file inventory a plan validates library selections against.
FILE_INVENTORY_SCHEMA = "headrush.file-inventory.v1"

#: Reserved prefix. The applier refuses any rig whose name lacks it, so the blast
#: radius on hand-made rigs is zero.
GENERATED_PREFIX = "#FW - "

#: Namespace of rigs authored in Rig Studio, which drives this same engine.
STUDIO_PREFIX = "#RS "

#: Every prefix the applier may write to. A rig named otherwise is hand-made
#: and is never touched.
OWNED_PREFIXES: tuple[str, ...] = (GENERATED_PREFIX, STUDIO_PREFIX)


class PlanError(ValueError):
    """The binding document cannot be turned into a valid plan."""


@dataclass(frozen=True)
class Step:
    """One device call, with a human-readable description."""

    kind: str
    path: str
    method: str | None
    payload: dict[str, Any]
    describe: str

    def __str__(self) -> str:
        return self.describe


@dataclass
class Plan:
    """An ordered write plan plus everything found wrong while building it."""

    rig_name: str
    program_change: int | None
    app_version: str
    chain_order: str = "legacy-template"
    placements: list[Placement] = field(default_factory=list)
    steps: list[Step] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    #: Compiled scenes, in assignment order. The applier needs them to check
    #: that each target footswitch is free before writing anything.
    scenes: list[SceneWrite] = field(default_factory=list)
    #: Last verified assignments owned by FretWise, included in the reviewed plan.
    previous_scenes: dict[str, dict[str, object]] = field(default_factory=dict)
    #: Identity advertised by the file inventory used to admit library selections.
    inventory_device: dict[str, str] = field(default_factory=dict)

    @property
    def is_applicable(self) -> bool:
        """Return True when nothing blocks this plan from being applied."""
        return not self.errors

    def render(self) -> str:
        """Render the plan as a report suitable for review before any write."""
        lines = [
            f"Plan pour {self.rig_name!r}",
            f"  firmware cible : {self.app_version}",
            f"  MIDI PROG      : {self.program_change if self.program_change is not None else '—'}",
            f"  blocs          : {len(self.placements)}",
            "",
            "  Chaîne :",
        ]
        for placement in self.placements:
            frozen = self.chain_order == "legacy-template" and placement.is_frozen_head
            marker = "*" if frozen else " "
            lines.append(
                f"   {placement.slot:>2}{marker} CC{placement.bypass_cc:<3} "
                f"{placement.category:<12} {placement.module}"
            )
        if self.scenes:
            lines += ["", "  Scènes au pied :"]
            lines += [f"   - {scene.describe(self.placements)}" for scene in self.scenes]
        lines += ["", f"  Écritures ({len(self.steps)}) :"]
        lines += [f"   {i:>3}. {step}" for i, step in enumerate(self.steps, start=1)]
        if self.warnings:
            lines += ["", "  Avertissements :"] + [f"   - {w}" for w in self.warnings]
        if self.errors:
            lines += ["", "  ERREURS (plan non applicable) :"] + [f"   - {e}" for e in self.errors]
        else:
            lines += ["", "  Plan applicable. saveRig() reste à la charge de l'applicateur."]
        return "\n".join(lines)


def load_binding(path: Path) -> dict[str, Any]:
    """Read a binding document and check its schema id.

    Raises:
        PlanError: The file is not a binding of the expected schema version.
    """
    try:
        payload = decode_binding_json(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, BindingContractError) as exc:
        raise PlanError(f"{path} : JSON invalide : {exc}") from exc
    if not isinstance(payload, dict):
        raise PlanError(f"{path} does not contain a JSON object")
    if payload.get("schemaVersion") not in SUPPORTED_BINDING_SCHEMAS:
        raise PlanError(
            f"{path} is not a binding document of a supported version "
            f"({', '.join(SUPPORTED_BINDING_SCHEMAS)}); "
            f"found {payload.get('schemaVersion')!r}"
        )
    errors = validate_binding_document(payload)
    if errors:
        raise PlanError("\n  - ".join([f"{path} : binding invalide", *errors]))
    result: dict[str, Any] = payload
    return result


def file_inventory_index(document: object, catalog: Catalog) -> tuple[frozenset[tuple[int, str]],
                                                                     list[str]]:
    """Index the files an inventory listed, as ``(fileType, library path)`` pairs.

    The inventory is the only authority on presence: the device answers
    ``FileAccess.ls`` with the same filter number a selector declares, and the
    paths it returns are already relative to the selector root, so no name is
    rebuilt here. A partial inventory is usable — it simply cannot admit a file
    it never listed.

    Returns:
        The pairs, plus the errors that make the inventory unusable.
    """
    if not isinstance(document, dict):
        return frozenset(), ["l'inventaire de fichiers doit être un objet JSON"]
    errors: list[str] = []
    if document.get("schemaVersion") != FILE_INVENTORY_SCHEMA:
        errors.append(f"l'inventaire doit être un document {FILE_INVENTORY_SCHEMA}")
    device = document.get("device")
    # A catalog captured from a unit names it. A catalog shipped with an
    # application (Rig Studio) describes a firmware, not a unit, and carries an
    # empty name: the inventory must still name its unit, and that name is then
    # only matched against the live device at write time (check_inventory_device).
    expected_identity = {
        "app_version": catalog.app_version,
        "device_name": catalog.device_name or None,
        "product": catalog.product,
    }
    if not isinstance(device, dict):
        errors.append("l'inventaire ne contient aucune identité d'appareil")
        device = {}
    for key, expected in expected_identity.items():
        actual = device.get(key)
        if not isinstance(actual, str) or not actual.strip():
            errors.append(f"l'inventaire doit identifier device.{key}")
        elif expected is not None and actual != expected:
            errors.append(
                f"l'inventaire vise device.{key}={actual!r}, le catalogue {expected!r}"
            )
    declared = str(device.get("app_version", ""))
    if declared and declared != catalog.app_version:
        errors.append(
            f"l'inventaire a été relevé sur le firmware {declared}, le catalogue est "
            f"{catalog.app_version} : relever un inventaire de cet appareil avant d'écrire"
        )
    entries = document.get("entries")
    if not isinstance(entries, list):
        return frozenset(), [*errors, "l'inventaire ne contient aucune liste d'entrées"]
    pairs: set[tuple[int, str]] = set()
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("kind") != "file":
            continue
        file_type, name = entry.get("fileType"), entry.get("path")
        if isinstance(file_type, int) and not isinstance(file_type, bool) and isinstance(name, str):
            pairs.add((file_type, name))
    if not pairs:
        errors.append("l'inventaire ne liste aucun fichier")
    return frozenset(pairs), errors


def _file_steps(
    block: BlockSchema,
    placement: Placement,
    wanted: dict[str, Any],
    index: frozenset[tuple[int, str]] | None,
) -> tuple[list[Step], list[str]]:
    """Return one write step per library selection, plus what makes it impossible."""
    steps: list[Step] = []
    errors: list[str] = []
    for key, selected in wanted.items():
        param = block.param(key)
        if param is None:
            errors.append(
                f"{block.name} n'a pas de paramètre {key!r}{_did_you_mean(block, key)}"
            )
            continue
        if not param.is_file:
            errors.append(
                f"{block.name}.{key} n'est pas un sélecteur de fichier : "
                "si ce paramètre en est un, régénérer le catalogue depuis l'appareil "
                "(device_catalog_dump) pour en lire fileType et startPath"
            )
            continue
        try:
            path = file_value(param, selected)
        except ParamError as exc:
            errors.append(f"{block.name}.{key} : {exc}")
            continue
        if index is None:
            errors.append(
                f"{block.name}.{key} : inventaire de fichiers requis — une sélection "
                "n'est jamais écrite sur la foi de son seul nom"
            )
            continue
        if (param.file_type, path) not in index:
            errors.append(
                f"{block.name}.{key} : {path!r} absent de l'inventaire pour le filtre "
                f"{param.file_type} — fichier inexistant, renommé ou hors des racines relevées"
            )
            continue
        steps.append(
            Step(
                kind="file",
                path=block.path,
                method=None,
                payload={key: path},
                describe=f"slot {placement.slot:>2}  {placement.module} : {key} <- {path}",
            )
        )
    return steps, errors


def _resolve_category(catalog: Catalog, module: str) -> str | None:
    """Return the selector category of a module, tolerating the ``X 2`` twin form."""
    base = module[:-2] if module.endswith(" 2") else module
    for category, names in catalog.category_blocks.items():
        if base in names:
            return category
    return None


def build_plan(
    binding: dict[str, Any],
    catalog: Catalog,
    *,
    file_inventory: dict[str, Any] | None = None,
    previous_scenes: dict[str, dict[str, object]] | None = None,
) -> Plan:
    """Turn a binding document into a validated write plan.

    Args:
        binding: Parsed binding document; see
            :data:`~fretwise.devices.headrush_core.binding_contract.SUPPORTED_BINDING_SCHEMAS`.
        catalog: Catalog generated from the target device.
        file_inventory: ``headrush.file-inventory.v1`` document listing the NAM,
            clone and IR files present on that device. Required as soon as a
            block selects a file, and unused otherwise.
        previous_scenes: Previously verified, persisted FretWise assignments.
            An occupied assignment is never adopted without this baseline.

    Returns:
        A :class:`Plan`; inspect ``errors`` before applying it.
    """
    errors = validate_binding_document(binding)
    if errors:
        return Plan(
            rig_name="", program_change=None, app_version=catalog.app_version, errors=errors,
        )
    rig = binding.get("rig") or {}
    name = str(rig.get("name", ""))
    declared = str((binding.get("device") or {}).get("appVersion", ""))
    plan = Plan(
        rig_name=name,
        program_change=rig.get("programChange"),
        app_version=catalog.app_version,
        previous_scenes=deepcopy(previous_scenes or {}),
    )
    plan.errors.extend(validate_scene_manifest(plan.previous_scenes))

    if not name.startswith(OWNED_PREFIXES):
        plan.errors.append(
            f"le nom du rig doit commencer par {GENERATED_PREFIX!r} — "
            "garde-fou contre l'écrasement d'un rig fait main"
        )
    if declared and declared != catalog.app_version:
        plan.errors.append(
            f"le binding vise le firmware {declared}, le catalogue est {catalog.app_version} : "
            "vérifier la correspondance du binding avec ce catalogue avant compilation ; "
            "une différence de firmware ne suffit pas à imposer sa régénération"
        )

    entries = binding.get("blocks") or []
    resolved: list[tuple[str, str]] = []
    for entry in entries:
        module = str(entry.get("module", ""))
        if catalog.block(module) is None:
            plan.errors.append(f"bloc inconnu du catalogue : {module!r}")
            continue
        if catalog.module_type_id(module) is None:
            plan.errors.append(f"{module!r} n'est pas un ModuleType plaçable")
            continue
        category = _resolve_category(catalog, module)
        if category is None:
            plan.warnings.append(f"{module!r} : catégorie inconnue, placé dans la queue libre")
            category = "?"
        resolved.append((module, category))

    if plan.errors:
        return plan

    listed_order = binding.get("schemaVersion") == STUDIO_BINDING_SCHEMA_VERSION
    if listed_order:
        plan.chain_order = "as-listed"
    try:
        plan.placements = assign_listed_slots(resolved) if listed_order else assign_slots(resolved)
    except Exception as exc:  # ChainError and anything assign_slots raises
        plan.errors.append(str(exc))
        return plan

    plan.errors.extend(check_relocation(plan.placements))
    for problem in ([] if listed_order else validate_order(plan.placements)):
        (plan.warnings if problem.startswith("note:") else plan.errors).append(problem)

    if listed_order:
        plan.steps.append(
            Step(
                kind="routing",
                path="/Evil/Engine/Patch/Chain",
                method=None,
                payload={"Routing": 0},
                describe="Routage série (S), ordre exact de la chaîne affichée",
            )
        )

    for zero_based, module in placement_calls(plan.placements):
        plan.steps.append(
            Step(
                kind="method",
                path="/Evil/Engine/Patch/Chain",
                method="setModuleTypeInternal",
                payload={"arguments": [zero_based, catalog.module_type_id(module)]},
                describe=f"slot {zero_based + 1:>2} <- {module}"
                f"  (argument 0-indexé : {zero_based})",
            )
        )

    params_by_module = {
        str(e.get("module", "")): (e.get("params") or {}) for e in entries
    }
    files_by_module = {
        str(e.get("module", "")): (e.get("files") or {}) for e in entries
    }
    index: frozenset[tuple[int, str]] | None = None
    if any(files_by_module.values()):
        if file_inventory is None:
            plan.errors.append(
                "des blocs sélectionnent des fichiers : fournir l'inventaire "
                f"{FILE_INVENTORY_SCHEMA} de cet appareil"
            )
        else:
            index, inventory_errors = file_inventory_index(file_inventory, catalog)
            plan.errors.extend(inventory_errors)
            if inventory_errors:
                index = None
            else:
                plan.inventory_device = {
                    key: str(file_inventory["device"][key])
                    for key in ("app_version", "device_name", "product")
                }
    for placement in plan.placements:
        block = catalog.block(placement.module)
        if block is None:
            continue
        # The file comes first: the device loads it, clears ``FileMissing``, and
        # only then are the block's own knobs meaningful to write.
        selections = files_by_module.get(placement.module) or {}
        if selections:
            file_steps, file_errors = _file_steps(block, placement, selections, index)
            plan.steps.extend(file_steps)
            plan.errors.extend(file_errors)
        wanted = params_by_module.get(placement.module) or {}
        if not wanted:
            continue
        overlap = sorted(set(selections) & set(wanted))
        if overlap:
            plan.errors.append(
                f"{block.name} : {', '.join(overlap)} déclaré dans files et params ; "
                "un sélecteur de fichier n'est pas un paramètre"
            )
        body, notes, errors = _param_body(block, wanted)
        plan.warnings.extend(notes)
        plan.errors.extend(errors)
        if body:
            plan.steps.append(
                Step(
                    kind="put",
                    path=f"/Evil/Engine/Patch/{block.name}",
                    method=None,
                    payload=body,
                    describe=f"slot {placement.slot:>2}  {placement.module} : "
                    + ", ".join(f"{k}={v}" for k, v in notes_to_pairs(block, wanted)),
                )
            )

    if plan.program_change is not None:
        plan.steps.append(
            Step(
                kind="put",
                path="/Evil/API/Rigs",
                method=None,
                payload={"loadedProgMIDICC": int(plan.program_change)},
                describe=f"MIDI PROG <- {plan.program_change} "
                f"(affiché {int(plan.program_change) + 1} sur l'écran)",
            )
        )

    # Scenes come last: they address blocks by their slot, so the chain must be
    # laid out and settled before a footswitch can point at one.
    wanted_scenes = binding.get("scenes") or []
    if wanted_scenes:
        # Omitted parameters preserve the loaded rig's state, so catalog defaults
        # cannot establish the initial sound. Require explicit On values instead.
        initial_states = {
            module: params["On"]
            for module, params in params_by_module.items()
            if isinstance(params.get("On"), bool)
        }
        writes, scene_errors, scene_warnings = compile_scenes(
            wanted_scenes, plan.placements, initial_states=initial_states
        )
        plan.errors.extend(scene_errors)
        plan.warnings.extend(scene_warnings)
        plan.scenes = writes
        for scene in writes:
            plan.steps.append(
                Step(
                    kind="scene",
                    path=FOOTSWITCH_PATH,
                    method=None,
                    payload=scene.properties,
                    describe=scene.describe(plan.placements),
                )
            )
    if not validate_scene_manifest(plan.previous_scenes):
        retained = {str(scene.index) for scene in plan.scenes}
        for assignment_index in sorted(set(plan.previous_scenes) - retained, key=int):
            plan.steps.append(
                Step(
                    kind="scene_reset",
                    path=FOOTSWITCH_PATH,
                    method=None,
                    payload=reset_scene_properties(int(assignment_index)),
                    describe="retirer l'ancienne scène FretWise de l'assignation "
                    + assignment_index,
                )
            )
    return plan


def notes_to_pairs(block: BlockSchema, wanted: dict[str, Any]) -> list[tuple[str, str]]:
    """Return ``(name, formatted value)`` pairs for a block's requested parameters."""
    pairs: list[tuple[str, str]] = []
    for key, value in wanted.items():
        param = block.param(key)
        if param is None:
            continue
        if isinstance(value, (int, float)) and not isinstance(value, bool) and not param.options:
            pairs.append((key, format_display(param, float(value))))
        else:
            pairs.append((key, str(value)))
    return pairs


def _param_body(
    block: BlockSchema, wanted: dict[str, Any]
) -> tuple[dict[str, Any], list[str], list[str]]:
    """Convert requested display values into a PUT body, collecting problems."""
    body: dict[str, Any] = {}
    notes: list[str] = []
    errors: list[str] = []
    for key, value in wanted.items():
        param = block.param(key)
        if param is None:
            errors.append(f"{block.name} n'a pas de paramètre {key!r}{_did_you_mean(block, key)}")
            continue
        if param.is_file:
            errors.append(
                f"{block.name}.{key} : un sélecteur de fichier doit être déclaré dans files, "
                "jamais dans params"
            )
            continue
        try:
            body[key] = device_value(param, value)
        except ParamError as exc:
            errors.append(f"{block.name}.{key} : {exc}")
    return body, notes, errors


def _did_you_mean(block: BlockSchema, key: str) -> str:
    """Suggest the closest real parameter name.

    An LLM that writes `Middle` for `Mid`, or `Level` for `OutGain`, has the right
    intent and the wrong vocabulary. Naming the nearest match turns a refusal into
    something the user can paste straight back into their model.
    """
    import difflib

    names = [p.name for p in block.params if not p.read_only]
    close = difflib.get_close_matches(key, names, n=2, cutoff=0.6)
    if not close:
        musical = [n for n in names if not n.startswith(("Slt", "Pre", "Post"))][:6]
        return f" — disponibles : {', '.join(musical)}…" if musical else ""
    return f" — vouliez-vous dire {' ou '.join(repr(c) for c in close)} ?"
