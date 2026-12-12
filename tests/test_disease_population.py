"""Un pacient fictici per cada malaltia nova: recompte, base ja poblada i reinici."""
import json
import unittest
from unittest import mock

from backend import population

try:
    from tests.test_community import Base
except ImportError:  # unittest discover -s tests
    from test_community import Base


class DiseasePopulationTests(Base):
    def seed(self):
        with self.db() as conn, conn:
            return population.seed(conn)

    def count(self, sql):
        with self.db() as conn:
            return conn.execute(sql).fetchone()[0]

    def test_added_once_to_an_already_populated_database(self):
        with mock.patch.object(population, "DISEASE_PATIENTS", []):
            self.assertTrue(self.seed())
        self.assertTrue(self.seed())
        self.assertFalse(self.seed())
        with self.db() as conn:
            profiles = [json.loads(row[0]) for row in conn.execute("SELECT profile FROM users WHERE alias GLOB 'DEMO-MAL*'")]
        self.assertEqual(sorted(profile["disease"] for profile in profiles),
                         sorted(["alzheimer", "parkinson", "als", "huntington", "duchenne", "mg", "sma"]))
        self.assertEqual(self.count("SELECT COUNT(*) FROM users WHERE alias GLOB 'DEMO-PAC*'"), 30)
        self.assertEqual(self.count("SELECT COUNT(*) FROM users WHERE alias GLOB 'DEMO-DOC*'"), 10)
        of_new = "(SELECT id FROM users WHERE alias GLOB 'DEMO-MAL*')"
        self.assertEqual(self.count(f"SELECT COUNT(*) FROM daily_entries WHERE user_id IN {of_new}"), 21)
        self.assertEqual(self.count(f"SELECT COUNT(*) FROM care_relations WHERE patient_id IN {of_new}"), 7)
        self.assertEqual(self.count(f"SELECT COUNT(*) FROM episodes WHERE user_id IN {of_new}"), 0)
        patient = self.open_client()
        self.call("POST", "/auth/login", client=patient, json={"alias": "DEMO-MAL03", "password": population.DEMO_PASSWORD})
        self.call("GET", "/care/relations", client=patient)

    def check_accounts(self):
        """Recorre els 7 per l'API i retorna els relationId, per comparar-los després del reinici."""
        relations = {}
        diseases = {entry["id"]: entry for entry in self.call_as_patient_diseases()}
        for index, (code, username, professional) in enumerate(population.DISEASE_PATIENTS, 1):
            with self.subTest(disease=code):
                patient = self.open_client()
                self.call("POST", "/auth/login", client=patient,
                          json={"alias": f"DEMO-MAL{index:02d}", "password": population.DEMO_PASSWORD})
                self.assertEqual(self.call("GET", "/export", client=patient).json()["profile"]["disease"], code)
                self.assertEqual(self.call("GET", "/catalog", client=patient).json(), diseases[code]["catalog"])

                linked = self.call("GET", "/care/relations", client=patient).json()
                self.assertEqual(len(linked), 1)
                relation = relations[code] = linked[0]["id"]
                chat = self.call("GET", f"/care/relations/{relation}/messages", client=patient).json()
                self.assertEqual(len(chat), 2)

                doctor = self.open_client()
                self.call("POST", "/pro/auth/login", client=doctor,
                          json={"username": professional, "password": population.DEMO_PASSWORD})
                self.call("GET", f"/pro/patients/{relation}", client=doctor)
                seen = self.call("GET", f"/care/relations/{relation}/messages", client=doctor).json()
                self.assertEqual([m["id"] for m in seen], [m["id"] for m in chat])

                for other_code, other in relations.items():
                    if other_code != code:
                        self.call("GET", f"/care/relations/{other}/messages", 404, client=patient)
        return relations

    def call_as_patient_diseases(self):
        client = self.open_client()
        self.call("POST", "/auth/login", client=client,
                  json={"alias": "DEMO-MAL01", "password": population.DEMO_PASSWORD})
        return self.call("GET", "/diseases", client=client).json()

    def test_each_new_patient_works_and_stays_isolated_after_restart(self):
        self.seed()
        before = self.check_accounts()
        self.assertEqual(len(set(before.values())), 7)
        self.client = self.open_client()  # reinici del servidor sobre la mateixa base
        self.seed()
        self.assertEqual(self.check_accounts(), before)


if __name__ == "__main__":
    unittest.main()
