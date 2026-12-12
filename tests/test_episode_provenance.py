"""Procedencia de episodios en el backend (contrato «Revisión del predictor tras PR #4»).

Cubre: migración aditiva e idempotente desde el esquema anterior, timestamps UTC de servidor,
par tipo/origen, conservación al editar con clientes antiguos, reintentos, aislamiento por cuenta,
exportación y que un informe de tipo nunca se convierta en confirmación del modelo binario.
"""
import hashlib
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.core import schema
from backend.forecast.episode_types import is_eligible

CLOCK = "backend.core.store.utc_now"
NEW_COLUMNS = ("symptom_change", "reported_type", "type_source", "recorded_at", "updated_at")

# Esquema de `users`, `sessions` y `episodes` tal como existía antes de la procedencia (0f07ebb).
LEGACY_SCHEMA = """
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
"""


def iso(instant):
    return instant.astimezone(UTC).isoformat()


class Api:
    def __init__(self, case, client):
        self.case, self.client = case, client

    def __call__(self, method, path, status=200, **options):
        response = self.client.request(method, "/api/v1" + path, **options)
        self.case.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None


class MigrationTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "dema.db"
        self.user_id = str(uuid4())
        self.episode_id = str(uuid4())
        self.token = "t" * 43
        with closing(sqlite3.connect(self.path)) as conn:
            conn.executescript(LEGACY_SCHEMA)
            conn.execute(
                "INSERT INTO users (id, alias, name, demo, profile, consents) VALUES (?, ?, ?, 1, ?, ?)",
                (self.user_id, "DEMO-LEGACY01", "Prova",
                 json.dumps({"complete": True, "timezone": "Europe/Madrid"}),
                 json.dumps({"health": True, "weather": False, "research": False,
                             "version": "1", "updated_at": "2026-01-01T00:00:00+00:00"})),
            )
            conn.execute("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
                         (hashlib.sha256(self.token.encode("ascii")).digest(), self.user_id,
                          "2999-01-01T00:00:00+00:00"))
            conn.execute(
                "INSERT INTO episodes (id, user_id, start_at, end_at, symptoms, intensity, impact, notes, "
                "infection, classification) VALUES (?, ?, ?, ?, ?, 2, 1, 'Fila antiga', NULL, 'pending_review')",
                (self.episode_id, self.user_id, "2026-01-02T08:00:00+00:00", "2026-01-03T08:00:00+00:00",
                 json.dumps(["vision"])),
            )
            conn.commit()

    def open(self):
        client = self.enterContext(TestClient(create_app(self.path)))
        client.cookies.set("dema_session", self.token)
        return Api(self, client)

    def columns(self):
        with closing(sqlite3.connect(self.path)) as conn:
            return [row[1] for row in conn.execute("PRAGMA table_info(episodes)")]

    def test_additive_idempotent_migration_keeps_legacy_rows_with_nulls(self):
        api = self.open()
        [legacy] = api("GET", "/episodes")
        self.assertEqual(legacy["id"], self.episode_id)
        self.assertEqual(legacy["notes"], "Fila antiga")
        self.assertEqual(legacy["classification"], "pending_review")
        for name in NEW_COLUMNS:
            self.assertIn(name, legacy)
            self.assertIsNone(legacy[name], name)

        # Repetir la migración (otro arranque o llamada directa) no duplica ni altera nada.
        self.open()
        with closing(sqlite3.connect(self.path)) as conn:
            schema(conn)
            schema(conn)
            conn.commit()
        columns = self.columns()
        for name in NEW_COLUMNS:
            self.assertEqual(columns.count(name), 1, name)
        self.assertEqual(self.open()("GET", "/episodes"), [legacy])

        # La fila antigua nunca es etiqueta clínica, ni siquiera con un tipo añadido después.
        self.assertFalse(is_eligible(legacy, datetime.now(UTC)))

    def test_old_client_edit_preserves_nulls_and_sets_only_updated_at(self):
        api = self.open()
        [legacy] = api("GET", "/episodes")
        body = {key: legacy[key] for key in ("start_at", "end_at", "symptoms", "intensity", "impact",
                                             "notes", "infection", "classification")}
        unchanged = api("PUT", f"/episodes/{self.episode_id}", json=body)
        self.assertEqual(unchanged, legacy)  # sin cambios: ni siquiera avanza updated_at

        edited_at = datetime(2026, 2, 1, 9, 30, tzinfo=UTC)
        with patch(CLOCK, return_value=edited_at):
            edited = api("PUT", f"/episodes/{self.episode_id}", json={**body, "notes": "Editada"})
        self.assertEqual(edited["notes"], "Editada")
        self.assertIsNone(edited["recorded_at"])  # no se inventa cuándo se registró
        self.assertEqual(edited["updated_at"], iso(edited_at))
        for name in ("symptom_change", "reported_type", "type_source"):
            self.assertIsNone(edited[name])

        with patch(CLOCK, return_value=edited_at + timedelta(days=1)):
            typed = api("PUT", f"/episodes/{self.episode_id}", json={
                **body, "reported_type": "relapse", "type_source": "clinician_reported"})
        self.assertEqual(typed["type_source"], "clinician_reported")
        self.assertIsNone(typed["recorded_at"])
        self.assertFalse(is_eligible(typed, datetime.now(UTC)))  # sigue sin registro de servidor


