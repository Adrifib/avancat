"""Proves API dels canals públics i l'accés clínic per relació."""

import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from unittest import mock

from backend.community import admin, store
from backend.core import catalog

from test_community import Base

OPEN = {"general", "consells", "experiencies", "fora-de-context"}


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
        # Sense enquesta: escriu als canals oberts, però a cap canal de malaltia ni al de professionals.
        self.assertEqual({key for key, row in self.channels(patient).items() if row["can_post"]}, OPEN)
        self.post(patient, "ms", 403)
        self.post(patient, "professionals", 403)
        self.consent(patient, True)
        self.profile(patient, "sma", complete=False)
        self.post(patient, "sma", 403)
        self.profile(patient, "sma")

        other = self.open_client()
        self.register("DEMO-MG01", "ponent", client=other)
        self.consent(other, True)
        self.profile(other, "mg")
        channels = self.channels(patient)
        self.assertEqual({key for key, row in channels.items() if row["can_post"]}, OPEN | {"sma"})
        self.assertEqual({key for key, row in self.channels(other).items() if row["can_post"]}, OPEN | {"mg"})
        for key, label in catalog.DISEASES.items():
            self.assertEqual(channels[key]["name"], label)
            self.call("GET", f"/forum/channels/{key}/posts", client=other)
        for shared in sorted(OPEN):
            opened = self.post(patient, shared, 201)
            self.post(other, shared, 201, opened["id"])  # qualsevol pacient hi respon
        self.assertEqual(self.post(patient, "professionals", 403)["code"], "professional_only")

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
        admin.main(["pending", "DEMO-PENDING", "--db", str(self.path)])
        # Un professional pendent només llegeix; un de verificat escriu a tots els canals.
        self.assertFalse(any(row["can_post"] for row in self.channels(pending).values()))
        self.assertTrue(all(row["can_post"] for row in self.channels(pro).values()))
        parent = self.post(pro, "professionals", 201)
        self.post(pro, "professionals", 201, parent["id"])
        disease = self.post(pro, "parkinson", 201)
        self.post(pro, "parkinson", 201, disease["id"])
        self.post(pro, "general", 201)
        self.post(pending, "professionals", 403, parent["id"])
        self.assertEqual(self.post(pending, "parkinson", 403)["code"], "disease_channel_only")
        self.assertEqual(self.post(pending, "general", 403)["code"], "read_only")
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
        # Revocada: desapareix per a les dues parts, sense fitxa, xat, peticions ni informes.
        for path in (path_a, care_a, care_a + "/messages", care_a + "/medication-requests"):
            self.call("GET", path, 404, client=pro_a)
        # Els informes són d'un altre mòdul: deneguen sense dades.
        self.assertEqual(self.call("GET", path_a + "/reports", 403, client=pro_a).json()["code"], "relation_inactive")
        self.assertEqual(self.call("GET", "/pro/patients", client=pro_a).json(), [])
        self.assertEqual(self.call("GET", "/care/relations").json(), [])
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


    def relink_with_clock(self, clock, suffix):
        """Vincula, escriu, revoca i reaccepta amb el rellotge de la comunitat controlat."""
        doctor = self.professional(f"DEMO-PROFC{suffix}", f"rellotge_{suffix.lower()}")
        self.register(f"DEMO-PATC{suffix}", f"pacient_{suffix.lower()}")
        self.complete_patient_profile("ms")
        with mock.patch.object(store, "now", clock):
            key = self.call("POST", "/pro/patients", 201, client=doctor,
                            json={"patient_username": f"pacient_{suffix.lower()}"}).json()["id"]
            care, detail = f"/care/relations/{key}", f"/pro/patients/{key}"
            self.call("PUT", care, json={"action": "accept"})
            self.call("POST", care + "/messages", 201, json={"body": "Missatge antic"})
            old = self.call("POST", care + "/medication-requests", 201,
                            json={"kind": "renewal", "medication": "Antic"}).json()
            self.assertEqual(self.call("GET", detail, client=doctor).json()["unread"], 1)
            self.call("PUT", care, json={"action": "revoke"})
            self.call("GET", care + "/messages", 404, client=doctor)
            self.call("GET", care + "/medication-requests", 404, client=doctor)
            self.call("POST", care + "/messages", 404, client=doctor, json={"body": "No"})
            self.call("PUT", f"{care}/medication-requests/{old['id']}", 404, client=doctor,
                      json={"status": "accepted"})
            self.call("POST", "/pro/patients", 201, client=doctor,
                      json={"patient_username": f"pacient_{suffix.lower()}"})
            self.call("PUT", care, json={"action": "accept"})

            self.assertEqual(self.call("GET", care + "/messages", client=doctor).json(), [])
            self.assertEqual(self.call("GET", care + "/medication-requests", client=doctor).json(), [])
            view = self.call("GET", detail, client=doctor).json()
            self.assertEqual((view["unread"], view["open_medication_requests"]), (0, 0))
            self.call("PUT", f"{care}/medication-requests/{old['id']}", 404, client=doctor,
                      json={"status": "accepted"})
            exported = self.call("GET", "/export", client=doctor).json()["community"]
            self.assertEqual((exported["care_messages"], exported["medication_requests"]), ([], []))

            self.call("POST", care + "/messages", 201, json={"body": "Missatge nou"})
            new = self.call("POST", care + "/medication-requests", 201,
                            json={"kind": "renewal", "medication": "Nou"}).json()
            self.assertEqual(self.call("GET", detail, client=doctor).json()["unread"], 1)
            self.assertEqual([m["body"] for m in self.call("GET", care + "/messages", client=doctor).json()],
                             ["Missatge nou"])
            self.assertEqual([q["id"] for q in self.call("GET", care + "/medication-requests",
                                                          client=doctor).json()], [new["id"]])
            self.call("PUT", f"{care}/medication-requests/{new['id']}", client=doctor,
                      json={"status": "accepted"})
            exported = self.call("GET", "/export", client=doctor).json()["community"]
            self.assertEqual([m["body"] for m in exported["care_messages"]], ["Missatge nou"])
            self.assertEqual([q["id"] for q in exported["medication_requests"]], [new["id"]])

            history = self.call("GET", "/export").json()["community"]
            self.assertEqual(sorted(m["body"] for m in history["care_messages"]), ["Missatge antic", "Missatge nou"])
            self.assertEqual(len(history["medication_requests"]), 2)
            # El xat del pacient, com abans, mostra el vincle actual; l'historial complet es conserva a l'export.
            self.assertEqual([m["body"] for m in self.call("GET", care + "/messages").json()], ["Missatge nou"])

    def test_relink_hides_old_history_with_a_stopped_clock(self):
        fixed = datetime(2026, 12, 12, 12, 0, tzinfo=UTC).isoformat()
        self.relink_with_clock(lambda: fixed, "FIX")

    def test_relink_hides_old_history_when_the_clock_goes_back(self):
        ticks = iter(range(10_000))
        start = datetime(2026, 12, 12, 12, 0, tzinfo=UTC)

        def backwards():
            return (start - timedelta(milliseconds=next(ticks) * 30_000 // 50)).isoformat()

        self.relink_with_clock(backwards, "BACK")

    def test_legacy_rows_before_the_current_link_stay_hidden(self):
        doctor = self.professional("DEMO-PROFLEG", "legacy_metgessa")
        self.register("DEMO-PATLEG", "pacient_legacy")
        self.complete_patient_profile("ms")
        key = self.call("POST", "/pro/patients", 201, client=doctor,
                        json={"patient_username": "pacient_legacy"}).json()["id"]
        care = f"/care/relations/{key}"
        self.call("PUT", care, json={"action": "accept"})
        self.call("POST", care + "/messages", 201, json={"body": "Abans"})
        # closing() tanca la connexió (a Windows, si no, dema.db queda bloquejat: WinError 32);
        # el «with conn» intern conserva el commit/rollback de la transacció.
        with closing(sqlite3.connect(self.path)) as conn, conn:
            conn.execute("UPDATE care_relations SET requested_at = '2999-01-01T00:00:00+00:00' WHERE id = ?", (key,))
            for table in ("care_messages", "medication_requests"):
                conn.execute(f"ALTER TABLE {table} DROP COLUMN generation")
            conn.execute("ALTER TABLE care_relations DROP COLUMN link_generation")
        patient, pro = self.open_client(), self.open_client()
        self.call("POST", "/auth/login", client=patient,
                  json={"alias": "DEMO-PATLEG", "password": "contrasenya fictícia"})
        self.call("POST", "/pro/auth/login", client=pro,
                  json={"username": "legacy_metgessa", "password": "contrasenya fictícia"})
        self.assertEqual([m["body"] for m in self.call("GET", "/export", client=patient).json()["community"]
                          ["care_messages"]], ["Abans"])
        self.assertEqual(self.call("GET", care + "/messages", client=pro).json(), [])
        self.assertEqual(self.call("GET", f"/pro/patients/{key}", client=pro).json()["unread"], 0)
        self.call("POST", care + "/messages", 201, client=patient, json={"body": "Després"})
        self.assertEqual([m["body"] for m in self.call("GET", care + "/messages", client=pro).json()], ["Després"])
