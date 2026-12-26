"""Shared prompt and validation for authoring a HeadRush Core rig.

The manual flow follows :mod:`fretwise.gears.verify`: the user copies a prompt
into their LLM and pastes its response. The optional server-side API flow uses
the same prompt and validates its returned JSON with the same domain checks.
Neither flow sends the result to the instrument automatically.

What differs from the GP-180 version, and why it matters: the prompt is
**generated from the device's own catalog**, so the model is handed the exact
block names, the exact enumeration labels and the real ranges of this firmware —
not a prose list written by hand. The GP-180 prompt was grounded in a Notion dump
that lists blocks this device does not have (``Blue Comp``, ``Tube Scream``,
``Klone``, ``Cry Baby Wah``), which is exactly the class of hallucination that
becomes dangerous once the output drives hardware.

Validation is deliberately harsh. A pasted document goes through
:func:`fretwise.devices.headrush_core.plan.build_plan`, which rejects an unknown
module, an invalid enum label, an out-of-range value, a duplicated module type
and an ordering violation. A sheet a human reads can survive being a bit wrong;
a document that writes into an amplifier cannot.
"""

from __future__ import annotations

import json
from copy import deepcopy

# Existing binding documents contain heterogeneous JSON values. Runtime shape
# checks below preserve that public API while rejecting malformed provider input.
from typing import Any

from fretwise.devices.headrush_core.binding_contract import (
    MAX_SCENES,
    BindingContractError,
    decode_binding_json,
    unsupported_binding_fields,
    validate_binding_document,
)
from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.devices.headrush_core.chain import FREE_SLOTS, FROZEN_HEAD, REVERB_SLOT
from fretwise.devices.headrush_core.plan import BINDING_SCHEMA_VERSION, GENERATED_PREFIX, build_plan
from fretwise.devices.headrush_core.prompt_catalog import (
    block_parameters,
    catalog_vocabulary,
    example_params,
    library_section,
    offered_modules,
)
from fretwise.devices.headrush_core.scenes import MAX_LABEL


class PromptError(ValueError):
    """The pasted response is not a usable rig document."""

    def __init__(self, message: str, *, repair_allowed: bool = True) -> None:
        """Classify failures whose correction would risk discarding user intent."""
        super().__init__(message)
        self.repair_allowed = repair_allowed


def _layout_rules() -> str:
    """Describe the current importer's layout, not a universal hardware restriction."""
    head = "\n".join(
        f"| {slot} | {role} | figé |" for slot, role in sorted(FROZEN_HEAD.items())
    )
    return f"""### Emplacement des blocs

Ce profil est imposé par l'importeur FretWise actuel, inspiré d'un corpus de rigs.
Ce n'est pas une restriction universelle du HeadRush. Un seul bloc par rôle figé;
Amp et Clone se partagent le slot 6. La queue conserve l'ordre fourni.

| Slot | Rôle | |
|---|---|---|
{head}
| {min(FREE_SLOTS)}–{max(FREE_SLOTS)} | libres : EQ, modulation, volume, delay, pitch | au choix |
| {REVERB_SLOT} | réverbe | figé |

Tu n'écris PAS les numéros de slot : FretWise applique ce placement. Un ordre
historique différent peut donc nécessiter une adaptation à expliquer dans `why`.
Ne répète pas un module. N'invente pas de jumeau avec un suffixe « 2 » : son nom
doit être fourni par le catalogue et son rôle doit tenir dans ce profil.
Deux amplis ou deux réverbes se disputent leur slot figé, même si l'appareil
possède leurs types d'instances. N'ajoute aucun effet pour remplir un slot."""


