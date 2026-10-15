"""Filename inventory contracts, with all HTTP replaced by local fixtures."""

from __future__ import annotations

import io
import json
import urllib.error
import urllib.request
from copy import deepcopy
from typing import cast

import pytest

from fretwise.devices.headrush_core.client import DeviceIdentity
from fretwise.rig_research import file_inventory as fi
from fretwise.rig_research.history import content_hash

DEVICE = DeviceIdentity(fi.OBSERVED_FIRMWARE, "fixture Core", fi.OBSERVED_PRODUCT)
ROOT = "Neural Amp Modeler/User"


def ir_meta() -> dict[str, object]:
    """Return a synthetic schema with the same observed IR selector contract."""
    return {"type": "object", "properties": {
        name: {"type": "string", "x-options": {
            "fileType": 2, "startPath": "Impulse Responses",
        }} for name in ("IR", "IR2")
    }}


class FakeFiles:
    """Only local responses; deliberately lacks mutation methods."""

    source = "fixture"

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, int | None]] = []
        self.listings: dict[tuple[str, int], object] = {}
        self.metadata: object = deepcopy(fi.FILE_ACCESS_METADATA)
        self.ir: object = ir_meta()
        self.gui: dict[str, object] = {
            "AppVersion": DEVICE.app_version, "DeviceName": DEVICE.device_name,
        }
        self.rigs: dict[str, object] = {
            "product": DEVICE.product, "loadedID": "fixture-guid", "loadedName": "fixture rig",
        }
        self.after_rigs: dict[str, object] | None = None
        self.after_meta: object | None = None

    def meta(self, path: str) -> object:
        self.calls.append(("meta", path, None))
        if path == fi.IR_OBJECT:
            return deepcopy(self.ir)
        if sum(call[0:2] == ("meta", fi.FILE_ACCESS) for call in self.calls) > 1:
            return deepcopy(self.after_meta if self.after_meta is not None else self.metadata)
        return deepcopy(self.metadata)

    def properties(self, path: str) -> object:
        self.calls.append(("properties", path, None))
        if path == fi.GUI_OBJECT:
            return deepcopy(self.gui)
        if sum(call[0:2] == ("properties", fi.RIGS_OBJECT) for call in self.calls) > 1:
            return deepcopy(self.after_rigs if self.after_rigs is not None else self.rigs)
        return deepcopy(self.rigs)

    def list_names(self, path: str, file_type: int) -> object:
        self.calls.append(("ls", path, file_type))
        value = self.listings.get((path, file_type), [])
        if isinstance(value, Exception):
            raise value
        return deepcopy(value)


def collect(fake: FakeFiles, **kwargs: object) -> dict[str, object]:
    return fi.collect_file_inventory(
        fake, expected_device=DEVICE, root_ids=("nam_user",), **kwargs,  # type: ignore[arg-type]
    )


@pytest.fixture(autouse=True)
def forbid_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*args: object, **kwargs: object) -> object:
        raise AssertionError("No device/network access is permitted in these tests")
    monkeypatch.setattr(fi.urllib.request, "build_opener", fail)


def test_names_retain_unknown_contents_and_trace_without_promoting_qualification() -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 0)] = ["Nested"]
    fake.listings[(ROOT, 9)] = ["Clean.nam", "Drive.nam"]
    result = collect(fake)
    assert result["source"] == "fixture"
    assert result["status"] == "complete" and result["scopeComplete"] is True
    assert result["unvisitedDirectories"] == [ROOT + "/Nested"]
    for key in ("libraryComplete", "contentKnown", "nativeReady",
                "persistenceQualified", "performanceQualified"):
        assert result[key] is False
    assert len(fake.calls) == 8
    assert [call for call in fake.calls if call[0] == "ls"] == [
        ("ls", ROOT, 0), ("ls", ROOT, 9),
    ]
    for entry in cast(list[dict[str, object]], result["entries"]):
        assert entry["content"] is entry["contentHash"] is entry["metadata"] is None
    for observation in cast(list[dict[str, object]], result["observations"]):
        assert observation["hash"] == content_hash(observation["value"])
    assert result["inventoryHash"] == content_hash({
        key: value for key, value in result.items() if key != "inventoryHash"
    })


