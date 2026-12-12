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
        for client in (self.client, self.pro):
            self.call("POST", self.care + "/messages", 409, client=client, json={"body": "Hola"})
        self.call("POST", self.care + "/medication-requests", 409, json=MEDICATION)
        self.call("PUT", f"{self.care}/medication-requests/{self.request}", 409, client=self.pro,
                  json={"status": "accepted"})
        self.call("PUT", self.care + "/contact", 409, json={"preferred": "chat"})
        self.assertIsNone(self.call("GET", self.mine, client=self.pro).json()["patient_contact"])

        # Tornar a convidar no recupera res fins que el pacient ho accepti i ho autoritzi.
        again = self.call("POST", "/pro/patients", 201, client=self.pro, json=self.invite).json()
        self.assertFalse(any(again["permissions"].values()))
        self.assertIsNone(again["patient_contact"])
        self.reports_closed(self.pro, 403)

    @unittest.expectedFailure  # pendent a community: list_medication fa servir own_relation
    def test_revoked_professional_cannot_list_medication(self):
        self.call("PUT", self.care, json={"action": "revoke"})
        self.call("GET", self.care + "/medication-requests", 409, client=self.pro)


if __name__ == "__main__":
    unittest.main()
