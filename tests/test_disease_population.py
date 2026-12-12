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


if __name__ == "__main__":
    unittest.main()
