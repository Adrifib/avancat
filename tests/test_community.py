"""Comunidad, roles, username, relaciones paciente–profesional y foro (docs/forum.md)."""
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.community import admin, store
from backend.community.usernames import contains_name, problem
from backend.core.catalog import DISEASES

OPEN_CHANNELS = {"general", "consells", "experiencies", "fora-de-context"}


class UsernameRules(unittest.TestCase):
    def test_format_reserved_and_identifiers(self):
        for good in ("marta", "Marta_92", "drama", "modesta", "convidat_1234", "lluna.b"):
            self.assertIsNone(problem(good), good)
        for bad in ("ma", "1abc", "julia..x", "julia_", "júlia", "amb espai", "a" * 21, "x@y", None):
            self.assertEqual(problem(bad), "format", bad)
        for reserved in ("admin", "Admins", "dra_serra", "dr.who", "doctorhouse", "metge", "infermera_1", "dema", "suport"):
            self.assertEqual(problem(reserved), "reserved", reserved)
        for identifier in ("x1234567l", "a12345678z"):
            self.assertEqual(problem(identifier), "identifier", identifier)

    def test_real_name_detection(self):
        self.assertTrue(contains_name("Julia_88", "Júlia Puig"))
        self.assertTrue(contains_name("lluna.puig", "Anna Puig"))
        self.assertFalse(contains_name("lluna", "Anna Puig"))


