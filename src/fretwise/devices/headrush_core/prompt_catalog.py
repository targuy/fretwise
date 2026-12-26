"""Render only catalog choices the current binding importer can express.

The catalog describes the device, not every capability of FretWise's importer.
In particular, file selectors and reversed bounds on a non-linear curve cannot
currently be written through ``device_value``. Keep those gaps visible without
inventing data.
"""

from __future__ import annotations

import json
import re

from fretwise.devices.headrush_core.catalog import BlockSchema, Catalog, ParamSchema
from fretwise.devices.headrush_core.params import LINEAR

OFFERED_CATEGORIES = (
    "Amp", "Cab", "Clone", "Overdrive", "Distortion", "Eq", "Compressor",
    "Delay", "Reverb", "Chorus", "Phaser", "Vib", "Filter", "Pitch",
    "Dynamics", "Utility",
)

_PLUMBING = frozenset({
    "PreGain", "PostGain", "PresetName", "Colour", "In-Bus", "Doubling",
    "DoubleMode", "Balance", "Width", "StereoAmp", "FileMissing", "Tails",
})
_PRINTF_NUMBER = re.compile(r"%(?!%)[-+ #0]*\d*(?:\.\d+)?[fFeEgGdi]")

#: Most library paths one prompt may enumerate. Beyond this the offer is dropped
#: rather than truncated: a cut list reads as permission to guess a name.
MAX_PROMPT_FILES = 500


def offered_modules(catalog: Catalog) -> tuple[str, ...]:
    """Return selectable guitar modules in stable category order."""
    return tuple(dict.fromkeys(
        module
        for category in OFFERED_CATEGORIES
        for module in catalog.category_blocks.get(category, ())
        if catalog.block(module) is not None and catalog.module_type_id(module) is not None
    ))


def _visible(block: BlockSchema, param: ParamSchema) -> bool:
    if param.read_only or param.name in _PLUMBING or param.name.startswith("Slt"):
        return False
    # A suffix 2 alone is insufficient: Bit2 and EQ band 2 are real controls.
    doubled_channel = (
        param.name.endswith("2") and block.param("Doubling") is not None
        and block.param(param.name[:-1]) is not None
    )
    return not doubled_channel


def _unsupported_reason(param: ParamSchema) -> str:
    if not param.is_writable_safely:
        return "conversion non prise en charge"
    if param.is_file:
        return "sélecteur de fichier : à déclarer dans `files`, pas dans `params`"
    if param.type == "boolean" or param.options:
        return ""
    if param.type not in {"number", "integer"}:
        return "chaîne non prise en charge par le binding"
    if param.minimum is None or param.maximum is None:
        return "bornes absentes du catalogue"
    # A descending linear range (ReValver Cab Proximity, 3 to -3) is converted
    # exactly; only a descending non-linear curve is left unqualified.
    if param.minimum > param.maximum and (param.normalize_algo or LINEAR) != LINEAR:
        return "bornes inversées sur une courbe non linéaire, refusées par le convertisseur"
    return ""


def writable_params(block: BlockSchema) -> tuple[ParamSchema, ...]:
    """Return parameters with an explicit representation accepted by the importer."""
    return tuple(
        param for param in block.params
        if _visible(block, param) and not _unsupported_reason(param)
    )


def file_selectors(block: BlockSchema) -> tuple[ParamSchema, ...]:
    """Return the library selectors of a block, in catalog order."""
    return tuple(param for param in block.params if param.is_file and not param.read_only)


