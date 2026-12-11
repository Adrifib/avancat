"""Escenari econòmic fictici per a comptes demo.

* 3 despeses pagades = 50.000 cèntims (500 EUR), totes vinculades a esperes:
  - fisioteràpia 30.000 (fa 40 dies) -> ajudes A i B
  - transport     8.000 (fa 28 dies) -> ajuda A
  - adaptació    12.000 (fa 12 dies) -> ajudes A i B
* 1 despesa prevista 25.000 (d'aquí 20 dies), exclosa dels totals.
* Ajuda A (discapacitat) pendent des de fa 75 dies.
* Ajuda B (dependència) pendent des de fa 50 dies -> se solapa amb A.
* Ajuda C (prestació de transport) aprovada fa 70 dies i cobrada fa 45 dies
  sense despesa assignada (15.000 cèntims, es mostra a part).

Sense cobraments vinculats a despeses: net = espera bruta = 50.000. Un cobrament
de 10.000 a la despesa de 30.000 deixa el saldo actual en 40.000.
No fa commit: s'executa dins la transacció de l'alta demo.
"""

from __future__ import annotations

import sqlite3
from datetime import date, timedelta

from . import model


def seed_demo(conn: sqlite3.Connection, user_id: str, today: date) -> None:
    today = model.user_today({"today": today})  # accepta date, datetime o 'YYYY-MM-DD'
    already = conn.execute("SELECT 1 FROM cost_expenses WHERE user_id = ? LIMIT 1", (user_id,)).fetchone()
    if already is not None:
        return  # idempotent: mai duplica ni elimina dades

    stamp = model.now_utc()

    def day(offset: int) -> str:
        return (today + timedelta(days=offset)).isoformat()

    def aid(kind: str, applied: int, status: str, resolved: int | None, expected: int | None, text: str) -> str:
        item_id = model.new_id()
        conn.execute(
            "INSERT INTO cost_aids (id, user_id, type, applied_on, status, resolved_on, expected_cents, "
            "description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (item_id, user_id, kind, day(applied), status, None if resolved is None else day(resolved),
             expected, text, stamp, stamp))
        return item_id

    def expense(offset: int, category: str, amount: int, status: str, text: str, aids: list[str]) -> str:
        item_id = model.new_id()
        conn.execute(
            "INSERT INTO cost_expenses (id, user_id, date, category, amount_cents, description, status, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (item_id, user_id, day(offset), category, amount, text, status, stamp, stamp))
        conn.executemany("INSERT INTO cost_expense_aids (user_id, expense_id, aid_id) VALUES (?, ?, ?)",
                         [(user_id, item_id, aid_id) for aid_id in sorted(aids)])
        return item_id

    disability = aid("disability", -75, "pending", None, None,
                     "Reconeixement del grau de discapacitat (fictici)")
    dependence = aid("dependence", -50, "pending", None, None,
                     "Valoració de dependència (fictícia)")
    transport_aid = aid("benefit", -120, "approved", -70, 15_000,
                        "Ajut municipal de transport adaptat (fictici)")

    expense(-40, "therapy", 30_000, "paid", "Fisioteràpia neurològica, bloc de 10 sessions",
            [disability, dependence])
    expense(-28, "transport", 8_000, "paid", "Taxis a l’hospital de dia", [disability])
    expense(-12, "adaptation", 12_000, "paid", "Barres i seient de dutxa", [disability, dependence])
    expense(20, "care", 25_000, "planned", "Assistència a domicili (pressupost)", [disability])

    conn.execute(
        "INSERT INTO cost_payments (id, user_id, date, amount_cents, expense_id, aid_id, created_at, "
        "updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
        (model.new_id(), user_id, day(-45), 15_000, transport_aid, stamp, stamp))
