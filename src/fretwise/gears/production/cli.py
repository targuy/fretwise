import argparse
import csv
import json
import os
import sys
from collections.abc import Callable, Iterator, Sequence
from typing import Protocol, cast

from .env import load_project_env
from .llm import build_prompt, build_stage_prompt, generate_rig
from .notion import NotionClient
from .render import notion_payload
from .schema import load_json
from .skills import (
    gp180_stage_brief,
    load_gp180_allowed_catalog,
    load_skill_prompt,
    load_skill_stage,
    resolve_data_path,
)

JsonObject = dict[str, object]


class SongPageClient(Protocol):
    def create_song_page(self, profile: JsonObject, payload: JsonObject) -> JsonObject: ...


def _as_dict(value: object) -> JsonObject:
    if not isinstance(value, dict):
        return {}
    return {key: cast(object, item) for key, item in value.items() if isinstance(key, str)}


def _as_list(value: object) -> list[object]:
    if not isinstance(value, list):
        return []
    return [cast(object, item) for item in value]


def _load_json_object(path: str) -> JsonObject:
    loader = cast(Callable[[str], object], load_json)
    value = loader(path)
    if not isinstance(value, dict):
        raise ValueError(f"Expected JSON object in {path}")
    return _as_dict(value)


def _load_environment(working_dir: str, base_dir: str) -> None:
    loader = cast(Callable[[str, str], object], load_project_env)
    loader(working_dir, base_dir)


def _notion_client(config: JsonObject, run_dir: str) -> SongPageClient:
    factory = cast(Callable[[JsonObject, str], SongPageClient], NotionClient)
    return factory(config, run_dir)


def _config_text(value: object, default: str) -> str:
    return value if isinstance(value, str) and value else default


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate guitar rig Notion pages from songs.")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("run", help="Run a batch")
    run.add_argument("--config", required=True)
    run.add_argument("--input", required=True)
    run.add_argument("--provider", choices=["mock", "ollama", "openai", "claude"])
    run.add_argument("--model")
    run.add_argument("--limit", type=int)
    run.add_argument(
        "--render-only", action="store_true", help="Skip LLM and read rigs JSONL from --input"
    )
    recommend = sub.add_parser("recommend", help="Generate one rig recommendation")
    recommend.add_argument("--config", required=True)
    recommend.add_argument("--song", required=True)
    recommend.add_argument("--artist", required=True)
    recommend.add_argument("--album", default="")
    recommend.add_argument("--year")
    recommend.add_argument("--equipment", default="Valeton GP-180")
    recommend.add_argument("--guitar", default="Default electric guitar")
    recommend.add_argument("--output", default="FRFR / headphones")
    recommend.add_argument("--provider", choices=["mock", "ollama", "openai", "claude"])
    recommend.add_argument("--model")
    recommend.add_argument("--write-notion", action="store_true")
    prompt = sub.add_parser("prompt", help="Print or save the exact LLM prompt for one rig request")
    prompt.add_argument("--config", required=True)
    prompt.add_argument("--song", required=True)
    prompt.add_argument("--artist", required=True)
    prompt.add_argument("--album", default="")
    prompt.add_argument("--year")
    prompt.add_argument("--equipment", default="Valeton GP-180")
    prompt.add_argument("--guitar", default="Default electric guitar")
    prompt.add_argument("--output-system", default="FRFR / headphones")
    prompt.add_argument("--output")
    prompt_stage = sub.add_parser("prompt-stage", help="Print or save one staged LLM prompt")
    prompt_stage.add_argument("--config", required=True)
    prompt_stage.add_argument(
        "--stage", required=True, choices=["general", "gp180", "improvements"]
    )
    prompt_stage.add_argument("--song", required=True)
    prompt_stage.add_argument("--artist", required=True)
    prompt_stage.add_argument("--album", default="")
    prompt_stage.add_argument("--year")
    prompt_stage.add_argument("--equipment", default="Valeton GP-180")
    prompt_stage.add_argument("--guitar", default="Default electric guitar")
    prompt_stage.add_argument("--output-system", default="FRFR / headphones")
    prompt_stage.add_argument("--general-json", help="JSON output from the general stage")
    prompt_stage.add_argument("--gp180-json", help="JSON output from the GP-180 stage")
    prompt_stage.add_argument("--output")
    assemble = sub.add_parser(
        "assemble-stages", help="Assemble staged JSON outputs into one rig JSON"
    )
    assemble.add_argument("--config", required=True)
    assemble.add_argument("--song", required=True)
    assemble.add_argument("--artist", required=True)
    assemble.add_argument("--album", default="")
    assemble.add_argument("--year")
    assemble.add_argument("--equipment", default="Valeton GP-180")
    assemble.add_argument("--guitar", default="Default electric guitar")
    assemble.add_argument("--output-system", default="FRFR / headphones")
    assemble.add_argument("--general-json", required=True)
    assemble.add_argument("--gp180-json", required=True)
    assemble.add_argument("--improvements-json", required=True)
    assemble.add_argument("--output")
    args = parser.parse_args(argv)
    if args.command == "run":
        return run_batch(args)
    if args.command == "recommend":
        return recommend_rig(args)
    if args.command == "prompt":
        return print_prompt(args)
    if args.command == "prompt-stage":
        return print_stage_prompt(args)
    if args.command == "assemble-stages":
        return assemble_stages(args)
    return 2


