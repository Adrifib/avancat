"""Contract of the distributed pathology session, exercised through the real HTTP app."""
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend import population
from backend.community.store import OPEN_CHANNELS

try:
    from tests.test_community import Base
except ImportError:
    from test_community import Base

CODES = {"ms", "alzheimer", "parkinson", "als", "huntington", "duchenne", "mg", "sma"}
API = "/api/v1"


class SharedCare(Base):
    def test_only_linked_professional_with_permission_can_see_disease(self):
        doctor = self.professional()
        other = self.professional("DEMO-PROF02", "pau_neuro")
        self.register("DEMO-CASE33", "ponent_33")
        self.call("PUT", "/consents", json={"health": True, "weather": False, "research": False})
        self.call("PUT", "/profile", json={"complete": True, "timezone": "Europe/Madrid", "disease": "als"})
        invitation = self.call("POST", "/pro/patients", 201, client=doctor, json={"patient_username": "ponent_33"}).json()
        self.assertFalse(invitation.get("disease"))
        path = "/care/relations/" + invitation["id"]
        detail = "/pro/patients/" + invitation["id"]
        self.call("PUT", path, json={"action": "accept"})
        self.call("PUT", path + "/permissions", json={"daily": True, "episodes": True, "reports": True})
        patient = self.call("GET", detail, client=doctor).json()
        self.assertEqual(patient["disease"], "als")
        self.assertTrue(patient["disease_label"])
        self.assertEqual(self.call("GET", "/pro/patients", client=doctor).json()[0]["disease"], "als")
        self.call("GET", detail, 404, client=other)
        self.call("GET", path + "/messages", 404, client=other)
        self.call("PUT", path, json={"action": "revoke"})
        # Revocada: desapareix de la llista i del detall; cap dada (ni la malaltia) queda accessible.
        self.call("GET", detail, 404, client=doctor)
        self.call("GET", path + "/messages", 404, client=doctor)
        self.call("GET", detail + "/reports", 403, client=doctor)
        self.assertEqual(self.call("GET", "/pro/patients", client=doctor).json(), [])
        for relation in self.call("GET", "/export", client=doctor).json()["community"]["relations"]:
            self.assertFalse(relation.get("disease") or relation.get("disease_label"))

    def test_one_demo_patient_per_new_disease_on_restart(self):
        with self.db() as conn, conn:
            population.seed(conn)
        with self.db() as conn, conn:
            population.seed(conn)
            for code in sorted(CODES - {"ms"}):
                with self.subTest(disease=code):
                    rows = conn.execute("""
                        SELECT u.id, EXISTS (
                            SELECT 1 FROM care_relations c JOIN account_roles p ON p.user_id=c.professional_id
                            WHERE c.patient_id=u.id AND c.status='active' AND p.verification='verified'
                        ) AS linked
                        FROM users u JOIN account_roles r ON r.user_id=u.id
                        WHERE r.role='patient' AND r.fictitious=1 AND json_extract(u.profile,'$.disease')=?
                    """, (code,)).fetchall()
                    self.assertEqual(len(rows), 1)
                    self.assertTrue(rows[0]["linked"])


class DiseaseJourney(unittest.TestCase):
    def test_registration_catalog_channel_and_consent(self):
        with tempfile.TemporaryDirectory() as directory:
            app = create_app(Path(directory) / "journey.db")
            with TestClient(app) as client:
                for index, code in enumerate(sorted(CODES)):
                    with self.subTest(disease=code):
                        client.cookies.clear()
                        registered = client.post(API + "/auth/register", json={
                            "alias": f"DEMO-CASE{index}", "name": "Prova",
                            "password": "contrasenya fictícia", "username": f"ponent_{index}",
                        })
                        self.assertEqual(registered.status_code, 200, registered.text)
                        consents = {"health": True, "weather": False, "research": False}
                        self.assertEqual(client.put(API + "/consents", json=consents).status_code, 200)
                        response = client.get(API + "/diseases")
                        self.assertEqual(response.status_code, 200, response.text)
                        diseases = {entry["id"]: entry for entry in response.json()}
                        self.assertEqual(set(diseases), CODES)
                        profile = {"complete": True, "timezone": "Europe/Madrid"}
                        for bad in (profile, dict(profile, disease="invalid")):
                            self.assertEqual(client.put(API + "/profile", json=bad).status_code, 422)
                        result = client.put(API + "/profile", json=dict(profile, disease=code))
                        self.assertEqual(result.status_code, 200, result.text)
                        self.assertEqual(result.json()["profile"]["disease"], code)
                        self.assertEqual(client.get(API + "/catalog").json(), diseases[code]["catalog"])
                        self.assertTrue(diseases[code]["signs"])
                        other = "ms" if code != "ms" else "mg"
                        change = client.put(API + "/profile", json=dict(profile, disease=other))
                        self.assertIn(change.status_code, (403, 409, 422))
                        current = client.get(API + "/predictions").json()["current"]
                        if code != "ms":
                            self.assertEqual(current["data_sufficiency"]["level"], "insufficient")
                            self.assertFalse(current["episode_types"])
                        channels = client.get(API + "/forum/channels").json()
                        # Pacient: els quatre canals oberts i el de la seva malaltia; la resta, només lectura.
                        writable = set(OPEN_CHANNELS) | {code}
                        self.assertEqual({c["id"] for c in channels if c["can_post"]}, writable)
                        self.assertTrue(CODES <= {c["id"] for c in channels})
                        for channel in sorted(CODES | set(OPEN_CHANNELS) | {"professionals"}):
                            url = API + f"/forum/channels/{channel}/posts"
                            self.assertEqual(client.get(url).status_code, 200)
                            posted = client.post(url, json={"body": f"Missatge de prova {code}"})
                            self.assertEqual(posted.status_code, 201 if channel in writable else 403, posted.text)
                        client.put(API + "/consents", json=dict(consents, health=False)).raise_for_status()
                        self.assertEqual(client.get(API + "/predictions").status_code, 403)
                        # Sense consentiment de salut no s'exposa la malaltia: el canal propi es tanca, els oberts no.
                        self.assertEqual(client.post(API + f"/forum/channels/{code}/posts",
                                                     json={"body": "Privat"}).status_code, 403)
                        self.assertEqual({c["id"] for c in client.get(API + "/forum/channels").json() if c["can_post"]},
                                         set(OPEN_CHANNELS))

