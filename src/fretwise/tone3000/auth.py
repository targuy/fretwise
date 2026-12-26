"""Device Authorization Grant (RFC 8628) pour l'API TONE3000.

Le flux « device code » est celui retenu par ``docs/tone3000.md`` § 2 : il
n'exige **ni** ``redirect_uri`` **ni** PKCE (tous deux rejetés par TONE3000), ce
qui le rend utilisable depuis un poste de travail sans serveur public enregistré.

Séquence::

    grant = request_device_code(client_id())
    print(grant.user_code, grant.verification_uri)   # l'utilisateur active
    tokens = poll_for_token(grant, client_id())       # respecte ``interval``

Secrets : le ``client_id`` (clé *publiable*) vient de la variable
d'environnement ``FRETWISE_TONE3000_CLIENT_ID`` ; les jetons sont écrits par
:class:`TokenStore` dans un fichier hors git (``FRETWISE_TONE3000_TOKEN_FILE``,
défaut ``~/.fretwise/tone3000_token.json`` — le motif ``.fretwise/`` est ignoré
par git). Ni les jetons ni la clé secrète ne doivent jamais être journalisés :
:class:`TokenSet` masque donc ses champs sensibles dans son ``repr``.
"""

from __future__ import annotations

import json
import os
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from fretwise.tone3000.errors import Tone3000Error

DEFAULT_BASE_URL = "https://www.tone3000.com/api/v1"
DEVICE_AUTHORIZATION_PATH = "/oauth/device_authorization"
TOKEN_PATH = "/oauth/token"
DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code"
REFRESH_TOKEN_GRANT_TYPE = "refresh_token"
DEFAULT_SCOPE = "read"
DEFAULT_INTERVAL = 5.0
SLOW_DOWN_INCREMENT = 5.0
DEFAULT_TIMEOUT = 30.0
EXPIRY_LEEWAY = 60.0

CLIENT_ID_ENV = "FRETWISE_TONE3000_CLIENT_ID"
TOKEN_FILE_ENV = "FRETWISE_TONE3000_TOKEN_FILE"
BASE_URL_ENV = "FRETWISE_TONE3000_BASE_URL"


class Tone3000AuthError(Tone3000Error):
    """Échec d'authentification (configuration absente ou refus du serveur)."""

    def __init__(self, message: str, *, code: str | None = None) -> None:
        """Initialise l'erreur avec un code OAuth optionnel (``access_denied``…)."""
        super().__init__(message)
        self.code = code


def api_base_url() -> str:
    """Base de l'API v1 (env ``FRETWISE_TONE3000_BASE_URL``, sans ``/`` final)."""
    return os.environ.get(BASE_URL_ENV, DEFAULT_BASE_URL).rstrip("/")


def client_id() -> str:
    """Clé publiable servant de ``client_id`` OAuth.

    Returns:
        La valeur de ``FRETWISE_TONE3000_CLIENT_ID``.

    Raises:
        Tone3000AuthError: si la variable est absente ou vide.
    """
    value = os.environ.get(CLIENT_ID_ENV, "").strip()
    if not value:
        raise Tone3000AuthError(
            f"{CLIENT_ID_ENV} absent : créer une clé publiable dans les réglages "
            "du compte TONE3000 et exporter la variable (jamais de commit)."
        )
    return value


def token_file_path() -> Path:
    """Fichier de jetons (env ``FRETWISE_TONE3000_TOKEN_FILE``, hors git)."""
    override = os.environ.get(TOKEN_FILE_ENV, "").strip()
    if override:
        return Path(override)
    return Path.home() / ".fretwise" / "tone3000_token.json"


@dataclass(frozen=True)
class DeviceCodeGrant:
    """Réponse de ``POST /oauth/device_authorization``.

    Attributes:
        device_code: Secret à rejouer sur ``/oauth/token`` (jamais affiché).
        user_code: Code court ``XXXX-XXXX`` à saisir par l'utilisateur.
        verification_uri: Page d'activation (``https://www.tone3000.com/activate``).
        verification_uri_complete: Variante pré-remplie, si le serveur la fournit.
        expires_in: Durée de validité du ``device_code``, en secondes.
        interval: Intervalle minimal de polling, en secondes.
    """

    device_code: str = field(repr=False)
    user_code: str
    verification_uri: str
    verification_uri_complete: str | None = None
    expires_in: float = 600.0
    interval: float = DEFAULT_INTERVAL

    @classmethod
    def from_payload(cls, payload: dict[str, object]) -> DeviceCodeGrant:
        """Construit le grant depuis le JSON du serveur.

        Args:
            payload: Corps JSON décodé de ``/oauth/device_authorization``.

        Returns:
            Le grant normalisé (``interval``/``expires_in`` par défaut si absents).

        Raises:
            Tone3000AuthError: si un champ obligatoire manque.
        """
        try:
            device_code = str(payload["device_code"])
            user_code = str(payload["user_code"])
            verification_uri = str(payload["verification_uri"])
        except KeyError as exc:
            raise Tone3000AuthError(f"réponse device_authorization incomplète : {exc}") from exc
        complete = payload.get("verification_uri_complete")
        return cls(
            device_code=device_code,
            user_code=user_code,
            verification_uri=verification_uri,
            verification_uri_complete=str(complete) if complete else None,
            expires_in=_as_float(payload.get("expires_in"), 600.0),
            interval=_as_float(payload.get("interval"), DEFAULT_INTERVAL),
        )


