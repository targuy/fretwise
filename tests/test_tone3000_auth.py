"""Device grant TONE3000 : polling, slow_down, expiration, refresh, stockage du jeton.

Aucun appel réseau réel : tout passe par ``httpx.MockTransport``.
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import httpx
import pytest

from fretwise.tone3000 import auth


@pytest.fixture(autouse=True)
def isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Isole client_id, base d'API et fichier de jetons du poste réel."""
    monkeypatch.setenv(auth.CLIENT_ID_ENV, "publishable-test-client")
    monkeypatch.setenv(auth.BASE_URL_ENV, "https://tone3000.test/api/v1")
    monkeypatch.setenv(auth.TOKEN_FILE_ENV, str(tmp_path / "token.json"))


def client_for(handler: Callable[[httpx.Request], httpx.Response]) -> httpx.Client:
    """Client httpx branché sur un transport simulé."""
    return httpx.Client(transport=httpx.MockTransport(handler))


def device_payload(**overrides: object) -> dict[str, object]:
    """Réponse ``/oauth/device_authorization`` par défaut."""
    payload: dict[str, object] = {
        "device_code": "device-secret",
        "user_code": "ABCD-EFGH",
        "verification_uri": "https://www.tone3000.com/activate",
        "expires_in": 600,
        "interval": 5,
    }
    payload.update(overrides)
    return payload


def test_client_id_missing_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sans la variable d'environnement, aucun flux ne démarre."""
    monkeypatch.delenv(auth.CLIENT_ID_ENV)
    with pytest.raises(auth.Tone3000AuthError, match=auth.CLIENT_ID_ENV):
        auth.client_id()


def test_request_device_code_posts_form_and_returns_grant() -> None:
    """Le grant est posté en formulaire sur la base d'API configurée."""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = request.content.decode()
        return httpx.Response(200, json=device_payload(verification_uri_complete="https://x/y"))

    with client_for(handler) as http:
        grant = auth.request_device_code(http=http)

    assert seen["url"] == "https://tone3000.test/api/v1/oauth/device_authorization"
    assert "client_id=publishable-test-client" in seen["body"]
    assert "scope=read" in seen["body"]
    assert grant.user_code == "ABCD-EFGH"
    assert grant.verification_uri_complete == "https://x/y"
    assert grant.interval == 5.0


def test_device_code_is_not_exposed_in_repr() -> None:
    """Le secret du grant ne doit jamais fuiter dans un log."""
    grant = auth.DeviceCodeGrant.from_payload(device_payload())
    assert "device-secret" not in repr(grant)


def test_token_set_repr_hides_tokens() -> None:
    """``repr`` masque access_token et refresh_token."""
    tokens = auth.TokenSet(access_token="secret-access", refresh_token="secret-refresh")
    rendered = repr(tokens)
    assert "secret-access" not in rendered
    assert "secret-refresh" not in rendered


def test_poll_for_token_waits_on_authorization_pending() -> None:
    """``authorization_pending`` prolonge le polling à l'intervalle annoncé."""
    responses = [
        httpx.Response(400, json={"error": "authorization_pending"}),
        httpx.Response(400, json={"error": "authorization_pending"}),
        httpx.Response(200, json={"access_token": "at", "expires_in": 3600, "scope": "read"}),
    ]
    waits: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert f"grant_type={auth.DEVICE_CODE_GRANT_TYPE}" in request.content.decode().replace(
            "%3A", ":"
        )
        return responses.pop(0)

    grant = auth.DeviceCodeGrant.from_payload(device_payload())
    with client_for(handler) as http:
        tokens = auth.poll_for_token(
            grant,
            http=http,
            sleep=waits.append,
            monotonic=lambda: 0.0,
            now=lambda: 1_000.0,
        )

    assert waits == [5.0, 5.0]
    assert tokens.access_token == "at"
    assert tokens.expires_at == 4_600.0


def test_poll_for_token_slow_down_increases_interval() -> None:
    """``slow_down`` ajoute 5 s à l'intervalle et poursuit le polling."""
    responses = [
        httpx.Response(400, json={"error": "slow_down"}),
        httpx.Response(400, json={"error": "authorization_pending"}),
        httpx.Response(200, json={"access_token": "at"}),
    ]
    waits: list[float] = []

    def handler(_: httpx.Request) -> httpx.Response:
        return responses.pop(0)

    grant = auth.DeviceCodeGrant.from_payload(device_payload(interval=5))
    with client_for(handler) as http:
        auth.poll_for_token(grant, http=http, sleep=waits.append, monotonic=lambda: 0.0)

    assert waits == [10.0, 10.0]


def test_poll_for_token_expired_token_raises() -> None:
    """``expired_token`` arrête le flux avec le code d'erreur conservé."""

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "expired_token"})

    grant = auth.DeviceCodeGrant.from_payload(device_payload())
    with client_for(handler) as http:
        with pytest.raises(auth.Tone3000AuthError) as caught:
            auth.poll_for_token(grant, http=http, sleep=lambda _: None, monotonic=lambda: 0.0)

    assert caught.value.code == "expired_token"


def test_poll_for_token_client_side_deadline_raises_expired() -> None:
    """Le client abandonne de lui-même quand ``expires_in`` est consommé."""
    clock = iter([0.0, 100.0, 100.0])

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "authorization_pending"})

    grant = auth.DeviceCodeGrant.from_payload(device_payload(expires_in=10, interval=5))
    with client_for(handler) as http:
        with pytest.raises(auth.Tone3000AuthError) as caught:
            auth.poll_for_token(
                grant, http=http, sleep=lambda _: None, monotonic=lambda: next(clock)
            )

    assert caught.value.code == "expired_token"