class Base(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "dema.db"
        self.client = self.open_client()

    def open_client(self):
        return self.enterContext(TestClient(create_app(self.path)))

    def call(self, method, path, status=200, client=None, **kwargs):
        result = (client or self.client).request(method, "/api/v1" + path, **kwargs)
        self.assertEqual(result.status_code, status, result.text)
        return result

    def register(self, alias, username=None, client=None, status=200, name="Prova"):
        body = {"alias": alias, "password": "contrasenya fictícia", "name": name}
        if username is not None:
            body["username"] = username
        return self.call("POST", "/auth/register", status, client=client, json=body)

    def complete_patient_profile(self, disease="ms", client=None):
        self.call("PUT", "/consents", client=client, json={"health": True, "weather": False, "research": False})
        self.call("PUT", "/profile", client=client,
                  json={"complete": True, "timezone": "Europe/Madrid", "disease": disease})

    def db(self):
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return closing(conn)

    def verify(self, alias):
        admin.main(["verify", alias, "--db", str(self.path)])

    def professional(self, alias="DEMO-PROF01", username="lluna_neuro"):
        """El rol professional només el dona l'eina administrativa, mai l'app."""
        client = self.open_client()
        self.register(alias, username, client=client)
        self.verify(alias)
        return client

    def pending_professional(self, alias="DEMO-PROF02", username="pendent_x"):
        client = self.open_client()
        self.register(alias, username, client=client)
        admin.main(["pending", alias, "--db", str(self.path)])
        return client



class CommunityTests(Base):
    # --- Registro y username -----------------------------------------------------------------

    def test_register_with_username_and_case_insensitive_uniqueness(self):
        self.register("DEMO-USER01", "Marta_92")
        me = self.call("GET", "/community/me").json()
        self.assertEqual(me, {"username": "Marta_92", "role": "patient", "verification": None, "badge": None,
                              "fictitious": False, "can_post_professional": False, "avatar": None})
        other = self.open_client()
        taken = self.register("DEMO-USER02", "marta_92", client=other, status=409).json()
        self.assertEqual(taken["code"], "taken")
        # La cuenta no se ha creado: el alias sigue libre.
        self.register("DEMO-USER02", "marta_93", client=other)
        check = self.call("GET", "/community/username-check", client=other, params={"username": "MARTA_92"}).json()
        self.assertEqual(check["available"], False)
        self.assertEqual(check["code"], "taken")
        own = self.call("GET", "/community/username-check", params={"username": "marta_92"}).json()
        self.assertTrue(own["available"])

    def test_register_rejects_reserved_invalid_real_name_and_role_fields(self):
        self.assertEqual(self.register("DEMO-USER01", "dra_falsa", status=422).json()["code"], "reserved")
        self.assertEqual(self.register("DEMO-USER01", "no vàlid", status=422).json()["code"], "format")
        self.assertEqual(self.register("DEMO-USER01", "anna_x", name="Anna Puig", status=422).json()["code"], "identifier")
        with self.db() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM users").fetchone()[0], 0)
        body = {"alias": "DEMO-USER01", "password": "contrasenya fictícia", "name": "Prova", "role": "professional"}
        self.call("POST", "/auth/register", 422, json=body)
        body = {**body, "verification": "verified"}
        body.pop("role")
        self.call("POST", "/auth/register", 422, json=body)

    def test_username_from_profile_and_changes(self):
        self.register("DEMO-USER01")
        self.assertIsNone(self.call("GET", "/community/me").json()["username"])
        self.call("PUT", "/community/me", json={"username": "lluna"})
        self.call("PUT", "/community/me", json={"username": "Lluna"})  # mateix nom, una altra grafia
        self.assertEqual(self.call("GET", "/community/me").json()["username"], "Lluna")
        self.assertEqual(self.call("PUT", "/community/me", 422, json={"username": "admin"}).json()["code"], "reserved")
        self.call("PUT", "/community/me", 422, json={"username": "lluna", "role": "professional"})

    def test_patient_cannot_change_role_from_the_app(self):
        self.register("DEMO-USER01", "lluna")
        before = self.call("GET", "/community/me").json()
        for _ in range(2):
            denied = self.call("POST", "/community/professional-request", 403).json()
            self.assertEqual(denied["code"], "role_change_forbidden")
        self.assertEqual(self.call("GET", "/community/me").json(), before)
        self.assertEqual((before["role"], before["verification"], before["badge"]), ("patient", None, None))
        # Cap camp de rol s'accepta en cap formulari del perfil.
        for body in ({"username": "lluna", "role": "professional"}, {"username": "lluna", "verification": "verified"}):
            self.call("PUT", "/community/me", 422, json=body)
        self.call("POST", "/forum/channels/professionals/posts", 403, json={"body": "Hola"})
        self.call("GET", "/pro/me", 403)
        self.call("GET", "/pro/patients", 403)
        with self.db() as conn:
            self.assertIsNone(conn.execute("""
                SELECT r.role FROM account_roles r JOIN users u ON u.id = r.user_id
                WHERE u.alias = 'DEMO-USER01' AND r.role = 'professional'
            """).fetchone())
        # Un professional rebutjat tampoc es pot tornar a promocionar des de l'app.
        admin.main(["reject", "DEMO-USER01", "--db", str(self.path)])
        self.call("POST", "/community/professional-request", 403)
        self.assertEqual(self.call("GET", "/community/me").json()["verification"], "rejected")
        self.call("POST", "/forum/channels/professionals/posts", 403, json={"body": "Hola"})
        # Només l'eina administrativa verifica; la web professional es conserva.
        self.verify("DEMO-USER01")
        me = self.call("GET", "/community/me").json()
        self.assertEqual((me["badge"], me["can_post_professional"]), ("verified_professional", True))
        self.assertEqual(self.call("GET", "/pro/me").json()["badge"], "verified_professional")

    # --- Foro --------------------------------------------------------------------------------

    def test_channels_and_posting_rules(self):
        self.register("DEMO-USER01")
        channels = self.call("GET", "/forum/channels").json()
        self.assertEqual([c["id"] for c in channels],
                         ["general", "consells", "experiencies", "professionals", "fora-de-context", *DISEASES])
        self.assertEqual([c["id"] for c in channels if c["professional_only"]], ["professionals"])
        self.assertFalse(any(c["can_post"] for c in channels))
        denied = self.call("POST", "/forum/channels/ms/posts", 403, json={"body": "Hola"}).json()
        self.assertEqual(denied["code"], "username_required")
        self.call("PUT", "/community/me", json={"username": "lluna"})
        denied = self.call("POST", "/forum/channels/ms/posts", 403, json={"body": "Hola"}).json()
        self.assertEqual(denied["code"], "disease_channel_only")
        self.complete_patient_profile()
        channels = {c["id"]: c for c in self.call("GET", "/forum/channels").json()}
        self.assertEqual({key for key, channel in channels.items() if channel["can_post"]}, OPEN_CHANNELS | {"ms"})
        for key in sorted(OPEN_CHANNELS):
            post = self.call("POST", f"/forum/channels/{key}/posts", 201, json={"body": "Hola"}).json()
            self.call("POST", f"/forum/channels/{key}/posts", 201, json={"body": "Resposta", "reply_to": post["id"]})
        self.assertEqual(self.call("POST", "/forum/channels/als/posts", 403,
                                   json={"body": "Hola"}).json()["code"], "disease_channel_only")
        self.call("GET", "/forum/channels/als/posts")
        self.assertEqual(self.call("POST", "/forum/channels/professionals/posts", 403,
                                   json={"body": "Hola"}).json()["code"], "professional_only")
        self.call("GET", "/forum/channels/professionals/posts")
        self.call("POST", "/forum/channels/ms/posts", 422, json={"body": "   "})
        self.call("POST", "/forum/channels/ms/posts", 422, json={"body": "x" * 2001})
        self.call("POST", "/forum/channels/inexistent/posts", 404, json={"body": "Hola"})
        self.call("GET", "/forum/channels/inexistent/posts", 404)

    def test_posts_show_only_public_author_and_replies(self):
        self.register("DEMO-USER01", "lluna", name="Anna Secreta")
        self.complete_patient_profile()
        post = self.call("POST", "/forum/channels/ms/posts", 201, json={"body": "<b>Hola</b> a tothom"}).json()
        self.assertEqual(post["body"], "<b>Hola</b> a tothom")  # text pla, la UI no interpreta HTML
        self.assertEqual(post["author"], {"username": "lluna", "badge": None, "fictitious": False, "avatar": None})
        self.assertTrue(post["mine"])
        other = self.open_client()
        self.register("DEMO-USER02", "pau", client=other)
        self.complete_patient_profile(client=other)
        reply = self.call("POST", "/forum/channels/ms/posts", 201, client=other,
                          json={"body": "Hola!", "reply_to": post["id"]}).json()
        self.assertEqual(reply["reply_to"], post["id"])
        self.call("POST", "/forum/channels/als/posts", 403, client=other,
                  json={"body": "Hola!", "reply_to": post["id"]})
        self.call("POST", "/forum/channels/professionals/posts", 422, client=self.professional(),
                  json={"body": "Hola!", "reply_to": post["id"]})
        page = self.call("GET", "/forum/channels/ms/posts", client=other).json()
        self.assertEqual([p["id"] for p in page["posts"]], [reply["id"], post["id"]])
        self.assertEqual([p["mine"] for p in page["posts"]], [True, False])
        text = str(page)
        for private in ("DEMO-USER01", "Anna", "Secreta", "alias", "user_id", "author_id"):
            self.assertNotIn(private, text)

    def test_pagination_and_delete_own_only(self):
        self.register("DEMO-USER01", "lluna")
        self.complete_patient_profile()
        ids = [self.call("POST", "/forum/channels/ms/posts", 201, json={"body": f"Missatge {n}"}).json()["id"]
               for n in range(5)]
        first = self.call("GET", "/forum/channels/ms/posts", params={"limit": 2}).json()
        self.assertEqual(len(first["posts"]), 2)
        second = self.call("GET", "/forum/channels/ms/posts",
                           params={"limit": 2, "before": first["next_before"]}).json()
        self.assertEqual(len(second["posts"]), 2)
        self.assertTrue(set(p["id"] for p in first["posts"]).isdisjoint(p["id"] for p in second["posts"]))
        other = self.open_client()
        self.register("DEMO-USER02", "pau", client=other)
        self.call("DELETE", f"/forum/posts/{ids[0]}", 404, client=other)
        self.call("DELETE", f"/forum/posts/{ids[0]}", 204)
        self.call("DELETE", f"/forum/posts/{ids[0]}", 404)

    def test_verified_professional_posts_with_badge(self):
        prof = self.professional()
        post = self.call("POST", "/forum/channels/professionals/posts", 201, client=prof,
                         json={"body": "Informació fictícia"}).json()
        self.assertEqual(post["author"]["badge"], "verified_professional")

    def test_demo_account_gets_guest_username_and_fictitious_community(self):
        session = self.call("POST", "/auth/demo").json()
        me = self.call("GET", "/community/me").json()
        self.assertRegex(me["username"], r"^convidat_\d{4}$")
        posts = self.call("GET", "/forum/channels/professionals/posts").json()["posts"]
        self.assertTrue(posts)
        self.assertTrue(all(p["author"]["fictitious"] and p["author"]["badge"] == "verified_professional" for p in posts))
        self.assertTrue(all("fictici" in p["body"] for p in posts))
        # Sembrar és idempotent.
        self.call("POST", "/auth/demo", client=self.open_client())
        with self.db() as conn:
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM users WHERE alias LIKE 'DEMO-PROF%'").fetchone()[0], 2)
            # No es pot iniciar sessió amb les cuentas sembradas (sense contrasenya).
            self.assertIsNone(conn.execute("SELECT password_hash FROM users WHERE alias = 'DEMO-PROFSERRA'").fetchone()[0])
        self.assertTrue(session["user"]["demo"])

    # --- Relaciones --------------------------------------------------------------------------

    def test_care_relation_lifecycle_and_permissions(self):
        prof = self.professional()
        self.register("DEMO-PAT01", "pacient_a")
        self.call("POST", "/care/relations", 404, json={"professional_username": "no_existeix"})
        unverified = self.pending_professional()
        self.call("POST", "/care/relations", 404, json={"professional_username": "pendent_x"})
        # Un professional (encara que pendent) no pot fer de pacient.
        self.call("POST", "/care/relations", 403, client=unverified, json={"professional_username": "lluna_neuro"})

        relation = self.call("POST", "/care/relations", 201, json={"professional_username": "LLUNA_NEURO"}).json()
        self.assertEqual(relation["status"], "pending")
        self.assertEqual(relation["my_side"], "patient")
        self.assertEqual(relation["counterpart"]["badge"], "verified_professional")
        self.assertEqual(relation["permissions"],
                         {"daily": False, "episodes": False, "predictions": False, "costs": False, "reports": False})
        self.call("POST", "/care/relations", 409, json={"professional_username": "lluna_neuro"})
        # El pacient no pot acceptar la seva pròpia sol·licitud; un tercer no la veu.
        self.call("PUT", f"/care/relations/{relation['id']}", 409, json={"action": "accept"})
        self.call("PUT", f"/care/relations/{relation['id']}", 404, client=unverified, json={"action": "accept"})

        seen = self.call("GET", "/care/relations", client=prof).json()
        self.assertEqual(seen[0]["my_side"], "professional")
        self.assertEqual(seen[0]["counterpart"], {"username": "pacient_a", "badge": None, "fictitious": False, "avatar": None})
        active = self.call("PUT", f"/care/relations/{relation['id']}", client=prof, json={"action": "accept"}).json()
        self.assertEqual(active["status"], "active")
        self.assertIsNotNone(active["accepted_at"])

        self.call("PUT", f"/care/relations/{relation['id']}/permissions", 403, client=prof, json={"daily": True})
        self.call("PUT", f"/care/relations/{relation['id']}/permissions", 422, json={"daily": True, "everything": True})
        granted = self.call("PUT", f"/care/relations/{relation['id']}/permissions", json={"daily": True}).json()
        self.assertTrue(granted["permissions"]["daily"])
        self.assertFalse(granted["permissions"]["costs"])

        revoked = self.call("PUT", f"/care/relations/{relation['id']}", json={"action": "revoke"}).json()
        self.assertEqual(revoked["status"], "revoked")
        self.assertIsNotNone(revoked["revoked_at"])
        self.assertFalse(any(revoked["permissions"].values()))
        self.call("PUT", f"/care/relations/{relation['id']}/permissions", 404, json={"daily": True})
        self.call("PUT", f"/care/relations/{relation['id']}", 404, json={"action": "revoke"})
        again = self.call("POST", "/care/relations", 201, json={"professional_username": "lluna_neuro"}).json()
        self.assertEqual((again["id"], again["status"], again["permissions"]["daily"]), (relation["id"], "pending", False))
        rejected = self.call("PUT", f"/care/relations/{relation['id']}", client=prof, json={"action": "reject"}).json()
        self.assertEqual(rejected["status"], "rejected")
        for client in (self.client, prof):
            self.assertEqual(self.call("GET", "/care/relations", client=client).json(), [])
            self.call("GET", f"/care/relations/{relation['id']}", 404, client=client)
        self.assertEqual(self.call("GET", "/pro/patients", client=prof).json(), [])
        self.call("GET", f"/pro/patients/{relation['id']}", 404, client=prof)
        self.call("PUT", f"/care/relations/{relation['id']}", 404, client=prof, json={"action": "accept"})
        self.call("PUT", f"/care/relations/{relation['id']}/contact", 404, json={"preferred": "chat"})
        # L'historial propi es conserva a l'exportació.
        exported = self.call("GET", "/export").json()["community"]
        self.assertEqual([item["status"] for item in exported["relations"]], ["rejected"])

    def test_many_to_many(self):
        prof_a = self.professional("DEMO-PROF01", "lluna_neuro")
        self.professional("DEMO-PROF02", "pau_neuro")
        self.register("DEMO-PAT01", "pacient_a")
        for username in ("lluna_neuro", "pau_neuro"):
            self.call("POST", "/care/relations", 201, json={"professional_username": username})
        other = self.open_client()
        self.register("DEMO-PAT02", "pacient_b", client=other)
        self.call("POST", "/care/relations", 201, client=other, json={"professional_username": "lluna_neuro"})
        self.assertEqual(len(self.call("GET", "/care/relations").json()), 2)
        self.assertEqual(len(self.call("GET", "/care/relations", client=prof_a).json()), 2)

    # --- Exportación y baja ------------------------------------------------------------------

    def test_export_and_account_deletion_cascade(self):
        self.professional()
        self.register("DEMO-PAT01", "pacient_a")
        self.complete_patient_profile()
        self.call("POST", "/forum/channels/ms/posts", 201, json={"body": "Hola"})
        self.call("POST", "/care/relations", 201, json={"professional_username": "lluna_neuro"})
        exported = self.call("GET", "/export").json()["community"]
        self.assertEqual(exported["me"]["username"], "pacient_a")
        self.assertEqual([p["body"] for p in exported["posts"]], ["Hola"])
        self.assertEqual(len(exported["relations"]), 1)
        self.call("DELETE", "/auth/account", 204)
        with self.db() as conn:
            for table in ("public_profiles", "forum_posts", "care_relations"):
                count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE "
                                     + ("author_id" if table == "forum_posts" else
                                        "patient_id" if table == "care_relations" else "user_id")
                                     + " NOT IN (SELECT id FROM users)").fetchone()[0]
                self.assertEqual(count, 0, table)
            self.assertEqual(conn.execute("SELECT COUNT(*) FROM public_profiles WHERE username = 'pacient_a'").fetchone()[0], 0)
        # El nom alliberat es pot tornar a fer servir.
        self.register("DEMO-PAT02", "pacient_a", client=self.open_client())

    def test_requires_session(self):
        anonymous = self.open_client()
        for method, path in (("GET", "/community/me"), ("GET", "/forum/channels"), ("GET", "/care/relations"),
                             ("GET", "/forum/channels/general/posts")):
            self.call(method, path, 401, client=anonymous)

    def test_store_role_constraint(self):
        with self.db() as conn:
            conn.execute("INSERT INTO users (id, alias, name, demo, profile, consents) VALUES ('u1', 'DEMO-X0001', 'x', 1, '{}', '{}')")
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute("INSERT INTO account_roles (user_id, role, verification, updated_at) VALUES ('u1', 'patient', 'verified', 'now')")
            with self.assertRaises(sqlite3.IntegrityError):
                conn.execute("INSERT INTO account_roles (user_id, role, verification, updated_at) VALUES ('u1', 'professional', NULL, 'now')")
            self.assertEqual(store.role_of(conn, "u1")["role"], "patient")


