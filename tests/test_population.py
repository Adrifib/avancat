"""Població fictícia de demostració (backend/population.py): volum, coherència entre xats, diaris, informes i fòrum."""
import json
import os
import re
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from backend import population
from backend.app import create_app

try:
    from tests.test_community import Base
except ImportError:  # unittest discover -s tests
    from test_community import Base


class PopulationTests(Base):
    def setUp(self):
        super().setUp()
        with self.db() as conn, conn:
            self.assertTrue(population.seed(conn))

    def rows(self, sql, *params):
        with self.db() as conn:
            return conn.execute(sql, params).fetchall()

    def test_volume_roles_and_idempotence(self):
        roles = self.rows("""
            SELECT r.role, r.verification, r.fictitious, COUNT(*) FROM users u JOIN account_roles r ON r.user_id = u.id
            WHERE u.alias GLOB 'DEMO-PAC[0-9][0-9]' OR u.alias GLOB 'DEMO-DOC[0-9][0-9]' GROUP BY 1, 2, 3
        """)
        self.assertEqual({tuple(row) for row in roles}, {("patient", None, 1, 30), ("professional", "verified", 1, 10)})
        with self.db() as conn, conn:
            self.assertFalse(population.seed(conn))
        self.assertEqual(self.rows("SELECT COUNT(*) FROM users WHERE alias GLOB 'DEMO-PAC*' OR alias GLOB 'DEMO-DOC*'")[0][0], 40)
        # Cap correu, DNI ni nom real en les dades públiques.
        for (username,) in self.rows("SELECT username FROM public_profiles"):
            self.assertNotRegex(username, r"@|\d{8}[A-Z]")

    def test_every_patient_has_diary_predictions_reports_and_forum_posts(self):
        for name, *_ in population.PATIENTS:
            (user_id,) = self.rows("SELECT user_id FROM public_profiles WHERE username = ?", name)[0]
            days = self.rows("SELECT COUNT(*) FROM daily_entries WHERE user_id = ?", user_id)[0][0]
            self.assertGreater(days, 20, name)
            self.assertTrue(self.rows("SELECT 1 FROM forecast_predictions WHERE user_id = ?", user_id), name)
            self.assertTrue(self.rows("SELECT 1 FROM reports WHERE user_id = ? AND kind = 'weekly'", user_id), name)
            self.assertTrue(self.rows("SELECT 1 FROM forum_posts WHERE author_id = ?", user_id), name)
        # Un informe de crisi per cada brot declarat, i cap més.
        relapses = self.rows("SELECT user_id, id FROM episodes WHERE reported_type = 'relapse' AND user_id IN "
                             "(SELECT id FROM users WHERE alias GLOB 'DEMO-PAC*')")
        crises = self.rows("SELECT user_id, episode_id FROM reports WHERE kind = 'crisis' AND user_id IN "
                           "(SELECT id FROM users WHERE alias GLOB 'DEMO-PAC*')")
        self.assertEqual({tuple(row) for row in relapses}, {tuple(row) for row in crises})
        self.assertGreaterEqual(len(relapses), 8)

    def test_weekly_reports_follow_the_diary(self):
        rows = self.rows("""
            SELECT r.user_id, r.period_start, r.period_end, r.data FROM reports r
            JOIN users u ON u.id = r.user_id WHERE u.alias GLOB 'DEMO-PAC*' AND r.kind = 'weekly'
        """)
        for user_id, start, end, data in rows:
            values = [json.loads(row[0])["fatigue"] for row in self.rows(
                "SELECT values_json FROM daily_entries WHERE user_id = ? AND date BETWEEN ? AND ?", user_id, start, end)]
            fatigue = next(item for item in json.loads(data)["rows"] if item["id"] == "fatigue")
            if values:
                self.assertAlmostEqual(fatigue["mean"], sum(values) / len(values), places=1)

    def test_chats_are_consistent_on_both_sides_and_in_time(self):
        now = datetime.now(UTC)
        relations = self.rows("""
            SELECT c.*, u.alias FROM care_relations c JOIN users u ON u.id = c.patient_id WHERE u.alias GLOB 'DEMO-PAC*'
        """)
        self.assertGreaterEqual(len(relations), 40)
        for relation in relations:
            messages = self.rows("SELECT * FROM care_messages WHERE relation_id = ? ORDER BY created_at", relation["id"])
            if relation["status"] != "active":
                self.assertEqual(messages, [])
                continue
            self.assertTrue(messages)
            for message in messages:
                self.assertIn(message["sender_id"], (relation["patient_id"], relation["professional_id"]))
                self.assertGreaterEqual(message["created_at"], relation["accepted_at"])
                self.assertLessEqual(datetime.fromisoformat(message["created_at"]), now)
                if message["read_at"]:
                    self.assertGreater(message["read_at"], message["created_at"])
            crisis_talk = [m for m in messages if "possible brot" in m["body"]]
            if crisis_talk:
                episode = self.rows("""
                    SELECT start_at, crisis_signs FROM episodes WHERE user_id = ? AND reported_type = 'relapse'
                """, relation["patient_id"])
                self.assertEqual(len(episode), 1)
                self.assertGreater(crisis_talk[0]["created_at"], datetime.fromisoformat(episode[0][0]).astimezone(UTC).isoformat())
                for sign in json.loads(episode[0][1]):
                    self.assertIn(population.SIGN_TEXT[sign], crisis_talk[0]["body"])
            for message in messages:
                match = re.search(r"(\d+) dies registrats i fatiga mitjana (\d),(\d)", message["body"])
                if match:
                    report = self.rows("""
                        SELECT data FROM reports WHERE user_id = ? AND kind = 'weekly' AND period_end < ?
                        ORDER BY period_end DESC LIMIT 1
                    """, relation["patient_id"], message["created_at"][:10])
                    data = json.loads(report[0][0])
                    fatigue = next(item for item in data["rows"] if item["id"] == "fatigue")
                    self.assertAlmostEqual(fatigue["mean"], float(f"{match[2]}.{match[3]}"), places=1)

    def test_forum_replies_after_parents_and_professional_channel(self):
        for reply, parent in self.rows("""
            SELECT a.created_at, b.created_at FROM forum_posts a JOIN forum_posts b ON b.id = a.reply_to
        """):
            self.assertGreater(reply, parent)
        authors = self.rows("""
            SELECT DISTINCT r.role, r.verification FROM forum_posts p JOIN account_roles r ON r.user_id = p.author_id
            WHERE p.channel_id = 'professionals'
        """)
        self.assertEqual({tuple(row) for row in authors}, {("professional", "verified")})
        self.assertLessEqual(self.rows("SELECT MAX(created_at) FROM forum_posts")[0][0], datetime.now(UTC).isoformat())

    def test_report_reads_only_by_professionals_who_may_see_them(self):
        bad = self.rows("""
            SELECT 1 FROM report_reads rr JOIN reports r ON r.id = rr.report_id
            LEFT JOIN care_relations c ON c.patient_id = r.user_id AND c.professional_id = rr.reader_id
                AND c.status = 'active' AND json_extract(c.permissions, '$.reports') = 1
            WHERE c.id IS NULL
        """)
        self.assertEqual(bad, [])

    def test_login_and_same_chat_seen_by_patient_and_doctor(self):
        patient = self.open_client()
        self.call("POST", "/auth/login", client=patient, json={"alias": "DEMO-PAC01", "password": population.DEMO_PASSWORD})
        reports = self.call("GET", "/reports", client=patient).json()["reports"]
        self.assertTrue(any(item["kind"] == "crisis" for item in reports))
        relations = self.call("GET", "/care/relations", client=patient).json()
        active = next(item for item in relations if item["status"] == "active" and item["counterpart"]["username"] == "neuro_vidal")
        seen_by_patient = self.call("GET", f"/care/relations/{active['id']}/messages", client=patient).json()

        doctor = self.open_client()
        self.call("POST", "/pro/auth/login", client=doctor, json={"username": "neuro_vidal", "password": population.DEMO_PASSWORD})
        patients = self.call("GET", "/pro/patients", client=doctor).json()
        self.assertGreaterEqual(len([item for item in patients if item["status"] == "active"]), 5)
        seen_by_doctor = self.call("GET", f"/care/relations/{active['id']}/messages", client=doctor).json()
        self.assertEqual([m["body"] for m in seen_by_patient], [m["body"] for m in seen_by_doctor])
        listed = self.call("GET", f"/pro/patients/{active['id']}/reports", client=doctor).json()
        self.assertTrue(listed["reports"])

        # Un pacient no pot entrar a la web pro amb la mateixa contrasenya.
        self.call("POST", "/pro/auth/login", 401, client=self.open_client(),
                  json={"username": "lluna_mar", "password": population.DEMO_PASSWORD})

    def test_extra_doctor_has_own_password_patients_and_is_added_to_existing_population(self):
        doctor = self.open_client()
        self.call("POST", "/pro/auth/login", 401, client=doctor, json={"username": "dr.mijo", "password": population.DEMO_PASSWORD})
        me = self.call("POST", "/pro/auth/login", client=doctor, json={"username": "dr.mijo", "password": "mijomijo"}).json()
        self.assertEqual((me["username"], me["badge"]), ("dr.mijo", "verified_professional"))
        patients = self.call("GET", "/pro/patients", client=doctor).json()
        self.assertEqual({item["counterpart"]["username"] for item in patients if item["status"] == "active"},
                         {"lluna_mar", "pol_runner", "aina.tarda", "marc_bcn"})
        self.assertEqual(len(self.call("GET", f"/care/relations/{patients[0]['id']}/messages", client=doctor).json()), 2)
        # En una BD poblada abans d'existir el compte, el següent arrencada l'afegeix una sola vegada.
        with self.db() as conn, conn:
            conn.execute("DELETE FROM users WHERE alias = 'DEMO-DRMIJO'")
            self.assertFalse(population.seed(conn))
            self.assertFalse(population.seed(conn))
        self.assertEqual(self.rows("SELECT COUNT(*) FROM users WHERE alias = 'DEMO-DRMIJO'")[0][0], 1)
        self.call("POST", "/pro/auth/login", client=self.open_client(), json={"username": "dr.mijo", "password": "mijomijo"})


class StartupTests(unittest.TestCase):
    def start(self, flag):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        path = Path(directory) / "dema.db"
        env = {"DEMA_DB_PATH": str(path), "DEMA_SEED_POPULATION": flag}
        with mock.patch.dict(os.environ, env), TestClient(create_app()) as client:
            return client.post("/api/v1/auth/login", json={"alias": "DEMO-PAC05", "password": population.DEMO_PASSWORD}).status_code

    def test_server_seeds_population_unless_disabled(self):
        self.assertEqual(self.start("1"), 200)
        self.assertEqual(self.start("0"), 401)


if __name__ == "__main__":
    unittest.main()
