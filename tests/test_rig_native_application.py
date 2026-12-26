"""Apply an admitted synthetic scene configuration; no Core or provider connection."""

from __future__ import annotations

import json
import socket
from copy import deepcopy
from dataclasses import dataclass, field, replace
from datetime import timedelta
from pathlib import Path
from typing import cast

import pytest

from fretwise.devices.headrush_core.catalog import Catalog, ParamSchema
from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import native_application as module
from fretwise.rig_research import native_preparation as native
from fretwise.rig_research.resources import resources_from_catalog
from tests import test_rig_scene_addressing as addressing
from tests import test_rig_scene_repaired_witness as witness_fixture
from tests.test_rig_scene_qualification import _d, _pin, _seal


def _case(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, neutral: bool = False
) -> dict[str, object]:
    """Generate real fixture audits with Amp3, changing only inputs before any trial starts."""
    original = witness_fixture._repair_plan

    def repair_plan(directory: Path) -> tuple[Path, dict[str, object]]:
        path, plan = original(directory)
        for key in ("baseline", "originalScratch"):
            for descriptor in cast(list[dict[str, object]], plan[key]):
                file = Path(str(descriptor["path"]))
                value = json.loads(file.read_bytes())
                chain = value["snapshot"]["chain"]
                three, six = chain[2], chain[5]
                three["module"], six["module"] = six["module"], three["module"]
                three["moduleType"], six["moduleType"] = six["moduleType"], three["moduleType"]
                raw = value["chainProperties"]
                for prefix in ("ModuleType", "EffectType"):
                    if prefix + "3" in raw:
                        raw[prefix + "3"], raw[prefix + "6"] = raw[prefix + "6"], raw[prefix + "3"]
                fs = value["snapshot"]["footswitch"]
                for index in (1, 2, 7, 8):
                    for pattern in (
                        f"Scene{index}_{{}}_Mode",
                        f"Scene{index}_{{}}_Effect",
                        f"Scene{index}Slot{{}}Preset",
                    ):
                        left, right = pattern.format(3), pattern.format(6)
                        fs[left], fs[right] = fs[right], fs[left]
                descriptor.update(_pin(file, value))
        metadata = _d(_d(plan["metadata"])["footswitch"])
        file = Path(str(metadata["path"]))
        value = json.loads(file.read_bytes())
        value["properties"] = {
            key.replace("_6_Mode", "_3_Mode"): spec for key, spec in value["properties"].items()
        }
        metadata.update(_pin(file, value))
        _d(plan["target"])["slot"] = 3
        operation = _d(cast(list[object], plan["operations"])[1])
        operation["values"] = {
            key.replace("_6_Mode", "_3_Mode"): value
            for key, value in _d(operation["values"]).items()
        }
        _seal(path, plan)
        return path, plan

    monkeypatch.setattr(witness_fixture, "_repair_plan", repair_plan)
    case = addressing._case(tmp_path, monkeypatch)
    _d(cast(list[object], _d(case["intent"])["instances"])[0])["slot"] = 3
    observations = cast(tuple[Path, Path], case["observations"])
    for i, path in enumerate(observations):
        state = json.loads(path.read_bytes())
        date = module._date(_d(state["snapshot"])["capturedAt"])
        _d(state["snapshot"])["capturedAt"] = (date + timedelta(seconds=i)).isoformat()
        if neutral:
            fs = module._fs(state)
            for key in module.FIELDS:
                fs[key] = "" if key.startswith("User") else 0
            for key in module.PUBLICATION:
                fs[key] = "" if "Text" in key else -1
        _pin(path, state)
    case["state"] = json.loads(observations[0].read_bytes())
    return case


def _prepare(case: dict[str, object]) -> dict[str, object]:
    return module.prepare_native_application(
        _d(case["intent"]),
        resources=_d(case["resources"]),
        catalog=case["catalog"],
        observations=case["observations"],  # type: ignore[arg-type]
        addressing_archive=cast(Path, case["archive"]),
    )


def _plan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, neutral: bool = True
) -> tuple[Path, dict[str, object], dict[str, object]]:
    case = _case(tmp_path, monkeypatch, neutral=neutral)
    plan = _prepare(case)
    path = tmp_path / "application-plan.json"
    _seal(path, plan)
    return path, plan, case


