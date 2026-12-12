"""Regression checks for cross-module report generation without relying on the seed."""
from datetime import date, timedelta
import re
import unittest
from unittest.mock import patch

from backend.core import catalog
from backend.reports import builder, render

try:
    from tests.test_reports import Base, pdf_text
except ImportError:
    from test_reports import Base, pdf_text


def document_text(content):
    """Llegeix les ordres de text de totes les pàgines del PDF WinAnsi."""
    lines = re.findall(r" Td \((.*)\) Tj ET", pdf_text(content))
    return re.sub(r"\\([()\\])", r"\1", " ".join(lines))


class ReportDomains(unittest.TestCase):
    def test_isolated_disease_domains_and_pdf(self):
        day = {"date": "2026-11-30", "values": {"motor_change": 2, "vision": 1}}
        episode = {"id": "test", "start_at": "2026-11-30T12:00:00+00:00",
                   "symptoms": ["motor_change"], "crisis_signs": ["off_period"],
                   "intensity": 2, "impact": 2, "reported_type": "other", "infection": True}
        items = [catalog.item("motor_change", "Lentitud", "symptom", catalog.SEVERITY)]
        with patch.object(catalog, "catalog_for", return_value=items, create=True), \
                patch.object(catalog, "signs_for", return_value=[("off_period", "Període OFF")], create=True), \
                patch.object(catalog, "DISEASES", {"parkinson": "Parkinson"}, create=True):
            weekly = builder.weekly("ponent", date(2026, 11, 30), [day], [episode], "UTC", "parkinson")
            report = builder.crisis("ponent", episode, [day], "UTC", "parkinson")
        for data in (weekly, report):
            self.assertEqual(data["disease_label"], "Parkinson")
            self.assertEqual([row["label"] for row in data["rows"]], ["Lentitud"])
            self.assertNotIn("brot", str(data).lower())
            content = render.render({"data": data, "created_at": "2026-12-01T10:00:00Z", "id": "01234567"})
            self.assertTrue(content.startswith(b"%PDF"))
        self.assertEqual(report["episode"]["signs"], ["Període OFF"])
        self.assertEqual(report["episode"]["symptoms"], ["Lentitud"])
        legacy = builder.weekly("ponent", date(2026, 11, 30), [day], [], "UTC")
        self.assertEqual(legacy["disease"], "ms")
        self.assertEqual([row["id"] for row in legacy["rows"]], ["vision"])

    def test_incompatible_episode_fields_do_not_escape_to_reports(self):
        episode = {
            "id": "test", "start_at": "2026-11-30T12:00:00Z", "intensity": 2, "impact": 1,
            "symptoms": ["slowness", "word_finding", "retired_id", "medication_change"],
            "crisis_signs": ["off_episode", "vision_loss"], "reported_type": "pseudo",
        }
        weekly = builder.weekly("ponent", date(2026, 11, 30), [], [episode], "UTC", "parkinson")
        crisis = builder.crisis("ponent", episode, [], "UTC", "parkinson")
        for item in (weekly["episodes"][0], crisis["episode"]):
            self.assertEqual(item["symptoms"], ["Lentitud de moviments", "Canvi de medicació"])
            self.assertEqual(item["signs"], [catalog.SIGNS["off_episode"]])
            self.assertNotIn(item["type"], ("Brot", "Pseudobrot"))

    def test_legacy_ms_snapshots_without_disease_fields(self):
        episode = {
            "id": "test", "start_at": "2026-11-30T12:00:00Z", "intensity": 2, "impact": 1,
            "symptoms": ["vision"], "crisis_signs": ["vision_loss"], "reported_type": "relapse",
        }
        for data in (builder.weekly("ponent", date(2026, 11, 30), [], [episode], "UTC"),
                     builder.crisis("ponent", episode, [], "UTC")):
            del data["disease"]
            del data["disease_label"]
            snapshot = data["episode"] if data["kind"] == "crisis" else data["episodes"][0]
            snapshot["symptoms"].extend(["medication_change", "word_finding"])
            snapshot["notes"] = "privat@example.invalid"
            pdf = render.render({"id": "test", "created_at": "2026-12-01T10:00:00Z", "data": data})
            text = document_text(pdf)
            self.assertIn("Esclerosi múltiple", text)
            self.assertIn("Brot", text)
            self.assertIn("Pèrdua de visió", text)
            self.assertIn("Canvi de medicació", text)
            self.assertNotRegex(text, "medication_change|word_finding|privat@example")


