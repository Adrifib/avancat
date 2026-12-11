"""Rutes HTTP v1 de costos. Es munten sota `/api/v1` des de `backend/app.py`.

Totes requereixen sessió i consentiment de salut (`require_health`). El cos es
valida manualment per donar missatges fixos en català sense eco de dades.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Header, Response

from backend.core import db, require_health

from . import model
from .summary import summarize

router = APIRouter(tags=["costs"])


def _no_content() -> Response:
    return Response(status_code=204)


# --- Despeses ---------------------------------------------------------------

@router.get("/expenses")
def list_expenses(user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return model.list_expenses(conn, user["id"])


@router.post("/expenses")
def create_expense(payload: Any = Body(None), user: dict = Depends(require_health),
                   conn: sqlite3.Connection = Depends(db)):
    return model.create_expense(conn, user["id"], payload, model.user_today(user))


@router.put("/expenses/{item_id}")
def update_expense(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
                   conn: sqlite3.Connection = Depends(db)):
    return model.update_expense(conn, user["id"], item_id, payload, model.user_today(user))


@router.delete("/expenses/{item_id}", status_code=204)
def delete_expense(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    model.delete_expense(conn, user["id"], item_id)
    return _no_content()


# --- Ajudes -----------------------------------------------------------------

@router.get("/aids")
def list_aids(user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return model.list_aids(conn, user["id"])


@router.post("/aids")
def create_aid(payload: Any = Body(None), user: dict = Depends(require_health),
               conn: sqlite3.Connection = Depends(db)):
    return model.create_aid(conn, user["id"], payload, model.user_today(user))


@router.put("/aids/{item_id}")
def update_aid(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
               conn: sqlite3.Connection = Depends(db)):
    return model.update_aid(conn, user["id"], item_id, payload, model.user_today(user))


@router.delete("/aids/{item_id}", status_code=204)
def delete_aid(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    model.delete_aid(conn, user["id"], item_id)
    return _no_content()


# --- Cobraments -------------------------------------------------------------

@router.get("/payments")
def list_payments(user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return model.list_payments(conn, user["id"])


@router.post("/payments")
def create_payment(payload: Any = Body(None),
                   idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
                   user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    # Capçalera opcional: sense ella l'alta es comporta com abans.
    return model.create_payment(conn, user["id"], payload, model.user_today(user),
                                idempotency_key=idempotency_key)


@router.put("/payments/{item_id}")
def update_payment(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
                   conn: sqlite3.Connection = Depends(db)):
    return model.update_payment(conn, user["id"], item_id, payload, model.user_today(user))


@router.delete("/payments/{item_id}", status_code=204)
def delete_payment(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    model.delete_payment(conn, user["id"], item_id)
    return _no_content()


# --- Resum ------------------------------------------------------------------

@router.get("/costs/summary")
def costs_summary(as_of: Optional[str] = None, user: dict = Depends(require_health),
                  conn: sqlite3.Connection = Depends(db)):
    today = model.user_today(user)
    cutoff = today
    if as_of:
        cutoff = model.parse_date(as_of, "La data de tall no és vàlida.")
        if cutoff > today:
            model.fail("La data de tall no pot ser futura.")
    return summarize(conn, user["id"], cutoff)
