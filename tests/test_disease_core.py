"""Patologia del perfil: catàleg, enquesta, diari, episodis i migració. Dades fictícies."""

import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.core.catalog import (
    CATALOG,
    CRISIS_SIGNS,
    DISEASES,
    catalog_for,
    disease_of,
    favorites_for,
    ids_for,
    signs_for,
)
from backend.core.models import Profile

OTHERS = [disease for disease in DISEASES if disease != "ms"]
COMMON = {
    "fatigue", "pain", "sleep_quality", "activity", "stress", "mood", "infection", "thermal_exposure",
    "medication_change",
}


class CatalogTests(unittest.TestCase):
    def test_contract_codes_and_unchanged_ms_catalog(self):
        self.assertEqual(list(DISEASES), ["ms", "alzheimer", "parkinson", "als", "huntington", "duchenne", "mg", "sma"])
        self.assertEqual([entry["id"] for entry in catalog_for("ms")], [
            "fatigue", "pain", "sleep_quality", "activity", "stress", "mood", "concentration", "weakness", "sensory",
            "vision", "mobility", "spasticity", "urinary", "infection", "thermal_exposure", "medication_change",
        ])
        self.assertIs(CATALOG, catalog_for("ms"))
        self.assertEqual(CRISIS_SIGNS, signs_for("ms"))

    def test_each_disease_has_its_own_symptoms_and_signs(self):
        expected = {
            "alzheimer": {"memory", "orientation", "autonomy"},
            "parkinson": {"slowness", "rigidity", "tremor", "off_periods", "dyskinesia"},
            "als": {"speaking", "swallowing", "breathing", "mobility", "autonomy"},
            "huntington": {"chorea", "unsteadiness", "behaviour", "concentration", "autonomy"},
            "duchenne": {"mobility", "weakness", "fatigue", "cough", "breathing"},
            "mg": {"ptosis", "diplopia", "fatigability"},
            "sma": {"weakness", "breathing", "swallowing", "cough"},
        }
        self.assertEqual(expected.keys(), set(OTHERS))
        definitions, labels = {}, {}
        for disease in DISEASES:
            with self.subTest(disease):
                entries = list(catalog_for(disease))
                ids = [entry["id"] for entry in entries]
                self.assertEqual(len(ids), len(set(ids)))
                self.assertLessEqual(COMMON | expected.get(disease, set()), set(ids))
                signs = list(signs_for(disease))
                self.assertEqual(len(signs), len(dict(signs)))
                self.assertEqual(signs[-1][0], "other")
                # Els informes poden resoldre una etiqueta pel seu id sense saber la patologia.
                for entry in entries:
                    self.assertEqual(definitions.setdefault(entry["id"], entry), entry)
                for sign, label in signs:
                    self.assertEqual(labels.setdefault(sign, label), label)
                if disease != "ms":
                    self.assertNotEqual(set(ids), ids_for("ms"))
                    self.assertNotIn("brot", json.dumps([entries, signs], ensure_ascii=False).lower())

    def test_profiles_built_by_the_server_always_record_the_disease(self):
        record = Profile(complete=True, timezone="Europe/Madrid").as_record()
        self.assertEqual(record["disease"], "ms")
        self.assertNotIn("disease", Profile(complete=False, timezone="Europe/Madrid").as_record())
        self.assertEqual(disease_of({}), "ms")
        with self.assertRaises(ValueError):
            Profile(complete=True, timezone="Europe/Madrid", disease="parkinson", favorites=["urinary"])


class DiseaseApiTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(self.enterContext(tempfile.TemporaryDirectory())) / "dema.db"
        self.client = self.open()
        self.count = 0

    def open(self):
        return self.enterContext(TestClient(create_app(self.path)))

    def call(self, method, path, status=200, **options):
        result = self.client.request(method, "/api/v1" + path, **options)
        self.assertEqual(result.status_code, status, result.text)
        return result.json() if result.content else None

    def account(self, disease=None):
        self.count += 1
        self.client.cookies.clear()
        session = self.call("POST", "/auth/register", json={
            "alias": f"DEMO-PAT{self.count:02d}", "password": "contrasenya fictícia", "name": "Prova"})
        self.consent()
        if disease:
            self.profile(disease=disease)
        return session

    def consent(self, health=True):
        return self.call("PUT", "/consents", json={"health": health, "weather": False, "research": False})

    def profile(self, status=200, complete=True, **fields):
        return self.call("PUT", "/profile", status, json={"complete": complete, "timezone": "Europe/Madrid", **fields})

    def episode(self, status=200, method="POST", path="/episodes", **fields):
        return self.call(method, path, status, json={
            "start_at": "2026-12-01T10:00:00+00:00", "symptoms": ["fatigue"], "intensity": 2, "impact": 1,
            "classification": "self_reported", **fields})

    def test_diseases_endpoint_and_filtered_catalog(self):
        self.call("GET", "/diseases", 401)
        self.account()
        listed = self.call("GET", "/diseases")
        self.assertEqual([(entry["id"], entry["label"]) for entry in listed], list(DISEASES.items()))
        for entry in listed:
            self.assertEqual(entry.keys(), {"id", "label", "signs", "catalog"})
            self.assertEqual([(sign["id"], sign["label"]) for sign in entry["signs"]], list(signs_for(entry["id"])))
            self.assertEqual(entry["catalog"][0].keys(), {"id", "label", "category", "kind", "options"})
        self.assertEqual(self.call("GET", "/catalog"), listed[0]["catalog"])
        for entry in listed:
            with self.subTest(entry["id"]):
                self.account(entry["id"])
                self.assertEqual(self.call("GET", "/catalog"), entry["catalog"])

    def test_survey_requires_the_disease_and_never_changes_it(self):
        self.account()
        self.profile(422)
        self.profile(422, disease="migranya")
        # Un esborrany no fixa la patologia: encara es pot corregir.
        self.assertNotIn("disease", self.profile(complete=False, disease="alzheimer", favorites=["memory"])["profile"])
        self.assertEqual(self.profile(disease="parkinson")["profile"]["disease"], "parkinson")
        self.profile(409, disease="ms")
        self.profile(409, disease="ms", complete=False)
        # Un client anterior que no envia el camp, o que reobre l'enquesta, no la perd ni la pot canviar.
        self.assertEqual(self.profile(favorites=["tremor"])["profile"]["disease"], "parkinson")
        reopened = self.profile(complete=False)["profile"]
        self.assertEqual((reopened["complete"], reopened["disease"]), (False, "parkinson"))
        self.profile(409, disease="als")
        self.assertEqual(self.profile()["profile"]["disease"], "parkinson")
        # Retirar el permís l'amaga; tornar-lo a donar la recupera.
        self.assertNotIn("disease", self.consent(health=False)["profile"])
        self.assertEqual([entry["id"] for entry in self.call("GET", "/catalog")], [e["id"] for e in CATALOG])
        self.profile(403, disease="als")
        self.assertEqual(self.consent()["profile"]["disease"], "parkinson")
        self.profile(409, disease="als")
        self.assertEqual(self.call("GET", "/export")["profile"]["disease"], "parkinson")

    def test_profile_fields_belong_to_the_disease(self):
        self.account("ms")
        self.profile(diagnosis="rrms", favorites=["urinary"], baseline={"vision": 1})
        self.profile(422, favorites=["tremor"])
        self.profile(422, favorites=["fatigue"])
        for disease in OTHERS:
            with self.subTest(disease):
                self.account(disease)
                own = sorted(favorites_for(disease))
                foreign = sorted(ids_for("ms") - ids_for(disease))[0]
                # Amb el camp i sense: la validació fa servir la patologia desada.
                for fields in ({"disease": disease}, {}):
                    self.profile(favorites=own[:2], baseline={own[0]: 1, "sleep_quality": 2}, **fields)
                    self.profile(422, diagnosis="rrms", **fields)
                    self.profile(422, favorites=[foreign], **fields)
                    self.profile(422, baseline={foreign: 1}, **fields)

    def test_daily_entries_belong_to_the_disease(self):
        for disease in DISEASES:
            with self.subTest(disease):
                session = self.account(disease)
                day = f"/daily/{session['today']}"
                values = {entry["id"]: 1 for entry in catalog_for(disease)}
                saved = self.call("PUT", day, json={"values": values})
                self.assertEqual((saved["values"], saved["complete"]), (values, True))
                other = "tremor" if disease != "parkinson" else "urinary"
                self.call("PUT", day, 422, json={"values": {other: 1}})
                self.call("PUT", day, 422, json={"values": {"infection": 2}})
                self.assertEqual(self.call("GET", "/daily")["entries"][0]["values"], values)
                self.assertFalse(self.call("PUT", day, json={"values": {"fatigue": 0}})["complete"])

    def test_episodes_use_own_signs_and_never_ms_relapses(self):
        for disease in OTHERS:
            with self.subTest(disease):
                self.account(disease)
                signs = [sign for sign, _ in signs_for(disease)]
                created = self.episode(
                    symptoms=sorted(favorites_for(disease)), reported_type="other", type_source="self_reported",
                    crisis_signs=signs)
                self.assertEqual((created["reported_type"], created["crisis_signs"]), ("other", signs))
                target = {"method": "PUT", "path": f"/episodes/{created['id']}"}
                for request in ({}, target):
                    for kind in ("relapse", "pseudo", "invalid"):
                        self.episode(422, reported_type=kind, type_source="self_reported", **request)
                    self.episode(422, crisis_signs=["numbness"], **request)
                    self.episode(422, symptoms=["sensory"], **request)
                self.assertEqual(self.episode(**target)["crisis_signs"], signs)
                # La fluctuació de cansament no és pròpia de l'EM: es desa en crear i en editar.
                fatigue = self.episode(reported_type="fatigue", type_source="self_reported")
                edited = self.episode(reported_type="fatigue", type_source="suspected", **target)
                stored = {item["id"]: item["reported_type"] for item in self.call("GET", "/episodes")}
                self.assertEqual(stored, {fatigue["id"]: "fatigue", edited["id"]: "fatigue"})
        self.account("ms")
        for kind in ("relapse", "pseudo", "fatigue", "other"):
            saved = self.episode(reported_type=kind, type_source="suspected", crisis_signs=["vision_loss"])
            self.assertEqual(saved["reported_type"], kind)
        self.episode(422, reported_type="invalid", type_source="suspected")
        self.episode(422, crisis_signs=["freezing"])

    def test_survey_rejects_a_disease_that_does_not_fit_earlier_records(self):
        today = self.account()["today"]
        day = f"/daily/{today}"
        saved = self.call("PUT", day, json={"values": {"vision": 3, "fatigue": 1}})
        relapse = self.episode(reported_type="relapse", type_source="self_reported")
        sign = self.episode(crisis_signs=["bladder"])
        symptom = self.episode(symptoms=["urinary"])
        self.episode(reported_type="fatigue", type_source="self_reported")
        common = self.episode(reported_type="other", type_source="self_reported", crisis_signs=["other"])
        before = self.call("GET", "/export")

        rejected = self.profile(409, disease="parkinson")
        self.assertEqual((rejected["code"], rejected["dates"]), ("incompatible_history", [today]))
        self.assertEqual(set(rejected["episodes"]), {relapse["id"], sign["id"], symptom["id"]})
        self.assertIsInstance(rejected["detail"], str)
        # No s'ha perdut, canviat ni fixat res: l'enquesta continua oberta.
        after = self.call("GET", "/export")
        for key in ("daily", "episodes", "profile"):
            self.assertEqual(after[key], before[key])
        self.assertEqual(self.call("GET", "/daily")["entries"], [saved])

        # Es recupera corregint o esborrant els registres. Els valors comuns no molesten.
        self.call("PUT", day, json={"values": {"fatigue": 1, "vision": None}})
        for item in (relapse, sign):
            self.episode(method="PUT", path=f"/episodes/{item['id']}", reported_type="other",
                         type_source="self_reported", crisis_signs=[])
        self.assertEqual(self.profile(409, disease="parkinson")["episodes"], [symptom["id"]])
        self.call("DELETE", f"/episodes/{symptom['id']}", 204)
        self.assertEqual(self.profile(disease="parkinson")["profile"]["disease"], "parkinson")
        self.assertIn(common, self.call("GET", "/episodes"))

    def test_earlier_ms_records_still_fit_ms(self):
        self.account()
        self.call("PUT", f"/daily/{date.today() - timedelta(days=1)}", json={"values": {"vision": 3}})
        self.episode(reported_type="relapse", type_source="self_reported", crisis_signs=["bladder"])
        self.assertEqual(self.profile(disease="ms")["profile"]["disease"], "ms")
        self.assertEqual(len(self.call("GET", "/episodes")), 1)

    def test_demo_stays_ms(self):
        profile = self.call("POST", "/auth/demo")["profile"]
        self.assertEqual((profile["disease"], profile["diagnosis"]), ("ms", "rrms"))

    def test_old_profiles_migrate_once_without_losing_anything(self):
        self.account()
        old = {
            "DEMO-PAT01": {"complete": True, "timezone": "Europe/Madrid", "favorites": ["pain"], "location": None},
            "DEMO-PAT02": {"complete": False, "timezone": "Europe/Madrid"},
            "DEMO-PAT03": {"complete": False, "timezone": "Europe/Madrid", "diagnosis": "unknown"},
            "DEMO-PAT04": {"complete": True, "timezone": "Europe/Madrid", "disease": "sma", "triggers": ["Calor’"]},
        }
        for _ in range(3):
            self.account()
        yesterday = date.today() - timedelta(days=1)
        self.call("PUT", f"/daily/{yesterday}", json={"values": {"urinary": 2}})
        with closing(sqlite3.connect(self.path)) as conn, conn:
            for alias, profile in old.items():
                conn.execute("UPDATE users SET profile = ? WHERE alias = ?", (json.dumps(profile), alias))
        for _ in range(2):
            self.open()
            with closing(sqlite3.connect(self.path)) as conn:
                stored = {alias: json.loads(text) for alias, text in conn.execute("SELECT alias, profile FROM users")}
                self.assertEqual(conn.execute("SELECT COUNT(*) FROM daily_entries").fetchone()[0], 1)
            self.assertEqual(stored, {
                **old,
                "DEMO-PAT01": {**old["DEMO-PAT01"], "disease": "ms"},
            })


if __name__ == "__main__":
    unittest.main()
