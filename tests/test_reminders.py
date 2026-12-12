"""Recordatoris: xifratge, destins, programador amb rellotge i transport injectats, i API HTTP.

Cap prova surt a la xarxa. Els endpoints, les claus i els comptes són ficticis i es creen a cada execució.
"""
import json
import logging
import os
import sqlite3
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from backend.reminders import push, scheduler, store, vapid
from backend.reminders.push import Result
from backend.reminders.vapid import b64decode, b64encode, public_bytes

DAY = date(2026, 12, 14)


def config():
    return vapid.Vapid(ec.generate_private_key(ec.SECP256R1()), "mailto:prova@example.org")


def at(hour, minute=0, day=DAY, offset=1):
    """Instant UTC corresponent a una hora local amb el desplaçament donat (Madrid a l'hivern: +1)."""
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=UTC) - timedelta(hours=offset)


def browser_keys():
    key = ec.generate_private_key(ec.SECP256R1())
    return key, b64encode(public_bytes(key.public_key())), b64encode(os.urandom(16))


def endpoint(name):
    return f"https://fcm.googleapis.com/fcm/send/fictici-{name}"


class PushTests(unittest.TestCase):
    def test_rfc8291_example(self):
        private = ec.derive_private_key(
            int.from_bytes(b64decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), "big"), ec.SECP256R1())
        body = push.encrypt(
            b"When I grow up, I want to be a watermelon",
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
            "BTBZMqHH6r4Tts7J_aSIgg", salt=b64decode("DGv6ra1nlYgDCS1FRnbzlw"), sender=private)
        self.assertEqual(b64encode(body), (
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6Tlz"
            "AC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"))

    def test_browser_can_decrypt_a_payload_without_personal_data(self):
        key, p256dh, auth = browser_keys()
        body = push.encrypt(push.NOTICES["message"].payload, p256dh, auth)
        salt, sender = body[:16], body[21:86]
        shared = key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), sender))
        info = b"WebPush: info\0" + public_bytes(key.public_key()) + sender
        ikm = push.derive(shared, b64decode(auth), info, 32)
        plain = AESGCM(push.derive(ikm, salt, b"Content-Encoding: aes128gcm\0", 16)).decrypt(
            push.derive(ikm, salt, b"Content-Encoding: nonce\0", 12), body[86:], None)
        self.assertEqual(json.loads(plain.rstrip(b"\x02")), {"type": "message"})

    def test_vapid_token_is_signed_for_the_provider_origin(self):
        settings = config()
        token = settings.authorization(endpoint("a"), 1_000).removeprefix("vapid t=").split(",")[0]
        signed, signature = token.rsplit(".", 1)
        claims = json.loads(b64decode(signed.split(".")[1]))
        self.assertEqual(claims["aud"], "https://fcm.googleapis.com")
        explicit = settings.authorization("https://fcm.googleapis.com:443/x", 0).split(".")[1]
        self.assertEqual(json.loads(b64decode(explicit))["aud"], "https://fcm.googleapis.com")
        self.assertLessEqual(claims["exp"] - 1_000, 24 * 3600)
        raw = b64decode(signature)
        der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
        verify = settings.private_key.public_key().verify
        verify(der, signed.encode(), ec.ECDSA(hashes.SHA256()))
        with self.assertRaises(InvalidSignature):
            verify(der, b"altre", ec.ECDSA(hashes.SHA256()))
        self.assertNotIn("private", repr(settings))

    def test_environment_configuration(self):
        secret = vapid.generate()
        valid = {"DEMA_VAPID_PRIVATE_KEY": secret, "DEMA_VAPID_SUBJECT": "mailto:prova@example.org"}
        with patch.dict(os.environ, valid):
            self.assertEqual(len(b64decode(vapid.load().public_key)), 65)
        with patch.dict(os.environ, {"DEMA_VAPID_PRIVATE_KEY": "", "DEMA_VAPID_SUBJECT": ""}):
            self.assertIsNone(vapid.load())
        for broken in ({"DEMA_VAPID_SUBJECT": ""}, {"DEMA_VAPID_PRIVATE_KEY": secret[:-4]},
                       {"DEMA_VAPID_PRIVATE_KEY": b64encode(bytes(32))}):
            with self.subTest(broken=list(broken)), patch.dict(os.environ, {**valid, **broken}), \
                    self.assertLogs("backend.reminders.vapid", logging.WARNING) as logs:
                self.assertIsNone(vapid.load())
                self.assertNotIn(secret[:12], "".join(logs.output))

    def test_only_known_push_services_are_accepted(self):
        for good in (endpoint("a"), "https://updates.push.services.mozilla.com/wpush/v2/x",
                     "https://web.push.apple.com/x", "https://wns2-am3p.notify.windows.com/w/?token=x"):
            self.assertTrue(push.valid_endpoint(good), good)
        for bad in ("http://fcm.googleapis.com/fcm/send/x", "https://127.0.0.1/x", "https://localhost/x",
                    "https://169.254.169.254/latest", "https://fcm.googleapis.com.example.org/x",
                    "https://evilnotify.windows.com/x", "https://example.org/x", "https://fcm.googleapis.com:8443/x",
                    "https://u:p@fcm.googleapis.com/x", "https://fcm.googleapis.com@10.0.0.1/x",
                    "https://fcm.googleapis.com/", "https://fcm.googleapis.com/x#y", "https://fcm.googleapis.com:x/y",
                    "https://fcm.googleapis.com/x\\y", "file:///etc/passwd", ""):
            self.assertFalse(push.valid_endpoint(bad), bad)

    def test_provider_name_resolving_to_a_private_network_is_never_contacted(self):
        _, p256dh, auth = browser_keys()
        for address in ("10.0.0.5", "127.0.0.1", "::1", "169.254.169.254"):
            with patch.object(push.socket, "getaddrinfo", return_value=[(0, 0, 0, "", (address, 443))]):
                result = push.send({"endpoint": endpoint("a"), "p256dh": p256dh, "auth": auth}, config(), 0,
                                   lambda: self.fail("No s'ha d'arribar a enviar"))
            self.assertEqual(result.state, "failed")
        mixed = [(0, 0, 0, "", (address, 443)) for address in ("8.8.8.8", "10.0.0.5")]
        with patch.object(push.socket, "getaddrinfo", return_value=mixed):
            self.assertEqual(push.public_addresses("fcm.googleapis.com"), [])

    def test_both_address_families_are_tried(self):
        found = [(0, 0, 0, "", (address, 443)) for address in ("2606:4700::1", "2606:4700::2", "8.8.8.8")]
        with patch.object(push.socket, "getaddrinfo", return_value=found):
            self.assertEqual([str(item) for item in push.public_addresses("fcm.googleapis.com")], ["2606:4700::1", "8.8.8.8"])

    def test_each_notice_wakes_the_phone_and_replaces_only_its_own_kind(self):
        import httpx

        _, p256dh, auth = browser_keys()
        seen = {}
        for kind in push.NOTICES:
            def post(client, url, **options):
                seen[kind] = options["headers"]
                return httpx.Response(201)

            with patch.object(push, "public_addresses", return_value=["192.0.2.1"]), patch.object(httpx.Client, "post", post):
                push.send({"endpoint": endpoint("a"), "p256dh": p256dh, "auth": auth, "kind": kind}, config(), 0, lambda: True)
        self.assertEqual({headers["Urgency"] for headers in seen.values()}, {"high"})
        self.assertEqual(len({headers["Topic"] for headers in seen.values()}), 3)

    def test_provider_answers(self):
        self.assertEqual([push.interpret(code).state for code in (201, 404, 410, 429, 503, 400, 403, 302)],
                         ["sent", "gone", "gone", "retry", "retry", "failed", "failed", "failed"])
        # Ambigus: el servei podria haver acceptat l'avís abans de fallar.
        self.assertEqual({push.interpret(code).state for code in (500, 502, 504)}, {"failed"})
        now = datetime(2026, 10, 21, 7, 18, tzinfo=UTC).timestamp()
        for header, seconds in (("120", 120), ("Wed, 21 Oct 2026 07:28:00 GMT", 600), ("x", None), (None, None)):
            self.assertEqual(push.interpret(429, header, now).retry_after, seconds)

    def test_keys_must_be_a_curve_point_and_a_16_byte_secret(self):
        for bad in ("", "AAAA", b64encode(b"\x04" + bytes(64)), "no és base64"):
            with self.assertRaises(ValueError):
                push.client_key(bad)
        with self.assertRaises(ValueError):
            push.auth_secret(b64encode(bytes(15)))


