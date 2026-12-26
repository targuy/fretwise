"""Local-only routes mounted exclusively by the standalone Studio."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any, cast

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from fretwise.rig_ai.errors import RigAIError

from .service import ValetonService
from .store import MAX_UPLOAD, ValetonError, strict_json

# Any is confined to request/response JSON payloads.


async def _body(request: Request) -> dict[str, Any]:
    chunks = bytearray()
    async for chunk in request.stream():
        if len(chunks) + len(chunk) > 300 * 1024:
            raise ValetonError("request_too_large", "Requête trop volumineuse.", 413)
        chunks.extend(chunk)
    return strict_json(bytes(chunks), limit=300 * 1024)


def _fields(body: dict[str, Any], allowed: set[str], required: set[str]) -> None:
    if set(body) - allowed or required - set(body):
        raise ValetonError("invalid_request", "Champs de requête inconnus ou manquants.")
    for key in ("bankId", "baseId", "artist", "title", "guidance"):
        if key in body and not isinstance(body[key], str):
            raise ValetonError(
                "invalid_request", "Les identifiants et descriptions doivent être du texte."
            )


def register_valeton_routes(app: FastAPI) -> None:
    """Mount offline endpoints behind the Studio's existing Host and Origin guards."""
    app.state.valeton_service = ValetonService()

    def service() -> ValetonService:
        return cast(ValetonService, app.state.valeton_service)

    @app.exception_handler(ValetonError)
    async def valeton_error(_: Request, error: ValetonError) -> JSONResponse:
        return JSONResponse(
            {"detail": {"code": error.code, "detail": error.detail}}, status_code=error.status
        )

    @app.get("/api/valeton/status")
    async def status() -> dict[str, Any]:
        return await run_in_threadpool(service().status)

    @app.get("/api/valeton/resources")
    async def resources() -> dict[str, Any]:
        return await run_in_threadpool(service().resources.read)

    @app.put("/api/valeton/resources")
    async def update_resources(request: Request) -> dict[str, Any]:
        return await run_in_threadpool(service().resources.update, await _body(request))

    @app.post("/api/valeton/banks")
    async def upload(request: Request) -> dict[str, Any]:
        async def bounded() -> AsyncGenerator[bytes, None]:
            total = 0
            async for chunk in request.stream():
                total += len(chunk)
                if total > MAX_UPLOAD:
                    # MultiPartParser closes its temporary uploads on this exception.
                    raise MultiPartException("Export limité à 2 Mio.")
                yield chunk

        try:
            form = await MultiPartParser(
                request.headers, bounded(), max_files=200, max_fields=0, max_part_size=MAX_UPLOAD
            ).parse()
        except MultiPartException:
            raise ValetonError(
                "invalid_upload",
                "Export multipart invalide ou trop volumineux (2 Mio, 200 fichiers).",
                413,
            ) from None
        try:
            files = []
            for name, entry in form.multi_items():
                if name != "files" or not isinstance(entry, UploadFile):
                    raise ValetonError("invalid_upload", "Champ de fichiers attendu : files.")
                data = await entry.read(MAX_UPLOAD + 1)
                files.append((entry.filename or "", data))
            return await run_in_threadpool(service().import_files, files)
        finally:
            await form.close()

    @app.post("/api/valeton/banks/lab")
    async def lab_bank() -> dict[str, Any]:
        return await run_in_threadpool(service().import_lab)

    @app.get("/api/valeton/banks/{bank_id}")
    async def bank(bank_id: str) -> dict[str, Any]:
        return await run_in_threadpool(service().bank, bank_id)

    @app.get("/api/valeton/banks/{bank_id}/presets/{base_id}")
    async def source(bank_id: str, base_id: str) -> dict[str, Any]:
        return await run_in_threadpool(service().source, bank_id, base_id)

    @app.post("/api/valeton/prompt", response_model=None)
    @app.post("/api/valeton/generate", response_model=None)
    async def design(request: Request) -> dict[str, Any] | JSONResponse:
        body = await _body(request)
        _fields(body, {"bankId", "baseId", "artist", "title", "guidance"}, {"bankId", "baseId"})
        action = service().generate if request.url.path.endswith("/generate") else service().prompt
        try:
            return await run_in_threadpool(
                action,
                body["bankId"],
                body["baseId"],
                body.get("artist", ""),
                body.get("title", ""),
                body.get("guidance", ""),
            )
        except RigAIError as error:
            return JSONResponse(
                {"detail": {"code": error.code, "detail": str(error)}},
                status_code=error.status_code,
            )

    @app.post("/api/valeton/preview")
    @app.post("/api/valeton/exports")
    async def prepare(request: Request) -> dict[str, Any]:
        body = await _body(request)
        _fields(
            body,
            {"bankId", "baseId", "response", "artist", "title"},
            {"bankId", "baseId", "response"},
        )
        if request.url.path.endswith("/exports"):
            return await run_in_threadpool(
                service().export,
                body["bankId"],
                body["baseId"],
                body["response"],
                body.get("artist", ""),
                body.get("title", ""),
            )
        return await run_in_threadpool(
            service().preview, body["bankId"], body["baseId"], body["response"]
        )

    @app.get("/api/valeton/exports/{export_id}/download")
    @app.get("/api/valeton/exports/{export_id}/files/{filename}")
    async def download(export_id: str, filename: str | None = None) -> Response:
        name, data = await run_in_threadpool(service().store.download, export_id, filename)
        return Response(
            data,
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": f'attachment; filename="{name}"',
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )
