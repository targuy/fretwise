"""Pixi-managed workbench, passive collection and explicit bounded RAM application."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import cast

import click

from fretwise.devices.headrush_core.catalog import load_catalog
from fretwise.devices.headrush_core.client import CoreClient, CoreWriteClient, DeviceError
from fretwise.rig_ai.errors import RigAIError
from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    decode_document,
    read_bounded,
    write_document,
)
from fretwise.rig_research.history import object_fields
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


@rig_workbench.command("template-from-snapshot")
@click.argument("dossier_id")
@click.argument("snapshot", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--catalog", required=True, type=click.Path(exists=True, path_type=Path))
@click.option("--store", required=True, type=click.Path(file_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def template_from_snapshot(
    dossier_id: str,
    snapshot: Path,
    catalog: Path,
    store: Path,
    output: Path,
) -> None:
    """Import an archived base into a reviewable brief; never contact a device."""
    try:
        if output.exists() or output.is_symlink():
            raise ValueError("La sortie doit être un nouveau fichier")
        _output_guard(output, snapshot, catalog, store=store)
        source = decode_document(read_bounded(snapshot, MAX_DOCUMENT_BYTES))
        result = Workbench(store, load_catalog(catalog)).snapshot_template(dossier_id, source)
        encoded = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        with output.open("x", encoding="utf-8") as stream:
            stream.write(encoded)
    except (ValueError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Base à réviser : {output}. Aucun clonage, accès appareil ni validation sonore.")


@rig_workbench.command("import-tone3000")
@click.argument("resource_id")
@click.option(
    "--library", required=True, type=click.Path(exists=True, file_okay=False, path_type=Path),
)
@click.option(
    "--sidecar", required=True, multiple=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
)
@click.option("--catalog", required=True, type=click.Path(exists=True, path_type=Path))
@click.option("--store", required=True, type=click.Path(file_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def import_tone3000(
    resource_id: str,
    library: Path,
    sidecar: tuple[Path, ...],
    catalog: Path,
    store: Path,
    output: Path,
) -> None:
    """Verify selected existing NAM/IR files; no login, download, installation or device access."""
    try:
        if output.exists() or output.is_symlink():
            raise ValueError("La sortie doit être un nouveau fichier")
        _output_guard(output, catalog, *sidecar, store=store)
        if output.resolve().is_relative_to(library.resolve()):
            raise ValueError("Choisir une sortie hors bibliothèque TONE3000")
        result = Workbench(store, load_catalog(catalog)).import_tone3000_assets(
            resource_id, library_root=library, sidecars=tuple(path.absolute() for path in sidecar),
        )
        encoded = json.dumps(
            result, ensure_ascii=False, separators=(",", ":"), allow_nan=False,
        ).encode("utf-8")
        if len(encoded) > MAX_DOCUMENT_BYTES:
            raise ValueError("Résultat trop volumineux ; artefacts conservés dans l'atelier")
        with output.open("xb") as stream:
            stream.write(encoded)
    except (ValueError, OSError, DeviceError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Fichiers locaux vérifiés : {output}. Présence sur le Core non établie.")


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


@rig_workbench.command("native-prepare")
@click.argument("source_kind", type=click.Choice(["candidate", "loaded-rig"]))
@click.argument("source_id")
@click.option("--resource-id", required=True)
@click.option("--candidate-id")
@click.option("--configuration-id")
@click.option(
    "--observation",
    multiple=True,
    required=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
)
@click.option("--scene-journal", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--addressing-archive", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--catalog", required=True, type=click.Path(exists=True, path_type=Path))
@click.option("--store", required=True, type=click.Path(file_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def prepare_native(
    source_kind: str,
    source_id: str,
    resource_id: str,
    candidate_id: str | None,
    configuration_id: str | None,
    observation: tuple[Path, ...],
    scene_journal: Path | None,
    addressing_archive: Path | None,
    catalog: Path,
    store: Path,
    output: Path,
) -> None:
    """Calculate a native preview from immutable local inputs; never contact a device."""
    try:
        if len(observation) != 2:
            raise ValueError("Fournir exactement deux --observation")
        if (scene_journal is None) == (addressing_archive is None):
            raise ValueError("Choisir exclusivement --scene-journal ou --addressing-archive")
        if source_kind == "candidate" and addressing_archive is not None:
            raise ValueError("--addressing-archive réservé à loaded-rig ; candidat non adapté")
        if output.exists() or output.is_symlink():
            raise ValueError("La sortie doit être un nouveau fichier")
        sources = [p for p in (scene_journal, addressing_archive, *observation) if p is not None]
        _output_guard(output, catalog, *sources, store=store)
        for proof in sources:
            if output.resolve().is_relative_to(proof.resolve().parent):
                raise ValueError("Choisir une sortie hors répertoires de preuves")
        bench = Workbench(store, load_catalog(catalog))
        pair = (observation[0], observation[1])
        if source_kind == "candidate":
            assert scene_journal is not None
            if candidate_id is None or configuration_id is None:
                raise ValueError("--candidate-id et --configuration-id requis")
            result = bench.native_candidate(
                source_id,
                candidate_id,
                configuration_id,
                resource_id,
                observations=pair,
                scene_journal=scene_journal,
            )
        else:
            if candidate_id is not None or configuration_id is not None:
                raise ValueError("Un rig chargé ne référence pas un candidat musical")
            result = bench.native_intent(
                source_id,
                resource_id,
                observations=pair,
                scene_journal=scene_journal,
                addressing_archive=addressing_archive,
            )
        for pin in cast(list[dict[str, object]], result["proofFiles"]):
            proof_path = Path(str(pin["path"])).resolve()
            if proof_path.name in (
                "operator-log.json",
                "journal.json",
            ) and output.resolve().is_relative_to(proof_path.parent):
                raise ValueError("Choisir une sortie hors répertoires de preuves transitives")
        encoded = json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        with output.open("x", encoding="utf-8") as stream:
            stream.write(encoded)
    except (ValueError, OSError, DeviceError) as exc:
        raise click.ClickException(str(exc)) from exc
    label = (
        "Préparation refusée" if result["status"] == "refused" else "Aperçu calculé hors appareil"
    )
    click.echo(f"{label} : {output}. Non appliqué ; aucune autorisation ni qualification globale.")


@rig_workbench.command("native-application-prepare")
@click.argument("performance_id")
@click.option("--resource-id", required=True)
@click.option(
    "--observation", multiple=True, required=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
)
@click.option(
    "--addressing-archive", required=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
)
@click.option("--catalog", required=True, type=click.Path(exists=True, path_type=Path))
@click.option("--store", required=True, type=click.Path(file_okay=False, path_type=Path))
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def prepare_application(
    performance_id: str,
    resource_id: str,
    observation: tuple[Path, ...],
    addressing_archive: Path,
    catalog: Path,
    store: Path,
    output: Path,
) -> None:
    """Prepare the observed Scratch subset from immutable artifacts, without device I/O."""
    from fretwise.rig_research.scene_qualification import MAX_BYTES

    try:
        if len(observation) != 2:
            raise ValueError("Fournir exactement deux --observation")
        if output.exists() or output.is_symlink():
            raise ValueError("La sortie doit être un nouveau fichier")
        sources = [catalog, addressing_archive, *observation]
        _output_guard(output, *sources, store=store)
        for proof in sources[1:]:
            if output.resolve().is_relative_to(proof.resolve().parent):
                raise ValueError("Choisir une sortie hors répertoires de preuves")
        plan = Workbench(store, load_catalog(catalog)).native_application(
            performance_id, resource_id,
            observations=(observation[0], observation[1]),
            addressing_archive=addressing_archive,
        )
        for pin in cast(list[dict[str, object]], plan["proofFiles"]):
            proof = Path(str(pin["path"])).resolve()
            if output.resolve() == proof or (
                proof.name in ("journal.json", "operator-log.json")
                and output.resolve().is_relative_to(proof.parent)
            ):
                raise ValueError("Choisir une sortie hors preuves transitives")
        encoded = json.dumps(
            plan, ensure_ascii=False, separators=(",", ":"), allow_nan=False,
        ).encode("utf-8")
        if len(encoded) > MAX_BYTES:
            raise ValueError("Plan RAM trop volumineux ; aucune sortie créée")
        with output.open("xb") as stream:
            stream.write(encoded)
    except (ValueError, OSError, DeviceError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(f"Plan RAM à autoriser : {output}. Aucun accès appareil ; non appliqué.")


@rig_workbench.command("native-apply")
@click.option("--plan", required=True, type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option(
    "--authorization", required=True,
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
)
@click.option("--journal-root", required=True, type=click.Path(file_okay=False, path_type=Path))
@click.option(
    "--host", required=True, help="Core visé par l'accord exact ; aucune découverte réseau.",
)
def apply_application(plan: Path, authorization: Path, journal_root: Path, host: str) -> None:
    """Apply one explicitly authorized RAM plan; no save, load, foot press or retry."""
    from fretwise.rig_research.native_application import (
        CoreNativeApplicationTransport,
        NativeApplicationAuthorization,
        apply_native_application,
        decode_native_application_plan,
        validate_native_application_plan,
    )
    from fretwise.rig_research.scene_qualification import MAX_BYTES

    try:
        document = decode_native_application_plan(read_bounded(plan, MAX_BYTES))
        errors = validate_native_application_plan(document)
        if errors:
            raise ValueError("\n".join(errors))
        consent = object_fields(
            decode_document(read_bounded(authorization, MAX_DOCUMENT_BYTES)),
            "review_hash scope put_count ram_only_confirmed operator", "authorization",
        )
        if (
            consent["review_hash"] != document["reviewHash"]
            or consent["scope"] != "native_scene_ram_application"
            or type(consent["put_count"]) is not int
            or consent["put_count"] not in (0, 1)
            or consent["ram_only_confirmed"] is not True
            or not isinstance(consent["operator"], str)
            or not consent["operator"].strip()
        ):
            raise ValueError("Accord exact du plan RAM requis")
        auth = NativeApplicationAuthorization(
            review_hash=cast(str, consent["review_hash"]),
            scope=consent["scope"],
            put_count=consent["put_count"],
            ram_only_confirmed=True,
            operator=consent["operator"],
        )
        reader = CoreClient(host=host, timeout=4)
        writer = CoreWriteClient(host=host, timeout=4)
        transport = CoreNativeApplicationTransport(reader, writer, document)
        result = apply_native_application(
            plan, journal_root=journal_root, authorization=auth, transport=transport,
        )
    except (ValueError, OSError, DeviceError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(json.dumps(result, ensure_ascii=False, allow_nan=False))
    if result["state"] == "unknown":
        raise click.ClickException("Application arrêtée ; résultat inconnu, aucune répétition.")


@rig_workbench.command("campaign-record")
@click.option(
    "--archive", required=True, type=click.Path(exists=True, file_okay=False, path_type=Path),
    help="Répertoire d'archive de la campagne ; lu seulement.",
)
@click.option("--id", "campaign_id", required=True, help="Identifiant de campagne à admettre.")
@click.option("--output", required=True, type=click.Path(dir_okay=False, path_type=Path))
def build_campaign(archive: Path, campaign_id: str, output: Path) -> None:
    """Derive the admissible record of an archived write campaign; no device access."""
    from fretwise.rig_research.campaign_admission import build_campaign_record, campaign_summary

    try:
        _output_guard(output, archive)
        if output.resolve().is_relative_to(archive.resolve()):
            raise ValueError("Choisir une sortie hors de l'archive décrite")
        record = build_campaign_record(archive, campaign_id=campaign_id)
        write_document(output, record)
        summary = campaign_summary(record)
        # The admission pins the file as written, not a recomputed canonical form:
        # a later hand edit must change the pin even when the content is equivalent.
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
    except (ValueError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(json.dumps(summary, ensure_ascii=False, indent=1, allow_nan=False))
    click.echo(
        f"Descripteur écrit : {output}. Empreinte de fichier à inscrire dans "
        f"campaign_admissions.json après revue : {digest}"
    )


@rig_workbench.command("campaign-verify")
@click.option(
    "--record", required=True, type=click.Path(exists=True, dir_okay=False, path_type=Path),
)
@click.option(
    "--archive", type=click.Path(file_okay=False, path_type=Path),
    help="Archive à relire ; absente, la vérification des octets reste impossible.",
)
def verify_campaign(record: Path, archive: Path | None) -> None:
    """Load an admitted campaign record and rehash its archive when still present."""
    from fretwise.rig_research.campaign_admission import (
        campaign_summary,
        load_campaign,
        verify_campaign_archive,
    )

    try:
        document = load_campaign(record)
        report = (
            verify_campaign_archive(document, archive)
            if archive is not None
            else {"status": "absent", "campaignId": document["id"]}
        )
    except (ValueError, OSError) as exc:
        raise click.ClickException(str(exc)) from exc
    click.echo(
        json.dumps(
            {"summary": campaign_summary(document), "archive": report},
            ensure_ascii=False, indent=1, allow_nan=False,
        )
    )
    if report["status"] != "verified":
        click.echo(
            f"Octets non vérifiés ({report['status']}) : le descripteur reste admis, "
            "l'archive n'est pas relue."
        )


def _output_guard(output: Path, *sources: Path, store: Path | None = None) -> None:
    target = output.resolve()
    if any(target == source.resolve() for source in sources):
        raise ValueError("La sortie ne peut pas remplacer un fichier source")
    if store is not None and target.is_relative_to(store.resolve()):
        raise ValueError("Choisir une sortie hors stockage immuable")
