import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app


class AcceptanceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "dema.db"
        self.client = self.enterContext(TestClient(create_app(self.path)))
        self.today = self.register(self.client, "DEMO-TEST01")["today"]

    def request(self, method, path, status=200, client=None, **options):
        response = (client or self.client).request(method, "/api/v1" + path, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def register(self, client, alias):
        return self.request("POST", "/auth/register", client=client, json={
            "alias": alias, "password": "sample only", "name": "Prova",
        })

    def consent(self, client=None, health=True):
        return self.request("PUT", "/consents", client=client, json={
            "health": health, "weather": False, "research": False,
        })

    def test_isolated_accounts_persist_and_health_revocation_blocks_updates(self):
        self.request("GET", "/daily", 403)
        self.consent()
        path = "/daily/" + self.today
        record = {"values": {"fatigue": 0, "sleep_quality": 2, "activity": 1, "stress": 0, "pain": None},
                  "usual": False, "worsening": False}
        self.request("PUT", path, json=record)
        self.request("PUT", path, json=record)
        new_client = self.enterContext(TestClient(create_app(self.path)))
        self.request("POST", "/auth/login", client=new_client, json={
            "alias": "DEMO-TEST01", "password": "sample only",
        })
        journal = self.request("GET", "/daily", client=new_client)
        self.assertEqual(len(journal["entries"]), 1)
        self.assertEqual(journal["entries"][0]["values"]["fatigue"], 0)
        self.assertIsNone(journal["entries"][0]["values"].get("pain"))
        self.assertEqual(journal["streak"], {"current": 1, "best": 1})
        second = self.enterContext(TestClient(create_app(self.path)))
        self.register(second, "DEMO-TEST02")
        self.consent(second)
        self.assertEqual(self.request("GET", "/daily", client=second)["entries"], [])
        self.consent(health=False)
        self.request("PUT", path, 403, json=record)
        self.assertNotIn("sample only", str(self.request("GET", "/export")))
        self.request("DELETE", "/auth/account", 204)
        self.request("GET", "/auth/session", 401)

    def test_demo_costs_and_adaptive_history(self):
        self.request("POST", "/auth/demo")
        cost = self.request("GET", "/costs/summary")
        self.assertEqual(cost["net_cents"], 50_000)
        self.assertEqual(cost["waiting"]["gross_cents"], 50_000)
        expense = next(row for row in self.request("GET", "/expenses") if row["amount_cents"] == 30_000)
        self.request("POST", "/payments", json={
            "expense_id": expense["id"], "aid_id": None, "date": self.today, "amount_cents": 10_000,
        })
        self.assertEqual(self.request("GET", "/costs/summary")["net_cents"], 40_000)
        forecast = self.request("GET", "/predictions")
        self.assertEqual(forecast["current"]["weather"]["source"], "synthetic")
        self.assertIsNotNone(forecast["current"]["score"])
        self.assertGreaterEqual(len(self.request("GET", "/daily")["entries"]), 14)
        pending = forecast["pending"][-1]
        self.request("PUT", "/outcomes/" + pending["id"], json={"worsening": True})
        updated = self.request("GET", "/predictions")
        self.assertEqual(updated["model"]["label_count"], forecast["model"]["label_count"] + 1)
        self.assertNotEqual(updated["model"]["revision"], forecast["model"]["revision"])
        self.request("PUT", "/outcomes/" + pending["id"], json={"worsening": True})
        self.assertEqual(self.request("GET", "/predictions")["model"], updated["model"])