def run_batch(args: argparse.Namespace) -> int:
    base_dir = os.path.dirname(os.path.abspath(args.config))
    _load_environment(os.getcwd(), base_dir)
    config = _load_json_object(args.config)
    llm_config = _as_dict(config.get("llm"))
    paths = _as_dict(config.get("paths"))
    batch = _as_dict(config.get("batch"))
    provider = _config_text(args.provider or llm_config.get("provider"), "mock")
    model = _config_text(args.model or llm_config.get("model"), "mock-song-v1")
    raw_limit = args.limit if args.limit is not None else batch.get("limit")
    if raw_limit is not None and (not isinstance(raw_limit, int) or isinstance(raw_limit, bool)):
        raise ValueError("batch.limit must be an integer")
    limit: int | None = raw_limit
    run_dir = _abs(base_dir, _config_text(paths.get("run_dir"), "sample_run"))
    os.makedirs(run_dir, exist_ok=True)
    _reset_file(os.path.join(run_dir, "notion_payloads.jsonl"))
    _reset_file(os.path.join(run_dir, "rigs.jsonl"))
    skill_prompt = load_skill_prompt(base_dir, config)
    allowed_catalog = load_gp180_allowed_catalog(base_dir, config)
    schema_path = paths.get("schema")
    if not isinstance(schema_path, str):
        raise ValueError("paths.schema must be a string")
    schema = _load_json_object(resolve_data_path(base_dir, schema_path))
    notion = _notion_client(config, run_dir)
    rows = _load_rigs(args.input) if args.render_only else _load_songs(args.input)
    count = 0
    for row in rows:
        if limit is not None and count >= limit:
            break
        rig = (
            row
            if args.render_only
            else generate_rig(provider, model, row, skill_prompt, schema, config, allowed_catalog)
        )
        payload = notion_payload(rig, config)
        result = notion.create_song_page(rig, payload)
        _append_jsonl(os.path.join(run_dir, "rigs.jsonl"), rig)
        song = _as_dict(rig.get("song"))
        print(
            f"{song.get('artist')} - {song.get('title')} -> "
            f"{result.get('id')} {result.get('url', '')}"
        )
        count += 1
    print(f"Done. Processed {count} item(s). Run dir: {run_dir}")
    return 0


