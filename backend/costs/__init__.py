"""Mòdul Cost ocult: despeses, ajudes, cobraments i resum en cèntims enters.

Interfície pública (docs/contracts.md):
    router                       APIRouter, muntat sota /api/v1
    schema(conn)                 crea taules (sense commit)
    seed_demo(conn, user_id, today: date)
    export_data(conn, user_id) -> dict
    summarize(conn, user_id, as_of: date) -> dict   (referència fixable a proves)
"""

from .model import export_data, schema
from .routes import router
from .seed import seed_demo
from .summary import summarize

__all__ = ["router", "schema", "seed_demo", "export_data", "summarize"]
