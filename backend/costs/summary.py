"""Càlcul del cost ocult en cèntims enters.

Vegeu `docs/costs.md` per a la definició completa. Resum:

* Només compten despeses `paid` amb data <= `as_of`.
* Un cobrament compta si la seva data <= `as_of` (són cobraments efectius).
* Tall de cada ajuda (inclusiu): primer cobrament de l'ajuda; si no n'hi ha i
  l'ajuda és denegada/desistida, la data de resolució; si no, `as_of`.
* Una despesa entra a l'espera d'una ajuda si hi està vinculada explícitament
  i `applied_on <= data <= tall`.
* Saldo històric: import menys cobraments de la despesa amb data <= tall.
  Saldo actual: import menys cobraments de la despesa amb data <= `as_of`.
* Vista global: cada despesa compta una sola vegada, amb el darrer tall de
  les esperes on entra.
"""

from __future__ import annotations

import sqlite3
from datetime import date

from . import model


def _d(value: str) -> date:
    return date.fromisoformat(value)


def summarize(conn: sqlite3.Connection, user_id: str, as_of: date) -> dict:
    expenses = [e for e in model.list_expenses(conn, user_id)
                if e["status"] == "paid" and _d(e["date"]) <= as_of]
    aids = [a for a in model.list_aids(conn, user_id) if _d(a["applied_on"]) <= as_of]
    payments = [p for p in model.list_payments(conn, user_id) if _d(p["date"]) <= as_of]

    received: dict[str, list[tuple[date, int]]] = {}
    for payment in payments:
        if payment["expense_id"]:
            received.setdefault(payment["expense_id"], []).append((_d(payment["date"]), payment["amount_cents"]))

    def reimbursed(expense_id: str, until: date) -> int:
        return sum(amount for when, amount in received.get(expense_id, []) if when <= until)

    def balance(expense: dict, until: date) -> int:
        return max(0, expense["amount_cents"] - reimbursed(expense["id"], until))

    gross = sum(e["amount_cents"] for e in expenses)
    reimbursements = sum(reimbursed(e["id"], as_of) for e in expenses)
    unallocated = sum(p["amount_cents"] for p in payments if not p["expense_id"])

    by_category: dict[str, int] = {}
    by_month: dict[str, int] = {}
    for expense in sorted(expenses, key=lambda e: e["date"]):
        by_category[expense["category"]] = by_category.get(expense["category"], 0) + expense["amount_cents"]
        month = expense["date"][:7]
        by_month[month] = by_month.get(month, 0) + expense["amount_cents"]

    latest_cutoff: dict[str, date] = {}
    by_aid = []
    for aid in sorted(aids, key=lambda a: (a["applied_on"], a["id"])):
        applied = _d(aid["applied_on"])
        # Una resolució posterior a `as_of` encara no s'havia produït en aquell moment.
        resolved = _d(aid["resolved_on"]) if aid["resolved_on"] else None
        if resolved is not None and resolved > as_of:
            resolved = None
        paid_dates = [_d(p["date"]) for p in payments if p["aid_id"] == aid["id"]]
        first_payment = min(paid_dates) if paid_dates else None
        if first_payment is not None:
            cutoff = first_payment
        elif resolved is not None and aid["status"] in model.CLOSED_STATUSES:
            cutoff = resolved
        else:
            cutoff = as_of
        linked = [e for e in expenses
                  if aid["id"] in e["aid_ids"] and applied <= _d(e["date"]) <= cutoff]
        for expense in linked:
            previous = latest_cutoff.get(expense["id"])
            if previous is None or cutoff > previous:
                latest_cutoff[expense["id"]] = cutoff
        by_aid.append({
            "aid_id": aid["id"],
            "cutoff": cutoff.isoformat(),
            "first_payment_on": first_payment.isoformat() if first_payment else None,
            "days_to_resolution": (resolved - applied).days if resolved else None,
            "days_to_first_payment": (first_payment - applied).days if first_payment else None,
            "elapsed_days": (cutoff - applied).days,
            "gross_cents": sum(e["amount_cents"] for e in linked),
            "historical_net_cents": sum(balance(e, cutoff) for e in linked),
            "current_net_cents": sum(balance(e, as_of) for e in linked),
        })

    waiting_expenses = [e for e in expenses if e["id"] in latest_cutoff]
    waiting = {
        "gross_cents": sum(e["amount_cents"] for e in waiting_expenses),
        "historical_net_cents": sum(balance(e, latest_cutoff[e["id"]]) for e in waiting_expenses),
        "current_net_cents": sum(balance(e, as_of) for e in waiting_expenses),
    }

    return {
        "currency": "EUR",
        "as_of": as_of.isoformat(),
        "gross_cents": gross,
        "reimbursements_cents": reimbursements,
        "net_cents": gross - reimbursements,
        "unallocated_aid_cents": unallocated,
        "waiting": waiting,
        "by_category": by_category,
        "by_month": by_month,
        "by_aid": by_aid,
    }
