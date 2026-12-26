"""Configuration evidence for compare-and-set updates of FretWise scenes.

An editable rig name is never ownership evidence. Only a persisted manifest of
configuration read after a successful write and reload authorizes later edits.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from copy import deepcopy
from typing import TypeAlias

from fretwise.devices.headrush_core.scenes import CHAIN_SLOTS, MAX_ASSIGNMENTS, derived_properties

SceneManifest: TypeAlias = dict[str, dict[str, object]]


def neutral_assignment(index: int) -> dict[str, object]:
    """Return required neutral configuration, grounded in the archived blank rig."""
    values: dict[str, object] = {
        f"Module{index}": "Unassigned",
        f"Operation{index}": "",
        f"ModeNew{index}": 0,
        f"ModeSkipHold{index}": False,
        f"UserFootSwitchText{index}": "",
        f"SceneNumberOfStates{index}": 1,
    }
    for prefix in ("Scene", "State2Scene"):
        for suffix in ("DoubleSwitch", "ExtAmp", "PathSwitch"):
            values[f"{prefix}{suffix}{index}"] = 0
        values[f"{prefix}MIDIOut{index}"] = ""
        for slot in range(1, CHAIN_SLOTS + 1):
            values[f"{prefix}{index}_{slot}_Mode"] = 0
            values[f"{prefix}{index}Slot{slot}Preset"] = ""
    return values


def assignment_keys(index: int, values: Mapping[str, object]) -> set[str]:
    """Return all properties belonging to one assignment, including unknown ones."""
    pattern = re.compile(rf"(?:(?:State2)?[A-Za-z]+{index}|(?:State2)?Scene{index}(?:_|Slot).+)$")
    return {key for key in values if pattern.fullmatch(key)}


# The device fills an empty block-preset label with its own default and tracks
# which scene is engaged. Both move without anyone configuring anything, so a
# write must not be condemned for them. Documented in docs/headrush_core.md.
EMPTY_PRESET_LABELS = frozenset({"", "No Preset"})
RUNTIME_SCENE_PROPERTIES = frozenset({"LastScene", "LastSceneState"})
_PRESET_PROPERTY = re.compile(r"(?:State2)?Scene\d+Slot\d+Preset")


def device_maintained_change(key: str, before: object, after: object) -> bool:
    """Tell a device-side normalisation from a real configuration change.

    A block-preset label that was already empty may be rewritten to the device
    default and back; a label that held a name must never change silently.
    """
    if key in RUNTIME_SCENE_PROPERTIES:
        return True
    if _PRESET_PROPERTY.fullmatch(key):
        empty = (None, *EMPTY_PRESET_LABELS)
        return before in empty and after in empty
    return False


def observational_properties(index: int) -> frozenset[str]:
    """Return chain/display derivatives and transient runtime observations."""
    return derived_properties(index) | frozenset(
        {
            f"State2MacroColour{index}",
            f"FootSwitchOn{index}",
            f"FootswitchHeld{index}",
            f"FootSwitchTextEditable{index}",
            f"ModuleList{index}",
            f"SceneActive{index}",
            f"SceneState{index}",
        }
        | {f"State2Scene{index}_{slot}_Effect" for slot in range(1, CHAIN_SLOTS + 1)}
    )


def assignment_properties(index: int, observed: Mapping[str, object]) -> dict[str, object]:
    """Copy stable configuration for one assignment, excluding runtime derivatives."""
    return {
        key: deepcopy(observed[key])
        for key in sorted(assignment_keys(index, observed) - observational_properties(index))
    }


def scene_manifest(observed: Mapping[str, object], indices: Iterable[int]) -> SceneManifest:
    """Capture exact stable configuration of assignments proven to be owned."""
    return {str(index): assignment_properties(index, observed) for index in sorted(set(indices))}


def reset_scene_properties(index: int) -> dict[str, object]:
    """Return reviewed writes needed to release a previously owned scene."""
    return {
        f"ModeNew{index}": 0,
        f"UserFootSwitchText{index}": "",
        f"SceneNumberOfStates{index}": 1,
        **{f"Scene{index}_{slot}_Mode": 0 for slot in range(1, CHAIN_SLOTS + 1)},
    }


def safe_assignment_errors(index: int, observed: Mapping[str, object]) -> list[str]:
    """Reject incomplete configuration or actions outside the supported scene subset."""
    problems: list[str] = []
    mutable = set(reset_scene_properties(index))
    for key, neutral in neutral_assignment(index).items():
        if key not in observed:
            problems.append(f"{key} absent : état incomplet")
        elif type(observed[key]) is not type(neutral):
            problems.append(f"{key} = {observed[key]!r} : type natif invalide")
        elif key not in mutable:
            value = observed[key]
            if "Preset" in key and value in ("", "No Preset"):
                continue
            if type(value) is not type(neutral) or value != neutral:
                problems.append(f"{key} = {value!r} : action non prise en charge")
    states = observed.get(f"SceneNumberOfStates{index}")
    if type(states) is not int or states != 1:
        problems.append(f"SceneNumberOfStates{index} : scène à deux états ou état inconnu")
    for key in mutable:
        if key.startswith((f"Scene{index}_", "ModeNew")) and observed.get(key) not in (0, 1, 2):
            problems.append(f"{key} : mode natif invalide")
    unknown = set(assignment_properties(index, observed)) - set(neutral_assignment(index))
    problems.extend(f"{key} : propriété non prise en charge" for key in sorted(unknown))
    return problems


def validate_scene_manifest(manifest: object) -> list[str]:
    """Validate local ownership evidence without inferring ownership from labels."""
    if not isinstance(manifest, dict):
        return ["previous_scenes : objet requis"]
    problems: list[str] = []
    for key, values in manifest.items():
        if not isinstance(key, str) or key not in {str(n) for n in range(1, MAX_ASSIGNMENTS + 1)}:
            problems.append(f"previous_scenes : indice invalide {key!r}")
            continue
        if not isinstance(values, dict) or any(not isinstance(name, str) for name in values):
            problems.append(f"previous_scenes[{key}] : objet de propriétés requis")
            continue
        index = int(key)
        problems.extend(safe_assignment_errors(index, values))
        if values.get(f"ModeNew{index}") != 2:
            problems.append(f"previous_scenes[{key}] : scène FretWise attendue")
        label = values.get(f"UserFootSwitchText{index}")
        if not isinstance(label, str) or not label.strip():
            problems.append(f"previous_scenes[{key}] : libellé absent")
        for slot in range(1, CHAIN_SLOTS + 1):
            value = values.get(f"Scene{index}_{slot}_Mode")
            if type(value) is not int or value not in (0, 1, 2):
                problems.append(f"previous_scenes[{key}] : mode de slot {slot} invalide")
        if assignment_properties(index, values) != values:
            problems.append(f"previous_scenes[{key}] : propriétés étrangères ou dérivées")
    return problems
