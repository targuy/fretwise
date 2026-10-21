"""Offline production workflows: musical gates, local artifacts and provider boundaries."""

from __future__ import annotations

import argparse
import copy
import json
import time
from pathlib import Path

import pytest

from fretwise.gears.production import cli, llm
from fretwise.gears.production.paths import default_config_path
from fretwise.gears.production.tools import run_economic_production_batch as economic
from fretwise.gears.production.tools import run_hybrid_music_arbitration as hybrid
from fretwise.gears.production.tools import run_ollama_staged_preview as preview


@pytest.fixture
def production_config(tmp_path):
    """Use packaged musical contracts with all writable outputs in a temporary tree."""
    config = json.loads(default_config_path().read_text(encoding="utf-8"))
    config["paths"]["run_dir"] = str(tmp_path / "run")
    config["llm"].update(provider="mock", model="mock-song-v1", temperature=0)
    config["notion"]["mode"] = "dry_run"
    path = tmp_path / "config.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    return config, path


@pytest.fixture
def song_request():
    return preview.request_from_row(
        {"artist": "Offline Artist", "title": "Dry Rhythm", "album": "Test", "year": "1974"}
    )


def verdict(**changes):
    result = {
        "targetTone": "dry bright Marshall crunch with tight upper mids",
        "mustHave": ["dry close microphone", "tight upper mids"],
        "avoid": ["long ambient delay"],
        "gearClues": ["bridge humbucker", "Marshall Plexi", "4x12 cabinet"],
        "corrections": [],
        "confidence": "high",
        "needsManualReview": False,
        "agreesWithChatGPT": True,
        "agreesWithOllama": False,
        "winner": "ChatGPT",
    }
    return {**result, **changes}


def stage_results():
    """Handwritten contract examples, independent from deterministic fallback implementation."""
    return {
        "general": {
            "general": {
                "targetSound": "dry bright crunch",
                "toneProfile": "dry bright crunch",
                "idealSignalChain": "humbucker -> Plexi -> 4x12",
                "bestPossibleEquipment": [],
                "productionNotes": ["Dry recorded rhythm"],
            },
            "confidence": "high",
            "needsReview": False,
            "sources": ["Offline fixture, no audio qualification"],
            "assumptions": ["Recorded guitar part"],
        },
        "gp180": {
            "gp180": {
                "equipment": {"model": "Valeton GP-180"},
                "guitar": "Bridge humbucker",
                "output": "FRFR / headphones",
                "choicePolicy": "Closest catalog family",
                "bestMatchSummary": "Dry Plexi rhythm",
                "blocks": [
                    {
                        "order": 1,
                        "module": "NR",
                        "role": "gate",
                        "model": "Gate 1",
                        "active": True,
                        "settings": {"Threshold": -60},
                        "purpose": "Noise",
                    },
                    {
                        "order": 2,
                        "module": "AMP",
                        "role": "amp",
                        "model": "UK SLP",
                        "active": True,
                        "settings": {"Gain": 35},
                        "purpose": "Crunch",
                    },
                    {
                        "order": 3,
                        "module": "CAB/IR",
                        "role": "cabinet",
                        "model": "US 2x12",
                        "active": True,
                        "settings": {},
                        "purpose": "Cabinet",
                    },
                ],
            },
            "confidence": "medium",
            "needsReview": True,
            "warnings": ["Listening review required"],
        },
        "improvements": {
            "improvements": {"summary": "Review by ear first", "proposals": []},
            "confidence": "high",
            "needsReview": False,
            "warnings": [],
        },
    }


