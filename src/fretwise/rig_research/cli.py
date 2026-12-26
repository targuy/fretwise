"""CLI entry point for explicit, offline musical research dossiers."""

from pathlib import Path
from typing import cast

import click

from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    assemble_dossier,
    decode_document,
    read_bounded,
    write_document,
)
from fretwise.rig_research.guitar_pro import build_song_context


@click.command("rig-dossier")
@click.argument("source", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--artist", required=True)
@click.option("--title", required=True)
@click.option("--version", default=None, help="Version studio/live de référence.")
@click.option("--part", default=None, help="Partie et rôle du guitariste.")
@click.option("--track-id", type=int, default=None, help="Identifiant source, pas index de liste.")
@click.option("--reference-url", default=None)
@click.option("--evidence", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def rig_dossier(
    source: Path, artist: str, title: str, version: str | None, part: str | None,
    track_id: int | None, reference_url: str | None, evidence: Path | None, output: Path,
) -> None:
    """Build an offline dossier. Omit TRACK-ID to list tracks before choosing one."""
    try:
        if output.resolve() == source.resolve() or (
            evidence is not None and output.resolve() == evidence.resolve()
        ):
            raise ValueError("La sortie ne peut pas remplacer un fichier source")
        context = build_song_context(source, artist=artist, title=title, version=version,
                                     part=part, track_id=track_id, reference_url=reference_url)
        proof = (decode_document(read_bounded(evidence, MAX_DOCUMENT_BYTES))
                 if evidence is not None else None)
        document = assemble_dossier(context, proof)
        write_document(output, document)
    except (ValueError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    for track in cast(list[dict[str, object]], context["tracks"]):
        click.echo(f"Piste {track['sourceTrackId']} : {track['name']} ({track['kind']})")
    click.echo(f"Dossier : {output} ; aucune qualification matérielle ou sonore.")
