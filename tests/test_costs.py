"""Proves del mòdul Cost ocult.

* `CostCalculationTests` treballa sobre SQLite en memòria amb una taula
  `users` mínima: valida els càlculs amb dates de referència fixes.
* `CostHttpTests` passa per l'app completa (registre, consentiment, demo) i
  comprova el contracte HTTP v1, l'aïllament i els errors.
"""

import sqlite3
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend import costs
from backend.app import create_app
from backend.costs import model


TODAY = date(2026, 6, 15)


def days(offset):
    return (TODAY + timedelta(days=offset)).isoformat()


class CostCalculationTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY)")
        costs.schema(self.conn)
        self.user = "11111111-1111-4111-8111-111111111111"
        self.other = "22222222-2222-4222-8222-222222222222"
        self.conn.executemany("INSERT INTO users (id) VALUES (?)", [(self.user,), (self.other,)])
        self.conn.commit()
        self.addCleanup(self.conn.close)

    # --- ajudants -----------------------------------------------------------
    def expense(self, offset, amount, aids=(), status="paid", category="therapy", user=None):
        return model.create_expense(self.conn, user or self.user, {
            "date": days(offset), "category": category, "amount_cents": amount,
            "status": status, "description": "Prova", "aid_ids": list(aids)}, TODAY)

    def aid(self, applied, status="pending", resolved=None, kind="disability", user=None):
        return model.create_aid(self.conn, user or self.user, {
            "type": kind, "applied_on": days(applied), "status": status,
            "resolved_on": None if resolved is None else days(resolved),
            "expected_cents": None, "description": ""}, TODAY)

    def payment(self, offset, amount, expense=None, aid=None):
        return model.create_payment(self.conn, self.user, {
            "date": days(offset), "amount_cents": amount,
            "expense_id": expense["id"] if expense else None,
            "aid_id": aid["id"] if aid else None}, TODAY)

    def summary(self, offset=0):
        return costs.summarize(self.conn, self.user, TODAY + timedelta(days=offset))

    def assertStatus(self, status, function, *args):
        with self.assertRaises(HTTPException) as caught:
            function(*args)
        self.assertEqual(caught.exception.status_code, status)
        return caught.exception.detail

    # --- escenari demo ------------------------------------------------------
    def test_demo_seed_500_to_400_with_historical_cutoff(self):
        costs.seed_demo(self.conn, self.user, TODAY)
        costs.seed_demo(self.conn, self.user, TODAY)  # idempotent
        start = self.summary()
        self.assertEqual(start["gross_cents"], 50_000)
        self.assertEqual(start["net_cents"], 50_000)
        self.assertEqual(start["waiting"], {"gross_cents": 50_000, "historical_net_cents": 50_000,
                                            "current_net_cents": 50_000})
        # Dues esperes solapades: la suma per ajuda supera el total deduplicat.
        self.assertGreater(sum(row["gross_cents"] for row in start["by_aid"]), 50_000)
        self.assertEqual(start["unallocated_aid_cents"], 15_000)
        self.assertEqual(start["reimbursements_cents"], 0)
        self.assertEqual(sum(start["by_category"].values()), 50_000)
        self.assertEqual(sum(start["by_month"].values()), 50_000)

        target = next(e for e in model.list_expenses(self.conn, self.user) if e["amount_cents"] == 30_000)
        self.payment(0, 10_000, expense=target)

        before = self.summary(-1)  # tall anterior al cobrament
        self.assertEqual(before["net_cents"], 50_000)
        self.assertEqual(before["waiting"]["historical_net_cents"], 50_000)
        self.assertEqual(before["waiting"]["current_net_cents"], 50_000)

        after = self.summary(0)  # el tall inclou el dia del cobrament
        self.assertEqual(after["gross_cents"], 50_000)
        self.assertEqual(after["reimbursements_cents"], 10_000)
        self.assertEqual(after["net_cents"], 40_000)
        self.assertEqual(after["waiting"]["gross_cents"], 50_000)
        self.assertEqual(after["waiting"]["historical_net_cents"], 40_000)
        self.assertEqual(after["waiting"]["current_net_cents"], 40_000)

    def test_historical_cost_is_kept_at_closed_cutoff(self):
        denied = self.aid(-60, "denied", resolved=-30)
        bill = self.expense(-50, 50_000, aids=[denied["id"]])
        self.payment(-10, 10_000, expense=bill)
        result = self.summary()
        row = next(r for r in result["by_aid"] if r["aid_id"] == denied["id"])
        self.assertEqual(row["cutoff"], days(-30))
        self.assertEqual(row["historical_net_cents"], 50_000)
        self.assertEqual(row["current_net_cents"], 40_000)
        self.assertEqual(result["waiting"]["historical_net_cents"], 50_000)
        self.assertEqual(result["waiting"]["current_net_cents"], 40_000)
        self.assertEqual(result["net_cents"], 40_000)

        # Si la mateixa despesa també espera una ajuda oberta, el darrer tall
        # (avui) inclou el cobrament: la vista global ho descompta una vegada.
        pending = self.aid(-55)
        model.update_expense(self.conn, self.user, bill["id"], {
            "date": bill["date"], "category": "therapy", "amount_cents": 50_000, "status": "paid",
            "aid_ids": [denied["id"], pending["id"]]}, TODAY)
        result = self.summary()
        self.assertEqual(result["waiting"]["gross_cents"], 50_000)
        self.assertEqual(result["waiting"]["historical_net_cents"], 40_000)

    def test_first_payment_cutoff_is_inclusive(self):
        approved = self.aid(-90, "approved", resolved=-40)
        inside = self.expense(-60, 20_000, aids=[approved["id"]])
        self.expense(-5, 7_000, aids=[approved["id"]])  # posterior al primer cobrament
        self.payment(-20, 5_000, expense=inside, aid=approved)
        row = self.summary()["by_aid"][0]
        self.assertEqual(row["cutoff"], days(-20))
        self.assertEqual(row["first_payment_on"], days(-20))
        self.assertEqual(row["gross_cents"], 20_000)
        self.assertEqual(row["historical_net_cents"], 15_000)
        self.assertEqual(row["days_to_resolution"], 50)
        self.assertEqual(row["days_to_first_payment"], 70)
        self.assertEqual(row["elapsed_days"], 70)
        # El dia anterior al cobrament, l'ajuda ja estava resolta però sense cobrar.
        earlier = self.summary(-21)["by_aid"][0]
        self.assertIsNone(earlier["first_payment_on"])
        self.assertEqual(earlier["days_to_resolution"], 50)
        self.assertEqual(earlier["cutoff"], days(-21))
        # Abans de la resolució, encara constava com a pendent.
        self.assertIsNone(self.summary(-45)["by_aid"][0]["days_to_resolution"])

    def test_partial_payments_and_overpayment(self):
        bill = self.expense(-10, 30_000)
        self.payment(-5, 10_000, expense=bill)
        second = self.payment(-2, 5_000, expense=bill)
        self.assertEqual(self.summary()["net_cents"], 15_000)
        self.assertStatus(409, self.payment, -1, 20_000, bill)
        model.update_payment(self.conn, self.user, second["id"], {
            "date": days(-2), "amount_cents": 20_000, "expense_id": bill["id"], "aid_id": None}, TODAY)
        self.assertEqual(self.summary()["net_cents"], 0)
        self.assertStatus(409, model.update_expense, self.conn, self.user, bill["id"], {
            "date": bill["date"], "category": "therapy", "amount_cents": 29_999, "status": "paid"}, TODAY)
        self.assertStatus(409, model.delete_expense, self.conn, self.user, bill["id"])

    def test_planned_expenses_are_excluded(self):
        self.expense(10, 40_000, status="planned")
        planned_past = self.expense(-3, 1_000, status="planned")
        result = self.summary()
        self.assertEqual(result["gross_cents"], 0)
        self.assertEqual(result["by_category"], {})
        self.assertStatus(409, self.payment, 0, 500, planned_past)

    def test_aid_without_expense_is_separate(self):
        benefit = self.aid(-100, "approved", resolved=-50, kind="benefit")
        self.payment(-30, 12_000, aid=benefit)
        self.expense(-20, 9_000)
        result = self.summary()
        self.assertEqual(result["unallocated_aid_cents"], 12_000)
        self.assertEqual(result["reimbursements_cents"], 0)
        self.assertEqual(result["net_cents"], 9_000)
        self.assertEqual(result["waiting"]["gross_cents"], 0)
        row = result["by_aid"][0]
        self.assertEqual(row["days_to_resolution"], 50)
        self.assertEqual(row["days_to_first_payment"], 70)

    def test_incoherent_dates_and_links_are_rejected(self):
        self.assertStatus(422, self.aid, -10, "approved", -20)  # resolució < sol·licitud
        self.assertStatus(422, self.aid, -10, "pending", -5)  # pendent amb resolució
        self.assertStatus(422, self.aid, -10, "denied", None)  # tancada sense data
        self.assertStatus(422, self.aid, 3)  # sol·licitud futura
        self.assertStatus(422, self.expense, 2, 1_000)  # pagada en el futur
        self.assertStatus(422, self.expense, -1, 10.5)  # no enter
        self.assertStatus(422, self.expense, -1, True)  # booleà
        self.assertStatus(422, self.expense, -1, 0)
        bill = self.expense(-10, 1_000)
        self.assertStatus(422, self.payment, -11, 100, bill)  # abans de la despesa
        self.assertStatus(422, self.payment, 1, 100, bill)  # cobrament futur
        self.assertStatus(422, self.payment, -1, 100)  # sense vincles
        pending = self.aid(-30)
        self.assertStatus(409, self.payment, -1, 100, None, pending)  # ajuda no aprovada
        approved = self.aid(-30, "approved", resolved=-5)
        self.assertStatus(422, self.payment, -6, 100, None, approved)  # abans de la resolució
        self.assertStatus(409, self.payment, -1, 100, bill, approved)  # despesa no vinculada
        paid = self.payment(-1, 100, None, approved)
        self.assertStatus(409, model.update_aid, self.conn, self.user, approved["id"], {
            "type": "disability", "applied_on": days(-30), "status": "denied", "resolved_on": days(-5)}, TODAY)
        self.assertStatus(409, model.delete_aid, self.conn, self.user, approved["id"])
        model.delete_payment(self.conn, self.user, paid["id"])
        model.delete_aid(self.conn, self.user, approved["id"])

    def test_expenses_outside_waiting_dates_are_not_counted(self):
        aid = self.aid(-20)
        self.expense(-30, 4_000, aids=[aid["id"]])  # anterior a la sol·licitud
        self.expense(-10, 6_000, aids=[aid["id"]])
        result = self.summary()
        self.assertEqual(result["gross_cents"], 10_000)
        self.assertEqual(result["waiting"]["gross_cents"], 6_000)

    def test_ownership_is_enforced(self):
        foreign_aid = self.aid(-10, user=self.other)
        foreign_bill = self.expense(-5, 1_000, user=self.other)
        self.assertStatus(404, self.expense, -1, 1_000, [foreign_aid["id"]])
        self.assertStatus(404, model.get_expense, self.conn, self.user, foreign_bill["id"])
        self.assertStatus(404, self.payment, -1, 100, foreign_bill)
        self.assertStatus(404, model.delete_expense, self.conn, self.user, foreign_bill["id"])
        self.assertEqual(model.list_expenses(self.conn, self.user), [])
        self.assertEqual(costs.summarize(self.conn, self.user, TODAY)["gross_cents"], 0)

    def test_export_and_user_cascade(self):
        costs.seed_demo(self.conn, self.user, TODAY)
        exported = costs.export_data(self.conn, self.user)
        self.assertEqual(len(exported["expenses"]), 4)
        self.assertEqual(len(exported["aids"]), 3)
        self.assertEqual(len(exported["payments"]), 1)
        self.conn.execute("DELETE FROM users WHERE id = ?", (self.user,))
        for table in ("cost_expenses", "cost_aids", "cost_payments", "cost_expense_aids"):
            self.assertEqual(self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)


class CostHttpTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "costs.db"
        self.client = self.enterContext(TestClient(create_app(self.path)))

    def request(self, method, path, status=200, client=None, **options):
        response = (client or self.client).request(method, "/api/v1" + path, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def account(self, client, alias):
        session = self.request("POST", "/auth/register", client=client, json={
            "alias": alias, "password": "sample only", "name": "Prova"})
        self.request("PUT", "/consents", client=client, json={"health": True, "weather": False, "research": False})
        return session["today"]

    def test_demo_summary_cutoffs(self):
        session = self.request("POST", "/auth/demo")
        today = date.fromisoformat(session["today"])
        summary = self.request("GET", "/costs/summary")
        self.assertEqual(summary["as_of"], today.isoformat())
        self.assertEqual(summary["net_cents"], 50_000)
        self.assertEqual(summary["waiting"]["gross_cents"], 50_000)
        expense = next(row for row in self.request("GET", "/expenses") if row["amount_cents"] == 30_000)
        self.request("POST", "/payments", json={
            "expense_id": expense["id"], "aid_id": None, "date": today.isoformat(), "amount_cents": 10_000})
        yesterday = (today - timedelta(days=1)).isoformat()
        historical = self.request("GET", "/costs/summary?as_of=" + yesterday)
        self.assertEqual(historical["waiting"]["historical_net_cents"], 50_000)
        self.assertEqual(historical["net_cents"], 50_000)
        current = self.request("GET", "/costs/summary?as_of=" + today.isoformat())
        self.assertEqual(current["waiting"]["historical_net_cents"], 40_000)
        self.assertEqual(current["waiting"]["current_net_cents"], 40_000)
        self.assertEqual(self.request("GET", "/costs/summary")["net_cents"], 40_000)
        tomorrow = (today + timedelta(days=1)).isoformat()
        self.request("GET", "/costs/summary?as_of=" + tomorrow, 422)
        self.request("GET", "/costs/summary?as_of=no-date", 422)

    def test_crud_isolation_and_errors(self):
        today = date.fromisoformat(self.account(self.client, "DEMO-COSTA1"))
        aid = self.request("POST", "/aids", json={
            "type": "dependence", "applied_on": (today - timedelta(days=30)).isoformat(),
            "status": "pending", "resolved_on": None, "expected_cents": 20_000, "description": "Prova"})
        expense = self.request("POST", "/expenses", json={
            "date": (today - timedelta(days=3)).isoformat(), "category": "transport", "amount_cents": 4_250,
            "description": "Taxi", "status": "paid", "aid_ids": [aid["id"]]})
        self.assertEqual(expense["aid_ids"], [aid["id"]])
        self.assertEqual(set(expense), {"id", "date", "category", "amount_cents", "description", "status", "aid_ids"})
        updated = self.request("PUT", "/expenses/" + expense["id"], json={**{
            k: v for k, v in expense.items() if k != "id"}, "amount_cents": 5_000})
        self.assertEqual(updated["amount_cents"], 5_000)
        approved = self.request("PUT", "/aids/" + aid["id"], json={
            "type": "dependence", "applied_on": aid["applied_on"], "status": "approved",
            "resolved_on": today.isoformat(), "expected_cents": 20_000, "description": ""})
        payment = self.request("POST", "/payments", json={
            "date": today.isoformat(), "amount_cents": 1_000, "expense_id": expense["id"], "aid_id": approved["id"]})
        self.assertEqual(set(payment), {"id", "date", "amount_cents", "expense_id", "aid_id"})
        summary = self.request("GET", "/costs/summary")
        self.assertEqual(summary["by_aid"][0]["days_to_resolution"], 30)
        self.assertEqual(summary["by_aid"][0]["days_to_first_payment"], 30)

        response = self.client.post("/api/v1/expenses", json={
            "date": today.isoformat(), "category": "other", "amount_cents": "SECRET-TEXT-123",
            "description": "SECRET-TEXT-123", "status": "paid"})
        self.assertEqual(response.status_code, 422)
        self.assertIsInstance(response.json()["detail"], str)
        self.assertNotIn("SECRET-TEXT-123", response.text)

        other = self.enterContext(TestClient(create_app(self.path)))
        self.account(other, "DEMO-COSTB2")
        self.assertEqual(self.request("GET", "/expenses", client=other), [])
        self.assertEqual(self.request("GET", "/payments", client=other), [])
        self.request("PUT", "/expenses/" + expense["id"], 404, client=other, json={
            k: v for k, v in expense.items() if k != "id"} | {"aid_ids": []})
        self.request("DELETE", "/payments/" + payment["id"], 404, client=other)
        self.request("POST", "/payments", 404, client=other, json={
            "date": today.isoformat(), "amount_cents": 100, "expense_id": expense["id"], "aid_id": None})
        self.request("POST", "/expenses", 404, client=other, json={
            "date": today.isoformat(), "category": "other", "amount_cents": 100, "status": "paid",
            "aid_ids": [aid["id"]]})

        self.request("DELETE", "/expenses/" + expense["id"], 409)
        self.request("DELETE", "/payments/" + payment["id"], 204)
        self.request("DELETE", "/expenses/" + expense["id"], 204)
        self.request("DELETE", "/aids/" + aid["id"], 204)
        self.assertEqual(self.request("GET", "/expenses"), [])

        self.request("PUT", "/consents", json={"health": False, "weather": False, "research": False})
        self.request("GET", "/costs/summary", 403)
        self.request("GET", "/expenses", 403)

    def test_costs_persist_after_restart(self):
        today = date.fromisoformat(self.account(self.client, "DEMO-COSTC3"))
        self.request("POST", "/expenses", json={
            "date": today.isoformat(), "category": "medication", "amount_cents": 1_234, "status": "paid"})
        reopened = self.enterContext(TestClient(create_app(self.path)))
        self.request("POST", "/auth/login", client=reopened, json={"alias": "DEMO-COSTC3", "password": "sample only"})
        self.assertEqual(self.request("GET", "/costs/summary", client=reopened)["gross_cents"], 1_234)


if __name__ == "__main__":
    unittest.main()
