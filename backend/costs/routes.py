"""Rutes HTTP v1 de costos. Es munten sota `/api/v1` des de `backend/app.py`.

Totes requereixen sessió i consentiment de salut (`require_health`). El cos es
valida manualment per donar missatges fixos en català sense eco de dades.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from fastapi import APIRouter, Body, Depends, Header, Response

from backend.core import db, require_health

from . import burden, model
from .summary import summarize

router = APIRouter(tags=["costs"])


def _no_content() -> Response:
    return Response(status_code=204)


def _file_response(mime: str, data: bytes) -> Response:
    # Fitxers pujats per l'usuari: privats, sense deducció de tipus i en un context aïllat
    # (un PDF no pot executar res amb la sessió de l'aplicació).
    return Response(content=data, media_type=mime, headers={
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox", "Content-Disposition": "inline"})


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


# --- Tiquets ----------------------------------------------------------------

@router.put("/expenses/{item_id}/receipt")
def put_receipt(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
                conn: sqlite3.Connection = Depends(db)):
    return burden.put_receipt(conn, user["id"], item_id, payload)


@router.get("/expenses/{item_id}/receipt")
def get_receipt(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return _file_response(*burden.get_receipt(conn, user["id"], item_id))


@router.delete("/expenses/{item_id}/receipt", status_code=204)
def delete_receipt(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    burden.delete_receipt(conn, user["id"], item_id)
    return _no_content()


# --- Hores de cura i ingressos perduts --------------------------------------

@router.get("/care-logs")
def list_care_logs(user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return burden.list_care_logs(conn, user["id"])


@router.post("/care-logs")
def create_care_log(payload: Any = Body(None), user: dict = Depends(require_health),
                    conn: sqlite3.Connection = Depends(db)):
    return burden.create_care_log(conn, user["id"], payload, model.user_today(user))


@router.put("/care-logs/{item_id}")
def update_care_log(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
                    conn: sqlite3.Connection = Depends(db)):
    return burden.update_care_log(conn, user["id"], item_id, payload, model.user_today(user))


@router.delete("/care-logs/{item_id}", status_code=204)
def delete_care_log(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    burden.delete_care_log(conn, user["id"], item_id)
    return _no_content()


@router.put("/income-losses/{item_id}/document")
def put_income_doc(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
                   conn: sqlite3.Connection = Depends(db)):
    return burden.put_income_doc(conn, user["id"], item_id, payload)


@router.get("/income-losses/{item_id}/document")
def get_income_doc(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return _file_response(*burden.get_income_doc(conn, user["id"], item_id))


@router.delete("/income-losses/{item_id}/document", status_code=204)
def delete_income_doc(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    burden.delete_income_doc(conn, user["id"], item_id)
    return _no_content()


@router.get("/income-losses")
def list_income_losses(user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    return burden.list_income_losses(conn, user["id"])


@router.post("/income-losses")
def create_income_loss(payload: Any = Body(None), user: dict = Depends(require_health),
                       conn: sqlite3.Connection = Depends(db)):
    return burden.create_income_loss(conn, user["id"], payload, model.user_today(user))


@router.put("/income-losses/{item_id}")
def update_income_loss(item_id: str, payload: Any = Body(None), user: dict = Depends(require_health),
                       conn: sqlite3.Connection = Depends(db)):
    return burden.update_income_loss(conn, user["id"], item_id, payload, model.user_today(user))


@router.delete("/income-losses/{item_id}", status_code=204)
def delete_income_loss(item_id: str, user: dict = Depends(require_health), conn: sqlite3.Connection = Depends(db)):
    burden.delete_income_loss(conn, user["id"], item_id)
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