def recommend_rig(args: argparse.Namespace) -> int:
    base_dir = os.path.dirname(os.path.abspath(args.config))
    _load_environment(os.getcwd(), base_dir)
    config = _load_json_object(args.config)
    llm_config = _as_dict(config.get("llm"))
    paths = _as_dict(config.get("paths"))
    provider = _config_text(args.provider or llm_config.get("provider"), "mock")
    model = _config_text(args.model or llm_config.get("model"), "mock-song-v1")
    run_dir = _abs(base_dir, _config_text(paths.get("run_dir"), "sample_run"))
    os.makedirs(run_dir, exist_ok=True)
    skill_prompt = load_skill_prompt(base_dir, config)
    allowed_catalog = load_gp180_allowed_catalog(base_dir, config)
    schema_path = paths.get("schema")
    if not isinstance(schema_path, str):
        raise ValueError("paths.schema must be a string")
    schema = _load_json_object(resolve_data_path(base_dir, schema_path))
    request: JsonObject = {
        "artist": args.artist,
        "title": args.song,
        "album": args.album,
        "year": args.year,
        "equipment": args.equipment,
        "guitar": args.guitar,
        "output": args.output,
        "mode": "best_match",
    }
    rig = generate_rig(provider, model, request, skill_prompt, schema, config, allowed_catalog)
    _append_jsonl(os.path.join(run_dir, "rigs.jsonl"), rig)
    if args.write_notion:
        notion = _notion_client(config, run_dir)
        payload = notion_payload(rig, config)
        result = notion.create_song_page(rig, payload)
        print(f"Notion result: {result.get('id')} {result.get('url', '')}")
    print(json.dumps(rig, ensure_ascii=False, indent=2))
    return 0


def print_prompt(args: argparse.Namespace) -> int:
    base_dir = os.path.dirname(os.path.abspath(args.config))
    _load_environment(os.getcwd(), base_dir)
    config = _load_json_object(args.config)
    skill_prompt = load_skill_prompt(base_dir, config)
    allowed_catalog = load_gp180_allowed_catalog(base_dir, config)
    paths = _as_dict(config.get("paths"))
    schema_path = paths.get("schema")
    if not isinstance(schema_path, str):
        raise ValueError("paths.schema must be a string")
    schema = _load_json_object(resolve_data_path(base_dir, schema_path))
    request: JsonObject = {
        "artist": args.artist,
        "title": args.song,
        "album": args.album,
        "year": args.year,
        "equipment": args.equipment,
        "guitar": args.guitar,
        "output": args.output_system,
        "mode": "best_match",
    }
    prompt_text = build_prompt(request, skill_prompt, schema, allowed_catalog)
    if args.output:
        output_dir = os.path.dirname(args.output)
        if output_dir:
            os.makedirs(output_dir, exist_ok=True)
        with open(args.output, "w", encoding="utf-8") as f:
            f.write(prompt_text)
            f.write("\n")
        print(args.output)
    else:
        print(prompt_text)
    return 0


def print_stage_prompt(args: argparse.Namespace) -> int:
    base_dir = os.path.dirname(os.path.abspath(args.config))
    _load_environment(os.getcwd(), base_dir)
    config = _load_json_object(args.config)
    request = _request_from_args(args)
    stage_id = {
        "general": "general_rig",
        "gp180": "gp180_translation",
        "improvements": "nam_ir_replacement",
    }[args.stage]
    reference = (
        gp180_stage_brief()
        if args.stage == "gp180"
        else load_skill_stage(base_dir, config, stage_id)
    )
    previous: JsonObject = {}
    if args.stage in ("gp180", "improvements"):
        if not args.general_json:
            raise SystemExit("--general-json is required for gp180 and improvements stages")
        previous["general_result"] = _load_json_object(args.general_json)
    if args.stage == "improvements":
        if not args.gp180_json:
            raise SystemExit("--gp180-json is required for improvements stage")
        previous["gp180_result"] = _load_json_object(args.gp180_json)
    allowed_catalog = load_gp180_allowed_catalog(base_dir, config) if args.stage == "gp180" else ""
    prompt_text = build_stage_prompt(args.stage, request, reference, previous, allowed_catalog)
    _write_or_print(prompt_text, args.output)
    return 0