@pytest.fixture
def fake_providers(monkeypatch):
    """Replace provider boundary; keep actual prompts, gates, assembly and persistence."""
    calls = []
    state = {"judge": "accept", "verdict": verdict(), "fail_stages": set()}

    def request(provider, prompt, model, config, **kwargs):
        name = kwargs["schema_name"]
        calls.append((provider, name, prompt, copy.deepcopy(kwargs), config["llm"].copy()))
        if name in state["fail_stages"]:
            raise llm.LlmError(f"Offline provider failure: {name}")
        if "judge" in name:
            data = {
                "action": state["judge"],
                "finalVerdict": state["verdict"],
                "escalationReasons": ["Uncertain recorded instrument"],
            }
        elif "genre" in name:
            data = {
                "genre": " Rock ",
                "subgenres": [" Classic Rock "],
                "confidence": "high",
                "rationale": "Guitar rhythm",
            }
        elif "gp180" in name:
            data = stage_results()["gp180"]
        elif "improvements" in name:
            data = stage_results()["improvements"]
        elif "general" in name:
            data = stage_results()["general"]
        else:
            data = {"targetTone": "Dry rhythm", "confidence": "high"}
        usage = {
            "input_tokens": 1000,
            "output_tokens": 100,
            "input_tokens_details": {"cached_tokens": 400},
        }
        return copy.deepcopy(data), json.dumps(data), usage

    def claude(system_prompt, user_prompt, model, config, max_tokens=None):
        calls.append(("claude", "arbiter", user_prompt, {"max_tokens": max_tokens}, {}))
        data = verdict()
        return (
            data,
            json.dumps(data),
            {
                "input_tokens": 100,
                "output_tokens": 50,
                "cache_creation_input_tokens": 200,
                "cache_read_input_tokens": 300,
            },
        )

    monkeypatch.setattr(economic, "request_json_with_usage", request)
    monkeypatch.setattr(economic, "request_claude_cached_json", claude)
    monkeypatch.setattr(hybrid, "request_json_with_usage", request)
    monkeypatch.setattr(hybrid, "request_claude_cached_json", claude)
    monkeypatch.setattr(preview, "request_json", lambda *a, **kw: request(*a, **kw)[:2])
    monkeypatch.setattr(economic.time, "sleep", lambda _: None)
    return calls, state


def economic_args(**changes):
    values = dict(
        offset=0,
        limit=3,
        jobs=2,
        ollama_model="offline-ollama",
        openai_model="gpt-4.1-mini",
        claude_model="offline-claude",
        num_ctx=32768,
        max_retries=1,
        claude_max_tokens=700,
        openai_prompt_cache_key="offline",
        openai_prompt_cache_retention="24h",
        openai_text_verbosity="low",
        openai_reasoning_effort="",
        skip_existing=True,
        monitor=False,
        monitor_every=0.5,
    )
    return argparse.Namespace(**{**values, **changes})


def hybrid_args(**changes):
    values = vars(economic_args()) | {"chatgpt_model": "gpt-4.1-mini", "seed": 17}
    return argparse.Namespace(**{**values, **changes})


@pytest.mark.parametrize(
    "action,source", [("accept", "openai"), ("repair", "openai"), ("escalate", "claude")]
)
def test_economic_musical_gate_propagates_verdict_without_unneeded_fallback(
    production_config,
    song_request,
    fake_providers,
    tmp_path,
    action,
    source,
):
    config, _ = production_config
    calls, state = fake_providers
    state["judge"] = action
    record = economic.run_song(song_request, config, economic_args(), 7, tmp_path / "song.json")
    assert record["metadata"]["finalVerdictSource"] == source
    assert record["metadata"]["sourceIndex"] == 7
    assert record["validation"]["ok"]
    assert record["song"]["genre"] == "rock"
    assert record["song"]["year"] == 1974
    assert sum(call[0] == "claude" for call in calls) == (source == "claude")
    gp_call = next(call for call in calls if call[1] == "economic_ollama_gp180")
    assert record["finalVerdict"]["targetTone"] in gp_call[2]
    assert "UK SLP" in json.dumps(record["generated"])
    assert record["fretwiseExport"]["song"] == record["song"]
    assert record["fretwiseExport"]["musicalVerdict"] == record["finalVerdict"]
    assert record["fretwiseExport"]["validation"]["ok"]