def test_poll_for_token_access_denied_raises() -> None:
    """``access_denied`` est définitif."""

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "access_denied"})

    grant = auth.DeviceCodeGrant.from_payload(device_payload())
    with client_for(handler) as http:
        with pytest.raises(auth.Tone3000AuthError) as caught:
            auth.poll_for_token(grant, http=http, sleep=lambda _: None, monotonic=lambda: 0.0)

    assert caught.value.code == "access_denied"


def test_refresh_token_keeps_previous_refresh_when_absent() -> None:
    """Sans nouveau ``refresh_token``, l'ancien est conservé."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert "grant_type=refresh_token" in request.content.decode()
        return httpx.Response(200, json={"access_token": "new-at", "expires_in": 60})

    tokens = auth.TokenSet(access_token="old", refresh_token="rt")
    with client_for(handler) as http:
        refreshed = auth.refresh_token(tokens, http=http, now=lambda: 10.0)

    assert refreshed.access_token == "new-at"
    assert refreshed.refresh_token == "rt"
    assert refreshed.expires_at == 70.0


def test_refresh_token_without_refresh_raises() -> None:
    """Pas de ``refresh_token`` stocké : il faut refaire l'appairage."""
    with pytest.raises(auth.Tone3000AuthError, match="refresh_token"):
        auth.refresh_token(auth.TokenSet(access_token="only"))


def test_token_store_round_trip_is_atomic_and_private(tmp_path: Path) -> None:
    """Le store écrit par ``os.replace`` et ne laisse aucun fichier temporaire."""
    store = auth.TokenStore(tmp_path / "nested" / "token.json")
    store.save(auth.TokenSet(access_token="at", refresh_token="rt", expires_at=123.0))

    assert list(tmp_path.rglob("*.tmp")) == []
    payload = json.loads(store.path.read_text(encoding="utf-8"))
    assert payload["access_token"] == "at"
    reloaded = store.load()
    assert reloaded is not None
    assert reloaded.refresh_token == "rt"
    assert reloaded.expires_at == 123.0

    store.delete()
    assert store.load() is None
    store.delete()


def test_token_store_corrupt_file_loads_as_none(tmp_path: Path) -> None:
    """Un fichier illisible ne lève pas : on retombe sur l'appairage."""
    path = tmp_path / "token.json"
    path.write_text("{not json", encoding="utf-8")
    assert auth.TokenStore(path).load() is None


def test_token_file_path_defaults_outside_repo(monkeypatch: pytest.MonkeyPatch) -> None:
    """Le défaut vit dans ``~/.fretwise`` — motif ignoré par git."""
    monkeypatch.delenv(auth.TOKEN_FILE_ENV, raising=False)
    path = auth.token_file_path()
    assert path.parent.name == ".fretwise"
    assert path.name == "tone3000_token.json"


def test_ensure_access_token_reuses_valid_stored_token(tmp_path: Path) -> None:
    """Un jeton valide évite tout appel réseau."""
    store = auth.TokenStore(tmp_path / "token.json")
    store.save(auth.TokenSet(access_token="stored", expires_at=10_000.0))

    def handler(_: httpx.Request) -> httpx.Response:  # pragma: no cover - ne doit pas être appelé
        raise AssertionError("aucun appel réseau attendu")

    with client_for(handler) as http:
        tokens = auth.ensure_access_token(store=store, http=http, now=lambda: 0.0)

    assert tokens.access_token == "stored"


def test_ensure_access_token_refreshes_expired_token(tmp_path: Path) -> None:
    """Un jeton expiré avec refresh est rafraîchi et re-persisté."""
    store = auth.TokenStore(tmp_path / "token.json")
    store.save(auth.TokenSet(access_token="old", refresh_token="rt", expires_at=1.0))

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/oauth/token")
        return httpx.Response(200, json={"access_token": "fresh", "expires_in": 900})

    with client_for(handler) as http:
        tokens = auth.ensure_access_token(store=store, http=http, now=lambda: 1_000.0)

    assert tokens.access_token == "fresh"
    stored = store.load()
    assert stored is not None
    assert stored.access_token == "fresh"


def test_ensure_access_token_runs_device_flow_and_persists(tmp_path: Path) -> None:
    """Sans jeton, le flux complet s'exécute et le résultat est stocké."""
    store = auth.TokenStore(tmp_path / "token.json")
    announced: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/oauth/device_authorization"):
            return httpx.Response(200, json=device_payload())
        return httpx.Response(200, json={"access_token": "paired", "refresh_token": "rt"})

    with client_for(handler) as http:
        tokens = auth.ensure_access_token(
            store=store,
            http=http,
            on_grant=lambda grant: announced.append(grant.user_code),
            sleep=lambda _: None,
            monotonic=lambda: 0.0,
            now=lambda: 0.0,
        )

    assert announced == ["ABCD-EFGH"]
    assert tokens.access_token == "paired"
    assert store.load() is not None


def test_ensure_access_token_non_interactive_refuses_device_flow(tmp_path: Path) -> None:
    """En mode non interactif, aucun appairage n'est lancé."""
    store = auth.TokenStore(tmp_path / "token.json")
    with pytest.raises(auth.Tone3000AuthError, match="désactivé"):
        auth.ensure_access_token(store=store, allow_device_flow=False)


def test_request_device_code_error_is_reported() -> None:
    """Un refus serveur est remonté avec son code OAuth."""

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "invalid_client"})

    with client_for(handler) as http:
        with pytest.raises(auth.Tone3000AuthError) as caught:
            auth.request_device_code(http=http)

    assert caught.value.code == "invalid_client"