def test_recursion_visits_only_returned_subfolders_and_retains_depth_limit() -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 0)] = ["Nested"]
    fake.listings[(ROOT + "/Nested", 0)] = ["Deeper"]
    fake.listings[(ROOT + "/Nested", 9)] = ["nested.nam"]
    result = collect(fake, limits=fi.FileInventoryLimits(max_depth=1))
    assert result["unvisitedDirectories"] == [ROOT + "/Nested/Deeper"]
    assert len(fake.calls) == 10
    assert all("Deeper" not in call[1] for call in fake.calls)


def test_ir_requires_pinned_metadata_and_preserves_all_source_values() -> None:
    fake = FakeFiles()
    pinned = ir_meta()
    original = deepcopy(pinned)
    fake.listings[("Impulse Responses", 2)] = ["A.wav"]
    result = fi.collect_file_inventory(
        fake, expected_device=DEVICE, root_ids=("ir",), ir_metadata=pinned,
    )
    assert pinned == original
    assert result["irMetadataHash"] == content_hash(original)
    assert len(fake.calls) == 10
    assert fake.calls[2:4] == [("meta", fi.FILE_ACCESS, None), ("meta", fi.IR_OBJECT, None)]


@pytest.mark.parametrize("bad", [None, {}, {"properties": {}}, {
    "properties": {"IR": {"type": "string", "x-options": {
        "fileType": True, "startPath": "Impulse Responses",
    }}}
}])
def test_ir_unknown_metadata_refused_before_any_read(bad: object) -> None:
    fake = FakeFiles()
    with pytest.raises(fi.FileInventoryError):
        fi.collect_file_inventory(
            fake, expected_device=DEVICE, root_ids=("ir",),
            ir_metadata=cast(dict[str, object], bad),
        )
    assert not fake.calls


def test_ir_metadata_drift_blocks_all_listing() -> None:
    fake = FakeFiles()
    fake.ir = {**ir_meta(), "title": "changed"}
    with pytest.raises(fi.FileInventoryError, match="preuve locale"):
        fi.collect_file_inventory(
            fake, expected_device=DEVICE, root_ids=("ir",), ir_metadata=ir_meta(),
        )
    assert not any(call[0] == "ls" for call in fake.calls)


@pytest.mark.parametrize("root_ids", [(), ("unknown",), ("nam_user", "nam_user"),
                                      ("../NAM",), ["nam_user"], (True,)])
def test_roots_not_observed_refused_before_any_read(root_ids: object) -> None:
    fake = FakeFiles()
    with pytest.raises(fi.FileInventoryError):
        fi.collect_file_inventory(
            fake, expected_device=DEVICE, root_ids=cast(tuple[str, ...], root_ids),
        )
    assert not fake.calls


@pytest.mark.parametrize("name", ["../x", ".", "..", "/absolute", "C:x", "A\\B",
                                  "percent%2fpath", "x\x00", "x\n", " trailing ", "", 1])
def test_malformed_name_never_becomes_recursion_path(name: object) -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 0)] = [name]
    with pytest.raises(fi.FileInventoryError) as error:
        collect(fake, limits=fi.FileInventoryLimits(max_depth=3))
    assert error.value.partial is not None
    assert error.value.partial["scopeComplete"] is False
    assert [call for call in fake.calls if call[0] == "ls"] == [("ls", ROOT, 0)]


@pytest.mark.parametrize("response", [None, {}, "A.nam", [False], ["A.nam", "A.nam"]])
def test_invalid_listing_refused_without_retry(response: object) -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 9)] = response
    with pytest.raises(fi.FileInventoryError):
        collect(fake)
    assert len([call for call in fake.calls if call == ("ls", ROOT, 9)]) == 1


def test_same_child_as_file_and_folder_refused() -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 0)] = fake.listings[(ROOT, 9)] = ["same"]
    with pytest.raises(fi.FileInventoryError, match="Même nom"):
        collect(fake)


