"""Independent adversarial review of the passive listing boundary; no sockets."""

from __future__ import annotations

import http.client
import json
from copy import deepcopy
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import DeviceIdentity
from fretwise.rig_research import file_inventory as module

DEVICE = DeviceIdentity("5.2.0.2a405ee", "Synthetic Core", "HV01")


class ListingFixture:
    """Report raw names only, with independently controlled identity and metadata."""

    source = "fixture"

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, int | None]] = []
        self.folders: list[str] = []
        self.files: list[str] = ["unknown-model.nam"]
        self.rig_reads = 0
        self.drift = False
        self.firmware = DEVICE.app_version

    def meta(self, path: str) -> object:
        self.calls.append(("meta", path, None))
        assert path == module.FILE_ACCESS
        return deepcopy(module.FILE_ACCESS_METADATA)

    def properties(self, path: str) -> object:
        self.calls.append(("properties", path, None))
        if path == module.GUI_OBJECT:
            return {"AppVersion": self.firmware, "DeviceName": DEVICE.device_name}
        assert path == module.RIGS_OBJECT
        self.rig_reads += 1
        return {
            "product": DEVICE.product,
            "loadedID": "third" if self.drift and self.rig_reads > 1 else "source",
            "loadedName": "Source",
        }

    def list_names(self, path: str, file_type: int) -> object:
        self.calls.append(("ls", path, file_type))
        assert path == "Neural Amp Modeler/User" and type(file_type) is int
        return deepcopy(self.folders if file_type == 0 else self.files)


def _collect(fake: ListingFixture, **options: object) -> dict[str, object]:
    return module.collect_file_inventory(
        fake, expected_device=DEVICE, root_ids=("nam_user",), **options
    )  # type: ignore[arg-type]


def test_names_and_directories_never_become_content_or_global_qualification() -> None:
    fake = ListingFixture()
    fake.folders = ["Unvisited"]
    report = _collect(fake)
    assert report["source"] == "fixture" and report["status"] == "complete"
    assert report["scopeComplete"] is True
    assert all(
        report[key] is False
        for key in (
            "libraryComplete",
            "contentKnown",
            "nativeReady",
            "persistenceQualified",
            "performanceQualified",
        )
    )
    assert report["unvisitedDirectories"] == ["Neural Amp Modeler/User/Unvisited"]
    assert len(fake.calls) == 8
    for entry in cast(list[dict[str, object]], report["entries"]):
        assert entry["content"] is entry["contentHash"] is entry["metadata"] is None


@pytest.mark.parametrize(
    "name",
    ["../x", "..", "C:\\secret", "/etc/passwd", "x/y", "%2e%2e", " x", "x\x00", "x\n", "http:evil"],
)
def test_untrusted_child_cannot_expand_listing_scope(name: str) -> None:
    fake = ListingFixture()
    fake.folders = [name]
    with pytest.raises(module.FileInventoryError) as caught:
        _collect(fake, limits=module.FileInventoryLimits(max_depth=3))
    assert caught.value.partial is not None
    assert caught.value.partial["scopeComplete"] is False
    assert [call for call in fake.calls if call[0] == "ls"] == [
        ("ls", "Neural Amp Modeler/User", 0)
    ]


def test_empty_listing_is_not_an_empty_device_claim() -> None:
    fake = ListingFixture()
    fake.files = []
    report = _collect(fake)
    assert report["entries"] == [] and report["libraryComplete"] is False
    assert [root["id"] for root in cast(list[dict[str, object]], report["roots"])] == ["nam_user"]


def test_names_duplicate_or_folder_file_collision_refused() -> None:
    fake = ListingFixture()
    fake.files = ["same", "same"]
    with pytest.raises(module.FileInventoryError):
        _collect(fake)
    fake = ListingFixture()
    fake.folders = fake.files = ["same"]
    with pytest.raises(module.FileInventoryError):
        _collect(fake)


def test_identity_drift_leaves_only_partial_inventory() -> None:
    fake = ListingFixture()
    fake.drift = True
    with pytest.raises(module.FileInventoryError) as caught:
        _collect(fake)
    assert caught.value.partial is not None
    assert caught.value.partial["status"] == "incomplete"
    assert caught.value.partial["scopeComplete"] is False


def test_request_budget_stops_before_next_transport_call() -> None:
    fake = ListingFixture()
    with pytest.raises(module.FileInventoryError) as caught:
        _collect(fake, limits=module.FileInventoryLimits(max_requests=4))
    assert len(fake.calls) == 4 and fake.calls[-1][2] == 0
    assert caught.value.partial is not None
    assert len(cast(list[object], caught.value.partial["observations"])) == 4


def test_entry_budget_counts_folders_and_files_together() -> None:
    fake = ListingFixture()
    fake.folders, fake.files = ["folder"], ["one", "two"]
    with pytest.raises(module.FileInventoryError) as caught:
        _collect(fake, limits=module.FileInventoryLimits(max_entries=2))
    assert caught.value.partial is not None and caught.value.partial["scopeComplete"] is False
    assert len(fake.calls) == 5