@pytest.mark.parametrize(
    "change",
    [
        {"confidence": "low"},
        {"needsManualReview": True},
        {"targetTone": "E minor"},
        {"mustHave": []},
        {"gearClues": []},
    ],
)
def test_economic_quality_overrides_accept(
    production_config, song_request, fake_providers, tmp_path, change
):
    calls, state = fake_providers
    state["verdict"] = verdict(**change)
    record = economic.run_song(
        song_request, production_config[0], economic_args(), 1, tmp_path / "song.json"
    )
    assert record["metadata"]["finalVerdictSource"] == "claude"
    assert any(call[0] == "claude" for call in calls)


def test_economic_provider_failures_use_explicit_reviewable_local_fallbacks(
    production_config,
    song_request,
    fake_providers,
    tmp_path,
):
    _, state = fake_providers
    state["fail_stages"] = {"economic_ollama_gp180", "economic_ollama_improvements"}
    record = economic.run_song(
        song_request, production_config[0], economic_args(), 1, tmp_path / "song.json"
    )
    metadata = record["metadata"]
    assert metadata["usedLocalGp180Fallback"] and metadata["usedLocalImprovementsFallback"]
    assert record["validation"]["ok"]
    rig = record["generated"]["Ollama"]["rig"]
    assert rig["needsReview"]
    assert any("fallback" in warning.lower() for warning in rig["warnings"])
    assert {item["stage"] for item in record["timings"]} >= {
        "local_gp180_fallback",
        "local_improvements_fallback",
    }


def test_economic_semantic_retry_preserves_failure_reason(monkeypatch, production_config):
    prompts = []

    def respond(provider, prompt, model, config, **kwargs):
        prompts.append(prompt)
        result = {"genre": "unknown" if len(prompts) == 1 else "Rock", "subgenres": []}
        return result, json.dumps(result), {}

    monkeypatch.setattr(economic, "request_json_with_usage", respond)
    monkeypatch.setattr(economic.time, "sleep", lambda _: None)
    result, timing = economic.timed_json(
        "genre",
        "ollama",
        "offline",
        "Classify genre",
        production_config[0],
        {},
        normalizer=economic.normalize_genre_result,
        validator=economic.genre_semantic_errors,
    )
    assert result["genre"] == "rock"
    assert timing["attempts"] == 2
    assert "must be a musical genre" in prompts[1]
    assert len(timing["retryFailures"]) == 1


@pytest.mark.parametrize(
    "target,amp,drive,mod",
    [
        ("nasal gated fuzz", "Foxy 30TB", "Red Haze", "None"),
        ("modern heavy metal", "Recti", "Green OD", "None"),
        ("dry Marshall crunch", "UK SLP", "None", "None"),
        ("80s wide chorus", "Silver Twin", "None", "Chorus"),
        ("warm soul clean", "US Deluxe", "None", "None"),
    ],
)
def test_local_fallback_matches_gain_family_and_retains_review_requirement(
    song_request,
    target,
    amp,
    drive,
    mod,
):
    result = economic.local_gp180_fallback(
        song_request, verdict(targetTone=target, gearClues=[], mustHave=[]), "bad JSON"
    )
    blocks = {block["module"]: block for block in result["gp180"]["blocks"]}
    assert (blocks["AMP"]["model"], blocks["DST"]["model"], blocks["MOD"]["model"]) == (
        amp,
        drive,
        mod,
    )
    assert blocks["DST"]["active"] == (drive != "None")
    assert result["needsReview"]
    assert economic.gp180_semantic_errors(result) == []


