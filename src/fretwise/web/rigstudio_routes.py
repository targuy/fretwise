"""Authenticated FretWise ↔ Rig Studio association API.

Native Rig Studio documents are stored as per-user artifacts in a dedicated
SQLite database. They are deliberately separate from the legacy ``gear.v2``
and HeadRush rig formats.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import re
import secrets
import sqlite3
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse

from fretwise.auth.models import User
from fretwise.auth.web import current_request_user
from fretwise.storage import SUPPORTED_SCORE_EXTS, StorageValidationError, safe_score_name

_LOG = logging.getLogger("fretwise.rigstudio")
_MAX_BODY_BYTES = 2 * 1024 * 1024
_PAIRING_TTL_SECONDS = 5 * 60
_MAX_ACTIVE_DEVICES = 10
_OPERATION_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_RIG_REMOVED_FIELDS = frozenset({
    "native", "tonenative", "generationtrace", "sourcepath", "localfile", "database64",
    "apikey", "accesstoken", "refreshtoken", "authorization", "password",
})


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _iso_timestamp(value: float | None) -> str | None:
    return datetime.fromtimestamp(value, UTC).isoformat() if value is not None else None


def _strip_private_rig_fields(value: Any) -> Any:
    """Keep editable design values; remove device blobs and machine-local secrets."""
    if isinstance(value, dict):
        return {
            key: _strip_private_rig_fields(item)
            for key, item in value.items()
            if str(key).replace("_", "").replace("-", "").casefold() not in _RIG_REMOVED_FIELDS
        }
    if isinstance(value, list):
        return [_strip_private_rig_fields(item) for item in value]
    return value


def _rig_metadata(document: dict[str, Any]) -> dict[str, Any]:
    adaptation = document.get("adaptation")
    adaptation = adaptation if isinstance(adaptation, dict) else {}
    target = adaptation.get("target")
    if target not in {"headrush", "valeton", "tone3000"}:
        target = "reference"
    blocks = document.get("blocks")
    return {
        "rigId": document["id"],
        "name": document["name"],
        "target": target,
        "blockCount": len(blocks) if isinstance(blocks, list) else 0,
    }


def _unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("JSON object contains a duplicate key")
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ValueError(f"Invalid JSON number: {value}")


def _has_unpaired_surrogate(value: Any) -> bool:
    pending = [value]
    while pending:
        current = pending.pop()
        if isinstance(current, str):
            index = 0
            while index < len(current):
                codepoint = ord(current[index])
                if 0xD800 <= codepoint <= 0xDBFF:
                    if (
                        index + 1 >= len(current)
                        or not 0xDC00 <= ord(current[index + 1]) <= 0xDFFF
                    ):
                        return True
                    index += 2
                    continue
                if 0xDC00 <= codepoint <= 0xDFFF:
                    return True
                index += 1
        elif isinstance(current, list):
            pending.extend(current)
        elif isinstance(current, dict):
            pending.extend(current.keys())
            pending.extend(current.values())
    return False


class RigStudioConflict(Exception):
    """An association revision or idempotency key no longer matches."""

    def __init__(self, message: str, *, current_revision: int | None = None) -> None:
        super().__init__(message)
        self.current_revision = current_revision


class RigStudioStore:
    """Persist pairing credentials and native rig associations in SQLite."""

    def __init__(self, data_dir: Path) -> None:
        root = Path(data_dir) / "rigstudio"
        root.mkdir(parents=True, exist_ok=True)
        try:
            root.chmod(0o700)
        except OSError:
            _LOG.debug("Could not restrict Rig Studio data directory permissions")
        self._path = root / "associations.sqlite3"
        self._initialise()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self._path, timeout=10)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 10000")
        return connection

    def _initialise(self) -> None:
        with self._connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS pairing_codes (
                    code_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    expires_at REAL NOT NULL,
                    consumed_at REAL
                );
                CREATE INDEX IF NOT EXISTS pairing_codes_user_idx
                    ON pairing_codes(user_id, expires_at);

                CREATE TABLE IF NOT EXISTS devices (
                    device_id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    token_hash TEXT NOT NULL UNIQUE,
                    device_name TEXT NOT NULL DEFAULT 'Rig Studio',
                    created_at REAL NOT NULL,
                    revoked_at REAL
                );
                CREATE INDEX IF NOT EXISTS devices_user_idx
                    ON devices(user_id, revoked_at);

                CREATE TABLE IF NOT EXISTS associations (
                    user_id TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    rig_json TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    updated_at REAL NOT NULL,
                    updated_by_device_id TEXT NOT NULL,
                    PRIMARY KEY(user_id, filename),
                    FOREIGN KEY(updated_by_device_id) REFERENCES devices(device_id)
                );

                CREATE TABLE IF NOT EXISTS operations (
                    device_id TEXT NOT NULL,
                    operation_id TEXT NOT NULL,
                    request_hash TEXT NOT NULL,
                    response_json TEXT NOT NULL,
                    created_at REAL NOT NULL,
                    PRIMARY KEY(device_id, operation_id),
                    FOREIGN KEY(device_id) REFERENCES devices(device_id)
                );
                """
            )
            device_columns = {
                str(row["name"]) for row in connection.execute("PRAGMA table_info(devices)")
            }
            if "device_name" not in device_columns:
                connection.execute(
                    "ALTER TABLE devices ADD COLUMN device_name TEXT NOT NULL DEFAULT 'Rig Studio'"
                )
        try:
            self._path.chmod(0o600)
        except OSError:
            _LOG.debug("Could not restrict Rig Studio database permissions")

    def create_pairing_code(self, user_id: str) -> tuple[str, float]:
        code = secrets.token_urlsafe(24)
        now = time.time()
        expires_at = now + _PAIRING_TTL_SECONDS
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                "DELETE FROM pairing_codes WHERE user_id = ? AND consumed_at IS NULL",
                (user_id,),
            )
            connection.execute(
                "DELETE FROM pairing_codes WHERE expires_at <= ? OR consumed_at < ?",
                (now, now - 86400),
            )
            connection.execute(
                "INSERT INTO pairing_codes(code_hash, user_id, created_at, expires_at) "
                "VALUES (?, ?, ?, ?)",
                (_digest(code), user_id, now, expires_at),
            )
            connection.commit()
        return code, expires_at

    def exchange_pairing_code(
        self, code: str, device_name: str = "Rig Studio",
    ) -> tuple[str, str] | None:
        now = time.time()
        device_id = str(uuid.uuid4())
        token = secrets.token_urlsafe(32)
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute(
                "SELECT user_id FROM pairing_codes "
                "WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?",
                (_digest(code), now),
            ).fetchone()
            if row is None:
                connection.rollback()
                return None
            user_id = str(row["user_id"])
            active_count = connection.execute(
                "SELECT COUNT(*) FROM devices WHERE user_id = ? AND revoked_at IS NULL",
                (user_id,),
            ).fetchone()[0]
            if active_count >= _MAX_ACTIVE_DEVICES:
                connection.rollback()
                raise ValueError("Maximum number of paired Rig Studio devices reached")
            connection.execute(
                "UPDATE pairing_codes SET consumed_at = ? "
                "WHERE code_hash = ? AND consumed_at IS NULL",
                (now, _digest(code)),
            )
            connection.execute(
                "INSERT INTO devices(device_id, user_id, token_hash, device_name, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (device_id, user_id, _digest(token), device_name, now),
            )
            connection.commit()
        return device_id, token

    def authenticate_device(self, token: str) -> tuple[str, str] | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT device_id, user_id FROM devices "
                "WHERE token_hash = ? AND revoked_at IS NULL",
                (_digest(token),),
            ).fetchone()
        if row is None:
            return None
        return str(row["device_id"]), str(row["user_id"])

    def list_devices(self, user_id: str) -> list[dict[str, Any]]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT device_id, device_name, created_at, revoked_at FROM devices "
                "WHERE user_id = ? ORDER BY created_at DESC",
                (user_id,),
            ).fetchall()
        return [
            {
                "deviceId": str(row["device_id"]),
                "name": str(row["device_name"]),
                "createdAt": _iso_timestamp(float(row["created_at"])),
                "revokedAt": (
                    _iso_timestamp(float(row["revoked_at"])) if row["revoked_at"] else None
                ),
            }
            for row in rows
        ]

    def revoke_device(self, user_id: str, device_id: str) -> bool:
        with self._connect() as connection:
            cursor = connection.execute(
                "UPDATE devices SET revoked_at = ? "
                "WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL",
                (time.time(), device_id, user_id),
            )
            return cursor.rowcount > 0

    def revoke_native_device(self, device_id: str, user_id: str) -> bool:
        return self.revoke_device(user_id, device_id)

    def get_association(self, user_id: str, filename: str) -> dict[str, Any] | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT rig_json, revision, updated_at FROM associations "
                "WHERE user_id = ? AND filename = ?",
                (user_id, filename),
            ).fetchone()
        if row is None:
            return None
        document = json.loads(str(row["rig_json"]))
        return {
            "filename": filename,
            **_rig_metadata(document),
            "revision": int(row["revision"]),
            "updatedAt": _iso_timestamp(float(row["updated_at"])),
        }

    def save_association(
        self,
        *,
        user_id: str,
        device_id: str,
        filename: str,
        rig_json: str,
        expected_revision: int,
        operation_id: str,
        request_hash: str,
    ) -> tuple[dict[str, Any], bool]:
        now = time.time()
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            device = connection.execute(
                "SELECT user_id FROM devices "
                "WHERE device_id = ? AND revoked_at IS NULL",
                (device_id,),
            ).fetchone()
            if device is None or str(device["user_id"]) != user_id:
                connection.rollback()
                raise PermissionError("Rig Studio device is revoked or not authorized")

            previous_operation = connection.execute(
                "SELECT request_hash, response_json FROM operations "
                "WHERE device_id = ? AND operation_id = ?",
                (device_id, operation_id),
            ).fetchone()
            if previous_operation is not None:
                if str(previous_operation["request_hash"]) != request_hash:
                    connection.rollback()
                    raise RigStudioConflict("Operation ID was already used with different data")
                connection.commit()
                return json.loads(str(previous_operation["response_json"])), True

            # Keep retry protection durable while bounding this small receipt table.
            connection.execute(
                "DELETE FROM operations WHERE created_at < ?", (now - 90 * 86400,)
            )

            current = connection.execute(
                "SELECT revision FROM associations WHERE user_id = ? AND filename = ?",
                (user_id, filename),
            ).fetchone()
            current_revision = int(current["revision"]) if current is not None else 0
            if expected_revision != current_revision:
                connection.rollback()
                raise RigStudioConflict(
                    "Association revision changed",
                    current_revision=current_revision,
                )

            revision = current_revision + 1
            connection.execute(
                "INSERT INTO associations(user_id, filename, rig_json, revision, updated_at, "
                "updated_by_device_id) VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(user_id, filename) DO UPDATE SET "
                "rig_json = excluded.rig_json, revision = excluded.revision, "
                "updated_at = excluded.updated_at, "
                "updated_by_device_id = excluded.updated_by_device_id",
                (user_id, filename, rig_json, revision, now, device_id),
            )
            document = json.loads(rig_json)
            result = {
                "filename": filename,
                **_rig_metadata(document),
                "revision": revision,
                "updatedAt": _iso_timestamp(now),
                "operationId": operation_id,
            }
            connection.execute(
                "INSERT INTO operations(device_id, operation_id, request_hash, response_json, "
                "created_at) VALUES (?, ?, ?, ?, ?)",
                (
                    device_id,
                    operation_id,
                    request_hash,
                    json.dumps(result, ensure_ascii=False, separators=(",", ":")),
                    now,
                ),
            )
            connection.commit()
            return result, False


