"""Persistence, provenance and compare-and-swap tests for external resource declarations."""

import copy
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from fretwise.devices.valeton_gp150 import resources
from fretwise.devices.valeton_gp150.resources import ResourceRegistry
from fretwise.devices.valeton_gp150.store import ValetonError, ValetonStore

# Any is confined to registry JSON fixtures.
_OBSERVED = "2026-10-22T16:20:11.489Z"
_PROVENANCE = "Valeton Suite Manage Files — recorded UI evidence"


def _entry(kind: str = "nam", slot: int = 1) -> dict[str, Any]:
    return {
        "kind": kind,
        "slot": slot,
        "name": f"Native {kind} {slot}",
        "description": "",
        "role": "unknown",
        "observedAt": _OBSERVED,
    }


@pytest.fixture
def registry(tmp_path: Path) -> ResourceRegistry:
    return ResourceRegistry(ValetonStore(tmp_path / "vault"))


def _seed(registry: ResourceRegistry) -> dict[str, Any]:
    return registry.seed([_entry(), _entry("ir")], _PROVENANCE)


def _request(document: dict[str, Any]) -> dict[str, Any]:
    return {"revision": document["revision"], "entries": copy.deepcopy(document["entries"])}


def test_read_missing_registry_performs_no_writes(registry: ResourceRegistry) -> None:
    result = registry.read()
    assert result["revision"] == 0 and result["entries"] == []
    assert not registry.root.exists()


def test_seed_40_observations_is_idempotent_and_detached(registry: ResourceRegistry) -> None:
    entries = [_entry(kind, slot) for kind in ("nam", "ir") for slot in range(1, 21)]
    document = registry.seed(entries, _PROVENANCE)
    assert len(document["entries"]) == 40
    assert document["revision"] == 1
    assert all(item["status"] == "observed" for item in document["entries"])
    assert all(item["observedName"] == item["name"] for item in document["entries"])
    before = {path.name: path.read_bytes() for path in (registry.root / "history").glob("*.json")}
    assert registry.seed([_entry("nam", 20)], "Different observation") == document
    assert {
        path.name: path.read_bytes() for path in (registry.root / "history").glob("*.json")
    } == before
    entries.clear()
    document["entries"].clear()
    assert len(registry.read()["entries"]) == 40


def test_user_edit_moves_slot_and_preserves_original_observation(
    registry: ResourceRegistry,
) -> None:
    original = _seed(registry)
    update = _request(original)
    entry = update["entries"][0]
    entry.update({"slot": 7, "name": "Renamed cabinet", "description": "User notes", "role": "cab"})
    result = registry.update(update)
    changed = next(item for item in result["entries"] if item["slot"] == 7)
    assert changed["status"] == "user"
    for field in ("observedName", "observedSlot", "observedAt", "provenance"):
        assert changed[field] == original["entries"][0][field]
    history = [
        json.loads(path.read_text(encoding="utf-8"))
        for path in (registry.root / "history").glob("*.json")
    ]
    assert original in history and result in history
    assert ResourceRegistry(registry.store).read() == result


def test_delete_removes_current_mapping_but_keeps_history_and_seed_does_not_restore(
    registry: ResourceRegistry,
) -> None:
    original = _seed(registry)
    result = registry.update({"revision": 1, "entries": []})
    assert result["revision"] == 2 and result["entries"] == []
    assert registry.seed([_entry()], _PROVENANCE) == result
    assert any(
        json.loads(path.read_text(encoding="utf-8")) == original
        for path in (registry.root / "history").glob("*.json")
    )


def test_new_user_entry_and_later_slot_edit_never_acquire_observed_status(
    registry: ResourceRegistry,
) -> None:
    entry = _entry()
    del entry["observedAt"]
    first = registry.update({"revision": 0, "entries": [entry]})
    assert first["entries"][0]["status"] == "user"
    assert first["entries"][0]["observedName"] is None
    update = _request(first)
    update["entries"][0]["slot"] = 2
    moved = registry.update(update)["entries"][0]
    assert moved["observedSlot"] is None and moved["status"] == "user"


@pytest.mark.parametrize(
    "field,value",
    [
        ("status", "observed"),
        ("provenance", "Forged Suite screenshot"),
        ("observedAt", "2099-01-01T00:00:00Z"),
        ("observedName", "Forged"),
        ("observedSlot", 9),
    ],
)
def test_user_cannot_forge_observation_metadata(
    registry: ResourceRegistry, field: str, value: object
) -> None:
    initial = _seed(registry)
    changed = _request(initial)
    changed["entries"][0]["name"] = "My cabinet"
    current = registry.update(changed)
    request = _request(current)
    request["entries"][0][field] = value
    with pytest.raises(ValetonError) as error:
        registry.update(request)
    assert error.value.status == 422
    assert registry.read() == current


@pytest.mark.parametrize(
    "field,value",
    [
        ("kind", "snap"),
        ("slot", True),
        ("slot", 0),
        ("slot", 21),
        ("slot", "1"),
        ("name", ""),
        ("name", "x" * 201),
        ("name", "bad\ud800"),
        ("name", "bad\x00"),
        ("description", "x" * 2001),
        ("role", "speaker"),
        ("unknown", "field"),
    ],
)
def test_invalid_declarations_never_replace_current(
    registry: ResourceRegistry, field: str, value: object
) -> None:
    current = _seed(registry)
    update = _request(current)
    update["entries"][0][field] = value
    with pytest.raises(ValetonError):
        registry.update(update)
    assert registry.read() == current


