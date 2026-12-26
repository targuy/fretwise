"""Bounded operator-only workbench routes, with no hardware write endpoint."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from fretwise.devices.headrush_core.catalog import Catalog
from fretwise.rig_ai.errors import RigAIError
from fretwise.rig_research.dossier import MAX_DOCUMENT_BYTES, decode_document
from fretwise.rig_research.workbench import Workbench
from fretwise.web.rig_research_routes import _body, _fail

_API = "/api/devices/headrush/workbench"
_ASSETS = Path(__file__).parent / "static" / "research"


def register_workbench_routes(
    app: FastAPI,
    require_admin: Callable[[FastAPI], object],
    store_root: Callable[[], Path],
    load_catalog: Callable[[], Catalog],
) -> None:
    """Share offline design/history between full web and local HeadRush Studio."""

    @app.get("/headrush-workbench", include_in_schema=False)
    def workbench_page() -> FileResponse:
        require_admin(app)
        return FileResponse(_ASSETS / "workbench.html", headers={"Cache-Control": "no-store"})

    @app.get("/headrush-workbench.js", include_in_schema=False)
    def workbench_script() -> FileResponse:
        require_admin(app)
        return FileResponse(_ASSETS / "workbench.js", media_type="text/javascript")

    @app.get(f"{_API}/artifacts/{{identifier}}")
    def load_artifact(identifier: str, response: Response) -> dict[str, object]:
        require_admin(app)
        response.headers["Cache-Control"] = "no-store"
        try:
            return Workbench(store_root(), load_catalog()).artifacts.load(identifier)
        except (ValueError, OSError) as exc:
            raise _fail(exc) from exc

    @app.get(f"{_API}/history/{{kind}}")
    def history(kind: str, response: Response) -> dict[str, object]:
        require_admin(app)
        response.headers["Cache-Control"] = "no-store"
        try:
            return {
                "records": Workbench(store_root(), load_catalog()).artifacts.list_records(kind=kind)
            }
        except (ValueError, OSError) as exc:
            raise _fail(exc) from exc

    @app.post(f"{_API}/{{action}}")
    async def operate(action: str, request: Request, response: Response) -> dict[str, object]:
        require_admin(app)
        response.headers["Cache-Control"] = "no-store"
        raw = await _body(request, MAX_DOCUMENT_BYTES)

        def run() -> dict[str, object]:
            payload = decode_document(raw)
            return Workbench(store_root(), load_catalog()).dispatch(action, payload)

        try:
            return await run_in_threadpool(run)
        except RigAIError as exc:
            raise HTTPException(
                exc.status_code, detail={"code": exc.code, "message": exc.message}
            ) from exc
        except (ValueError, OSError) as exc:
            raise _fail(exc) from exc
