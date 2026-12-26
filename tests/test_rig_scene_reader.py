"""A human-gesture witness constructs only a read-only Core client."""

from __future__ import annotations

import pytest

from fretwise.devices.headrush_core.client import CoreClient, UnsafeMethodError
from fretwise.rig_research import scene_reader as module


def test_reader_construction_does_not_open_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def unexpected(*args: object, **kwargs: object) -> None:
        pytest.fail("Construction must not contact Core")

    monkeypatch.setattr(CoreClient, "_get", unexpected)
    reader = module.CoreSceneReader("example.invalid")
    assert type(reader.client) is CoreClient
    assert reader.client.host == "example.invalid"
    for name in ("set_properties", "invoke", "load_rig", "save", "discard"):
        assert not hasattr(reader, name)
        assert not hasattr(reader.client, name)
    with pytest.raises(UnsafeMethodError):
        reader.client.query("/Evil/API/Rigs", "loadRigConfirm", ["x", ""])


def test_complete_getter_receives_read_only_client(monkeypatch: pytest.MonkeyPatch) -> None:
    observed: dict[str, object] = {"unexpectedField": {"preserved": True}}

    def read(view: object) -> dict[str, object]:
        assert isinstance(view, module.CoreSceneReader)
        assert type(view.client) is CoreClient
        return observed

    monkeypatch.setattr(module.CoreLoadOnlyTransport, "read_state", read)
    assert module.CoreSceneReader("example.invalid").read_state() is observed


@pytest.mark.parametrize("error", [TimeoutError, ValueError, OSError])
def test_read_failure_is_not_retried_or_suppressed(
    monkeypatch: pytest.MonkeyPatch, error: type[Exception],
) -> None:
    calls = []

    def fail(view: object) -> dict[str, object]:
        calls.append(view)
        raise error("Read uncertain")

    monkeypatch.setattr(module.CoreLoadOnlyTransport, "read_state", fail)
    with pytest.raises(error):
        module.CoreSceneReader("example.invalid").read_state()
    assert len(calls) == 1
