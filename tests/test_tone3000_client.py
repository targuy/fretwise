"""Client TONE3000 : garde-fous des endpoints payants, listes bornées, téléchargement.

Les deux tests décisifs sont :func:`test_search_path_is_refused_before_any_request`
et :func:`test_tone_zip_download_path_is_refused` — ils prouvent que
``/tones/search`` (palier commercial) et ``/tones/{id}/download`` (partenaires)
sont refusés **sans** atteindre le réseau.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable

import httpx
import pytest

from fretwise.tone3000 import client as client_module
from fretwise.tone3000.auth import TokenSet
from fretwise.tone3000.client import (
    BOUNDED_LISTINGS,
    Tone3000Client,
    Tone3000HTTPError,
    Tone3000TierError,
    assert_path_allowed,
)

BASE = "https://tone3000.test/api/v1"
TOKENS = TokenSet(access_token="unit-test-access-token", token_type="Bearer")


def build(
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    requests: list[httpx.Request] | None = None,
) -> Tone3000Client:
    """Construit un client branché sur un transport simulé, sans limitation de débit."""

    def wrapped(request: httpx.Request) -> httpx.Response:
        if requests is not None:
            requests.append(request)
        return handler(request)

    http = httpx.Client(transport=httpx.MockTransport(wrapped))
    return Tone3000Client(TOKENS, http=http, base_url=BASE, min_interval=0.0)


def refusing_handler(request: httpx.Request) -> httpx.Response:
    """Transport qui échoue si on l'atteint : prouve l'absence d'appel réseau."""
    raise AssertionError(f"aucune requête ne doit sortir, vue : {request.url}")


def test_commercial_tier_paths_cover_search_and_zip() -> None:
    """Les deux chemins hors palier gratuit sont déclarés avec leur motif."""
    assert len(client_module.COMMERCIAL_TIER_PATHS) == 2
    assert all(reason for reason in client_module.COMMERCIAL_TIER_PATHS.values())


@pytest.mark.parametrize(
    "path",
    ["/tones/search", "/tones/search?q=plexi", "tones/search/", "/tones/42/download"],
)
def test_assert_path_allowed_refuses_paid_tier_paths(path: str) -> None:
    """Le garde-fou travaille sur le chemin brut, avec ou sans ``/`` initial."""
    with pytest.raises(Tone3000TierError):
        assert_path_allowed(path)


@pytest.mark.parametrize("path", ["/tones/trending", "/tones/42", "/models", "/user"])
def test_assert_path_allowed_accepts_free_tier_paths(path: str) -> None:
    """Les chemins du palier gratuit passent."""
    assert_path_allowed(path)


def test_search_path_is_refused_before_any_request() -> None:
    """``search`` n'est pas une liste bornée : refus local, aucun appel réseau."""
    with build(refusing_handler) as client:
        with pytest.raises(Tone3000TierError, match="palier commercial"):
            client.tones("search")


def test_tone_zip_download_path_is_refused() -> None:
    """Le zip global ``/tones/{id}/download`` est réservé aux partenaires."""
    with build(refusing_handler) as client:
        with pytest.raises(Tone3000TierError, match="partenaires"):
            client.download_model("https://cdn.tone3000.test/tones/42/download")


def test_unknown_listing_is_refused_with_allowed_names() -> None:
    """Une liste inconnue est refusée en citant les listes autorisées."""
    with build(refusing_handler) as client:
        with pytest.raises(Tone3000TierError) as caught:
            client.tones("mine")
    for name in BOUNDED_LISTINGS:
        assert name in str(caught.value)


@pytest.mark.parametrize("listing", BOUNDED_LISTINGS)
def test_bounded_listings_hit_expected_path(listing: str) -> None:
    """Chaque liste bornée appelle ``GET /tones/<nom>`` avec le Bearer."""
    seen: list[httpx.Request] = []

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"tones": [{"id": 1, "title": "Plexi"}]})

    with build(handler, requests=seen) as client:
        tones = client.tones(listing)

    assert [tone["id"] for tone in tones] == [1]
    assert seen[0].url.path == f"/api/v1/tones/{listing}"
    assert seen[0].headers["authorization"] == "Bearer unit-test-access-token"


def test_listing_passes_pagination_and_filters() -> None:
    """Page, taille de page et filtres sont transmis en query string."""
    seen: list[httpx.Request] = []

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=[])

    with build(handler, requests=seen) as client:
        client.tones("latest", page=2, per_page=10, filters={"format": "nam"})

    params = seen[0].url.params
    assert params["page"] == "2"
    assert params["per_page"] == "10"
    assert params["format"] == "nam"