class ProvenanceHttpTests(unittest.TestCase):
    BASE = {
        "start_at": "2026-03-01T08:00:00+01:00", "end_at": "2026-03-03T08:00:00+01:00",
        "symptoms": ["vision", "weakness"], "intensity": 2, "impact": 2,
        "notes": "Nota fictícia", "infection": None, "classification": "self_reported",
    }

    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "dema.db"
        self.api = self.account("DEMO-PROV01")

    def account(self, alias, client=None):
        api = Api(self, client or self.enterContext(TestClient(create_app(self.path))))
        api("POST", "/auth/register", json={"alias": alias, "password": "contrasenya fictícia", "name": "Prova"})
        api("PUT", "/consents", json={"health": True, "weather": False, "research": False})
        return api

    def test_validation_of_enums_and_type_source_pair(self):
        for invalid in (
            {"reported_type": "relapse"},
            {"type_source": "suspected"},
            {"reported_type": None, "type_source": "suspected"},
            {"reported_type": "relapse", "type_source": None},
            {"reported_type": "brot", "type_source": "suspected"},
            {"reported_type": "relapse", "type_source": "app_inferred"},
            {"symptom_change": "worse"},
            {"symptoms": ["vision", "relapse"]},
            {"classification": "clinician_reported"},
        ):
            self.api("POST", "/episodes", 422, json={**self.BASE, **invalid})
        self.assertEqual(self.api("GET", "/episodes"), [])

    def test_server_timestamps_persistence_edit_retry_and_export(self):
        t1 = datetime(2026, 3, 4, 10, 0, 0, 123456, tzinfo=UTC)
        with patch(CLOCK, return_value=t1):
            created = self.api("POST", "/episodes", json={
                **self.BASE, "symptom_change": "new", "reported_type": "relapse",
                "type_source": "clinician_reported",
                "recorded_at": "1999-01-01T00:00:00+00:00", "updated_at": "1999-01-01T00:00:00+00:00",
            })
            plain = self.api("POST", "/episodes", json=self.BASE)
        self.assertEqual(created["recorded_at"], iso(t1))  # el cliente no fija los timestamps
        self.assertEqual(created["updated_at"], iso(t1))
        self.assertEqual(created["start_at"], "2026-03-01T07:00:00+00:00")
        self.assertEqual((created["symptom_change"], created["reported_type"], created["type_source"]),
                         ("new", "relapse", "clinician_reported"))
        self.assertEqual(created["classification"], "self_reported")  # el tipo no cambia la clasificación
        for name in ("symptom_change", "reported_type", "type_source"):
            self.assertIsNone(plain[name])
        self.assertEqual(plain["recorded_at"], iso(t1))
        path = "/episodes/" + created["id"]

        # Reintento del mismo PUT o reenvío del Episode leído (como hace Episodes.tsx): idempotente.
        with patch(CLOCK, return_value=t1 + timedelta(hours=1)):
            echoed = {key: value for key, value in created.items() if key != "id"}
            self.assertEqual(self.api("PUT", path, json=echoed), created)
            self.assertEqual(self.api("PUT", path, json=echoed), created)

        # Cliente antiguo que omite la procedencia: se conserva; avanza solo updated_at.
        t2 = t1 + timedelta(days=1)
        with patch(CLOCK, return_value=t2):
            edited = self.api("PUT", path, json={**self.BASE, "notes": "Editada"})
        self.assertEqual((edited["reported_type"], edited["type_source"], edited["symptom_change"]),
                         ("relapse", "clinician_reported", "new"))
        self.assertEqual(edited["recorded_at"], iso(t1))
        self.assertEqual(edited["updated_at"], iso(t2))

        # Medio par en una edición: rechazado sin tocar la fila.
        self.api("PUT", path, 422, json={**self.BASE, "type_source": "suspected"})

        # Cambiar a sospecha y luego borrar explícitamente con null.
        t3 = t2 + timedelta(hours=2)
        with patch(CLOCK, return_value=t3):
            suspected = self.api("PUT", path, json={**self.BASE, "notes": "Editada",
                                                    "reported_type": "pseudo", "type_source": "suspected"})
            self.assertEqual(suspected["type_source"], "suspected")
            cleared = self.api("PUT", path, json={**self.BASE, "notes": "Editada", "symptom_change": None,
                                                  "reported_type": None, "type_source": None})
        for name in ("symptom_change", "reported_type", "type_source"):
            self.assertIsNone(cleared[name])
        self.assertEqual(cleared["recorded_at"], iso(t1))
        self.assertEqual(cleared["updated_at"], iso(t3))

        # Persistencia tras reabrir la aplicación con otra sesión.
        reopened = Api(self, self.enterContext(TestClient(create_app(self.path))))
        reopened("POST", "/auth/login", json={"alias": "DEMO-PROV01", "password": "contrasenya fictícia"})
        stored = {episode["id"]: episode for episode in reopened("GET", "/episodes")}
        self.assertEqual(stored[created["id"]], cleared)
        self.assertEqual(stored[plain["id"]], plain)

        # Exportación propia con la procedencia, sin secretos.
        response = self.api.client.get("/api/v1/export")
        self.assertEqual(response.status_code, 200)
        exported = {episode["id"]: episode for episode in response.json()["episodes"]}
        self.assertEqual(exported[created["id"]], cleared)
        for secret in ("contrasenya", "password_hash", "token_hash"):
            self.assertNotIn(secret, response.text)

    def test_isolation_between_accounts(self):
        created = self.api("POST", "/episodes", json={
            **self.BASE, "reported_type": "fatigue", "type_source": "self_reported"})
        other = self.account("DEMO-PROV02")
        self.assertEqual(other("GET", "/episodes"), [])
        other("PUT", "/episodes/" + created["id"], 404, json={
            **self.BASE, "reported_type": "relapse", "type_source": "clinician_reported"})
        other("DELETE", "/episodes/" + created["id"], 404)
        self.assertEqual(other("GET", "/export")["episodes"], [])
        [mine] = self.api("GET", "/episodes")
        self.assertEqual(mine, created)

    def test_revoking_health_blocks_episodes_but_keeps_export(self):
        created = self.api("POST", "/episodes", json={
            **self.BASE, "reported_type": "relapse", "type_source": "suspected"})
        self.api("PUT", "/consents", json={"health": False, "weather": False, "research": False})
        self.api("GET", "/episodes", 403)
        self.api("POST", "/episodes", 403, json=self.BASE)
        self.api("PUT", "/episodes/" + created["id"], 403, json=self.BASE)
        self.assertEqual(self.api("GET", "/export")["episodes"], [created])

    def test_reports_are_descriptive_and_never_label_the_binary_model(self):
        now = datetime.now(UTC).replace(microsecond=0)
        start = now - timedelta(days=4)
        closed = {**self.BASE, "start_at": iso(start), "end_at": iso(start + timedelta(days=2))}
        with patch(CLOCK, return_value=now - timedelta(days=1)):
            self.api("POST", "/episodes", json={**closed, "reported_type": "relapse",
                                                "type_source": "clinician_reported"})
            self.api("POST", "/episodes", json={**closed, "reported_type": "pseudo", "type_source": "suspected"})
            self.api("POST", "/episodes", json={**closed, "reported_type": "fatigue",
                                                "type_source": "self_reported"})
            self.api("POST", "/episodes", json={**closed, "end_at": None, "reported_type": "relapse",
                                                "type_source": "clinician_reported"})
        with patch(CLOCK, return_value=now + timedelta(hours=1)):  # registrado después de la emisión
            self.api("POST", "/episodes", json={**closed, "reported_type": "pseudo",
                                                "type_source": "clinician_reported"})
        with patch("backend.forecast.routes.utc_now", return_value=now):
            state = self.api("GET", "/predictions")
        current = state["current"]
        self.assertIsInstance(current["score"], int)
        self.assertEqual(current["type_scope"], "unavailable")
        counts = {row["id"]: row["diary_episodes"] for row in current["episode_types"]}
        self.assertEqual(counts, {"relapse": 1, "pseudo": 0, "fatigue": 0})
        for row in current["episode_types"]:
            self.assertIsNone(row["share"])
            self.assertIsNone(row["probability"])
        self.assertEqual(state["outcomes"], [])
        self.assertEqual(state["model"]["label_count"], 0)
        self.assertEqual(current["data_sufficiency"]["label_count"], 0)


if __name__ == "__main__":
    unittest.main()
