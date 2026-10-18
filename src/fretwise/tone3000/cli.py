"""Points d'entrée CLI du socle TONE3000 (P0) — lier, lister, télécharger.

Les wrappers ``scripts/tone3000_link.py``, ``scripts/tone3000_list.py`` et
``scripts/tone3000_download.py`` ne font qu'appeler ``*_main`` ci-dessous ;
toute la logique vit ici, conformément à la règle CLI de ``CLAUDE.md``.

Aucun appareil n'est touché : ces commandes lisent l'API et écrivent dans la
bibliothèque locale. Toute restitution de ces données doit porter la mention
« Powered by TONE3000 » ainsi que le créateur et la licence de chaque tone.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Sequence

from fretwise.tone3000.auth import (
    DeviceCodeGrant,
    TokenSet,
    TokenStore,
    Tone3000AuthError,
    client_id,
    ensure_access_token,
)
from fretwise.tone3000.client import BOUNDED_LISTINGS, Tone3000Client
from fretwise.tone3000.errors import Tone3000Error
from fretwise.tone3000.library import (
    Tone3000Library,
    record_from_api,
    tone3000_dir,
)

ATTRIBUTION = "Powered by TONE3000 — https://www.tone3000.com"


def _tokens(*, allow_device_flow: bool = True) -> TokenSet:
    """Renvoie un jeton valide, en lançant l'appairage si nécessaire."""
    return ensure_access_token(allow_device_flow=allow_device_flow)


def _announce(grant: DeviceCodeGrant) -> None:
    """Affiche les consignes d'activation (jamais le ``device_code``)."""
    print("Lier le compte TONE3000 :")
    print(f"  1. ouvrir {grant.verification_uri_complete or grant.verification_uri}")
    print(f"  2. saisir le code {grant.user_code}")
    print(f"  (validité {int(grant.expires_in)} s, vérification toutes les {grant.interval:g} s)")


def link_main(argv: Sequence[str] | None = None) -> int:
    """Lie le compte TONE3000 par Device Authorization Grant.

    Args:
        argv: Arguments de ligne de commande (``sys.argv[1:]`` si omis).

    Returns:
        Code de sortie : 0 si un jeton valide est en place.
    """
    parser = argparse.ArgumentParser(
        description="Lier le compte TONE3000 (device grant, jeton stocké hors git)."
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="supprime le jeton stocké et refait l'appairage complet",
    )
    parser.add_argument(
        "--status",
        action="store_true",
        help="affiche seulement l'état du jeton stocké, sans appel réseau",
    )
    args = parser.parse_args(argv)
    store = TokenStore()

    if args.status:
        stored = store.load()
        if stored is None:
            print(f"aucun jeton dans {store.path}")
            return 1
        state = "expiré" if stored.is_expired() else "valide"
        print(f"jeton {state} dans {store.path} (scope {stored.scope})")
        return 0

    if args.force:
        store.delete()

    try:
        identifier = client_id()
        tokens = ensure_access_token(store=store, oauth_client_id=identifier, on_grant=_announce)
    except Tone3000AuthError as error:
        print(f"échec : {error}")
        return 2
    with Tone3000Client(tokens) as client:
        try:
            profile = client.user()
        except Tone3000Error as error:
            print(f"jeton obtenu mais /user a échoué : {error}")
            return 3
    label = profile.get("email") or profile.get("username") or profile.get("id") or "compte lié"
    print(f"compte lié : {label}")
    print(f"jeton stocké dans {store.path} (jamais committé)")
    print(ATTRIBUTION)
    return 0