@dataclass(frozen=True)
class TokenSet:
    """Jetons OAuth persistés.

    Attributes:
        access_token: Jeton Bearer (masqué dans ``repr``).
        token_type: Type annoncé par le serveur, normalement ``Bearer``.
        scope: Portées accordées.
        refresh_token: Jeton de rafraîchissement, s'il a été délivré (masqué).
        expires_at: Instant d'expiration en secondes epoch, ou ``None`` si inconnu.
    """

    access_token: str = field(repr=False)
    token_type: str = "Bearer"
    scope: str = DEFAULT_SCOPE
    refresh_token: str | None = field(default=None, repr=False)
    expires_at: float | None = None

    def is_expired(self, *, now: float | None = None, leeway: float = EXPIRY_LEEWAY) -> bool:
        """Indique si le jeton est expiré (ou le sera dans ``leeway`` secondes)."""
        if self.expires_at is None:
            return False
        return (now if now is not None else time.time()) + leeway >= self.expires_at

    def authorization_header(self) -> str:
        """En-tête ``Authorization`` prêt à l'emploi."""
        return f"{self.token_type or 'Bearer'} {self.access_token}"

    def to_payload(self) -> dict[str, object]:
        """Sérialise le jeu de jetons pour :class:`TokenStore`."""
        return {
            "access_token": self.access_token,
            "token_type": self.token_type,
            "scope": self.scope,
            "refresh_token": self.refresh_token,
            "expires_at": self.expires_at,
        }

    @classmethod
    def from_payload(cls, payload: dict[str, object], *, now: float | None = None) -> TokenSet:
        """Construit un :class:`TokenSet` depuis un JSON serveur ou un fichier.

        Args:
            payload: Corps de ``/oauth/token`` (``expires_in``) ou fichier de
                jetons déjà normalisé (``expires_at``).
            now: Instant de référence pour convertir ``expires_in`` (epoch).

        Returns:
            Le jeu de jetons normalisé.

        Raises:
            Tone3000AuthError: si ``access_token`` manque.
        """
        access = payload.get("access_token")
        if not access:
            raise Tone3000AuthError("réponse token sans access_token")
        expires_at = payload.get("expires_at")
        if expires_at is None and payload.get("expires_in") is not None:
            base = now if now is not None else time.time()
            expires_at = base + _as_float(payload.get("expires_in"), 0.0)
        refresh = payload.get("refresh_token")
        return cls(
            access_token=str(access),
            token_type=str(payload.get("token_type") or "Bearer"),
            scope=str(payload.get("scope") or DEFAULT_SCOPE),
            refresh_token=str(refresh) if refresh else None,
            expires_at=_as_float(expires_at, 0.0) if expires_at is not None else None,
        )


class TokenStore:
    """Fichier de jetons hors git, écrit atomiquement en 0600."""

    def __init__(self, path: Path | None = None) -> None:
        """Initialise le store sur ``path`` (défaut : :func:`token_file_path`)."""
        self.path = path or token_file_path()

    def load(self) -> TokenSet | None:
        """Lit les jetons stockés.

        Returns:
            Le :class:`TokenSet` persisté, ou ``None`` si le fichier est absent,
            illisible ou corrompu (jamais une exception : on retombe alors sur le
            flux d'appairage).
        """
        try:
            raw = self.path.read_text(encoding="utf-8")
        except OSError:
            return None
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            return None
        if not isinstance(payload, dict):
            return None
        try:
            return TokenSet.from_payload(payload)
        except Tone3000AuthError:
            return None

    def save(self, tokens: TokenSet) -> None:
        """Écrit ``tokens`` atomiquement (``os.replace``) avec permissions 0600."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(self.path.suffix + ".tmp")
        temporary.write_text(
            json.dumps(tokens.to_payload(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        try:
            os.chmod(temporary, 0o600)
        except OSError:
            pass
        os.replace(temporary, self.path)

    def delete(self) -> None:
        """Supprime le fichier de jetons (sans erreur s'il est déjà absent)."""
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass


def _as_float(value: object, default: float) -> float:
    """Convertit ``value`` en ``float``, en repliant sur ``default`` si invalide."""
    if value is None or isinstance(value, bool):
        return default
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value)
        except ValueError:
            return default
    return default


