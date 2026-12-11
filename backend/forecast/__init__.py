"""Predicción experimental de empeoramiento autodeclarado en 24 h (modelo simulado).

Interfaz para otros módulos (``docs/contracts.md``):

* ``schema(conn)``
* ``issue(conn, user, as_of, weather=None) -> Prediction``
* ``save_outcome(conn, user, window_id, worsening, as_of) -> Outcome``
* ``synthetic_weather(as_of, profile_key="default") -> Weather``
* ``day_weather(conn, user, on=None) -> Weather | None`` (sin red)
* ``forget_weather(conn, user_id)`` (borra la caché al revocar el clima)
* ``export_data(conn, user_id) -> dict``
* ``router`` (cargado de forma diferida para evitar importaciones circulares con
  ``backend.core``)
"""
from .model import MODEL_VERSION
from .service import DISCLAIMER, export_data, forecast_state, issue, save_outcome, schema
from .weather import day_weather, forget_weather, missing_weather, resolve_weather, synthetic_weather

__all__ = [
    "DISCLAIMER", "MODEL_VERSION", "day_weather", "export_data", "forecast_state", "forget_weather",
    "issue", "missing_weather", "resolve_weather", "router", "save_outcome", "schema", "synthetic_weather",
]


def __getattr__(name):
    if name == "router":
        from .routes import router

        globals()["router"] = router
        return router
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
