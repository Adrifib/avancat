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


class CommunityTests(unittest.TestCase):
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

    def db(self):
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return closing(conn)

    def verify(self, alias):
        admin.main(["verify", alias, "--db", str(self.path)])

    def professional(self, alias="DEMO-PROF01", username="lluna_neuro"):
        client = self.open_client()
        self.register(alias, username, client=client)
        self.call("POST", "/community/professional-request", client=client)
        self.verify(alias)
        return client

    # --- Registro y username -----------------------------------------------------------------

    def test_register_with_username_and_case_insensitive_uniqueness(self):
        self.register("DEMO-USER01", "Marta_92")
        me = self.call("GET", "/community/me").json()
        self.assertEqual(me, {"username": "Marta_92", "role": "patient", "verification": None, "badge": None,
                              "fictitious": False, "can_post_professional": False})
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

    def test_no_self_promotion_to_verified_professional(self):
        self.register("DEMO-USER01", "lluna")
        me = self.call("POST", "/community/professional-request").json()
        self.assertEqual((me["role"], me["verification"], me["badge"], me["can_post_professional"]),
                         ("professional", "pending", None, False))
        self.call("POST", "/forum/channels/professionals/posts", 403, json={"body": "Hola"})
        # Repetir la petición no la canvia ni la "aprova".
        self.assertEqual(self.call("POST", "/community/professional-request").json()["verification"], "pending")
        admin.main(["reject", "DEMO-USER01", "--db", str(self.path)])
        self.assertEqual(self.call("POST", "/community/professional-request").json()["verification"], "rejected")
        self.call("POST", "/forum/channels/professionals/posts", 403, json={"body": "Hola"})
        self.verify("DEMO-USER01")
        me = self.call("GET", "/community/me").json()
        self.assertEqual((me["badge"], me["can_post_professional"]), ("verified_professional", True))

    # --- Foro --------------------------------------------------------------------------------

    def test_channels_and_posting_rules(self):
        self.register("DEMO-USER01")
        channels = self.call("GET", "/forum/channels").json()
        self.assertEqual([c["id"] for c in channels],
                         ["general", "consells", "experiencies", "professionals", "fora-de-context"])
        self.assertEqual([c["professional_only"] for c in channels], [False, False, False, True, False])
        self.assertFalse(any(c["can_post"] for c in channels))
        denied = self.call("POST", "/forum/channels/general/posts", 403, json={"body": "Hola"}).json()
        self.assertEqual(denied["code"], "username_required")
        self.call("PUT", "/community/me", json={"username": "lluna"})
        channels = {c["id"]: c for c in self.call("GET", "/forum/channels").json()}
        self.assertTrue(channels["general"]["can_post"])
        self.assertFalse(channels["professionals"]["can_post"])
        self.assertEqual(self.call("POST", "/forum/channels/professionals/posts", 403,
                                   json={"body": "Hola"}).json()["code"], "professional_only")
        self.call("POST", "/forum/channels/general/posts", 422, json={"body": "   "})
        self.call("POST", "/forum/channels/general/posts", 422, json={"body": "x" * 2001})
        self.call("POST", "/forum/channels/inexistent/posts", 404, json={"body": "Hola"})
        self.call("GET", "/forum/channels/inexistent/posts", 404)

    def test_posts_show_only_public_author_and_replies(self):
        self.register("DEMO-USER01", "lluna", name="Anna Secreta")
        post = self.call("POST", "/forum/channels/general/posts", 201, json={"body": "<b>Hola</b> a tothom"}).json()
        self.assertEqual(post["body"], "<b>Hola</b> a tothom")  # text pla, la UI no interpreta HTML
        self.assertEqual(post["author"], {"username": "lluna", "badge": None, "fictitious": False})
        self.assertTrue(post["mine"])
        other = self.open_client()
        self.register("DEMO-USER02", "pau", client=other)
        reply = self.call("POST", "/forum/channels/general/posts", 201, client=other,
                          json={"body": "Hola!", "reply_to": post["id"]}).json()
        self.assertEqual(reply["reply_to"], post["id"])
        self.call("POST", "/forum/channels/consells/posts", 422, client=other,
                  json={"body": "Hola!", "reply_to": post["id"]})
        page = self.call("GET", "/forum/channels/general/posts", client=other).json()
        self.assertEqual([p["id"] for p in page["posts"]], [reply["id"], post["id"]])
        self.assertEqual([p["mine"] for p in page["posts"]], [True, False])
        text = str(page)
        for private in ("DEMO-USER01", "Anna", "Secreta", "alias", "user_id", "author_id"):
            self.assertNotIn(private, text)

    def test_pagination_and_delete_own_only(self):
        self.register("DEMO-USER01", "lluna")
        ids = [self.call("POST", "/forum/channels/general/posts", 201, json={"body": f"Missatge {n}"}).json()["id"]
               for n in range(5)]
        first = self.call("GET", "/forum/channels/general/posts", params={"limit": 2}).json()
        self.assertEqual(len(first["posts"]), 2)
        second = self.call("GET", "/forum/channels/general/posts",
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
        unverified = self.open_client()
        self.register("DEMO-PROF02", "pendent_x", client=unverified)
        self.call("POST", "/community/professional-request", client=unverified)
        self.call("POST", "/care/relations", 404, json={"professional_username": "pendent_x"})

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
        self.assertEqual(seen[0]["counterpart"], {"username": "pacient_a", "badge": None, "fictitious": False})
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
        self.call("PUT", f"/care/relations/{relation['id']}/permissions", 409, json={"daily": True})
        again = self.call("POST", "/care/relations", 201, json={"professional_username": "lluna_neuro"}).json()
        self.assertEqual((again["id"], again["status"], again["permissions"]["daily"]), (relation["id"], "pending", False))
        rejected = self.call("PUT", f"/care/relations/{relation['id']}", client=prof, json={"action": "reject"}).json()
        self.assertEqual(rejected["status"], "rejected")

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
        self.call("POST", "/forum/channels/general/posts", 201, json={"body": "Hola"})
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


if __name__ == "__main__":
    unittest.main()
