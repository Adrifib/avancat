"""Persistencia i validació de despeses, ajudes i cobraments (cèntims enters EUR).

Tots els accessos filtren per `user_id`. Les taules filles fan servir claus
foranes compostes `(user_id, id)` perquè un vincle mai pugui apuntar a dades
d'un altre compte, ni tan sols per error de l'aplicació. Els missatges d'error
són textos fixos en català i no reprodueixen cap valor enviat per l'usuari.
"""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import date, datetime, timezone
from typing import Any

from fastapi import HTTPException

CATEGORIES = ("therapy", "transport", "adaptation", "care", "medication", "other")
EXPENSE_STATUSES = ("paid", "planned")
AID_TYPES = ("disability", "dependence", "benefit", "other")
AID_STATUSES = ("pending", "approved", "denied", "withdrawn")
CLOSED_STATUSES = ("denied", "withdrawn")

MAX_CENTS = 100_000_000  # 1.000.000 EUR per registre
MAX_TEXT = 200
MAX_TITLE = 80
MAX_OUTCOME = 40
MAX_LINKS = 10
MIN_DATE = date(2000, 1, 1)
MAX_PLANNED_DATE_YEARS = 5

_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
_UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
# Token opac: 1-128 caràcters ASCII visibles, sense espais.
_IDEMPOTENCY_KEY_RE = re.compile(r"[\x21-\x7e]{1,128}")

SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS cost_aids (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('disability','dependence','benefit','other')),
        applied_on TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','withdrawn')),
        resolved_on TEXT,
        expected_cents INTEGER CHECK (expected_cents IS NULL OR expected_cents >= 0),
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (user_id, id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS cost_expenses (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        category TEXT NOT NULL
            CHECK (category IN ('therapy','transport','adaptation','care','medication','other')),
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('paid','planned')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (user_id, id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS cost_expense_aids (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expense_id TEXT NOT NULL,
        aid_id TEXT NOT NULL,
        PRIMARY KEY (expense_id, aid_id),
        FOREIGN KEY (user_id, expense_id) REFERENCES cost_expenses(user_id, id) ON DELETE CASCADE,
        FOREIGN KEY (user_id, aid_id) REFERENCES cost_aids(user_id, id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS cost_payments (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        expense_id TEXT,
        aid_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (expense_id IS NOT NULL OR aid_id IS NOT NULL),
        FOREIGN KEY (user_id, expense_id) REFERENCES cost_expenses(user_id, id) ON DELETE CASCADE,
        FOREIGN KEY (user_id, aid_id) REFERENCES cost_aids(user_id, id) ON DELETE CASCADE
    )
    """,
    # Claus d'idempotència de l'alta de cobraments (extensió compatible: només
    # s'hi afegeix aquesta taula, les bases prèvies la creen en arrencar). No té
    # clau forana cap a cost_payments: la resposta original es conserva encara
    # que el cobrament s'editi o s'elimini després.
    """
    CREATE TABLE IF NOT EXISTS cost_payment_keys (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        idempotency_key TEXT NOT NULL,
        request TEXT NOT NULL,
        response TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, idempotency_key)
    )
    """,
    # Foto del tiquet d'una despesa (una per despesa). Es guarda dins SQLite per
    # mantenir l'esborrat en cascada del compte i de la despesa.
    """
    CREATE TABLE IF NOT EXISTS cost_receipts (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expense_id TEXT NOT NULL,
        mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp','application/pdf')),
        data BLOB NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, expense_id),
        FOREIGN KEY (user_id, expense_id) REFERENCES cost_expenses(user_id, id) ON DELETE CASCADE
    )
    """,
    # Càrrega de cures: hores de cura no remunerada (familiars, parella, amics).
    """
    CREATE TABLE IF NOT EXISTS cost_care_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        minutes INTEGER NOT NULL CHECK (minutes > 0 AND minutes <= 1440),
        carer TEXT NOT NULL DEFAULT '',
        task TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (user_id, id)
    )
    """,
    # Ingressos perduts per la malaltia (baixes, reducció de jornada, etc.).
    """
    CREATE TABLE IF NOT EXISTS cost_income_losses (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        reason TEXT NOT NULL,
        person TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (user_id, id)
    )
    """,
    # Justificant d'un ingrés perdut (nòmina, baixa, carta de l'empresa): imatge o PDF.
    """
    CREATE TABLE IF NOT EXISTS cost_income_docs (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        income_id TEXT NOT NULL,
        mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp','application/pdf')),
        data BLOB NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, income_id),
        FOREIGN KEY (user_id, income_id) REFERENCES cost_income_losses(user_id, id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS cost_care_user ON cost_care_logs(user_id, date)",
    "CREATE INDEX IF NOT EXISTS cost_income_user ON cost_income_losses(user_id, date)",
    "CREATE INDEX IF NOT EXISTS cost_expenses_user ON cost_expenses(user_id, date)",
    "CREATE INDEX IF NOT EXISTS cost_aids_user ON cost_aids(user_id, applied_on)",
    "CREATE INDEX IF NOT EXISTS cost_payments_user ON cost_payments(user_id, date)",
    "CREATE INDEX IF NOT EXISTS cost_payments_expense ON cost_payments(user_id, expense_id)",
    "CREATE INDEX IF NOT EXISTS cost_payments_aid ON cost_payments(user_id, aid_id)",
    "CREATE INDEX IF NOT EXISTS cost_links_aid ON cost_expense_aids(user_id, aid_id)",
)


# Columnes afegides després de la v1. Les bases prèvies les reben en arrencar
# (ALTER TABLE ... ADD COLUMN), sense perdre dades.
_ADDED_COLUMNS = (
    ("cost_expenses", "title", "TEXT NOT NULL DEFAULT ''"),
    ("cost_aids", "assessed_on", "TEXT"),
    ("cost_aids", "pia_on", "TEXT"),
    ("cost_aids", "outcome", "TEXT NOT NULL DEFAULT ''"),
)


def _allow_pdf_receipts(conn: sqlite3.Connection) -> None:
    """Les primeres bases de `cost_receipts` només admetien imatges: es refà la taula amb PDF."""
    found = conn.execute("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'cost_receipts'").fetchone()
    if found is None or "application/pdf" in found[0]:
        return
    conn.execute("ALTER TABLE cost_receipts RENAME TO cost_receipts_old")
    conn.execute(next(statement for statement in SCHEMA if "CREATE TABLE IF NOT EXISTS cost_receipts" in statement))
    conn.execute("INSERT INTO cost_receipts SELECT user_id, expense_id, mime, data, size, created_at FROM cost_receipts_old")
    conn.execute("DROP TABLE cost_receipts_old")


def schema(conn: sqlite3.Connection) -> None:
    """Crea les taules de costos. No fa commit (ho fa qui inicialitza)."""
    for statement in SCHEMA:
        conn.execute(statement)
    _allow_pdf_receipts(conn)
    for table, column, ddl in _ADDED_COLUMNS:
        existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


# ---------------------------------------------------------------------------
# Utilitats
# ---------------------------------------------------------------------------

def fail(message: str, status: int = 422) -> None:
    raise HTTPException(status_code=status, detail=message)


def not_found() -> None:
    fail("No s’ha trobat el registre.", 404)


def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_id() -> str:
    return str(uuid.uuid4())


def lock(conn: sqlite3.Connection) -> None:
    """Obté el bloqueig d'escriptura abans de llegir per validar.

    Serialitza les escriptures que depenen d'una lectura (p. ex. la suma de
    cobraments d'una despesa) sense fer commit: la transacció la tanca `db()`.
    """
    if not conn.in_transaction:
        conn.execute("BEGIN IMMEDIATE")


def user_today(user: dict) -> date:
    value = user.get("today") if isinstance(user, dict) else None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if isinstance(value, str) and _DATE_RE.match(value):
        try:
            return date.fromisoformat(value[:10])
        except ValueError:
            pass
    return datetime.now(timezone.utc).date()


def rows(conn: sqlite3.Connection, sql: str, params: tuple = ()) -> list[dict]:
    cursor = conn.execute(sql, params)
    columns = [column[0] for column in cursor.description]
    return [dict(zip(columns, row)) for row in cursor.fetchall()]


def valid_id(value: Any) -> bool:
    return isinstance(value, str) and bool(_UUID_RE.fullmatch(value))


def parse_date(value: Any, message: str) -> date:
    if not isinstance(value, str) or not _DATE_RE.fullmatch(value):
        fail(message)
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        fail(message)
    if parsed < MIN_DATE:
        fail(message)
    return parsed


def _object(payload: Any) -> dict:
    if not isinstance(payload, dict):
        fail("Les dades enviades no són vàlides.")
    return payload


def _cents(value: Any, message: str, allow_zero: bool = False) -> int:
    # bool és subclasse d'int: es rebutja explícitament. Només enters.
    if type(value) is not int:
        fail(message)
    if value < 0 or (value == 0 and not allow_zero) or value > MAX_CENTS:
        fail(message)
    return value


def _choice(value: Any, options: tuple, message: str) -> str:
    if not isinstance(value, str) or value not in options:
        fail(message)
    return value


def _text(value: Any, limit: int = MAX_TEXT, label: str = "La descripció") -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        fail(f"{label} ha de ser text.")
    value = value.strip()
    if len(value) > limit:
        fail(f"{label} pot tenir com a màxim {limit} caràcters.")
    return value


def _optional_id(value: Any, message: str) -> str | None:
    if value is None or value == "":
        return None
    if not valid_id(value):
        fail(message)
    return value.lower()


# ---------------------------------------------------------------------------
# Lectura serialitzada
# ---------------------------------------------------------------------------

def _links(conn: sqlite3.Connection, user_id: str) -> dict[str, list[str]]:
    result: dict[str, list[str]] = {}
    for row in rows(conn, "SELECT expense_id, aid_id FROM cost_expense_aids WHERE user_id = ? "
                          "ORDER BY aid_id", (user_id,)):
        result.setdefault(row["expense_id"], []).append(row["aid_id"])
    return result


def _receipts(conn: sqlite3.Connection, user_id: str) -> dict[str, str]:
    return {row["expense_id"]: row["mime"] for row in rows(
        conn, "SELECT expense_id, mime FROM cost_receipts WHERE user_id = ?", (user_id,))}


def file_kind(mime: str | None) -> str | None:
    """`image`, `pdf` o None: el frontend tria miniatura o enllaç."""
    if not mime:
        return None
    return "pdf" if mime == "application/pdf" else "image"


def _expense_out(row: dict, links: dict[str, list[str]], receipts: dict[str, str] | None = None) -> dict:
    receipts = receipts or {}
    return {
        "id": row["id"], "date": row["date"], "category": row["category"],
        "amount_cents": int(row["amount_cents"]), "title": row.get("title") or "",
        "description": row["description"] or "",
        "status": row["status"], "aid_ids": list(links.get(row["id"], [])),
        "has_receipt": row["id"] in receipts,
        "receipt_kind": file_kind(receipts.get(row["id"])),
    }


def _aid_out(row: dict) -> dict:
    return {
        "id": row["id"], "type": row["type"], "applied_on": row["applied_on"],
        "assessed_on": row.get("assessed_on"), "status": row["status"], "resolved_on": row["resolved_on"],
        "pia_on": row.get("pia_on"), "outcome": row.get("outcome") or "",
        "expected_cents": None if row["expected_cents"] is None else int(row["expected_cents"]),
        "description": row["description"] or "",
    }


def _payment_out(row: dict) -> dict:
    return {
        "id": row["id"], "date": row["date"], "amount_cents": int(row["amount_cents"]),
        "expense_id": row["expense_id"], "aid_id": row["aid_id"],
    }


def list_expenses(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    links = _links(conn, user_id)
    receipts = _receipts(conn, user_id)
    return [_expense_out(row, links, receipts) for row in rows(
        conn, "SELECT * FROM cost_expenses WHERE user_id = ? ORDER BY date DESC, created_at DESC, id",
        (user_id,))]


def list_aids(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    return [_aid_out(row) for row in rows(
        conn, "SELECT * FROM cost_aids WHERE user_id = ? ORDER BY applied_on DESC, created_at DESC, id",
        (user_id,))]


def list_payments(conn: sqlite3.Connection, user_id: str) -> list[dict]:
    return [_payment_out(row) for row in rows(
        conn, "SELECT * FROM cost_payments WHERE user_id = ? ORDER BY date DESC, created_at DESC, id",
        (user_id,))]


def get_expense(conn: sqlite3.Connection, user_id: str, item_id: Any) -> dict:
    if not valid_id(item_id):
        not_found()
    found = rows(conn, "SELECT * FROM cost_expenses WHERE user_id = ? AND id = ?", (user_id, item_id.lower()))
    if not found:
        not_found()
    links = {found[0]["id"]: [r["aid_id"] for r in rows(
        conn, "SELECT aid_id FROM cost_expense_aids WHERE user_id = ? AND expense_id = ? ORDER BY aid_id",
        (user_id, found[0]["id"]))]}
    has = rows(conn, "SELECT mime FROM cost_receipts WHERE user_id = ? AND expense_id = ?", (user_id, found[0]["id"]))
    return _expense_out(found[0], links, {found[0]["id"]: has[0]["mime"]} if has else {})


def get_aid(conn: sqlite3.Connection, user_id: str, item_id: Any) -> dict:
    if not valid_id(item_id):
        not_found()
    found = rows(conn, "SELECT * FROM cost_aids WHERE user_id = ? AND id = ?", (user_id, item_id.lower()))
    if not found:
        not_found()
    return _aid_out(found[0])


def get_payment(conn: sqlite3.Connection, user_id: str, item_id: Any) -> dict:
    if not valid_id(item_id):
        not_found()
    found = rows(conn, "SELECT * FROM cost_payments WHERE user_id = ? AND id = ?", (user_id, item_id.lower()))
    if not found:
        not_found()
    return _payment_out(found[0])


def _payments_where(conn: sqlite3.Connection, user_id: str, column: str, value: str,
                    exclude: str | None = None) -> list[dict]:
    assert column in ("expense_id", "aid_id")
    found = rows(conn, f"SELECT * FROM cost_payments WHERE user_id = ? AND {column} = ?", (user_id, value))
    return [_payment_out(row) for row in found if row["id"] != exclude]


# ---------------------------------------------------------------------------
# Despeses
# ---------------------------------------------------------------------------

def _parse_expense(conn: sqlite3.Connection, user_id: str, payload: Any, today: date) -> dict:
    data = _object(payload)
    when = parse_date(data.get("date"), "La data de la despesa no és vàlida.")
    category = _choice(data.get("category"), CATEGORIES, "La categoria de la despesa no és vàlida.")
    amount = _cents(data.get("amount_cents"), "L’import ha de ser un nombre enter de cèntims positiu.")
    status = _choice(data.get("status", "paid"), EXPENSE_STATUSES, "L’estat de la despesa no és vàlid.")
    if status == "paid" and when > today:
        fail("Una despesa pagada no pot tenir una data futura.")
    if status == "planned" and when.year > today.year + MAX_PLANNED_DATE_YEARS:
        fail("La data prevista és massa llunyana.")
    raw_links = data.get("aid_ids", [])
    if raw_links is None:
        raw_links = []
    if not isinstance(raw_links, list) or len(raw_links) > MAX_LINKS:
        fail("Les ajudes vinculades no són vàlides.")
    aid_ids: list[str] = []
    for value in raw_links:
        if not valid_id(value):
            fail("Les ajudes vinculades no són vàlides.")
        if value.lower() not in aid_ids:
            aid_ids.append(value.lower())
    if aid_ids:
        marks = ",".join("?" for _ in aid_ids)
        owned = rows(conn, f"SELECT id FROM cost_aids WHERE user_id = ? AND id IN ({marks})",
                     (user_id, *aid_ids))
        if len(owned) != len(aid_ids):
            fail("Alguna ajuda vinculada no existeix.", 404)
    return {"date": when.isoformat(), "category": category, "amount_cents": amount,
            "title": _text(data.get("title"), MAX_TITLE, "El nom"),
            "description": _text(data.get("description"), 500), "status": status, "aid_ids": sorted(aid_ids)}


def _check_expense_payments(conn: sqlite3.Connection, user_id: str, expense_id: str, data: dict) -> None:
    payments = _payments_where(conn, user_id, "expense_id", expense_id)
    if not payments:
        return
    if data["status"] != "paid":
        fail("Aquesta despesa té cobraments registrats: no pot passar a prevista.", 409)
    if sum(p["amount_cents"] for p in payments) > data["amount_cents"]:
        fail("L’import no pot ser inferior al total ja cobrat per aquesta despesa.", 409)
    if any(p["date"] < data["date"] for p in payments):
        fail("La data de la despesa no pot ser posterior als seus cobraments.", 409)
    if any(p["aid_id"] and p["aid_id"] not in data["aid_ids"] for p in payments):
        fail("No es pot desvincular una ajuda que té cobraments assignats a aquesta despesa.", 409)


def _write_links(conn: sqlite3.Connection, user_id: str, expense_id: str, aid_ids: list[str]) -> None:
    conn.execute("DELETE FROM cost_expense_aids WHERE user_id = ? AND expense_id = ?", (user_id, expense_id))
    conn.executemany("INSERT INTO cost_expense_aids (user_id, expense_id, aid_id) VALUES (?, ?, ?)",
                     [(user_id, expense_id, aid_id) for aid_id in aid_ids])


def create_expense(conn: sqlite3.Connection, user_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    data = _parse_expense(conn, user_id, payload, today)
    item_id, stamp = new_id(), now_utc()
    conn.execute(
        "INSERT INTO cost_expenses (id, user_id, date, category, amount_cents, title, description, status, "
        "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (item_id, user_id, data["date"], data["category"], data["amount_cents"], data["title"],
         data["description"], data["status"], stamp, stamp))
    _write_links(conn, user_id, item_id, data["aid_ids"])
    return get_expense(conn, user_id, item_id)


def update_expense(conn: sqlite3.Connection, user_id: str, item_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    current = get_expense(conn, user_id, item_id)
    data = _parse_expense(conn, user_id, payload, today)
    _check_expense_payments(conn, user_id, current["id"], data)
    conn.execute(
        "UPDATE cost_expenses SET date = ?, category = ?, amount_cents = ?, title = ?, description = ?, "
        "status = ?, updated_at = ? WHERE user_id = ? AND id = ?",
        (data["date"], data["category"], data["amount_cents"], data["title"], data["description"],
         data["status"], now_utc(), user_id, current["id"]))
    _write_links(conn, user_id, current["id"], data["aid_ids"])
    return get_expense(conn, user_id, current["id"])


def delete_expense(conn: sqlite3.Connection, user_id: str, item_id: str) -> None:
    lock(conn)
    current = get_expense(conn, user_id, item_id)
    if _payments_where(conn, user_id, "expense_id", current["id"]):
        fail("Aquesta despesa té cobraments registrats. Elimina’ls primer.", 409)
    conn.execute("DELETE FROM cost_expenses WHERE user_id = ? AND id = ?", (user_id, current["id"]))


# ---------------------------------------------------------------------------
# Ajudes
# ---------------------------------------------------------------------------

def _parse_aid(payload: Any, today: date) -> dict:
    data = _object(payload)
    kind = _choice(data.get("type"), AID_TYPES, "El tipus d’ajuda no és vàlid.")
    applied = parse_date(data.get("applied_on"), "La data de sol·licitud no és vàlida.")
    status = _choice(data.get("status", "pending"), AID_STATUSES, "L’estat de l’ajuda no és vàlid.")
    if applied > today:
        fail("La data de sol·licitud no pot ser futura.")
    raw_resolved = data.get("resolved_on")
    resolved = None
    if raw_resolved not in (None, ""):
        resolved = parse_date(raw_resolved, "La data de resolució no és vàlida.")
    if status == "pending":
        if resolved is not None:
            fail("Una sol·licitud pendent no pot tenir data de resolució.")
    else:
        if resolved is None:
            fail("Indica la data de resolució de l’ajuda.")
        if resolved < applied:
            fail("La data de resolució no pot ser anterior a la sol·licitud.")
        if resolved > today:
            fail("La data de resolució no pot ser futura.")
    expected = data.get("expected_cents")
    if expected is not None:
        expected = _cents(expected, "L’import previst ha de ser un nombre enter de cèntims.", allow_zero=True)
    # Fites opcionals del tràmit: valoració (entrevista o visita de l'equip) i,
    # a la dependència, l'aprovació del Programa Individual d'Atenció (PIA).
    assessed = None
    if data.get("assessed_on") not in (None, ""):
        assessed = parse_date(data.get("assessed_on"), "La data de valoració no és vàlida.")
        if assessed < applied or assessed > today:
            fail("La data de valoració ha de ser entre la sol·licitud i avui.")
        if resolved is not None and assessed > resolved:
            fail("La data de valoració no pot ser posterior a la resolució.")
    pia = None
    if data.get("pia_on") not in (None, ""):
        pia = parse_date(data.get("pia_on"), "La data del PIA no és vàlida.")
        if kind != "dependence":
            fail("El PIA només s’aplica a la dependència.")
        if status != "approved" or resolved is None:
            fail("El PIA només es pot registrar amb el grau reconegut (ajuda aprovada).")
        if pia < resolved or pia > today:
            fail("La data del PIA ha de ser entre la resolució i avui.")
    return {"type": kind, "applied_on": applied.isoformat(), "status": status,
            "resolved_on": resolved.isoformat() if resolved else None, "expected_cents": expected,
            "assessed_on": assessed.isoformat() if assessed else None,
            "pia_on": pia.isoformat() if pia else None,
            "outcome": _text(data.get("outcome"), MAX_OUTCOME, "El resultat"),
            "description": _text(data.get("description"))}


def create_aid(conn: sqlite3.Connection, user_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    data = _parse_aid(payload, today)
    item_id, stamp = new_id(), now_utc()
    conn.execute(
        "INSERT INTO cost_aids (id, user_id, type, applied_on, status, resolved_on, expected_cents, "
        "description, assessed_on, pia_on, outcome, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (item_id, user_id, data["type"], data["applied_on"], data["status"], data["resolved_on"],
         data["expected_cents"], data["description"], data["assessed_on"], data["pia_on"], data["outcome"],
         stamp, stamp))
    return get_aid(conn, user_id, item_id)


def update_aid(conn: sqlite3.Connection, user_id: str, item_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    current = get_aid(conn, user_id, item_id)
    data = _parse_aid(payload, today)
    payments = _payments_where(conn, user_id, "aid_id", current["id"])
    if payments:
        if data["status"] != "approved":
            fail("Aquesta ajuda té cobraments registrats: ha de constar com a aprovada.", 409)
        if any(p["date"] < data["resolved_on"] for p in payments):
            fail("La resolució no pot ser posterior als cobraments ja registrats.", 409)
    conn.execute(
        "UPDATE cost_aids SET type = ?, applied_on = ?, status = ?, resolved_on = ?, expected_cents = ?, "
        "description = ?, assessed_on = ?, pia_on = ?, outcome = ?, updated_at = ? WHERE user_id = ? AND id = ?",
        (data["type"], data["applied_on"], data["status"], data["resolved_on"], data["expected_cents"],
         data["description"], data["assessed_on"], data["pia_on"], data["outcome"], now_utc(), user_id,
         current["id"]))
    return get_aid(conn, user_id, current["id"])


def delete_aid(conn: sqlite3.Connection, user_id: str, item_id: str) -> None:
    lock(conn)
    current = get_aid(conn, user_id, item_id)
    if _payments_where(conn, user_id, "aid_id", current["id"]):
        fail("Aquesta ajuda té cobraments registrats. Elimina’ls primer.", 409)
    # Els vincles amb despeses s'eliminen en cascada; les despeses es conserven.
    conn.execute("DELETE FROM cost_aids WHERE user_id = ? AND id = ?", (user_id, current["id"]))


# ---------------------------------------------------------------------------
# Cobraments efectius
# ---------------------------------------------------------------------------

def _parse_payment(conn: sqlite3.Connection, user_id: str, payload: Any, today: date,
                   exclude: str | None = None) -> dict:
    data = _object(payload)
    when = parse_date(data.get("date"), "La data del cobrament no és vàlida.")
    amount = _cents(data.get("amount_cents"), "L’import ha de ser un nombre enter de cèntims positiu.")
    expense_id = _optional_id(data.get("expense_id"), "La despesa vinculada no és vàlida.")
    aid_id = _optional_id(data.get("aid_id"), "L’ajuda vinculada no és vàlida.")
    if when > today:
        fail("Només es poden registrar cobraments efectius, no futurs.")
    if expense_id is None and aid_id is None:
        fail("Vincula el cobrament a una despesa, a una ajuda o a totes dues.")
    expense = get_expense(conn, user_id, expense_id) if expense_id else None
    aid = get_aid(conn, user_id, aid_id) if aid_id else None
    if expense is not None:
        if expense["status"] != "paid":
            fail("Només es poden reemborsar despeses pagades.", 409)
        if when.isoformat() < expense["date"]:
            fail("El cobrament no pot ser anterior a la despesa.")
        already = sum(p["amount_cents"] for p in _payments_where(conn, user_id, "expense_id", expense["id"],
                                                                 exclude=exclude))
        if already + amount > expense["amount_cents"]:
            fail("La suma de cobraments supera l’import de la despesa.", 409)
    if aid is not None:
        if aid["status"] != "approved":
            fail("Només es poden registrar cobraments d’ajudes aprovades.", 409)
        if when.isoformat() < aid["resolved_on"]:
            fail("El cobrament no pot ser anterior a la resolució de l’ajuda.")
    if expense is not None and aid is not None and aid["id"] not in expense["aid_ids"]:
        fail("Vincula primer la despesa amb aquesta ajuda.", 409)
    return {"date": when.isoformat(), "amount_cents": amount,
            "expense_id": expense["id"] if expense else None, "aid_id": aid["id"] if aid else None}


def valid_idempotency_key(value: Any) -> bool:
    return isinstance(value, str) and bool(_IDEMPOTENCY_KEY_RE.fullmatch(value))


def _canonical_payment(payload: Any) -> str:
    """Sol·licitud canònica de l'alta: només format, sense consultar dades.

    Normalitza els quatre camps (`date`, `amount_cents`, `expense_id`, `aid_id`;
    identificadors en minúscules i buit = null) i ignora la resta de claus. No
    aplica regles de negoci: aquestes depenen de l'estat actual i s'avaluen
    després de resoldre una possible repetició.
    """
    data = _object(payload)
    when = parse_date(data.get("date"), "La data del cobrament no és vàlida.")
    amount = _cents(data.get("amount_cents"), "L’import ha de ser un nombre enter de cèntims positiu.")
    expense_id = _optional_id(data.get("expense_id"), "La despesa vinculada no és vàlida.")
    aid_id = _optional_id(data.get("aid_id"), "L’ajuda vinculada no és vàlida.")
    return json.dumps({"date": when.isoformat(), "amount_cents": amount,
                       "expense_id": expense_id, "aid_id": aid_id},
                      sort_keys=True, separators=(",", ":"))


def create_payment(conn: sqlite3.Connection, user_id: str, payload: Any, today: date, *,
                   idempotency_key: str | None = None) -> dict:
    """Alta d'un cobrament efectiu, opcionalment idempotent.

    Amb `idempotency_key`, dins la mateixa transacció i amb el bloqueig
    d'escriptura ja pres: si el compte ja ha usat la clau amb la mateixa
    sol·licitud canònica es retorna la resposta original sense tornar a validar
    ni inserir res; si la va usar amb una altra sol·licitud vàlida, 409. Si no,
    es crea el cobrament i es registra la clau a la mateixa transacció.
    """
    if idempotency_key is not None and not valid_idempotency_key(idempotency_key):
        fail("La clau d’idempotència no és vàlida.")
    lock(conn)
    if idempotency_key is not None:
        request = _canonical_payment(payload)
        stored = conn.execute(
            "SELECT request, response FROM cost_payment_keys WHERE user_id = ? AND idempotency_key = ?",
            (user_id, idempotency_key)).fetchone()
        if stored is not None:
            if stored[0] != request:
                fail("Aquesta clau d’idempotència ja s’ha fet servir amb unes altres dades.", 409)
            return json.loads(stored[1])
    data = _parse_payment(conn, user_id, payload, today)
    item_id, stamp = new_id(), now_utc()
    conn.execute(
        "INSERT INTO cost_payments (id, user_id, date, amount_cents, expense_id, aid_id, created_at, "
        "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (item_id, user_id, data["date"], data["amount_cents"], data["expense_id"], data["aid_id"],
         stamp, stamp))
    created = get_payment(conn, user_id, item_id)
    if idempotency_key is not None:
        conn.execute(
            "INSERT INTO cost_payment_keys (user_id, idempotency_key, request, response, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (user_id, idempotency_key, request, json.dumps(created, sort_keys=True), stamp))
    return created


def update_payment(conn: sqlite3.Connection, user_id: str, item_id: str, payload: Any, today: date) -> dict:
    lock(conn)
    current = get_payment(conn, user_id, item_id)
    data = _parse_payment(conn, user_id, payload, today, exclude=current["id"])
    conn.execute(
        "UPDATE cost_payments SET date = ?, amount_cents = ?, expense_id = ?, aid_id = ?, updated_at = ? "
        "WHERE user_id = ? AND id = ?",
        (data["date"], data["amount_cents"], data["expense_id"], data["aid_id"], now_utc(),
         user_id, current["id"]))
    return get_payment(conn, user_id, current["id"])


def delete_payment(conn: sqlite3.Connection, user_id: str, item_id: str) -> None:
    lock(conn)
    current = get_payment(conn, user_id, item_id)
    conn.execute("DELETE FROM cost_payments WHERE user_id = ? AND id = ?", (user_id, current["id"]))


def export_data(conn: sqlite3.Connection, user_id: str) -> dict:
    from . import burden

    return {"expenses": list_expenses(conn, user_id), "aids": list_aids(conn, user_id),
            "payments": list_payments(conn, user_id),
            "care_logs": burden.list_care_logs(conn, user_id),
            "income_losses": burden.list_income_losses(conn, user_id),
            "receipts": burden.list_receipts_meta(conn, user_id),
            "income_documents": burden.list_income_docs_meta(conn, user_id)}
