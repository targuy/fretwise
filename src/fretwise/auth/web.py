"""Web wiring for multi-user OIDC auth and per-user storage.

``setup_auth`` is called from the app factory only when auth is enabled; when it
is not, none of this runs and the app behaves as the original single-user tool.

Heavy/optional dependencies (Authlib, Starlette SessionMiddleware) are imported
lazily inside :func:`setup_auth`, so importing this module never requires them.
"""

from __future__ import annotations

import json
import logging
import threading
from collections import deque
from contextvars import ContextVar
from pathlib import Path
from time import time
from typing import Any

# FastAPI is always available here: this module is only imported by the web app
# (fretwise.web.app), which depends on FastAPI. These names must live in the
# module globals — with ``from __future__ import annotations`` active, FastAPI
# resolves route annotations (e.g. ``request: Request``) against the function's
# module globals, not its enclosing-function locals. Keeping the import inside
# ``setup_auth`` made every route annotation unresolvable, so FastAPI treated
# ``request`` as a required query param and every auth endpoint returned 422.
# Genuinely optional deps (Authlib, Starlette SessionMiddleware) stay lazy below.
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from fretwise.auth.accounts import EmailAlreadyRegistered, LocalAccountStore, normalize_email
from fretwise.auth.config import AuthConfig
from fretwise.auth.mailer import SmtpConfig, load_smtp_config, send_activation_email
from fretwise.auth.models import User, allowed_backends
from fretwise.auth.passwords import verify_password
from fretwise.auth.secrets import UserSecretsStore
from fretwise.auth.users import UserStore

_LOG = logging.getLogger("fretwise.auth")

# Static auth pages live in the web package (src/fretwise/web/static).
_STATIC_DIR = Path(__file__).resolve().parents[1] / "web" / "static"

# Holds the authenticated user for the current request. Set by the pure-ASGI
# middleware below (which runs in the same task as the endpoint, so the value
# reaches both async and threadpool/sync endpoints).
_REQUEST_USER: ContextVar[User | None] = ContextVar("fretwise_request_user", default=None)
# Login throttling, keyed by client address + submitted email. The email is chosen
# by the (unauthenticated) client, so both tables are purged of expired entries
# and capped. Both are kept oldest first, which makes purge and eviction cheap.
_FAILED_LOGINS: dict[str, deque[float]] = {}
_LOCKED_LOGINS: dict[str, float] = {}
_FAILED_LOGIN_LOCK = threading.Lock()
_MAX_TRACKED_LOGINS = 10_000
# Longest valid email address (RFC 5321); keeps the size of each key bounded too.
_MAX_LOGIN_KEY_EMAIL_LENGTH = 254

# /api paths reachable without authentication when multi-user mode is on.
_PUBLIC_API_PATHS = frozenset({
    "/api/me",
    "/api/auth/methods",
    "/api/auth/register",
    "/api/auth/login",
    "/api/auth/resend",
    # These native-app paths bypass the browser-session gate only because
    # rigstudio_routes.py performs its own one-time-code or Bearer validation.
    "/api/rigstudio/native/exchange",
    "/api/rigstudio/native/association",
    "/api/rigstudio/native/device",
})


def current_request_user() -> User | None:
    """Return the user authenticated for the current request, if any."""
    return _REQUEST_USER.get()


def _login_key(request: Request, email: str) -> str:
    login = normalize_email(email)[:_MAX_LOGIN_KEY_EMAIL_LENGTH] or "anonymous"
    ip = request.client.host if request.client and request.client.host else "unknown"
    return f"{ip}|{login}"


def _purge_expired_logins(now: float, config: AuthConfig) -> None:
    """Drop every expired failure window and lockout, whatever its key.

    Must be called with ``_FAILED_LOGIN_LOCK`` held. Entries are oldest first, so
    only the expired ones (plus one) are visited.
    """
    cutoff = now - config.login_window_seconds
    while _FAILED_LOGINS:
        key = next(iter(_FAILED_LOGINS))
        if _FAILED_LOGINS[key][-1] >= cutoff:
            break
        del _FAILED_LOGINS[key]
    while _LOCKED_LOGINS:
        key = next(iter(_LOCKED_LOGINS))
        if _LOCKED_LOGINS[key] > now:
            break
        del _LOCKED_LOGINS[key]


