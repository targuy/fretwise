"""Check a saved catalog against the live write contract using GETs only.

Firmware versions identify catalog provenance, not compatibility. Module ids
and parameter encodings must still match before loading or editing any rig.
"""

from __future__ import annotations

from fretwise.devices.headrush_core.catalog import Catalog, ParamSchema, parse_blocks
from fretwise.devices.headrush_core.client import DeviceError, DeviceTransport
from fretwise.devices.headrush_core.plan import Plan


def _same_encoding(saved: ParamSchema, live: ParamSchema) -> bool:
    """Compare writable semantics, excluding current values and UI defaults."""
    return (
        saved.type == live.type
        and saved.minimum == live.minimum
        and saved.maximum == live.maximum
        and saved.options == live.options
        and (saved.normalize_algo or 0) == (live.normalize_algo or 0)
        and saved.grid == live.grid
        and saved.unit_format == live.unit_format
        and saved.read_only == live.read_only
        # A selector's browser filter and root decide which library a path names:
        # a firmware that moved either one would select from somewhere else.
        and saved.file_type == live.file_type
        and saved.start_path == live.start_path
    )


def catalog_compatibility_errors(
    transport: DeviceTransport, catalog: Catalog, plan: Plan | None = None,
) -> list[str]:
    """Return catalog incompatibilities or read failures, without any mutation.

    Check the product and every existing positional module id. New ids appended
    to the table are harmless. When a plan is supplied, also check the encoding
    of each block parameter it will write, file selectors included: their browser
    filter and root must still match the catalog the paths were resolved against.
    No firmware equality shortcut or persistent compatibility cache is used: each
    application checks afresh.
    """
    try:
        product = transport.properties("/Evil/API/Rigs").get("product")
        if not catalog.product or product != catalog.product:
            return [
                f"Produit HeadRush incompatible avec le catalogue : "
                f"{product!r} (attendu {catalog.product!r})."
            ]
        modules = transport.properties("/Evil/API/Blocks").get("ModuleTypes")
        if not isinstance(modules, list) or not modules or not catalog.module_types:
            return ["Compatibilité du catalogue non vérifiable : liste des modules absente."]
        if tuple(modules[:len(catalog.module_types)]) != catalog.module_types:
            return [
                "Les identifiants des modules ont changé : actualiser le catalogue "
                "avant l'envoi."
            ]
        if plan is None:
            return []

        errors: list[str] = []
        for step in plan.steps:
            if step.kind == "routing":
                # Firmware 5.2 Core metadata: integer 0..9, first option S = serial.
                meta = transport.meta(step.path)
                routing = (meta.get("properties") or {}).get("Routing")
                if (step.path != "/Evil/Engine/Patch/Chain" or step.payload != {"Routing": 0}
                        or not isinstance(routing, dict) or routing.get("type") != "integer"
                        or routing.get("minimum") != 0 or routing.get("maximum") != 9
                        or routing.get("readOnly", False) is not False
                        or (routing.get("x-options") or {}).get("strings", [])[:1] != ["S"]):
                    errors.append("Contrat de routage série HeadRush absent ou incompatible.")
                continue
            if step.kind not in {"put", "file"} or not step.path.startswith("/Evil/Engine/Patch/"):
                continue
            saved_block = catalog.block(step.path.rsplit("/", 1)[-1])
            meta = transport.meta(step.path)
            properties = meta.get("properties")
            if not isinstance(properties, dict) or not properties:
                errors.append(f"Métadonnées indisponibles pour {step.path} : envoi refusé.")
                continue
            live_blocks = parse_blocks({step.path: {"meta": meta}})
            live_block = live_blocks[0] if live_blocks else None
            for name in step.payload:
                saved = saved_block.param(name) if saved_block else None
                live = live_block.param(name) if live_block else None
                if saved is None or live is None or not _same_encoding(saved, live):
                    errors.append(
                        f"Le contrat du paramètre {step.path.rsplit('/', 1)[-1]}.{name} "
                        "a changé ou est absent : actualiser le catalogue avant l'envoi."
                    )
        return errors
    except DeviceError as exc:
        return [f"Compatibilité du catalogue non vérifiable : {exc}"]
