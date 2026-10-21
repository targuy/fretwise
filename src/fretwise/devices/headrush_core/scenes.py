"""Compile named scenes into the device's own footswitch properties.

A scene is one footswitch press that puts several blocks into a chosen state, so
a rig holds a verse, a chorus and a solo instead of one sound. The device models
each of its **ten** assignments — two banks of five in Stomp mode, the middle
three in Hybrid (manual v5.2.0 p. 32) — as its own family of properties under
``/Evil/Engine/FootSwitch``:

* ``ModeNew{N}``: ``0`` Latch, ``1`` Hold, ``2`` Scene;
* ``Scene{N}_{slot}_Mode``: ``0`` No Change, ``1`` On, ``2`` Off, per **chain
  slot** 1-14;
* ``UserFootSwitchText{N}``: the label the player reads on the footswitch.

The mode values are not guessed: two independent writes corroborate them — the
``FW QA OFF``/``FW QA ON`` pair of 14 October (``Scene1_3_Mode=2`` turned Amp off,
``Scene2_3_Mode=1`` turned it on) and the SCENE 6 recall of 19 October, whose four
targets behaved exactly as their modes said. See ``docs/headrush_http_api.md``.

Three properties are **derived by the device** and must never be written here:
``FootSwitchText{N}`` (which the device copies from ``UserFootSwitchText{N}``),
``FootSwitchColour{N}`` (which it moves from ``-1`` to a real colour) and
``Scene{N}_{slot}_Effect`` (which mirrors the chain). Demanding that a read-back
match them exactly is what made the 14 October trial report failure on a write
that had in fact succeeded.

What this module deliberately does **not** compile, because nothing proves it
yet: a second state on one assignment (``createNewSceneState``), a per-scene
block preset (``Scene{N}Slot{M}Preset``), the Doubling and Path switches, the
per-scene MIDI Out command, and the scene colour.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from fretwise.devices.headrush_core.chain import Placement

#: Object holding every footswitch assignment and the whole scene model.
FOOTSWITCH_PATH = "/Evil/Engine/FootSwitch"

#: ``ModeNew{N}`` values, from the property's own ``x-options`` labels.
MODE_LATCH, MODE_HOLD, MODE_SCENE = 0, 1, 2

#: ``Scene{N}_{slot}_Mode`` values.
MODE_NO_CHANGE, MODE_ON, MODE_OFF = 0, 1, 2

#: Physical footswitches per bank in Stomp mode, and assignments in all.
ASSIGNMENTS_PER_BANK = 5
MAX_ASSIGNMENTS = 10

#: Chain slots a scene can address.
CHAIN_SLOTS = 14

#: Longest label accepted. The footswitch strip is narrow; the device itself
#: accepts more, so this is a legibility bound, declared rather than silent.
MAX_LABEL = 16

#: External MIDI CC that recalls assignment 1, so scene N answers to ``20 + N``
#: (manual v5.2.0 pp. 71-72, "Scene 1" = CC#21).
SCENE_CC_BASE = 20


class SceneError(ValueError):
    """A scene cannot be compiled into unambiguous device properties."""


@dataclass(frozen=True)
class SceneWrite:
    """One compiled scene, ready to become a single PUT."""

    index: int
    label: str
    #: chain slot -> ``MODE_ON`` / ``MODE_OFF``. Unlisted slots stay No Change.
    targets: dict[int, int]

    @property
    def bank(self) -> str:
        """Return the proposed Stomp bank, whose physical mapping is unqualified."""
        return "A" if self.index <= ASSIGNMENTS_PER_BANK else "B"

    @property
    def button(self) -> int:
        """Return the proposed Stomp button, not a qualified physical address."""
        return (self.index - 1) % ASSIGNMENTS_PER_BANK + 1

    @property
    def recall_cc(self) -> int:
        """Return the MIDI CC that recalls this scene from an external pedal."""
        return SCENE_CC_BASE + self.index

    @property
    def properties(self) -> dict[str, Any]:
        """Return the complete PUT body for this assignment.

        Every one of the fourteen slot modes is written, including the zeroes:
        an explicit No Change is what makes a re-push idempotent and the
        read-back exact, instead of relying on whatever the slot held before.
        """
        body: dict[str, Any] = {
            f"ModeNew{self.index}": MODE_SCENE,
            f"UserFootSwitchText{self.index}": self.label,
        }
        for slot in range(1, CHAIN_SLOTS + 1):
            body[f"Scene{self.index}_{slot}_Mode"] = self.targets.get(slot, MODE_NO_CHANGE)
        return body

    def describe(self, placements: list[Placement]) -> str:
        """Render the scene the way a musician reads it, by module name."""
        by_slot = {placement.slot: placement.module for placement in placements}
        named = sorted(self.targets.items())
        on = [by_slot.get(slot, f"slot {slot}") for slot, m in named if m == MODE_ON]
        off = [by_slot.get(slot, f"slot {slot}") for slot, m in named if m == MODE_OFF]
        parts = []
        if on:
            parts.append("ON " + ", ".join(on))
        if off:
            parts.append("OFF " + ", ".join(off))
        return (
            f"scène {self.index} (CC{self.recall_cc}; hypothèse Stomp : "
            f"banque {self.bank}, bouton {self.button}, accès physique non qualifié) "
            f"{self.label!r} : {' · '.join(parts) or 'aucun changement'}"
        )


def derived_properties(index: int) -> frozenset[str]:
    """Return the properties the device maintains itself for one assignment.

    These are read back and reported, never written and never required to match
    an expectation computed before the write.
    """
    return frozenset(
        {f"FootSwitchText{index}", f"FootSwitchColour{index}", f"MacroColour{index}"}
        | {f"Scene{index}_{slot}_Effect" for slot in range(1, CHAIN_SLOTS + 1)}
    )


def unused_assignment_errors(index: int, observed: dict[str, Any]) -> list[str]:
    """Return why assignment ``index`` is not free to receive a scene.

    A rig made by hand may already use a footswitch. Overwriting it silently
    would destroy work the device cannot roll back, so an assignment is only
    written when it is **unused**: Latch mode, no module, no label, every slot
    mode at No Change, a single state, and an empty second state.
    """
    problems: list[str] = []
    mode = observed.get(f"ModeNew{index}")
    if mode != MODE_LATCH:
        problems.append(f"ModeNew{index} = {mode!r} : l'assignation est déjà utilisée")
    module = observed.get(f"Module{index}")
    if module not in ("Unassigned", "", None):
        problems.append(f"Module{index} = {module!r} : un bloc y est déjà assigné")
    label = observed.get(f"UserFootSwitchText{index}")
    if label not in ("", None):
        problems.append(f"UserFootSwitchText{index} = {label!r} : un libellé est déjà posé")
    states = observed.get(f"SceneNumberOfStates{index}")
    if states not in (1, None):
        problems.append(
            f"SceneNumberOfStates{index} = {states!r} : une scène à deux états existe, "
            "et FretWise ne sait pas en écrire le second"
        )
    for slot in range(1, CHAIN_SLOTS + 1):
        for prefix in ("Scene", "State2Scene"):
            key = f"{prefix}{index}_{slot}_Mode"
            value = observed.get(key)
            if value not in (MODE_NO_CHANGE, None):
                problems.append(f"{key} = {value!r} : une scène y est déjà programmée")
    return problems


def _names(value: object, path: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise SceneError(f"{path} doit être une liste de noms de modules")
    return [item.strip() for item in value]


def compile_scenes(
    scenes: list[dict[str, Any]],
    placements: list[Placement],
    *,
    initial_states: Mapping[str, bool] | None = None,
) -> tuple[list[SceneWrite], list[str], list[str]]:
    """Turn the binding's named scenes into writes against this rig's own chain.

    Scenes name **modules**, never slots: the layout is FretWise's decision, so a
    sheet that named a slot would break the moment the chain changed. Every
    scene must explicitly cover the union of bypass controls owned by scenes;
    otherwise a return could preserve a previous scene's unintended state.
    Modules outside that union remain under the device's No Change policy.

    Args:
        scenes: The binding's ``scenes`` entries, already shape-checked.
        placements: The laid-out chain, giving each module its slot.
        initial_states: Explicit block ``params.On`` values supplied by the
            planner. The first scene must match them for every owned control.
            ``None`` allows isolated compiler tests without an initial rig.

    Returns:
        ``(writes, errors, warnings)``. Errors make the plan inapplicable;
        warnings name a cost the musician should see, never a silent repair.
    """
    writes: list[SceneWrite] = []
    errors: list[str] = []
    warnings: list[str] = []
    slot_of = {placement.module: placement.slot for placement in placements}

    if len(scenes) > MAX_ASSIGNMENTS:
        errors.append(
            f"{len(scenes)} scènes pour {MAX_ASSIGNMENTS} assignations : "
            "en retirer, ou les répartir sur plusieurs rigs"
        )
        return writes, errors, warnings

    labels: set[str] = set()
    for index, scene in enumerate(scenes, start=1):
        path = f"scenes[{index - 1}]"
        label = str(scene.get("name", "")).strip()
        if not label:
            errors.append(f"{path}.name : nom de scène non vide requis")
            continue
        if len(label) > MAX_LABEL:
            errors.append(
                f"{path}.name : {label!r} dépasse {MAX_LABEL} caractères, illisible "
                "sur la bande de boutons"
            )
            continue
        if label.casefold() in labels:
            errors.append(f"{path}.name : {label!r} déjà utilisé par une autre scène")
            continue
        labels.add(label.casefold())

        try:
            on = _names(scene.get("on"), f"{path}.on")
            off = _names(scene.get("off"), f"{path}.off")
        except SceneError as exc:
            errors.append(str(exc))
            continue

        targets: dict[int, int] = {}
        failed = False
        for modules, mode in ((on, MODE_ON), (off, MODE_OFF)):
            for module in modules:
                slot = slot_of.get(module)
                if slot is None:
                    errors.append(
                        f"{path} : {module!r} n'est pas un bloc de ce rig — une scène ne "
                        "peut agir que sur les blocs de sa propre chaîne"
                    )
                    failed = True
                    continue
                if slot in targets and targets[slot] != mode:
                    errors.append(
                        f"{path} : {module!r} est demandé à la fois actif et inactif"
                    )
                    failed = True
                    continue
                targets[slot] = mode
        if failed:
            continue
        if not targets:
            errors.append(
                f"{path} : une scène sans aucun bloc actif ni inactif ne change rien ; "
                "la retirer ou nommer ce qu'elle doit modifier"
            )
            continue
        writes.append(SceneWrite(index=index, label=label, targets=targets))

    errors.extend(_coverage_errors(writes, placements))
    if writes and initial_states is not None:
        errors.extend(_initial_state_errors(writes[0], placements, initial_states))
    if writes:
        warnings.append(
            "note: accès au pied proposé sous hypothèse Stomp ; correspondance "
            "assignation/banque/bouton non qualifiée, aucune consigne d'appui. "
            "Hybrid ne rend disponibles que les trois boutons centraux ; "
            "le mode global n'est ni vérifié ni modifié"
        )
    spill = [write for write in writes if write.bank != "A"]
    if spill:
        warnings.append(
            f"note: sous hypothèse Stomp, {len(spill)} scène(s) en banque B "
            f"({', '.join(repr(w.label) for w in spill)}) : y accéder demande de "
            "maintenir le bouton 1 pour changer de banque, un geste de plus en jeu"
        )
    return writes, errors, warnings


def _coverage_errors(writes: list[SceneWrite], placements: list[Placement]) -> list[str]:
    """Reject ambiguous omissions without choosing a state for the musician."""
    if len(writes) < 2:
        return []
    driven = {slot for write in writes for slot in write.targets}
    module_of = {placement.slot: placement.module for placement in placements}
    notes: list[str] = []
    for write in writes:
        missing = sorted(driven - set(write.targets))
        if missing:
            names = ", ".join(module_of.get(slot, f"slot {slot}") for slot in missing)
            notes.append(
                f"la scène {write.label!r} ne dit rien de {names}, qu'une autre "
                "scène modifie : déclarer explicitement on ou off dans chaque scène ; "
                "sinon le retour dépend de la scène précédente"
            )
    return notes


def _initial_state_errors(
    first: SceneWrite,
    placements: list[Placement],
    initial_states: Mapping[str, bool],
) -> list[str]:
    """Check the initial rig against its first scene without inventing defaults."""
    module_of = {placement.slot: placement.module for placement in placements}
    errors: list[str] = []
    for slot, target in first.targets.items():
        module = module_of[slot]
        initial = initial_states.get(module)
        if not isinstance(initial, bool):
            errors.append(
                f"{module}.params.On : état initial booléen explicite requis pour "
                f"la première scène {first.label!r} ; aucun état courant n'est supposé"
            )
        elif initial != (target == MODE_ON):
            errors.append(
                f"{module}.params.On = {initial!r} ne correspond pas à la première "
                f"scène {first.label!r} ({'ON' if target == MODE_ON else 'OFF'})"
            )
    return errors