def _login_lockout_remaining(key: str, now: float, config: AuthConfig) -> int:
    if (
        config.login_attempts <= 0
        or config.login_window_seconds <= 0
        or config.login_lockout_seconds <= 0
    ):
        return 0
    with _FAILED_LOGIN_LOCK:
        until = _LOCKED_LOGINS.get(key)
        if until is None:
            return 0
        remaining = int(until - now)
        if remaining <= 0:
            _LOCKED_LOGINS.pop(key, None)
            _FAILED_LOGINS.pop(key, None)
            return 0
        return remaining


def _register_login_failure(key: str, now: float, config: AuthConfig) -> None:
    if (
        config.login_attempts <= 0
        or config.login_window_seconds <= 0
        or config.login_lockout_seconds <= 0
    ):
        return
    with _FAILED_LOGIN_LOCK:
        _purge_expired_logins(now, config)
        attempts = _FAILED_LOGINS.pop(key, None) or deque()
        cutoff = now - config.login_window_seconds
        while attempts and attempts[0] < cutoff:
            attempts.popleft()
        attempts.append(now)
        # Re-inserting moves the key to the end: both tables stay oldest first.
        if len(attempts) >= config.login_attempts:
            _LOCKED_LOGINS.pop(key, None)
            _LOCKED_LOGINS[key] = now + config.login_lockout_seconds
        else:
            _FAILED_LOGINS[key] = attempts
        for table in (_FAILED_LOGINS, _LOCKED_LOGINS):
            while len(table) > _MAX_TRACKED_LOGINS:
                del table[next(iter(table))]


def _register_login_success(key: str) -> None:
    with _FAILED_LOGIN_LOCK:
        _FAILED_LOGINS.pop(key, None)
        _LOCKED_LOGINS.pop(key, None)


class UserContextMiddleware:
    """Pure-ASGI middleware: resolve the session user and gate /api routes.

    Pure ASGI (not BaseHTTPMiddleware) so the ContextVar set here is visible to
    downstream endpoints, including sync endpoints run in the threadpool.
    """

    def __init__(self, app: Any, user_store: UserStore) -> None:
        self.app = app
        self.user_store = user_store

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        session = scope.get("session") or {}
        uid = session.get("user_id")
        user = self.user_store.get(uid) if uid else None
        path = scope.get("path", "")
        if user is None and self._is_protected(path):
            await self._send_401(send)
            return
        token = _REQUEST_USER.set(user)
        try:
            await self.app(scope, receive, send)
        finally:
            _REQUEST_USER.reset(token)

    @staticmethod
    def _is_protected(path: str) -> bool:
        return path.startswith("/api/") and path not in _PUBLIC_API_PATHS

    @staticmethod
    async def _send_401(send: Any) -> None:
        body = json.dumps({"detail": "Authentication required"}).encode()
        await send({
            "type": "http.response.start",
            "status": 401,
            "headers": [(b"content-type", b"application/json")],
        })
        await send({"type": "http.response.body", "body": body})