def _scene_rules() -> str:
    """Describe what a scene is on this device and what FretWise compiles of it."""
    return f"""### Scènes au pied

Une scène décrit **l'état visé de plusieurs blocs pour un rappel au pied**. Elle
sert à tenir un couplet, un refrain et un solo dans le même rig. Le rappel
physique répété reste à qualifier sur l'appareil. La continuité des
queues de delay et de réverbération reste à qualifier à l'écoute sur l'appareil ;
ne promets aucune transition sans coupure sur la seule base de ces états.

Déclare-les dans `scenes`, à la racine du document :

```text
"scenes": [
  {{"name": "Couplet", "why": "son de base du morceau", "on": [], "off": ["BBD Delay"]}},
  {{"name": "Solo", "why": "ressortir : niveau et espace", "on": ["BBD Delay"], "off": []}}
]
```

Règles de compilation :

1. `on` et `off` ne contiennent que des **noms de modules déjà présents dans
   `blocks`**. Un module absent de la chaîne fait rejeter le document. N'écris
   jamais un numéro de slot : le placement est décidé par FretWise.
2. **Un module non listé n'est pas touché** par la scène : c'est le `No Change` de
   l'appareil. Conséquence à ne pas rater — **tout module qu'une scène modifie doit
   apparaître dans toutes les autres**, sinon le retour au couplet laisse traîner le
   delay du solo. Une omission de ce type fait rejeter le document : aucun état
   n'est complété silencieusement. Inutile en revanche de lister les blocs
   qu'aucune scène ne touche (ampli, baffle, réverbération de fond).
3. Un même module ne peut pas être à la fois dans `on` et dans `off`.
4. Une scène doit changer au moins un bloc.
5. `name` est le texte lu sur la bande de boutons : au plus {MAX_LABEL} caractères,
   et viser court (« Couplet », « Solo », « Clean »).
6. Au plus {MAX_SCENES} scènes. La proposition de disposition suppose **Stomp** :
   cinq accès par banque, maintien du bouton 1 pour changer de banque. L'ordre
   exact assignation/banque/bouton reste **non qualifié**, pas une consigne d'appui.
   En **Hybrid**, seuls les trois boutons centraux sont disponibles : ne présente
   pas cette disposition Stomp comme directement jouable en Hybrid. FretWise ne
   vérifie ni ne change le mode global. **Reste à cinq** sauf raison musicale.
7. Déclare un booléen `params.On` **explicite pour chaque module piloté par les
   scènes**. La première scène doit correspondre exactement à ces états de
   départ : toute omission ou contradiction fait rejeter le document. Les
   paramètres omis conservent leur état courant ; aucun défaut catalogue n'est
   supposé pour inventer le son de base.

Conception musicale attendue :

- Nomme par **fonction musicale**, pas par numéro de mesure : « Couplet »,
  « Refrain », « Solo », « Pont », « Clean ».
- **Réutilise** une scène quand un passage revient. Un deuxième couplet ne mérite
  pas une nouvelle scène ; un pont identique au couplet non plus.
- Si les parties du morceau ne sont pas documentées, propose les **variations
  habituelles** pour ce genre de rig — par exemple un son de base, un solo avec
  plus de niveau et d'espace, un son clair — et dis-le dans `why` comme ADAPTATION.
- Un « solo plus fort » se règle par le niveau, pas par plus de saturation.
  Ce réglage de niveau n'est pas compilé par les scènes : signale-le dans `why`
  comme À TESTER plutôt que de forcer du gain.

Ce que les scènes **ne compilent pas**, et qu'il ne faut donc pas demander :
rappel de preset par scène, bascule Doubling ou Path, messages MIDI de scène,
second état sur un même bouton, couleur, et mode momentané. Ces fonctions
existent sur l'appareil mais ne sont pas écrites par FretWise."""


