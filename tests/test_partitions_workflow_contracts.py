"""Library workflows exercised against isolated, synthetic local collections."""

from __future__ import annotations

import io
import json
import socket
from collections import Counter
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import pytest

from fretwise.partitions import (
    archive_old,
    curate_beginners,
    daily_sync,
    enrich_from_notion,
    move_downloads,
    paths,
    propose_songs,
    songsterr_prompt,
    sync_gdrive,
    sync_songs,
)
from fretwise.partitions import (
    check_before_download as check,
)


@pytest.fixture(autouse=True)
def local_collection(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """All defaults point to temporary folders; no network can escape a test."""
    monkeypatch.setenv("FRETWISE_PARTITIONS_ROOT", str(tmp_path))
    monkeypatch.setenv("FRETWISE_DOWNLOADS_DIR", str(tmp_path / "downloads"))
    monkeypatch.setenv("FRETWISE_GDRIVE_DIR", str(tmp_path / "mirror"))

    def forbidden(*args: object, **kwargs: object) -> None:
        raise AssertionError("Library contract tests must remain offline")

    monkeypatch.setattr(socket.socket, "connect", forbidden)
    monkeypatch.setattr(socket.socket, "connect_ex", forbidden)


def _index(root: Path, rows: list[dict[str, str]]) -> Path:
    target = paths.songs_index_path(root)
    sync_songs.write_index(target, rows)
    return target


def _score(root: Path, name: str, content: bytes = b"synthetic") -> Path:
    target = paths.gp_dir(root) / name
    target.parent.mkdir(exist_ok=True)
    target.write_bytes(content)
    return target


def test_rebuild_retains_enrichment_removes_missing_files_and_orders_rows(tmp_path: Path) -> None:
    _score(tmp_path, "ZZ Top - New Song-10-21-2026.gp")
    _score(tmp_path, "Blink-182-First Date-10-21-2026.gp")
    _score(tmp_path, "ignore.txt")
    old = {
        "file": "Blink-182-First Date-10-21-2026.gp",
        "artist": "stale",
        "title": "stale",
        "year": "2001",
        "genre": "Punk",
        "guitar": "Electric",
        "rig": "Clean",
        "notion_id": "local-page",
    }
    _index(tmp_path, [old, {"file": "missing.gp", "artist": "Gone", "title": "Gone"}])

    rows, removed = sync_songs.rebuild(tmp_path)

    assert removed == ["missing.gp"]
    assert len(rows) == 2
    restored = sync_songs.load_index(paths.songs_index_path())
    first = restored[old["file"]]
    assert (first["artist"], first["title"], first["date_added"]) == (
        "Blink-182",
        "First Date",
        "10-21-2026",
    )
    assert all(first[key] == old[key] for key in ("year", "genre", "guitar", "rig", "notion_id"))
    assert list(restored)[0] == old["file"]
    assert sync_songs.scan_local(tmp_path / "absent") == {}


def test_notion_diff_builds_local_plan_without_mutating_inputs(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    local = _score(tmp_path, "Local Artist - Local Song-10-21-2026.gp")
    _score(tmp_path, "Shared Artist - Shared Song.gp")
    remote = [
        {"artist": "shared artist", "title": "SHARED SONG", "notion_id": "same"},
        {"artist": "Remote Artist", "title": "Remote Song", "notion_id": "remote-id"},
    ]
    export = tmp_path / "export.json"
    export.write_text(json.dumps(remote), encoding="utf-8")
    before = export.read_bytes(), local.read_bytes()
    plan = sync_songs.cmd_propose_writes(tmp_path, str(export))
    assert plan is not None
    assert len(plan["partitions_to_add"]) == 1
    assert plan["partitions_to_add"][0]["file"] == local.name
    assert [todo["action"] for todo in plan["todos_to_create"]] == [
        "create_song_fiche",
        "download_and_link",
    ]
    assert all(todo["prompt_ref"].startswith("https://") for todo in plan["todos_to_create"])
    assert not plan["partitions_to_remove"]
    assert (export.read_bytes(), local.read_bytes()) == before
    assert sync_songs.cmd_propose_writes(tmp_path) is None
    sync_songs.cmd_diff(tmp_path)
    sync_songs.cmd_diff(tmp_path, str(export))
    assert "Remote Artist" in capsys.readouterr().out
    result = sync_songs.fetch_missing(remote[1:])
    assert result[0]["notion_id"] == "remote-id"
    assert "Remote%20Artist%20Remote%20Song" in result[0]["songsterr_search"]


@pytest.mark.parametrize(
    "command", [None, "rebuild", "sync", "pull", "push", "diff", "propose-writes", "fetch-missing"]
)
def test_sync_cli_routes_are_local_and_missing_export_is_explicit(
    tmp_path: Path,
    command: str | None,
) -> None:
    paths.gp_dir().mkdir()
    args = [] if command is None else [command]
    expected = 1 if command == "fetch-missing" else 0
    assert sync_songs.main(args) == expected


@pytest.mark.parametrize("command", ["fetch-missing", "diff", "propose-writes"])
def test_sync_cli_reads_export_without_network(tmp_path: Path, command: str) -> None:
    export = tmp_path / "notion.json"
    export.write_text('[{"artist":"Synthetic","title":"Remote","notion_id":"page"}]')
    assert sync_songs.main([command, str(export), "--root", str(tmp_path)]) == 0


def test_candidate_balance_excludes_owned_repeats_and_overrepresented_artists() -> None:
    candidates = [
        ("New Artist", "First", "2020"),
        ("New Artist", "First", None),
        ("Owned", "Existing", None),
        ("The Beatles", "New", None),
        ("Popular", "One", None),
        ("Popular", "Two", None),
    ]
    candidates += [("Fresh", str(i), None) for i in range(8)]
    accepted, rejected = propose_songs.filter_and_balance(
        candidates,
        {propose_songs.normalize_identity("Owned", "Existing")},
        Counter({"popular": 12}),
        Counter(),
        100,
    )
    assert ("New Artist", "First", "2020") in accepted
    assert len([entry for entry in accepted if entry[0] == "Popular"]) == 1
    assert len([entry for entry in accepted if entry[0] == "Fresh"]) == 3
    assert {line.split()[0] for line in rejected} == {
        "DUP_CAND",
        "DOUBLON",
        "OVERREP",
        "ARTIST_LIM",
    }
    limited, _ = propose_songs.filter_and_balance(
        candidates, set(), Counter(), Counter(), 1, verbose=False
    )
    assert len(limited) == 1


def test_candidate_prompt_is_built_from_checked_selection_only(tmp_path: Path) -> None:
    _index(
        tmp_path,
        [
            {"artist": "Owned", "title": "Old", "file": "owned.gp", "genre": "Rock|Pop"},
            {"artist": "", "title": "skip"},
        ],
    )
    paths.liste_partitions_path().write_text("# fallback\nFallback - Old\n\ninvalid\n")
    candidates = tmp_path / "candidates_seed.txt"
    candidates.write_text(
        "# input\n1. Owned - Old (1999)\nFallback - Old\n"
        "New Artist - New Song (2020)\nSecond - Fresh\ninvalid\n"
    )
    assert propose_songs.main(["--count", "2"]) == 0
    checked = next(tmp_path.glob("extract-*_checked.txt")).read_text("utf-8")
    prompt = next(tmp_path.glob("prompt-songsterr-*.md")).read_text("utf-8")
    assert "New Artist - New Song (2020)" in checked and "Second - Fresh" in checked
    assert "Owned - Old" not in checked and "Fallback - Old" not in prompt
    assert "2. Second - Fresh" in prompt and "JAMAIS MIDI" in prompt
    assert propose_songs.parse_candidate("malformed") is None


def test_candidate_seed_and_empty_selection_do_not_emit_download_prompt(tmp_path: Path) -> None:
    assert propose_songs.main([]) == 2
    seed = tmp_path / "candidates_seed.txt"
    assert seed.exists() and not list(tmp_path.glob("prompt-*.md"))
    assert propose_songs.main([]) == 2


def test_pre_download_check_preserves_source_and_supports_dry_run(tmp_path: Path) -> None:
    tsv = _index(
        tmp_path,
        [{"file": "owned.gp", "artist": "The Café", "title": "Known", "genre": "Rock|Pop"}],
    )
    source = tmp_path / "candidates.txt"
    source.write_text("# list\n1. Cafe - Known (2000)\nNew - Fresh\nUnknown format\n")
    before = source.read_bytes()
    output = tmp_path / "checked.txt"
    args = [str(source), "--tsv", str(tsv), "--out", str(output)]
    assert check.main([*args, "--dry-run"]) == 0
    assert not output.exists()
    assert check.main(args) == 0
    result = output.read_text("utf-8")
    assert "Cafe - Known" not in result and "New - Fresh" in result
    assert "? - Unknown format" in result and source.read_bytes() == before
    assert check.load_library(tmp_path / "missing.tsv") == (set(), Counter(), Counter())


def test_songsterr_prompt_supports_cache_and_markdown_source_without_navigation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(songsterr_prompt.tempfile, "gettempdir", lambda: str(tmp_path / "cache"))
    today = date.today().isoformat()
    source = tmp_path / f"prompt-songsterr-{today}.md"
    source.write_text("header\n1. **Artist** - **First**\n> 2. Other — Second\n", encoding="utf-8")
    assert songsterr_prompt.load_songs(tmp_path, today) == [
        ("Artist", "First"),
        ("Other", "Second"),
    ]
    assert songsterr_prompt.main(["--root", str(tmp_path)]) == 0
    result = source.read_text("utf-8")
    assert "2. Other - Second" in result
    assert "control-export-gp" in result and "2 chansons" in result
    assert str(paths.gp_dir()) in result
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / "songs100.json").write_text('[["Cached", "Song"]]')
    assert songsterr_prompt.load_songs(tmp_path, today) == [("Cached", "Song")]


@pytest.mark.parametrize(
    "artist,title", [("*NSYNC", "Bye Bye Bye"), ("Star*", "Literal*"), ("Plain", "Song")]
)
@pytest.mark.parametrize("bold", [True, False])
def test_markdown_import_preserves_literal_song_identity(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    artist: str,
    title: str,
    bold: bool,
) -> None:
    monkeypatch.setattr(songsterr_prompt.tempfile, "gettempdir", lambda: str(tmp_path / "empty"))
    markup_artist = f"**{artist}**" if bold else artist
    markup_title = f"**{title}**" if bold else title
    (tmp_path / "prompt-songsterr-test.md").write_text(
        f"1. {markup_artist} - {markup_title}\n", encoding="utf-8"
    )
    assert songsterr_prompt.load_songs(tmp_path, "test") == [(artist, title)]


def test_metadata_enrichment_is_bounded_and_releases_completed_inflight_work(
    tmp_path: Path,
) -> None:
    _index(
        tmp_path,
        [
            {"artist": "Ready", "title": "Done", "file": "done.gp", "year": "2020"},
            {"artist": "Waiting", "title": "Busy", "file": "busy.gp"},
            {"artist": "Fresh", "title": "One", "file": "one.gp"},
            {"artist": "Fresh", "title": "Two", "file": "two.gp"},
            {"artist": "", "title": "Invalid", "file": "invalid.gp"},
        ],
    )
    queue = paths.notion_queue_dir()
    queue.mkdir()
    (queue / "in_flight_todos.json").write_text(
        json.dumps({"ready|done": "completed", "waiting|busy": "still-active"})
    )
    assert enrich_from_notion.main(["--max-lookups", "1"]) == 0
    pending = json.loads((queue / "pending_lookups.json").read_text("utf-8"))
    summary = json.loads((queue / "summary.json").read_text("utf-8"))
    assert [(row["artist"], row["title"]) for row in pending] == [("Fresh", "One")]
    assert summary["tsv_enriched"] == 1 and summary["pending_lookups_count"] == 1
    assert json.loads((queue / "in_flight_todos.json").read_text()) == {
        "waiting|busy": "still-active"
    }
    assert json.loads((queue / "pending_todos.json").read_text()) == []


def test_missing_enrichment_index_returns_failure_instead_of_remote_lookup(tmp_path: Path) -> None:
    assert enrich_from_notion.main([]) == 1


@pytest.mark.parametrize("dry_run", [True, False])
def test_download_move_preserves_best_copy_and_archives_inferior_duplicates(
    tmp_path: Path,
    dry_run: bool,
) -> None:
    target = paths.gp_dir()
    target.mkdir()
    downloads = paths.downloads_dir()
    downloads.mkdir()
    old = _score(tmp_path, "Artist - Song-01-01-2020.gp", b"old")
    better = downloads / "Artist - Song-01-01-2021.gp"
    better.write_bytes(b"new and larger")
    smaller = downloads / "Other - Song-01-01-2021.gp"
    smaller.write_bytes(b"x")
    existing = _score(tmp_path, "Other - Song-01-01-2020.gp", b"best existing")
    fresh = downloads / "Fresh - New.gp5"
    fresh.write_bytes(b"brand new")
    (downloads / "ignore.txt").write_text("unrelated")
    assert move_downloads.main(["--dry-run"] if dry_run else []) == (2 if dry_run else 0)
    archive = paths.doublons_archive_dir()
    if dry_run:
        assert old.read_bytes() == b"old" and better.exists() and fresh.exists()
        assert not list(archive.iterdir())
    else:
        assert not old.exists() and (target / better.name).read_bytes() == b"new and larger"
        assert existing.read_bytes() == b"best existing"
        assert (archive / old.name).read_bytes() == b"old"
        assert (archive / smaller.name).read_bytes() == b"x"
        assert (target / fresh.name).read_bytes() == b"brand new"


def test_move_handles_absent_roots_and_collision_without_overwriting(tmp_path: Path) -> None:
    assert move_downloads.main([]) == 1
    paths.gp_dir().mkdir()
    assert move_downloads.main([]) == 0
    src = tmp_path / "new.gp"
    src.write_bytes(b"new")
    dst = paths.gp_dir() / "taken.gp"
    dst.write_bytes(b"old")
    dst.with_name("taken_dup1.gp").write_bytes(b"also old")
    moved = move_downloads.safe_rename(src, dst)
    assert moved.name == "taken_dup2.gp" and moved.read_bytes() == b"new"
    assert dst.read_bytes() == b"old" and not src.exists()


@pytest.mark.parametrize("largest_first", [True, False])
def test_multiple_incoming_versions_keep_largest_and_archive_every_other_copy(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    largest_first: bool,
) -> None:
    original = _score(tmp_path, "Artist - Song-01-01-2020.gp", b"old")
    downloads = paths.downloads_dir()
    downloads.mkdir()
    larger = downloads / "Artist - Song-01-01-2021.gp"
    larger.write_bytes(b"the largest version")
    smaller = downloads / "Artist - Song-01-01-2022.gp"
    smaller.write_bytes(b"medium")
    original_iterdir = Path.iterdir

    def ordered_iterdir(folder: Path) -> Iterator[Path]:
        if folder == downloads:
            return iter([larger, smaller] if largest_first else [smaller, larger])
        return original_iterdir(folder)

    monkeypatch.setattr(Path, "iterdir", ordered_iterdir)
    assert move_downloads.main([]) == 0
    assert [(p.name, p.read_bytes()) for p in paths.gp_dir().iterdir()] == [
        (larger.name, b"the largest version")
    ]
    archived = {p.read_bytes() for p in paths.doublons_archive_dir().iterdir()}
    assert archived == {b"old", b"medium"}
    assert not original.exists() and not list(original_iterdir(downloads))


def test_drive_mirror_copies_only_missing_scores_and_keeps_remote_only_files(
    tmp_path: Path,
) -> None:
    src = paths.gp_dir()
    src.mkdir()
    dst = paths.gdrive_dir()
    assert sync_gdrive.main([]) == 0
    dst.mkdir()
    (src / "Artist - Shared.gp").write_bytes(b"local shared")
    (dst / "Artist-Shared.gp").write_bytes(b"mirror shared")
    (src / "New - Song.gp").write_bytes(b"new")
    (dst / "Remote - Only.gp").write_bytes(b"remote")
    assert sync_gdrive.main(["--dry-run"]) == 0
    assert not (dst / "New - Song.gp").exists()
    assert sync_gdrive.main([]) == 0
    assert (dst / "New - Song.gp").read_bytes() == b"new"
    assert (dst / "Artist-Shared.gp").read_bytes() == b"mirror shared"
    assert (dst / "Remote - Only.gp").read_bytes() == b"remote"


def test_archive_keeps_current_indexes_and_daily_outputs_with_immutable_snapshot(
    tmp_path: Path,
) -> None:
    today = date.today().isoformat()
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    (tmp_path / "songs_index.tsv").write_bytes(b"original index")
    current = tmp_path / f"prompt-songsterr-{today}.md"
    current.write_text("current")
    old = tmp_path / f"prompt-songsterr-{yesterday}.md"
    old.write_text("old prompt")
    (tmp_path / "prompt-songsterr-2020-99-99.md").write_text("invalid date")
    assert archive_old.main([]) == 0
    snap = paths.archive_logs_dir() / today / f"songs_index-{today}.tsv"
    assert snap.read_bytes() == b"original index"
    assert current.read_text() == "current" and not old.exists()
    assert (paths.archive_logs_dir() / yesterday / old.name).read_text() == "old prompt"
    (tmp_path / "songs_index.tsv").write_bytes(b"updated index")
    assert archive_old.main([]) == 0
    assert snap.read_bytes() == b"original index"
    old.write_text("second old prompt")
    assert archive_old.main([]) == 0
    assert (paths.archive_logs_dir() / yesterday / f"{old.stem}_1.md").read_text() == (
        "second old prompt"
    )


@pytest.mark.parametrize(
    "result,expected", [(None, ("ok", 0)), (0, ("ok", 0)), (2, ("warn", 2)), (3, ("fail", 3))]
)
def test_daily_step_normalizes_exit_status_and_logs_output(
    result: int | None,
    expected: tuple[str, int],
) -> None:
    def step(argv: list[str]) -> int | None:
        print("processed", argv[0])
        return result

    log = io.StringIO()
    assert daily_sync.run_step("synthetic", step, ["local"], log) == expected
    assert "processed local" in log.getvalue()


@pytest.mark.parametrize(
    "error", [RuntimeError("synthetic failure"), SystemExit("bad"), SystemExit(2)]
)
def test_daily_step_captures_failure_without_replaying(error: BaseException) -> None:
    calls: list[list[str]] = []

    def step(argv: list[str]) -> int:
        calls.append(argv)
        raise error

    log = io.StringIO()
    result = daily_sync.run_step("failing", step, ["local"], log)
    assert result == (
        ("warn", 2) if isinstance(error, SystemExit) and error.code == 2 else ("fail", 1)
    )
    assert calls == [["local"]] and "exit code:" in log.getvalue()


def test_daily_pipeline_continues_after_failure_and_preserves_summary(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    calls: list[list[str]] = []

    def fails(argv: list[str]) -> int:
        calls.append(argv)
        return 1

    def succeeds(argv: list[str]) -> int:
        calls.append(argv)
        return 0

    monkeypatch.setattr(
        daily_sync,
        "STEPS",
        [("move", fails, True), ("skipped", fails, False), ("later", succeeds, False)],
    )
    assert daily_sync.main(["--skip", "skipped", "--downloads", str(tmp_path / "incoming")]) == 1
    assert calls == [
        ["--target", str(paths.gp_dir()), "--downloads", str(tmp_path / "incoming")],
        ["--root", str(tmp_path)],
    ]
    output = capsys.readouterr().out
    assert "fail  move" in output and "skip  skipped" in output and "ok    later" in output
    assert list(tmp_path.glob("daily_sync-*.log"))


def test_beginner_curator_excludes_owned_and_repeated_candidates(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _index(tmp_path, [{"artist": "Owned", "title": "Song", "file": "owned.gp"}])
    monkeypatch.setattr(
        curate_beginners,
        "CANDIDATES",
        [("Owned", "Song"), ("Fresh", "New & Bright"), ("Fresh", "New & Bright")],
    )
    assert curate_beginners.main([]) == 0
    prompt = next(tmp_path.glob("prompt-songsterr-*.md")).read_text("utf-8")
    assert "Owned — Song" not in prompt and prompt.count("Fresh — New & Bright") == 1
    assert "New+%26+Bright+Fresh" in prompt