def test_economic_parallel_batch_persists_complete_records_and_resume_checkpoint(
    monkeypatch,
    production_config,
    fake_providers,
    tmp_path,
    capsys,
):
    _, config_path = production_config
    songs = tmp_path / "songs.tsv"
    songs.write_text(
        "artist\ttitle\tyear\nA\tOne\t1970\nB\tTwo\t1980\nC\tThree\t1990\n", encoding="utf-8"
    )
    output = tmp_path / "economic"
    arguments = [
        "--config",
        str(config_path),
        "--input",
        str(songs),
        "--output-root",
        str(output),
        "--limit",
        "Remaining",
        "--jobs",
        "2",
        "--progress-every",
        "1",
        "--ollama-urls",
        "http://localhost:11434=1@8192,http://localhost:11435=1@16384",
    ]
    assert economic.main(arguments) == 0
    records = [json.loads(path.read_text()) for path in (output / "Songs").glob("*.json")]
    assert len(records) == 3
    assert {record["song"]["title"] for record in records} == {"One", "Two", "Three"}
    assert all(record["validation"]["ok"] for record in records)
    assert {record["metadata"]["workerNumCtx"] for record in records} <= {8192, 16384}
    checkpoint = json.loads((output / "checkpoint.json").read_text())
    assert checkpoint["nextOffset"] == 3 and checkpoint["remainingSongs"] == 0
    assert economic.main(arguments) == 0
    summary = json.loads((output / "summary.json").read_text())
    assert summary["counts"]["songsSkippedExisting"] == 3
    assert summary["counts"]["songsCompleted"] == 0
    assert economic.main(arguments + ["--resume"]) == 0
    assert json.loads((output / "summary.json").read_text())["counts"]["songsAttempted"] == 0
    assert "Skip existing" in capsys.readouterr().out


def test_economic_failed_song_keeps_checkpoint_before_failure(
    production_config,
    fake_providers,
    tmp_path,
):
    _, state = fake_providers
    state["fail_stages"] = {"economic_ollama_music_draft"}
    songs = tmp_path / "songs.tsv"
    songs.write_text("artist\ttitle\nA\tOne\nB\tTwo\n", encoding="utf-8")
    output = tmp_path / "failed"
    arguments = [
        "--config",
        str(production_config[1]),
        "--input",
        str(songs),
        "--output-root",
        str(output),
        "--limit",
        "2",
        "--max-retries",
        "0",
    ]
    assert economic.main(arguments) == 0
    summary = json.loads((output / "summary.json").read_text())
    assert summary["counts"]["songsAttempted"] == 2
    assert len(summary["errors"]) == 2
    assert json.loads((output / "checkpoint.json").read_text())["nextOffset"] == 0
    with pytest.raises(RuntimeError, match="Offline provider failure"):
        economic.main(arguments + ["--stop-on-error"])


@pytest.mark.parametrize(
    "spec,count,contexts",
    [
        ("", 3, [65536] * 3),
        ("http://localhost:1,http://localhost:2", 3, [65536] * 3),
        ("http://localhost:1=2@8192,http://localhost:2@4096", 3, [8192, 8192, 4096]),
        (" , , ", 3, [65536] * 3),
    ],
)
def test_worker_pool_yields_independent_typed_assignments(spec, count, contexts):
    workers = economic.parse_ollama_worker_pool(spec, "http://localhost:11434/api", 3, 65536)
    assert len(workers) == count
    assert [worker.num_ctx for worker in workers] == contexts
    assert all(worker.url.endswith("/api/generate") for worker in workers)
    assert len({id(worker) for worker in workers}) == count
    assert economic.summarize_worker_specs(workers)
    assert economic.parse_ollama_worker_urls("", "", 1) == ["http://localhost:11434/api/generate"]


@pytest.mark.parametrize("spec,jobs", [("", 0), ("http://localhost=0", 1), ("=2", 1)])
def test_invalid_worker_pool_refused_before_start(spec, jobs):
    with pytest.raises(ValueError):
        economic.parse_ollama_worker_pool(spec, "http://localhost", jobs, 4096)


@pytest.mark.parametrize("value,expected", [("Remaining", 7), ("all", 7), ("0", 0), ("2", 2)])
def test_quantity_and_resume_offsets(value, expected, tmp_path):
    assert economic.resolve_quantity_limit(value, 3, 10) == expected
    assert economic.resume_offset(tmp_path, 4) == 4
    checkpoint = tmp_path / "checkpoint.json"
    for contents in ("not-json", '{"nextOffset": -1}', '{"nextOffset": "5"}'):
        checkpoint.write_text(contents)
        assert economic.resume_offset(tmp_path, 4) == 4
    checkpoint.write_text('{"nextOffset": 5}')
    assert economic.resume_offset(tmp_path, 4) == 5


