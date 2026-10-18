"""Socle TONE3000 côté PC : authentification, lecture d'API, bibliothèque locale.

Ce package est le P0 de l'intégration décrite dans ``docs/tone3000.md`` : il
**ne touche aucun appareil** (ni HeadRush Core, ni Valeton GP-150) et n'expose
aucune route web. Il couvre trois responsabilités :

- :mod:`fretwise.tone3000.auth` — Device Authorization Grant (RFC 8628) et
  stockage du jeton hors git ;
- :mod:`fretwise.tone3000.client` — lecture de l'API v1, limitée aux endpoints
  autorisés par le **palier gratuit** (listes bornées, ``/tones/{id}``,
  ``/models``, téléchargement par ``model_url``) ;
- :mod:`fretwise.tone3000.library` — dossier local ``Tone3000/`` avec sidecar
  de provenance (licence, créateur, hash) et déduplication.

Contraintes des *API Terms* reprises dans le code : interdiction d'appeler
``/tones/search`` et ``/tones/{id}/download`` (palier commercial / partenaires,
cf. :data:`fretwise.tone3000.client.COMMERCIAL_TIER_PATHS`), interdiction de
cacher le catalogue (seuls les fichiers explicitement demandés par
l'utilisateur sont écrits sur disque), et conservation obligatoire du créateur
et de la licence dans chaque sidecar. Toute interface construite au-dessus doit
afficher la mention « Powered by TONE3000 » avec un lien vers le site.
"""

from __future__ import annotations

from fretwise.tone3000.auth import (
    DeviceCodeGrant,
    TokenSet,
    TokenStore,
    Tone3000AuthError,
    client_id,
    ensure_access_token,
    poll_for_token,
    refresh_token,
    request_device_code,
)
from fretwise.tone3000.client import (
    BOUNDED_LISTINGS,
    COMMERCIAL_TIER_PATHS,
    Tone3000Client,
    Tone3000HTTPError,
    Tone3000TierError,
)
from fretwise.tone3000.errors import Tone3000Error
from fretwise.tone3000.library import (
    STORED_FORMATS,
    ModelRecord,
    StoreResult,
    Tone3000Library,
    Tone3000LibraryError,
    record_from_api,
    tone3000_dir,
)

__all__ = [
    "BOUNDED_LISTINGS",
    "COMMERCIAL_TIER_PATHS",
    "STORED_FORMATS",
    "DeviceCodeGrant",
    "ModelRecord",
    "StoreResult",
    "TokenSet",
    "TokenStore",
    "Tone3000AuthError",
    "Tone3000Client",
    "Tone3000Error",
    "Tone3000HTTPError",
    "Tone3000Library",
    "Tone3000LibraryError",
    "Tone3000TierError",
    "client_id",
    "ensure_access_token",
    "poll_for_token",
    "record_from_api",
    "refresh_token",
    "request_device_code",
    "tone3000_dir",
]