def assemble_stages(args: argparse.Namespace) -> int:
    base_dir = os.path.dirname(os.path.abspath(args.config))
    _load_environment(os.getcwd(), base_dir)
    request = _request_from_args(args)
    general_result = _load_json_object(args.general_json)
    gp180_result = _load_json_object(args.gp180_json)
    improvements_result = _load_json_object(args.improvements_json)
    general = _as_dict(general_result.get("general", general_result))
    gp180 = _as_dict(gp180_result.get("gp180", gp180_result))
    improvements = _as_dict(improvements_result.get("improvements", improvements_result))
    confidence = _lowest_confidence(
        [
            general_result.get("confidence", "unknown"),
            gp180_result.get("confidence", "unknown"),
            improvements_result.get("confidence", "unknown"),
        ]
    )
    rig = {
        "rigName": f"{request['artist']} - {request['title']} - "
        f"{_as_dict(gp180.get('equipment')).get('model', request['equipment'])}",
        "song": {
            "artist": request["artist"],
            "title": request["title"],
            "album": request.get("album", ""),
            "year": _safe_int(request.get("year")),
        },
        "equipment": gp180.get("equipment", {"model": request["equipment"]}),
        "guitar": gp180.get("guitar", request["guitar"]),
        "output": gp180.get("output", request["output"]),
        "toneProfile": general.get("toneProfile", general.get("targetSound", "")),
        "status": "draft",
        "confidence": confidence,
        "signalChainSummary": gp180.get("bestMatchSummary", general.get("idealSignalChain", "")),
        "blocks": gp180.get("blocks", []),
        "general": general,
        "gp180": gp180,
        "improvements": improvements,
        "assumptions": general_result.get("assumptions", []),
        "warnings": _as_list(gp180_result.get("warnings"))
        + _as_list(improvements_result.get("warnings")),
        "sources": general_result.get("sources", []),
        "createdFrom": "generated",
        "needsReview": any(
            [
                general_result.get("needsReview", True),
                gp180_result.get("needsReview", True),
                improvements_result.get("needsReview", True),
            ]
        ),
    }
    _write_or_print(json.dumps(rig, ensure_ascii=False, indent=2), args.output)
    return 0


def _request_from_args(args: argparse.Namespace) -> JsonObject:
    return {
        "artist": args.artist,
        "title": args.song,
        "album": args.album,
        "year": args.year,
        "equipment": args.equipment,
        "guitar": args.guitar,
        "output": args.output_system,
        "mode": "best_match",
    }


def _write_or_print(text: str, output: str | None) -> None:
    if output:
        output_dir = os.path.dirname(output)
        if output_dir:
            os.makedirs(output_dir, exist_ok=True)
        with open(output, "w", encoding="utf-8") as f:
            f.write(text)
            f.write("\n")
        print(output)
    else:
        print(text)


def _load_songs(path: str) -> Iterator[JsonObject]:
    with open(path, encoding="utf-8-sig", newline="") as f:
        sample = f.read(4096)
        f.seek(0)
        delimiter = _detect_delimiter(path, sample)
        for row in csv.DictReader(f, delimiter=delimiter):
            if row.get("status", "").lower() in ("done", "generated", "published") and row.get(
                "skip_existing"
            ):
                continue
            yield {
                key: _clean(value)
                for key, value in row.items()
                if key is not None
            }


def _load_rigs(path: str) -> Iterator[JsonObject]:
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                value = json.loads(line)
                if not isinstance(value, dict):
                    raise ValueError(f"Expected a JSON object in {path}")
                yield _as_dict(value)


def _append_jsonl(path: str, item: object) -> None:
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(item, ensure_ascii=False) + "\n")


def _reset_file(path: str) -> None:
    if os.path.exists(path):
        os.remove(path)


def _abs(base_dir: str, path: str) -> str:
    return path if os.path.isabs(path) else os.path.join(base_dir, path)


def _clean(value: str | None) -> str:
    if value is None:
        return ""
    return value.strip()


def _detect_delimiter(path: str, sample: str) -> str:
    if path.lower().endswith(".tsv"):
        return "\t"
    try:
        return csv.Sniffer().sniff(sample, delimiters=",\t;").delimiter
    except csv.Error:
        return ","


def _lowest_confidence(values: Sequence[object]) -> str:
    order = {"unknown": 0, "low": 1, "medium": 2, "medium/high": 3, "high": 4}
    normalized = [str(value).lower() for value in values if value]
    if not normalized:
        return "unknown"
    return min(normalized, key=lambda value: order.get(value, 0))


def _safe_int(value: object) -> int | None:
    try:
        if value is None or value == "":
            return None
        if isinstance(value, (str, int, float)):
            return int(value)
        return None
    except (TypeError, ValueError, OverflowError):
        return None


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