@pytest.mark.parametrize("field,value", [("max_requests", 0), ("max_requests", 129),
    ("max_entries", True), ("max_entries", 16385), ("max_depth", 4), ("max_depth", -1),
    ("max_response_bytes", 1_048_577), ("max_path_chars", 1025), ("max_seconds", 121)])
def test_unbounded_or_untyped_limits_refused(field: str, value: object) -> None:
    with pytest.raises(fi.FileInventoryError):
        fi.FileInventoryLimits(**{field: value})  # type: ignore[arg-type]


def test_global_entry_budget_counts_folders_and_files_together() -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 0)] = ["folder"]
    fake.listings[(ROOT, 9)] = ["file.nam"]
    with pytest.raises(fi.FileInventoryError, match="global"):
        collect(fake, limits=fi.FileInventoryLimits(max_entries=1))


def test_request_budget_stops_before_next_call_and_report_stays_incomplete() -> None:
    fake = FakeFiles()
    with pytest.raises(fi.FileInventoryError) as error:
        collect(fake, limits=fi.FileInventoryLimits(max_requests=4))
    assert len(fake.calls) == 4
    assert error.value.partial is not None
    assert error.value.partial["scopeComplete"] is False
    assert "inventoryHash" not in error.value.partial


def test_unknown_contract_prevents_rpc() -> None:
    fake = FakeFiles()
    fake.metadata = {**fi.FILE_ACCESS_METADATA, "other": True}
    with pytest.raises(fi.FileInventoryError, match="Contrat"):
        collect(fake)
    assert not any(call[0] == "ls" for call in fake.calls)


@pytest.mark.parametrize("drift", ["metadata", "loadedID", "loadedName"])
def test_after_read_drift_cannot_publish_complete_inventory(drift: str) -> None:
    fake = FakeFiles()
    if drift == "metadata":
        fake.after_meta = {}
    else:
        fake.after_rigs = {**fake.rigs, drift: "changed"}
    with pytest.raises(fi.FileInventoryError) as error:
        collect(fake)
    assert error.value.partial is not None and error.value.partial["status"] == "incomplete"


@pytest.mark.parametrize("field", ["AppVersion", "DeviceName"])
def test_other_device_identity_prevents_listing(field: str) -> None:
    fake = FakeFiles()
    fake.gui[field] = "other"
    with pytest.raises(fi.FileInventoryError, match="Identité appareil"):
        collect(fake)
    assert not any(call[0] == "ls" for call in fake.calls)


def test_transport_exception_is_not_retried_and_retains_attempt() -> None:
    fake = FakeFiles()
    fake.listings[(ROOT, 9)] = OSError("lost response")
    with pytest.raises(fi.FileInventoryError) as error:
        collect(fake)
    assert error.value.partial is not None
    observations = cast(list[dict[str, object]], error.value.partial["observations"])
    assert observations[-1]["status"] == "attempted"
    assert len(fake.calls) == 5


class Response(io.BytesIO):
    """Bounded fake HTTP response."""

    status = 200


class Opener:
    """Record all wire requests, never delegating to a network opener."""

    def __init__(self, values: list[object]) -> None:
        self.values = values
        self.requests: list[tuple[urllib.request.Request, float]] = []

    def open(self, request: urllib.request.Request, *, timeout: float) -> Response:
        self.requests.append((request, timeout))
        value = self.values.pop(0)
        if isinstance(value, Exception):
            raise value
        return Response(value if isinstance(value, bytes) else json.dumps(value).encode())


def install_opener(monkeypatch: pytest.MonkeyPatch, values: list[object]) -> Opener:
    opener = Opener(values)
    monkeypatch.setattr(fi.urllib.request, "build_opener", lambda *args: opener)
    return opener


def test_constructor_and_invalid_operations_do_not_perform_io() -> None:
    transport = fi.CoreFileInventoryTransport("192.0.2.1:8080")
    for operation in (lambda: transport.list_names(ROOT, 9),
                      lambda: transport.properties(fi.IR_OBJECT),
                      lambda: transport.meta("/Evil/API/Blocks")):
        with pytest.raises(fi.FileInventoryError):
            operation()
    assert not hasattr(transport, "invoke") and not hasattr(transport, "set_properties")
    assert not hasattr(transport, "file") and not hasattr(transport, "query")


