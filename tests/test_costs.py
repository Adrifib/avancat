"""Proves del mòdul Cost ocult.

* `CostCalculationTests` treballa sobre SQLite en memòria amb una taula
  `users` mínima: valida els càlculs amb dates de referència fixes.
* `CostIdempotencyTests` cobreix la clau d'idempotència de l'alta de
  cobraments i el seed de 200 dies, també sobre SQLite en fitxer reobert.
* `CostHttpTests` passa per l'app completa (registre, consentiment, demo) i
  comprova el contracte HTTP v1, l'aïllament i els errors. `create_app` i
  `TestClient` s'importen dins d'aquestes proves: els casos modulars es poden
  carregar i executar sense `backend.core` ni `backend.forecast`. Si aquests
  mòduls encara no són al checkout, les proves HTTP es marquen com a omeses
  (no aprovades); qualsevol altre error d'importació es propaga.
"""

import sqlite3
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

from fastapi import HTTPException

from backend import costs
from backend.costs import model


TODAY = date(2026, 6, 15)
IN_TRANSIT = {"backend.core", "backend.forecast"}


def days(offset):
    return (TODAY + timedelta(days=offset)).isoformat()


def open_db(path=":memory:"):
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY)")
    costs.schema(conn)
    conn.commit()
    return conn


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
        self.assertEqual(set(exported), {"expenses", "aids", "payments", "care_logs", "income_losses", "receipts",
                                         "income_documents"})
        target = next(e for e in exported["expenses"] if e["amount_cents"] == 30_000)
        model.create_payment(self.conn, self.user, {
            "date": days(0), "amount_cents": 10_000, "expense_id": target["id"], "aid_id": None},
            TODAY, idempotency_key="cascade-key")
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM cost_payment_keys").fetchone()[0], 1)
        self.conn.execute("DELETE FROM users WHERE id = ?", (self.user,))
        for table in ("cost_expenses", "cost_aids", "cost_payments", "cost_expense_aids", "cost_payment_keys",
                      "cost_care_logs", "cost_income_losses", "cost_receipts", "cost_income_docs"):
            self.assertEqual(self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)