@dataclass
class FakeApplication:
    """Independent native payload interpretation and publication delays."""

    journal: Path
    current: dict[str, object]
    mode: str = "fixture"
    reads: int = 0
    calls: list[dict[str, object]] = field(default_factory=list)
    fail_read: int | None = None
    lose_ack: bool = False
    partial: bool = False
    delay: int = 0
    pending: bool = False
    dirty: object = True
    alternate_dirty: bool = False

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        journal = json.loads(self.journal.read_bytes())
        assert journal["reads"] == self.reads and journal["events"][-1]["kind"] == "read_attempt"
        if self.fail_read == self.reads:
            raise TimeoutError("Synthetic read timeout")
        if self.pending and not self.partial:
            if self.delay:
                self.delay -= 1
            else:
                module._fs(self.current).update(
                    FootSwitchText7="FW QA OFF",
                    FootSwitchText8="FW QA ON",
                    FootSwitchColour7=1,
                    FootSwitchColour8=1,
                )
                self.pending = False
        if self.alternate_dirty and self.calls:
            self.current["dirty"] = bool(self.reads % 2)
        result = deepcopy(self.current)
        _d(result["snapshot"])["cpuPercent"] = float(self.reads)
        return result

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        journal = json.loads(self.journal.read_bytes())
        assert journal["puts"] == 1 and journal["pending"] is True
        assert journal["events"][-1]["kind"] == "put_attempt" and not self.calls
        assert path == "/Evil/Engine/FootSwitch" and values == {
            "ModeNew7": 2,
            "ModeNew8": 2,
            "UserFootSwitchText7": "FW QA OFF",
            "UserFootSwitchText8": "FW QA ON",
            "Scene7_3_Mode": 2,
            "Scene8_3_Mode": 1,
        }
        self.calls.append({"path": path, "values": deepcopy(values)})
        for key, value in values.items():
            module._fs(self.current)[key] = value
            if self.partial:
                break
        self.current["dirty"] = self.dirty
        self.pending = True
        if self.lose_ack:
            raise TimeoutError("PUT effected; response lost")


def _fake(path: Path, plan: dict[str, object]) -> FakeApplication:
    return FakeApplication(
        path.parent / "applications" / str(plan["reviewHash"]) / "journal.json",
        deepcopy(module._compile(plan).before),
    )


def _auth(plan: dict[str, object], **overrides: object) -> module.NativeApplicationAuthorization:
    fields: dict[str, object] = {
        "review_hash": plan["reviewHash"],
        "scope": module.SCOPE,
        "put_count": int(plan["operation"] is not None),
        "ram_only_confirmed": True,
        "operator": "Synthetic operator",
    }
    fields.update(overrides)
    return module.NativeApplicationAuthorization(**fields)  # type: ignore[arg-type]