def _require_multiuser(app: FastAPI) -> User:
    if not getattr(app.state, "multiuser", False):
        raise HTTPException(
            503,
            "Rig Studio association requires FretWise multi-user authentication.",
        )
    user = current_request_user()
    if user is None:
        raise HTTPException(401, "Authentication required")
    return user


def _store(app: FastAPI) -> RigStudioStore:
    store = getattr(app.state, "rigstudio_store", None)
    if not isinstance(store, RigStudioStore):
        raise HTTPException(503, "Rig Studio association storage is unavailable")
    return store


def _require_device(request: Request, app: FastAPI) -> tuple[str, str]:
    if not getattr(app.state, "multiuser", False):
        raise HTTPException(503, "Rig Studio association is not configured")
    header = request.headers.get("authorization", "")
    scheme, separator, token = header.partition(" ")
    if not separator or scheme.lower() != "bearer" or not token or len(token) > 128:
        raise HTTPException(401, "Rig Studio device authorization required")
    identity = _store(app).authenticate_device(token)
    if identity is None:
        raise HTTPException(401, "Invalid or revoked Rig Studio device token")
    return identity


async def _read_json_body(request: Request) -> dict[str, Any]:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise HTTPException(415, "Content-Type must be application/json")
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > _MAX_BODY_BYTES:
                raise HTTPException(413, "Rig Studio payload exceeds 2 MB")
        except ValueError as exc:
            raise HTTPException(400, "Invalid Content-Length") from exc
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > _MAX_BODY_BYTES:
            raise HTTPException(413, "Rig Studio payload exceeds 2 MB")
    try:
        payload = json.loads(
            bytes(raw),
            object_pairs_hook=_unique_object,
            parse_constant=_reject_constant,
        )
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise HTTPException(400, "Invalid JSON body") from exc
    if not isinstance(payload, dict):
        raise HTTPException(400, "JSON body must be an object")
    return payload