class CostIdempotencyTests(unittest.TestCase):
    """Regressió: un reintent del mateix reemborsament no es descompta dues vegades.

    Al commit base, dues crides idèntiques a `create_payment` de 10.000 sobre la
    despesa de 30.000 deixaven el saldo en 30.000 en lloc de 40.000.
    """

    USER = "11111111-1111-4111-8111-111111111111"
    OTHER = "22222222-2222-4222-8222-222222222222"

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "costs.db"
        self.conn = self.reopen(first=True)

    def reopen(self, first=False):
        if not first:
            self.conn.commit()
            self.conn.close()
        conn = open_db(self.path)
        if first:
            conn.executemany("INSERT INTO users (id) VALUES (?)", [(self.USER,), (self.OTHER,)])
            costs.seed_demo(conn, self.USER, TODAY)
            conn.commit()
        self.conn = conn
        self.addCleanup(conn.close)
        return conn

    def physio(self, user=None):
        return next(e for e in model.list_expenses(self.conn, user or self.USER) if e["amount_cents"] == 30_000)

    def refund(self, key=None, amount=10_000, user=None, expense=None, when=0):
        expense = expense or self.physio(user)
        return model.create_payment(self.conn, user or self.USER, {
            "date": days(when), "amount_cents": amount, "expense_id": expense["id"], "aid_id": None},
            TODAY, idempotency_key=key)

    def balance(self, user=None):
        return costs.summarize(self.conn, user or self.USER, TODAY)["waiting"]["current_net_cents"]

    def refunds_of(self, expense_id, user=None):
        return [p for p in model.list_payments(self.conn, user or self.USER) if p["expense_id"] == expense_id]

    def assertStatus(self, status, function, *args, **kwargs):
        with self.assertRaises(HTTPException) as caught:
            function(*args, **kwargs)
        self.assertEqual(caught.exception.status_code, status)
        return caught.exception.detail

    def test_same_key_same_data_returns_original_and_survives_reopen(self):
        self.assertEqual(self.balance(), 50_000)
        first = self.refund("retry-1")
        self.assertEqual(set(first), {"id", "date", "amount_cents", "expense_id", "aid_id"})
        self.assertEqual(self.balance(), 40_000)
        again = self.refund("retry-1")
        self.assertEqual(again, first)
        self.assertEqual(len(self.refunds_of(first["expense_id"])), 1)
        self.assertEqual(self.balance(), 40_000)

        self.reopen()
        self.assertEqual(self.refund("retry-1"), first)
        self.assertEqual(len(self.refunds_of(first["expense_id"])), 1)
        self.assertEqual(self.balance(), 40_000)

        # Una clau diferent és un cobrament real legítim, encara que l'import sigui igual.
        second = self.refund("retry-2")
        self.assertNotEqual(second["id"], first["id"])
        self.assertEqual(len(self.refunds_of(first["expense_id"])), 2)
        self.assertEqual(self.balance(), 30_000)

    def test_canonical_request_ignores_case_and_extra_fields(self):
        first = self.refund("canon")
        again = model.create_payment(self.conn, self.USER, {
            "date": days(0), "amount_cents": 10_000, "expense_id": first["expense_id"].upper(),
            "aid_id": "", "ignored": "x"}, TODAY, idempotency_key="canon")
        self.assertEqual(again, first)
        self.assertEqual(self.balance(), 40_000)

    def test_same_key_with_other_valid_data_is_conflict(self):
        first = self.refund("conflict")
        self.assertStatus(409, self.refund, "conflict", amount=5_000)
        self.assertStatus(409, self.refund, "conflict", when=-1)
        other_bill = next(e for e in model.list_expenses(self.conn, self.USER) if e["amount_cents"] == 8_000)
        self.assertStatus(409, self.refund, "conflict", expense=other_bill)
        self.assertEqual(model.list_payments(self.conn, self.USER).count(first), 1)
        self.assertEqual(len([p for p in model.list_payments(self.conn, self.USER) if p["expense_id"]]), 1)
        self.assertEqual(self.balance(), 40_000)
        # Format invàlid sota una clau existent: 422, no 409.
        self.assertStatus(422, self.refund, "conflict", amount=0)

    def test_repeat_is_resolved_before_business_checks(self):
        full = self.refund("full", amount=30_000)
        self.assertEqual(self.balance(), 20_000)
        # Sense clau, un segon cobrament igual superaria l'import: 409 de negoci.
        self.assertStatus(409, self.refund, None, amount=30_000)
        # Amb la mateixa clau es retorna l'original sense tornar a validar el saldo.
        self.assertEqual(self.refund("full", amount=30_000), full)
        # Fins i tot després d'editar o eliminar el cobrament original.
        model.update_payment(self.conn, self.USER, full["id"], {
            "date": days(0), "amount_cents": 20_000, "expense_id": full["expense_id"], "aid_id": None}, TODAY)
        self.assertEqual(self.refund("full", amount=30_000), full)
        model.delete_payment(self.conn, self.USER, full["id"])
        self.assertEqual(self.refund("full", amount=30_000), full)
        self.assertEqual(self.refunds_of(full["expense_id"]), [])
        self.assertEqual(self.balance(), 50_000)

    def test_rejected_attempt_does_not_reserve_the_key(self):
        self.assertStatus(409, self.refund, "late", amount=30_001)
        self.assertStatus(422, self.refund, "late", when=1)  # cobrament futur
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM cost_payment_keys").fetchone()[0], 0)
        created = self.refund("late", amount=10_000)
        self.assertEqual(self.refund("late", amount=10_000), created)

    def test_keys_are_scoped_per_account_and_header_is_optional(self):
        mine = self.refund("shared-key")
        costs.seed_demo(self.conn, self.OTHER, TODAY)
        theirs = self.refund("shared-key", amount=2_500, user=self.OTHER)
        self.assertNotEqual(theirs["id"], mine["id"])
        self.assertEqual(self.balance(self.OTHER), 47_500)
        self.assertEqual(self.balance(), 40_000)
        # Sense clau: dues altes iguals són dos cobraments.
        self.refund(None, amount=1_000)
        self.refund(None, amount=1_000)
        self.assertEqual(self.balance(), 38_000)

    def test_invalid_keys_are_rejected_without_echo(self):
        for key in ("", "amb espai", "x" * 129, "clau-ñ", "tab\tkey", 123):
            detail = self.assertStatus(422, self.refund, key)
            if key != "":
                self.assertNotIn(str(key), detail)
        self.assertEqual(self.balance(), 50_000)
        accepted = self.refund("k" * 128)
        self.assertEqual(self.refund("k" * 128), accepted)
        self.assertEqual(self.balance(), 40_000)

    def test_legacy_database_gains_key_table(self):
        self.refund(None)
        self.conn.execute("DROP TABLE cost_payment_keys")  # base anterior a l'extensió
        self.reopen()
        self.assertEqual(self.balance(), 40_000)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM cost_payment_keys").fetchone()[0], 0)
        first = self.refund("after-upgrade")
        self.assertEqual(self.refund("after-upgrade"), first)
        self.assertEqual(self.balance(), 30_000)

    def test_demo_seed_disability_aid_starts_200_days_ago(self):
        costs.seed_demo(self.conn, self.USER, TODAY)  # segona execució: no-op
        self.reopen()
        costs.seed_demo(self.conn, self.USER, TODAY)
        aids = model.list_aids(self.conn, self.USER)
        expenses = model.list_expenses(self.conn, self.USER)
        self.assertEqual(len(aids), 3)
        self.assertEqual(len(expenses), 4)
        self.assertEqual(len(model.list_payments(self.conn, self.USER)), 1)
        disability = next(a for a in aids if a["type"] == "disability")
        self.assertEqual(disability["status"], "pending")
        self.assertIsNone(disability["resolved_on"])
        self.assertEqual(disability["applied_on"], days(-200))
        self.assertEqual(disability["assessed_on"], days(-60))
        self.assertEqual({a["type"]: a["applied_on"] for a in aids},
                         {"disability": days(-200), "dependence": days(-120), "benefit": days(-120)})
        self.assertEqual(sorted((e["status"], e["amount_cents"]) for e in expenses),
                         [("paid", 8_000), ("paid", 12_000), ("paid", 30_000), ("planned", 25_000)])

        start = costs.summarize(self.conn, self.USER, TODAY)
        self.assertEqual(start["gross_cents"], 50_000)
        self.assertEqual(start["waiting"], {"gross_cents": 50_000, "historical_net_cents": 50_000,
                                            "current_net_cents": 50_000})
        self.assertEqual(start["unallocated_aid_cents"], 15_000)
        row = next(r for r in start["by_aid"] if r["aid_id"] == disability["id"])
        self.assertEqual(row["elapsed_days"], 200)
        self.assertEqual(row["legal_days"], 180)
        self.assertEqual(row["overdue_days"], 20)
        self.assertEqual(row["gross_cents"], 50_000)
        dependence_row = next(r for r in start["by_aid"] if r["type"] == "dependence")
        self.assertEqual(dependence_row["overdue_days"], 30)
        self.assertEqual(start["income_loss"]["waiting_cents"], 60_000)
        self.assertEqual(start["care"]["waiting_minutes"], 1_050)
        self.assertEqual(start["care"]["waiting_value_cents"], 16_713)
        self.assertEqual(start["burden"]["waiting_cents"], 50_000 + 60_000 + 16_713)
        self.assertEqual(sum(r["gross_cents"] for r in start["by_aid"]), 92_000)

        self.refund("seed-check")
        before = costs.summarize(self.conn, self.USER, TODAY - timedelta(days=1))
        after = costs.summarize(self.conn, self.USER, TODAY)
        self.assertEqual(before["waiting"]["historical_net_cents"], 50_000)
        self.assertEqual(after["waiting"]["historical_net_cents"], 40_000)
        self.assertEqual(after["waiting"]["current_net_cents"], 40_000)
        self.assertEqual(after["net_cents"], 40_000)


class CostHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        try:
            from fastapi.testclient import TestClient
            from backend.app import create_app
        except ModuleNotFoundError as error:
            if error.name in IN_TRANSIT:
                raise unittest.SkipTest(f"{error.name} encara no és al checkout: proves HTTP pendents d'integració")
            raise
        cls.TestClient = staticmethod(TestClient)
        cls.create_app = staticmethod(create_app)

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "costs.db"
        self.client = self.enterContext(self.TestClient(self.create_app(self.path)))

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

    def test_receipt_care_and_income_routes(self):
        today = date.fromisoformat(self.account(self.client, "DEMO-TIQUET1"))
        expense = self.request("POST", "/expenses", json={
            "date": today.isoformat(), "category": "medication", "amount_cents": 1_250, "status": "paid",
            "title": "Farmàcia", "description": "Vitamina D"})
        self.assertEqual(expense["title"], "Farmàcia")
        self.request("GET", f"/expenses/{expense['id']}/receipt", 404)
        stored = self.request("PUT", f"/expenses/{expense['id']}/receipt", json={"data": PNG_1PX})
        self.assertTrue(stored["has_receipt"])
        response = self.client.get(f"/api/v1/expenses/{expense['id']}/receipt")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "image/png")
        self.assertIn("no-store", response.headers["cache-control"])
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")
        self.assertEqual(response.headers["content-security-policy"], "sandbox")
        self.request("PUT", f"/expenses/{expense['id']}/receipt", 422, json={"data": "aGVsbG8="})
        self.request("DELETE", f"/expenses/{expense['id']}/receipt", 204)
        log = self.request("POST", "/care-logs", json={"date": today.isoformat(), "minutes": 45, "task": "accompany"})
        self.assertEqual(self.request("GET", "/care-logs")[0]["id"], log["id"])
        loss = self.request("POST", "/income-losses", json={
            "date": today.isoformat(), "amount_cents": 9_000, "reason": "reduced_hours", "person": "carer"})
        self.assertFalse(loss["has_document"])
        self.assertTrue(self.request("PUT", f"/income-losses/{loss['id']}/document", json={"data": PNG_1PX})["has_document"])
        self.assertEqual(self.client.get(f"/api/v1/income-losses/{loss['id']}/document").headers["content-type"], "image/png")
        self.request("DELETE", f"/income-losses/{loss['id']}/document", 204)
        summary = self.request("GET", "/costs/summary")
        self.assertEqual(summary["care"]["total_minutes"], 45)
        self.assertEqual(summary["income_loss"]["total_cents"], 9_000)
        self.request("DELETE", "/income-losses/" + loss["id"], 204)
        self.request("DELETE", "/care-logs/" + log["id"], 204)

    def test_crud_isolation_and_errors(self):
        today = date.fromisoformat(self.account(self.client, "DEMO-COSTA1"))
        aid = self.request("POST", "/aids", json={
            "type": "dependence", "applied_on": (today - timedelta(days=30)).isoformat(),
            "status": "pending", "resolved_on": None, "expected_cents": 20_000, "description": "Prova"})
        expense = self.request("POST", "/expenses", json={
            "date": (today - timedelta(days=3)).isoformat(), "category": "transport", "amount_cents": 4_250,
            "description": "Taxi", "status": "paid", "aid_ids": [aid["id"]]})
        self.assertEqual(expense["aid_ids"], [aid["id"]])
        self.assertEqual(set(expense), {"id", "date", "category", "amount_cents", "title", "description", "status",
                                        "aid_ids", "has_receipt", "receipt_kind"})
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

        other = self.enterContext(self.TestClient(self.create_app(self.path)))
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

    def test_payment_idempotency_key_header(self):
        session = self.request("POST", "/auth/demo")
        today = session["today"]
        expense = next(row for row in self.request("GET", "/expenses") if row["amount_cents"] == 30_000)
        body = {"expense_id": expense["id"], "aid_id": None, "date": today, "amount_cents": 10_000}
        first = self.request("POST", "/payments", json=body, headers={"Idempotency-Key": "http-retry"})
        again = self.request("POST", "/payments", json=body, headers={"Idempotency-Key": "http-retry"})
        self.assertEqual(again, first)
        self.assertEqual(self.request("GET", "/costs/summary")["waiting"]["current_net_cents"], 40_000)
        self.request("POST", "/payments", 409, json=body | {"amount_cents": 5_000},
                     headers={"Idempotency-Key": "http-retry"})
        self.request("POST", "/payments", 422, json=body, headers={"Idempotency-Key": "amb espai"})
        self.request("POST", "/payments", 422, json=body, headers={"Idempotency-Key": "x" * 129})
        self.assertEqual(self.request("GET", "/costs/summary")["waiting"]["current_net_cents"], 40_000)
        self.request("POST", "/payments", json=body, headers={"Idempotency-Key": "http-retry-2"})
        self.assertEqual(self.request("GET", "/costs/summary")["waiting"]["current_net_cents"], 30_000)
        self.request("POST", "/payments", json=body | {"amount_cents": 1_000})  # sense capçalera
        self.assertEqual(self.request("GET", "/costs/summary")["waiting"]["current_net_cents"], 29_000)

        reopened = self.enterContext(self.TestClient(self.create_app(self.path)))
        reopened.cookies.update(self.client.cookies)
        self.assertEqual(self.request("POST", "/payments", client=reopened, json=body,
                                      headers={"Idempotency-Key": "http-retry"}), first)
        self.assertEqual(self.request("GET", "/costs/summary", client=reopened)["waiting"]["current_net_cents"],
                         29_000)

    def test_costs_persist_after_restart(self):
        today = date.fromisoformat(self.account(self.client, "DEMO-COSTC3"))
        self.request("POST", "/expenses", json={
            "date": today.isoformat(), "category": "medication", "amount_cents": 1_234, "status": "paid"})
        reopened = self.enterContext(self.TestClient(self.create_app(self.path)))
        self.request("POST", "/auth/login", client=reopened, json={"alias": "DEMO-COSTC3", "password": "sample only"})
        self.assertEqual(self.request("GET", "/costs/summary", client=reopened)["gross_cents"], 1_234)