def library_section(catalog: Catalog, inventory: dict[str, object] | None) -> str:
    """Render the selectable library files, or say plainly that none is offered.

    Only files the inventory listed are offered, and the whole list is rendered:
    a truncated list is an invitation to invent a name, so an inventory too large
    for one prompt disables the offer instead of being cut.
    """
    selectors: dict[int, list[str]] = {}
    roots: dict[int, set[str]] = {}
    for module in offered_modules(catalog):
        block = catalog.block(module)
        assert block is not None
        for param in file_selectors(block):
            assert param.file_type is not None
            selectors.setdefault(param.file_type, []).append(f"{module}.{param.name}")
            roots.setdefault(param.file_type, set()).add(str(param.start_path))
    head = ["### Fichiers de la bibliothèque de l'appareil", ""]
    if not selectors:
        return "\n".join(
            head
            + [
                "Aucun sélecteur de fichier n'est décrit par ce catalogue : il a été "
                "généré avant la lecture de `fileType`/`startPath`, ou aucun bloc proposé "
                "n'en possède. Ne déclare pas de champ `files`. N'ajoute pas un bloc "
                "dépendant d'un fichier sans confirmation de son chargement dans le rig "
                "de départ ; propose un modèle interne et explique la substitution dans `why`."
            ]
        )
    listed: dict[int, list[str]] = {}
    captured = ""
    if isinstance(inventory, dict):
        captured = str(inventory.get("capturedAt", ""))
        entries = inventory.get("entries")
        for entry in entries if isinstance(entries, list) else []:
            if not isinstance(entry, dict) or entry.get("kind") != "file":
                continue
            file_type, path = entry.get("fileType"), entry.get("path")
            if (
                isinstance(file_type, int)
                and not isinstance(file_type, bool)
                and file_type in selectors
                and isinstance(path, str)
            ):
                listed.setdefault(file_type, []).append(path)
    if not listed:
        return "\n".join(
            head
            + [
                "Aucun inventaire de fichiers n'accompagne ce prompt : la sélection d'une "
                "capture ou d'une IR n'est pas proposée. Ne déclare pas de champ `files`. "
                "Un bloc qui dépend d'un fichier arriverait vide ; propose un modèle interne "
                "et explique la substitution dans `why`."
            ]
        )
    total = sum(len(paths) for paths in listed.values())
    if total > MAX_PROMPT_FILES:
        return "\n".join(
            head
            + [
                f"L'inventaire fourni liste {total} fichiers, au-delà des "
                f"{MAX_PROMPT_FILES} que ce prompt peut énumérer sans le tronquer. "
                "La sélection de fichier n'est donc pas proposée : restreindre les racines "
                "relevées, puis régénérer ce prompt. Ne déclare pas de champ `files`."
            ]
        )
    lines = head + [
        "Une capture ou une IR se déclare dans `files`, à côté de `params`, par le nom "
        "exact de son sélecteur :",
        "",
        '`"files": {"<sélecteur>": "<chemin listé ci-dessous>"}`',
        "",
        "Ces chemins sont ceux relevés sur l'appareil. Un chemin absent de ces listes fait "
        "refuser le document entier : aucune bibliothèque extérieure n'est accessible, et "
        "aucun nom ne se devine. Un sélecteur n'est jamais écrit dans `params`.",
        "",
    ]
    if captured:
        lines += [f"Inventaire relevé le {captured}.", ""]
    for file_type in sorted(listed):
        paths = sorted(listed[file_type])
        where = ", ".join(sorted(roots.get(file_type, set())))
        lines.append(
            f"**Filtre {file_type}** — racine `{where}` — sélecteurs "
            f"{', '.join(sorted(selectors[file_type]))} — {len(paths)} fichiers :"
        )
        lines += [f"- `{path}`" for path in paths]
        lines.append("")
    lines += [
        "Ces listes ne disent rien du rôle d'une capture (ampli seul ou chaîne complète), "
        "de sa qualité, de sa calibration ni de son coût de calcul. Choisis d'après le nom "
        "et explique ce choix dans `why` ; ne présente pas une capture comme celle de "
        "l'ampli d'origine.",
    ]
    return "\n".join(lines)


def _enum_references(catalog: Catalog) -> dict[tuple[str, ...], str]:
    references: dict[tuple[str, ...], str] = {}
    for module in offered_modules(catalog):
        block = catalog.block(module)
        assert block is not None
        for param in writable_params(block):
            # device_value accepts booleans before checking their option labels.
            if param.options and param.type != "boolean":
                references.setdefault(param.options, f"{module}.{param.name}")
    return references


