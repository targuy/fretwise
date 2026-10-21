"""Adversarial file-selector admission tests; no device or network access."""

from copy import deepcopy

import pytest

from fretwise.devices.headrush_core.plan import build_plan
from tests.test_headrush_file_selectors import (
    _FULL_INVENTORY,
    _IR_PATH,
    _NAM_PATH,
    _binding,
    _catalog,
)


@pytest.mark.parametrize("version", ["fretwise.device.binding.v1", "fretwise.device.binding.v2"])
@pytest.mark.parametrize(
    ("module", "selector", "path"),
    [("Neural Amp Modeler", "LoadedClone", _NAM_PATH), ("IR", "IR", _IR_PATH)],
)
@pytest.mark.parametrize("with_inventory", [False, True])
def test_file_selector_in_params_is_refused_before_any_write(
    version: str, module: str, selector: str, path: str, with_inventory: bool
) -> None:
    document = _binding(**{module: {"params": {selector: path}}})
    document["schemaVersion"] = version
    plan = build_plan(
        document, _catalog(), file_inventory=_FULL_INVENTORY if with_inventory else None
    )
    assert not plan.is_applicable
    assert any("jamais dans params" in error for error in plan.errors)
    assert all(selector not in step.payload for step in plan.steps)


@pytest.mark.parametrize("key", ["app_version", "device_name", "product"])
def test_inventory_of_another_device_is_refused(key: str) -> None:
    inventory = deepcopy(_FULL_INVENTORY)
    inventory["device"][key] = "another device"
    plan = build_plan(
        _binding(IR={"files": {"IR": _IR_PATH}}), _catalog(), file_inventory=inventory
    )
    assert not plan.is_applicable
    assert any(f"device.{key}" in error for error in plan.errors)


@pytest.mark.parametrize("key", ["app_version", "device_name", "product"])
def test_inventory_with_incomplete_identity_is_refused(key: str) -> None:
    inventory = deepcopy(_FULL_INVENTORY)
    del inventory["device"][key]
    plan = build_plan(
        _binding(IR={"files": {"IR": _IR_PATH}}), _catalog(), file_inventory=inventory
    )
    assert not plan.is_applicable
    assert any(f"device.{key}" in error for error in plan.errors)