def _safe_filename(value: Any) -> str:
    if not isinstance(value, str) or not value or len(value) > 255:
        raise HTTPException(422, "A valid score filename is required")
    if any(ord(char) < 32 or ord(char) == 127 for char in value) or "/" in value or "\\" in value:
        raise HTTPException(422, "Filename must be a safe score basename")
    try:
        normalized = safe_score_name(value)
    except StorageValidationError as exc:
        raise HTTPException(422, "Filename must identify a supported score") from exc
    if normalized != value or Path(value).suffix.lower() not in SUPPORTED_SCORE_EXTS:
        raise HTTPException(422, "Filename must identify a supported score basename")
    return value


def _native_token(code: Any) -> str:
    if not isinstance(code, str) or len(code) != 32:
        raise HTTPException(400, "Pairing code is invalid or expired")
    try:
        code.encode("ascii")
    except UnicodeEncodeError as exc:
        raise HTTPException(400, "Pairing code is invalid or expired") from exc
    return code


def _association_request(
    payload: dict[str, Any],
) -> tuple[str, int, str, str, str]:
    if set(payload) != {"filename", "rig", "expectedRevision", "operationId"}:
        raise HTTPException(422, "Expected filename, rig, expectedRevision and operationId")
    filename = _safe_filename(payload["filename"])
    rig = payload["rig"]
    if not isinstance(rig, dict):
        raise HTTPException(422, "Rig Studio rig must be a JSON object")
    if _has_unpaired_surrogate(rig):
        raise HTTPException(422, "Rig Studio rig contains invalid Unicode")
    try:
        rig = _strip_private_rig_fields(rig)
    except RecursionError as exc:
        raise HTTPException(422, "Rig Studio document is nested too deeply") from exc
    if (
        not isinstance(rig.get("id"), str)
        or not rig["id"]
        or len(rig["id"]) > 160
        or not isinstance(rig.get("name"), str)
        or not rig["name"].strip()
        or len(rig["name"]) > 200
        or any(ord(char) < 32 or ord(char) == 127 for char in rig["name"])
        or not isinstance(rig.get("blocks"), list)
        or len(rig["blocks"]) > 256
    ):
        raise HTTPException(422, "Rig Studio document has invalid id, name or blocks")
    expected = payload["expectedRevision"]
    if (
        isinstance(expected, bool)
        or not isinstance(expected, int)
        or not 0 <= expected <= 2**31 - 2
    ):
        raise HTTPException(422, "expectedRevision must be a non-negative integer")
    operation_id = payload["operationId"]
    if not isinstance(operation_id, str) or not _OPERATION_ID.fullmatch(operation_id):
        raise HTTPException(422, "operationId must be 1-128 URL-safe characters")
    try:
        rig_json = json.dumps(
            rig,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
            sort_keys=True,
        )
    except (TypeError, ValueError, RecursionError) as exc:
        raise HTTPException(422, "Rig Studio rig is not valid JSON") from exc
    if len(rig_json.encode("utf-8")) > _MAX_BODY_BYTES:
        raise HTTPException(413, "Rig Studio rig exceeds 2 MB")
    try:
        request_material = json.dumps(
            {"filename": filename, "rig": rig, "expectedRevision": expected},
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8")
    except (TypeError, ValueError, RecursionError, UnicodeError) as exc:
        raise HTTPException(422, "Rig Studio rig is not valid JSON") from exc
    request_hash = hashlib.sha256(request_material).hexdigest()
    return filename, expected, operation_id, rig_json, request_hash


def _require_https_public_origin(app: FastAPI) -> None:
    origin = str(getattr(app.state, "rigstudio_public_url", ""))
    valid = False
    try:
        parsed = urlsplit(origin)
        host = parsed.hostname or ""
        try:
            ipaddress.ip_address(host)
            ip_literal = True
        except ValueError:
            ip_literal = False
        valid = (
            parsed.scheme == "https"
            and bool(host)
            and "." in host
            and "%" not in host
            and not ip_literal
            and parsed.username is None
            and parsed.password is None
            and parsed.path in {"", "/"}
            and not parsed.query
            and not parsed.fragment
            and not host.endswith((
                ".localhost", ".local", ".internal", ".lan", ".home", ".test",
                ".invalid", ".example",
            ))
            and host != "localhost"
        )
        _ = parsed.port
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(
            503,
            "Set FRETWISE_BASE_URL to a public HTTPS origin before pairing Rig Studio.",
        )


def register_rigstudio_routes(app: FastAPI) -> None:
    """Register session and device-token endpoints for native Rig Studio."""

    @app.post("/api/rigstudio/pairing-codes")
    async def create_pairing_code(request: Request) -> JSONResponse:
        user = _require_multiuser(app)
        _require_https_public_origin(app)
        code, expires_at = _store(app).create_pairing_code(user.id)
        return JSONResponse(
            {
                "code": code,
                "expiresAt": _iso_timestamp(expires_at),
                "ttlSeconds": _PAIRING_TTL_SECONDS,
            },
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/rigstudio/native/exchange")
    async def exchange_pairing_code(request: Request) -> JSONResponse:
        if not getattr(app.state, "multiuser", False):
            raise HTTPException(503, "Rig Studio association is not configured")
        _require_https_public_origin(app)
        payload = await _read_json_body(request)
        if set(payload) - {"code", "deviceName"} or "code" not in payload:
            raise HTTPException(422, "Expected a pairing code and optional device name")
        code = _native_token(payload["code"])
        device_name = payload.get("deviceName", "Rig Studio")
        if not isinstance(device_name, str) or not device_name.strip() or len(device_name) > 100:
            raise HTTPException(422, "Device name must contain 1-100 characters")
        if any(ord(char) < 32 or ord(char) == 127 for char in device_name):
            raise HTTPException(422, "Device name contains a control character")
        try:
            exchanged = _store(app).exchange_pairing_code(code, device_name.strip())
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        if exchanged is None:
            raise HTTPException(400, "Pairing code is invalid or expired")
        device_id, token = exchanged
        return JSONResponse(
            {"deviceId": device_id, "accessToken": token},
            headers={"Cache-Control": "no-store"},
        )

    @app.post("/api/rigstudio/native/association")
    async def save_native_association(request: Request) -> JSONResponse:
        device_id, user_id = _require_device(request, app)
        payload = await _read_json_body(request)
        filename, expected, operation_id, rig_json, request_hash = _association_request(payload)
        try:
            result, replayed = _store(app).save_association(
                user_id=user_id,
                device_id=device_id,
                filename=filename,
                rig_json=rig_json,
                expected_revision=expected,
                operation_id=operation_id,
                request_hash=request_hash,
            )
        except PermissionError as exc:
            raise HTTPException(401, "Rig Studio device is revoked") from exc
        except RigStudioConflict as exc:
            detail: dict[str, Any] = {"message": str(exc)}
            if exc.current_revision is not None:
                detail["currentRevision"] = exc.current_revision
            raise HTTPException(409, detail) from exc
        return JSONResponse(
            result,
            headers={"Cache-Control": "no-store", "Idempotent-Replay": str(replayed).lower()},
        )

    @app.get("/api/rigstudio/association")
    async def get_native_association(filename: str, request: Request) -> JSONResponse:
        user = _require_multiuser(app)
        safe_name = _safe_filename(filename)
        association = _store(app).get_association(user.id, safe_name)
        return JSONResponse(
            {"association": association},
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/api/rigstudio/devices")
    async def list_native_devices(request: Request) -> JSONResponse:
        user = _require_multiuser(app)
        return JSONResponse(
            {"devices": _store(app).list_devices(user.id)},
            headers={"Cache-Control": "no-store"},
        )

    @app.delete("/api/rigstudio/devices/{device_id}")
    async def revoke_native_device(device_id: str, request: Request) -> JSONResponse:
        user = _require_multiuser(app)
        try:
            canonical_id = str(uuid.UUID(device_id))
        except ValueError as exc:
            raise HTTPException(404, "Rig Studio device not found") from exc
        if not _store(app).revoke_device(user.id, canonical_id):
            raise HTTPException(404, "Rig Studio device not found")
        return JSONResponse({"revoked": True, "deviceId": canonical_id})

    @app.delete("/api/rigstudio/native/device")
    async def revoke_native_device_from_app(request: Request) -> JSONResponse:
        device_id, user_id = _require_device(request, app)
        _store(app).revoke_native_device(device_id, user_id)
        return JSONResponse({"revoked": device_id}, headers={"Cache-Control": "no-store"})

