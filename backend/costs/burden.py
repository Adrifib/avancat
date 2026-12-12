"""Càrrega oculta més enllà de les despeses: cures, ingressos perduts i tiquets.

* Hores de cura no remunerada (`cost_care_logs`): qui cuida, quant de temps i
  per a quina tasca. Es valoren a un preu de referència per hora (vegeu
  `CARE_HOUR_CENTS`) només per fer visible el cost; no és diners pagats.
* Ingressos perduts (`cost_income_losses`): baixes, reducció de jornada,
  excedències o feina perduda, de la persona o d'algú que la cuida.
* Tiquets (`cost_receipts`): una foto o un PDF per despesa.
* Justificants (`cost_income_docs`): un document (foto o PDF) per ingrés perdut.

Mateixes regles que `model.py`: tot filtra per `user_id`, imports en cèntims
enters i missatges fixos en català sense eco de dades.
"""

from __future__ import annotations

import base64
import binascii
import sqlite3
from datetime import date
from typing import Any

from . import model
from .model import (
    _cents, _choice, _object, _text, fail, get_expense, lock, new_id, not_found, now_utc, parse_date, rows, valid_id,
)

# Preu de referència per valorar una hora de cura no remunerada: el salari mínim
# per hora de les persones treballadores de la llar (9,55 €/h, Reial Decret
# 126/2026). És una estimació prudent del cost de substitució.
CARE_HOUR_CENTS = 955

CARE_TASKS = ("personal", "home", "accompany", "admin", "supervision", "other")
INCOME_REASONS = ("sick_leave", "reduced_hours", "unpaid_leave", "job_loss", "early_retirement", "other")
INCOME_PERSONS = ("patient", "carer")

RECEIPT_MIMES = ("image/jpeg", "image/png", "image/webp", "application/pdf")
MAX_RECEIPT_BYTES = 5 * 1024 * 1024


# ---------------------------------------------------------------------------
# Hores de cura
# ---------------------------------------------------------------------------

def _care_out(row: dict) -> dict:
    return {"id": row["id"], "date": row["date"], "minutes": int(row["minutes"]), "carer": row["carer"] or "",
            "task": row["task"], "description": row["description"] or ""}


