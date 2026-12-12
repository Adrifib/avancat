"""Proves API dels canals públics i l'accés clínic per relació."""

from backend.community import admin
from backend.core import catalog

from test_community import Base


class DiseaseCommunityTests(Base):
    def consent(self, client, health):
        self.call("PUT", "/consents", client=client, json={"health": health, "weather": False, "research": False})

    def profile(self, client, disease, complete=True):
        profile = {"complete": complete, "timezone": "Europe/Madrid", "disease": disease}
        self.call("PUT", "/profile", client=client, json=profile)

    def channels(self, client):
        return {row["id"]: row for row in self.call("GET", "/forum/channels", client=client).json()}

    def post(self, client, channel, status, reply_to=None):
        return self.call("POST", f"/forum/channels/{channel}/posts", status, client=client,
                         json={"body": "Missatge de prova", "reply_to": reply_to}).json()

    def test_a_draft_diagnosis_is_not_shared_as_a_confirmed_disease(self):
        doctor = self.professional()
        self.register("DEMO-DRAFT", "boira")
        self.consent(self.client, True)
        self.call("PUT", "/profile",
                  json={"complete": False, "timezone": "Europe/Madrid", "diagnosis": "rrms"})
        invitation = self.call("POST", "/pro/patients", 201, client=doctor,
                               json={"patient_username": "boira"}).json()
        care = f"/care/relations/{invitation['id']}"
        detail = f"/pro/patients/{invitation['id']}"
        self.call("PUT", care, json={"action": "accept"})
        self.call("PUT", care + "/permissions", json={"daily": True})
        draft = self.call("GET", detail, client=doctor).json()
        self.assertIsNone(draft["disease"])
        self.assertIsNone(draft["disease_label"])
        self.complete_patient_profile("parkinson")
        self.assertEqual(self.call("GET", detail, client=doctor).json()["disease"], "parkinson")

    def test_channels_readable_and_messages_and_replies_share_post_permissions(self):
        alias = "DEMO-SMA01"
        patient = self.client
        self.register(alias, "tramuntana")
        self.assertFalse(any(channel["can_post"] for channel in self.channels(patient).values()))
        self.post(patient, "ms", 403)
        self.consent(patient, True)
        self.profile(patient, "sma", complete=False)
        self.post(patient, "sma", 403)
        self.profile(patient, "sma")

        other = self.open_client()
        self.register("DEMO-MG01", "ponent", client=other)
        self.consent(other, True)
        self.profile(other, "mg")
        channels = self.channels(patient)
        self.assertEqual({key for key, row in channels.items() if row["can_post"]}, {"sma"})
        self.assertEqual({key for key, row in self.channels(other).items() if row["can_post"]}, {"mg"})
        for key, label in catalog.DISEASES.items():
            self.assertEqual(channels[key]["name"], label)
            self.call("GET", f"/forum/channels/{key}/posts", client=other)
        for legacy in {"general", "consells", "experiencies", "fora-de-context"}:
            self.assertEqual(self.post(patient, legacy, 403)["code"], "read_only")

        parent = self.post(patient, "sma", 201)
        self.post(patient, "sma", 201, parent["id"])
        self.post(other, "sma", 403, parent["id"])
        self.post(other, "sma", 403)
        self.post(other, "mg", 422, parent["id"])
        public = self.call("GET", "/forum/channels/sma/posts", client=other).json()["posts"]
        for post in public:
            self.assertEqual(set(post["author"]), {"username", "avatar", "badge", "fictitious"})
            self.assertFalse(post["mine"])
        self.assertNotIn("disease", self.call("GET", "/community/me").json())

        self.consent(patient, False)
        self.assertFalse(self.channels(patient)["sma"]["can_post"])
        self.post(patient, "sma", 403, parent["id"])
        self.call("GET", "/forum/channels/sma/posts")
        self.consent(patient, True)
        self.post(patient, "mg", 403)
        self.post(patient, "sma", 201)

    def test_professional_channel_requires_verification_for_posts_and_replies(self):
        pro = self.professional()
        pending = self.open_client()
        self.register("DEMO-PENDING", "mar_pendent", client=pending)
        self.consent(pending, True)
        self.profile(pending, "parkinson")
        self.call("POST", "/community/professional-request", client=pending)
        self.assertFalse(self.channels(pending)["professionals"]["can_post"])
        self.assertFalse(self.channels(pending)["parkinson"]["can_post"])
        self.assertTrue(self.channels(pro)["professionals"]["can_post"])
        parent = self.post(pro, "professionals", 201)
        self.post(pro, "professionals", 201, parent["id"])
        self.post(pro, "parkinson", 403)
        self.post(pending, "professionals", 403, parent["id"])
        self.call("GET", "/forum/channels/professionals/posts", client=pending)

    def test_professional_relation_detail_requires_current_access_and_isolates_patients(self):
        pro_a = self.professional("DEMO-PROF11", "centre_ment")
        pro_b = self.professional("DEMO-PROF12", "centre_nord")
        patient_a = self.client
        self.register("DEMO-PAT11", "maduixa")
        self.consent(patient_a, True)
        self.profile(patient_a, "alzheimer")
        patient_b = self.open_client()
        self.register("DEMO-PAT12", "cirera", client=patient_b)
        self.consent(patient_b, True)
        self.profile(patient_b, "huntington")

        def invite(pro, username):
            return self.call("POST", "/pro/patients", 201, client=pro, json={"patient_username": username}).json()

        def no_disease(view):
            self.assertIsNone(view["disease"])
            self.assertIsNone(view["disease_label"])

        invite_a, invite_b = invite(pro_a, "maduixa"), invite(pro_b, "cirera")
        no_disease(invite_a)
        key_a, key_b = invite_a["id"], invite_b["id"]
        care_a, care_b = f"/care/relations/{key_a}", f"/care/relations/{key_b}"
        path_a, path_b = f"/pro/patients/{key_a}", f"/pro/patients/{key_b}"
        self.call("PUT", care_a + "/permissions", json={"reports": True})
        no_disease(self.call("GET", path_a, client=pro_a).json())
        self.call("PUT", care_a + "/permissions", json={"costs": True})
        no_disease(self.call("PUT", care_a, json={"action": "accept"}).json())
        no_disease(self.call("GET", path_a, client=pro_a).json())
        self.call("PUT", care_a + "/permissions", json={"daily": True})
        daily = self.call("GET", path_a, client=pro_a).json()
        self.assertEqual(daily["disease"], "alzheimer")
        self.assertFalse(daily["reports"]["shared"])
        self.call("PUT", care_b, client=patient_b, json={"action": "accept"})
        self.call("PUT", care_a + "/permissions", json={"reports": True})
        self.call("PUT", care_b + "/permissions", client=patient_b, json={"reports": True})
        self.call("PUT", care_a + "/contact", json={"phone": "+34 601 000 001", "preferred": "phone"})
        self.call("PUT", care_b + "/contact", client=patient_b,
                  json={"phone": "+34 602 000 002", "preferred": "phone"})
        self.call("POST", care_a + "/messages", 201, json={"body": "Missatge privat"})
        medication = self.call("POST", care_a + "/medication-requests", 201,
                               json={"kind": "renewal", "medication": "Prova"}).json()

        for pro, path, key, disease, phone in (
            (pro_a, path_a, key_a, "alzheimer", "+34 601 000 001"),
            (pro_b, path_b, key_b, "huntington", "+34 602 000 002"),
        ):
            listed = self.call("GET", "/pro/patients", client=pro).json()
            self.assertEqual([row["id"] for row in listed], [key])
            detail = self.call("GET", path, client=pro).json()
            self.assertEqual(detail, listed[0])
            self.assertEqual((detail["disease"], detail["disease_label"]), (disease, catalog.DISEASES[disease]))
            self.assertEqual(detail["patient_contact"]["phone"], phone)
            self.assertTrue(detail["reports"]["shared"])
            self.assertTrue(detail["permissions"]["reports"])
            self.assertNotIn("disease", detail["counterpart"])
        for path in (path_a, care_a, care_a + "/messages", care_a + "/medication-requests", path_a + "/reports"):
            self.call("GET", path, 404, client=pro_b)
        self.assertEqual(len(self.call("GET", care_a + "/messages", client=pro_a).json()), 1)
        self.assertEqual(len(self.call("GET", care_a + "/medication-requests", client=pro_a).json()), 1)

        self.consent(patient_a, False)
        detail = self.call("GET", path_a, client=pro_a).json()
        no_disease(detail)
        self.assertFalse(detail["reports"]["shared"])
        self.call("GET", path_a + "/reports", 403, client=pro_a)
        self.consent(patient_a, True)
        self.call("PUT", care_a + "/permissions", json={"reports": False})
        no_disease(self.call("GET", path_a, client=pro_a).json())
        self.call("PUT", care_a + "/permissions", json={"reports": True})
        self.call("PUT", care_a + "/contact", json={})
        self.assertIsNone(self.call("GET", path_a, client=pro_a).json()["patient_contact"])
        self.call("PUT", care_a + "/contact", json={"email": "prova@example.test"})
        self.call("PUT", care_a, json={"action": "revoke"})
        revoked = self.call("GET", path_a, client=pro_a).json()
        no_disease(revoked)
        self.assertIsNone(revoked["patient_contact"])
        self.assertEqual((revoked["unread"], revoked["open_medication_requests"]), (0, 0))
        self.call("GET", care_a + "/messages", 409, client=pro_a)
        self.call("GET", care_a + "/medication-requests", 409, client=pro_a)
        exported = self.call("GET", "/export", client=pro_a).json()["community"]
        self.assertEqual(exported["care_messages"], [])
        self.assertEqual(exported["medication_requests"], [])
        no_disease(invite(pro_a, "maduixa"))
        self.call("PUT", care_a, json={"action": "accept"})
        self.assertEqual(self.call("GET", care_a + "/messages", client=pro_a).json(), [])
        self.assertEqual(self.call("GET", care_a + "/medication-requests", client=pro_a).json(), [])
        self.call("PUT", f"{care_a}/medication-requests/{medication['id']}", 404,
                  client=pro_a, json={"status": "accepted"})
        self.assertEqual(self.call("GET", path_b, client=pro_b).json()["disease"], "huntington")

        key_ab = invite(pro_a, "cirera")["id"]
        self.call("PUT", f"/care/relations/{key_ab}", client=patient_b, json={"action": "accept"})
        listed = {row["id"]: row for row in self.call("GET", "/pro/patients", client=pro_a).json()}
        self.assertEqual(set(listed), {key_a, key_ab})
        no_disease(listed[key_a])
        no_disease(listed[key_ab])
        self.call("PUT", f"/care/relations/{key_ab}/permissions", client=patient_b, json={"episodes": True})
        listed = {row["id"]: row for row in self.call("GET", "/pro/patients", client=pro_a).json()}
        no_disease(listed[key_a])
        self.assertEqual(listed[key_ab]["disease"], "huntington")
        self.assertIsNone(listed[key_ab]["patient_contact"])

        admin.main(["reject", "DEMO-PROF11", "--db", str(self.path)])
        self.call("GET", "/pro/patients", 403, client=pro_a)
        path_ab = f"/care/relations/{key_ab}"
        no_disease(self.call("GET", path_ab, client=pro_a).json())
        self.call("GET", path_ab + "/messages", 403, client=pro_a)