@pytest.mark.parametrize("host", ["http://core", "user@core", "core/path", "core?x", "core#x",
                                  "core\n", "core:0", "core:99999", "[broken", ""])
def test_host_cannot_add_url_components(host: str) -> None:
    with pytest.raises(fi.FileInventoryError):
        fi.CoreFileInventoryTransport(host)


def test_wire_uses_exact_meta_get_and_ls_post_only(monkeypatch: pytest.MonkeyPatch) -> None:
    opener = install_opener(monkeypatch, [
        fi.FILE_ACCESS_METADATA, {"methodReturnValue": ["A.nam"]},
    ])
    transport = fi.CoreFileInventoryTransport("192.0.2.1")
    transport.meta(fi.FILE_ACCESS)
    assert transport.list_names(ROOT, 9) == ["A.nam"]
    get, post = [pair[0] for pair in opener.requests]
    assert get.method == "GET" and get.data is None
    assert get.full_url == "http://192.0.2.1/api/v1/object-meta/Evil/API/FileAccess"
    assert post.method == "POST"
    assert post.full_url == "http://192.0.2.1/api/v1/object-method/Evil/API/FileAccess/ls"
    assert json.loads(cast(bytes, post.data)) == {"arguments": [ROOT, 9]}
    assert all(timeout <= 5 for _, timeout in opener.requests)


@pytest.mark.parametrize("path,kind", [(ROOT, True), (ROOT, 2), ("/" + ROOT, 9),
    (ROOT + "/../other", 9), (ROOT + "/nested", 9), ("IRs", 2), (ROOT + "Else", 9)])
def test_path_and_filter_refusals_never_send_rpc(
    monkeypatch: pytest.MonkeyPatch, path: str, kind: object,
) -> None:
    opener = install_opener(monkeypatch, [fi.FILE_ACCESS_METADATA])
    transport = fi.CoreFileInventoryTransport("192.0.2.1")
    transport.meta(fi.FILE_ACCESS)
    with pytest.raises(fi.FileInventoryError):
        transport.list_names(path, cast(int, kind))
    assert len(opener.requests) == 1


@pytest.mark.parametrize("bad", [{}, {"methodReturnValue": True},
    {"methodReturnValue": [], "extra": 1}, {"methodReturnValue": ["../x"]}, b"not json",
    b'{"methodReturnValue": NaN}', b'{"methodReturnValue": [], "methodReturnValue": ["A"]}',
    OSError("lost response")])
def test_bad_wire_response_is_terminal_without_retry(
    monkeypatch: pytest.MonkeyPatch, bad: object,
) -> None:
    opener = install_opener(monkeypatch, [fi.FILE_ACCESS_METADATA, bad])
    transport = fi.CoreFileInventoryTransport("192.0.2.1")
    transport.meta(fi.FILE_ACCESS)
    with pytest.raises(fi.FileInventoryError):
        transport.list_names(ROOT, 9)
    with pytest.raises(fi.FileInventoryError):
        transport.list_names(ROOT, 9)
    assert len(opener.requests) == 2


def test_wire_response_size_bound_stops_session(monkeypatch: pytest.MonkeyPatch) -> None:
    opener = install_opener(monkeypatch, [b" " * 257])
    transport = fi.CoreFileInventoryTransport(
        "192.0.2.1", limits=fi.FileInventoryLimits(max_response_bytes=256),
    )
    with pytest.raises(fi.FileInventoryError, match="trop grande"):
        transport.meta(fi.FILE_ACCESS)
    assert len(opener.requests) == 1


def test_redirect_handler_refuses_other_origin_without_following() -> None:
    with pytest.raises(fi.FileInventoryError, match="Redirection"):
        fi._NoRedirect().redirect_request(
            urllib.request.Request("http://192.0.2.1"), None, 302, "Found", {},
            "http://other-device/api/v1/object-method/x/load",
        )
