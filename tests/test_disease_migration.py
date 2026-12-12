"""Comptes anteriors a l'ampliació a vuit malalties: esquema antic real, reinicis i enllaços. Dades fictícies.

La migració de perfils sobre l'esquema actual és a ``test_disease_core`` i les columnes noves dels episodis, a
``test_episode_provenance``. Aquí la base es crea amb les taules tal com eren a la primera versió amb
professionals (51b08f4), sense cap columna ni taula posterior, i s'obre amb l'aplicació actual.
"""
import hashlib
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.core import catalog
from backend.reports import builder

try:
    from tests.test_patologies_reports import document_text
except ImportError:
    from test_patologies_reports import document_text

OLD_SCHEMA = """
    CREATE TABLE users (
        id TEXT PRIMARY KEY NOT NULL,
        alias TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        demo INTEGER NOT NULL CHECK (demo IN (0, 1)),
        password_hash BLOB,
        password_salt BLOB,
        profile TEXT NOT NULL,
        consents TEXT NOT NULL,
        CHECK (
            (demo = 1 AND password_hash IS NULL AND password_salt IS NULL)
            OR (demo = 0 AND password_hash IS NOT NULL AND password_salt IS NOT NULL)
        )
    );
    CREATE TABLE sessions (
        token_hash BLOB PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL
    );
    CREATE TABLE daily_entries (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        timezone TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        values_json TEXT NOT NULL,
        usual INTEGER NOT NULL CHECK (usual IN (0, 1)),
        worsening INTEGER CHECK (worsening IN (0, 1)),
        complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
        weather TEXT,
        PRIMARY KEY (user_id, date)
    );
    CREATE TABLE episodes (
        id TEXT PRIMARY KEY NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        start_at TEXT NOT NULL,
        end_at TEXT,
        symptoms TEXT NOT NULL,
        intensity INTEGER NOT NULL,
        impact INTEGER NOT NULL,
        notes TEXT NOT NULL,
        infection INTEGER CHECK (infection IN (0, 1)),
        classification TEXT NOT NULL
    );
    CREATE TABLE account_roles (
        user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'patient' CHECK (role IN ('patient', 'professional')),
        verification TEXT CHECK (verification IN ('pending', 'verified', 'rejected')),
        fictitious INTEGER NOT NULL DEFAULT 0 CHECK (fictitious IN (0, 1)),
        updated_at TEXT NOT NULL,
        CHECK ((role = 'patient' AND verification IS NULL) OR (role = 'professional' AND verification IS NOT NULL))
    );
    CREATE TABLE public_profiles (
        user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        username TEXT NOT NULL,
        username_key TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE care_relations (
        id TEXT PRIMARY KEY NOT NULL,
        patient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        professional_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'rejected', 'revoked')),
        requested_at TEXT NOT NULL,
        accepted_at TEXT,
        rejected_at TEXT,
        revoked_at TEXT,
        permissions TEXT NOT NULL,
        UNIQUE (patient_id, professional_id),
        CHECK (patient_id <> professional_id)
    );
"""
STAMP = "2026-11-01T09:00:00+00:00"
DAYS = [date.today() - timedelta(days=offset) for offset in range(10, 0, -1)]
CONSENTS = {"health": True, "weather": False, "research": False, "version": "1", "updated_at": STAMP}
OLD_PROFILE = {
    "complete": True, "timezone": "Europe/Madrid", "diagnosis": "rrms", "favorites": ["vision"],
    "baseline": {"fatigue": 1, "urinary": 1}, "heat_sensitivity": 3, "triggers": ["Calor’"], "location": None,
}
OPEN_PROFILE = {"complete": False, "timezone": "Europe/Madrid"}
# Cada compte: perfil, usuari públic i si és professional.
ACCOUNTS = {
    "antiga": (OLD_PROFILE, "riu_antic", False),
    "oberta": (OPEN_PROFILE, "far_obert", False),
    "metge": (OPEN_PROFILE, "roure_antic", True),
    "altre": (OPEN_PROFILE, "pi_antic", True),
}
PERMISSIONS = {"daily": True, "episodes": False, "predictions": False, "costs": False, "reports": True}