def _oauth_post(
    http: httpx.Client,
    path: str,
    data: dict[str, str],
) -> tuple[int, dict[str, object]]:
    """Poste un formulaire OAuth et renvoie ``(status_code, payload)``.

    Les erreurs OAuth voyagent en HTTP 400 avec un corps JSON : le statut est
    donc rendu au lieu d'être levé, pour que l'appelant distingue
    ``authorization_pending`` d'un échec définitif.
    """
    response = http.post(f"{api_base_url()}{path}", data=data)
    try:
        decoded = response.json()
    except ValueError:
        decoded = None
    payload: dict[str, object] = decoded if isinstance(decoded, dict) else {}
    return response.status_code, payload


def _new_client() -> httpx.Client:
    """Client httpx par défaut pour les échanges OAuth."""
    return httpx.Client(timeout=DEFAULT_TIMEOUT, follow_redirects=False)


def request_device_code(
    oauth_client_id: str | None = None,
    *,
    scope: str = DEFAULT_SCOPE,
    http: httpx.Client | None = None,
) -> DeviceCodeGrant:
    """Démarre le device grant (``POST /oauth/device_authorization``).

    Args:
        oauth_client_id: Clé publiable ; lue dans l'environnement si omise.
        scope: Portées demandées (``read`` par défaut).
        http: Client httpx à réutiliser — sert aussi à injecter un transport
            simulé dans les tests.

    Returns:
        Le :class:`DeviceCodeGrant` à présenter à l'utilisateur.

    Raises:
        Tone3000AuthError: si le serveur refuse la demande.
    """
    owned = http is None
    session = http or _new_client()
    try:
        status, payload = _oauth_post(
            session,
            DEVICE_AUTHORIZATION_PATH,
            {"client_id": oauth_client_id or client_id(), "scope": scope},
        )
    finally:
        if owned:
            session.close()
    if status >= 400 or "error" in payload:
        code = str(payload.get("error") or f"http_{status}")
        detail = str(payload.get("error_description") or "")
        raise Tone3000AuthError(
            f"device_authorization refusé ({code}) {detail}".strip(), code=code
        )
    return DeviceCodeGrant.from_payload(payload)


def poll_for_token(
    grant: DeviceCodeGrant,
    oauth_client_id: str | None = None,
    *,
    http: httpx.Client | None = None,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
    now: Callable[[], float] = time.time,
) -> TokenSet:
    """Interroge ``POST /oauth/token`` jusqu'à obtention des jetons.

    Respecte le contrat RFC 8628 : attente de ``grant.interval`` entre deux
    tentatives, ``+5 s`` sur ``slow_down``, poursuite sur
    ``authorization_pending``, abandon sur ``access_denied`` et ``expired_token``.

    Args:
        grant: Grant renvoyé par :func:`request_device_code`.
        oauth_client_id: Clé publiable ; lue dans l'environnement si omise.
        http: Client httpx à réutiliser (transport simulé en test).
        sleep: Fonction d'attente injectable.
        monotonic: Horloge monotone pour la date limite d'expiration.
        now: Horloge epoch pour calculer ``expires_at``.

    Returns:
        Les jetons délivrés par TONE3000.

    Raises:
        Tone3000AuthError: sur ``access_denied``, ``expired_token``, délai
            dépassé côté client, ou toute autre erreur OAuth.
    """
    identifier = oauth_client_id or client_id()
    interval = max(grant.interval, 1.0)
    deadline = monotonic() + grant.expires_in
    owned = http is None
    session = http or _new_client()
    try:
        while True:
            status, payload = _oauth_post(
                session,
                TOKEN_PATH,
                {
                    "client_id": identifier,
                    "device_code": grant.device_code,
                    "grant_type": DEVICE_CODE_GRANT_TYPE,
                },
            )
            failed = status >= 400 or "error" in payload
            error = str(payload.get("error") or "") if failed else ""
            if not failed:
                return TokenSet.from_payload(payload, now=now())
            if error == "slow_down":
                interval += SLOW_DOWN_INCREMENT
            elif error != "authorization_pending":
                detail = str(payload.get("error_description") or "")
                raise Tone3000AuthError(
                    f"appairage interrompu ({error or f'http_{status}'}) {detail}".strip(),
                    code=error or f"http_{status}",
                )
            if monotonic() + interval >= deadline:
                raise Tone3000AuthError(
                    "code d'appairage expiré avant validation : relancer la liaison du compte",
                    code="expired_token",
                )
            sleep(interval)
    finally:
        if owned:
            session.close()


