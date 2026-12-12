"""Rutas HTTP v1 de predicción y clima (montadas bajo ``/api/v1`` por ``backend.app``)."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, StrictBool

from backend.core import db, require_health

from . import service
from .weather import resolve_weather

router = APIRouter(tags=["predicció"])


def utc_now() -> datetime:
    """Reloj del módulo (sustituible en pruebas). Conserva microsegundos: el diario los guarda."""
    return datetime.now(timezone.utc)


class OutcomeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    worsening: StrictBool | None


@router.get("/predictions")
def get_predictions(conn=Depends(db), user=Depends(require_health)):
    now = utc_now()
    weather = resolve_weather(conn, user, now)
    state = service.forecast_state(conn, user, now, weather)
    if not service.is_ms(user):
        state["current"]["weather"] = weather  # Dada del giny, fora del càlcul i de la instantània.
    return state


@router.get("/weather")
def get_weather(conn=Depends(db), user=Depends(require_health)):
    return resolve_weather(conn, user, utc_now())


@router.put("/outcomes/{outcome_id}")
def put_outcome(outcome_id: str, body: OutcomeInput, conn=Depends(db), user=Depends(require_health)):
    return service.save_outcome(conn, user, outcome_id, body.worsening, utc_now())
