import os
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from backend import core, costs, forecast


ROOT = Path(__file__).resolve().parent.parent


def create_app(db_path: Path | str | None = None) -> FastAPI:
    path = Path(db_path or os.environ.get("DEMA_DB_PATH", ROOT / "data/dema.db"))

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(path)
        try:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA foreign_keys = ON")
            core.schema(conn)
            costs.schema(conn)
            forecast.schema(conn)
            conn.commit()
        finally:
            conn.close()
        yield

    app = FastAPI(title="Demà, millor", version="1", lifespan=lifespan, docs_url=None,
                  redoc_url=None, openapi_url="/api/openapi.json")
    app.state.db_path = path

    @app.middleware("http")
    async def protect_private_responses(request: Request, call_next):
        if request.url.path.startswith("/api/"):
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                origin = request.headers.get("origin")
                if origin and origin != f"{request.url.scheme}://{request.headers.get('host', '')}":
                    return JSONResponse({"detail": "Origen de la petició no permès."}, 403)
            response = await call_next(request)
            response.headers["Cache-Control"] = "no-store"
        else:
            response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        return response

    app.include_router(core.router, prefix="/api/v1")
    app.include_router(forecast.router, prefix="/api/v1")
    app.include_router(costs.router, prefix="/api/v1")

    static_dir = Path(os.environ.get("DEMA_FRONTEND_PATH", ROOT / "frontend/dist"))
    if static_dir.is_dir():
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="frontend")
    return app


app = create_app()
