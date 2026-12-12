import os
import sqlite3
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from backend import assistant, community, core, costs, forecast, games, reminders, reports
from backend.assistant import transcribe
from backend.forecast.model import population_weights


ROOT = Path(__file__).resolve().parent.parent


def normalize_origin(origin):
    if not origin or any(char.isspace() or char in "\\?#" for char in origin):
        return None
    try:
        url = urlsplit(origin)
        if url.scheme not in {"http", "https"} or not url.hostname or url.path or url.username is not None:
            return None
        port = url.port
        if port is None:
            port = 80 if url.scheme == "http" else 443
        return url.scheme, url.hostname, port
    except ValueError:
        return None


def allowed_origins():
    origins = set()
    for configured in os.environ.get("DEMA_ALLOWED_ORIGINS", "").split(","):
        if configured.strip():
            origin = normalize_origin(configured.strip())
            if origin is None:
                raise ValueError("Invalid origin in DEMA_ALLOWED_ORIGINS")
            origins.add(origin)
    return origins


def valid_mutation_origin(request):
    origins = request.headers.getlist("origin")
    if not origins:
        return request.headers.get("sec-fetch-site") in {None, "same-origin", "none"}
    if len(origins) != 1:
        return False
    origin = normalize_origin(origins[0])
    own_origin = normalize_origin(f"{request.url.scheme}://{request.headers.get('host', '')}")
    return origin is not None and (origin == own_origin or origin in request.app.state.allowed_origins)


def create_app(db_path: Path | str | None = None) -> FastAPI:
    path = Path(db_path or os.environ.get("DEMA_DB_PATH", ROOT / "data/dema.db"))
    # La població fictícia (30 pacients, 10 professionals) només es crea al servidor real, no quan un test passa
    # una base de dades pròpia. DEMA_SEED_POPULATION=0 la desactiva.
    seed_population = db_path is None

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(path)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA foreign_keys = ON")
            core.schema(conn)
            games.schema(conn)
            costs.schema(conn)
            forecast.schema(conn)
            assistant.schema(conn)
            community.schema(conn)
            reports.schema(conn)
            reminders.schema(conn)
            conn.commit()
            if seed_population:
                from backend import population

                with conn:
                    population.seed(conn)
        finally:
            conn.close()
        if os.environ.get("DEMA_WHISPER_PRELOAD") == "1" and transcribe.available():
            threading.Thread(target=transcribe.load, daemon=True).start()
        if seed_population:
            # Ajusta els pesos poblacionals (uns segons) en segon pla: la primera previsió no els espera.
            threading.Thread(target=population_weights, daemon=True).start()
        with reminders.running(path):
            yield

    app = FastAPI(title="Demà, millor", version="1", lifespan=lifespan, docs_url=None,
                  redoc_url=None, openapi_url="/api/openapi.json")
    app.state.db_path = path
    app.state.secure_cookies = os.environ.get("DEMA_SECURE_COOKIES") == "1"
    app.state.allowed_origins = allowed_origins()

    @app.exception_handler(RequestValidationError)
    async def invalid_input(_: Request, __: RequestValidationError):
        return JSONResponse({"detail": "Revisa els camps i torna-ho a provar."}, status_code=422)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, error: StarletteHTTPException):
        translated = {
            "Not Found": "No s’ha trobat el recurs.",
            "Method Not Allowed": "Mètode no permès.",
            "There was an error parsing the body": "No s’ha pogut llegir el cos de la petició.",
        }
        detail = "No s’ha pogut completar l’acció."
        if isinstance(error.detail, str):
            detail = translated.get(error.detail, error.detail)
        return JSONResponse({"detail": detail}, status_code=error.status_code, headers=error.headers)

    @app.exception_handler(500)
    async def internal_error(_: Request, __: Exception):
        return JSONResponse(
            {"detail": "No s’ha pogut completar l’acció."}, status_code=500, headers={"Cache-Control": "no-store"},
        )

    @app.middleware("http")
    async def protect_private_responses(request: Request, call_next):
        is_api = request.url.path.startswith("/api/")
        if is_api and request.method not in {"GET", "HEAD", "OPTIONS"} and not valid_mutation_origin(request):
            response = JSONResponse({"detail": "Origen de la petició no permès."}, status_code=403)
        else:
            response = await call_next(request)
            await reminders.release_replaced_session(request, response)
        if is_api and not request.url.path.startswith("/api/v1/community/avatars/"):
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        return response

    app.include_router(core.router, prefix="/api/v1")
    app.include_router(games.router, prefix="/api/v1")
    app.include_router(costs.router, prefix="/api/v1")
    app.include_router(forecast.router, prefix="/api/v1")
    app.include_router(assistant.router, prefix="/api/v1")
    app.include_router(community.router, prefix="/api/v1")
    app.include_router(community.pro_router, prefix="/api/v1")
    app.include_router(reports.router, prefix="/api/v1")
    app.include_router(reminders.router, prefix="/api/v1")

    static_dir = Path(os.environ.get("DEMA_FRONTEND_PATH", ROOT / "frontend/dist"))
    if static_dir.is_dir():
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="frontend")
    return app


app = create_app()