@pytest.mark.parametrize("value", ["", "-1", "not-a-number"])
def test_invalid_quantity_refused(value):
    with pytest.raises(ValueError, match="--limit"):
        economic.resolve_quantity_limit(value, 0, 10)


def test_schema_echo_normalization_enforces_catalog_and_genre_contract(song_request):
    raw = {
        "properties": {
            "gp180": {
                "properties": {
                    "equipment": {"type": "object"},
                    "guitar": None,
                    "output": [],
                    "blocks": [{"model": "Marshall Plexi"}, "bad block"],
                }
            }
        }
    }
    result = economic.normalize_gp180_result(raw, song_request)
    assert result["gp180"]["equipment"] == {"model": "Valeton GP-180"}
    assert result["gp180"]["guitar"] == song_request["guitar"]
    assert result["gp180"]["output"] == song_request["output"]
    assert economic.gp180_semantic_errors(result)
    assert economic.normalize_gp180_result(None, song_request) is None
    assert economic.normalize_improvements_result(None) is None
    normalized = economic.normalize_improvements_result(
        {"properties": {"improvements": {"properties": {"proposals": "not a list"}}}}
    )
    assert normalized["improvements"]["proposals"] == []
    assert economic.improvements_semantic_errors({"proposals": None})
    assert economic.genre_semantic_errors(None)
    assert economic.normalize_genre_result(None) is None
    assert economic.normalize_genre_result(
        {"genre": " Blues ", "confidence": "impossible", "subgenres": "bad"}
    ) == {"genre": "blues", "confidence": "medium", "subgenres": [], "rationale": ""}
    assert economic.should_escalate(
        {"action": "accept", "finalVerdict": verdict()}, {"title": "Isolated bass only"}
    )


def test_monitor_snapshot_detaches_workers_and_reports_running_failed_and_skipped(capsys):
    state = economic.MonitorState(total=3, offset=0, total_rows=3, started_at=time.perf_counter())
    worker = economic.WorkerState(1, "localhost:1", "http://localhost:1", 8192)
    state.workers[1] = worker
    task = {"request": {"artist": "A" * 150, "title": "One"}, "sourceIndex": 1}
    economic.mark_worker_started(state, 1, task)
    snapshot = state.snapshot()
    economic.render_monitor(snapshot)
    assert snapshot["workers"][0] is not worker
    for status in ("completed", "skipped", "error"):
        economic.mark_worker_finished(state, 1, {"status": status, "label": "A - One"}, 2)
    assert (worker.completed, worker.skipped, worker.failed) == (1, 1, 1)
    assert worker.average_seconds() == 2
    state.stop_requested = True
    economic.render_monitor_loop(state, 0.5)
    assert "SongsGears production monitor" in capsys.readouterr().out
    assert economic.format_duration(0) == "--"


def test_hybrid_arbitration_drives_both_generators_and_agreement_summary(
    production_config,
    song_request,
    fake_providers,
):
    calls, _ = fake_providers
    args = hybrid_args()
    record = hybrid.run_song(song_request, production_config[0], args)
    assert set(record["generated"]) == {"ChatGPT", "Ollama"}
    for generated in record["generated"].values():
        assert generated["rig"]["toneProfile"] == verdict()["targetTone"]
    assert record["comparison"]["gp180ModelOverlap"] == ["Gate 1", "UK SLP", "US 2x12"]
    assert len(calls) == 7
    summary = hybrid.new_summary(args)
    for chatgpt, ollama in ((True, True), (True, False), (False, True), (False, False)):
        row = copy.deepcopy(record)
        row["comparison"]["claudeAgreement"].update(
            agreesWithChatGPT=chatgpt, agreesWithOllama=ollama
        )
        hybrid.update_summary(summary, row)
    hybrid.finalize_summary(summary)
    assert summary["counts"]["songsCompleted"] == 4
    assert summary["rates"]["claudeAgreedWithBoth"] == 0.25
    assert summary["rates"]["claudeAgreedWithChatGPT"] == 0.5
    assert summary["cache"]["readInputTokens"] == 1200
    assert "Winner" in hybrid.format_song_result(record, "local.json")
    assert "Claude cost/song" in hybrid.format_summary(summary)
    empty = hybrid.new_summary(args)
    hybrid.finalize_summary(empty)
    assert empty["rates"] == {}


