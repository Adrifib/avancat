"""Mòdul Cost ocult: despeses, ajudes, cobraments i resum en cèntims enters.

Interfície pública (docs/contracts.md):
    router                       APIRouter, muntat sota /api/v1
    schema(conn)                 crea taules (sense commit)
    seed_demo(conn, user_id, today: date)
    export_data(conn, user_id) -> dict
    summarize(conn, user_id, as_of: date) -> dict   (referència fixable a proves)

`router` es carrega en el primer accés (`backend.costs.router`): les rutes
depenen de `backend.core`, i així el model, el seed i el resum es poden
importar i provar sense el nucli.
"""

from .model import export_data, schema
from .seed import seed_demo
from .summary import summarize

__all__ = ["router", "schema", "seed_demo", "export_data", "summarize"]


def __getattr__(name: str):
    if name == "router":
        from .routes import router

        globals()["router"] = router
        return router
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