if __name__ == "__main__":
    unittest.main()


PNG_1PX = ("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


class CostBurdenTests(unittest.TestCase):
    """Nom, descripció i tiquet de les despeses; fites del tràmit; cures i ingressos perduts."""

    USER = "33333333-3333-4333-8333-333333333333"
    OTHER = "44444444-4444-4444-8444-444444444444"

    def setUp(self):
        self.conn = open_db()
        self.conn.executemany("INSERT INTO users (id) VALUES (?)", [(self.USER,), (self.OTHER,)])
        self.addCleanup(self.conn.close)
        from backend.costs import burden
        self.burden = burden

    def aid(self, **extra):
        body = {"type": "dependence", "applied_on": days(-150), "status": "pending", "resolved_on": None}
        body.update(extra)
        return model.create_aid(self.conn, self.USER, body, TODAY)

    def test_expense_title_description_and_receipt(self):
        expense = model.create_expense(self.conn, self.USER, {
            "date": days(-1), "category": "therapy", "amount_cents": 4_500, "status": "paid",
            "title": "  Psicòloga  ", "description": "Sessió quinzenal"}, TODAY)
        self.assertEqual(expense["title"], "Psicòloga")
        self.assertEqual(expense["description"], "Sessió quinzenal")
        self.assertFalse(expense["has_receipt"])
        with self.assertRaises(HTTPException):
            model.create_expense(self.conn, self.USER, {
                "date": days(-1), "category": "therapy", "amount_cents": 1, "title": "x" * 81}, TODAY)
        stored = self.burden.put_receipt(self.conn, self.USER, expense["id"], {"data": "data:image/png;base64," + PNG_1PX})
        self.assertTrue(stored["has_receipt"])
        self.assertTrue(model.list_expenses(self.conn, self.USER)[0]["has_receipt"])
        mime, data = self.burden.get_receipt(self.conn, self.USER, expense["id"])
        self.assertEqual(mime, "image/png")
        self.assertTrue(data.startswith(b"\x89PNG"))
        # Un altre compte no hi té accés.
        with self.assertRaises(HTTPException) as caught:
            self.burden.get_receipt(self.conn, self.OTHER, expense["id"])
        self.assertEqual(caught.exception.status_code, 404)
        # Només imatges reals (els bytes manen, no el que diu el client).
        import base64
        for bad in ("no-base64!!", base64.b64encode(b"<svg></svg>").decode(), base64.b64encode(b"<html>").decode()):
            with self.assertRaises(HTTPException):
                self.burden.put_receipt(self.conn, self.USER, expense["id"], {"data": bad})
        self.assertEqual(len(model.export_data(self.conn, self.USER)["receipts"]), 1)
        self.burden.delete_receipt(self.conn, self.USER, expense["id"])
        self.assertFalse(model.get_expense(self.conn, self.USER, expense["id"])["has_receipt"])
        # Esborrar la despesa esborra el tiquet en cascada.
        self.burden.put_receipt(self.conn, self.USER, expense["id"], {"data": PNG_1PX})
        model.delete_expense(self.conn, self.USER, expense["id"])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM cost_receipts").fetchone()[0], 0)

    def test_income_loss_proof_document(self):
        import base64
        loss = self.burden.create_income_loss(self.conn, self.USER, {
            "date": days(-3), "amount_cents": 25_000, "reason": "sick_leave"}, TODAY)
        self.assertFalse(loss["has_document"])
        pdf = base64.b64encode(b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF").decode()
        stored = self.burden.put_income_doc(self.conn, self.USER, loss["id"], {"data": pdf})
        self.assertTrue(stored["has_document"])
        self.assertTrue(self.burden.list_income_losses(self.conn, self.USER)[0]["has_document"])
        self.assertEqual(self.burden.get_income_doc(self.conn, self.USER, loss["id"])[0], "application/pdf")
        with self.assertRaises(HTTPException):
            self.burden.get_income_doc(self.conn, self.OTHER, loss["id"])
        with self.assertRaises(HTTPException):
            self.burden.put_income_doc(self.conn, self.USER, loss["id"], {"data": base64.b64encode(b"MZ binari").decode()})
        # Substituir per una foto i després esborrar l'ingrés: el justificant marxa en cascada.
        self.burden.put_income_doc(self.conn, self.USER, loss["id"], {"data": PNG_1PX})
        self.assertEqual(self.burden.get_income_doc(self.conn, self.USER, loss["id"])[0], "image/png")
        self.assertEqual(len(model.export_data(self.conn, self.USER)["income_documents"]), 1)
        self.burden.delete_income_loss(self.conn, self.USER, loss["id"])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM cost_income_docs").fetchone()[0], 0)

    def test_old_receipts_table_accepts_pdf_after_upgrade(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY)")
        costs.schema(conn)
        conn.execute("DROP TABLE cost_receipts")
        conn.execute(model.SCHEMA[[i for i, sql in enumerate(model.SCHEMA) if "cost_receipts (" in sql][0]]
                     .replace(",'application/pdf'", ""))
        conn.execute("INSERT INTO users (id) VALUES (?)", (self.USER,))
        expense = model.create_expense(conn, self.USER, {
            "date": days(-1), "category": "other", "amount_cents": 100}, TODAY)
        self.burden.put_receipt(conn, self.USER, expense["id"], {"data": PNG_1PX})
        costs.schema(conn)
        import base64
        self.burden.put_receipt(conn, self.USER, expense["id"], {"data": base64.b64encode(b"%PDF-1.7 x").decode()})
        self.assertEqual(self.burden.get_receipt(conn, self.USER, expense["id"])[0], "application/pdf")
        conn.close()

    def test_aid_milestones(self):
        aid = self.aid(assessed_on=days(-100))
        self.assertEqual(aid["assessed_on"], days(-100))
        self.assertIsNone(aid["pia_on"])
        approved = model.update_aid(self.conn, self.USER, aid["id"], {
            "type": "dependence", "applied_on": days(-150), "status": "approved", "resolved_on": days(-40),
            "assessed_on": days(-100), "pia_on": days(-10), "outcome": "Grau II"}, TODAY)
        self.assertEqual((approved["pia_on"], approved["outcome"]), (days(-10), "Grau II"))
        for wrong in ({"assessed_on": days(-200)}, {"assessed_on": days(1)},
                      {"pia_on": days(-10)},  # pendent: encara sense grau
                      {"type": "disability", "status": "approved", "resolved_on": days(-40), "pia_on": days(-5)}):
            with self.assertRaises(HTTPException):
                self.aid(**wrong)
        summary = costs.summarize(self.conn, self.USER, TODAY)
        row = summary["by_aid"][0]
        self.assertEqual((row["legal_days"], row["overdue_days"]), (90, 20))

    def test_care_and_income_in_waits(self):
        self.aid()  # espera des de fa 150 dies, encara oberta
        self.burden.create_care_log(self.conn, self.USER, {
            "date": days(-5), "minutes": 90, "carer": "Mare", "task": "home"}, TODAY)
        self.burden.create_care_log(self.conn, self.USER, {
            "date": days(-400), "minutes": 30, "task": "personal"}, TODAY)  # fora de l'espera
        self.burden.create_income_loss(self.conn, self.USER, {
            "date": days(-20), "amount_cents": 30_000, "reason": "sick_leave"}, TODAY)
        for wrong in ({"date": days(1), "minutes": 10}, {"date": days(-1), "minutes": 0},
                      {"date": days(-1), "minutes": 1441}, {"date": days(-1), "minutes": 10, "task": "x"}):
            with self.assertRaises(HTTPException):
                self.burden.create_care_log(self.conn, self.USER, wrong, TODAY)
        with self.assertRaises(HTTPException):
            self.burden.create_income_loss(self.conn, self.USER, {
                "date": days(-1), "amount_cents": 100, "reason": "sick_leave", "person": "veí"}, TODAY)
        summary = costs.summarize(self.conn, self.USER, TODAY)
        self.assertEqual(summary["care"]["total_minutes"], 120)
        self.assertEqual(summary["care"]["waiting_minutes"], 90)
        self.assertEqual(summary["care"]["waiting_value_cents"], 1_433)
        self.assertEqual(summary["income_loss"], {"total_cents": 30_000, "waiting_cents": 30_000,
                                                  "by_reason": {"sick_leave": 30_000}})
        self.assertEqual(summary["burden"]["waiting_cents"], 30_000 + 1_433)
        self.assertEqual(summary["by_aid"][0]["care_minutes"], 90)
        # Un altre compte no veu ni pot tocar aquests registres.
        log = self.burden.list_care_logs(self.conn, self.USER)[0]
        with self.assertRaises(HTTPException):
            self.burden.delete_care_log(self.conn, self.OTHER, log["id"])
        self.assertEqual(costs.summarize(self.conn, self.OTHER, TODAY)["care"]["total_minutes"], 0)
        exported = model.export_data(self.conn, self.USER)
        self.assertEqual((len(exported["care_logs"]), len(exported["income_losses"])), (2, 1))

    def test_old_database_gets_new_columns(self):
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY)")
        for statement in model.SCHEMA:
            conn.execute(statement)
        costs.schema(conn)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(cost_aids)")}
        self.assertTrue({"assessed_on", "pia_on", "outcome"} <= columns)
        costs.schema(conn)  # idempotent
        conn.close()