class OldAccounts(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "dema.db"
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.executescript(OLD_SCHEMA)
            for key, (profile, username, professional) in ACCOUNTS.items():
                conn.execute("INSERT INTO users VALUES (?, ?, 'Prova', 0, ?, ?, ?, ?)",
                             (key, f"DEMO-{key.upper()}", b"h" * 32, b"s" * 16, json.dumps(profile), json.dumps(CONSENTS)))
                conn.execute("INSERT INTO sessions VALUES (?, ?, '2999-01-01T00:00:00+00:00')",
                             (hashlib.sha256(self.token(key).encode("ascii")).digest(), key))
                conn.execute("INSERT INTO public_profiles VALUES (?, ?, ?, ?, ?)", (key, username, username, STAMP, STAMP))
                if professional:
                    conn.execute("INSERT INTO account_roles VALUES (?, 'professional', 'verified', 0, ?)", (key, STAMP))
            for key in ("antiga", "oberta"):
                for index, day in enumerate(DAYS):
                    values = {"fatigue": index % 4, "urinary": 2, "spasticity": None}
                    conn.execute("INSERT INTO daily_entries VALUES (?, ?, 'Europe/Madrid', ?, ?, ?, 0, NULL, 0, NULL)",
                                 (key, day.isoformat(), STAMP, STAMP, json.dumps(values)))
                conn.execute("INSERT INTO episodes VALUES (?, ?, ?, NULL, ?, 2, 1, 'Nota antiga', NULL, 'pending_review')",
                             (f"episodi-{key}", key, f"{DAYS[0]}T08:00:00+00:00", json.dumps(["vision", "urinary"])))
            conn.execute("INSERT INTO care_relations VALUES ('activa', 'antiga', 'metge', 'active', ?, ?, NULL, NULL, ?)",
                         (STAMP, STAMP, json.dumps(PERMISSIONS)))
            conn.execute("INSERT INTO care_relations VALUES ('pendent', 'oberta', 'metge', 'pending', ?, NULL, NULL, NULL, ?)",
                         (STAMP, json.dumps(dict.fromkeys(PERMISSIONS, False))))
            tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
            self.columns = {table: [row[1] for row in conn.execute(f"PRAGMA table_info({table})")] for table in tables}
        self.before = self.rows()

    @staticmethod
    def token(key):
        return key.ljust(43, "x")

    def rows(self):
        """Contingut de les columnes antigues. Les taules i columnes afegides després no hi compten."""
        with closing(sqlite3.connect(self.path)) as conn:
            self.assertEqual(conn.execute("PRAGMA foreign_key_check").fetchall(), [])
            return {table: sorted(conn.execute(f"SELECT {', '.join(columns)} FROM {table}").fetchall(), key=repr)
                    for table, columns in self.columns.items()}

    def profiles(self):
        with closing(sqlite3.connect(self.path)) as conn:
            return {key: json.loads(text) for key, text in conn.execute("SELECT id, profile FROM users")}

    def start(self):
        return self.enterContext(TestClient(create_app(self.path)))

    def call(self, client, key, method, path, status=200, **options):
        client.cookies.clear()
        client.cookies.set("dema_session", self.token(key))
        response = client.request(method, "/api/v1" + path, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def test_repeated_starts_only_add_the_disease_of_the_old_ms_account(self):
        expected = {key: profile for key, (profile, _, _) in ACCOUNTS.items()}
        expected["antiga"] = {**OLD_PROFILE, "disease": "ms"}
        unchanged = {table: rows for table, rows in self.before.items() if table != "users"}
        for attempt in range(3):
            with self.subTest(start=attempt):
                with TestClient(create_app(self.path)):
                    pass
                after = self.rows()
                self.assertEqual(self.profiles(), expected)
                profile = self.columns["users"].index("profile")
                self.assertEqual(*([row[:profile] + row[profile + 1:] for row in rows["users"]]
                                   for rows in (after, self.before)))
                after.pop("users")
                self.assertEqual(after, unchanged)

    def test_old_ms_account_keeps_working(self):
        client = self.start()
        session = self.call(client, "antiga", "GET", "/auth/session")
        self.assertEqual({key: session["profile"][key] for key in OLD_PROFILE}, OLD_PROFILE)
        self.assertEqual(session["profile"]["disease"], "ms")
        entries = self.call(client, "antiga", "GET", "/daily")["entries"]
        self.assertEqual({entry["date"] for entry in entries}, {day.isoformat() for day in DAYS})
        self.assertTrue(all(entry["values"]["urinary"] == 2 for entry in entries))
        [episode] = self.call(client, "antiga", "GET", "/episodes")
        self.assertEqual((episode["symptoms"], episode["notes"], episode["reported_type"]),
                         (["vision", "urinary"], "Nota antiga", None))
        self.assertIsInstance(self.call(client, "antiga", "GET", "/predictions")["current"]["score"], int)

        # Un client anterior reenvia el perfil sense el camp nou: no es perd ni cal tornar a triar.
        saved = self.call(client, "antiga", "PUT", "/profile", json=OLD_PROFILE)
        self.assertEqual(saved["profile"]["disease"], "ms")
        self.call(client, "antiga", "PUT", "/profile", 409, json={"complete": True, "timezone": "Europe/Madrid", "disease": "als"})
        self.call(client, "antiga", "PUT", f"/daily/{DAYS[-1]}", json={"values": {"vision": 1, "urinary": 3}})
        self.call(client, "antiga", "POST", "/episodes", json={
            "start_at": f"{DAYS[-1]}T10:00:00+00:00", "end_at": None, "symptoms": ["vision"], "intensity": 1, "impact": 0,
            "infection": None, "classification": "self_reported", "notes": "", "reported_type": "relapse",
            "type_source": "suspected", "crisis_signs": ["vision_loss"],
        })
        self.assertEqual(len(self.call(client, "antiga", "GET", "/episodes")), 2)

    def test_unfinished_surveys_are_never_assigned_a_disease(self):
        survey = {"complete": True, "timezone": "Europe/Madrid"}
        client = self.start()
        client.cookies.clear()
        new = client.post("/api/v1/auth/register", json={
            "alias": "DEMO-NOVA01", "name": "Prova", "password": "contrasenya fictícia"}).json()
        self.assertIsNone(new["profile"].get("disease"))
        client.put("/api/v1/consents", json={"health": True, "weather": False, "research": False}).raise_for_status()
        client.put("/api/v1/profile", json={**survey, "complete": False}).raise_for_status()
        token = dict(client.cookies)

        # Cap reinici ni consulta la pot convertir en un compte d'EM.
        for _ in range(2):
            client = self.start()
            client.cookies.update(token)
            for path in ("/catalog", "/predictions", "/export"):
                self.assertEqual(client.get("/api/v1" + path).status_code, 200)
            stored = self.profiles()
            self.assertIsNone(stored[new["user"]["id"]].get("disease"))
            self.assertEqual(stored["oberta"], OPEN_PROFILE)
        self.assertEqual(client.put("/api/v1/profile", json=survey).status_code, 422)
        chosen = client.put("/api/v1/profile", json={**survey, "disease": "parkinson"})
        self.assertEqual(chosen.json()["profile"]["disease"], "parkinson")

        # El compte antic sense enquesta té símptomes d'EM: es conserven i la tria no els barreja.
        before = self.call(client, "oberta", "GET", "/daily")
        rejected = self.call(client, "oberta", "PUT", "/profile", 409, json={**survey, "disease": "parkinson"})
        self.assertEqual((rejected["code"], rejected["episodes"]), ("incompatible_history", ["episodi-oberta"]))
        self.call(client, "oberta", "PUT", "/profile", json={**survey, "disease": "ms"})
        self.assertEqual(self.call(client, "oberta", "GET", "/daily"), before)
        self.start()
        stored = self.profiles()
        self.assertEqual((stored[new["user"]["id"]]["disease"], stored["oberta"]["disease"]), ("parkinson", "ms"))

    def test_doctor_links_survive_with_their_permissions(self):
        self.start()
        client = self.start()
        linked = {item["id"]: item for item in self.call(client, "metge", "GET", "/pro/patients")}
        self.assertEqual({key: (item["status"], item["counterpart"]["username"]) for key, item in linked.items()},
                         {"activa": ("active", "riu_antic"), "pendent": ("pending", "far_obert")})
        self.assertEqual(linked["activa"]["permissions"], PERMISSIONS)
        self.assertTrue(linked["activa"]["reports"]["shared"])
        self.assertFalse(linked["pendent"]["reports"]["shared"])
        # Les files antigues no deien qui ho va demanar: sempre era el pacient, i respon el professional.
        self.assertEqual((linked["pendent"]["requested_by"], linked["pendent"]["can_answer"]), ("patient", True))
        self.assertIsNone(linked["pendent"].get("disease"))
        self.assertTrue(self.call(client, "metge", "GET", "/pro/patients/activa/reports")["reports"])
        self.assertEqual(self.call(client, "altre", "GET", "/pro/patients"), [])
        self.call(client, "altre", "GET", "/pro/patients/activa", 404)

        self.call(client, "antiga", "POST", "/care/relations/activa/messages", 201, json={"body": "Hola (fictici)"})
        self.assertEqual(len(self.call(client, "metge", "GET", "/care/relations/activa/messages")), 1)
        self.call(client, "metge", "PUT", "/care/relations/pendent", json={"action": "accept"})
        [relation] = self.call(client, "oberta", "GET", "/care/relations")
        self.assertEqual((relation["id"], relation["status"]), ("pendent", "active"))

    # --- Informes ----------------------------------------------------------------------------------
    def texts(self, client, key, prefix=""):
        """Tot el que es llegeix de cada informe: llista, nom del fitxer i PDF."""
        found = {}
        for report in self.call(client, key, "GET", prefix + "/reports")["reports"]:
            response = client.get(f"/api/v1{prefix}/reports/{report['id']}/pdf")
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.content.startswith(b"%PDF"))
            found[report["id"]] = " ".join((report["title"], report["highlight"], response.headers["content-disposition"],
                                            document_text(response.content)))
        return found

    def old_reports(self, key):
        """Informes tal com els desava la versió anterior: text d'EM i cap camp de malaltia."""
        monday = DAYS[-1] - timedelta(days=DAYS[-1].weekday() + 7)
        day = {"date": monday.isoformat(), "values": {"fatigue": 2}}
        episode = {"id": f"episodi-{key}", "start_at": f"{DAYS[0]}T08:00:00+00:00", "symptoms": ["vision"],
                   "crisis_signs": ["vision_loss"], "reported_type": "relapse", "intensity": 2, "impact": 1}
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE episodes SET reported_type = 'relapse', type_source = 'suspected', "
                         "crisis_signs = '[\"vision_loss\"]', updated_at = ? WHERE id = ?", (STAMP, episode["id"]))
            for data in (builder.weekly("riu", monday, [day], [], "Europe/Madrid"),
                         builder.crisis("riu", episode, [day], "Europe/Madrid")):
                del data["disease"], data["disease_label"]
                crisis = data["kind"] == "crisis"
                conn.execute("INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                             (f"{data['kind']}-{key}", key, data["kind"], data["period"]["start"], data["period"]["end"],
                              episode["id"] if crisis else None, STAMP if crisis else None, STAMP, json.dumps(data)))
        return {f"weekly-{key}", f"crisis-{key}"}

    def stored_reports(self, ids):
        with closing(sqlite3.connect(self.path)) as conn:
            return {row[0]: row for row in conn.execute("SELECT * FROM reports") if row[0] in ids}

    def test_reports_do_not_name_a_disease_before_the_survey(self):
        client = self.start()
        saved = self.old_reports("oberta")
        # Accés directe a una URL ja coneguda, sense passar abans per la llista.
        for report in saved:
            client.cookies.clear()
            client.cookies.set("dema_session", self.token("oberta"))
            response = client.get(f"/api/v1/reports/{report}/pdf")
            text = document_text(response.content) + response.headers["content-disposition"]
            self.assertIn("Malaltia encara no indicada", text)
            self.assertNotRegex(text.casefold(), "esclerosi|brot|uhthoff")
        # El professional amb permís llegeix el mateix text neutre.
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE care_relations SET status = 'active', permissions = ? WHERE id = 'pendent'",
                         (json.dumps(PERMISSIONS),))
        neutral = self.texts(client, "oberta")
        self.assertTrue(saved <= neutral.keys())
        for text in (*neutral.values(), *self.texts(client, "metge", "/pro/patients/pendent").values()):
            self.assertIn("Malaltia encara no indicada", text)
            self.assertNotRegex(text.casefold(), "esclerosi|brot|uhthoff")
        self.assertIn("Pèrdua de visió", neutral["crisis-oberta"])
        # Tornar a consultar-los o reiniciar no els torna a generar.
        stored = self.stored_reports(neutral)
        client = self.start()
        self.texts(client, "oberta")
        self.assertEqual(self.stored_reports(neutral), stored)

        survey = {"complete": True, "timezone": "Europe/Madrid", "disease": "ms"}
        self.call(client, "oberta", "PUT", "/profile", json=survey)
        # També per URL directa, abans de tornar a obrir la llista.
        direct = document_text(client.get("/api/v1/reports/crisis-oberta/pdf").content)
        self.assertIn("INFORME DE BROT", direct)
        chosen = self.texts(client, "oberta")
        self.assertEqual(chosen.keys(), neutral.keys())
        for text in chosen.values():
            self.assertIn("Esclerosi múltiple", text)
            self.assertNotIn("encara no indicada", text)

    def test_neutral_reports_take_any_chosen_disease(self):
        for disease in catalog.DISEASES:
            with self.subTest(disease), closing(sqlite3.connect(self.path)) as conn:
                client = self.start()
                with conn:
                    conn.execute("UPDATE users SET profile = ? WHERE id = 'oberta'", (json.dumps(OPEN_PROFILE),))
                    conn.execute("UPDATE daily_entries SET values_json = '{\"fatigue\": 2}' WHERE user_id = 'oberta'")
                    conn.execute("UPDATE episodes SET symptoms = '[\"fatigue\"]', crisis_signs = '[\"other\"]' "
                                 "WHERE user_id = 'oberta'")
                neutral = self.texts(client, "oberta")
                self.assertTrue(all("Malaltia encara no indicada" in text for text in neutral.values()))
                self.call(client, "oberta", "PUT", "/profile",
                          json={"complete": True, "timezone": "Europe/Madrid", "disease": disease})
                chosen = self.texts(client, "oberta")
                self.assertEqual(chosen.keys(), neutral.keys())
                self.assertTrue(all(catalog.DISEASES[disease] in text for text in chosen.values()))

    def test_old_ms_reports_are_kept_as_they_were(self):
        client = self.start()
        saved = self.old_reports("antiga")
        before = self.stored_reports(saved)
        for _ in range(2):
            client = self.start()
            texts = self.texts(client, "antiga")
            self.assertTrue(saved <= texts.keys())
            for text in texts.values():
                self.assertIn("Esclerosi múltiple", text)
            self.assertIn("INFORME DE BROT", texts["crisis-antiga"])
            self.assertEqual(self.stored_reports(saved), before)


if __name__ == "__main__":
    unittest.main()