def list_care_logs(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    return [_care_out(row) for row in rows(
        conn, "SELECT * FROM cost_care_logs WHERE user_id = ? ORDER BY date DESC, created_at DESC, id", (user_id,))]


def get_care_log(conn: sqlite3.Connection, user_id: str, item_id: Any) -> dict:
    if not valid_id(item_id):
        not_found()
    found = rows(conn, "SELECT * FROM cost_care_logs WHERE user_id = ? AND id = ?", (user_id, item_id.lower()))
    if not found:
        not_found()
    return _care_out(found[0])


def _parse_care(payload: Any, today: date) -> dict:
    data = _object(payload)
    when = parse_date(data.get("date"), "La data de les cures no és vàlida.")
    if when > today:
        fail("Només es poden registrar cures ja fetes, no futures.")
    minutes = data.get("minutes")
    if type(minutes) is not int or minutes <= 0 or minutes > 1440:
        fail("Indica el temps de cura en minuts (com a màxim 24 hores per dia).")
    return {"date": when.isoformat(), "minutes": minutes,
            "carer": _text(data.get("carer"), 60, "Qui cuida"),
            "task": _choice(data.get("task", "other"), CARE_TASKS, "El tipus de cura no és vàlid."),
            "description": _text(data.get("description"))}


def create_care_log(conn: sqlite3.Connection, user_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    data = _parse_care(payload, today)
    item_id, stamp = new_id(), now_utc()
    conn.execute(
        "INSERT INTO cost_care_logs (id, user_id, date, minutes, carer, task, description, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (item_id, user_id, data["date"], data["minutes"], data["carer"], data["task"], data["description"],
         stamp, stamp))
    return get_care_log(conn, user_id, item_id)


def update_care_log(conn: sqlite3.Connection, user_id: str, item_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    current = get_care_log(conn, user_id, item_id)
    data = _parse_care(payload, today)
    conn.execute(
        "UPDATE cost_care_logs SET date = ?, minutes = ?, carer = ?, task = ?, description = ?, updated_at = ? "
        "WHERE user_id = ? AND id = ?",
        (data["date"], data["minutes"], data["carer"], data["task"], data["description"], now_utc(), user_id,
         current["id"]))
    return get_care_log(conn, user_id, current["id"])


def delete_care_log(conn: sqlite3.Connection, user_id: str, item_id: str) -> None:
    lock(conn)
    current = get_care_log(conn, user_id, item_id)
    conn.execute("DELETE FROM cost_care_logs WHERE user_id = ? AND id = ?", (user_id, current["id"]))


# ---------------------------------------------------------------------------
# Ingressos perduts
# ---------------------------------------------------------------------------

_INCOME_SELECT = ("SELECT l.*, (SELECT d.mime FROM cost_income_docs d WHERE d.user_id = l.user_id "
                  "AND d.income_id = l.id) AS document_mime FROM cost_income_losses l")


def _income_out(row: dict) -> dict:
    return {"id": row["id"], "date": row["date"], "amount_cents": int(row["amount_cents"]), "reason": row["reason"],
            "person": row["person"], "description": row["description"] or "",
            "has_document": row["document_mime"] is not None,
            "document_kind": model.file_kind(row["document_mime"])}


def list_income_losses(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    return [_income_out(row) for row in rows(
        conn, _INCOME_SELECT + " WHERE l.user_id = ? ORDER BY l.date DESC, l.created_at DESC, l.id", (user_id,))]


def get_income_loss(conn: sqlite3.Connection, user_id: str, item_id: Any) -> dict:
    if not valid_id(item_id):
        not_found()
    found = rows(conn, _INCOME_SELECT + " WHERE l.user_id = ? AND l.id = ?", (user_id, item_id.lower()))
    if not found:
        not_found()
    return _income_out(found[0])


def _parse_income(payload: Any, today: date) -> dict:
    data = _object(payload)
    when = parse_date(data.get("date"), "La data no és vàlida.")
    if when > today:
        fail("Només es poden registrar ingressos ja perduts, no futurs.")
    return {"date": when.isoformat(),
            "amount_cents": _cents(data.get("amount_cents"), "L’import ha de ser un nombre enter de cèntims positiu."),
            "reason": _choice(data.get("reason"), INCOME_REASONS, "El motiu no és vàlid."),
            "person": _choice(data.get("person", "patient"), INCOME_PERSONS, "La persona afectada no és vàlida."),
            "description": _text(data.get("description"))}


def create_income_loss(conn: sqlite3.Connection, user_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    data = _parse_income(payload, today)
    item_id, stamp = new_id(), now_utc()
    conn.execute(
        "INSERT INTO cost_income_losses (id, user_id, date, amount_cents, reason, person, description, created_at, "
        "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (item_id, user_id, data["date"], data["amount_cents"], data["reason"], data["person"], data["description"],
         stamp, stamp))
    return get_income_loss(conn, user_id, item_id)


def update_income_loss(conn: sqlite3.Connection, user_id: str, item_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    current = get_income_loss(conn, user_id, item_id)
    data = _parse_income(payload, today)
    conn.execute(
        "UPDATE cost_income_losses SET date = ?, amount_cents = ?, reason = ?, person = ?, description = ?, "
        "updated_at = ? WHERE user_id = ? AND id = ?",
        (data["date"], data["amount_cents"], data["reason"], data["person"], data["description"], now_utc(),
         user_id, current["id"]))
    return get_income_loss(conn, user_id, current["id"])


def delete_income_loss(conn: sqlite3.Connection, user_id: str, item_id: str) -> None:
    lock(conn)
    current = get_income_loss(conn, user_id, item_id)
    conn.execute("DELETE FROM cost_income_losses WHERE user_id = ? AND id = ?", (user_id, current["id"]))


# ---------------------------------------------------------------------------
# Tiquets i justificants (fitxers dins SQLite)
# ---------------------------------------------------------------------------

def _sniff(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    return None


def _decode_file(payload: Any, what: str) -> tuple[str, bytes]:
    """Cos `{"data": "<base64>"}`. El tipus es dedueix dels bytes, no del que declara el client:
    només JPEG, PNG, WebP o PDF de fins a 5 MB."""
    data = _object(payload)
    raw = data.get("data")
    if not isinstance(raw, str) or not raw:
        fail(f"Adjunta {what}.")
    if raw.startswith("data:"):
        raw = raw.split(",", 1)[-1]
    if len(raw) > (MAX_RECEIPT_BYTES * 4) // 3 + 8:
        fail("El fitxer és massa gran (màxim 5 MB).")
    try:
        blob = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        fail("El fitxer no és vàlid.")
    if len(blob) > MAX_RECEIPT_BYTES:
        fail("El fitxer és massa gran (màxim 5 MB).")
    mime = _sniff(blob)
    if mime is None:
        fail("Ha de ser una foto (JPEG, PNG o WebP) o un PDF.")
    return mime, blob


def put_receipt(conn: sqlite3.Connection, user_id: str, expense_id: str, payload: Any) -> dict:
    """Desa (o substitueix) el tiquet d'una despesa."""
    lock(conn)
    expense = get_expense(conn, user_id, expense_id)
    mime, blob = _decode_file(payload, "una foto o un PDF del tiquet")
    conn.execute("DELETE FROM cost_receipts WHERE user_id = ? AND expense_id = ?", (user_id, expense["id"]))
    conn.execute(
        "INSERT INTO cost_receipts (user_id, expense_id, mime, data, size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (user_id, expense["id"], mime, sqlite3.Binary(blob), len(blob), now_utc()))
    return get_expense(conn, user_id, expense["id"])


def get_receipt(conn: sqlite3.Connection, user_id: str, expense_id: str) -> tuple[str, bytes]:
    expense = get_expense(conn, user_id, expense_id)
    found = conn.execute("SELECT mime, data FROM cost_receipts WHERE user_id = ? AND expense_id = ?",
                         (user_id, expense["id"])).fetchone()
    if found is None:
        not_found()
    return found[0], bytes(found[1])


def delete_receipt(conn: sqlite3.Connection, user_id: str, expense_id: str) -> None:
    lock(conn)
    expense = get_expense(conn, user_id, expense_id)
    conn.execute("DELETE FROM cost_receipts WHERE user_id = ? AND expense_id = ?", (user_id, expense["id"]))


def put_income_doc(conn: sqlite3.Connection, user_id: str, income_id: str, payload: Any) -> dict:
    """Desa (o substitueix) el justificant d'un ingrés perdut (nòmina, baixa, carta de l'empresa)."""
    lock(conn)
    item = get_income_loss(conn, user_id, income_id)
    mime, blob = _decode_file(payload, "una foto o un PDF del justificant")
    conn.execute("DELETE FROM cost_income_docs WHERE user_id = ? AND income_id = ?", (user_id, item["id"]))
    conn.execute(
        "INSERT INTO cost_income_docs (user_id, income_id, mime, data, size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (user_id, item["id"], mime, sqlite3.Binary(blob), len(blob), now_utc()))
    return get_income_loss(conn, user_id, item["id"])


def get_income_doc(conn: sqlite3.Connection, user_id: str, income_id: str) -> tuple[str, bytes]:
    item = get_income_loss(conn, user_id, income_id)
    found = conn.execute("SELECT mime, data FROM cost_income_docs WHERE user_id = ? AND income_id = ?",
                         (user_id, item["id"])).fetchone()
    if found is None:
        not_found()
    return found[0], bytes(found[1])


def delete_income_doc(conn: sqlite3.Connection, user_id: str, income_id: str) -> None:
    lock(conn)
    item = get_income_loss(conn, user_id, income_id)
    conn.execute("DELETE FROM cost_income_docs WHERE user_id = ? AND income_id = ?", (user_id, item["id"]))


def _files(conn: sqlite3.Connection, user_id: str, table: str, key: str) -> list[dict]:
    return [{key: row[key], "mime": row["mime"], "size": int(row["size"]),
             "data_base64": base64.b64encode(bytes(row["data"])).decode("ascii")}
            for row in rows(conn, f"SELECT {key}, mime, size, data FROM {table} WHERE user_id = ? ORDER BY {key}",
                            (user_id,))]


def list_receipts_meta(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    """Per a l'exportació: tiquets en base64 (portabilitat de dades)."""
    return _files(conn, user_id, "cost_receipts", "expense_id")


def list_income_docs_meta(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    return _files(conn, user_id, "cost_income_docs", "income_id")