def build_rig_prompt(
    artist: str,
    title: str,
    catalog: Catalog,
    *,
    existing: dict[str, Any] | None = None,
    guidance: str = "",
    file_inventory: dict[str, Any] | None = None,
) -> str:
    """Build the prompt the user pastes into their own LLM.

    Args:
        artist: Song artist.
        title: Song title.
        catalog: Catalog generated from the target device — the source of every
            legal name in the prompt.
        existing: A previous binding to correct rather than start from scratch.
        guidance: Free-text target version, part, guitar/pickups, input level,
            listening system and tonal preferences supplied by the user.
        file_inventory: ``headrush.file-inventory.v1`` document of the device.
            Supplying it is what offers the NAM, clone and IR files it listed;
            without it the prompt tells the model not to select a file at all.

    Returns:
        A Markdown prompt.
    """
    song = f"{artist} — {title}".strip(" —")
    mode = "corriger" if existing else "créer"
    rig_name = f"{GENERATED_PREFIX}{artist} - {title}".strip()
    modules = offered_modules(catalog)
    example_module = "Amp" if "Amp" in modules else next(iter(modules), "")

    parts = [
        f"# {mode.capitalize()} un rig HeadRush Core — {song}",
        "",
        "Conçois une adaptation documentée du son de guitare ciblé sur un "
        "**HeadRush Core**, firmware "
        f"`{catalog.app_version}`.",
        "",
        "## Cible et preuves",
        "",
        "Lis la demande utilisateur et le document existant : version/enregistrement, "
        "partie (clair, rythmique, solo), guitare et micros utilisés, niveau d'entrée, "
        "écoute (casque, FRFR, ampli/retour), préférences. Si ces informations manquent, "
        "ne les invente pas : choisis une seule cible de travail explicitée dans "
        "`tone.summary` et indique les inconnues dans `why`. Un rig ne promet pas de "
        "reproduire toutes les parties, couches studio ou chaînes parallèles.",
        "Priorité aux sources liées à cette prise et cette partie : témoignage de "
        "l'artiste/ingénieur et documents de session, puis recoupements datés. "
        "Le matériel live ou actuel ne prouve pas le matériel studio; une information "
        "sur un album ou un autre titre ne prouve pas cette prise. Sans recherche web "
        "disponible, annonce cette limite et ne fabrique ni citation ni URL.",
        "Dans `sources`, conserve des chaînes de texte donnant auteur/titre/date ou "
        "URL vérifiable et portée de la preuve. Dans `why`, distingue **FAIT SOURCÉ** "
        "(ou absence de preuve), **ADAPTATION** (modèle disponible, circuit non confirmé, "
        "guitare/micros/écoute différents) et **À TESTER** (réglages initiaux et contrôle "
        "à niveau égal). Ne transforme pas une famille d'ampli en circuit ou réglage exact.",
        "`confidence` exprime la solidité documentaire de la proposition : "
        "high, medium/high, medium, low ou unknown. Ce n'est ni une note de fidélité audio "
        "ni la preuve d'une écoute ou d'un import réel. Les réglages restent à ajuster "
        "à l'écoute; n'annonce aucune reproduction garantie.",
        "",
        "## Règles absolues",
        "",
        "1. **N'invente aucun nom.** Chaque `module` et chaque valeur d'énumération "
        "doit être copié littéralement depuis les listes ci-dessous. Un nom absent "
        "fait rejeter le document entier.",
        "2. **Valeurs en unités d'affichage**, pas en 0-1 : `62` pour 62 %, `300` "
        "pour 300 ms, `-3` pour −3 dB. FretWise convertit.",
        "3. Respecte le profil de placement ci-dessous et les limites de l'importeur. "
        "Les captures NAM et les IR se déclarent dans `files`, et uniquement parmi les "
        "chemins énumérés plus bas : sans cet inventaire, aucun fichier ne peut être choisi. "
        "Les scènes de bypass sont compilées uniquement via `scenes`, selon les règles "
        "ci-dessous. Passages, groupes, footswitches libres, presets, routage parallèle "
        "et slots explicites ne sont pas compilés : n'ajoute aucun champ pour les "
        "demander. Tout champ inconnu, "
        "même vide, fait refuser le document.",
        "4. Garde uniquement les blocs utiles, sans minimum. Vise au plus 9 blocs "
        "par sobriété, pas comme limite matérielle. Le CPU doit être mesuré sur le "
        "rig réel : le nombre de blocs ne permet pas de le prédire.",
        "5. Réponds **uniquement** par l'objet JSON, sans commentaire autour.",
        "",
        _layout_rules(),
        "",
        _scene_rules(),
        "",
        catalog_vocabulary(catalog),
        block_parameters(catalog),
        library_section(catalog, file_inventory),
        "",
        "## Format de sortie",
        "",
        "```json",
        json.dumps(
            {
                "schemaVersion": BINDING_SCHEMA_VERSION,
                "device": {"deviceId": "headrush-core", "appVersion": catalog.app_version},
                "rig": {"name": rig_name, "programChange": None},
                "song": {"artist": artist, "title": title},
                "tone": {
                    "summary": "version et partie ciblées; contexte manquant à confirmer",
                    "mustHave": ["…"],
                    "avoid": ["…"],
                },
                "confidence": "unknown",
                "sources": [],
                "blocks": [
                    {
                        "module": example_module,
                        "why": "FAIT SOURCÉ : à documenter; ADAPTATION : à expliquer; "
                        "À TESTER : réglages initiaux à comparer à niveau égal",
                        "params": {**example_params(catalog, example_module), "On": True},
                    }
                ],
                "scenes": [
                    {
                        "name": "Base",
                        "why": "son de départ du rig; ADAPTATION à expliquer",
                        "on": [example_module],
                        "off": [],
                    }
                ],
            },
            indent=1,
            ensure_ascii=False,
        ),
        "```",
        "",
        "L'exemple illustre le format, pas le son du morceau. Garde exactement "
        "les champs de ce binding; n'ajoute pas de champ d'audit ou de contexte.",
    ]
    if existing:
        parts += [
            "",
            "## Document actuel — corrige-le plutôt que de repartir de zéro",
            "",
            "```json",
            json.dumps(existing, indent=1, ensure_ascii=False),
            "```",
        ]
    if guidance.strip():
        parts += ["", "## Demande de l'utilisateur", "", guidance.strip()]
    parts += [
        "",
        "Avant de produire le JSON, contrôle chaque paire `module` / clé de `params` "
        "dans la ligne de ce module : aucune clé empruntée à un autre EQ ou ampli; "
        "respecte ses énumérations et bornes. Retire tout bloc sans utilité musicale, "
        "sans remplir les slots. Respecte le placement et les limites de fichiers "
        "signalées; vérifie la portée réelle de chaque source.",
    ]
    return "\n".join(parts)


