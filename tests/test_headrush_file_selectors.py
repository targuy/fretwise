"""NAM, clone and IR library selections, from the catalog down to the write.

The paths and property names here are the ones observed on firmware
5.2.0.2a405ee: ``x-options.fileType`` 9 addresses NAM captures and 2 impulse
responses, the same filter ``FileAccess.ls`` takes, and the device clears
``FileMissing`` once it has loaded the file.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from fretwise.devices.headrush_core.binding_contract import (
    BINDING_SCHEMA_VERSION,
    validate_binding_document,
)
from fretwise.devices.headrush_core.catalog import (
    Catalog,
    load_catalog,
    parse_blocks,
    write_catalog,
)
from fretwise.devices.headrush_core.compatibility import catalog_compatibility_errors
from fretwise.devices.headrush_core.params import (
    MAX_FILE_PATH,
    ParamError,
    device_value,
    file_value,
)
from fretwise.devices.headrush_core.plan import PlanError, build_plan, load_binding
from fretwise.devices.headrush_core.prompt import PromptError, build_rig_prompt, parse_rig_response
from fretwise.devices.headrush_core.prompt_catalog import (
    MAX_PROMPT_FILES,
    file_selectors,
    library_section,
    writable_params,
)
from fretwise.devices.headrush_core.pusher import (
    WRITE_ENV_VAR,
    FileNotLoaded,
    apply_plan,
    missing_property,
    plan_token,
)

_NAM_PATH = "Neural Amp Modeler/User/FenderTwinClean.nam"
_IR_PATH = "Impulse Responses/User/FenderTwin212.wav"

_MODULE_TYPES = ["Empty Slot", "Amp", "Cab", "IR", "Neural Amp Modeler"]

_PATCH: dict[str, Any] = {
    "/Evil/Engine/Patch/Amp": {
        "meta": {
            "properties": {
                "GainA": {
                    "type": "number", "minimum": 0.0, "maximum": 100.0,
                    "x-options": {"default": 0.5, "format": "%.0f %%", "grid": 1.0},
                },
                "On": {"type": "boolean", "x-options": {"default": True}},
                "PresetName": {"type": "string"},
            }
        },
        "value": {"GainA": 0.5, "On": True, "PresetName": "No Preset"},
    },
    "/Evil/Engine/Patch/Neural_Amp_Modeler": {
        "meta": {
            "properties": {
                "LoadedClone": {
                    "type": "string",
                    "x-options": {"fileType": 9, "startPath": "Neural Amp Modeler"},
                },
                "LoadedClone2": {
                    "type": "string",
                    "x-options": {"fileType": 9, "startPath": "Neural Amp Modeler"},
                },
                "FileMissing": {"type": "string", "x-options": {"default": "No Files"}},
                "FileMissing2": {"type": "string", "x-options": {"default": "No Files"}},
                "Input": {
                    "type": "number", "minimum": -20.0, "maximum": 20.0,
                    "x-options": {"default": 0.5, "format": "% .1f dB", "grid": 0.1},
                },
                "On": {"type": "boolean", "x-options": {"default": True}},
            }
        },
        "value": {
            "LoadedClone": "", "LoadedClone2": "", "FileMissing": "No Files",
            "FileMissing2": "No Files", "Input": 0.5, "On": True,
        },
    },
    "/Evil/Engine/Patch/IR": {
        "meta": {
            "properties": {
                "IR": {
                    "type": "string",
                    "x-options": {"fileType": 2, "startPath": "Impulse Responses"},
                },
                "FileMissing": {"type": "string", "x-options": {"default": ""}},
                "Gain": {
                    "type": "number", "minimum": -48.0, "maximum": 18.0,
                    "x-options": {"default": 0.72, "format": "%.1f dB", "grid": 0.1},
                },
                "On": {"type": "boolean", "x-options": {"default": True}},
            }
        },
        "value": {"IR": "", "FileMissing": "", "Gain": 0.72, "On": True},
    },
}


def _catalog() -> Catalog:
    return Catalog(
        schema_version="fretwise.device.catalog.headrush-core.v1",
        app_version="5.2.0.2a405ee",
        device_name="HeadRush Core_3570",
        product="HV01",
        module_types=tuple(_MODULE_TYPES),
        categories=("Amp", "Cab", "Clone"),
        blocks=parse_blocks(_PATCH),
        category_blocks={
            "Amp": ("Amp",), "Cab": ("IR",), "Clone": ("Neural Amp Modeler",),
        },
    )


def _inventory(*entries: tuple[int, str], app_version: str = "5.2.0.2a405ee") -> dict[str, Any]:
    return {
        "schemaVersion": "headrush.file-inventory.v1",
        "status": "complete",
        "capturedAt": "2026-10-15T18:00:00+00:00",
        "device": {
            "app_version": app_version,
            "device_name": "HeadRush Core_3570",
            "product": "HV01",
        },
        "entries": [
            {"rootId": "x", "path": path, "name": path.rsplit("/", 1)[-1], "kind": "file",
             "fileType": file_type}
            for file_type, path in entries
        ],
    }


_FULL_INVENTORY = _inventory((9, _NAM_PATH), (2, _IR_PATH))


def _binding(**blocks: dict[str, Any]) -> dict[str, Any]:
    return {
        "schemaVersion": BINDING_SCHEMA_VERSION,
        "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
        "rig": {"name": "#FW - test", "programChange": None},
        "blocks": [{"module": module, **spec} for module, spec in blocks.items()],
    }


class WriteTransport:
    """Fake device that loads a file after a declared number of reads."""

    def __init__(self, *, loads_after: int | None = 1, rig_volume: float = 0.8) -> None:
        self.writes: list[tuple[str, dict[str, Any]]] = []
        self.calls: list[tuple[str, str, list[Any]]] = []
        self.reads = 0
        self._pending: dict[tuple[str, str], int] = {}
        self._loads_after = loads_after
        self._values: dict[str, dict[str, Any]] = {
            "/Evil/API/Rigs": {
                "product": "HV01", "loadedID": "guid", "loadedName": "#FW - test",
                "loadedProgMIDICC": -1, "availableProgMIDICC": list(range(128)),
            },
            "/Evil/API/Blocks": {"ModuleTypes": list(_MODULE_TYPES)},
            "/Evil/Gui": {
                "DeviceName": "HeadRush Core_3570", "AppVersion": "5.2.0.2a405ee",
            },
            "/Evil/API/RigSaveDialog": {"displayDialog": False},
            "/Evil/Engine/Patch/Chain": {
                "ModuleType1": 4, "ModuleType2": 3,
                **{f"ModuleType{n}": 0 for n in (1, *range(3, 15))},
            },
            "/Evil/Engine/Patch/Output": {"RigVolume": rig_volume},
            "/Evil/Engine/CPUMeter": {"CPUTimeSmoothed": 0.3},
        }
        self._values["/Evil/Engine/Patch/Chain"]["ModuleType1"] = 4
        for path, node in _PATCH.items():
            self._values[path] = dict(node["value"])

    def subtree(self, path: str) -> dict[str, Any]:
        return {k: v for k, v in _PATCH.items() if k.startswith(path)}

    def meta(self, path: str) -> dict[str, Any]:
        return dict((_PATCH.get(path) or {}).get("meta") or {})

    def properties(self, path: str) -> dict[str, Any]:
        self.reads += 1
        values = dict(self._values.get(path, {}))
        for (object_path, selector), remaining in list(self._pending.items()):
            if object_path != path or self._loads_after is None:
                continue
            if remaining <= 0:
                values[missing_property(selector)] = ""
                self._values[path][missing_property(selector)] = ""
            else:
                self._pending[(object_path, selector)] = remaining - 1
        return values

    def query(self, path: str, method: str, arguments: list[Any]) -> Any:
        self.calls.append((path, method, arguments))
        return None

    def set_properties(self, path: str, values: dict[str, Any]) -> None:
        self.writes.append((path, dict(values)))
        self._values.setdefault(path, {}).update(values)
        for selector in values:
            if selector in {"LoadedClone", "LoadedClone2", "IR", "IR2"}:
                self._pending[(path, selector)] = self._loads_after or 0
                self._values[path][missing_property(selector)] = "No Files"

    def invoke(self, path: str, method: str, arguments: list[Any]) -> Any:
        self.calls.append((path, method, arguments))
        if method == "setModuleTypeInternal":
            slot, type_id = arguments
            self._values["/Evil/Engine/Patch/Chain"][f"ModuleType{int(slot) + 1}"] = type_id
        return True


@pytest.fixture
def writable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(WRITE_ENV_VAR, "1")


# --- catalog ----------------------------------------------------------------


def test_parse_blocks_reads_the_file_filter_and_root_of_a_selector() -> None:
    block = _catalog().block("Neural Amp Modeler")
    assert block is not None

    selector = block.param("LoadedClone")

    assert selector is not None
    assert selector.file_type == 9
    assert selector.start_path == "Neural Amp Modeler"
    assert selector.is_file is True


def test_a_string_parameter_without_a_filter_is_not_a_selector() -> None:
    block = _catalog().block("Amp")
    assert block is not None

    plain = block.param("PresetName")

    assert plain is not None and plain.type == "string"
    assert plain.is_file is False


def test_catalog_round_trip_keeps_the_selector_metadata(tmp_path: Path) -> None:
    path = write_catalog(_catalog(), tmp_path / "catalog.json")

    reloaded = load_catalog(path)

    block = reloaded.block("IR")
    assert block is not None
    selector = block.param("IR")
    assert selector is not None and selector.is_file
    assert (selector.file_type, selector.start_path) == (2, "Impulse Responses")


def test_selectors_are_offered_apart_from_writable_parameters() -> None:
    block = _catalog().block("Neural Amp Modeler")
    assert block is not None

    assert [p.name for p in file_selectors(block)] == ["LoadedClone", "LoadedClone2"]
    assert "LoadedClone" not in {p.name for p in writable_params(block)}
    assert "Input" in {p.name for p in writable_params(block)}


# --- value contract ---------------------------------------------------------


def _selector(module: str, name: str) -> Any:
    block = _catalog().block(module)
    assert block is not None
    param = block.param(name)
    assert param is not None
    return param


def test_device_value_passes_a_library_path_through_unchanged() -> None:
    param = _selector("Neural Amp Modeler", "LoadedClone")

    assert device_value(param, _NAM_PATH) == _NAM_PATH


@pytest.mark.parametrize(
    "value",
    [
        "Impulse Responses/User/x.wav",          # another selector's root
        "Neural Amp Modeler",                    # the root itself, no file
        "Neural Amp Modeler/../etc/passwd",
        "Neural Amp Modeler//x.nam",
        "Neural Amp Modeler\\User\\x.nam",
        "Neural Amp Modeler/User/x.nam?a=1",
        "Neural Amp Modeler/User/x%2enam",
        " Neural Amp Modeler/User/x.nam",
        "Neural Amp Modeler/User/x\nnam",
        "",
        "   ",
    ],
)
def test_device_value_refuses_a_path_outside_the_selector_contract(value: str) -> None:
    param = _selector("Neural Amp Modeler", "LoadedClone")

    with pytest.raises(ParamError):
        device_value(param, value)


def test_device_value_refuses_an_overlong_path() -> None:
    param = _selector("Neural Amp Modeler", "LoadedClone")
    long_path = "Neural Amp Modeler/User/" + "a" * MAX_FILE_PATH

    with pytest.raises(ParamError, match="longer than"):
        device_value(param, long_path)


@pytest.mark.parametrize("value", [9, True, None, 1.5])
def test_device_value_refuses_a_non_text_selection(value: object) -> None:
    param = _selector("IR", "IR")

    with pytest.raises(ParamError, match="expects a library path"):
        device_value(param, value)


def test_device_value_still_refuses_a_string_for_a_numeric_parameter() -> None:
    param = _selector("Neural Amp Modeler", "Input")

    with pytest.raises(ParamError, match="expects a number"):
        device_value(param, _NAM_PATH)


def test_file_value_refuses_a_parameter_that_is_not_a_selector() -> None:
    param = _selector("Amp", "PresetName")

    with pytest.raises(ParamError, match="not a file selector"):
        file_value(param, "whatever")


# --- binding contract -------------------------------------------------------


def test_binding_v2_accepts_a_block_that_selects_a_file() -> None:
    document = _binding(**{"Neural Amp Modeler": {"files": {"LoadedClone": _NAM_PATH}}})

    assert validate_binding_document(document) == []


def test_binding_v1_refuses_files_rather_than_dropping_them() -> None:
    document = _binding(**{"Neural Amp Modeler": {"files": {"LoadedClone": _NAM_PATH}}})
    document["schemaVersion"] = "fretwise.device.binding.v1"

    errors = validate_binding_document(document)

    assert errors == [
        "blocks[0].files : champ non pris en charge par fretwise.device.binding.v1 ; "
        "aucune opération ne peut être compilée pour ce champ"
    ]


def test_binding_v1_without_files_stays_valid() -> None:
    document = _binding(Amp={"params": {"GainA": 60}})
    document["schemaVersion"] = "fretwise.device.binding.v1"

    assert validate_binding_document(document) == []


@pytest.mark.parametrize(
    "files",
    [
        [],
        {},
        {"LoadedClone": ""},
        {"LoadedClone": 9},
        {"": _NAM_PATH},
        {"A": _NAM_PATH, "B": _NAM_PATH, "C": _NAM_PATH},
    ],
)
def test_binding_refuses_a_malformed_selector_map(files: object) -> None:
    document = _binding(**{"Neural Amp Modeler": {"files": files}})

    assert validate_binding_document(document) != []


def test_binding_names_every_supported_version_when_refusing_another() -> None:
    document = _binding(Amp={})
    document["schemaVersion"] = "fretwise.device.binding.v9"

    errors = validate_binding_document(document)

    assert errors == [
        "schemaVersion doit être l'une de 'fretwise.device.binding.v2', "
        "'fretwise.device.binding.v1', 'rigstudio.headrush.binding.v1'"
    ]


def test_load_binding_still_reads_a_v1_document(tmp_path: Path) -> None:
    document = _binding(Amp={"params": {"GainA": 60}})
    document["schemaVersion"] = "fretwise.device.binding.v1"
    path = tmp_path / "v1.json"
    path.write_text(json.dumps(document), encoding="utf-8")

    assert load_binding(path)["schemaVersion"] == "fretwise.device.binding.v1"


def test_load_binding_refuses_an_unknown_version(tmp_path: Path) -> None:
    path = tmp_path / "x.json"
    path.write_text(json.dumps({"schemaVersion": "other.v1"}), encoding="utf-8")

    with pytest.raises(PlanError, match="supported version"):
        load_binding(path)


# --- plan -------------------------------------------------------------------


def test_plan_writes_the_file_before_the_parameters_of_its_block() -> None:
    document = _binding(
        **{
            "Neural Amp Modeler": {
                "files": {"LoadedClone": _NAM_PATH}, "params": {"Input": -2.0},
            }
        }
    )

    plan = build_plan(document, _catalog(), file_inventory=_FULL_INVENTORY)

    assert plan.errors == []
    kinds = [(step.kind, step.path) for step in plan.steps]
    nam = "/Evil/Engine/Patch/Neural_Amp_Modeler"
    assert kinds.index(("file", nam)) < kinds.index(("put", nam))
    file_step = next(step for step in plan.steps if step.kind == "file")
    assert file_step.payload == {"LoadedClone": _NAM_PATH}
    assert _NAM_PATH in file_step.describe


def test_plan_without_an_inventory_refuses_every_selection() -> None:
    document = _binding(**{"IR": {"files": {"IR": _IR_PATH}}})

    plan = build_plan(document, _catalog())

    assert any("inventaire" in error for error in plan.errors)
    assert not any(step.kind == "file" for step in plan.steps)


def test_plan_refuses_a_path_the_inventory_never_listed() -> None:
    document = _binding(**{"IR": {"files": {"IR": "Impulse Responses/User/absent.wav"}}})

    plan = build_plan(document, _catalog(), file_inventory=_FULL_INVENTORY)

    assert any("absent de l'inventaire pour le filtre 2" in error for error in plan.errors)


def test_plan_refuses_a_path_listed_under_another_filter() -> None:
    document = _binding(**{"IR": {"files": {"IR": _NAM_PATH}}})
    inventory = _inventory((9, _NAM_PATH))

    plan = build_plan(document, _catalog(), file_inventory=inventory)

    assert plan.errors != []


def test_plan_refuses_an_inventory_from_another_firmware() -> None:
    document = _binding(**{"IR": {"files": {"IR": _IR_PATH}}})
    inventory = _inventory((2, _IR_PATH), app_version="5.1.0.2a63755")

    plan = build_plan(document, _catalog(), file_inventory=inventory)

    assert any("firmware" in error for error in plan.errors)


def test_plan_refuses_an_inventory_of_another_schema() -> None:
    document = _binding(**{"IR": {"files": {"IR": _IR_PATH}}})
    inventory = dict(_FULL_INVENTORY, schemaVersion="other.v1")

    plan = build_plan(document, _catalog(), file_inventory=inventory)

    assert any("headrush.file-inventory.v1" in error for error in plan.errors)


def test_plan_refuses_a_selector_declared_as_a_parameter_too() -> None:
    document = _binding(
        **{
            "Neural Amp Modeler": {
                "files": {"LoadedClone": _NAM_PATH},
                "params": {"LoadedClone": _NAM_PATH},
            }
        }
    )

    plan = build_plan(document, _catalog(), file_inventory=_FULL_INVENTORY)

    assert any("n'est pas un paramètre" in error for error in plan.errors)


def test_plan_refuses_an_unknown_selector_name() -> None:
    document = _binding(**{"IR": {"files": {"IRFile": _IR_PATH}}})

    plan = build_plan(document, _catalog(), file_inventory=_FULL_INVENTORY)

    assert any("n'a pas de paramètre 'IRFile'" in error for error in plan.errors)


def test_plan_tells_how_to_fix_a_catalog_without_selector_metadata() -> None:
    document = _binding(Amp={"files": {"PresetName": "Neural Amp Modeler/User/x.nam"}})

    plan = build_plan(document, _catalog(), file_inventory=_FULL_INVENTORY)

    assert any("device_catalog_dump" in error for error in plan.errors)


def test_plan_without_files_needs_no_inventory() -> None:
    plan = build_plan(_binding(Amp={"params": {"GainA": 60}}), _catalog())

    assert plan.errors == []
    assert not any(step.kind == "file" for step in plan.steps)


# --- compatibility ----------------------------------------------------------


def test_compatibility_check_covers_the_selector_contract() -> None:
    document = _binding(**{"IR": {"files": {"IR": _IR_PATH}}})
    plan = build_plan(document, _catalog(), file_inventory=_FULL_INVENTORY)

    assert catalog_compatibility_errors(WriteTransport(), _catalog(), plan) == []


def test_compatibility_check_refuses_a_selector_whose_root_moved() -> None:
    document = _binding(**{"IR": {"files": {"IR": _IR_PATH}}})
    catalog = _catalog()
    plan = build_plan(document, catalog, file_inventory=_FULL_INVENTORY)

    class Moved(WriteTransport):
        def meta(self, path: str) -> dict[str, Any]:
            meta = json.loads(json.dumps(super().meta(path)))
            if path.endswith("/IR"):
                meta["properties"]["IR"]["x-options"]["startPath"] = "Autre"
            return dict(meta)

    errors = catalog_compatibility_errors(Moved(), catalog, plan)

    assert any("IR.IR" in error for error in errors)


# --- write ------------------------------------------------------------------


def _file_plan(catalog: Catalog) -> Any:
    document = _binding(
        **{
            "Neural Amp Modeler": {
                "files": {"LoadedClone": _NAM_PATH}, "params": {"Input": -2.0},
            },
            "IR": {"files": {"IR": _IR_PATH}, "params": {"Gain": 0.0}},
        }
    )
    return build_plan(document, catalog, file_inventory=_FULL_INVENTORY)


def test_dry_run_lists_the_selection_without_writing_anything() -> None:
    catalog = _catalog()
    transport = WriteTransport()

    report = apply_plan(_file_plan(catalog), catalog, transport, dry_run=True)

    assert transport.writes == [] and transport.calls == []
    assert any(_NAM_PATH in line for line in report.applied)


def test_apply_mutes_the_rig_loads_each_file_then_restores_the_level(writable: None) -> None:
    catalog = _catalog()
    plan = _file_plan(catalog)
    transport = WriteTransport(rig_volume=0.8)

    report = apply_plan(
        plan, catalog, transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0, file_poll_s=0.0,
    )

    volumes = [v for path, v in transport.writes if path == "/Evil/Engine/Patch/Output"]
    assert volumes == [{"RigVolume": 0.0}, {"RigVolume": 0.8}]
    selectors = [v for _, v in transport.writes if "LoadedClone" in v or "IR" in v]
    assert selectors == [{"LoadedClone": _NAM_PATH}, {"IR": _IR_PATH}]
    assert report.mismatches == []
    assert "Neural_Amp_Modeler.LoadedClone" in report.verified
    assert "IR.IR" in report.verified
    assert report.ok


def test_apply_writes_the_selector_before_the_block_parameters(writable: None) -> None:
    catalog = _catalog()
    plan = _file_plan(catalog)
    transport = WriteTransport()

    apply_plan(
        plan, catalog, transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0, file_poll_s=0.0,
    )

    nam = "/Evil/Engine/Patch/Neural_Amp_Modeler"
    written = [(path, tuple(values)) for path, values in transport.writes]
    assert written.index((nam, ("LoadedClone",))) < written.index((nam, ("Input",)))


def test_apply_stops_and_restores_the_level_when_a_file_never_loads(writable: None) -> None:
    catalog = _catalog()
    plan = _file_plan(catalog)
    transport = WriteTransport(loads_after=None, rig_volume=0.8)

    with pytest.raises(FileNotLoaded, match="état du rig incertain"):
        apply_plan(
            plan, catalog, transport, dry_run=False, confirm=True,
            confirm_token=plan_token(plan), settle_s=0.0,
            file_timeout_s=0.05, file_poll_s=0.0,
        )

    assert transport.writes[-1] == ("/Evil/Engine/Patch/Output", {"RigVolume": 0.8})
    assert ("/Evil/API/Rigs", "saveRig", []) not in transport.calls


def test_apply_reports_a_selector_changed_after_its_load_was_confirmed(
    writable: None,
) -> None:
    """Another client editing the rig mid-apply must surface at the readback."""
    catalog = _catalog()
    plan = _file_plan(catalog)

    class Swapped(WriteTransport):
        def __init__(self) -> None:
            super().__init__()
            self.loaded = False

        def properties(self, path: str) -> dict[str, Any]:
            values = super().properties(path)
            if not path.endswith("/IR"):
                return values
            if self.loaded:
                values["IR"] = "Impulse Responses/User/Autre.wav"
            elif values.get("IR") == _IR_PATH and values.get("FileMissing") == "":
                self.loaded = True
            return values

    transport = Swapped()
    report = apply_plan(
        plan, catalog, transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0, file_poll_s=0.0, save=True,
    )

    assert any("IR.IR" in line for line in report.mismatches)
    assert not report.ok and not report.saved


def test_apply_leaves_the_output_untouched_when_no_file_is_selected(writable: None) -> None:
    catalog = _catalog()
    plan = build_plan(_binding(Amp={"params": {"GainA": 60}}), catalog)
    transport = WriteTransport()

    apply_plan(
        plan, catalog, transport, dry_run=False, confirm=True,
        confirm_token=plan_token(plan), settle_s=0.0,
    )

    assert all(path != "/Evil/Engine/Patch/Output" for path, _ in transport.writes)


@pytest.mark.parametrize(
    ("selector", "expected"),
    [
        ("LoadedClone", "FileMissing"),
        ("LoadedClone2", "FileMissing2"),
        ("IR", "FileMissing"),
        ("IR2", "FileMissing2"),
    ],
)
def test_missing_property_pairs_each_channel_with_its_own_flag(
    selector: str, expected: str
) -> None:
    assert missing_property(selector) == expected


# --- prompt -----------------------------------------------------------------


def test_library_section_lists_the_files_of_each_filter_with_its_selectors() -> None:
    text = library_section(_catalog(), _FULL_INVENTORY)

    assert "**Filtre 9**" in text and "**Filtre 2**" in text
    assert "Neural Amp Modeler.LoadedClone" in text
    assert "IR.IR" in text
    assert f"`{_NAM_PATH}`" in text and f"`{_IR_PATH}`" in text
    assert "2026-10-15" in text


def test_library_section_without_an_inventory_forbids_the_files_field() -> None:
    text = library_section(_catalog(), None)

    assert "Ne déclare pas de champ `files`" in text
    assert _NAM_PATH not in text


def test_library_section_drops_the_offer_rather_than_truncating_a_long_inventory() -> None:
    many = _inventory(
        *[(9, f"Neural Amp Modeler/User/c{index}.nam") for index in range(MAX_PROMPT_FILES + 1)]
    )

    text = library_section(_catalog(), many)

    assert "Ne déclare pas de champ `files`" in text
    assert "c500.nam" not in text


def test_library_section_says_so_when_the_catalog_knows_no_selector() -> None:
    catalog = _catalog()
    plain = Catalog(
        schema_version=catalog.schema_version,
        app_version=catalog.app_version,
        device_name=catalog.device_name,
        product=catalog.product,
        module_types=catalog.module_types,
        categories=catalog.categories,
        blocks=tuple(b for b in catalog.blocks if b.name == "Amp"),
        category_blocks={"Amp": ("Amp",)},
    )

    text = library_section(plain, _FULL_INVENTORY)

    assert "Aucun sélecteur de fichier n'est décrit par ce catalogue" in text


def test_rig_prompt_offers_the_library_and_names_the_files_field() -> None:
    text = build_rig_prompt("Muse", "Hysteria", _catalog(), file_inventory=_FULL_INVENTORY)

    assert "### Fichiers de la bibliothèque de l'appareil" in text
    assert f"`{_IR_PATH}`" in text
    assert "se déclarent dans `files`" in text


def test_rig_prompt_without_an_inventory_offers_no_file_at_all() -> None:
    text = build_rig_prompt("Muse", "Hysteria", _catalog())

    assert "Aucun inventaire de fichiers n'accompagne ce prompt" in text
    assert _IR_PATH not in text


def test_ingested_response_may_select_a_file_when_the_inventory_is_supplied() -> None:
    response = json.dumps(
        {
            "schemaVersion": BINDING_SCHEMA_VERSION,
            "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
            "rig": {"name": "#FW - Muse - Hysteria"},
            "blocks": [
                {
                    "module": "Neural Amp Modeler",
                    "why": "FAIT SOURCÉ : à documenter",
                    "files": {"LoadedClone": _NAM_PATH},
                    "params": {"Input": -2.0},
                }
            ],
        }
    )

    binding, warnings = parse_rig_response(
        response, _catalog(), artist="Muse", title="Hysteria",
        file_inventory=_FULL_INVENTORY,
    )

    assert binding["blocks"][0]["files"] == {"LoadedClone": _NAM_PATH}
    assert warnings == [] or all(isinstance(note, str) for note in warnings)


def test_ingested_response_selecting_a_file_without_an_inventory_is_refused() -> None:
    response = json.dumps(
        {
            "schemaVersion": BINDING_SCHEMA_VERSION,
            "device": {"deviceId": "headrush-core", "appVersion": "5.2.0.2a405ee"},
            "rig": {"name": "#FW - Muse - Hysteria"},
            "blocks": [
                {"module": "Neural Amp Modeler", "files": {"LoadedClone": _NAM_PATH}}
            ],
        }
    )

    with pytest.raises(PromptError, match="inventaire"):
        parse_rig_response(response, _catalog(), artist="Muse", title="Hysteria")
