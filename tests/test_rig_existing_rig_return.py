"""A newly consented single return from an audited zero-load stopped audition."""

from __future__ import annotations

import json
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import cast

import pytest

from fretwise.rig_research import existing_rig_return as module
from fretwise.rig_research import existing_rig_trial as prior
from tests import test_rig_existing_rig_trial as original
from tests.test_rig_scene_qualification import _d, _pin, _seal


def _plan(tmp_path: Path, *, fresh_pair: bool = False) -> tuple[Path, dict[str, object]]:
    parent_dir = tmp_path / "parent"
    parent_dir.mkdir()
    parent_path, parent_plan = original._plan(parent_dir)
    device = original._fake(parent_path, parent_plan)
    device.current = original._states()[1]
    stopped = original._start(parent_path, parent_plan, device)
    assert stopped["state"] == "unknown" and stopped["loads"] == 0
    return _from_parent(tmp_path, device.journal, parent_plan, fresh_pair=fresh_pair)


def _from_parent(
    root: Path, parent: Path, parent_plan: dict[str, object], *, fresh_pair: bool = False
) -> tuple[Path, dict[str, object]]:
    current = root / "current"
    current.mkdir()
    observed = json.loads((parent.parent / "capture-00.json").read_bytes())
    date = prior._date(_d(observed["snapshot"])["capturedAt"])
    if fresh_pair:
        _d(observed["snapshot"])["capturedAt"] = (date + timedelta(seconds=1)).isoformat()
    first, second = current / "state-1.json", current / "state-2.json"
    _pin(first, observed)
    _d(observed["snapshot"])["capturedAt"] = (date + timedelta(seconds=2)).isoformat()
    _pin(second, observed)
    baseline = cast(list[dict[str, object]], parent_plan["baseline"])
    expected = (Path(str(baseline[0]["path"])), Path(str(baseline[1]["path"])))
    plan = module.prepare_return((first, second), expected, parent)
    path = root / "return-plan.json"
    _seal(path, plan)
    return path, plan


@dataclass
class FakeReturn:
    """Independent return-only behavior; no scene/property/save capabilities exist."""

    journal: Path
    current: dict[str, object]
    expected: dict[str, object]
    mode: str = "fixture"
    calls: list[str] = field(default_factory=list)
    reads: int = 0
    fail_read: int | None = None
    fail_load: bool = False
    delay: int = 0
    remaining: int = 0
    scheduled: bool = False

    def read_state(self) -> dict[str, object]:
        self.reads += 1
        record = json.loads(self.journal.read_bytes())
        assert record["reads"] == self.reads
        assert record["events"][-1]["kind"] == "read_attempt"
        if self.fail_read == self.reads:
            raise TimeoutError("Synthetic GET failure")
        if self.scheduled:
            if self.remaining == 0:
                self.current, self.scheduled = deepcopy(self.expected), False
            else:
                self.remaining -= 1
        result = deepcopy(self.current)
        _d(result["snapshot"])["cpuPercent"] = float(self.reads)
        return result

    def load_rig(self, rig_id: str) -> None:
        record = json.loads(self.journal.read_bytes())
        assert record["loads"] == 1 and record["pending"] is True
        assert record["events"][-1]["kind"] == "load_attempt"
        assert record["state"] == "unknown"
        assert rig_id == original.SOURCE["id"] and not self.calls
        self.calls.append(rig_id)
        self.scheduled, self.remaining = True, self.delay
        if self.fail_load:
            raise TimeoutError("Load happened; reply lost")


def _fake(path: Path, plan: dict[str, object]) -> FakeReturn:
    compiled = module._compile(plan)
    return FakeReturn(
        path.parent / "returns" / str(plan["reviewHash"]) / "journal.json",
        deepcopy(compiled.current),
        deepcopy(compiled.expected),
    )


def _auth(plan: dict[str, object], **overrides: object) -> module.ReturnAuthorization:
    values = {
        "review_hash": plan["reviewHash"],
        "scope": "existing_rig_return_only",
        "one_load_confirmed": True,
        "operator": "Synthetic operator",
    }
    values.update(overrides)
    return module.ReturnAuthorization(**values)  # type: ignore[arg-type]


def _execute(
    path: Path, plan: dict[str, object], fake: prior.ExistingRigTrialTransport, **kwargs: object
) -> dict[str, object]:
    options: dict[str, object] = {
        "journal_root": path.parent / "returns",
        "authorization": _auth(plan),
        "listening_report": prior.ExistingRigListeningReport(True, True, "Qualitative only"),
        "transport": fake,
    }
    options.update(kwargs)
    return module.execute_return(path, **options)  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "SETTLE_INTERVAL_SECONDS", 0)


