"""Auditoria del lliurament: de l'hora local a la petició HTTP, amb caigudes i reinicis.

El servei de push és l'única peça simulada: xifratge, signatura, reserves i base de dades són els de veritat.
Cap prova surt a la xarxa i tots els comptes, claus i dispositius són ficticis.
"""
import contextlib
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

import httpx
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.community import store as community
from backend.reminders import diagnose, push, scheduler, store, vapid
from backend.reminders.vapid import b64decode, b64encode, public_bytes

MADRID = ZoneInfo("Europe/Madrid")
ROOT = Path(__file__).resolve().parent.parent
SECRETS = ("SECRET", "NOM-DEL-METGE", "DEMO-")


def local(day, hour, minute=0, second=0):
    return datetime(day.year, day.month, day.day, hour, minute, second, tzinfo=MADRID).astimezone(UTC)


class Provider:
    """Servei de push de mentida. Desxifra el que rep amb la clau del dispositiu, com faria el navegador."""

    def __init__(self):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.p256dh, self.auth = b64encode(public_bytes(self.key.public_key())), b64encode(os.urandom(16))
        self.received, self.answers, self.before = [], [], None

    def post(self, _client, url, *, content, headers, **_):
        if self.before:
            self.before()
        answer = self.answers.pop(0) if self.answers else 201
        if isinstance(answer, Exception):
            raise answer
        self.received.append({"url": str(url), "headers": headers, "payload": self.decrypt(content)})
        return answer if isinstance(answer, httpx.Response) else httpx.Response(answer)

    def decrypt(self, body):
        salt, sender = body[:16], body[21:86]
        shared = self.key.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), sender))
        info = b"WebPush: info\0" + public_bytes(self.key.public_key()) + sender
        ikm = push.derive(shared, b64decode(self.auth), info, 32)
        return AESGCM(push.derive(ikm, salt, b"Content-Encoding: aes128gcm\0", 16)).decrypt(
            push.derive(ikm, salt, b"Content-Encoding: nonce\0", 12), body[86:], None).rstrip(b"\x02")