def test_hybrid_main_seeded_local_outputs_and_error_policy(
    production_config, fake_providers, tmp_path
):
    songs = tmp_path / "songs.csv"
    songs.write_text("artist,title\nA,One\nB,Two\n", encoding="utf-8")
    output = tmp_path / "hybrid"
    arguments = [
        "--config",
        str(production_config[1]),
        "--input",
        str(songs),
        "--output-root",
        str(output),
        "--limit",
        "1",
        "--seed",
        "17",
    ]
    assert hybrid.main(arguments) == 0
    paths = list((output / "seed_17_n1").glob("*.json"))
    summary = json.loads(next(path for path in paths if path.name == "summary.json").read_text())
    assert summary["counts"]["songsCompleted"] == 1
    fake_providers[1]["fail_stages"] = {"hybrid_music"}
    assert hybrid.main(arguments) == 0
    summary = json.loads((output / "seed_17_n1/summary.json").read_text())
    assert len(summary["errors"]) == 1
    with pytest.raises(llm.LlmError):
        hybrid.main(arguments + ["--stop-on-error"])


def test_usage_cost_estimates_separate_cache_models_and_unknown_rates():
    summary = {
        "counts": {"songsCompleted": 2},
        "timings": [
            {
                "provider": "openai",
                "stage": "judge",
                "model": "gpt-4.1-mini-2025-04-14",
                "usage": {
                    "input_tokens": 1000000,
                    "output_tokens": 100000,
                    "input_tokens_details": {"cached_tokens": 500000},
                },
            },
            {
                "provider": "openai",
                "stage": "judge",
                "model": "unknown-model",
                "usage": {
                    "prompt_tokens": 100,
                    "completion_tokens": 10,
                    "prompt_tokens_details": {"cached_tokens": 10},
                },
            },
            {
                "provider": "claude",
                "stage": "arbitration",
                "model": "offline",
                "usage": {
                    "input_tokens": 1000000,
                    "output_tokens": 100000,
                    "cache_creation_input_tokens": 100000,
                    "cache_read_input_tokens": 200000,
                    "server_tool_use": {"ignored": 1},
                },
            },
        ],
    }
    costs = hybrid.estimate_openai_cost(summary)
    rates = hybrid.OPENAI_RATES_PER_MTOK["gpt-4.1-mini"]
    expected = 0.5 * rates["input"] + 0.5 * rates["cached_input"] + 0.1 * rates["output"]
    assert costs["usageTokens"]["totalCostUsd"] == pytest.approx(expected)
    assert costs["unknownModels"] == ["unknown-model"]
    assert costs["costPerCompletedSongUsd"] == pytest.approx(expected / 2)
    assert costs["byStage"]["judge"]["inputTokens"] == 1000100
    assert hybrid.estimate_claude_sonnet_cost(summary)["totalClaudeCostUsd"] > 0
    assert hybrid.cached_input_tokens({"input_tokens_details": []}) == 0


@pytest.mark.parametrize("provider", ["ollama", "openai", "claude"])
def test_preview_three_stages_write_reviewable_provider_outputs(
    provider,
    production_config,
    fake_providers,
    tmp_path,
    capsys,
):
    songs = tmp_path / "songs.tsv"
    songs.write_text("artist\ttitle\tyear\nA\tDry song\tbad\n", encoding="utf-8")
    output = tmp_path / "preview"
    arguments = [
        "--config",
        str(production_config[1]),
        "--input",
        str(songs),
        "--provider",
        provider,
        "--output-root",
        str(output),
        "--limit",
        "1",
        "--max-tokens",
        "500",
        "--general-reference-chars",
        "200",
        "--gp180-reference-chars",
        "200",
        "--improvements-reference-chars",
        "200",
    ]
    assert preview.main(arguments) == 0
    path = next((output / preview.provider_display_name(provider)).glob("*.json"))
    record = json.loads(path.read_text())
    assert record["rig"]["song"]["year"] is None
    assert record["rig"]["confidence"] == "medium"
    assert record["rig"]["needsReview"]
    assert len(record["timings"]["requests"]) == 3
    assert "Step 3/3" in capsys.readouterr().out
    with pytest.raises(SystemExit, match="No songs selected"):
        preview.main(arguments + ["--offset", "5"])


