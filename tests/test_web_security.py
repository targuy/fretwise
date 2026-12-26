"""Security-hardening regression tests for the web app."""

from __future__ import annotations

import asyncio
from collections import deque
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException

from fretwise.auth import web as auth_web
from fretwise.auth.config import AuthConfig
from fretwise.auth.models import User
from fretwise.auth.web import _REQUEST_USER
from fretwise.web.app import (
    _MAX_SCORE_UPLOAD_BYTES,
    _read_upload_limited,
    _require_admin,
    _resolve_allowed_hosts,
    _resolve_file,
    create_app,
)

# --- _resolve_file: extension allowlist (arbitrary-read fix) ----------------

def test_resolve_file_rejects_unsupported_extension(tmp_path: Path) -> None:
    """A non-score file in fixtures_dir must not be resolvable/served."""
    secret = tmp_path / "id_rsa"
    secret.write_text("PRIVATE KEY")
    app = create_app(tmp_path)
    with pytest.raises(HTTPException) as exc:
        _resolve_file(app, "id_rsa")
    assert exc.value.status_code == 400


def test_resolve_file_accepts_supported_score_file(tmp_path: Path) -> None:
    score = tmp_path / "song.gp"
    score.write_bytes(b"PK\x03\x04")  # zip magic — existence is all that matters here
    app = create_app(tmp_path)
    assert _resolve_file(app, "song.gp") == score


def test_resolve_file_strips_path_traversal(tmp_path: Path) -> None:
    """Even a supported extension cannot escape fixtures_dir via traversal."""
    app = create_app(tmp_path)
    with pytest.raises(HTTPException) as exc:
        _resolve_file(app, "../../evil.gp")
    # Basename-stripped to 'evil.gp' which does not exist -> 404 (never escapes).
    assert exc.value.status_code == 404


# --- _read_upload_limited: streaming size cap (DoS fix) ---------------------

class _FakeUpload:
    """Minimal async stand-in for starlette's UploadFile."""

    def __init__(self, data: bytes) -> None:
        self._data = data
        self._sent = False

    async def read(self, _size: int = -1) -> bytes:
        if self._sent:
            return b""
        self._sent = True
        return self._data


def test_read_upload_limited_accepts_within_limit() -> None:
    payload = b"x" * 10
    got = asyncio.run(_read_upload_limited(_FakeUpload(payload), 1024))
    assert got == payload


def test_read_upload_limited_rejects_oversized() -> None:
    payload = b"x" * 4096
    with pytest.raises(HTTPException) as exc:
        asyncio.run(_read_upload_limited(_FakeUpload(payload), 16))
    assert exc.value.status_code == 413


def test_score_upload_limit_is_bounded() -> None:
    assert 0 < _MAX_SCORE_UPLOAD_BYTES <= 256 * 1024 * 1024


# --- host allowlist (DNS-rebinding fix) -------------------------------------

def test_resolve_allowed_hosts_defaults_to_loopback(monkeypatch: Any) -> None:
    monkeypatch.delenv("FRETWISE_ALLOWED_HOSTS", raising=False)
    hosts = _resolve_allowed_hosts(None)
    assert "127.0.0.1" in hosts
    assert "localhost" in hosts
    assert "*" not in hosts


def test_resolve_allowed_hosts_env_override(monkeypatch: Any) -> None:
    monkeypatch.setenv("FRETWISE_ALLOWED_HOSTS", "example.test, *")
    assert _resolve_allowed_hosts(None) == ["example.test", "*"]


def test_resolve_allowed_hosts_explicit_arg_wins(monkeypatch: Any) -> None:
    monkeypatch.setenv("FRETWISE_ALLOWED_HOSTS", "ignored.test")
    assert _resolve_allowed_hosts(["only.test"]) == ["only.test"]


# --- _require_admin: server-global routes gated in multi-user ---------------

def test_require_admin_is_noop_in_single_user(tmp_path: Path) -> None:
    app = create_app(tmp_path)  # no auth configured -> single-user
    assert app.state.multiuser is False
    _require_admin(app)  # must not raise


def test_require_admin_blocks_anonymous_and_non_admin(tmp_path: Path) -> None:
    app = create_app(tmp_path)
    app.state.multiuser = True  # simulate multi-user without standing up OIDC

    # Anonymous (no request user) -> 401
    with pytest.raises(HTTPException) as exc:
        _require_admin(app)
    assert exc.value.status_code == 401

    # Authenticated non-admin -> 403
    token = _REQUEST_USER.set(User(id="google:u", is_admin=False))
    try:
        with pytest.raises(HTTPException) as exc:
            _require_admin(app)
        assert exc.value.status_code == 403
    finally:
        _REQUEST_USER.reset(token)

    # Admin -> allowed
    token = _REQUEST_USER.set(User(id="google:a", is_admin=True))
    try:
        _require_admin(app)  # must not raise
    finally:
        _REQUEST_USER.reset(token)


