"""Authenticated local musical dossiers shared by FretWise and HeadRush Studio."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import cast

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from fretwise.rig_research.dossier import (
    MAX_DOCUMENT_BYTES,
    DossierError,
    ResearchStore,
    assemble_dossier,
    decode_document,
)
from fretwise.rig_research.guitar_pro import MAX_SOURCE_BYTES

_ASSETS = Path(__file__).parent / "static" / "research"
_API = "/api/devices/headrush/research"


async def _body(request: Request, limit: int) -> bytes:
    parts: list[bytes] = []
    size = 0
    async for chunk in request.stream():
        size += len(chunk)
        if size > limit:
            raise HTTPException(413, "Fichier trop volumineux")
        parts.append(chunk)
    return b"".join(parts)


def _fail(exc: Exception) -> HTTPException:
    if isinstance(exc, FileNotFoundError):
        return HTTPException(404, "Dossier introuvable")
    if isinstance(exc, OSError):
        return HTTPException(503, "Stockage du dossier indisponible")
    return HTTPException(422, str(exc))


def register_research_routes(
    app: FastAPI, require_admin: Callable[[FastAPI], object],
    store_root: Callable[[], Path],
) -> None:
    """Register bounded, offline operations behind the existing operator guard."""

    @app.get("/headrush-research", include_in_schema=False)
    def research_page(request: Request) -> FileResponse:
        require_admin(app)
        return FileResponse(_ASSETS / "index.html", headers={"Cache-Control": "no-store"})

    @app.get("/headrush-research.js", include_in_schema=False)
    def research_script(request: Request) -> FileResponse:
        require_admin(app)
        return FileResponse(_ASSETS / "research.js", media_type="text/javascript")

    @app.get("/headrush-research.css", include_in_schema=False)
    def research_styles(request: Request) -> FileResponse:
        require_admin(app)
        return FileResponse(_ASSETS / "research.css", media_type="text/css")

    @app.post(f"{_API}/context")
    async def extract_context(request: Request, response: Response) -> dict[str, object]:
        require_admin(app)
        response.headers["Cache-Control"] = "no-store"
        allowed = {"filename", "artist", "title", "version", "part", "track_id", "reference_url"}
        params = request.query_params
        if set(params) - allowed or len(params.multi_items()) != len(params):
            raise HTTPException(422, "Paramètres inconnus ou répétés")
        if any(len(value) > 2048 for value in params.values()):
            raise HTTPException(422, "Référence trop longue")
        if not params.get("artist", "").strip() or not params.get("title", "").strip():
            raise HTTPException(422, "Artiste et titre requis")
        raw = await _body(request, MAX_SOURCE_BYTES)
        try:
            track_id = int(params["track_id"]) if "track_id" in params else None
            document, cached = await run_in_threadpool(
                ResearchStore(store_root()).extract, raw, params.get("filename", ""),
                artist=params["artist"], title=params["title"],
                version=params.get("version"), part=params.get("part"), track_id=track_id,
                reference_url=params.get("reference_url"),
            )
        except (ValueError, OSError) as exc:
            raise _fail(exc) from exc
        return {"dossier": document, "cached": cached}

    @app.get(f"{_API}/{{identifier}}")
    def get_dossier(identifier: str, request: Request, response: Response) -> dict[str, object]:
        require_admin(app)
        response.headers["Cache-Control"] = "no-store"
        try:
            return ResearchStore(store_root()).load(identifier)
        except (ValueError, OSError) as exc:
            raise _fail(exc) from exc

    @app.post(f"{_API}/{{identifier}}/evidence")
    async def import_evidence(
        identifier: str, request: Request, response: Response,
    ) -> dict[str, object]:
        require_admin(app)
        response.headers["Cache-Control"] = "no-store"
        raw = await _body(request, MAX_DOCUMENT_BYTES)

        def persist() -> dict[str, object]:
            store = ResearchStore(store_root())
            previous = store.load(identifier)
            evidence = decode_document(raw)
            document = assemble_dossier(cast(dict[str, object], previous["context"]), evidence)
            store.save(document)
            return document

        try:
            return await run_in_threadpool(persist)
        except (DossierError, ValueError, OSError) as exc:
            raise _fail(exc) from exc
