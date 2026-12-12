"""Informes setmanals i de crisi, signes de brot als episodis i accés dels professionals (docs/reports.md)."""
import json
import unittest
import zlib

try:
    from tests.test_community import Base
except ImportError:  # unittest discover -s tests
    from test_community import Base

CRISIS = {
    "start_at": "2026-12-01T09:00:00+00:00", "end_at": None, "symptoms": ["vision"], "intensity": 1, "impact": 1,
    "notes": "Prova fictícia", "infection": False, "classification": "self_reported",
    "reported_type": "relapse", "type_source": "suspected", "crisis_signs": ["vision_loss", "hearing_loss"],
}


def pdf_text(content):
    """Text dels fluxos comprimits del PDF (per comprovar què s'hi escriu)."""
    chunks = []
    for part in content.split(b"stream\n")[1:]:
        try:
            chunks.append(zlib.decompress(part.split(b"\nendstream")[0]).decode("cp1252"))
        except zlib.error:
            pass
    return "".join(chunks)


class ReportTests(Base):
    def patient(self, alias, username):
        self.register(alias, username)
        self.call("PUT", "/consents", json={"health": True, "weather": False, "research": False})

    def demo(self, client=None):
        return self.call("POST", "/auth/demo", client=client).json()

    def test_demo_has_weekly_and_crisis_reports_newest_first(self):
        session = self.demo()
        listed = self.call("GET", "/reports").json()
        kinds = [item["kind"] for item in listed["reports"]]
        self.assertGreaterEqual(kinds.count("weekly"), 3)
        self.assertEqual(kinds.count("crisis"), 1)
        ends = [item["period_end"] for item in listed["reports"]]
        self.assertEqual(ends, sorted(ends, reverse=True))
        self.assertEqual(listed["shared_with"], ["serra_neurologia"])
        weekly = next(item for item in listed["reports"] if item["kind"] == "weekly")
        result = self.call("GET", f"/reports/{weekly['id']}/pdf")
        self.assertEqual(result.headers["content-type"], "application/pdf")
        self.assertTrue(result.content.startswith(b"%PDF-1.4"))
        text = pdf_text(result.content)
        self.assertIn("INFORME SETMANAL DE CONTINU", text)
        self.assertIn("Fatiga", text)
        # Ni l'àlies d'accés ni el nom privat no surten a l'informe.
        self.assertNotIn(session["user"]["alias"], text)
        self.assertNotIn("Júlia".encode("cp1252").decode("cp1252"), text)
        crisis = next(item for item in listed["reports"] if item["kind"] == "crisis")
        self.assertIn("Pèrdua de visió", crisis["highlight"])
        text = pdf_text(self.call("GET", f"/reports/{crisis['id']}/pdf").content)
        self.assertIn("INFORME DE BROT", text)
        # Una segona consulta no duplica informes.
        self.assertEqual(len(self.call("GET", "/reports").json()["reports"]), len(listed["reports"]))

    def test_crisis_signs_create_update_and_remove_crisis_report(self):
        self.patient("DEMO-REP01", "pacient_rep")
        self.call("POST", "/episodes", 422, json={**CRISIS, "crisis_signs": ["telepathy"]})
        episode = self.call("POST", "/episodes", json=CRISIS).json()
        self.assertEqual(episode["crisis_signs"], ["vision_loss", "hearing_loss"])
        reports = [item for item in self.call("GET", "/reports").json()["reports"] if item["kind"] == "crisis"]
        self.assertEqual(len(reports), 1)
        # Ometre els signes en editar els conserva; canviar-los actualitza l'informe.
        kept = {key: value for key, value in CRISIS.items() if key != "crisis_signs"}
        self.assertEqual(self.call("PUT", f"/episodes/{episode['id']}", json={**kept, "notes": "x"}).json()["crisis_signs"],
                         ["vision_loss", "hearing_loss"])
        self.call("PUT", f"/episodes/{episode['id']}", json={**CRISIS, "crisis_signs": ["balance"]})
        updated = [item for item in self.call("GET", "/reports").json()["reports"] if item["kind"] == "crisis"]
        self.assertEqual((updated[0]["id"], updated[0]["highlight"]), (reports[0]["id"], "Vertigen o pèrdua d’equilibri"))
        # Deixa de ser un brot: l'informe de crisi desapareix.
        self.call("PUT", f"/episodes/{episode['id']}", json={**CRISIS, "reported_type": None, "type_source": None,
                                                              "crisis_signs": None})
        self.assertEqual([item for item in self.call("GET", "/reports").json()["reports"] if item["kind"] == "crisis"], [])

    def test_professional_needs_permission_and_tracks_reads(self):
        pro = self.professional()
        self.demo()
        me = self.call("GET", "/community/me").json()
        invited = self.call("POST", "/pro/patients", 201, client=pro, json={"patient_username": me["username"]}).json()
        path = f"/pro/patients/{invited['id']}/reports"
        self.assertEqual(self.call("GET", path, 403, client=pro).json()["code"], "relation_inactive")
        self.call("PUT", f"/care/relations/{invited['id']}", json={"action": "accept"})
        self.assertEqual(self.call("GET", path, 403, client=pro).json()["code"], "reports_not_shared")
        detail = self.call("GET", f"/pro/patients/{invited['id']}", client=pro).json()
        self.assertEqual((detail["reports"]["shared"], detail["reports"]["reason"]), (False, "reports_not_shared"))

        permissions = {"daily": False, "episodes": False, "predictions": False, "costs": False, "reports": True}
        self.call("PUT", f"/care/relations/{invited['id']}/permissions", json=permissions)
        listed = self.call("GET", path, client=pro).json()
        total = len(listed["reports"])
        self.assertEqual(listed["unread"], total)
        self.assertTrue(all(item["read_at"] is None for item in listed["reports"]))
        first = listed["reports"][0]["id"]
        pdf = self.call("GET", f"{path}/{first}/pdf", client=pro)
        self.assertTrue(pdf.content.startswith(b"%PDF"))
        self.call("POST", f"{path}/{listed['reports'][1]['id']}/read", 204, client=pro)
        again = self.call("GET", path, client=pro).json()
        self.assertEqual(again["unread"], total - 2)
        self.assertEqual(self.call("GET", f"/pro/patients/{invited['id']}", client=pro).json()["reports"]["unread"], total - 2)
        # Les lectures d'un professional no són les d'un altre, i un tercer no hi té accés.
        other = self.professional("DEMO-PROF02", "roure_neuro")
        self.call("GET", path, 404, client=other)
        self.call("GET", f"{path}/{first}/pdf", 404, client=other)
        # El pacient no pot fer servir les rutes professionals.
        self.call("GET", path, 403)

        self.call("PUT", "/consents", json={"health": False, "weather": False, "research": False})
        self.assertEqual(self.call("GET", path, 403, client=pro).json()["code"], "health_consent_revoked")
        self.call("GET", "/reports", 403)

    def test_patient_cannot_read_someone_elses_report(self):
        self.demo()
        report = self.call("GET", "/reports").json()["reports"][0]["id"]
        other = self.open_client()
        self.demo(client=other)
        self.call("GET", f"/reports/{report}/pdf", 404, client=other)

    def test_relapse_counts_for_predictor_suggestion(self):
        from backend.forecast import service

        self.patient("DEMO-REP02", "pacient_rep2")
        self.call("POST", "/episodes", json=CRISIS)
        with self.db() as conn:
            user_id = conn.execute("SELECT user_id FROM public_profiles WHERE username = 'pacient_rep2'").fetchone()[0]
            from datetime import UTC, datetime
            episodes = service._qualifying_episodes(conn, user_id, datetime(2026, 12, 2, tzinfo=UTC))
        self.assertEqual(len(episodes), 1)