def test_other_firmware_cannot_borrow_editor_filter_contract() -> None:
    fake = ListingFixture()
    fake.firmware = "999.0"
    with pytest.raises(module.FileInventoryError):
        module.collect_file_inventory(
            fake,
            expected_device=DeviceIdentity("999.0", DEVICE.device_name, DEVICE.product),
            root_ids=("nam_user",),
        )
    assert not any(call[0] == "ls" for call in fake.calls)


class Response:
    """Bounded fake HTTP body; no connection object is ever constructed."""

    status = 200

    def __init__(self, body: bytes | BaseException) -> None:
        self.body = body
        self.limits: list[int] = []

    def __enter__(self) -> Response:
        return self

    def __exit__(self, *args: object) -> None:
        return None

    def read(self, size: int) -> bytes:
        self.limits.append(size)
        if isinstance(self.body, BaseException):
            raise self.body
        return self.body[:size]


class Opener:
    def __init__(self, bodies: list[bytes | BaseException]) -> None:
        self.bodies = bodies
        self.requests: list[object] = []
        self.responses: list[Response] = []

    def open(self, request: object, *, timeout: float) -> Response:
        assert 0 < timeout <= 5
        self.requests.append(request)
        response = Response(self.bodies[len(self.requests) - 1])
        self.responses.append(response)
        return response


def _adapter(
    monkeypatch: pytest.MonkeyPatch, body: bytes | BaseException
) -> tuple[
    module.CoreFileInventoryTransport,
    Opener,
]:
    opener = Opener([json.dumps(module.FILE_ACCESS_METADATA).encode(), body])

    def build(*handlers: object) -> Opener:
        assert any(isinstance(handler, module._NoRedirect) for handler in handlers)
        assert any(
            isinstance(handler, module.urllib.request.ProxyHandler) and not handler.proxies
            for handler in handlers
        )
        return opener

    monkeypatch.setattr(module.urllib.request, "build_opener", build)
    adapter = module.CoreFileInventoryTransport("127.0.0.1")
    assert opener.requests == []
    adapter.meta(module.FILE_ACCESS)
    return adapter, opener


def test_transport_exposes_exact_passive_endpoint_and_bounded_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    adapter, opener = _adapter(monkeypatch, b'{"methodReturnValue":["one.nam"]}')
    assert adapter.list_names("Neural Amp Modeler/User", 9) == ["one.nam"]
    request = opener.requests[-1]
    assert isinstance(request, module.urllib.request.Request)
    assert request.full_url == "http://127.0.0.1/api/v1/object-method/Evil/API/FileAccess/ls"
    assert request.get_method() == "POST"
    assert json.loads(request.data or b"null") == {"arguments": ["Neural Amp Modeler/User", 9]}
    assert opener.responses[-1].limits == [1_048_577]
    assert not any(
        hasattr(adapter, name)
        for name in ("invoke", "set_properties", "query", "file", "load_rig", "save")
    )


@pytest.mark.parametrize(
    "body",
    [
        b"[]",
        b'{"methodReturnValue":["../bad"]}',
        b'{"methodReturnValue":null}',
        b'{"methodReturnValue":[],"extra":0}',
        b'{"methodReturnValue":["same","same"]}',
        b'{"methodReturnValue":["bad"],"methodReturnValue":[]}',
    ],
)
def test_invalid_listing_body_terminates_http_session(
    monkeypatch: pytest.MonkeyPatch,
    body: bytes,
) -> None:
    adapter, opener = _adapter(monkeypatch, body)
    with pytest.raises(module.FileInventoryError):
        adapter.list_names("Neural Amp Modeler/User", 9)
    with pytest.raises(module.FileInventoryError):
        adapter.properties(module.GUI_OBJECT)
    assert len(opener.requests) == 2


@pytest.mark.parametrize(
    "error",
    [
        http.client.IncompleteRead(b"abc", 20),
        http.client.BadStatusLine("broken"),
        KeyboardInterrupt(),
    ],
)
def test_protocol_error_or_interrupt_is_terminal_without_retry(
    monkeypatch: pytest.MonkeyPatch,
    error: BaseException,
) -> None:
    adapter, opener = _adapter(monkeypatch, error)
    with pytest.raises((module.FileInventoryError, KeyboardInterrupt)):
        adapter.list_names("Neural Amp Modeler/User", 9)
    with pytest.raises(module.FileInventoryError):
        adapter.properties(module.GUI_OBJECT)
    assert len(opener.requests) == 2


@pytest.mark.parametrize(
    "path,kind",
    [
        ("../../etc", 9),
        ("Neural Amp Modeler/User/../etc", 9),
        ("Neural Amp Modeler/User/%2e%2e", 9),
        ("Neural Amp Modeler/User/sub", 9),
        ("Neural Amp Modeler/User", True),
        ("Neural Amp Modeler/User", 10),
    ],
)
def test_direct_transport_does_not_bypass_path_or_filter_guards(
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    kind: int,
) -> None:
    adapter, opener = _adapter(monkeypatch, b'{"methodReturnValue":[]}')
    with pytest.raises(module.FileInventoryError):
        adapter.list_names(path, kind)
    assert len(opener.requests) == 1
