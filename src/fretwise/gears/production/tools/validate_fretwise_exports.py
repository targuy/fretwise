import argparse
import json
from collections import Counter
from collections.abc import Sequence
from pathlib import Path
from typing import cast

from fretwise.gears.production.fretwise_export import validate_fretwise_export
from fretwise.gears.production.paths import default_production_root


def _as_record(value: object) -> dict[str, object]:
    if isinstance(value, dict) and all(isinstance(key, str) for key in value):
        return cast(dict[str, object], value)
    raise TypeError("export document must be a JSON object")


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate SongsGears Fretwise exports.")
    parser.add_argument(
        "--input-dir",
        default=str(default_production_root() / "Songs"),
        help="Verbose batch output dir (default: <repo>/exports/gears_production/Songs).",
    )
    parser.add_argument("--pattern", default="*.json")
    parser.add_argument("--source-from", type=int, default=None)
    parser.add_argument("--source-to", type=int, default=None)
    args = parser.parse_args(argv)

    paths = sorted(Path(args.input_dir).glob(args.pattern))
    checked = 0
    failures: list[dict[str, object]] = []
    empty_genre: list[str] = []
    genres: Counter[str] = Counter()

    for path in paths:
        data = _as_record(json.loads(path.read_text(encoding="utf-8")))
        metadata = _as_record(data.get("metadata", {}))
        source_index = metadata.get("sourceIndex")
        if args.source_from is not None and (
            not isinstance(source_index, int) or source_index < args.source_from
        ):
            continue
        if args.source_to is not None and (
            not isinstance(source_index, int) or source_index > args.source_to
        ):
            continue

        checked += 1
        song = _as_record(data.get("song", {}))
        genre_value = song.get("genre") or ""
        genre = genre_value if isinstance(genre_value, str) else str(genre_value)
        genres[genre] += 1
        if not genre:
            empty_genre.append(path.name)

        export_data = _as_record(data.get("fretwiseExport") or {})
        validation = _as_record(validate_fretwise_export(export_data))
        if not validation.get("ok"):
            failures.append({"file": path.name, "validation": validation})

    result = {
        "checked": checked,
        "emptyGenreCount": len(empty_genre),
        "fretwiseValidationFailedCount": len(failures),
        "topGenres": genres.most_common(25),
        "emptyGenreExamples": empty_genre[:10],
        "failureExamples": failures[:10],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 1 if failures or empty_genre or checked == 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
