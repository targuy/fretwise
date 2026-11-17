"""Notion payload and reconciliation contracts with an entirely fake HTTP boundary."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from fretwise.partitions import notion_sync as notion
from tests.test_partitions_workflow_contracts import local_collection as local_collection


@dataclass
class Response:
    """Heterogeneous JSON is kept only at this fake HTTP boundary."""

    data: dict[str, Any] = field(default_factory=dict)
    status_code: int = 200
    text: str = "synthetic response"

    def json(self) -> dict[str, Any]:
        return self.data


@dataclass
class FakeNotion:
    """Model query, children and mutation responses; unexpected requests fail."""

    pages: list[dict[str, Any]] = field(default_factory=list)
    blocks: list[dict[str, Any]] = field(default_factory=list)
    status: int = 200
    calls: list[tuple[str, str, dict[str, Any]]] = field(default_factory=list)

    def post(self, url: str, **kwargs: Any) -> Response:
        self.calls.append(("POST", url, kwargs))
        if url.endswith("/query"):
            return Response({"results": self.pages})
        assert url.endswith("/pages")
        return Response({"id": "created-page"}, self.status)

    def get(self, url: str, **kwargs: Any) -> Response:
        self.calls.append(("GET", url, kwargs))
        assert url.endswith("/children")
        return Response({"results": self.blocks}, self.status)

    def patch(self, url: str, **kwargs: Any) -> Response:
        self.calls.append(("PATCH", url, kwargs))
        assert url.endswith("/children")
        return Response({}, self.status)


@pytest.mark.parametrize(
    "filename,expected",
    [
        ("AC_DC-Back In Black-12-05-2025.gp", ("AC_DC", "Back In Black")),
        ("Artist-Song-12-05-2025 (1).gp", ("Artist", "Song")),
        ("unknown.gp", (None, None)),
        ("OnlyArtist-12-05-2025.gp", (None, None)),
    ],
)
def test_notion_filename_requires_artist_title_and_date(
    filename: str,
    expected: tuple[str | None, str | None],
) -> None:
    assert notion.parse_gp_filename(filename) == expected


def test_notion_query_disambiguates_same_title_using_artist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    correct = {
        "id": "right",
        "properties": {"Artist": {"type": "select", "select": {"name": "Synthetic"}}},
    }
    other = {
        "id": "wrong",
        "properties": {"Artist": {"type": "select", "select": {"name": "Other"}}},
    }
    fake = FakeNotion(pages=[other, correct])
    monkeypatch.setattr(notion, "requests", fake)
    assert notion.search_song_in_db("fake-token", "SYNTHETIC", "Song") == [correct]
    _, _, call = fake.calls[0]
    assert call["json"]["filter"] == {"property": "Song", "title": {"equals": "Song"}}
    assert call["headers"]["Authorization"] == "Bearer fake-token"
    assert notion.normalize_artist("AC_DC") == "AC/DC"
    assert notion.normalize_artist("Unknown") == "Unknown"


@pytest.mark.parametrize("kind", ["callout", "paragraph", "absent", "http-error"])
def test_existing_partition_detection_uses_callout_text_only(
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    blocks = (
        []
        if kind == "absent"
        else [
            {
                "type": kind if kind in {"callout", "paragraph"} else "callout",
                "callout": {"rich_text": [{"plain_text": "Partition\nscore.gp"}]},
            }
        ]
    )
    fake = FakeNotion(blocks=blocks, status=500 if kind == "http-error" else 200)
    monkeypatch.setattr(notion, "requests", fake)
    assert notion.has_partition_callout("fake-token", "page") == (kind == "callout")


@pytest.mark.parametrize("status", [200, 201, 503])
def test_notion_write_payloads_keep_song_identity_and_original_filenames(
    monkeypatch: pytest.MonkeyPatch,
    status: int,
) -> None:
    fake = FakeNotion(status=status)
    monkeypatch.setattr(notion, "requests", fake)
    filenames = ["Synthetic - Song-01-01-2020.gp", "Synthetic - Song-01-01-2021.gp"]
    created = notion.create_song_page("fake-token", "Synthetic", "Song", filenames, False)
    appended = notion.append_partition_callout("fake-token", "page-id", filenames, False)
    assert created == ("created-page" if status in {200, 201} else None)
    assert appended == (status in {200, 201})
    payload = fake.calls[0][2]["json"]
    assert payload["properties"]["Song"]["title"][0]["text"]["content"] == "Song"
    assert payload["properties"]["Artist"]["select"]["name"] == "Synthetic"
    text = fake.calls[1][2]["json"]["children"][0]["callout"]["rich_text"][0]
    assert text["text"]["content"] == "Partition\n" + "\n".join(filenames)


def test_notion_dry_run_never_sends_a_mutation(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = FakeNotion()
    monkeypatch.setattr(notion, "requests", fake)
    assert notion.create_song_page("fake", "Artist", "Title", ["score.gp"], True) == "dry-run-id"
    assert notion.append_partition_callout("fake", "page", ["score.gp"], True)
    assert fake.calls == []


@pytest.mark.parametrize("mode", ["create", "append", "already", "failure", "dry-run"])
def test_notion_cli_reconciles_grouped_files_and_reports_failures_without_network(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    mode: str,
) -> None:
    (tmp_path / "Artist-Song (Fingerstyle)-01-01-2020.gp").write_bytes(b"score-one")
    (tmp_path / "Artist-Song (Fingerstyle)-01-02-2020.gp").write_bytes(b"score-two")
    (tmp_path / "unrecognized.gp").write_bytes(b"unrecognized")
    pages = (
        [{"id": "existing", "url": "https://example.invalid/song"}]
        if mode in {"append", "already"}
        else []
    )
    blocks = [{"type": "callout", "callout": {"rich_text": [{"plain_text": "Partition"}]}}]
    fake = FakeNotion(
        pages=pages,
        blocks=blocks if mode == "already" else [],
        status=500 if mode == "failure" else 200,
    )
    monkeypatch.setattr(notion, "requests", fake)
    monkeypatch.setattr(notion, "time", SimpleNamespace(sleep=lambda _: None))
    args = ["--token", "fake-token", "--dir", str(tmp_path)]
    if mode == "dry-run":
        args.append("--dry-run")
    assert notion.main(args) == (1 if mode == "failure" else 0)
    queries = [call for call in fake.calls if call[1].endswith("/query")]
    assert len(queries) == 1
    assert queries[0][2]["json"]["filter"]["title"]["equals"] == "Song"
    mutations = [call for call in fake.calls if call[0] == "PATCH" or call[1].endswith("/pages")]
    assert len(mutations) == (0 if mode in {"already", "dry-run"} else 1)
    assert "unrecognized.gp" in capsys.readouterr().out


def test_notion_cli_missing_sdk_or_empty_collection_is_explicit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(notion, "requests", None)
    assert notion.main(["--token", "fake", "--dir", str(tmp_path)]) == 1
    monkeypatch.setattr(notion, "requests", FakeNotion())
    assert notion.main(["--token", "fake", "--dir", str(tmp_path)]) == 1