def test_preview_reference_fallback_and_timing_contract(monkeypatch):
    monkeypatch.setattr(preview, "load_skill_stage", lambda *a: (_ for _ in ()).throw(ValueError()))
    monkeypatch.setattr(preview, "load_gp180_allowed_catalog", lambda *a: "")
    reference = preview.stage_reference({}, "general", 80)
    assert "truncat" in reference.lower()
    assert "UK" in preview.gp180_allowed_catalog({})
    assert preview.bounded_reference("general", "short", 0) == "short"
    assert preview.default_provider({}) == "ollama"
    assert (
        preview.default_model({"llm": {"provider": "claude", "model": "custom"}}, "claude")
        == "custom"
    )
    assert preview.default_model({}, "openai") == "gpt-4.1-mini"
    assert preview.lowest_confidence([]) == "unknown"
    stats = preview.TimingStats()
    assert stats.summary()["all"]["count"] == 0
    stats.add_many([{"stage": "general", "seconds": 1}, {"stage": "general", "seconds": 3}])
    assert stats.summary()["stages"]["general"] == {"count": 2, "avg_seconds": 2, "last_seconds": 3}
    assert preview.song_output_filename({"artist": "AC/DC", "title": "Été?"}) == "AC_DC__Ete.json"


def test_cli_mock_batch_recommend_and_render_only_stay_local(production_config, tmp_path, capsys):
    config, config_path = production_config
    songs = tmp_path / "songs.tsv"
    songs.write_text(
        "artist\ttitle\tstatus\tskip_existing\nA\tOne\t\t\nB\tTwo\tdone\t1\n", encoding="utf-8"
    )
    run = Path(config["paths"]["run_dir"])
    assert (
        cli.main(
            [
                "run",
                "--config",
                str(config_path),
                "--input",
                str(songs),
                "--provider",
                "mock",
                "--model",
                "mock-song-v1",
                "--limit",
                "1",
            ]
        )
        == 0
    )
    rig_lines = (run / "rigs.jsonl").read_text(encoding="utf-8").splitlines()
    assert len(rig_lines) == 1
    source_rigs = tmp_path / "source.jsonl"
    source_rigs.write_text("\n" + "\n".join(rig_lines) + "\n", encoding="utf-8")
    assert (
        cli.main(
            ["run", "--config", str(config_path), "--input", str(source_rigs), "--render-only"]
        )
        == 0
    )
    assert len((run / "rigs.jsonl").read_text().splitlines()) == 1
    assert (
        cli.main(
            [
                "recommend",
                "--config",
                str(config_path),
                "--artist",
                "C",
                "--song",
                "Three",
                "--year",
                "bad",
                "--write-notion",
            ]
        )
        == 0
    )
    assert len((run / "rigs.jsonl").read_text().splitlines()) == 2
    assert (run / "notion_payloads.jsonl").exists()
    assert "Notion result" in capsys.readouterr().out