class SchedulerTests(unittest.TestCase):
    """Taules mínimes d'identitat i diari: el mòdul només en llegeix aquestes columnes."""

    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "reminders.db"
        self.config = config()
        self.outbox = []
        self.answers = []
        self.conn = scheduler.connect(self.path)
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE users (id TEXT PRIMARY KEY, profile TEXT NOT NULL, consents TEXT NOT NULL);
            CREATE TABLE sessions (token_hash BLOB PRIMARY KEY NOT NULL,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
            CREATE TABLE daily_entries (user_id TEXT, date TEXT, complete INTEGER, PRIMARY KEY (user_id, date));
        """)
        store.schema(self.conn)
        store.schema(self.conn)  # idempotent
        self.account("a")

    def account(self, name, timezone="Europe/Madrid", session=None, created=None):
        session = (session or name).encode()
        self.conn.execute("INSERT OR IGNORE INTO users VALUES (?, ?, ?)",
                          (name, json.dumps({"timezone": timezone}), json.dumps({"health": True})))
        self.conn.execute("INSERT INTO sessions VALUES (?, ?, ?)", (session, name, "2030-01-01T00:00:00+00:00"))
        self.subscribe(name, session, created=created)
        return session

    def subscribe(self, name, session, url=None, created=None, renewal=False):
        _, p256dh, auth = browser_keys()
        store.save(self.conn, session, name, url or endpoint(session.decode()), p256dh, auth, self.config.key_id,
                   (created or at(0)).timestamp(), renewal=renewal)

    def transport(self, job, settings, now, wanted):
        self.outbox.append((job["user_id"], job["day"], job["slot"], job["endpoint"]))
        return self.answers.pop(0) if self.answers else Result("sent")

    def tick(self, now):
        before = len(self.outbox)
        scheduler.tick(self.path, self.config, self.transport, lambda: now)
        return [item[:3] for item in self.outbox[before:]]

    def test_three_slots_once_each_and_nothing_in_between(self):
        sent = []
        instant = at(0)
        while instant < at(0, day=DAY + timedelta(days=2)):
            sent += self.tick(instant)
            instant += timedelta(minutes=10)
        tomorrow = DAY + timedelta(days=1)
        self.assertEqual(sent, [("a", str(day), slot) for day in (DAY, tomorrow) for slot in (12, 18, 21)])

    def test_slot_opens_on_time_and_late_slots_are_dropped_without_a_burst(self):
        self.assertEqual(self.tick(at(11, 59)), [])
        self.assertEqual(self.tick(at(12, 30)), [])
        self.assertEqual(self.tick(at(20, 59)), [])
        self.assertEqual(self.tick(at(21, 29)), [("a", str(DAY), 21)])

    def test_complete_entry_silences_the_rest_of_the_day_only(self):
        self.conn.execute("INSERT INTO daily_entries VALUES ('a', ?, 0)", (str(DAY),))
        self.assertEqual(self.tick(at(12)), [("a", str(DAY), 12)])
        self.conn.execute("UPDATE daily_entries SET complete = 1")
        self.assertEqual(self.tick(at(18)) + self.tick(at(21)), [])
        tomorrow = DAY + timedelta(days=1)
        self.assertEqual(self.tick(at(12, day=tomorrow)), [("a", str(tomorrow), 12)])

    def test_profile_timezone_and_daylight_saving(self):
        self.account("kiritimati", "Pacific/Kiritimati", created=at(0, offset=14))
        self.assertEqual(self.tick(at(12, 5, offset=14)), [("kiritimati", str(DAY), 12)])
        # Madrid: el 25-10-2026 passa de +2 a +1 i el 28-03-2027 de +1 a +2.
        for day, offset in ((date(2026, 10, 24), 2), (date(2026, 10, 25), 1),
                            (date(2027, 3, 27), 1), (date(2027, 3, 28), 2)):
            with self.subTest(day=day):
                due = scheduler.due_slot(at(12, day=day, offset=offset), "Europe/Madrid")
                self.assertEqual(due[:2], (str(day), 12))
                self.assertIsNone(scheduler.due_slot(at(11, 59, day=day, offset=offset), "Europe/Madrid"))

    def test_travelling_west_does_not_repeat_a_slot(self):
        self.assertEqual(len(self.tick(at(12))), 1)
        self.conn.execute("UPDATE users SET profile = ?", (json.dumps({"timezone": "Atlantic/Canary"}),))
        self.assertEqual(self.tick(at(12, offset=0)), [])

    def test_restart_and_concurrent_processes_send_once(self):
        barrier = threading.Barrier(4)

        def worker(_):
            barrier.wait()
            return scheduler.tick(self.path, self.config, self.transport, lambda: at(12))

        with ThreadPoolExecutor(4) as pool:  # map torna a llançar qualsevol error d'un fil
            self.assertEqual(sum(pool.map(worker, range(4))), 1)
        self.assertEqual(len(self.outbox), 1)
        self.assertEqual(self.tick(at(12, 10)), [])

    def test_changes_while_preparing_the_push_cancel_it(self):
        changes = {
            "complete": "INSERT INTO daily_entries VALUES (:user, '2026-12-14', 1)",
            "logout": "DELETE FROM sessions WHERE user_id = :user",
            "revoked": "UPDATE users SET consents = '{\"health\": false}' WHERE id = :user",
            "disabled": "DELETE FROM reminder_subscriptions WHERE user_id = :user",
            "replaced": "UPDATE reminder_subscriptions SET endpoint = 'altre' WHERE user_id = :user",
        }
        self.conn.execute("DELETE FROM reminder_subscriptions")
        for name, change in changes.items():
            with self.subTest(name):
                self.account(name)
                seen = []

                def transport(job, settings, now, wanted):
                    seen.append(wanted())
                    self.conn.execute(change, {"user": name})
                    seen.append(wanted())
                    return Result("failed")

                scheduler.tick(self.path, self.config, transport, lambda: at(12))
                self.assertEqual(seen, [True, False])

    def test_second_address_is_not_tried_if_the_entry_was_completed_meanwhile(self):
        try:
            import httpx
        except ModuleNotFoundError:
            self.skipTest("Cal httpx")
        _, p256dh, auth = browser_keys()
        hosts, answers = [], [True, False]

        def refuse(client, url, **options):
            hosts.append((url.host, options["headers"]["Host"], options["extensions"]["sni_hostname"]))
            raise httpx.ConnectError("fictici")

        with patch.object(push, "public_addresses", return_value=["192.0.2.1", "192.0.2.2"]), \
                patch.object(httpx.Client, "post", refuse):
            result = push.send({"endpoint": endpoint("a"), "p256dh": p256dh, "auth": auth}, self.config, 0,
                               lambda: answers.pop(0))
        self.assertEqual(result.state, "failed")
        self.assertEqual(hosts, [("192.0.2.1", "fcm.googleapis.com", "fcm.googleapis.com")])

    def test_crash_while_sending_is_not_repeated(self):
        self.assertIsNotNone(scheduler.claim(self.conn, b"a", self.config.key_id, at(12)))
        self.assertEqual(self.tick(at(12, 20)), [])
        self.assertEqual(len(self.tick(at(18))), 1)

    def test_retries_are_bounded(self):
        self.answers = [Result("retry")] * 5
        attempts = [minute for minute in range(30) if self.tick(at(12, minute))]
        self.assertEqual(attempts, [0, 1, 6])

    def test_retry_after_beyond_the_window_gives_up(self):
        self.answers = [Result("retry", 3600)]
        self.assertEqual(len(self.tick(at(12))), 1)
        self.assertEqual(self.tick(at(12, 29)) + self.tick(at(13, 5)), [])
        self.assertEqual(len(self.tick(at(18))), 1)

    def test_expired_endpoint_is_removed_but_a_renewed_one_survives(self):
        self.answers = [Result("gone")]
        self.tick(at(12))
        self.assertIsNone(store.current(self.conn, b"a", self.config.key_id))
        self.assertEqual(self.tick(at(18)), [])

        self.subscribe("a", b"a")
        job = scheduler.claim(self.conn, b"a", self.config.key_id, at(21))
        self.subscribe("a", b"a", endpoint("renovat"))
        scheduler.finish(self.conn, job, Result("gone"), at(21))
        self.assertEqual(store.current(self.conn, b"a", self.config.key_id)["endpoint"], endpoint("renovat"))

    def test_transport_failure_does_not_stop_other_devices_or_leak_the_endpoint(self):
        self.account("b")

        def broken(job, settings, now, wanted):
            if job["user_id"] == "a":
                raise RuntimeError(job["endpoint"])
            return self.transport(job, settings, now, wanted)

        with self.assertLogs("backend.reminders.scheduler", logging.ERROR) as logs:
            self.assertEqual(scheduler.tick(self.path, self.config, broken, lambda: at(12)), 1)
        self.assertNotIn("fcm.googleapis.com", "".join(logs.output))

    def test_logout_expiry_revocation_and_deletion_stop_the_reminders(self):
        changes = {
            "logout": "DELETE FROM sessions WHERE user_id = ?",
            "expiry": "UPDATE sessions SET expires_at = '2020-01-01T00:00:00+00:00' WHERE user_id = ?",
            "revoked": "UPDATE users SET consents = '{\"health\": false}' WHERE id = ?",
            "deleted": "DELETE FROM users WHERE id = ?",
        }
        self.conn.execute("DELETE FROM reminder_subscriptions")
        for name, change in changes.items():
            with self.subTest(name):
                self.account(name)
                self.conn.execute(change, (name,))
                self.assertEqual(self.tick(at(12)), [])
        # Tornar a donar el permís no reactiva els avisos: cal un gest nou.
        self.conn.execute("UPDATE users SET consents = '{\"health\": true}' WHERE id = 'revoked'")
        self.assertEqual(self.tick(at(18)), [])

    def test_same_browser_with_another_account_moves_the_subscription(self):
        shared = endpoint("a")
        self.conn.execute("INSERT INTO users VALUES ('b', '{}', '{\"health\": true}')")
        self.conn.execute("INSERT INTO sessions VALUES (x'62', 'b', '2030-01-01T00:00:00+00:00')")
        self.subscribe("b", b"b", shared, created=at(12, 5))
        self.assertEqual(self.tick(at(12, 10)), [])  # activada després de la franja: no s'envia endarrerida
        self.assertEqual(self.tick(at(18)), [("b", str(DAY), 18)])

    def test_renewal_keeps_the_slots_already_sent(self):
        self.tick(at(12))
        self.subscribe("a", b"a", endpoint("renovat"), created=at(12, 5), renewal=True)
        self.assertEqual(self.tick(at(12, 10)), [])
        self.assertEqual(self.tick(at(18)), [("a", str(DAY), 18)])
        self.assertEqual(self.outbox[-1][3], endpoint("renovat"))

    def test_turning_off_and_on_never_repeats_a_slot(self):
        self.tick(at(12))
        store.remove(self.conn, b"a")
        self.conn.execute("UPDATE users SET profile = ?", (json.dumps({"timezone": "Atlantic/Canary"}),))
        self.subscribe("a", b"a", created=at(12, 30))
        self.assertEqual(self.tick(at(12, offset=0)), [])
        self.assertEqual(self.tick(at(18, offset=0)), [("a", str(DAY), 18)])

    def test_new_activation_over_an_old_row_starts_at_the_next_slot(self):
        self.subscribe("a", b"a", created=at(18) + timedelta(milliseconds=500))
        self.assertEqual(self.tick(at(18, 15)), [])
        self.assertEqual(self.tick(at(21)), [("a", str(DAY), 21)])

    def test_one_broken_profile_does_not_silence_the_others(self):
        self.account("0-trencat", "Zona/Inexistent")  # va primer
        self.account("z-buit", None)  # sense zona: la de per defecte
        with self.assertLogs("backend.reminders.scheduler", logging.ERROR):
            self.assertEqual(sorted(item[0] for item in self.tick(at(12))), ["a", "z-buit"])

    def test_reminder_preference_off_keeps_the_device_but_sends_nothing(self):
        store.set_preferences(self.conn, b"a", False, False, at(1).timestamp())
        self.assertEqual(self.tick(at(12)), [])
        store.set_preferences(self.conn, b"a", True, False, at(13).timestamp())
        self.assertEqual(self.tick(at(18)), [("a", str(DAY), 18)])

    def test_update_from_the_first_version_keeps_devices_without_message_notices(self):
        self.conn.executescript("""
            DROP TABLE reminder_subscriptions; DROP TABLE reminder_deliveries; DROP TABLE reminder_messages;
            CREATE TABLE reminder_subscriptions (session_hash BLOB PRIMARY KEY NOT NULL REFERENCES sessions(token_hash)
                ON DELETE CASCADE, user_id TEXT NOT NULL, endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL,
                auth TEXT NOT NULL, key_id TEXT NOT NULL, created_at INTEGER NOT NULL);
            CREATE TABLE reminder_deliveries (session_hash BLOB NOT NULL, day TEXT NOT NULL, slot INTEGER NOT NULL,
                state TEXT NOT NULL, attempts INTEGER NOT NULL, retry_at INTEGER, PRIMARY KEY (session_hash, day, slot));
        """)
        self.conn.execute("INSERT INTO reminder_subscriptions VALUES (?, 'a', 'x', 'x', 'x', ?, 0)", (b"a", self.config.key_id))
        store.schema(self.conn)
        row = store.current(self.conn, b"a", self.config.key_id)
        self.assertEqual((row["checkin"], row["messages_since"]), (1, None))
        self.assertEqual(len(self.tick(at(12))), 1)

    def test_changed_server_key_and_device_limit(self):
        self.assertEqual(scheduler.tick(self.path, config(), self.transport, lambda: at(12)), 0)
        for index in range(store.MAX_DEVICES + 2):
            self.account("a", session=f"a-{index:02d}", created=at(1, index))
        rows = self.conn.execute("SELECT session_hash FROM reminder_subscriptions ORDER BY created_at").fetchall()
        self.assertEqual(len(rows), store.MAX_DEVICES)
        self.assertEqual(rows[-1][0], b"a-11")

    def test_running_only_starts_when_configured(self):
        valid = {"DEMA_VAPID_PRIVATE_KEY": vapid.generate(), "DEMA_VAPID_SUBJECT": "mailto:prova@example.org"}

        def started(**environment):
            with patch.dict(os.environ, {"DEMA_REMINDERS_SCHEDULER": "1"} | environment), \
                    patch.object(scheduler, "tick"), scheduler.running(self.path):
                return any(thread.name == "reminders" for thread in threading.enumerate())

        self.assertTrue(started(**valid))
        self.assertFalse(any(thread.name == "reminders" for thread in threading.enumerate()))
        self.assertFalse(started(**valid | {"DEMA_REMINDERS_SCHEDULER": "0"}))
        self.assertFalse(started(DEMA_VAPID_PRIVATE_KEY="", DEMA_VAPID_SUBJECT=""))


class HttpTests(unittest.TestCase):
    """API completa amb base temporal. El programador es crida a mà amb un rellotge fix."""

    def setUp(self):
        from fastapi.testclient import TestClient

        from backend.app import create_app

        self.enterContext(patch.dict(os.environ, {
            "DEMA_VAPID_PRIVATE_KEY": vapid.generate(), "DEMA_VAPID_SUBJECT": "mailto:prova@example.org",
            "DEMA_REMINDERS_SCHEDULER": "0",
        }))
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(directory) / "dema.db"
        self.open = lambda: self.enterContext(TestClient(create_app(self.path)))
        self.client = self.open()

    def call(self, method, path, status=200, client=None, **options):
        response = (client or self.client).request(method, "/api/v1" + path, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def account(self, alias, client=None):
        self.call("POST", "/auth/register", client=client, json={
            "alias": alias, "password": "contrasenya fictícia", "name": "Prova"})
        return self.call("PUT", "/consents", client=client, json={"health": True, "weather": False, "research": False})

    def activate(self, name, status=200, client=None, session=None, **options):
        session = session or self.call("GET", "/reminders", client=client)["session_id"]
        return self.call("PUT", "/reminders/subscription", status, client, json=self.subscription(name),
                         headers={"X-Reminders-Session": session}, **options)

    def deactivate(self, client=None):
        session = self.call("GET", "/reminders", client=client)["session_id"]
        self.call("DELETE", "/reminders/subscription", 204, client, headers={"X-Reminders-Session": session})

    def subscription(self, name, **extra):
        _, p256dh, auth = browser_keys()
        return {"endpoint": endpoint(name), "keys": {"p256dh": p256dh, "auth": auth}, **extra}

    def deliveries(self):
        tomorrow = datetime.now(UTC).date() + timedelta(days=1)
        now = datetime.combine(tomorrow, datetime.min.time(), UTC).replace(hour=11, minute=5)  # 12:05 o 13:05 a Madrid
        now -= timedelta(hours=1) if scheduler.due_slot(now, "Europe/Madrid") is None else timedelta()
        sent = []
        conn = sqlite3.connect(self.path)
        conn.execute("DELETE FROM reminder_deliveries")
        conn.commit()
        conn.close()
        scheduler.tick(self.path, vapid.load(), lambda job, *_: sent.append(job["endpoint"]) or Result("sent"),
                       lambda: now)
        return sent

    def test_activation_status_and_removal(self):
        self.call("GET", "/reminders", 401)
        self.call("PUT", "/reminders/subscription", 401, json=self.subscription("a"))
        self.account("DEMO-AVIS01")
        before = self.call("GET", "/reminders")
        self.assertEqual(before["slots"], ["12:00", "18:00", "21:00"])
        self.assertEqual((before["configured"], before["active"], before["timezone"]), (True, False, "Europe/Madrid"))
        self.call("PUT", "/reminders/subscription", 409, json=self.subscription("a"))  # sense indicar la sessió
        after = self.activate("a")
        self.assertTrue(after["active"])
        self.assertEqual(after["endpoint_id"], store.endpoint_id(endpoint("a")))
        self.assertNotIn("fictici", json.dumps(after))
        self.assertEqual(after["user_id"], self.call("GET", "/auth/session")["user"]["id"])
        self.assertEqual(self.deliveries(), [endpoint("a")])
        renewal = self.subscription("b", previous=after["endpoint_id"])
        self.call("PUT", "/reminders/subscription", json=renewal)
        self.assertEqual(self.deliveries(), [endpoint("b")])
        # Una renovació endarrerida no pot trepitjar la subscripció vigent ni reviure'n una d'apagada.
        self.call("PUT", "/reminders/subscription", 409, json=self.subscription("c", previous=after["endpoint_id"]))
        self.assertEqual(self.deliveries(), [endpoint("b")])
        self.deactivate()
        self.deactivate()
        self.call("PUT", "/reminders/subscription", 409, json=renewal)
        self.assertFalse(self.call("GET", "/reminders")["active"])
        self.assertEqual(self.deliveries(), [])

    def test_invalid_input_and_foreign_origin_are_rejected(self):
        self.account("DEMO-AVIS01")
        good = self.subscription("a")
        for bad in ({**good, "endpoint": "https://127.0.0.1/x"}, {**good, "endpoint": "https://example.org/x"},
                    {**good, "keys": {**good["keys"], "auth": "AAAA"}}, {**good, "keys": {"auth": "AAAA"}},
                    {**good, "user_id": "altre"}, {**good, "endpoint": endpoint("x" * 3000)}):
            self.call("PUT", "/reminders/subscription", 422, json=bad)
        self.call("PUT", "/reminders/subscription", 403, json=good, headers={"Origin": "https://example.org"})
        self.assertFalse(self.call("GET", "/reminders")["active"])

    def test_accounts_are_isolated(self):
        other = self.open()
        self.account("DEMO-AVIS01")
        self.account("DEMO-AVIS02", other)
        self.activate("a")
        mine = self.call("GET", "/reminders")["session_id"]
        self.assertFalse(self.call("GET", "/reminders", client=other)["active"])
        # Un gest començat amb el primer compte no pot acabar al segon.
        self.activate("b", 409, client=other, session=mine)
        self.call("DELETE", "/reminders/subscription", 409, other, headers={"X-Reminders-Session": mine})
        self.deactivate(client=other)
        self.assertEqual(self.deliveries(), [endpoint("a")])

    def test_signing_in_over_another_session_releases_the_browser(self):
        self.call("POST", "/auth/register", json={
            "alias": "DEMO-AVIS09", "password": "contrasenya fictícia", "name": "Prova", "username": "persona_nova"})
        logins = {
            "/auth/login": {"json": {"alias": "DEMO-AVIS09", "password": "contrasenya fictícia"}},
            "/auth/demo": {}, "/pro/auth/demo": {},
        }
        for index, (path, options) in enumerate(logins.items()):
            with self.subTest(path):
                browser = self.open()
                self.account(f"DEMO-AVIS1{index}", browser)
                self.activate(f"navegador-{index}", client=browser)
                self.call("POST", "/auth/login", 401, browser, json={"alias": "DEMO-AVIS09", "password": "incorrecta"})
                self.assertEqual(len(self.deliveries()), 1)
                self.call("POST", path, client=browser, **options)
                self.assertEqual(self.deliveries(), [])

    def test_logout_consent_and_account_removal_stop_deliveries(self):
        health = {"weather": False, "research": False}
        steps = {
            "DEMO-AVIS01": lambda: self.call("POST", "/auth/logout", 204),
            "DEMO-AVIS02": lambda: self.call("PUT", "/consents", json={"health": False, **health}),
            "DEMO-AVIS03": lambda: self.call("DELETE", "/auth/account", 204),
        }
        for alias, stop in steps.items():
            with self.subTest(alias):
                self.account(alias)
                self.activate(alias.lower())
                self.assertEqual(len(self.deliveries()), 1)
                stop()
                self.assertEqual(self.deliveries(), [])
                if alias == "DEMO-AVIS02":
                    self.call("GET", "/reminders", 403)
                    self.call("PUT", "/consents", json={"health": True, **health})
                    self.assertFalse(self.call("GET", "/reminders")["active"])

    def test_without_keys_the_app_says_so(self):
        self.account("DEMO-AVIS01")
        with patch.dict(os.environ, {"DEMA_VAPID_PRIVATE_KEY": "", "DEMA_VAPID_SUBJECT": ""}):
            state = self.call("GET", "/reminders")
            self.assertEqual((state["configured"], state["public_key"], state["active"]), (False, None, False))
            self.call("PUT", "/reminders/subscription", 503, json=self.subscription("a"))


class MessageTests(HttpTests):
    """Avisos de missatges sobre el xat real: la mateixa API que fan servir pacient i professional."""

    def setUp(self):
        super().setUp()
        from backend.community import store as community

        self.community = community
        self.account("DEMO-PACIENT1")
        self.patient = self.call("GET", "/auth/session")["user"]["id"]
        self.doctor = self.open()
        self.account("DEMO-METGE001", self.doctor)
        self.professional = self.call("GET", "/auth/session", client=self.doctor)["user"]["id"]
        self.conn = scheduler.connect(self.path)
        self.addCleanup(self.conn.close)
        community.set_role(self.conn, self.professional, "professional", "verified", True)
        self.relation = "relacio"
        self.conn.execute(
            "INSERT INTO care_relations (id, patient_id, professional_id, status, requested_at, accepted_at, permissions) "
            "VALUES (?, ?, ?, 'active', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00', '{}')",
            (self.relation, self.patient, self.professional))
        self.outbox, self.answers = [], []

    def enable(self, name="a", **extra):
        session = self.call("GET", "/reminders")["session_id"]
        return self.call("PUT", "/reminders/subscription", json=self.subscription(name, messages=True, **extra),
                         headers={"X-Reminders-Session": session})

    def prefer(self, checkin, messages, status=200):
        session = self.call("GET", "/reminders")["session_id"]
        return self.call("PUT", "/reminders/preferences", status, json={"checkin": checkin, "messages": messages},
                         headers={"X-Reminders-Session": session})

    def write(self, client=None, status=201):
        return self.call("POST", f"/care/relations/{self.relation}/messages", status, client or self.doctor,
                         json={"body": "[Fictici] CONTINGUT PRIVAT"})

    def transport(self, job, settings, now, wanted):
        if not wanted():
            return Result("failed", reason="not_needed")
        self.outbox.append(job)
        return self.answers.pop(0) if self.answers else Result("sent")

    def notices(self, later=0):
        before = len(self.outbox)
        moment = datetime.now(UTC) + timedelta(seconds=later)
        with patch.object(scheduler, "due_slot", return_value=None):
            scheduler.tick(self.path, vapid.load(), self.transport, lambda: moment)
        return [job["kind"] for job in self.outbox[before:]]

    def test_each_message_is_announced_once_and_several_together(self):
        self.write()  # anterior a l'activació: històric
        self.assertTrue(self.enable()["messages"])
        self.assertEqual(self.notices(), [])
        self.write()
        self.write()
        self.assertEqual(self.notices(), ["message"])
        self.assertEqual(self.notices() + self.notices(60), [])
        self.write()
        self.assertEqual(self.notices(), ["message"])

    def test_only_a_professional_writing_to_the_patient_counts(self):
        self.enable()
        self.write(self.client)  # el mateix pacient
        self.assertEqual(self.notices(), [])
        # El fòrum: una publicació del professional no és cap missatge.
        channel = self.conn.execute("SELECT id FROM forum_channels LIMIT 1").fetchone()[0]
        self.conn.execute("INSERT INTO forum_posts (id, channel_id, author_id, body, created_at) VALUES ('p', ?, ?, 'x', ?)",
                          (channel, self.professional, datetime.now(UTC).isoformat()))
        self.assertEqual(self.notices(), [])

    def test_relink_at_identical_timestamp_only_notifies_current_generation(self):
        self.enable()
        stamp = datetime.now(UTC).isoformat()
        with patch.object(self.community, "now", return_value=stamp):
            self.write()
            self.community.transition(self.conn, self.relation, "revoked", "revoked_at")
            link = self.community.request_relation(self.conn, self.patient, self.professional)
            self.assertEqual(link["id"], self.relation)
            self.community.transition(self.conn, self.relation, "active", "accepted_at")
            self.assertEqual(self.notices(), [])
            self.write()
            self.assertEqual(self.notices(), ["message"])
            self.assertEqual(self.notices(), [])

    def test_relation_verification_and_reading_are_respected(self):
        self.enable()
        changes = (
            ("UPDATE care_relations SET status = 'revoked'", "UPDATE care_relations SET status = 'active'"),
            ("UPDATE care_relations SET requested_at = '2099-01-01T00:00:00+00:00'",
             "UPDATE care_relations SET requested_at = '2026-01-01T00:00:00+00:00'"),
            ("UPDATE account_roles SET verification = 'pending'", "UPDATE account_roles SET verification = 'verified'"),
        )
        for change, restore in changes:
            with self.subTest(change):
                self.write()
                self.conn.execute(change)
                self.assertEqual(self.notices(), [])
                self.conn.execute(restore)
                self.assertEqual(self.notices(), ["message"])
        self.write()
        self.call("GET", f"/care/relations/{self.relation}/messages")  # el pacient el llegeix abans de la passada
        self.assertEqual(self.notices(), [])

    def test_reading_while_preparing_cancels_the_notice(self):
        self.enable()
        self.write()
        self.transport = lambda job, settings, now, wanted: (
            self.call("GET", f"/care/relations/{self.relation}/messages"), self.outbox.extend([job] * wanted()),
            Result("failed"))[-1]
        self.assertEqual(self.notices(), [])

    def test_preferences_and_removal(self):
        self.enable()
        self.assertFalse(self.prefer(True, False)["messages"])
        self.write()
        self.assertEqual(self.notices(), [])
        self.assertTrue(self.prefer(True, True)["messages"])
        self.assertEqual(self.notices(), [])  # els d'abans d'encendre-ho no compten
        self.write()
        self.assertEqual(self.notices(), ["message"])
        self.deactivate()
        self.write()
        self.assertEqual(self.notices(), [])
        self.prefer(True, True, 409)
        self.enable("nou")
        self.assertEqual(self.notices(), [])

    def test_old_cached_app_does_not_turn_messages_on_and_renewal_keeps_the_choice(self):
        self.assertFalse(self.activate("a")["messages"])
        self.prefer(False, True)
        state = self.call("GET", "/reminders")
        renewed = self.call("PUT", "/reminders/subscription", json=self.subscription("b", previous=state["endpoint_id"]))
        self.assertEqual((renewed["checkin"], renewed["messages"]), (False, True))

    def test_retries_are_bounded_and_wait_even_with_newer_messages(self):
        self.enable()
        self.write()
        self.answers = [Result("retry", reason="http_503")] * 5
        self.assertEqual(self.notices(), ["message"])
        self.write()
        self.assertEqual(self.notices(5), [])
        self.assertEqual([len(self.notices(later)) for later in (65, 70, 400, 900, 2000)], [1, 0, 1, 0, 0])

    def test_stale_messages_are_not_announced_after_a_long_stop(self):
        self.enable()
        self.write()
        self.assertEqual(self.notices(7 * 3600), [])

    def test_crash_and_concurrent_processes_never_repeat(self):
        self.enable()
        self.write()
        moment = datetime.now(UTC)
        barrier = threading.Barrier(4)

        def worker(_):
            barrier.wait()
            return scheduler.tick(self.path, vapid.load(), self.transport, lambda: moment)

        with patch.object(scheduler, "due_slot", return_value=None), ThreadPoolExecutor(4) as pool:
            self.assertEqual(sum(pool.map(worker, range(4))), 1)
        self.write()
        conn = scheduler.connect(self.path)
        self.assertIsNotNone(scheduler.claim_messages(
            conn, conn.execute("SELECT session_hash FROM reminder_subscriptions").fetchone()[0], vapid.load().key_id, datetime.now(UTC)))
        conn.close()
        self.assertEqual(self.notices(), [])

    def test_the_chat_can_write_while_a_notice_is_being_sent(self):
        self.enable()
        self.write()
        self.transport = lambda *_: (self.write(), self.outbox.append({"kind": "message"}), Result("sent"))[-1]
        self.assertEqual(self.notices(), ["message"])

    def test_test_notice_goes_through_the_scheduler(self):
        session = {"X-Reminders-Session": self.call("GET", "/reminders")["session_id"]}
        self.call("POST", "/reminders/test", 409, headers=session)
        self.enable()
        self.call("POST", "/reminders/test", 409)
        self.assertFalse(self.call("GET", "/reminders")["scheduler_alive"])
        self.assertEqual(self.call("POST", "/reminders/test", 202, headers=session)["test"]["state"], "queued")
        self.call("POST", "/reminders/test", 429, headers=session)
        self.answers = [Result("failed", reason="http_403")]
        self.assertEqual(self.notices() + self.notices(), ["test"])
        state = self.call("GET", "/reminders")
        self.assertEqual(state["test"], {"state": "failed", "reason": "http_403"})
        self.assertTrue(state["scheduler_alive"])

    def test_diagnosis_says_what_fails_without_private_data(self):
        from backend.reminders import diagnose

        self.enable("SECRET-DEL-DISPOSITIU")
        now = datetime.now(UTC).timestamp()
        self.assertFalse(diagnose.report(self.path, vapid.load(), now)[1])  # cap passada encara
        self.write()
        self.answers = [Result("failed", reason="http_403")]
        self.notices()
        lines, good = diagnose.report(self.path, vapid.load(), now)
        text = "\n".join(lines)
        self.assertTrue(good, text)
        self.assertIn("1 failed (http_403)", text)
        self.assertIn("missatges: 1", text)
        for private in ("SECRET", "PRIVAT", "DEMO-", self.patient, os.environ["DEMA_VAPID_PRIVATE_KEY"]):
            self.assertNotIn(private, text)
        lines, good = diagnose.report(self.path, None, now)
        self.assertFalse(good)
        self.assertIn("FALTEN", lines[0])


# Els casos comuns ja s'executen a HttpTests.
for name in [name for name in vars(HttpTests) if name.startswith("test_")]:
    setattr(MessageTests, name, None)


if __name__ == "__main__":
    unittest.main()
