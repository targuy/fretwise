"""Client de lecture de l'API TONE3000 v1, borné au palier gratuit.

Les *API Terms* (cf. ``docs/tone3000.md`` § 2) réservent au **palier
commercial** la recherche plein catalogue (``GET /tones/search``) et au **palier
partenaire** le zip global (``GET /tones/{id}/download``). FretWise est un
projet personnel non commercial : ces deux chemins sont donc refusés *avant*
tout appel réseau par :func:`assert_path_allowed`, et non simplement « non
implémentés ». La navigation passe par les listes bornées
:data:`BOUNDED_LISTINGS`, puis par ``/tones/{id}`` et ``/models?tone_id=…``, et
le téléchargement par le ``model_url`` de chaque modèle.

Deux autres règles sont tenues ici : un débit par défaut d'au plus
100 requêtes/minute (:data:`DEFAULT_MIN_INTERVAL`), et l'absence de tout cache
de catalogue — ce client ne persiste rien, seule
:mod:`fretwise.tone3000.library` écrit sur disque, et seulement les fichiers que
l'utilisateur a explicitement demandés.
"""

from __future__ import annotations

import hashlib
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from types import TracebackType

import httpx

from fretwise.tone3000.auth import DEFAULT_TIMEOUT, TokenSet, api_base_url
from fretwise.tone3000.errors import Tone3000Error

BOUNDED_LISTINGS: tuple[str, ...] = (
    "trending",
    "latest",
    "favorited",
    "downloaded",
    "created",
)
"""Listes autorisées par le palier gratuit (``GET /tones/<nom>``)."""

COMMERCIAL_TIER_PATHS: dict[str, str] = {
    r"^/tones/search(?:/|\?|$)": (
        "GET /tones/search relève du palier commercial TONE3000 (accord signé) : "
        "utiliser les listes bornées ou le sélecteur hébergé prompt=select_tone"
    ),
    r"^/tones/[^/]+/download(?:/|\?|$)": (
        "GET /tones/{id}/download est réservé aux partenaires TONE3000 : "
        "télécharger modèle par modèle via le model_url de GET /models"
    ),
}
"""Chemins interdits au palier gratuit, en regex, avec le motif du refus."""

DEFAULT_MIN_INTERVAL = 0.6
"""Espacement minimal entre deux requêtes (100 requêtes/minute)."""

USER_PATH = "/user"
MODELS_PATH = "/models"
MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024


class Tone3000TierError(Tone3000Error):
    """Appel refusé localement car hors du palier gratuit."""


class Tone3000HTTPError(Tone3000Error):
    """Réponse HTTP d'erreur de l'API TONE3000."""

    def __init__(self, status_code: int, message: str) -> None:
        """Initialise l'erreur en conservant le code HTTP d'origine."""
        super().__init__(f"TONE3000 HTTP {status_code}: {message}")
        self.status_code = status_code


@dataclass(frozen=True)
class DownloadedModel:
    """Octets d'un modèle téléchargé et leur empreinte.

    Attributes:
        content: Contenu brut du fichier (``.nam`` ou ``.wav``).
        sha256: Empreinte hexadécimale du contenu.
        content_type: En-tête ``Content-Type`` renvoyé, s'il est présent.
    """

    content: bytes
    sha256: str
    content_type: str | None = None

    @property
    def size(self) -> int:
        """Taille du contenu, en octets."""
        return len(self.content)


def assert_path_allowed(path: str) -> None:
    """Refuse un chemin réservé à un palier payant, avant tout appel réseau.

    Args:
        path: Chemin relatif à la base de l'API (``/tones/trending``…).

    Raises:
        Tone3000TierError: si le chemin correspond à :data:`COMMERCIAL_TIER_PATHS`.
    """
    normalized = path if path.startswith("/") else f"/{path}"
    for pattern, reason in COMMERCIAL_TIER_PATHS.items():
        if re.match(pattern, normalized):
            raise Tone3000TierError(reason)


