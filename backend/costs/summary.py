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

from . import burden, model

# Termini de referència per resoldre cada tràmit (dies naturals des de la sol·licitud).
# Dependència: 3 mesos (Llei 4/2026, que modifica la Llei 39/2006). Discapacitat: la
# norma catalana no en fixa cap; es pren com a referència els 6 mesos a partir dels
# quals el Decret llei 7/2026 permet reforçar els expedients endarrerits.
LEGAL_DAYS = {"dependence": 90, "disability": 180}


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

    care = [c for c in burden.list_care_logs(conn, user_id) if _d(c["date"]) <= as_of]
    income = [i for i in burden.list_income_losses(conn, user_id) if _d(i["date"]) <= as_of]
    windows: list[tuple[date, date]] = []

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
        legal = LEGAL_DAYS.get(aid["type"])
        waited = (resolved if resolved is not None else as_of) - applied
        window_care = sum(c["minutes"] for c in care if applied <= _d(c["date"]) <= cutoff)
        window_income = sum(i["amount_cents"] for i in income if applied <= _d(i["date"]) <= cutoff)
        windows.append((applied, cutoff))
        by_aid.append({
            "aid_id": aid["id"],
            "type": aid["type"],
            "legal_days": legal,
            "overdue_days": max(0, waited.days - legal) if legal is not None else None,
            "care_minutes": window_care,
            "income_loss_cents": window_income,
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

    def in_wait(value: str) -> bool:
        when = _d(value)
        return any(start <= when <= end for start, end in windows)

    # Cada registre compta una sola vegada encara que caigui dins de dues esperes.
    care_total = sum(c["minutes"] for c in care)
    care_waiting = sum(c["minutes"] for c in care if in_wait(c["date"]))
    income_total = sum(i["amount_cents"] for i in income)
    income_waiting = sum(i["amount_cents"] for i in income if in_wait(i["date"]))
    by_reason: dict[str, int] = {}
    for item in income:
        by_reason[item["reason"]] = by_reason.get(item["reason"], 0) + item["amount_cents"]
    by_task: dict[str, int] = {}
    for item in care:
        by_task[item["task"]] = by_task.get(item["task"], 0) + item["minutes"]

    def care_value(minutes: int) -> int:
        return (minutes * burden.CARE_HOUR_CENTS + 30) // 60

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
        "care": {
            "total_minutes": care_total,
            "waiting_minutes": care_waiting,
            "hour_value_cents": burden.CARE_HOUR_CENTS,
            "total_value_cents": care_value(care_total),
            "waiting_value_cents": care_value(care_waiting),
            "by_task": by_task,
        },
        "income_loss": {"total_cents": income_total, "waiting_cents": income_waiting, "by_reason": by_reason},
        # Estimació de tot el que la persona i la família assumeixen durant l'espera:
        # despesa neta + ingressos perduts + hores de cura valorades.
        "burden": {
            "waiting_cents": waiting["current_net_cents"] + income_waiting + care_value(care_waiting),
            "total_cents": (gross - reimbursements) + income_total + care_value(care_total),
        },
    }