def list_main(argv: Sequence[str] | None = None) -> int:
    """Affiche une liste bornée de tones (palier gratuit).

    Args:
        argv: Arguments de ligne de commande (``sys.argv[1:]`` si omis).

    Returns:
        Code de sortie : 0 en cas de succès, 2 sur erreur d'API ou de palier.
    """
    parser = argparse.ArgumentParser(
        description=(
            "Lister des tones TONE3000. Seules les listes bornées sont "
            "autorisées par le palier gratuit ; la recherche plein catalogue "
            "passe par le sélecteur hébergé de TONE3000."
        )
    )
    parser.add_argument("listing", choices=BOUNDED_LISTINGS, help="liste bornée à afficher")
    parser.add_argument("--page", type=int, default=None, help="page demandée")
    parser.add_argument("--per-page", type=int, default=None, help="taille de page")
    parser.add_argument(
        "--format",
        dest="model_format",
        choices=("nam", "ir"),
        default=None,
        help="filtre serveur sur le format",
    )
    parser.add_argument("--json", action="store_true", help="sortie JSON brute")
    args = parser.parse_args(argv)

    filters = {"format": args.model_format} if args.model_format else None
    try:
        with Tone3000Client(_tokens()) as client:
            tones = client.tones(
                args.listing, page=args.page, per_page=args.per_page, filters=filters
            )
    except Tone3000Error as error:
        print(f"échec : {error}")
        return 2

    if args.json:
        print(json.dumps(tones, ensure_ascii=False, indent=2))
        return 0
    for tone in tones:
        identifier = tone.get("id")
        title = tone.get("title") or tone.get("name") or "(sans titre)"
        print(f"{identifier}\t{title}")
    print(f"-- {len(tones)} tones · {ATTRIBUTION}")
    return 0


def download_main(argv: Sequence[str] | None = None) -> int:
    """Télécharge les modèles d'un tone dans la bibliothèque locale.

    Args:
        argv: Arguments de ligne de commande (``sys.argv[1:]`` si omis).

    Returns:
        Code de sortie : 0 en cas de succès, 2 sur erreur d'API ou de palier.
    """
    parser = argparse.ArgumentParser(
        description=(
            "Télécharger les modèles d'un tone dans le dossier Tone3000 local "
            "(sidecar licence/créateur, déduplication par sha256)."
        )
    )
    parser.add_argument("tone_id", help="identifiant du tone à télécharger")
    parser.add_argument(
        "--format",
        dest="model_format",
        choices=("nam", "ir"),
        default=None,
        help="ne garder que ce format",
    )
    parser.add_argument(
        "--size",
        default=None,
        help="ne garder que cette taille de modèle (ex. lite)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="liste les modèles sans rien télécharger",
    )
    args = parser.parse_args(argv)

    library = Tone3000Library()
    try:
        with Tone3000Client(_tokens()) as client:
            tone = client.tone(args.tone_id)
            models = client.models(args.tone_id)
            selected = [
                model
                for model in models
                if _matches(model, model_format=args.model_format, size=args.size)
            ]
            if args.dry_run:
                for model in selected:
                    print(f"{model.get('id')}\t{model.get('name')}\t{model.get('size')}")
                print(f"-- {len(selected)} modèles · {ATTRIBUTION}")
                return 0
            library.ensure_layout()
            for model in selected:
                url = model.get("model_url")
                if not isinstance(url, str) or not url:
                    print(f"modèle {model.get('id')} sans model_url : ignoré")
                    continue
                payload = client.download_model(url)
                record = record_from_api(
                    tone, model, sha256=payload.sha256, size_bytes=payload.size
                )
                result = library.store_model(payload.content, record)
                status = f"doublon ({result.reason})" if result.deduplicated else "écrit"
                print(f"{status}\t{result.path}")
    except Tone3000Error as error:
        print(f"échec : {error}")
        return 2
    print(f"bibliothèque : {tone3000_dir()}")
    print(ATTRIBUTION)
    return 0


def _matches(
    model: dict[str, object],
    *,
    model_format: str | None,
    size: str | None,
) -> bool:
    """Indique si un modèle passe les filtres locaux de format et de taille."""
    if model_format is not None:
        raw = model.get("format")
        if isinstance(raw, str) and raw.strip().lower() != model_format:
            return False
    if size is not None:
        raw_size = model.get("size")
        if not isinstance(raw_size, str) or raw_size.strip().lower() != size.strip().lower():
            return False
    return True