def test_multiuser_setup_fails_closed_without_secret_key(monkeypatch: Any) -> None:
    """Configuring OIDC but no FRETWISE_SECRET_KEY must refuse to boot, never
    silently degrade to unauthenticated single-user."""
    pytest.importorskip("authlib")
    monkeypatch.setenv("FRETWISE_GOOGLE_CLIENT_ID", "x")
    monkeypatch.setenv("FRETWISE_GOOGLE_CLIENT_SECRET", "y")
    monkeypatch.delenv("FRETWISE_SECRET_KEY", raising=False)
    monkeypatch.delenv("FRETWISE_AUTH_ENABLED", raising=False)
    with pytest.raises(RuntimeError):
        create_app()


# --- env-configured local admin (password login, no OIDC) -------------------

def _clear_auth_env(monkeypatch: Any) -> None:
    for var in (
        "FRETWISE_AUTH_ENABLED", "FRETWISE_GOOGLE_CLIENT_ID", "FRETWISE_GOOGLE_CLIENT_SECRET",
        "FRETWISE_OIDC_ISSUER", "FRETWISE_OIDC_CLIENT_ID", "FRETWISE_OIDC_CLIENT_SECRET",
        "FRETWISE_ADMIN_EMAILS", "FRETWISE_ADMIN_EMAIL", "FRETWISE_ADMIN_PASSWORD_HASH",
        "FRETWISE_SECRET_KEY", "FRETWISE_BASE_URL",
        "FRETWISE_SESSION_COOKIE_NAME", "FRETWISE_AUTH_SESSION_MAX_AGE_SECONDS",
        "FRETWISE_AUTH_LOGIN_ATTEMPTS", "FRETWISE_AUTH_LOGIN_WINDOW_SECONDS",
        "FRETWISE_AUTH_LOGIN_LOCKOUT_SECONDS",
    ):
        monkeypatch.delenv(var, raising=False)