class ReportDownloads(Base):
    def create_patient(self, index):
        self.client.cookies.clear()
        alias = f"DEMO-PRIVAT{index}"
        self.register(alias, f"ponent_{index}", name="Identitat Reservada")
        session = self.call("PUT", "/consents", json={
            "health": True, "weather": False, "research": False,
        }).json()
        today = date.fromisoformat(session["today"])
        return today - timedelta(days=today.weekday() + 7)

    def select_disease(self, code):
        self.call("PUT", "/profile", json={"complete": True, "timezone": "UTC", "disease": code})

    def save_records(self, day, symptoms, sign, reported_type):
        self.call("PUT", f"/daily/{day}", json={"values": {key: 1 for key in symptoms}})
        self.call("POST", "/episodes", json={
            "start_at": f"{day}T12:00:00Z", "symptoms": symptoms, "intensity": 2, "impact": 1,
            "infection": True, "classification": "self_reported", "reported_type": reported_type,
            "type_source": "suspected", "crisis_signs": [sign],
            "notes": "Identitat Reservada, 12345678Z, privat@example.invalid",
        })

    def test_actual_weekly_and_episode_pdfs(self):
        cases = {
            "ms": ("vision", "vision_loss"),
            "alzheimer": ("word_finding", "got_lost"),
            "parkinson": ("off_periods", "off_episode"),
            "als": ("hand_use", "unclear_speech"),
            "huntington": ("chorea", "involuntary_movements"),
            "duchenne": ("cough", "palpitations"),
            "mg": ("ptosis", "droopy_eyelid"),
            "sma": ("swallowing", "weak_cough"),
        }
        self.assertEqual(set(cases), set(catalog.DISEASES))
        for index, (code, (symptom, sign)) in enumerate(cases.items()):
            with self.subTest(disease=code):
                day = self.create_patient(index)
                self.select_disease(code)
                self.save_records(day, [symptom, "medication_change"], sign, "relapse" if code == "ms" else "other")
                reports = self.call("GET", "/reports").json()["reports"]
                self.assertCountEqual([row["kind"] for row in reports], ["weekly", "crisis"])
                labels = {item["id"]: item["label"] for item in catalog.catalog_for(code)}
                for report in reports:
                    with self.subTest(kind=report["kind"]):
                        response = self.call("GET", f"/reports/{report['id']}/pdf")
                        self.assertEqual(response.headers["content-type"], "application/pdf")
                        text = document_text(response.content)
                        self.assertIn(catalog.DISEASES[code], text)
                        self.assertIn(f"ponent_{index}", text)
                        self.assertIn(labels[symptom], text)
                        self.assertIn(dict(catalog.signs_for(code))[sign], text)
                        self.assertIn(labels["medication_change"], text)
                        for private in ("DEMO-PRIVAT", "Identitat Reservada", "12345678Z", "privat@example.invalid"):
                            self.assertNotIn(private, text)
                            self.assertNotIn(private.encode(), response.content)
                        for key in (symptom, sign, "medication_change"):
                            self.assertNotRegex(text, rf"\b{key}\b")
                        if code != "ms":
                            combined = " ".join((text, response.headers["content-disposition"],
                                                 report["title"], report["highlight"]))
                            self.assertNotRegex(combined.casefold(), r"esclerosi múltiple|brot|uhthoff")

    def test_reports_generated_before_selection_follow_final_disease(self):
        day = self.create_patient(9)
        self.save_records(day, ["fatigue"], "other", "other")
        original = self.call("GET", "/reports").json()["reports"]
        self.assertEqual(len(original), 2)
        self.select_disease("als")
        for report in original:
            text = document_text(self.call("GET", f"/reports/{report['id']}/pdf").content)
            self.assertIn(catalog.DISEASES["als"], text)
            self.assertNotRegex(text.casefold(), r"esclerosi múltiple|brot")
        listed = self.call("GET", "/reports").json()["reports"]
        self.assertEqual({row["id"] for row in listed}, {row["id"] for row in original})
        self.assertNotIn("brot", str(listed).casefold())
