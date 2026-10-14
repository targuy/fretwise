"""Current access disputes are mandatory inputs, never replacement native evidence."""

from __future__ import annotations

import json
import socket
from copy import deepcopy
from pathlib import Path
from typing import cast

import pytest
from click.testing import CliRunner

from fretwise.devices.headrush_core.client import CoreClient
from fretwise.rig_research import native_preparation as module
from fretwise.rig_research import workbench_cli as cli
from fretwise.rig_research.history import content_hash
from tests.test_headrush_native_preparation_qa import _cli_args, _files, _refused
from tests.test_rig_native_disputes import _install, _policy
from tests.test_rig_native_preparation import _case, _prepare
from tests.test_rig_scene_qualification import _d


def _rows(value: object) -> list[dict[str, object]]:
    return cast(list[dict[str, object]], value)


def _journal_hash(case: dict[str, object]) -> str:
    return str(json.loads(cast(Path, case["journal"]).read_bytes())["journalHash"])


def _forbidden(*args: object, **kwargs: object) -> None:
    raise AssertionError("Dispute processing must not access a device or network")


@pytest.fixture(autouse=True)
def _no_device_or_network(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(CoreClient, "__init__", _forbidden)
    monkeypatch.setattr(socket.socket, "connect", _forbidden)
    monkeypatch.setattr(socket, "create_connection", _forbidden)


@pytest.mark.parametrize("path", ["access.off.button", "access.on.button"])
def test_a_single_disputed_position_blocks_the_whole_already_configured_preview(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    policy = _policy(_journal_hash(case))
    _rows(policy["disputes"])[0]["paths"] = [path]
    _install(tmp_path, monkeypatch, policy)
    before = _files(tmp_path)
    report = _prepare(case)
    _refused(report)
    assert {row["code"] for row in _rows(report["refusals"])} == {"mapping_disputed"}
    assert _d(_d(report["access"])["off"])["button"] == "2"
    assert _d(_d(report["access"])["on"])["button"] == "3"
    assert _files(tmp_path) == before


def test_conflict_after_unrelated_entry_is_still_applied(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    policy = _policy("a" * 64)
    matching = deepcopy(_rows(_policy(_journal_hash(case))["disputes"])[0])
    matching["id"] = "second-current-dispute"
    _rows(policy["disputes"]).append(matching)
    _install(tmp_path, monkeypatch, policy)
    _refused(_prepare(case))


def test_unrelated_entry_cannot_carry_an_implicit_resolution(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    policy = _policy(_journal_hash(case))
    unrelated = deepcopy(_rows(policy["disputes"])[0])
    unrelated.update(id="ignored-row", finishJournalHash="b" * 64, status="resolved")
    _rows(policy["disputes"]).append(unrelated)
    _install(tmp_path, monkeypatch, policy)
    with pytest.raises(ValueError, match="status"):
        _prepare(case)


@pytest.mark.parametrize("fault", ["same_journal", "same_id", "nonlist", "too_many"])
def test_registry_cannot_shadow_a_conflict_or_skip_its_declared_bound(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    policy = _policy("a" * 64)
    row = deepcopy(_rows(policy["disputes"])[0])
    if fault == "same_journal":
        row["id"] = "another-id"
        _rows(policy["disputes"]).append(row)
    elif fault == "same_id":
        row["finishJournalHash"] = "b" * 64
        _rows(policy["disputes"]).append(row)
    elif fault == "nonlist":
        policy["disputes"] = {"disputed": row}
    else:
        policy["disputes"] = [
            {**deepcopy(row), "id": f"dispute-{index}", "finishJournalHash": f"{index:064x}"}
            for index in range(65)
        ]
    _install(tmp_path, monkeypatch, policy)
    with pytest.raises(ValueError, match="evidencePolicy"):
        module._load_disputes({})


def test_unrelated_policy_change_invalidates_review_but_not_historical_evidence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch)
    policy = _policy("a" * 64)
    path = _install(tmp_path, monkeypatch, policy)
    first = _prepare(case)
    _rows(policy["disputes"])[0]["reason"] = "Additional explanation of an unrelated dispute"
    path.write_text(json.dumps(policy), encoding="utf-8")
    second = _prepare(case)
    assert first["status"] == second["status"] == "prepared_offline"
    assert first["reviewHash"] != second["reviewHash"]
    assert first["evidenceId"] == second["evidenceId"]
    assert first["semanticPlan"] == second["semanticPlan"]
    assert first["operations"] == second["operations"] == []
    assert _d(first["dependencies"])["evidencePolicy"] != content_hash(policy)
    assert _d(second["dependencies"])["evidencePolicy"] == content_hash(policy)


@pytest.mark.parametrize("initial_conflict", [False, True])
def test_policy_replaced_at_read_boundary_cannot_return_either_stale_decision(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, initial_conflict: bool
) -> None:
    case = _case(tmp_path, monkeypatch)
    matching = _journal_hash(case)
    path = _install(tmp_path, monkeypatch, _policy(matching if initial_conflict else "a" * 64))
    replacement = _policy("a" * 64 if initial_conflict else matching)
    original = module.read_bounded
    changed = False

    def read(source: Path, limit: int) -> bytes:
        nonlocal changed
        raw = original(source, limit)
        if source.resolve() == path.resolve() and not changed:
            changed = True
            path.write_text(json.dumps(replacement), encoding="utf-8")
        return raw

    monkeypatch.setattr(module, "read_bounded", read)
    with pytest.raises(ValueError, match="modifi"):
        _prepare(case)
    assert changed


def test_declared_new_button_numbers_do_not_rewrite_the_historical_access(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    policy = _policy(_journal_hash(case))
    _d(_rows(policy["disputes"])[0]["provenance"])["statement"] = (
        "Human reports OFF at 3 and ON at 4 including Prev; one ON short press released."
    )
    _install(tmp_path, monkeypatch, policy)
    report = _prepare(case)
    _refused(report)
    access = _d(report["access"])
    assert _d(access["off"])["button"] == "2"
    assert _d(access["on"])["button"] == "3"
    assert _d(access["off"])["nativeAssignment"] == 7
    assert _d(access["on"])["nativeAssignment"] == 8
    assert _d(access["bank"])["displayConfirmed"] is False


def test_cli_exports_refusal_without_remap_network_or_proof_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, monkeypatch, neutral=True)
    _install(tmp_path, monkeypatch, _policy(_journal_hash(case)))
    output = tmp_path / "disputed-preview.json"
    args, _ = _cli_args(tmp_path, case, output)
    before = _files(tmp_path)
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code == 0, result.output
    assert "refusée" in result.output
    _refused(json.loads(output.read_bytes()))
    after = _files(tmp_path)
    assert set(after) - set(before) == {output}
    assert all(after[path] == digest for path, digest in before.items())


@pytest.mark.parametrize("fault", ["missing", "resolved"])
def test_cli_policy_failure_leaves_no_descriptive_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, fault: str
) -> None:
    case = _case(tmp_path, monkeypatch)
    policy = _policy(_journal_hash(case))
    if fault == "resolved":
        _rows(policy["disputes"])[0]["status"] = "resolved"
    path = _install(tmp_path, monkeypatch, policy)
    if fault == "missing":
        path.unlink()
    output = tmp_path / "must-not-exist.json"
    args, _ = _cli_args(tmp_path, case, output)
    result = CliRunner().invoke(cli.rig_workbench, args)
    assert result.exit_code != 0 and not output.exists()
