import hashlib
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

from fastapi.testclient import TestClient

from backend.app import create_app


class CoreTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "dema.db"
        self.client = self.open_client()

    def open_client(self, **options):
        return self.enterContext(TestClient(create_app(self.path), **options))

    def call(self, method, path, status=200, client=None, **kwargs):
        result = (client or self.client).request(method, "/api/v1" + path, **kwargs)
        self.assertEqual(result.status_code, status, result.text)
        self.assertEqual(result.headers["Cache-Control"], "no-store")
        return result

    def register(self, alias="DEMO-TEST01", **kwargs):
        return self.call("POST", "/auth/register", json={
            "alias": alias, "password": "contrasenya fictícia", "name": "Prova",
        }, **kwargs)

    def consent(self, health=True, weather=False, research=False, **kwargs):
        return self.call("PUT", "/consents", json={
            "health": health, "weather": weather, "research": research,
        }, **kwargs).json()

    def test_password_salts_session_restart_and_logout(self):
        registration = self.register()
        cookie = registration.headers["Set-Cookie"]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=lax", cookie)
        self.assertIn("Max-Age=", cookie)
        user = registration.json()["user"]
        self.assertEqual(UUID(user["id"]).version, 4)
        token = self.client.cookies["dema_session"]
        second = self.open_client()
        self.register("DEMO-TEST02", client=second)

        conn = sqlite3.connect(self.path)
        self.addCleanup(conn.close)
        secrets = conn.execute("SELECT password_hash, password_salt FROM users ORDER BY alias").fetchall()
        self.assertNotEqual(secrets[0][0], secrets[1][0])
        self.assertNotEqual(secrets[0][1], secrets[1][1])
        stored = conn.execute("SELECT token_hash FROM sessions WHERE user_id = ?", (user["id"],)).fetchone()[0]
        self.assertEqual(stored, hashlib.sha256(token.encode("ascii")).digest())

        reopened = self.open_client()
        reopened.cookies.set("dema_session", token)
        self.assertEqual(self.call("GET", "/auth/session", client=reopened).json()["user"], user)
        self.call("POST", "/auth/logout", status=204, client=reopened)
        self.call("GET", "/auth/session", status=401)
        self.call("POST", "/auth/login", status=401, json={"alias": user["alias"], "password": "incorrecta"})
        self.call("POST", "/auth/login", json={"alias": user["alias"], "password": "contrasenya fictícia"})
        with conn:
            conn.execute("UPDATE sessions SET expires_at = '2000-01-01T00:00:00+00:00' WHERE user_id = ?", (user["id"],))
        self.call("GET", "/auth/session", status=401)

    def test_origin_validation_secure_cookies_and_safe_errors(self):
        vite = self.open_client(base_url="http://localhost:5173")
        self.register(client=vite, headers={"Origin": "http://localhost:5173"})
        self.call("POST", "/auth/logout", status=403, client=vite, headers={"Origin": "http://localhost:5174"})
        self.call("POST", "/auth/logout", status=403, client=vite, headers={"Origin": "null"})
        self.call("POST", "/auth/logout", status=403, client=vite, headers={"Sec-Fetch-Site": "cross-site"})
        self.call("GET", "/auth/session", client=vite)

        https = self.open_client(base_url="https://dema.example")
        secure = self.register("DEMO-TEST02", client=https, headers={"Origin": "https://dema.example:443"})
        self.assertIn("; Secure", secure.headers["Set-Cookie"])
        self.call("GET", "/auth/session", client=https)

        with patch.dict(os.environ, {"DEMA_ALLOWED_ORIGINS": "https://public.example", "DEMA_SECURE_COOKIES": "1"}):
            proxy = self.open_client(base_url="http://internal.example:8000")
        allowed = self.register("DEMO-TEST03", client=proxy, headers={"Origin": "https://public.example"})
        self.assertIn("; Secure", allowed.headers["Set-Cookie"])
        self.register("DEMO-TEST04", status=403, client=proxy, headers={"Origin": "https://public.example.invalid"})

        marker = "DADA-PRIVADA-012"
        response = self.call("POST", "/auth/register", status=422, json={
            "alias": marker, "password": "contrasenya de prova", "name": "Nom privat",
        })
        self.assertEqual(response.json(), {"detail": "Revisa els camps i torna-ho a provar."})
        self.assertNotIn(marker, response.text)

    def test_consent_profile_and_own_export_after_revocation(self):
        registration = self.register().json()
        self.assertEqual(registration["consents"]["health"], False)
        self.assertEqual(registration["consents"]["weather"], False)
        self.assertEqual(registration["consents"]["research"], False)
        self.call("GET", "/daily", status=403)
        self.call("GET", "/catalog")
        profile = {
            "complete": True, "disease": "ms", "timezone": "Pacific/Kiritimati", "diagnosis": "rrms", "favorites": ["pain"],
            "baseline": {"pain": 0}, "location": {"mode": "gps", "latitude": 41.3887, "longitude": 2.1589},
        }
        self.consent(research=True)
        self.call("PUT", "/profile", status=403, json=profile)
        self.call("PUT", "/profile", status=422, json={**profile, "timezone": "Zona/Inexistent"})
        self.consent()
        self.call("PUT", "/profile", status=403, json=profile)
        self.consent(weather=True)
        session = self.call("PUT", "/profile", json=profile).json()
        self.assertEqual(session["profile"]["location"], {"mode": "gps", "latitude": 41.4, "longitude": 2.2})
        self.assertEqual(session["profile"]["baseline"], {"pain": 0})

        session = self.consent()
        self.assertIsNone(session["profile"]["location"])
        self.consent(health=False, research=True)
        session = self.call("GET", "/auth/session").json()
        self.assertEqual(session["profile"], {"complete": False, "timezone": "Pacific/Kiritimati"})
        for route in ("/daily", "/episodes", "/weather", "/predictions", "/costs/summary"):
            self.call("GET", route, status=403)
        archived = self.call("GET", "/export")
        self.assertIn("attachment", archived.headers["Content-Disposition"])
        self.assertEqual(archived.json()["profile"]["diagnosis"], "rrms")
        self.assertIsNone(archived.json()["profile"]["location"])
        for secret in ("contrasenya", "password_hash", "password_salt", "token_hash", self.client.cookies["dema_session"]):
            self.assertNotIn(secret, archived.text)

    def test_journal_upsert_local_dates_missing_data_weather_and_streak(self):
        today = date.fromisoformat(self.register().json()["today"])
        self.consent()
        yesterday = today - timedelta(days=1)
        weather = {
            "source": "synthetic", "provider": "Prova", "issued_at": "2026-01-01T09:00:00+00:00",
            "valid_from": "2026-01-01T09:00:00+00:00", "valid_to": "2026-01-02T09:00:00+00:00",
            "temperature_c": 0, "humidity_pct": 50, "pressure_hpa": 1013,
            "temperature_change_c": -2, "temperature_range_c": 7,
        }
        with patch("backend.forecast.day_weather", return_value=weather) as adapter:
            incomplete = self.call("PUT", f"/daily/{today}", json={"values": {"fatigue": 0, "pain": None}}).json()
            self.assertEqual(incomplete["values"], {"fatigue": 0, "pain": None})
            self.assertFalse(incomplete["complete"])
            self.assertIsNone(incomplete["worsening"])
            self.assertIsNone(incomplete["weather"])
            self.consent(weather=True)
            self.call("PUT", f"/daily/{yesterday}", json={"usual": False, "worsening": False})
            adapter.assert_not_called()
            complete = self.call("PUT", f"/daily/{today}", json={
                "values": {"fatigue": 0, "sleep_quality": 0, "activity": 0, "stress": 0},
            }).json()
            adapter.assert_called_once()
            self.assertEqual(complete["created_at"], incomplete["created_at"])
            self.assertGreaterEqual(complete["updated_at"], complete["created_at"])
            self.assertEqual(complete["weather"], weather)
            self.assertTrue(complete["complete"])
            adapter.return_value = None
            offline = self.call("PUT", f"/daily/{today}", json={"usual": True}).json()
            self.assertEqual(offline["weather"], weather)

        self.call("PUT", f"/daily/{today}", status=422, json={"values": {"infection": 2}})
        self.call("PUT", f"/daily/{today + timedelta(days=1)}", status=422, json={"usual": True})
        journal = self.call("GET", "/daily").json()
        self.assertEqual(journal["streak"], {"current": 2, "best": 2})
        self.assertEqual([entry["date"] for entry in journal["entries"]], [str(today), str(yesterday)])
        self.assertIs(journal["entries"][1]["worsening"], False)
        self.call("DELETE", f"/daily/{today}", status=204)
        self.assertEqual(self.call("GET", "/daily").json()["streak"], {"current": 1, "best": 1})

    def test_episode_owner_checks_and_cascading_account_deletion(self):
        registration = self.register().json()
        self.consent()
        self.call("PUT", "/daily/" + registration["today"], json={"usual": True})
        entry = {
            "start_at": "2026-10-25T02:00:00+02:00", "end_at": "2026-10-25T02:00:00+01:00",
            "symptoms": ["pain"], "intensity": 2, "impact": 0,
            "classification": "self_reported", "infection": False, "notes": "Nota fictícia",
        }
        episode = self.call("POST", "/episodes", json=entry).json()
        self.assertEqual(episode["start_at"], "2026-10-25T00:00:00+00:00")
        self.assertEqual(episode["end_at"], "2026-10-25T01:00:00+00:00")
        self.call("POST", "/episodes", status=422, json={**entry, "start_at": "2026-10-25T02:00:00"})
        path = "/episodes/" + episode["id"]
        other = self.open_client()
        self.register("DEMO-TEST02", client=other)
        self.consent(client=other)
        self.assertEqual(self.call("GET", "/episodes", client=other).json(), [])
        self.call("PUT", path, status=404, client=other, json=entry)
        self.call("DELETE", path, status=404, client=other)
        self.assertEqual(self.call("GET", "/daily", client=other).json()["entries"], [])
        self.assertEqual(self.call("PUT", path, json={**entry, "end_at": None}).json()["end_at"], None)
        self.assertEqual(self.call("GET", "/export").json()["episodes"][0]["id"], episode["id"])
        self.call("DELETE", path, status=204)
        self.assertEqual(self.call("GET", "/episodes").json(), [])
        self.call("POST", "/episodes", json=entry)
        alternate_session = self.open_client()
        self.call("POST", "/auth/login", client=alternate_session, json={
            "alias": registration["user"]["alias"], "password": "contrasenya fictícia",
        })
        self.call("DELETE", "/auth/account", status=204)
        self.call("GET", "/auth/session", status=401, client=alternate_session)
        self.call("GET", "/auth/session", client=other)
        conn = sqlite3.connect(self.path)
        self.addCleanup(conn.close)
        for table in ("daily_entries", "episodes", "sessions"):
            row = conn.execute(f"SELECT count(*) FROM {table} WHERE user_id = ?", (registration["user"]["id"],))
            self.assertEqual(row.fetchone()[0], 0)

    def test_demo_accounts_have_separate_histories_and_closed_windows(self):
        accounts = []
        for client in (self.client, self.open_client()):
            session = self.call("POST", "/auth/demo", client=client).json()
            accounts.append(session["user"]["id"])
            self.assertTrue(session["user"]["demo"])
            self.assertGreaterEqual(len(self.call("GET", "/daily", client=client).json()["entries"]), 14)
            forecast = self.call("GET", "/predictions", client=client).json()
            self.assertIsNotNone(forecast["current"]["score"])
            self.assertEqual(forecast["current"]["weather"]["source"], "synthetic")
            self.assertEqual(forecast["model"]["label_count"], 0)
            self.assertTrue(any(datetime.fromisoformat(window["end_at"]) <= datetime.now(UTC)
                                for window in forecast["pending"]))
        self.assertNotEqual(accounts[0], accounts[1])
        first = self.call("GET", "/auth/session").json()
        self.assertEqual(first["user"]["id"], accounts[0])


    def test_revoking_weather_drops_cached_coordinates(self):
        self.register()
        self.consent(weather=True)
        with closing(sqlite3.connect(self.path)) as conn:
            with conn:
                user_id = conn.execute("SELECT id FROM users").fetchone()[0]
                conn.execute(
                    "INSERT INTO forecast_weather_cache (user_id, latitude, longitude, fetched_at, payload) "
                    "VALUES (?, 41.4, 2.2, ?, '{}')", (user_id, datetime.now(UTC).isoformat()),
                )
        self.consent(weather=False)
        with closing(sqlite3.connect(self.path)) as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM forecast_weather_cache").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