class AvatarTests(Base):
    PNG = ("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

    def test_upload_serve_and_remove_avatar(self):
        self.register("DEMO-AV01", "lluna_av")
        self.complete_patient_profile()
        self.call("PUT", "/community/me/avatar", 422, json={"image": "data:image/png;base64,PHN2Zz48L3N2Zz4="})
        self.call("PUT", "/community/me/avatar", 422, json={"image": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="})
        me = self.call("PUT", "/community/me/avatar", json={"image": self.PNG}).json()
        self.assertTrue(me["avatar"].startswith("/api/v1/community/avatars/lluna_av?v="))
        image = self.call("GET", "/community/avatars/LLUNA_AV")
        self.assertEqual(image.headers["content-type"], "image/png")
        self.assertTrue(image.content.startswith(b"\x89PNG"))
        post = self.call("POST", "/forum/channels/ms/posts", 201, json={"body": "Hola"}).json()
        self.assertEqual(post["author"]["avatar"], me["avatar"])
        self.assertIsNone(self.call("DELETE", "/community/me/avatar").json()["avatar"])
        self.call("GET", "/community/avatars/lluna_av", 404)

    def test_avatar_needs_username(self):
        self.register("DEMO-AV02")
        self.assertEqual(self.call("PUT", "/community/me/avatar", 403, json={"image": self.PNG}).json()["code"],
                         "username_required")


if __name__ == "__main__":
    unittest.main()