def setup_auth(
    app: Any,
    config: AuthConfig,
    user_store: UserStore,
    secrets_store: UserSecretsStore,
    account_store: LocalAccountStore,
    *,
    smtp_config: SmtpConfig | None = None,
) -> None:
    """Install session auth (email/password + optional OIDC) and routes."""
    from starlette.middleware.sessions import SessionMiddleware

    if not config.secret_key:
        raise RuntimeError(
            "FRETWISE_SECRET_KEY must be set to enable multi-user auth "
            "(used for session signing and credential encryption)."
        )

    smtp_cfg = smtp_config if smtp_config is not None else load_smtp_config()

    # Seed the env-configured local admin (email + precomputed password hash).
    # Idempotent: creates the pre-activated admin on first start, refreshes the
    # hash on later starts if it changed. This makes FretWise usable with a
    # password login even when no OIDC provider is configured.
    if config.has_local_admin:
        admin = account_store.ensure_admin(config.admin_email, config.admin_password_hash)
        user_store.get_or_create(admin.user_id, email=admin.email, is_admin=True)

    # OIDC is optional — only pull in Authlib when a provider is configured, so
    # email/password-only deployments don't need it.
    oauth = None
    if config.providers:
        from authlib.integrations.starlette_client import OAuth

        oauth = OAuth()
        for p in config.providers:
            oauth.register(
                name=p.name,
                client_id=p.client_id,
                client_secret=p.client_secret,
                server_metadata_url=p.server_metadata_url,
                client_kwargs={"scope": p.scopes, "access_type": "offline", "prompt": "consent"},
            )
        app.state.oauth = oauth

    # Order matters: add the user-context middleware first so that, after the
    # SessionMiddleware is added (and becomes outer), the session is already
    # populated into the ASGI scope when UserContextMiddleware runs.
    app.add_middleware(UserContextMiddleware, user_store=user_store)
    app.add_middleware(
        SessionMiddleware,
        secret_key=config.secret_key,
        session_cookie=config.session_cookie_name,
        max_age=config.session_max_age_seconds,
        same_site="lax",
        https_only=config.base_url.startswith("https://"),
    )

    router = APIRouter()

    def _abs_url(request: Request, path: str) -> str:
        base = config.base_url or str(request.base_url).rstrip("/")
        return f"{base}{path}"

    def _serve_page(name: str) -> Any:
        html = (_STATIC_DIR / name).read_text(encoding="utf-8")
        return HTMLResponse(content=html)

    # --- Page routes (login / register) -----------------------------------

    @router.get("/login")
    async def login_page() -> Any:
        if current_request_user() is not None:
            return RedirectResponse(url="/", status_code=303)
        return _serve_page("login.html")

    @router.get("/register")
    async def register_page() -> Any:
        if current_request_user() is not None:
            return RedirectResponse(url="/", status_code=303)
        return _serve_page("register.html")

    @router.get("/api/auth/methods")
    async def auth_methods() -> JSONResponse:
        return JSONResponse({
            "password": True,
            "providers": [p.name for p in config.providers],
        })

    # --- Email + password (local accounts) --------------------------------

    @router.post("/api/auth/register")
    async def register_account(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Invalid JSON body")
        email = str(body.get("email", ""))
        password = str(body.get("password", ""))
        try:
            account = account_store.register(email, password)
        except EmailAlreadyRegistered:
            # Don't reveal whether the email already exists (anti-enumeration).
            return JSONResponse(
                {"status": "ok", "message": "Check your email to activate your account."}
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc))
        send_activation_email(
            account.email,
            _abs_url(request, f"/auth/activate?token={account.activation_token}"),
            config=smtp_cfg,
        )
        return JSONResponse(
            {"status": "ok", "message": "Check your email to activate your account."}
        )

    @router.get("/auth/activate")
    async def activate_account(request: Request, token: str = "") -> Any:
        account = account_store.activate(token)
        if account is None:
            return RedirectResponse(url="/login?error=activation", status_code=303)
        user_store.get_or_create(
            account.user_id, email=account.email,
            is_admin=config.is_admin_email(account.email),
        )
        return RedirectResponse(url="/login?activated=1", status_code=303)

    @router.post("/api/auth/login")
    async def local_login(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Invalid JSON body")
        email = normalize_email(str(body.get("email", "")))
        password = str(body.get("password", ""))
        login_key = _login_key(request, email)
        lock_remaining = _login_lockout_remaining(login_key, time(), config)
        if lock_remaining:
            raise HTTPException(
                429,
                "Too many failed login attempts. Retry later.",
                headers={"Retry-After": str(lock_remaining)},
            )
        existing = account_store.get(email)
        if existing is not None and not existing.is_active and verify_password(
            password, existing.password_hash
        ):
            _register_login_failure(login_key, time(), config)
            raise HTTPException(403, "Account not activated — check your email.")
        account = account_store.verify_login(email, password)
        if account is None:
            _register_login_failure(login_key, time(), config)
            raise HTTPException(401, "Invalid email or password.")
        request.session.clear()
        _register_login_success(login_key)
        user = user_store.get_or_create(
            account.user_id, email=account.email,
            is_admin=config.is_admin_email(account.email),
        )
        request.session["user_id"] = user.id
        return JSONResponse({"status": "ok"})

    @router.post("/api/auth/resend")
    async def resend_activation(request: Request) -> JSONResponse:
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Invalid JSON body")
        account = account_store.new_activation_token(normalize_email(str(body.get("email", ""))))
        if account is not None and not account.is_active and account.activation_token:
            send_activation_email(
                account.email,
                _abs_url(request, f"/auth/activate?token={account.activation_token}"),
                config=smtp_cfg,
            )
        return JSONResponse(
            {"status": "ok", "message": "If the account exists and is inactive, a link was sent."}
        )

    # --- OIDC (optional) --------------------------------------------------

    def _redirect_uri(request: Request, provider: str) -> str:
        if config.base_url:
            return f"{config.base_url}/auth/callback/{provider}"
        return str(request.url_for("auth_callback", provider=provider))

    @router.get("/auth/login")
    @router.get("/auth/login/{provider}")
    async def login(request: Request, provider: str | None = None) -> Any:
        if oauth is None:
            raise HTTPException(404, "No OIDC provider configured")
        provider = provider or (config.providers[0].name if config.providers else "")
        client = oauth.create_client(provider)
        if client is None:
            raise HTTPException(404, f"Unknown auth provider: {provider}")
        # Google only returns a refresh token (needed for long-lived Drive access)
        # when access_type=offline AND prompt=consent are on the *authorization*
        # URL. Authlib forwards `prompt` from client_kwargs but drops the
        # Google-specific `access_type`, so pass it explicitly here.
        extra: dict[str, str] = {}
        if provider == "google":
            extra = {
                "access_type": "offline",
                "prompt": "consent",
                "include_granted_scopes": "true",
            }
        return await client.authorize_redirect(
            request, _redirect_uri(request, provider), **extra
        )

    @router.get("/auth/callback/{provider}", name="auth_callback")
    async def auth_callback(request: Request, provider: str) -> Any:
        if oauth is None:
            raise HTTPException(404, f"Unknown auth provider: {provider}")
        client = oauth.create_client(provider)
        if client is None:
            raise HTTPException(404, f"Unknown auth provider: {provider}")
        # The token exchange can fail for reasons outside our control: the user
        # declined consent, Google refused a restricted scope (unverified app /
        # non-test-user), or the CSRF state cookie was lost. Authlib raises
        # (OAuthError, MismatchingStateError, …) for these. Don't let them become
        # an opaque 500 — log the cause and send the user back to /login with a
        # readable banner instead.
        try:
            token = await client.authorize_access_token(request)
            userinfo = token.get("userinfo") or await client.userinfo(token=token)
        except Exception as exc:  # noqa: BLE001 - surface as a clean login error
            _LOG.warning("OIDC callback failed for provider %s: %r", provider, exc)
            return RedirectResponse(url="/login?error=oauth", status_code=303)
        subject = userinfo.get("sub") or userinfo.get("email")
        if not subject:
            raise HTTPException(400, "Identity provider returned no subject")
        uid = f"{provider}:{subject}"
        email = userinfo.get("email", "")
        user_store.get_or_create(
            uid, email=email, name=userinfo.get("name", ""),
            is_admin=config.is_admin_email(email),
        )
        request.session["user_id"] = uid

        # Capture the Google OAuth grant so the user can use their own Drive
        # without sharing a service account. Best-effort: skipped if no secret
        # key is configured for encryption.
        if provider == "google" and token.get("access_token"):
            try:
                existing = secrets_store.get(uid) or {}
                existing["google_oauth"] = {
                    "token": token.get("access_token"),
                    "refresh_token": token.get("refresh_token"),
                    "token_uri": "https://oauth2.googleapis.com/token",
                    "client_id": config.provider("google").client_id,  # type: ignore[union-attr]
                    "client_secret": config.provider("google").client_secret,  # type: ignore[union-attr]
                    "scopes": ["https://www.googleapis.com/auth/drive"],
                }
                secrets_store.set(uid, existing)
            except Exception:  # noqa: BLE001 - never fail login on secret write
                pass
        return RedirectResponse(url="/", status_code=303)

    @router.get("/auth/logout")
    async def logout(request: Request) -> Any:
        request.session.pop("user_id", None)
        # Land on the login page (not "/"), so after signing out of Google the
        # user can immediately sign in again — e.g. as the local admin. When
        # unauthenticated, /login serves the login page (it only bounces to "/"
        # when a session is still active).
        return RedirectResponse(url="/login", status_code=303)

    @router.get("/api/me")
    async def me() -> JSONResponse:
        user = current_request_user()
        if user is None:
            return JSONResponse({"authenticated": False})
        return JSONResponse({
            "authenticated": True,
            "id": user.id,
            "email": user.email,
            "name": user.name,
            "is_admin": user.is_admin,
            "storage_backend": user.storage_backend,
            "has_storage": user.has_storage,
            "available_backends": sorted(allowed_backends(user.is_admin)),
        })

    @router.post("/api/storage/connect")
    async def connect_storage(request: Request) -> JSONResponse:
        """Connect the current user's own cloud storage (per-user, isolated)."""
        user = current_request_user()
        if user is None:
            raise HTTPException(401, "Authentication required")
        try:
            body = await request.json()
        except Exception:
            raise HTTPException(400, "Invalid JSON body")
        backend = str(body.get("backend", "")).lower()
        permitted = allowed_backends(user.is_admin)
        if backend not in permitted:
            raise HTTPException(
                400, f"backend must be one of {sorted(permitted)}",
            )
        config_part = dict(body.get("config", {}) or {})
        credentials = dict(body.get("credentials", {}) or {})

        # Admin-only server-local library: no credentials, no config needed.
        if backend == "local":
            user_store.set_storage(user.id, "local", {})
            return JSONResponse({"status": "connected", "backend": "local"})

        # Google Drive reuses the OAuth grant captured at login. Store it under
        # the "google_oauth" key — the same shape the login callback writes — so
        # a later re-login (e.g. to widen the Drive scope) transparently updates
        # the token the resolver uses, instead of leaving a stale flat copy.
        if backend == "gdrive":
            if not credentials:
                stored = secrets_store.get(user.id) or {}
                credentials = dict(stored.get("google_oauth", {}))
            if not credentials:
                raise HTTPException(
                    400, "Sign in with Google (Drive permission) before connecting Drive.",
                )
            # Keep all scores in one app-owned folder; create (or reuse) it now
            # and remember its id, unless the caller supplied one.
            if not config_part.get("folder_id"):
                from fretwise.storage.gdrive import ensure_app_folder, service_from_oauth

                try:
                    service = service_from_oauth(credentials)
                    config_part["folder_id"] = ensure_app_folder(service)
                except Exception as exc:  # noqa: BLE001 - surface a clean setup error
                    raise HTTPException(502, f"Could not set up the Drive folder: {exc}")
            try:
                existing = secrets_store.get(user.id) or {}
                existing["google_oauth"] = credentials
                secrets_store.set(user.id, existing)
            except Exception as exc:  # noqa: BLE001 - surface a clean setup error
                raise HTTPException(500, f"Could not store credentials: {exc}")
            user_store.set_storage(user.id, "gdrive", config_part)
            return JSONResponse({"status": "connected", "backend": "gdrive"})

        try:
            secrets_store.set(user.id, credentials)
        except Exception as exc:  # noqa: BLE001 - surface a clean setup error
            raise HTTPException(500, f"Could not store credentials: {exc}")
        user_store.set_storage(user.id, backend, config_part)
        return JSONResponse({"status": "connected", "backend": backend})

    @router.post("/api/storage/disconnect")
    async def disconnect_storage() -> JSONResponse:
        user = current_request_user()
        if user is None:
            raise HTTPException(401, "Authentication required")
        secrets_store.delete(user.id)
        user_store.set_storage(user.id, "", {})
        return JSONResponse({"status": "disconnected"})

    app.include_router(router)


__all__ = ["UserContextMiddleware", "current_request_user", "setup_auth"]