def test_listing_accepts_bare_list_and_data_envelope() -> None:
    """La liste est acceptée nue, ou enveloppée dans ``tones``/``data``."""
    with build(lambda _: httpx.Response(200, json=[{"id": 1}, "bruit"])) as client:
        assert client.tones("trending") == [{"id": 1}]
    with build(lambda _: httpx.Response(200, json={"data": [{"id": 2}]})) as client:
        assert client.tones("trending") == [{"id": 2}]
    with build(lambda _: httpx.Response(200, json={"unexpected": 1})) as client:
        assert client.tones("trending") == []


def test_tone_unwraps_envelope() -> None:
    """``/tones/{id}`` est rendu dépouillé de son enveloppe éventuelle."""
    with build(lambda _: httpx.Response(200, json={"tone": {"id": 7, "license": "CC-BY"}})) as c:
        assert c.tone(7) == {"id": 7, "license": "CC-BY"}


def test_models_requests_tone_id_query() -> None:
    """``/models`` est interrogé par ``tone_id``."""
    seen: list[httpx.Request] = []

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"models": [{"id": "m1", "size": "lite"}]})

    with build(handler, requests=seen) as client:
        models = client.models(7)

    assert seen[0].url.path == "/api/v1/models"
    assert seen[0].url.params["tone_id"] == "7"
    assert models[0]["size"] == "lite"


def test_download_model_returns_content_and_sha256() -> None:
    """Le téléchargement renvoie les octets, leur sha256 et le type MIME."""
    payload = b"NAM-BYTES"
    seen: list[httpx.Request] = []

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=payload, headers={"content-type": "application/json"})

    with build(handler, requests=seen) as client:
        downloaded = client.download_model("https://cdn.tone3000.test/models/m1.nam")

    assert downloaded.content == payload
    assert downloaded.sha256 == hashlib.sha256(payload).hexdigest()
    assert downloaded.size == len(payload)
    assert seen[0].headers["authorization"] == "Bearer unit-test-access-token"


def test_download_model_rejects_non_http_url() -> None:
    """Une URL non HTTP est refusée avant toute requête."""
    with build(refusing_handler) as client:
        with pytest.raises(Tone3000HTTPError, match="model_url"):
            client.download_model("file:///etc/passwd")


def test_download_model_refuses_oversized_payload(monkeypatch: pytest.MonkeyPatch) -> None:
    """Un corps démesuré est refusé plutôt qu'écrit sur disque."""
    monkeypatch.setattr(client_module, "MAX_DOWNLOAD_BYTES", 4)
    with build(lambda _: httpx.Response(200, content=b"beaucoup trop long")) as client:
        with pytest.raises(Tone3000HTTPError, match="limite locale"):
            client.download_model("https://cdn.tone3000.test/models/m1.nam")


def test_http_error_carries_status_and_tier_hint() -> None:
    """Un 403 est rendu avec un indice de palier insuffisant."""
    with build(lambda _: httpx.Response(403, text="forbidden")) as client:
        with pytest.raises(Tone3000HTTPError) as caught:
            client.user()

    assert caught.value.status_code == 403
    assert "palier insuffisant" in str(caught.value)


def test_non_json_response_raises() -> None:
    """Un corps non JSON sur un endpoint JSON est une erreur explicite."""
    with build(lambda _: httpx.Response(200, content=b"<html/>")) as client:
        with pytest.raises(Tone3000HTTPError, match="non JSON"):
            client.user()


def test_user_returns_profile_mapping() -> None:
    """``/user`` renvoie le profil du compte lié."""
    with build(lambda _: httpx.Response(200, json={"id": 3, "email": "a@b.c"})) as client:
        assert client.user()["email"] == "a@b.c"
    with build(lambda _: httpx.Response(200, json=["inattendu"])) as client:
        assert client.user() == {}


def test_rate_limit_spaces_requests() -> None:
    """La limitation de débit attend l'écart minimal entre deux requêtes."""
    waits: list[float] = []
    clock = iter([0.0, 0.1, 0.6])
    http = httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json={"tones": []}))
    )
    client = Tone3000Client(
        TOKENS,
        http=http,
        base_url=BASE,
        min_interval=0.6,
        sleep=waits.append,
        monotonic=lambda: next(clock),
    )
    with client:
        client.tones("trending")
        client.tones("latest")

    assert waits == [pytest.approx(0.5)]