def parse_rig_response(
    raw: str | dict[str, Any],
    catalog: Catalog,
    *,
    artist: str = "",
    title: str = "",
    file_inventory: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """Validate a pasted LLM response and return a usable binding.

    Args:
        raw: The pasted text (fenced code blocks and surrounding prose tolerated)
            or an already-decoded object.
        catalog: Catalog of the target device.
        artist: Expected artist, used to repair a missing rig name.
        title: Expected title.
        file_inventory: The same ``headrush.file-inventory.v1`` document the
            prompt offered. Without it a response that selects a file is refused,
            since presence cannot be checked.

    Returns:
        ``(binding, warnings)``.

    Raises:
        PromptError: The response is not JSON, or the resulting rig would be
            rejected by the device planner.
    """
    document = _decode(raw)
    _validate_binding(document, catalog)
    # Defaults must not mutate an existing caller-owned binding, including when
    # catalog/placement validation rejects the proposed replacement below.
    document = deepcopy(document)

    document.setdefault("schemaVersion", BINDING_SCHEMA_VERSION)
    device = document.setdefault("device", {})
    device.setdefault("deviceId", "headrush-core")
    device.setdefault("appVersion", catalog.app_version)
    rig = document.setdefault("rig", {})
    if not str(rig.get("name", "")).strip() and (artist or title):
        rig["name"] = f"{GENERATED_PREFIX}{artist} - {title}".strip()
    name = str(rig.get("name", ""))
    if not name.startswith(GENERATED_PREFIX):
        rig["name"] = f"{GENERATED_PREFIX}{name.lstrip('#').strip()}"

    plan = build_plan(document, catalog, file_inventory=file_inventory)
    if not plan.is_applicable:
        raise PromptError(
            "le document proposé serait rejeté par l'appareil :\n  - "
            + "\n  - ".join(plan.errors)
        )
    return document, list(plan.warnings)


def _validate_binding(document: dict[str, Any], catalog: Catalog) -> None:
    """Check JSON shapes before the planner touches untrusted response fields."""
    unsupported = unsupported_binding_fields(document)
    if unsupported:
        raise PromptError("\n  - ".join(unsupported), repair_allowed=False)
    errors = validate_binding_document(document, require_blocks=True)
    if errors:
        raise PromptError("\n  - ".join(errors))
    device = document.get("device", {})
    if "appVersion" in device and device["appVersion"] != catalog.app_version:
        raise PromptError(f"device.appVersion doit être {catalog.app_version!r}")


def _decode(raw: str | dict[str, Any]) -> dict[str, Any]:
    """Pull a JSON object out of whatever the user pasted."""
    if isinstance(raw, dict):
        return dict(raw)
    if not isinstance(raw, str):
        raise PromptError("la réponse doit être du texte JSON ou un objet JSON")
    text = raw.strip()
    if text.startswith("```"):
        lines = [ln for ln in text.splitlines() if not ln.startswith("```")]
        text = "\n".join(lines).strip()
    try:
        decoded = decode_binding_json(text)
    except BindingContractError as exc:
        raise PromptError(str(exc), repair_allowed=False) from exc
    except json.JSONDecodeError:
        # Preserve the existing manual paste workflow, including surrounding prose.
        start, end = text.find("{"), text.rfind("}")
        if start < 0 or end <= start:
            raise PromptError("aucun objet JSON trouvé dans la réponse collée") from None
        try:
            decoded = decode_binding_json(text[start : end + 1])
        except BindingContractError as exc:
            raise PromptError(f"JSON invalide : {exc}", repair_allowed=False) from exc
        except json.JSONDecodeError as exc:
            raise PromptError(f"JSON invalide : {exc}") from exc
    if not isinstance(decoded, dict):
        raise PromptError("la réponse doit être un objet JSON")
    return decoded