class ProfessionalWebTests(Base):
    """Web de profesionales (docs/professional-web.md)."""

    def test_pro_login_by_username_only_for_professionals(self):
        self.register("DEMO-PAT01", "pacient_a")
        anon = self.open_client()
        body = {"username": "pacient_a", "password": "contrasenya fictícia"}
        self.call("POST", "/pro/auth/login", 401, client=anon, json=body)
        self.professional("DEMO-PROF01", "lluna_neuro")
        pro = self.open_client()
        self.call("POST", "/pro/auth/login", 401, client=pro, json={"username": "lluna_neuro", "password": "dolenta"})
        me = self.call("POST", "/pro/auth/login", client=pro,
                       json={"username": "LLUNA_NEURO", "password": "contrasenya fictícia"}).json()
        self.assertEqual((me["username"], me["badge"]), ("lluna_neuro", "verified_professional"))
        # Un pacient no entra a les rutes professionals.
        self.call("GET", "/pro/me", 403)
        self.call("GET", "/pro/patients", 403)

    def test_pending_professional_cannot_see_patients(self):
        pending = self.pending_professional()
        self.assertEqual(self.call("GET", "/pro/me", client=pending).json()["verification"], "pending")
        self.call("GET", "/pro/patients", 403, client=pending)
        self.call("POST", "/pro/patients", 403, client=pending, json={"patient_username": "x"})

    def test_professional_invites_patient_who_accepts_then_chat_requests_contact(self):
        pro = self.professional()
        self.register("DEMO-PAT01", "pacient_a", name="Anna Secreta")
        self.call("POST", "/pro/patients", 404, client=pro, json={"patient_username": "no_hi_es"})
        self.call("POST", "/pro/patients", 404, client=pro, json={"patient_username": "lluna_neuro"})
        invited = self.call("POST", "/pro/patients", 201, client=pro, json={"patient_username": "pacient_a"}).json()
        self.assertEqual((invited["status"], invited["requested_by"], invited["can_answer"]), ("pending", "professional", False))
        self.call("PUT", f"/care/relations/{invited['id']}", 409, client=pro, json={"action": "accept"})
        mine = self.call("GET", "/care/relations").json()[0]
        self.assertTrue(mine["can_answer"])
        # Abans d'acceptar, no hi ha xat ni peticions.
        self.call("POST", f"/care/relations/{invited['id']}/messages", 409, json={"body": "Hola"})
        self.call("PUT", f"/care/relations/{invited['id']}", json={"action": "accept"})

        sent = self.call("POST", f"/care/relations/{invited['id']}/messages", 201, json={"body": "Hola, doctora"}).json()
        self.assertEqual((sent["from"], sent["mine"]), ("patient", True))
        thread = self.call("GET", f"/care/relations/{invited['id']}/messages", client=pro).json()
        self.assertEqual([(m["from"], m["mine"]) for m in thread], [("patient", False)])
        self.call("POST", f"/care/relations/{invited['id']}/messages", 201, client=pro, json={"body": "Hola!"})
        detail = self.call("GET", f"/pro/patients/{invited['id']}", client=pro).json()
        self.assertEqual(detail["unread"], 0)
        self.assertEqual(self.call("GET", f"/care/relations/{invited['id']}").json()["unread"], 1)
        listed = self.call("GET", "/care/relations").json()[0]
        self.assertEqual((listed["unread"], listed["professional_contact"], listed["reports"]["shared"]), (1, None, False))

        self.call("POST", f"/care/relations/{invited['id']}/medication-requests", 403, client=pro,
                  json={"kind": "renewal", "medication": "X"})
        request = self.call("POST", f"/care/relations/{invited['id']}/medication-requests", 201,
                            json={"kind": "renewal", "medication": "Medicació fictícia", "note": "Queda poca"}).json()
        self.assertEqual(request["status"], "pending")
        path = f"/care/relations/{invited['id']}/medication-requests/{request['id']}"
        self.call("PUT", path, 403, json={"status": "accepted"})
        self.call("PUT", path, 403, client=pro, json={"status": "cancelled"})
        answered = self.call("PUT", path, client=pro, json={"status": "needs_visit", "response": "Parlem-ne"}).json()
        self.assertEqual((answered["status"], answered["response"]), ("needs_visit", "Parlem-ne"))
        self.call("PUT", path, 409, client=pro, json={"status": "accepted"})

        self.call("PUT", f"/care/relations/{invited['id']}/contact", 403, client=pro, json={"preferred": "chat"})
        self.call("PUT", f"/care/relations/{invited['id']}/contact", 422, json={"phone": "abc"})
        self.call("PUT", f"/care/relations/{invited['id']}/contact", json={"phone": "+34 600 000 000", "preferred": "phone"})
        self.call("PUT", "/pro/me/contact", client=pro, json={"center": "Centre fictici", "hours": "Dl-Dv 9-14"})
        detail = self.call("GET", f"/pro/patients/{invited['id']}", client=pro).json()
        self.assertEqual(detail["patient_contact"]["phone"], "+34 600 000 000")
        self.assertEqual((detail["reports"]["shared"], detail["reports"]["reason"]), (False, "reports_not_shared"))
        self.assertEqual(detail["open_medication_requests"], 0)
        text = str(detail)
        for private in ("Anna", "Secreta", "DEMO-PAT01", "fatigue", "daily_entries"):
            self.assertNotIn(private, text)
        patient_view = self.call("GET", f"/care/relations/{invited['id']}").json()
        self.assertEqual(patient_view["professional_contact"]["center"], "Centre fictici")

        # Revocar tanca el xat, amaga el contacte i fa desaparèixer la relació per a totes dues parts.
        revoked = self.call("PUT", f"/care/relations/{invited['id']}", json={"action": "revoke"}).json()
        self.assertEqual((revoked["status"], revoked["professional_contact"], revoked["my_contact"]), ("revoked", None, None))
        self.call("GET", f"/care/relations/{invited['id']}/messages", 404, client=pro)
        self.call("POST", f"/care/relations/{invited['id']}/messages", 404, client=pro, json={"body": "No"})
        self.call("GET", f"/pro/patients/{invited['id']}", 404, client=pro)
        self.assertEqual(self.call("GET", "/pro/patients", client=pro).json(), [])
        self.assertEqual(self.call("GET", "/care/relations").json(), [])

    def test_closed_relations_vanish_and_relinking_leaks_nothing(self):
        pro = self.professional()
        self.register("DEMO-PAT01", "pacient_a")
        self.complete_patient_profile()
        key = self.call("POST", "/pro/patients", 201, client=pro, json={"patient_username": "pacient_a"}).json()["id"]
        care, detail = f"/care/relations/{key}", f"/pro/patients/{key}"
        self.call("PUT", care, json={"action": "accept"})
        self.call("PUT", care + "/permissions", json={"daily": True, "reports": True})
        self.call("PUT", care + "/contact", json={"phone": "+34 600 000 001", "preferred": "phone"})
        self.call("POST", care + "/messages", 201, json={"body": "Missatge del primer vincle"})
        self.call("POST", care + "/medication-requests", 201, json={"kind": "renewal", "medication": "Antic"})
        self.assertEqual(self.call("GET", detail, client=pro).json()["disease"], "ms")

        # El professional finalitza des de la web: desapareix a totes dues bandes, també en refrescar.
        self.call("PUT", care, client=pro, json={"action": "revoke"})
        for _ in range(2):
            self.assertEqual(self.call("GET", "/pro/patients", client=pro).json(), [])
            self.assertEqual(self.call("GET", "/care/relations").json(), [])
            for client in (pro, self.client):
                for path in (care, care + "/messages", care + "/medication-requests"):
                    self.call("GET", path, 404, client=client)
            self.call("GET", detail, 404, client=pro)
        self.call("PUT", care + "/permissions", 404, json={"daily": True})
        self.call("PUT", care + "/contact", 404, json={"preferred": "chat"})
        self.call("POST", care + "/medication-requests", 404, json={"kind": "renewal", "medication": "X"})
        with self.db() as conn:
            row = conn.execute("SELECT permissions, patient_contact FROM care_relations WHERE id = ?", (key,)).fetchone()
            self.assertEqual((row["permissions"], row["patient_contact"]),
                             ('{"daily": false, "episodes": false, "predictions": false, "costs": false, "reports": false}',
                              None))

        # Es torna a vincular: res del vincle anterior arriba al professional.
        self.call("POST", "/care/relations", 201, json={"professional_username": "lluna_neuro"})
        pending = self.call("GET", detail, client=pro).json()
        self.assertEqual((pending["status"], pending["patient_contact"], pending["disease"]), ("pending", None, None))
        self.assertFalse(any(pending["permissions"].values()))
        self.call("PUT", care, client=pro, json={"action": "accept"})
        fresh = self.call("GET", detail, client=pro).json()
        self.assertEqual((fresh["unread"], fresh["open_medication_requests"], fresh["patient_contact"], fresh["disease"]),
                         (0, 0, None, None))
        self.assertFalse(any(fresh["permissions"].values()))
        self.assertFalse(fresh["reports"]["shared"])
        self.assertEqual(self.call("GET", care + "/messages", client=pro).json(), [])
        self.assertEqual(self.call("GET", care + "/medication-requests", client=pro).json(), [])
        self.assertEqual(self.call("GET", care + "/messages").json(), [])
        self.assertNotIn("Missatge del primer vincle", str(self.call("GET", "/export", client=pro).json()))
        # El pacient conserva el seu historial privat.
        history = self.call("GET", "/export").json()["community"]
        self.assertEqual([m["body"] for m in history["care_messages"]], ["Missatge del primer vincle"])

        # Rebutjar una sol·licitud nova també la fa desaparèixer per a totes dues parts.
        self.call("PUT", care, json={"action": "revoke"})
        self.call("POST", "/pro/patients", 201, client=pro, json={"patient_username": "pacient_a"})
        self.call("PUT", care, json={"action": "reject"})
        self.assertEqual(self.call("GET", "/pro/patients", client=pro).json(), [])
        self.assertEqual(self.call("GET", "/care/relations").json(), [])
        self.call("GET", detail, 404, client=pro)

    def test_other_professional_cannot_read_relation(self):
        pro = self.professional()
        self.register("DEMO-PAT01", "pacient_a")
        relation = self.call("POST", "/pro/patients", 201, client=pro, json={"patient_username": "pacient_a"}).json()
        other = self.professional("DEMO-PROF02", "pau_neuro")
        self.call("GET", f"/pro/patients/{relation['id']}", 404, client=other)
        self.call("GET", f"/care/relations/{relation['id']}/messages", 404, client=other)

    def test_pro_demo_is_fictitious_and_has_patients(self):
        me = self.call("POST", "/pro/auth/demo").json()
        self.assertTrue(me["fictitious"])
        self.assertEqual(me["badge"], "verified_professional")
        patients = self.call("GET", "/pro/patients").json()
        self.assertEqual(sorted(p["status"] for p in patients), ["active", "pending"])
        active = next(p for p in patients if p["status"] == "active")
        self.assertTrue(active["counterpart"]["fictitious"])
        self.assertEqual(active["open_medication_requests"], 1)
        self.assertEqual(len(self.call("GET", f"/care/relations/{active['id']}/messages").json()), 2)
        self.call("POST", "/forum/channels/professionals/posts", 201, json={"body": "Prova fictícia"})

    def test_pro_demo_can_be_disabled(self):
        from unittest.mock import patch
        with patch.dict("os.environ", {"DEMA_PRO_DEMO": "0"}):
            self.call("POST", "/pro/auth/demo", 404)

    def test_patient_demo_starts_with_fictitious_care_team(self):
        self.call("POST", "/auth/demo")
        relations = {item["counterpart"]["username"]: item for item in self.call("GET", "/care/relations").json()}
        serra, roca = relations["serra_neurologia"], relations["roca_infermeria"]
        self.assertEqual((serra["status"], serra["unread"]), ("active", 2))
        self.assertTrue(serra["counterpart"]["fictitious"])
        self.assertIn("[Fictici]", serra["professional_contact"]["center"])
        self.assertEqual((roca["status"], roca["can_answer"]), ("pending", True))
        thread = self.call("GET", f"/care/relations/{serra['id']}/messages").json()
        self.assertTrue(all(message["body"].startswith("[Fictici]") for message in thread))

    def test_patient_demo_care_team_can_be_disabled(self):
        from unittest.mock import patch
        with patch.dict("os.environ", {"DEMA_DEMO_CARE": "0"}):
            self.call("POST", "/auth/demo")
        self.assertEqual(self.call("GET", "/care/relations").json(), [])


if __name__ == "__main__":
    unittest.main()