def _apply(
    path: Path,
    plan: dict[str, object],
    fake: module.NativeApplicationTransport,
    **overrides: object,
) -> dict[str, object]:
    args: dict[str, object] = {
        "journal_root": path.parent / "applications",
        "authorization": _auth(plan),
        "transport": fake,
    }
    args.update(overrides)
    return module.apply_native_application(path, **args)  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _offline(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("No real network permitted")

    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(socket, "getaddrinfo", forbidden)


@pytest.mark.parametrize("neutral", [False, True])
def test_complete_noop_or_six_fields_keeps_all_global_qualification_false(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, neutral: bool
) -> None:
    path, plan, case = _plan(tmp_path, monkeypatch, neutral=neutral)
    historical = {
        file: file.read_bytes() for file in (cast(Path, case["h15"]), cast(Path, case["off"]))
    }
    fake = _fake(path, plan)
    result = _apply(path, plan, fake)
    assert result["state"] == ("configuration_simulated" if neutral else "asserted_existing")
    assert result["puts"] == int(neutral) and result["reads"] == (4 if neutral else 2)
    assert result["simulationVerified"] is True and result["applied"] is False
    assert all(
        result[k] is False
        for k in (
            "configurationObserved",
            "nativeReady",
            "hardwareQualified",
            "persistenceQualified",
            "audioQualified",
        )
    )
    assert historical == {file: file.read_bytes() for file in historical}
    assert len(fake.calls) == int(neutral)


@pytest.mark.parametrize(
    "key,value",
    [
        ("put_count", True),
        ("put_count", 0),
        ("scope", "scene_ram_repair"),
        ("ram_only_confirmed", 1),
        ("review_hash", "f" * 64),
    ],
)
def test_exact_new_consent_before_reservation_or_io(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, key: str, value: object
) -> None:
    path, plan, case = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    with pytest.raises(ValueError):
        _apply(path, plan, fake, authorization=_auth(plan, **{key: value}))
    assert fake.reads == 0 and not fake.calls
    assert not (
        cast(tuple[Path, Path], case["observations"])[0].parent / ".native-application.started.json"
    ).exists()


def test_only_one_neutral_column_refused_instead_of_three_field_payload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    for file in cast(tuple[Path, Path], case["observations"]):
        state = json.loads(file.read_bytes())
        module._fs(state).update(
            ModeNew7=2,
            UserFootSwitchText7="FW QA OFF",
            Scene7_3_Mode=2,
            FootSwitchText7="FW QA OFF",
            FootSwitchColour7=1,
        )
        _pin(file, state)
    assert addressing._prepare(case)["status"] == "prepared_offline"
    with pytest.raises(ValueError, match="colonnes entièrement neutres"):
        _prepare(case)


@pytest.mark.parametrize(
    "fault", ["preview", "operations", "expected", "inputs", "budget", "software", "extra"]
)
def test_resealed_plan_must_recompile_identically(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    if fault == "preview":
        _d(plan["preparation"])["coverage"] = []
    elif fault == "operations":
        _d(_d(plan["operation"])["values"])["Module7"] = "Amp"
    elif fault == "expected":
        _d(cast(list[object], plan["expectedStates"])[0])["dialogOpen"] = True
    elif fault == "inputs":
        _d(_d(_d(plan["inputs"])["intent"])["layout"])["buttons"] = [2, 3]
    elif fault == "budget":
        _d(plan["budgets"])["save"] = 1
    elif fault == "software":
        _d(plan["software"])["native_application.py"] = "f" * 64
    else:
        plan["automaticCompensation"] = True
    _seal(path, plan)
    assert module.validate_native_application_plan(plan)


@pytest.mark.parametrize("read", [1, 2, 3, 4])
def test_any_read_failure_stops_without_extra_effect_or_replay(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, read: int
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    fake.fail_read = read
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and fake.reads == read
    assert len(fake.calls) == int(read > 2)
    with pytest.raises(ValueError):
        _apply(path, plan, fake)


@pytest.mark.parametrize("fault", ["ack", "partial", "dirty_alternating"])
def test_lost_or_partial_effect_never_retries_or_becomes_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    fake.lose_ack = fault == "ack"
    fake.partial = fault == "partial"
    fake.alternate_dirty = fault == "dirty_alternating"
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["puts"] == 1 and len(fake.calls) == 1
    assert result["reads"] == (2 if fault == "ack" else 14)


@pytest.mark.parametrize("delay,status", [(10, "configuration_simulated"), (11, "unknown")])
def test_delayed_publication_needs_two_identical_complete_final_states(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, delay: int, status: str
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    fake.delay = delay
    result = _apply(path, plan, fake)
    assert result["state"] == status and result["reads"] == 14 and result["puts"] == 1


@pytest.mark.parametrize("dirty", [False, True, 0, 1])
def test_dirty_is_strict_observation_without_save_inference(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dirty: object
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    fake.dirty = dirty
    result = _apply(path, plan, fake)
    assert result["state"] == ("configuration_simulated" if type(dirty) is bool else "unknown")
    assert result["persistenceQualified"] is False


def test_transient_other_parameter_type_change_stops_immediately(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    read = fake.read_state

    def changed() -> dict[str, object]:
        value = read()
        if fake.reads == 3:
            _d(_d(_d(value["snapshot"])["blocks"])["Amp"])["On"] = 0
        return value

    monkeypatch.setattr(fake, "read_state", changed)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == 3


def test_policy_drift_on_last_guard_refuses_put(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    policy = tmp_path / "local-disputes.json"
    policy.write_bytes(native._DISPUTES_PATH.read_bytes())
    # Prepare against the local policy before reserving, not the real embedded file.
    monkeypatch.setattr(native, "_DISPUTES_PATH", policy)
    plan = module._derive(plan["inputs"]).plan
    _seal(path, plan)
    fake = _fake(path, plan)
    read = fake.read_state

    def changed() -> dict[str, object]:
        value = read()
        if fake.reads == 2:
            policy.write_bytes(policy.read_bytes() + b" ")
        return value

    monkeypatch.setattr(fake, "read_state", changed)
    result = _apply(path, plan, fake)
    assert result["state"] == "unknown" and not fake.calls and result["reads"] == 2


def test_copy_plan_and_other_root_cannot_spend_second_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    fake = _fake(path, plan)
    assert _apply(path, plan, fake)["state"] == "configuration_simulated"
    copy = tmp_path / "plan-copy.json"
    copy.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        _apply(copy, plan, fake, journal_root=tmp_path / "other-root")
    assert len(fake.calls) == 1 and fake.reads == 4


class FakeCoreApplication(CoreClient):
    """Native object responses in memory; never invokes a socket or real client GET."""

    def __init__(self, plan: dict[str, object], journal: Path) -> None:
        super().__init__(host="127.0.0.1", timeout=4)
        self.current = deepcopy(module._compile(plan).before)
        self.module_types = _d(_d(plan["inputs"])["catalog"])["moduleTypes"]
        self.journal = journal
        self.gets: list[str] = []
        self.puts: list[dict[str, object]] = []
        self.fail_at: str | None = None
        self.lose_ack = False

    def properties(self, path: str) -> dict[str, object]:
        self.gets.append(path)
        record = json.loads(self.journal.read_bytes())
        assert record["readRequests"] == len(self.gets)
        assert record["events"][-1]["kind"] == "get_attempt"
        if path == self.fail_at:
            raise TimeoutError("Synthetic block failure")
        snap = _d(self.current["snapshot"])
        rig, device = _d(snap["rig"]), _d(snap["device"])
        library = cast(list[dict[str, object]], self.current["library"])
        responses = {
            "/Evil/Gui": {"AppVersion": device["appVersion"], "DeviceName": device["deviceName"]},
            "/Evil/API/Rigs": {
                "product": device["product"],
                "loadedID": rig["id"],
                "loadedName": rig["name"],
                "loadedProgMIDICC": rig["programChange"],
                "AllRigIds": [row["id"] for row in library],
                "AllRigNames": [row["name"] for row in library],
                "dirty": self.current["dirty"],
            },
            "/Evil/API/Blocks": {"ModuleTypes": self.module_types},
            "/Evil/Engine/Patch/Chain": self.current["chainProperties"],
            "/Evil/Engine/Patch/Amp": _d(snap["blocks"])["Amp"],
            "/Evil/Engine/CPUMeter": {"CPUTimeSmoothed": 0.01},
            "/Evil/Engine/Patch/Rig": snap["rigSettings"],
            "/Evil/Engine/FootSwitch": snap["footswitch"],
            "/Evil/API/RigSaveDialog": {"displayDialog": self.current["dialogOpen"]},
        }
        return deepcopy(_d(responses[path]))

    def set_properties(self, path: str, values: dict[str, object]) -> None:
        record = json.loads(self.journal.read_bytes())
        assert record["puts"] == 1 and record["pending"] is True
        assert record["events"][-1]["kind"] == "put_attempt"
        assert path == "/Evil/Engine/FootSwitch" and not self.puts
        self.puts.append({"path": path, "values": deepcopy(values)})
        module._fs(self.current).update(values)
        module._fs(self.current).update(
            FootSwitchText7="FW QA OFF",
            FootSwitchText8="FW QA ON",
            FootSwitchColour7=1,
            FootSwitchColour8=1,
        )
        self.current["dirty"] = True
        if self.lose_ack:
            raise TimeoutError("PUT effected, no reply")


def _adapter(
    path: Path, plan: dict[str, object], monkeypatch: pytest.MonkeyPatch
) -> tuple[FakeCoreApplication, module.CoreNativeApplicationTransport]:
    # Exercise the production boundary in fixture mode, never relabel synthetic
    # archives as hardware or weaken any admission/provenance validation.
    monkeypatch.setattr(module.CoreNativeApplicationTransport, "mode", "fixture")
    client = FakeCoreApplication(
        plan, path.parent / "applications" / str(plan["reviewHash"]) / "journal.json"
    )
    return client, module.CoreNativeApplicationTransport(client, client, plan)


def test_native_boundary_counts_each_get_and_one_exact_put_in_fixture_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    client, adapter = _adapter(path, plan, monkeypatch)
    assert client.gets == client.puts == []
    assert not any(hasattr(adapter, key) for key in ("invoke", "load_rig", "save", "discard"))
    with pytest.raises(ValueError):
        adapter.set_properties("/Evil/Engine/FootSwitch", dict(module.FIELDS))
    result = _apply(path, plan, adapter)
    assert result["state"] == "configuration_simulated"
    assert result["readRequests"] == len(client.gets) == 52 and len(client.puts) == 1
    assert result["configurationObserved"] is False
    with pytest.raises(ValueError):
        adapter.set_properties("/Evil/Engine/FootSwitch", dict(module.FIELDS))


def test_native_swallowed_read_failure_blocks_further_gets_and_put(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    client, adapter = _adapter(path, plan, monkeypatch)
    client.fail_at = "/Evil/Engine/Patch/Amp"
    result = _apply(path, plan, adapter)
    assert result["state"] == "unknown" and not client.puts
    assert client.gets[-1] == client.fail_at and result["readRequests"] == len(client.gets)


def test_native_lost_ack_consumes_payload_once_without_followup_reads(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, _ = _plan(tmp_path, monkeypatch)
    client, adapter = _adapter(path, plan, monkeypatch)
    client.lose_ack = True
    result = _apply(path, plan, adapter)
    assert result["state"] == "unknown" and len(client.puts) == 1 and len(client.gets) == 26
    with pytest.raises(ValueError):
        adapter.set_properties("/Evil/Engine/FootSwitch", dict(module.FIELDS))


def test_get_budget_is_checked_before_network_boundary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert module.BUDGETS["readRequests"] == 500
    monkeypatch.setattr(module, "BUDGETS", {**module.BUDGETS, "readRequests": 3})
    path, plan, _ = _plan(tmp_path, monkeypatch)
    client, adapter = _adapter(path, plan, monkeypatch)
    result = _apply(path, plan, adapter)
    assert result["state"] == "unknown" and result["readRequests"] == len(client.gets) == 3
    assert not client.puts


def test_second_precision_archive_dates_are_not_invented_or_promoted_to_freshness(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    first, second = cast(tuple[Path, Path], case["observations"])
    second.write_bytes(first.read_bytes())
    plan = _prepare(case)
    assert plan["operation"] is None
    assert (
        _d(_d(plan["preparation"])["observations"])["basis"]
        == "supplied_local_files_not_live_reads"
    )
    assert any("second precision" in str(text) for text in cast(list[object], plan["limitations"]))


def test_nonempty_catalog_options_survive_preparation_and_json_round_trip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    catalog = cast(Catalog, case["catalog"])
    block = replace(
        catalog.blocks[0],
        params=(
            *catalog.blocks[0].params,
            ParamSchema("Model", "integer", default=0, options=("British", "American")),
        ),
    )
    case["catalog"] = replace(catalog, blocks=(block,))
    case["resources"] = resources_from_catalog(cast(Catalog, case["catalog"]))
    _d(case["intent"])["resourceSnapshotHash"] = module._hash(case["resources"])
    plan = _prepare(case)
    document = json.loads(json.dumps(plan))
    params = document["inputs"]["catalog"]["blocks"][0]["params"]
    assert params[-1]["options"] == ["British", "American"]
    assert module.validate_native_application_plan(document) == []


def test_large_catalog_plan_uses_pinned_reference_and_small_durable_journal(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    catalog = cast(Catalog, case["catalog"])
    # Catalog + resource projection both carry this valid metadata. Together the
    # self-contained plan exceeds the historic 2 MiB journal limit.
    parameters = tuple(
        ParamSchema(f"Unused{i}", "number", unit_format="u" * 1200) for i in range(900)
    )
    block = replace(catalog.blocks[0], params=(*catalog.blocks[0].params, *parameters))
    case["catalog"] = replace(catalog, blocks=(block,))
    case["resources"] = resources_from_catalog(cast(Catalog, case["catalog"]))
    _d(case["intent"])["resourceSnapshotHash"] = module._hash(case["resources"])
    plan = _prepare(case)
    payload = json.dumps(plan, separators=(",", ":"), ensure_ascii=False).encode()
    assert 2 * 1024 * 1024 < len(payload) < module.MAX_BYTES
    path = tmp_path / "large-plan.json"
    path.write_bytes(payload)
    assert module.decode_native_application_plan(payload) == plan
    fake = _fake(path, plan)
    result = _apply(path, plan, fake)
    assert result["state"] == "asserted_existing" and not fake.calls
    assert "plan" not in result
    assert result["planPath"] == str(path.resolve())
    assert result["planFileHash"] == module.hashlib.sha256(payload).hexdigest()
    assert len(fake.journal.read_bytes()) < 2 * 1024 * 1024
    assert json.loads(fake.journal.read_bytes()) == result


@pytest.mark.parametrize(
    "payload", [b'{"x":1,"x":2}', b'{"x":NaN}', b'{"x":1e999}', b'{"x":-1e999}', b"[]"]
)
def test_plan_decoder_keeps_strict_json_guards(payload: bytes) -> None:
    with pytest.raises(ValueError):
        module.decode_native_application_plan(payload)


def test_plan_decoder_refuses_above_four_mebibytes() -> None:
    with pytest.raises(ValueError, match="volumineux"):
        module.decode_native_application_plan(b" " * (module.MAX_BYTES + 1))