def test_local_admin_no_oidc_seeds_admin_and_logs_in(monkeypatch: Any, tmp_path: Path) -> None:
    """Local admin (email + password hash, no OIDC) boots into multi-user mode,
    seeds a pre-activated admin, and serves password login + admin-only routes."""
    pytest.importorskip("itsdangerous")
    from starlette.testclient import TestClient

    from fretwise.auth.passwords import hash_password

    _clear_auth_env(monkeypatch)
    monkeypatch.setenv("FRETWISE_SECRET_KEY", "test-secret-key-not-a-password")
    monkeypatch.setenv("FRETWISE_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("FRETWISE_ADMIN_EMAIL", "admin@example.com")
    # NOTE: the password is hashed here at test time; only the hash hits the env.
    monkeypatch.setenv("FRETWISE_ADMIN_PASSWORD_HASH", hash_password("test-admin-password"))

    app = create_app(tmp_path / "partitions")
    assert app.state.multiuser is True

    # The admin account was seeded, pre-activated, from the env hash.
    seeded = app.state.account_store.get("admin@example.com")
    assert seeded is not None and seeded.is_active

    with TestClient(app) as client:
        # No OIDC providers, password method available.
        methods = client.get("/api/auth/methods").json()
        assert methods["password"] is True
        assert methods["providers"] == []

        # Wrong password -> 401.
        bad = client.post(
            "/api/auth/login", json={"email": "admin@example.com", "password": "wrong"},
        )
        assert bad.status_code == 401

        # Correct password -> session established, recognised as admin.
        ok = client.post(
            "/api/auth/login",
            json={"email": "admin@example.com", "password": "test-admin-password"},
        )
        assert ok.status_code == 200
        me = client.get("/api/me").json()
        assert me["authenticated"] is True and me["is_admin"] is True
        # Admin gets the server-local library as a storage option.
        assert "local" in me["available_backends"]


def test_local_admin_login_lockout(monkeypatch: Any, tmp_path: Path) -> None:
    """After repeated failed passwords, login must return 429 with Retry-After."""
    pytest.importorskip("itsdangerous")
    from starlette.testclient import TestClient

    from fretwise.auth.passwords import hash_password

    _clear_auth_env(monkeypatch)
    monkeypatch.setenv("FRETWISE_SECRET_KEY", "test-secret-key")
    monkeypatch.setenv("FRETWISE_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("FRETWISE_ADMIN_EMAIL", "admin@example.com")
    monkeypatch.setenv("FRETWISE_ADMIN_PASSWORD_HASH", hash_password("test-admin-password"))
    monkeypatch.setenv("FRETWISE_AUTH_LOGIN_ATTEMPTS", "3")
    monkeypatch.setenv("FRETWISE_AUTH_LOGIN_WINDOW_SECONDS", "120")
    monkeypatch.setenv("FRETWISE_AUTH_LOGIN_LOCKOUT_SECONDS", "5")

    app = create_app(tmp_path / "partitions")
    with TestClient(app) as client:
        bad_payload = {"email": "admin@example.com", "password": "wrong-password"}
        for _ in range(3):
            bad = client.post("/api/auth/login", json=bad_payload)
            assert bad.status_code == 401
        locked = client.post("/api/auth/login", json=bad_payload)
        assert locked.status_code == 429
        assert int(locked.headers["Retry-After"]) > 0


@pytest.fixture
def login_throttle(monkeypatch: Any, tmp_path: Path) -> AuthConfig:
    """Empty throttling tables, and a config with 3 attempts / 100 s / 200 s."""
    failed: dict[str, deque[float]] = {}
    locked: dict[str, float] = {}
    monkeypatch.setattr(auth_web, "_FAILED_LOGINS", failed)
    monkeypatch.setattr(auth_web, "_LOCKED_LOGINS", locked)
    return AuthConfig(
        enabled=True, secret_key="k", base_url="", data_dir=tmp_path, cache_root=tmp_path,
        login_attempts=3, login_window_seconds=100, login_lockout_seconds=200,
    )


def test_login_throttle_expired_entries_are_purged_for_every_key(
    login_throttle: AuthConfig,
) -> None:
    for i in range(50):
        auth_web._register_login_failure(f"ip|failed{i}", 1000.0, login_throttle)
    for _ in range(3):
        auth_web._register_login_failure("ip|locked", 1000.0, login_throttle)
    assert len(auth_web._FAILED_LOGINS) == 50
    assert set(auth_web._LOCKED_LOGINS) == {"ip|locked"}

    # Windows (100 s) are over, the lockout (200 s) is not.
    auth_web._register_login_failure("ip|new", 1150.0, login_throttle)
    assert set(auth_web._FAILED_LOGINS) == {"ip|new"}
    assert auth_web._login_lockout_remaining("ip|locked", 1150.0, login_throttle) == 50

    auth_web._register_login_failure("ip|new", 1200.0, login_throttle)
    assert not auth_web._LOCKED_LOGINS


def test_login_throttle_active_window_survives_purge(login_throttle: AuthConfig) -> None:
    """A key that keeps failing is not dropped because it was created first."""
    auth_web._register_login_failure("ip|target", 1000.0, login_throttle)
    auth_web._register_login_failure("ip|other", 1010.0, login_throttle)
    auth_web._register_login_failure("ip|target", 1090.0, login_throttle)
    auth_web._register_login_failure("ip|new", 1120.0, login_throttle)
    assert set(auth_web._FAILED_LOGINS) == {"ip|target", "ip|new"}

    auth_web._register_login_failure("ip|target", 1130.0, login_throttle)
    auth_web._register_login_failure("ip|target", 1140.0, login_throttle)
    assert auth_web._login_lockout_remaining("ip|target", 1140.0, login_throttle) == 200


def test_login_throttle_distinct_emails_flood_stays_bounded(
    login_throttle: AuthConfig, monkeypatch: Any,
) -> None:
    monkeypatch.setattr(auth_web, "_MAX_TRACKED_LOGINS", 20)
    for i in range(100):
        for _ in range(1 + 2 * (i % 2)):  # odd keys get locked, even ones only fail
            auth_web._register_login_failure(f"ip|{i}", 1000.0 + i / 100, login_throttle)
        assert len(auth_web._FAILED_LOGINS) <= 20
        assert len(auth_web._LOCKED_LOGINS) <= 20
    # The oldest entries were evicted, the most recent ones are kept.
    assert "ip|0" not in auth_web._FAILED_LOGINS and "ip|98" in auth_web._FAILED_LOGINS
    assert list(auth_web._LOCKED_LOGINS) == [f"ip|{i}" for i in range(61, 101, 2)]


def test_login_key_oversized_email_is_truncated() -> None:
    from starlette.requests import Request

    request = Request({"type": "http", "client": ("192.0.2.1", 1), "headers": []})
    key = auth_web._login_key(request, "a" * 1_000_000)
    assert len(key) <= len("192.0.2.1|") + 254


def test_local_admin_reseed_is_idempotent_across_app_creates(
    monkeypatch: Any, tmp_path: Path,
) -> None:
    pytest.importorskip("itsdangerous")
    from fretwise.auth.passwords import hash_password

    _clear_auth_env(monkeypatch)
    monkeypatch.setenv("FRETWISE_SECRET_KEY", "test-secret-key")
    monkeypatch.setenv("FRETWISE_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("FRETWISE_ADMIN_EMAIL", "admin@example.com")
    monkeypatch.setenv("FRETWISE_ADMIN_PASSWORD_HASH", hash_password("first-pw"))

    app1 = create_app(tmp_path / "partitions")
    assert app1.state.account_store.verify_login("admin@example.com", "first-pw") is not None

    # Recreate the app with a rotated hash -> the stored credential updates.
    monkeypatch.setenv("FRETWISE_ADMIN_PASSWORD_HASH", hash_password("second-pw"))
    app2 = create_app(tmp_path / "partitions")
    store = app2.state.account_store
    assert store.verify_login("admin@example.com", "second-pw") is not None
    assert store.verify_login("admin@example.com", "first-pw") is None
    # Still exactly one account file (idempotent, no duplicates).
    assert len(list((tmp_path / "data" / "accounts").glob("*.json"))) == 1


def test_single_user_mode_unchanged_when_no_auth(monkeypatch: Any, tmp_path: Path) -> None:
    _clear_auth_env(monkeypatch)
    app = create_app(tmp_path)
    assert app.state.multiuser is False
    assert app.state.__dict__.get("account_store") is None  # no auth wiring in single-user
