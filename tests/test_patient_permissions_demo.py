"""Permisos i revocació entre pacient i professional: el que no cobreixen test_community i test_reports."""
import unittest

try:
    from tests.test_community import Base
except ImportError:  # unittest discover -s tests
    from test_community import Base

MEDICATION = {"kind": "renewal", "medication": "Medicació fictícia"}


class PatientPermissionsTests(Base):
    def setUp(self):
        super().setUp()
        self.pro = self.professional()
        self.call("POST", "/auth/demo")
        username = self.call("GET", "/community/me").json()["username"]
        self.invite = {"patient_username": username}
        self.relation = self.call("POST", "/pro/patients", 201, client=self.pro, json=self.invite).json()["id"]
        self.care = f"/care/relations/{self.relation}"
        self.mine = f"/pro/patients/{self.relation}"
        self.call("PUT", self.care, json={"action": "accept"})
        self.share(True)
        self.report = self.call("GET", self.mine + "/reports", client=self.pro).json()["reports"][0]["id"]
        self.request = self.call("POST", self.care + "/medication-requests", 201, json=MEDICATION).json()["id"]

    def share(self, reports):
        self.call("PUT", self.care + "/permissions", json={"reports": reports})

    def reports_closed(self, client, status):
        self.call("GET", self.mine + "/reports", status, client=client)
        self.call("GET", f"{self.mine}/reports/{self.report}/pdf", status, client=client)
        self.call("POST", f"{self.mine}/reports/{self.report}/read", status, client=client)

    def test_unlinked_professional_reaches_nothing(self):
        other = self.professional("DEMO-PROF02", "pau_neuro")
        self.assertEqual(self.call("GET", "/pro/patients", client=other).json(), [])
        self.call("GET", self.mine, 404, client=other)
        self.reports_closed(other, 404)
        self.call("GET", self.care, 404, client=other)
        self.call("POST", self.care + "/messages", 404, client=other, json={"body": "Hola"})
        self.call("GET", self.care + "/medication-requests", 404, client=other)
        self.call("PUT", f"{self.care}/medication-requests/{self.request}", 404, client=other,
                  json={"status": "accepted"})
        self.call("PUT", self.care + "/contact", 404, client=other, json={"preferred": "chat"})

    def test_withdrawing_the_reports_permission_closes_them_again(self):
        self.share(False)
        self.reports_closed(self.pro, 403)

    def test_revocation_closes_reports_chat_medication_and_contact(self):
        self.call("PUT", self.care + "/contact", json={"phone": "+34 600 000 000"})
        self.call("PUT", self.care, client=self.pro, json={"action": "revoke"})
        self.reports_closed(self.pro, 403)
        # Una relació revocada desapareix per a les dues parts: 404 sense detalls, mai 409 que n'insinuï l'estat.
        for client in (self.client, self.pro):
            self.call("GET", self.care, 404, client=client)
            self.call("POST", self.care + "/messages", 404, client=client, json={"body": "Hola"})
            self.call("GET", self.care + "/medication-requests", 404, client=client)
        self.call("POST", self.care + "/medication-requests", 404, json=MEDICATION)
        self.call("PUT", f"{self.care}/medication-requests/{self.request}", 404, client=self.pro,
                  json={"status": "accepted"})
        self.call("PUT", self.care + "/contact", 404, json={"preferred": "chat"})
        self.call("GET", self.mine, 404, client=self.pro)
        self.assertNotIn(self.relation, [row["id"] for row in self.call("GET", "/pro/patients", client=self.pro).json()])
        self.assertNotIn(self.relation, [row["id"] for row in self.call("GET", "/care/relations").json()])

        # Tornar a convidar no recupera res fins que el pacient ho accepti i ho autoritzi.
        again = self.call("POST", "/pro/patients", 201, client=self.pro, json=self.invite).json()
        self.assertEqual(again["status"], "pending")
        self.assertFalse(any(again["permissions"].values()))
        self.assertIsNone(again["patient_contact"])
        self.reports_closed(self.pro, 403)
        self.call("POST", self.care + "/messages", 409, client=self.pro, json={"body": "Hola"})

    def nothing_old_visible(self, status):
        """El que el professional veu del xat i la medicació: res (404 revocada, 409 pendent) o buit (200) en reacceptar."""
        for path in (self.care + "/medication-requests", self.care + "/messages"):
            found = self.call("GET", path, status, client=self.pro)
            if status == 200:
                self.assertEqual(found.json(), [])
        export = self.call("GET", "/export", client=self.pro).json()["community"]
        self.assertEqual((export["care_messages"], export["medication_requests"]), ([], []))
        if status == 404:
            self.call("GET", self.mine, 404, client=self.pro)
            return
        detail = self.call("GET", self.mine, client=self.pro).json()
        self.assertEqual((detail["unread"], detail["open_medication_requests"]), (0, 0))

    def test_old_chat_and_medication_stay_hidden_after_revoking_and_linking_again(self):
        self.call("POST", self.care + "/messages", 201, json={"body": "Missatge fictici"})
        self.assertEqual(len(self.call("GET", self.care + "/medication-requests", client=self.pro).json()), 1)

        self.call("PUT", self.care, json={"action": "revoke"})
        self.nothing_old_visible(404)
        self.call("POST", "/pro/patients", 201, client=self.pro, json=self.invite)
        self.nothing_old_visible(409)
        self.call("PUT", self.care, json={"action": "accept"})
        self.nothing_old_visible(200)
        self.call("PUT", f"{self.care}/medication-requests/{self.request}", 404, client=self.pro,
                  json={"status": "accepted"})
        # El pacient conserva el seu historial.
        history = self.call("GET", "/export").json()["community"]
        self.assertIn("Missatge fictici", [m["body"] for m in history["care_messages"]])
        self.assertIn(self.request, [q["id"] for q in history["medication_requests"]])


if __name__ == "__main__":
    unittest.main()