def refresh_token(
    tokens: TokenSet,
    oauth_client_id: str | None = None,
    *,
    http: httpx.Client | None = None,
    now: Callable[[], float] = time.time,
) -> TokenSet:
    """Rafraîchit l'``access_token`` via ``grant_type=refresh_token``.

    Args:
        tokens: Jeu de jetons courant, qui doit porter un ``refresh_token``.
        oauth_client_id: Clé publiable ; lue dans l'environnement si omise.
        http: Client httpx à réutiliser (transport simulé en test).
        now: Horloge epoch pour recalculer ``expires_at``.

    Returns:
        Le nouveau jeu de jetons ; le ``refresh_token`` précédent est conservé si
        le serveur n'en renvoie pas de nouveau.

    Raises:
        Tone3000AuthError: si aucun ``refresh_token`` n'est disponible ou si le
            serveur refuse le rafraîchissement.
    """
    if not tokens.refresh_token:
        raise Tone3000AuthError("aucun refresh_token stocké : refaire l'appairage")
    owned = http is None
    session = http or _new_client()
    try:
        status, payload = _oauth_post(
            session,
            TOKEN_PATH,
            {
                "client_id": oauth_client_id or client_id(),
                "grant_type": REFRESH_TOKEN_GRANT_TYPE,
                "refresh_token": tokens.refresh_token,
            },
        )
    finally:
        if owned:
            session.close()
    if status >= 400 or "error" in payload:
        code = str(payload.get("error") or f"http_{status}")
        raise Tone3000AuthError(f"refresh refusé ({code})", code=code)
    refreshed = TokenSet.from_payload(payload, now=now())
    if refreshed.refresh_token is None:
        refreshed = TokenSet(
            access_token=refreshed.access_token,
            token_type=refreshed.token_type,
            scope=refreshed.scope,
            refresh_token=tokens.refresh_token,
            expires_at=refreshed.expires_at,
        )
    return refreshed


def _print_grant(grant: DeviceCodeGrant) -> None:
    """Affiche les instructions d'appairage (aucun secret n'est imprimé)."""
    print(f"Ouvrir {grant.verification_uri_complete or grant.verification_uri}")
    print(f"Code d'activation : {grant.user_code}")


def ensure_access_token(
    *,
    store: TokenStore | None = None,
    oauth_client_id: str | None = None,
    scope: str = DEFAULT_SCOPE,
    http: httpx.Client | None = None,
    on_grant: Callable[[DeviceCodeGrant], None] = _print_grant,
    allow_device_flow: bool = True,
    sleep: Callable[[float], None] = time.sleep,
    monotonic: Callable[[], float] = time.monotonic,
    now: Callable[[], float] = time.time,
) -> TokenSet:
    """Renvoie un jeton valide : stocké, rafraîchi, ou obtenu par appairage.

    Args:
        store: Store de jetons (défaut : :class:`TokenStore` sur le chemin d'env).
        oauth_client_id: Clé publiable ; lue dans l'environnement si omise.
        scope: Portées demandées lors d'un nouvel appairage.
        http: Client httpx à réutiliser (transport simulé en test).
        on_grant: Rappel chargé de présenter ``user_code`` et ``verification_uri``.
        allow_device_flow: Si ``False``, échoue au lieu de lancer un appairage
            interactif (script planifié, mode non interactif).
        sleep: Fonction d'attente injectable.
        monotonic: Horloge monotone injectable.
        now: Horloge epoch injectable.

    Returns:
        Un :class:`TokenSet` non expiré, persisté dans le store.

    Raises:
        Tone3000AuthError: si aucun jeton ne peut être obtenu.
    """
    keeper = store or TokenStore()
    identifier = oauth_client_id or client_id()
    stored = keeper.load()
    if stored is not None and not stored.is_expired(now=now()):
        return stored
    if stored is not None and stored.refresh_token:
        try:
            refreshed = refresh_token(stored, identifier, http=http, now=now)
        except Tone3000AuthError:
            if not allow_device_flow:
                raise
        else:
            keeper.save(refreshed)
            return refreshed
    if not allow_device_flow:
        raise Tone3000AuthError("aucun jeton valide et appairage interactif désactivé")
    grant = request_device_code(identifier, scope=scope, http=http)
    on_grant(grant)
    tokens = poll_for_token(
        grant, identifier, http=http, sleep=sleep, monotonic=monotonic, now=now
    )
    keeper.save(tokens)
    return tokens