def test_duplicate_slots_or_duplicate_observation_rejected(registry: ResourceRegistry) -> None:
    current = _seed(registry)
    for same_slot in (True, False):
        update = _request(current)
        duplicate = copy.deepcopy(update["entries"][0])
        if not same_slot:
            duplicate["slot"] = 2
        update["entries"].append(duplicate)
        with pytest.raises(ValetonError):
            registry.update(update)
    assert registry.read() == current


def test_stale_or_boolean_revision_rejected_and_noop_keeps_revision(
    registry: ResourceRegistry,
) -> None:
    first = _seed(registry)
    assert registry.update(_request(first)) == first
    for revision in (0, True, -1, "1"):
        with pytest.raises(ValetonError) as error:
            registry.update({"revision": revision, "entries": []})
        assert error.value.status == (409 if revision == 0 else 422)
    assert registry.read() == first


def test_concurrent_updates_have_one_winner_and_one_conflict(registry: ResourceRegistry) -> None:
    document = _seed(registry)
    barrier = threading.Barrier(2)

    def update(name: str) -> int:
        request = _request(document)
        request["entries"][0]["name"] = name
        other = ResourceRegistry(registry.store)
        barrier.wait(timeout=5)
        try:
            return other.update(request)["revision"]
        except ValetonError as error:
            return error.status

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(update, ("First", "Second")))
    assert sorted(results) == [2, 409]
    assert registry.read()["revision"] == 2
    assert len(list((registry.root / "history").glob("*.json"))) == 2


def test_failed_atomic_publish_preserves_current_and_unlocks(
    registry: ResourceRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = _seed(registry)
    update = _request(original)
    update["entries"][0]["name"] = "Changed"

    def fail_replace(source: Path, target: Path) -> None:
        raise OSError("Simulated interrupted publication")

    monkeypatch.setattr(resources.os, "replace", fail_replace)
    with pytest.raises(ValetonError) as error:
        registry.update(update)
    assert error.value.status == 503
    assert registry.read() == original
    assert not (registry.root / ".write.lock").exists()
    assert list(registry.root.glob(".current-*.tmp")) == []


def test_symlink_storage_is_rejected_without_touching_target(
    registry: ResourceRegistry,
    tmp_path: Path,
) -> None:
    target = tmp_path / "elsewhere"
    target.mkdir()
    registry.store.root.mkdir(parents=True)
    try:
        registry.root.symlink_to(target, target_is_directory=True)
    except OSError:
        pytest.skip("Host lacks symlink creation privilege")
    for action in (registry.read, lambda: registry.seed([_entry()], _PROVENANCE)):
        with pytest.raises(ValetonError) as error:
            action()
        assert error.value.status == 503
    assert list(target.iterdir()) == []


def test_corrupt_or_missing_current_does_not_reset_history(registry: ResourceRegistry) -> None:
    _seed(registry)
    current = registry.root / "current.json"
    current.write_text('{"revision":1,"revision":2}', encoding="utf-8")
    with pytest.raises(ValetonError) as error:
        registry.read()
    assert error.value.status == 503
    current.unlink()
    with pytest.raises(ValetonError):
        registry.seed([_entry()], _PROVENANCE)


def test_existing_writer_lock_is_neither_stolen_nor_removed(registry: ResourceRegistry) -> None:
    original = _seed(registry)
    lock = registry.root / ".write.lock"
    lock.write_bytes(b"another writer")
    with pytest.raises(ValetonError) as error:
        registry.update({"revision": 1, "entries": []})
    assert error.value.status == 409
    assert lock.read_bytes() == b"another writer"
    assert registry.read() == original


@pytest.mark.parametrize("timestamp", ["", "yesterday", "2026-10-22", "2026-10-22T10:00:00+02:00"])
def test_seed_requires_utc_evidence_timestamp(registry: ResourceRegistry, timestamp: str) -> None:
    entry = _entry()
    entry["observedAt"] = timestamp
    with pytest.raises(ValetonError):
        registry.seed([entry], _PROVENANCE)
    assert registry.read()["revision"] == 0


def test_swapping_slots_keeps_each_distinct_original_observation(
    registry: ResourceRegistry,
) -> None:
    first = registry.seed([_entry("nam", 1), _entry("nam", 2)], _PROVENANCE)
    request = _request(first)
    request["entries"][0]["slot"], request["entries"][1]["slot"] = 2, 1
    result = registry.update(request)
    assert [(entry["slot"], entry["observedSlot"]) for entry in result["entries"]] == [
        (1, 2),
        (2, 1),
    ]
    assert all(entry["status"] == "user" for entry in result["entries"])


def test_symlink_gate_precedes_directory_creation_without_requiring_host_privileges(
    registry: ResourceRegistry, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = Path.is_symlink

    def simulated_link(path: Path) -> bool:
        return path == registry.root or original(path)

    monkeypatch.setattr(Path, "is_symlink", simulated_link)
    with pytest.raises(ValetonError) as error:
        registry.seed([_entry()], _PROVENANCE)
    assert error.value.code == "unsafe_storage"
    assert not registry.store.root.exists()