class Tone3000Client:
    """Lecture de l'API TONE3000 v1 avec un jeton Bearer.

    Toutes les méthodes sont en lecture seule. Le client n'écrit rien sur disque
    et ne conserve aucune liste en mémoire d'un appel à l'autre : interdiction de
    cacher le catalogue.
    """

    def __init__(
        self,
        tokens: TokenSet,
        *,
        http: httpx.Client | None = None,
        base_url: str | None = None,
        min_interval: float = DEFAULT_MIN_INTERVAL,
        sleep: Callable[[float], None] = time.sleep,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        """Initialise le client.

        Args:
            tokens: Jetons obtenus par :mod:`fretwise.tone3000.auth`.
            http: Client httpx à réutiliser — point d'injection d'un transport
                simulé dans les tests ; sinon un client est créé et fermé par
                :meth:`close`.
            base_url: Base de l'API ; défaut :func:`fretwise.tone3000.auth.api_base_url`.
            min_interval: Espacement minimal entre deux requêtes, en secondes.
            sleep: Fonction d'attente injectable (limitation de débit).
            monotonic: Horloge monotone injectable.
        """
        self._tokens = tokens
        self._owned = http is None
        self._http = http or httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=False)
        self._base_url = (base_url or api_base_url()).rstrip("/")
        self._min_interval = max(min_interval, 0.0)
        self._sleep = sleep
        self._monotonic = monotonic
        self._last_request_at: float | None = None

    def __enter__(self) -> Tone3000Client:
        """Permet l'usage en gestionnaire de contexte."""
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        """Ferme le client httpx s'il a été créé ici."""
        self.close()

    def close(self) -> None:
        """Ferme le client httpx s'il appartient à cette instance."""
        if self._owned:
            self._http.close()

    def user(self) -> dict[str, object]:
        """Renvoie le profil du compte lié (``GET /user``)."""
        payload = self._get_json(USER_PATH)
        return payload if isinstance(payload, dict) else {}

    def tones(
        self,
        listing: str,
        *,
        page: int | None = None,
        per_page: int | None = None,
        filters: dict[str, str] | None = None,
    ) -> list[dict[str, object]]:
        """Renvoie une liste bornée de tones.

        Args:
            listing: Nom de liste parmi :data:`BOUNDED_LISTINGS`.
            page: Page demandée, si l'API pagine.
            per_page: Taille de page demandée.
            filters: Filtres supplémentaires (``format``, ``architecture``,
                ``gears``, ``calibrated``…).

        Returns:
            Les tones de la liste, sous forme de dictionnaires JSON.

        Raises:
            Tone3000TierError: si ``listing`` n'est pas une liste bornée — en
                particulier ``search``, qui relève du palier commercial.
            Tone3000HTTPError: si l'API répond en erreur.
        """
        name = listing.strip().lstrip("/")
        assert_path_allowed(f"/tones/{name}")
        if name not in BOUNDED_LISTINGS:
            allowed = ", ".join(BOUNDED_LISTINGS)
            raise Tone3000TierError(
                f"liste « {name} » hors du palier gratuit ; listes autorisées : {allowed}"
            )
        params: dict[str, str] = dict(filters or {})
        if page is not None:
            params["page"] = str(page)
        if per_page is not None:
            params["per_page"] = str(per_page)
        payload = self._get_json(f"/tones/{name}", params=params)
        return _as_object_list(payload, "tones")

    def tone(self, tone_id: str | int) -> dict[str, object]:
        """Renvoie le détail d'un tone (``GET /tones/{id}``), licence comprise."""
        payload = self._get_json(f"/tones/{tone_id}")
        if isinstance(payload, dict):
            inner = payload.get("tone")
            if isinstance(inner, dict):
                return inner
            return payload
        return {}

    def models(self, tone_id: str | int) -> list[dict[str, object]]:
        """Renvoie les modèles d'un tone (``GET /models?tone_id=…``).

        Args:
            tone_id: Identifiant du tone.

        Returns:
            Les modèles, avec au moins ``id``, ``name``, ``size``,
            ``architecture_version`` et ``model_url``.

        Raises:
            Tone3000HTTPError: si l'API répond en erreur.
        """
        payload = self._get_json(MODELS_PATH, params={"tone_id": str(tone_id)})
        return _as_object_list(payload, "models")

    def download_model(self, model_url: str) -> DownloadedModel:
        """Télécharge un modèle par son ``model_url``, jeton Bearer inclus.

        Args:
            model_url: URL absolue renvoyée par :meth:`models`.

        Returns:
            Le contenu du fichier et son empreinte sha256.

        Raises:
            Tone3000TierError: si l'URL pointe vers le zip global réservé aux
                partenaires.
            Tone3000HTTPError: si le téléchargement échoue ou dépasse
                :data:`MAX_DOWNLOAD_BYTES`.
        """
        if not model_url.startswith(("http://", "https://")):
            raise Tone3000HTTPError(0, f"model_url inattendu : {model_url!r}")
        assert_path_allowed(_path_of(model_url))
        self._respect_rate_limit()
        response = self._http.get(model_url, headers=self._headers())
        self._raise_for_status(response, model_url)
        content = response.content
        if len(content) > MAX_DOWNLOAD_BYTES:
            raise Tone3000HTTPError(
                response.status_code,
                f"téléchargement de {len(content)} octets au-delà de la limite locale",
            )
        return DownloadedModel(
            content=content,
            sha256=hashlib.sha256(content).hexdigest(),
            content_type=response.headers.get("content-type"),
        )

    def _headers(self) -> dict[str, str]:
        """En-têtes communs : ``Authorization`` et ``Accept``."""
        return {
            "Authorization": self._tokens.authorization_header(),
            "Accept": "application/json",
        }

    def _respect_rate_limit(self) -> None:
        """Attend si nécessaire pour tenir le débit de 100 requêtes/minute."""
        if self._min_interval <= 0:
            return
        current = self._monotonic()
        if self._last_request_at is not None:
            waiting = self._min_interval - (current - self._last_request_at)
            if waiting > 0:
                self._sleep(waiting)
                current = self._monotonic()
        self._last_request_at = current

    def _get_json(self, path: str, *, params: dict[str, str] | None = None) -> object:
        """Exécute un ``GET`` autorisé et renvoie le JSON décodé.

        Raises:
            Tone3000TierError: si le chemin est hors palier gratuit.
            Tone3000HTTPError: si le statut est une erreur ou le corps illisible.
        """
        assert_path_allowed(path)
        self._respect_rate_limit()
        response = self._http.get(
            f"{self._base_url}{path}", params=params or None, headers=self._headers()
        )
        self._raise_for_status(response, path)
        try:
            return response.json()
        except ValueError as exc:
            raise Tone3000HTTPError(response.status_code, f"réponse non JSON sur {path}") from exc

    def _raise_for_status(self, response: httpx.Response, target: str) -> None:
        """Lève :class:`Tone3000HTTPError` sur un statut d'erreur."""
        if response.status_code < 400:
            return
        detail = response.text[:200].replace("\n", " ").strip()
        if response.status_code == 403:
            detail = f"{detail} (palier insuffisant ou jeton sans la portée requise)"
        raise Tone3000HTTPError(response.status_code, f"{target} — {detail}")


def _path_of(url: str) -> str:
    """Extrait le chemin d'une URL absolue (ou renvoie ``url`` tel quel)."""
    return httpx.URL(url).path


def _as_object_list(payload: object, key: str) -> list[dict[str, object]]:
    """Normalise une réponse de liste, qu'elle soit nue ou enveloppée.

    Args:
        payload: JSON décodé — liste directe, ou objet contenant ``key``
            (ou ``data``).
        key: Nom de la clé d'enveloppe attendue (``tones``, ``models``).

    Returns:
        La liste des éléments qui sont bien des objets JSON.
    """
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for candidate in (key, "data", "results"):
            inner = payload.get(candidate)
            if isinstance(inner, list):
                return [item for item in inner if isinstance(item, dict)]
    return []
