"""Recorregut HTTP complet d'una fluctuació de fatiga/cansament a les vuit patologies.

Crea i edita l'episodi per l'API, genera l'informe setmanal real i en llegeix el PDF. Comprova l'etiqueta
del tipus per malaltia, que una fluctuació sense signes no és un brot ni genera informe d'episodi, que
l'edició arriba a l'informe i que les notes lliures no surten mai de l'episodi del pacient.
"""
from datetime import date, timedelta
import json
import unittest

from backend.core import catalog

try:
    from tests.test_reports import Base
    from tests.test_patologies_reports import document_text
except ImportError:
    from test_reports import Base
    from test_patologies_reports import document_text

PRIVATE = ("Identitat Fictícia", "99999999R", "nota-privada@example.invalid")
NOTES = "Nota privada: " + ", ".join(PRIVATE)


class FatigueJourney(Base):
    def patient(self, index, disease):
        self.client.cookies.clear()
        self.register(f"DEMO-FATIGA{index}", f"cansament_{index}", name=PRIVATE[0])
        session = self.call("PUT", "/consents", json={"health": True, "weather": False, "research": False}).json()
        profile = self.call("PUT", "/profile", json={"complete": True, "timezone": "UTC", "disease": disease}).json()
        self.assertEqual(profile["profile"]["disease"], disease)
        today = date.fromisoformat(session["today"])
        return today - timedelta(days=today.weekday() + 7)

    def weekly_text(self):
        reports = self.call("GET", "/reports").json()["reports"]
        self.assertEqual([row["kind"] for row in reports], ["weekly"], "Una fluctuació sense signes no genera informe d'episodi")
        report = reports[0]
        response = self.call("GET", f"/reports/{report['id']}/pdf")
        self.assertEqual(response.headers["content-type"], "application/pdf")
        self.assertIn("informe-setmanal-", response.headers["content-disposition"])
        return report, response, document_text(response.content)

    def test_fatigue_episode_create_edit_and_weekly_pdf(self):
        self.assertEqual(len(catalog.DISEASES), 8)
        for index, disease in enumerate(catalog.DISEASES):
            with self.subTest(disease=disease):
                monday = self.patient(index, disease)
                for offset in range(3):
                    day = monday + timedelta(days=offset)
                    self.call("PUT", f"/daily/{day}", json={"values": {"fatigue": 2}, "usual": False, "worsening": True})
                created = self.call("POST", "/episodes", json={
                    "start_at": f"{monday + timedelta(days=1)}T09:00:00Z", "symptoms": ["fatigue"], "intensity": 1,
                    "impact": 1, "classification": "self_reported", "reported_type": "fatigue",
                    "type_source": "self_reported", "notes": NOTES,
                }).json()
                self.assertEqual(created["reported_type"], "fatigue")
                self.assertEqual(created["notes"], NOTES, "El pacient conserva les seves notes")

                expected = "Fluctuació de fatiga" if disease == "ms" else "Fluctuació de cansament"
                self.assertIn(created["id"], {row["id"] for row in self.call("GET", "/episodes").json()})
                edited = self.call("PUT", f"/episodes/{created['id']}", json={
                    "start_at": created["start_at"], "end_at": f"{monday + timedelta(days=2)}T18:00:00Z",
                    "symptoms": ["fatigue"], "intensity": 3, "impact": 2, "classification": "self_reported",
                    "reported_type": "fatigue", "type_source": "clinician_reported", "notes": NOTES + " (editada)",
                }).json()
                self.assertEqual(edited["intensity"], 3)
                self.assertEqual(edited["type_source"], "clinician_reported")
                # L'informe setmanal es genera en demanar-lo (setmana tancada) i és una instantània: es demana després d'editar.
                report, response, text = self.weekly_text()
                self.assertIn(expected, text)
                self.assertIn("3/3 · 2/3", text, "L'informe ha de reflectir l'episodi editat")
                self.assertNotIn("1/3 · 1/3", text)
                self.assertIn("indicat per l’equip sanitari", text)

                listing = json.dumps(self.call("GET", "/reports").json(), ensure_ascii=False)
                with self.db() as conn:
                    stored = " ".join(row[0] for row in conn.execute("SELECT data FROM reports"))
                for private in (*PRIVATE, "Nota privada", f"DEMO-FATIGA{index}"):
                    self.assertNotIn(private, text)
                    self.assertNotIn(private.encode(), response.content)
                    self.assertNotIn(private, listing)
                    self.assertNotIn(private, stored, "Les notes no es copien a l'informe desat")
                if disease != "ms":
                    combined = " ".join((text, response.headers["content-disposition"], report["title"], report["highlight"] or ""))
                    self.assertNotRegex(combined.casefold(), r"esclerosi múltiple|\bbrot\b|pseudobrot|uhthoff")
                    self.assertIn(catalog.DISEASES[disease], text)


if __name__ == "__main__":
    unittest.main()