@pytest.mark.parametrize("fresh_pair", [False, True])
def test_one_return_preserves_unknown_parent_and_proves_only_exact_source(
    tmp_path: Path, fresh_pair: bool
) -> None:
    path, plan = _plan(tmp_path, fresh_pair=fresh_pair)
    parent = Path(str(_d(plan["parentJournal"])["path"]))
    parent_bytes = parent.read_bytes()
    fake = _fake(path, plan)
    result = _execute(path, plan, fake)
    assert result["state"] == "returned_verified" and result["sourceReturned"] is True
    assert result["loads"] == 1 and result["reads"] == 4 and result["readRequests"] == 0
    assert result["parentLoads"] == 0 and result["outwardJourneyProven"] is False
    assert all(
        result[key] is False
        for key in ("nativeReady", "hardwareQualified", "persistenceQualified", "audioQualified")
    )
    assert parent.read_bytes() == parent_bytes
    prior._read(parent)
    assert plan["currentEvidence"] == (
        "two_post_parent_captures" if fresh_pair else "parent_observation_plus_confirmation"
    )
    assert fake.calls == [original.SOURCE["id"]]


@pytest.mark.parametrize(
    "key,value",
    [
        ("review_hash", "f" * 64),
        ("scope", "existing_rig_audition"),
        ("one_load_confirmed", False),
        ("one_load_confirmed", 1),
    ],
)
def test_new_exact_consent_required_before_any_read(
    tmp_path: Path, key: str, value: object
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    with pytest.raises(ValueError):
        _execute(path, plan, fake, authorization=_auth(plan, **{key: value}))
    assert fake.reads == 0 and not fake.calls


def test_invalid_listening_report_persisted_without_reads_or_replay(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    result = _execute(
        path,
        plan,
        fake,
        listening_report=prior.ExistingRigListeningReport(True, False, "Knob moved"),
    )
    assert result["state"] == "unknown" and fake.reads == 0 and not fake.calls
    assert _d(result["listeningReport"])["notes"] == "Knob moved"
    with pytest.raises(ValueError):
        _execute(path, plan, fake)


@pytest.mark.parametrize("fault", ["evidence", "software", "budget", "mode", "operation", "extra"])
def test_plan_reseal_cannot_expand_scope(tmp_path: Path, fault: str) -> None:
    path, plan = _plan(tmp_path)
    if fault == "evidence":
        plan["currentEvidence"] = "two_post_parent_captures"
    elif fault == "software":
        _d(plan["software"])["client.py"] = "f" * 64
    elif fault == "budget":
        _d(plan["budgets"])["loads"] = 2
    elif fault == "mode":
        plan["mode"] = "hardware"
    elif fault == "operation":
        _d(plan["operation"])["arguments"] = [original.TARGET["id"], ""]
    else:
        plan["save"] = True
    _seal(path, plan)
    assert module.validate_return_plan(plan)


@pytest.mark.parametrize("read", [1, 2, 3, 4])
def test_read_failure_is_terminal_and_never_replays(tmp_path: Path, read: int) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_read = read
    result = _execute(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == read
    assert len(fake.calls) == (0 if read < 3 else 1)
    with pytest.raises(ValueError):
        _execute(path, plan, fake)
    assert fake.reads == read


def test_lost_acknowledgement_consumes_only_load_and_preserves_cause(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.fail_load = True
    result = _execute(path, plan, fake)
    assert result["state"] == "unknown" and result["loads"] == 1 and result["reads"] == 2
    assert "Load happened; reply lost" in caplog.text
    with pytest.raises(ValueError):
        _execute(path, plan, fake)
    assert fake.calls == [original.SOURCE["id"]]


@pytest.mark.parametrize("delay,expected", [(10, "returned_verified"), (11, "unknown")])
def test_post_load_settling_has_only_twelve_attempts(
    tmp_path: Path, delay: int, expected: str
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    fake.delay = delay
    result = _execute(path, plan, fake)
    assert result["reads"] == 14 and result["state"] == expected and result["loads"] == 1


@pytest.mark.parametrize("key", ["dirty", "LastScene", "Gain"])
def test_complete_guard_rejects_any_current_change(tmp_path: Path, key: str) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    if key == "dirty":
        fake.current["dirty"] = True
    elif key == "LastScene":
        _d(_d(fake.current["snapshot"])["footswitch"])[key] = 6
    else:
        _d(_d(_d(fake.current["snapshot"])["blocks"])["Amp"])[key] = 0.1
    result = _execute(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == 1 and not fake.calls
    assert (fake.journal.parent / "capture-00.json").exists()


def test_final_source_parameter_difference_never_becomes_verified(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    _d(_d(_d(fake.expected["snapshot"])["blocks"])["Amp"])["Gain"] = 0.1
    result = _execute(path, plan, fake)
    assert result["state"] == "unknown" and result["sourceReturned"] is False
    assert result["reads"] == 14 and len(fake.calls) == 1


def test_plan_copy_different_root_cannot_reserve_second_parent_budget(tmp_path: Path) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    _execute(path, plan, fake)
    copy = tmp_path / "copied.json"
    copy.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        _execute(copy, plan, fake, journal_root=tmp_path / "other")
    assert fake.calls == [original.SOURCE["id"]] and fake.reads == 4


def test_deadline_after_capture_keeps_raw_but_refuses_success(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan = _plan(tmp_path)
    fake = _fake(path, plan)
    clock = [0.0]
    monkeypatch.setattr(module.time, "monotonic", lambda: clock[0])
    original_read = fake.read_state

    def slow() -> dict[str, object]:
        value = original_read()
        if fake.reads == 4:
            clock[0] = 9.0
        return value

    monkeypatch.setattr(fake, "read_state", slow)
    result = _execute(path, plan, fake)
    assert result["state"] == "unknown" and result["reads"] == 4
    assert (fake.journal.parent / "capture-03.json").exists()


def _hardware(tmp_path: Path) -> tuple[Path, dict[str, object], original.FakeCoreClient]:
    parent_dir = tmp_path / "parent"
    parent_dir.mkdir()
    parent_path, parent_plan, client, parent_adapter = original._hardware(parent_dir)
    client.current = original._states()[1]
    stopped = prior.start_existing_rig_trial(
        parent_path,
        journal_root=parent_dir / "journals",
        authorization=original._auth(parent_plan),
        transport=parent_adapter,
    )
    assert stopped["state"] == "unknown" and stopped["loads"] == 0
    assert client.journal is not None
    path, plan = _from_parent(tmp_path, client.journal, parent_plan)
    client.gets.clear()
    client.journal = tmp_path / "returns" / str(plan["reviewHash"]) / "journal.json"
    return path, plan, client


def test_production_adapter_is_read_plus_one_load_only_with_no_constructor_io(
    tmp_path: Path,
) -> None:
    path, plan, client = _hardware(tmp_path)
    adapter = module.CoreExistingRigReturnTransport(client, client, plan)
    assert client.gets == client.loads == []
    assert not any(
        hasattr(adapter, name) for name in ("invoke", "set_properties", "save", "discard")
    )
    result = _execute(path, plan, adapter)
    assert (
        result["state"] == "returned_verified" and result["readRequests"] == len(client.gets) == 52
    )
    assert client.loads == [original.SOURCE["id"]]
    with pytest.raises(ValueError):
        adapter.load_rig(original.SOURCE["id"])


@pytest.mark.parametrize("ack", [False, None, 1, {"result": True}])
def test_uncertain_native_ack_is_terminal(tmp_path: Path, ack: object) -> None:
    path, plan, client = _hardware(tmp_path)
    client.ack = ack
    adapter = module.CoreExistingRigReturnTransport(client, client, plan)
    result = _execute(path, plan, adapter)
    assert result["state"] == "unknown" and result["readRequests"] == len(client.gets) == 26
    assert result["loads"] == 1 and result["reads"] == 2
    with pytest.raises(ValueError):
        adapter.load_rig(original.SOURCE["id"])


def test_native_request_budget_checked_before_every_get(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, plan, client = _hardware(tmp_path)
    adapter = module.CoreExistingRigReturnTransport(client, client, plan)
    original_bind = adapter._bind

    def exhaust(callback: prior.Callable[[str], None], issued: int) -> None:
        original_bind(callback, issued)
        for _ in range(501):
            callback("/Evil/Gui")

    monkeypatch.setattr(adapter, "_bind", exhaust)
    result = _execute(path, plan, adapter)
    assert result["state"] == "unknown" and result["readRequests"] == 500
    assert client.gets == client.loads == []
