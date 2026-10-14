"""Pixi-managed CLI for the offline workbench and passive resource collection."""

from __future__ import annotations

import json
from pathlib import Path

import click

from fretwise.devices.headrush_core.catalog import load_catalog
from fretwise.devices.headrush_core.client import CoreClient, DeviceError
from fretwise.rig_ai.errors import RigAIError
from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    decode_document,
    read_bounded,
    write_document,
)
from fretwise.rig_research.resources import collect_resources
from fretwise.rig_research.workbench import Workbench


@click.group("rig-workbench")
def rig_workbench() -> None:
    """Design candidates, simulate performance and retain listening variants."""


@rig_workbench.command("run")
@click.argument(
    "action",
    type=click.Choice(
        [
            "resources",
            "template",
            "design",
            "performance",
            "simulate",
            "evaluation",
            "compare",
            "listening",
            "evaluations",
            "qualification",
            "research-request",
            "research-import",
            "research-run",
        ]
    ),
)
@click.argument("request", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--catalog", required=True, type=click.Path(exists=True, path_type=Path))
@click.option("--store", required=True, type=click.Path(file_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def run_workbench(action: str, request: Path, catalog: Path, store: Path, output: Path) -> None:
    """Execute one strict JSON request; identical inputs retain identical variants."""
    try:
        _output_guard(output, request, catalog, store=store)
        payload = decode_document(read_bounded(request, MAX_DOCUMENT_BYTES))
        result = Workbench(store, load_catalog(catalog)).dispatch(action, payload)
        write_document(output, result)
    except (ValueError, OSError, DeviceError, RigAIError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Résultat : {output}. Aucune écriture appareil ni validation sonore.")


@rig_workbench.command("collect")
@click.option("--host", required=True, help="Adresse du Core, lectures uniquement.")
@click.option("--catalog", required=True, type=click.Path(exists=True, path_type=Path))
@click.option("--preset-module", multiple=True, help="Module exact dont lister les presets.")
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def collect_workbench(
    host: str, catalog: Path, preset_module: tuple[str, ...], output: Path
) -> None:
    """Read identity, current rig and requested preset names; never load another rig."""
    try:
        _output_guard(output, catalog)
        result = collect_resources(
            CoreClient(host=host), load_catalog(catalog), preset_modules=preset_module
        )
        write_document(output, result)
    except (ValueError, OSError, DeviceError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Inventaire passif : {output}. Contenus non lus et capacités restent inconnus.")


@rig_workbench.command("scene-evidence")
@click.argument("journal", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def export_scene_evidence(journal: Path, output: Path) -> None:
    """Audit local scene observations and export their exact scope without device I/O."""
    from fretwise.rig_research.scene_evidence import build_scene_evidence

    try:
        if output.exists() or output.is_symlink():
            raise ValueError("La sortie doit être un nouveau fichier ; aucune preuve remplacée")
        if output.resolve().is_relative_to(journal.resolve().parent):
            raise ValueError("Choisir une sortie hors du répertoire du journal")
        result = build_scene_evidence(journal)
        encoded = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        with output.open("x", encoding="utf-8") as stream:
            stream.write(encoded)
    except (ValueError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    label = "Preuves simulées" if result["mode"] == "fixture" else "Preuves observées"
    click.echo(f"{label} : {output}. Portée locale ; aucune qualification globale.")


def _output_guard(output: Path, *sources: Path, store: Path | None = None) -> None:
    target = output.resolve()
    if any(target == source.resolve() for source in sources):
        raise ValueError("La sortie ne peut pas remplacer un fichier source")
    if store is not None and target.is_relative_to(store.resolve()):
        raise ValueError("Choisir une sortie hors stockage immuable")