class DeliveryTests(unittest.TestCase):
    DAY = date(2026, 12, 14)

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = str(Path(folder.name) / "avisos.db")
        self.provider = Provider()
        keys = {"DEMA_VAPID_PRIVATE_KEY": vapid.generate(), "DEMA_VAPID_SUBJECT": "mailto:prova@example.org",
                "DEMA_REMINDERS_SCHEDULER": "0", "DEMA_SECURE_COOKIES": "0"}
        for patcher in (patch.dict(os.environ, keys), patch.object(httpx.Client, "post", lambda client, url, **options: self.provider.post(client, url, **options)),
                        patch.object(push, "public_addresses", return_value=["192.0.2.1"])):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.config = vapid.load()
        self.app = create_app(self.path)
        self.patient = self.enter("DEMO-PACIENT1")
        self.user = self.call(self.patient, "GET", "/auth/session")["user"]["id"]
        self.conn = scheduler.connect(self.path)
        self.addCleanup(self.conn.close)
        self.activate(self.patient, "un")
        # Les proves fixen el dia: la sessió i l'alta han de ser d'abans i no caducar-hi.
        self.conn.execute("UPDATE reminder_subscriptions SET created_at = 0")
        self.conn.execute("UPDATE sessions SET expires_at = '2099-01-01T00:00:00+00:00'")

    def enter(self, alias):
        client = self.enterContext(TestClient(self.app))
        self.call(client, "POST", "/auth/register", json={
            "alias": alias, "password": "contrasenya fictícia", "name": "NOM-DEL-METGE"})
        self.consent(client, True)
        return client

    def consent(self, client, health):
        return self.call(client, "PUT", "/consents", json={"health": health, "weather": False, "research": False})

    def call(self, client, method, path, status=200, **options):
        response = client.request(method, f"/api/v1{path}", **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def activate(self, client, name):
        session = self.call(client, "GET", "/reminders")["session_id"]
        return self.call(client, "PUT", "/reminders/subscription", headers={"X-Reminders-Session": session}, json={
            "endpoint": f"https://fcm.googleapis.com/fcm/send/SECRET-{name}", "messages": True,
            "keys": {"p256dh": self.provider.p256dh, "auth": self.provider.auth}})

    def tick(self, moment):
        """Una passada sencera com la del servidor. Retorna els avisos que han arribat al servei."""
        before = len(self.provider.received)
        scheduler.tick(self.path, self.config, clock=lambda: moment)
        return [json.loads(item["payload"])["type"] for item in self.provider.received[before:]]

    def states(self):
        return [tuple(row) for row in self.conn.execute("SELECT slot, state, reason FROM reminder_deliveries ORDER BY day, slot")]

    def professional(self):
        doctor = self.enter("DEMO-METGE001")
        identity = self.call(doctor, "GET", "/auth/session")["user"]["id"]
        community.set_role(self.conn, identity, "professional", "verified", True)
        self.conn.execute(
            "INSERT INTO care_relations (id, patient_id, professional_id, status, requested_at, accepted_at, permissions) "
            "VALUES ('vincle', ?, ?, 'active', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00', '{}')",
            (self.user, identity))
        return lambda: self.call(doctor, "POST", "/care/relations/vincle/messages", 201, json={"body": "TEXT SECRET"})

    def now(self, later=0):
        """Ara mateix, però amb les franges del registre fora de joc: només es miren els missatges."""
        self.conn.execute("UPDATE reminder_subscriptions SET checkin = 0")
        return datetime.now(UTC) + timedelta(seconds=later)

    # ---------- Hora local ----------

    def test_every_madrid_slot_over_both_clock_changes(self):
        """Dos dies abans i després de cada canvi, minut a minut: 12, 18 i 21 locals, ni més ni menys."""
        for change, offsets in ((date(2027, 3, 28), {1, 2}), (date(2026, 10, 25), {1, 2})):
            start, end = local(change - timedelta(days=2), 0), local(change + timedelta(days=3), 0)
            opened, seen, moment = [], set(), start
            while moment < end:
                due = scheduler.due_slot(moment, "Europe/Madrid")
                if due and due[:2] not in seen:
                    seen.add(due[:2])
                    opened.append(moment.astimezone(MADRID))
                moment += timedelta(minutes=1)
            with self.subTest(change=change):
                self.assertEqual([(item.hour, item.minute) for item in opened], [(12, 0), (18, 0), (21, 0)] * 5)
                self.assertEqual({int(item.utcoffset().total_seconds() // 3600) for item in opened}, offsets)

    def test_the_day_of_each_change_is_delivered_once_per_slot(self):
        for day, utc_hours in ((date(2026, 10, 24), (10, 16, 19)), (date(2026, 10, 25), (11, 17, 20)),
                               (date(2027, 3, 27), (11, 17, 20)), (date(2027, 3, 28), (10, 16, 19))):
            for hour in utc_hours:
                exact = datetime(day.year, day.month, day.day, hour, tzinfo=UTC)
                with self.subTest(exact=exact):
                    self.assertEqual(self.tick(exact - timedelta(seconds=1)), [])
                    self.assertEqual(self.tick(exact), ["checkin"])
                    self.assertEqual(self.tick(exact + timedelta(seconds=10)), [])
                    self.assertEqual(self.tick(exact + timedelta(hours=1)), [])

    # ---------- Quan ja no toca ----------

    def test_complete_entry_stops_the_day_even_at_the_last_moment(self):
        done = ("INSERT OR REPLACE INTO daily_entries (user_id, date, timezone, created_at, updated_at, values_json, "
                "usual, complete) VALUES (?, ?, 'Europe/Madrid', '', '', '{}', 0, ?)")
        self.conn.execute(done, (self.user, str(self.DAY), 0))  # a mitges no compta
        self.assertEqual(self.tick(local(self.DAY, 12)), ["checkin"])
        encrypt = push.encrypt

        def meanwhile(*arguments):
            self.conn.execute(done, (self.user, str(self.DAY), 1))
            return encrypt(*arguments)

        with patch.object(push, "encrypt", side_effect=meanwhile):
            self.assertEqual(self.tick(local(self.DAY, 18)), [])
        self.assertEqual(self.states()[-1], (18, "failed", "not_needed"))
        self.assertEqual(self.tick(local(self.DAY, 21)), [])
        self.assertEqual(self.tick(local(self.DAY + timedelta(days=1), 12)), ["checkin"])

    def test_withdrawn_consent_expired_session_and_logout_stop_both_kinds(self):
        write = self.professional()
        stops = {
            "sessió caducada": lambda: self.conn.execute(
                "UPDATE sessions SET expires_at = ? WHERE user_id = ?", (self.now(-1).isoformat(), self.user)),
            "permís retirat": lambda: self.consent(self.patient, False),
            "sessió tancada": lambda: self.call(self.patient, "POST", "/auth/logout", 204),
        }
        for name, stop in stops.items():
            with self.subTest(name), self.restored():
                write()
                stop()
                self.assertEqual(self.tick(self.now()), [])
                self.conn.execute("UPDATE reminder_subscriptions SET checkin = 1")
                self.assertEqual(self.tick(local(self.DAY, 12)), [])
        write()
        self.assertEqual(self.tick(self.now()), ["message"])  # sense cap d'aquests canvis sí que arriba

    @contextlib.contextmanager
    def restored(self):
        """Torna la base de dades al punt de partida en acabar."""
        with contextlib.closing(sqlite3.connect(":memory:")) as copy:
            self.conn.backup(copy)
            yield
            copy.backup(self.conn)

    # ---------- Caigudes, reintents i reinicis ----------

    def test_outage_is_retried_and_delivered_once(self):
        refused = httpx.ConnectError("fictici")
        start = local(self.DAY, 12)
        self.provider.answers = [refused, 503, 201]
        self.assertEqual(self.tick(start), [])
        self.assertEqual(self.states(), [(12, "retry", "connection")])
        self.assertEqual(self.tick(start + timedelta(seconds=30)), [])
        self.assertEqual(len(self.provider.answers), 2)  # abans d'hora ni s'ha provat
        self.tick(start + timedelta(seconds=61))
        self.assertEqual(self.states(), [(12, "retry", "http_503")])
        self.assertEqual(self.tick(start + timedelta(seconds=362)), ["checkin"])
        self.assertEqual(self.states(), [(12, "sent", None)])
        self.assertEqual(self.tick(start + timedelta(seconds=700)), [])

    def test_ambiguous_answers_are_never_repeated(self):
        for day, answer in enumerate((httpx.ReadTimeout("fictici"), 500, 502)):
            with self.subTest(answer):
                self.provider.answers = [answer]
                start = local(self.DAY + timedelta(days=day), 12)
                self.tick(start)
                self.assertEqual(self.states()[-1][1], "failed")
                self.assertEqual(self.tick(start + timedelta(minutes=10)), [])

    def test_absurd_retry_after_does_not_break_the_pass(self):
        for day, value in enumerate(("9" * 30, "Fri, 31 Dec 9999 23:59:59 GMT", "nocal")):
            with self.subTest(value):
                start = local(self.DAY + timedelta(days=day), 12)
                self.provider.answers = [httpx.Response(429, headers={"Retry-After": value})]
                self.tick(start)
                self.assertEqual(self.states()[-1], (12, "retry", "http_429"))

    def test_server_down_at_the_hour_recovers_only_inside_the_window(self):
        self.assertEqual(self.tick(local(self.DAY, 12, 29)), ["checkin"])  # torna a les 12:29
        self.assertEqual(self.tick(local(self.DAY, 18, 31)), [])           # torna massa tard
        self.assertEqual(self.tick(local(self.DAY, 21)), ["checkin"])      # i no s'acumula res

    def crash(self, moment, when):
        """Un altre procés fa la passada i mor de cop, sense tancar res, abans o després de lliurar."""
        code = f"""
import os, datetime
from backend.reminders import push, scheduler, vapid
def transport(job, config, now, wanted):
    wanted()
    if {when!r} == "lliurat":
        print("LLIURAT", flush=True)
    os._exit(9)
if {when!r} == "abans":
    scheduler.claim = scheduler.claim_messages = lambda *_: os._exit(9)
scheduler.tick({self.path!r}, vapid.load(), transport, lambda: datetime.datetime.fromisoformat({moment.isoformat()!r}))
"""
        done = subprocess.run([sys.executable, "-B", "-c", code], cwd=ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 9, done.stderr)
        return done.stdout.count("LLIURAT")

    def test_killed_process_never_duplicates_a_reminder(self):
        start = local(self.DAY, 12)
        self.assertEqual(self.crash(start, "abans"), 0)
        self.assertEqual(self.tick(start + timedelta(seconds=10)), ["checkin"])  # no s'havia reservat: encara surt
        evening = local(self.DAY, 18)
        self.assertEqual(self.crash(evening, "lliurat"), 1)
        for later in (10, 120, 900):
            self.assertEqual(self.tick(evening + timedelta(seconds=later)), [])
        self.assertEqual(self.tick(local(self.DAY, 21)), ["checkin"])

    def test_killed_process_never_duplicates_a_message(self):
        write = self.professional()
        write()
        self.assertEqual(self.crash(self.now(), "abans"), 0)
        self.assertEqual(self.tick(self.now(10)), ["message"])
        write()
        self.assertEqual(self.crash(self.now(), "lliurat"), 1)
        self.assertEqual(self.tick(self.now(10)) + self.tick(self.now(900)), [])
        write()
        self.assertEqual(self.tick(self.now()), ["message"])

    def test_message_survives_an_outage_and_a_restart(self):
        write = self.professional()
        write()
        self.provider.answers = [OSError("xarxa"), httpx.ConnectTimeout("fictici")]
        with patch.object(push, "public_addresses", side_effect=OSError("dns")):
            self.assertEqual(self.tick(self.now()), [])
        self.provider.answers = []
        write()  # arriba un altre missatge mentre s'espera
        self.assertEqual(self.tick(self.now(10)), [])
        self.assertEqual(self.tick(self.now(65)), ["message"])  # un sol avís per a tots dos
        self.assertEqual(self.tick(self.now(400)), [])

    # ---------- Privacitat ----------

    def test_nothing_sensitive_reaches_the_push_service_or_the_logs(self):
        self.professional()()
        with self.assertLogs(level="DEBUG") as logs:
            scheduler.log.debug("inici")
            self.assertEqual(self.tick(self.now()), ["message"])
            self.conn.execute("UPDATE reminder_subscriptions SET checkin = 1")
            self.assertEqual(self.tick(local(self.DAY, 12)), ["checkin"])
            self.provider.answers = [RuntimeError("SECRET")]
            self.tick(local(self.DAY, 18))
        self.assertEqual([item["payload"] for item in self.provider.received], [b'{"type":"message"}', b'{"type":"checkin"}'])
        for item in self.provider.received:
            visible = json.dumps(item["headers"])
            for secret in (*SECRETS, self.user, os.environ["DEMA_VAPID_PRIVATE_KEY"]):
                self.assertNotIn(secret, visible)
        for secret in (*SECRETS, self.user, os.environ["DEMA_VAPID_PRIVATE_KEY"]):
            self.assertNotIn(secret, "\n".join(logs.output))

    # ---------- Diagnòstic ----------

    def diagnosis(self, now, **environment):
        with patch.dict(os.environ, environment), patch.object(diagnose.time, "time", return_value=now.timestamp()), \
                patch.dict(os.environ, {"DEMA_DB_PATH": self.path}), contextlib.redirect_stdout(io.StringIO()) as output, \
                patch.object(vapid.log, "warning"):
            code = diagnose.main([])
        text = output.getvalue()
        for secret in (*SECRETS, self.user, *(value for key, value in {**os.environ, **environment}.items()
                                             if key.startswith("DEMA_VAPID") and value)):
            self.assertNotIn(secret, text)
        return code, text

    def test_diagnosis_tells_apart_keys_scheduler_and_subscription(self):
        now = local(self.DAY, 12)
        self.provider.answers = [410]
        self.tick(now)
        on = {"DEMA_REMINDERS_SCHEDULER": "1"}
        later = now + timedelta(hours=1)

        code, text = self.diagnosis(now, **on)
        self.assertEqual(code, 0, text)  # el servidor està bé: el problema és del dispositiu
        self.assertIn("Programador: en marxa", text)
        self.assertIn("http_410 (1): la subscripció del dispositiu ha caducat", text)

        code, text = self.diagnosis(later, **on)
        self.assertEqual(code, 1)
        self.assertIn("Claus VAPID: correctes", text)
        self.assertIn("Programador: ATURAT, última passada fa 3600 s", text)

        code, text = self.diagnosis(later, DEMA_REMINDERS_SCHEDULER="0")
        self.assertEqual(code, 1)
        self.assertIn("Programador: APAGAT a la configuració", text)

        code, text = self.diagnosis(later, DEMA_VAPID_PRIVATE_KEY="", DEMA_VAPID_SUBJECT="", **on)
        self.assertEqual(code, 1)
        self.assertIn("FALTEN a l'entorn (DEMA_VAPID_PRIVATE_KEY i DEMA_VAPID_SUBJECT)", text)
        self.assertIn("no s'engega sense claus", text)
        self.assertIn("FALTEN a l'entorn (DEMA_VAPID_SUBJECT)", self.diagnosis(later, DEMA_VAPID_SUBJECT="")[1])
        self.assertIn("el contingut no és correcte", self.diagnosis(later, DEMA_VAPID_PRIVATE_KEY="clau-dolenta")[1])

    def test_diagnosis_explains_a_rejected_signature_and_a_changed_key(self):
        now = local(self.DAY, 12)
        self.provider.answers = [403]
        self.tick(now)
        self.assertIn("http_403 (1): el servei no accepta la signatura", self.diagnosis(now)[1])
        self.assertIn("1 d'una altra clau", self.diagnosis(now, DEMA_VAPID_PRIVATE_KEY=vapid.generate())[1])

    def test_the_app_tells_a_person_the_same_story(self):
        """Perfil: servidor sense claus, programador aturat o dispositiu caducat són tres estats diferents."""
        with patch.dict(os.environ, {"DEMA_VAPID_PRIVATE_KEY": "", "DEMA_VAPID_SUBJECT": ""}):
            self.assertFalse(self.call(self.patient, "GET", "/reminders")["configured"])
        state = self.call(self.patient, "GET", "/reminders")
        self.assertEqual((state["configured"], state["active"], state["scheduler_alive"]), (True, True, False))
        self.provider.answers = [410]
        self.call(self.patient, "POST", "/reminders/test", 202, headers={"X-Reminders-Session": state["session_id"]})
        self.assertEqual(self.tick(self.now()), ["test"])
        state = self.call(self.patient, "GET", "/reminders")
        self.assertEqual((state["configured"], state["active"], state["scheduler_alive"]), (True, False, True))


if __name__ == "__main__":
    unittest.main()