def catalog_vocabulary(catalog: Catalog) -> str:
    """Render exact modules and complete, deduplicated enumeration labels."""
    offered = frozenset(offered_modules(catalog))
    lines = ["### Blocs disponibles (noms EXACTS, par catégorie)", ""]
    for category in OFFERED_CATEGORIES:
        modules = [name for name in catalog.category_blocks.get(category, ()) if name in offered]
        if modules:
            lines.append(f"- **{category}** : {', '.join(modules)}")
    lines += ["", "### Énumérations complètes", "",
              "Chaque référence ci-dessous contient tous ses choix. Une même liste est "
              "partagée quand plusieurs paramètres ont exactement les mêmes valeurs.", ""]
    for options, reference in _enum_references(catalog).items():
        lines.append(f"- `{reference}` : {json.dumps(options, ensure_ascii=False)}")
    return "\n".join(lines)


def _number(value: float) -> str:
    # Preserve fractional bounds: rounding Resampling to six digits falls outside
    # the importer's tolerance at the lower boundary.
    return str(int(value)) if float(value).is_integer() else repr(value)


def block_parameters(catalog: Catalog) -> str:
    """Render importable controls and explicit catalog/importer limitations."""
    references = _enum_references(catalog)
    lines = [
        "### Paramètres de chaque bloc (noms EXACTS)", "",
        "N'écris que les paramètres proposés ici. Nombres en unités d'affichage; "
        "true/false pour les booléens; libellés exacts pour les enums. Une plage sans unité "
        "n'autorise pas à inventer des Hz, dB ou %. Les paramètres d'un même bloc peuvent "
        "dépendre du modèle sélectionné : cette dépendance n'est pas décrite par ce catalogue.",
        "",
    ]
    unsupported: list[str] = []
    for module in offered_modules(catalog):
        block = catalog.block(module)
        assert block is not None
        bits = []
        for param in writable_params(block):
            if param.type == "boolean":
                bits.append(f"{param.name} (true/false)")
            elif param.options:
                bits.append(f"{param.name} (voir `{references[param.options]}`)")
            else:
                assert param.minimum is not None and param.maximum is not None
                unit = _PRINTF_NUMBER.sub("", param.unit_format or "").replace("%%", "%")
                unit = " ".join(unit.split())
                bounds = f"{_number(param.minimum)} à {_number(param.maximum)}"
                bits.append(f"{param.name} [{bounds}]{(' ' + unit) if unit else ''}")
        if bits:
            lines.append(f"- **{module}** : {', '.join(bits)}")
        for param in block.params:
            reason = _unsupported_reason(param)
            if _visible(block, param) and reason:
                unsupported.append(f"`{module}.{param.name}` ({reason})")
    if unsupported:
        lines += ["", "### Paramètres non proposés à l'import", "",
                  "; ".join(unsupported) + "."]
    lines += [
        "",
        "Un paramètre omis n'est pas remis à zéro : la création part de `#FW - SCRATCH`, "
        "la correction du rig existant, et seules les valeurs demandées sont écrites. "
        "Leurs valeurs actuelles ne sont pas incluses ici. Explicite les réglages utiles "
        "à la cible sans inventer les paramètres actifs; signale les contrôles non vérifiés "
        "dans `why` sous À TESTER.",
    ]
    return "\n".join(lines)


def example_params(catalog: Catalog, module: str) -> dict[str, str | float]:
    """Return a small example whose names and values come from this catalog."""
    block = catalog.block(module)
    if block is None:
        return {}
    params: dict[str, str | float] = {}
    for param in writable_params(block):
        if param.name == "Type" and param.options and param.type != "boolean":
            params[param.name] = param.options[0]
        elif param.name in {"GainA", "Master"}:
            if param.minimum is not None and param.maximum is not None:
                params[param.name] = (param.minimum + param.maximum) / 2
    return params