def test_cli_prompt_and_stage_assembly_preserve_inputs_and_require_dependencies(
    production_config,
    tmp_path,
    capsys,
):
    common = [
        "--config",
        str(production_config[1]),
        "--artist",
        "A",
        "--song",
        "One",
        "--year",
        "1974",
    ]
    output = tmp_path / "nested/prompt.txt"
    assert cli.main(["prompt", *common, "--output", str(output)]) == 0
    assert "One" in output.read_text(encoding="utf-8")
    assert cli.main(["prompt", *common]) == 0
    paths = {}
    for name, data in stage_results().items():
        path = tmp_path / f"{name}.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        paths[name] = str(path)
    for stage in ("general", "gp180", "improvements"):
        arguments = ["prompt-stage", *common, "--stage", stage]
        if stage != "general":
            with pytest.raises(SystemExit, match="--general-json"):
                cli.main(arguments)
            arguments += ["--general-json", paths["general"]]
        if stage == "improvements":
            with pytest.raises(SystemExit, match="--gp180-json"):
                cli.main(arguments)
            arguments += ["--gp180-json", paths["gp180"]]
        assert cli.main(arguments) == 0
    assembled = tmp_path / "nested/assembled.json"
    assert (
        cli.main(
            [
                "assemble-stages",
                *common,
                "--general-json",
                paths["general"],
                "--gp180-json",
                paths["gp180"],
                "--improvements-json",
                paths["improvements"],
                "--output",
                str(assembled),
            ]
        )
        == 0
    )
    rig = json.loads(assembled.read_text())
    assert rig["confidence"] == "medium" and rig["needsReview"]
    assert rig["song"]["year"] == 1974
    assert cli._safe_int("") is None
    assert cli._lowest_confidence([]) == "unknown"
    assert "One" in capsys.readouterr().out


@pytest.mark.parametrize("provider", ["ollama", "openai", "claude"])
def test_llm_provider_request_shapes_and_usage_are_adapted_without_transport(
    monkeypatch,
    production_config,
    provider,
):
    calls = []
    monkeypatch.setenv("OPENAI_API_KEY", "offline-test-only")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "offline-test-only")

    def transport(url, body, headers):
        calls.append((url, body, headers))
        if provider == "ollama":
            return {"response": '{"ok":true}', "prompt_eval_count": 9, "eval_count": 3}
        if provider == "openai":
            return {
                "output": [{"content": [{"type": "output_text", "text": '{"ok":true}'}]}],
                "usage": {"input_tokens": 9},
            }
        return {
            "content": [
                {"type": "text", "text": '{"ok":true}'},
                {"type": "tool_use", "name": "ignored"},
            ]
        }

    monkeypatch.setattr(llm, "_post_json", transport)
    parsed, _, usage = llm.request_json_with_usage(
        provider.upper(),
        "Offline prompt",
        "offline-model",
        production_config[0],
        output_schema={"type": "object"},
        schema_name="contract",
        ollama_options={"num_ctx": 8192},
        openai_options={
            "prompt_cache_key": "cache",
            "prompt_cache_retention": "24h",
            "text_verbosity": "low",
            "reasoning_effort": "minimal",
        },
    )
    assert parsed == {"ok": True}
    body = calls[0][1]
    assert body["model"] == "offline-model"
    if provider == "ollama":
        assert body["stream"] is False and body["options"]["num_ctx"] == 8192
        assert usage["eval_count"] == 3
    elif provider == "openai":
        assert body["text"]["format"]["name"] == "contract"
        assert body["reasoning"] == {"effort": "minimal"}
        assert usage == {"input_tokens": 9}
    else:
        assert usage == {} and body["max_tokens"] > 0


def test_llm_missing_credentials_and_cached_claude_boundary(monkeypatch, production_config):
    for key in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY"):
        monkeypatch.delenv(key, raising=False)
    for provider in ("openai", "claude", "invalid"):
        with pytest.raises(llm.LlmError):
            llm.request_json_with_usage(provider, "offline", "model", production_config[0])
    with pytest.raises(llm.LlmError, match="ANTHROPIC_API_KEY"):
        llm.request_claude_cached_json("system", "user", "model", production_config[0])
    monkeypatch.setenv("ANTHROPIC_API_KEY", "offline-test-only")

    def transport(url, body, headers):
        assert body["system"][0]["cache_control"] == {"type": "ephemeral"}
        assert body["max_tokens"] == 77
        return {
            "content": [{"type": "text", "text": '{"verdict":"review"}'}],
            "usage": {"cache_read_input_tokens": 10},
        }

    monkeypatch.setattr(llm, "_post_json", transport)
    result, _, usage = llm.request_claude_cached_json(
        "system", "user", "model", production_config[0], max_tokens=77
    )
    assert result == {"verdict": "review"} and usage["cache_read_input_tokens"] == 10
