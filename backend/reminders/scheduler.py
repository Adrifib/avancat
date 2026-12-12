"""Programador persistent: decideix què toca avisar, ho reserva a SQLite i ho envia un sol cop.

Tres menes d'avís: el registre del dia (per franges), un missatge nou d'un professional i la prova que
demana la persona. Els missatges es llegeixen del xat ja desat; el xat no sap que aquest mòdul existeix.
"""
import json
import logging
import math
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from . import push, vapid

log = logging.getLogger(__name__)
SLOTS = (12, 18, 21)
DEFAULT_TIMEZONE = "Europe/Madrid"
GRACE = timedelta(minutes=30)  # passat aquest marge la franja es perd: no s'envien avisos endarrerits
BACKOFF_SECONDS = (60, 300)    # espera abans del segon i del tercer intent, l'últim
TICK_SECONDS = 10
MESSAGE_WINDOW = timedelta(hours=6)  # més antics ja no s'avisen, per exemple després d'una aturada llarga
TEST_SECONDS = 120
KEEP_DAYS = 7

CANDIDATES = """
    SELECT s.*, u.profile FROM reminder_subscriptions s
    JOIN sessions ON sessions.token_hash = s.session_hash AND sessions.user_id = s.user_id
    JOIN users u ON u.id = s.user_id
    WHERE s.key_id = ? AND sessions.expires_at > ? AND json_extract(u.consents, '$.health') = 1
"""


def due_slot(now, timezone):
    """(dia local, hora, venciment UTC) de la franja oberta ara mateix, o None.

    Es calcula des de l'hora local de cada dia, de manera que els canvis d'hora no la desplacen.
    """
    zone = ZoneInfo(timezone)
    day = now.astimezone(zone).date()
    for hour in SLOTS:
        due = datetime(day.year, day.month, day.day, hour, tzinfo=zone).astimezone(UTC)
        if due <= now < due + GRACE:
            return day.isoformat(), hour, due
    return None


def connect(path):
    conn = sqlite3.connect(path, timeout=15, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@contextmanager
def transaction(conn):
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")


def pending(conn, session_hash, key_id, now):
    """Subscripció i franja que toca enviar ara, o None si ja no cal: sessió, permís, hora i registre del dia."""
    row = conn.execute(CANDIDATES + " AND s.session_hash = ?", (key_id, now.isoformat(), session_hash)).fetchone()
    if row is None or not row["checkin"]:
        return None
    due = due_slot(now, json.loads(row["profile"]).get("timezone") or DEFAULT_TIMEZONE)
    if due is None or due[2].timestamp() < row["created_at"]:
        return None
    if conn.execute(
        "SELECT 1 FROM daily_entries WHERE user_id = ? AND date = ? AND complete = 1", (row["user_id"], due[0]),
    ).fetchone():
        return None
    return {**dict(row), "day": due[0], "slot": due[1]}


def claim(conn, session_hash, key_id, now):
    """Reserva la franja d'un dispositiu si encara toca enviar-la."""
    with transaction(conn):
        job = pending(conn, session_hash, key_id, now)
        if job is None:
            return None
        day, slot = job["day"], job["slot"]
        previous = conn.execute(
            "SELECT state, attempts, retry_at FROM reminder_deliveries WHERE session_hash = ? AND day = ? AND slot = ?",
            (session_hash, day, slot),
        ).fetchone()
        # «sending» sense tancar vol dir que el procés va caure a mig enviar: no es repeteix.
        if previous and (previous["state"] != "retry" or previous["retry_at"] > now.timestamp()):
            return None
        attempts = previous["attempts"] + 1 if previous else 1
        conn.execute("""
            INSERT INTO reminder_deliveries (session_hash, day, slot, state, attempts) VALUES (?, ?, ?, 'sending', ?)
            ON CONFLICT (session_hash, day, slot) DO UPDATE SET
                state = 'sending', attempts = excluded.attempts, retry_at = NULL
        """, (session_hash, day, slot, attempts))
        return {**job, "attempts": attempts}


def unchanged(conn, job, key_id, now):
    """Última mirada abans d'enviar: registre completat, baixa o canvi de dispositiu durant la preparació."""
    latest = pending(conn, job["session_hash"], key_id, now)
    return latest is not None and all(latest[key] == job[key] for key in ("endpoint", "day", "slot"))


def settle(conn, job, result, now):
    """(estat final, pròxim intent). Dins d'una transacció: una subscripció caducada s'elimina aquí."""
    if result.state == "gone":
        # Si mentrestant s'ha renovat, l'endpoint nou es conserva.
        conn.execute("DELETE FROM reminder_subscriptions WHERE session_hash = ? AND endpoint = ?",
                     (job["session_hash"], job["endpoint"]))
        return "failed", None
    if result.state == "retry":
        if job["attempts"] > len(BACKOFF_SECONDS):
            return "failed", None
        wait = max(BACKOFF_SECONDS[job["attempts"] - 1], result.retry_after or 0)
        return "retry", math.ceil(now.timestamp()) + wait
    return result.state, None


def finish(conn, job, result, now):
    with transaction(conn):
        state, retry_at = settle(conn, job, result, now)
        conn.execute("""
            UPDATE reminder_deliveries SET state = ?, retry_at = ?, reason = ?
            WHERE session_hash = ? AND day = ? AND slot = ?
        """, (state, retry_at, result.reason, job["session_hash"], job["day"], job["slot"]))


def device(conn, session_hash, key_id, now):
    return conn.execute(CANDIDATES + " AND s.session_hash = ?", (key_id, now.isoformat(), session_hash)).fetchone()


def unread_messages(conn, row, now):
    """Missatges de professionals que aquest dispositiu encara no ha vist ni estava avisat abans d'activar-los.

    Mateixes condicions que el xat: vincle actiu, professional verificat i res d'un vincle anterior. El fòrum
    és en una altra taula i no hi entra.
    """
    from backend.community.store import is_verified_professional, role_of

    if row["messages_since"] is None:
        return []
    since = max(datetime.fromtimestamp(row["messages_since"], UTC), now - MESSAGE_WINDOW)
    found = conn.execute("""
        SELECT m.id, r.professional_id FROM care_messages m JOIN care_relations r ON r.id = m.relation_id
        WHERE r.patient_id = ? AND r.status = 'active' AND m.sender_id = r.professional_id AND m.read_at IS NULL
            AND m.generation = r.link_generation
            AND m.created_at >= r.requested_at AND m.created_at >= ? AND m.created_at <= ?
    """, (row["user_id"], since.isoformat(), now.isoformat())).fetchall()
    verified = {sender: is_verified_professional(role_of(conn, sender)) for sender in {item[1] for item in found}}
    return [item[0] for item in found if verified[item[1]]]


def claim_messages(conn, session_hash, key_id, now):
    """Reserva en un sol avís tots els missatges pendents del dispositiu."""
    with transaction(conn):
        row = device(conn, session_hash, key_id, now)
        unread = unread_messages(conn, row, now) if row else []
        if not unread:
            return None
        known = {item["message_id"]: item for item in conn.execute(
            "SELECT message_id, state, attempts, retry_at FROM reminder_messages WHERE session_hash = ?",
            (session_hash,))}
        # El servei de push ha demanat esperar: tampoc s'hi insisteix amb un missatge més nou.
        waiting = [known[message] for message in unread if message in known and known[message]["state"] == "retry"]
        if any(item["retry_at"] > now.timestamp() for item in waiting):
            return None
        messages = [message for message in unread if message not in known or known[message]["state"] == "retry"]
        if not messages:
            return None
        attempts = max((item["attempts"] for item in waiting), default=0) + 1
        conn.executemany("""
            INSERT INTO reminder_messages (session_hash, message_id, state, attempts, claimed_at)
            VALUES (?, ?, 'sending', ?, ?)
            ON CONFLICT (session_hash, message_id) DO UPDATE SET
                state = 'sending', attempts = excluded.attempts, retry_at = NULL
        """, [(session_hash, message, attempts, now.timestamp()) for message in messages])
        return {**dict(row), "kind": "message", "messages": messages, "attempts": attempts}


def messages_unchanged(conn, job, key_id, now):
    """Encara en queda algun per llegir, amb el vincle actiu i aquest dispositiu subscrit."""
    row = device(conn, job["session_hash"], key_id, now)
    return row is not None and row["endpoint"] == job["endpoint"] and not set(job["messages"]).isdisjoint(
        unread_messages(conn, row, now))


def finish_messages(conn, job, result, now):
    with transaction(conn):
        state, retry_at = settle(conn, job, result, now)
        conn.executemany("""
            UPDATE reminder_messages SET state = ?, retry_at = ?, reason = ? WHERE session_hash = ? AND message_id = ?
        """, [(state, retry_at, result.reason, job["session_hash"], message) for message in job["messages"]])


def claim_test(conn, session_hash, key_id, now):
    with transaction(conn):
        row = device(conn, session_hash, key_id, now)
        if row is None or row["test_state"] != "queued" or now.timestamp() - row["test_at"] > TEST_SECONDS:
            return None
        conn.execute("UPDATE reminder_subscriptions SET test_state = 'sending' WHERE session_hash = ?", (session_hash,))
        return {**dict(row), "kind": "test", "attempts": len(BACKOFF_SECONDS) + 1}  # la prova no es reintenta


def test_unchanged(conn, job, key_id, now):
    row = device(conn, job["session_hash"], key_id, now)
    return row is not None and row["endpoint"] == job["endpoint"]


def finish_test(conn, job, result, now):
    with transaction(conn):
        state, _ = settle(conn, job, result, now)
        conn.execute("UPDATE reminder_subscriptions SET test_state = ?, test_reason = ? WHERE session_hash = ?",
                     (state, result.reason, job["session_hash"]))


def deliver(conn, session_hash, config, transport, clock, reserve, still_wanted, close):
    job = reserve(conn, session_hash, config.key_id, clock())
    if job is None:
        return False
    try:
        result = transport(job, config, clock().timestamp(), lambda: still_wanted(conn, job, config.key_id, clock()))
    except Exception as error:
        # Només el tipus: el missatge podria contenir l'endpoint.
        log.error("Avís no enviat (%s).", type(error).__name__)
        result = push.Result("failed", reason="error")
    close(conn, job, result, clock())
    return result.state == "sent"


def tick(path, config, transport=push.send, clock=lambda: datetime.now(UTC)):
    """Una passada. Retorna quants avisos ha acceptat el servei de push."""
    sent = 0
    conn = connect(path)
    try:
        now = clock()
        old = now - timedelta(days=KEEP_DAYS)
        conn.execute("DELETE FROM reminder_deliveries WHERE day < ?", (old.date().isoformat(),))
        conn.execute("DELETE FROM reminder_messages WHERE claimed_at < ?", (old.timestamp(),))
        conn.execute("INSERT INTO reminder_heartbeat VALUES (1, ?) "
                     "ON CONFLICT (id) DO UPDATE SET ticked_at = excluded.ticked_at", (now.timestamp(),))
        rows = conn.execute(CANDIDATES, (config.key_id, now.isoformat())).fetchall()
        for reserve, still_wanted, close in (
            (claim_test, test_unchanged, finish_test),
            (claim, unchanged, finish),
            (claim_messages, messages_unchanged, finish_messages),
        ):
            for row in rows:
                try:
                    sent += deliver(conn, row["session_hash"], config, transport, clock, reserve, still_wanted, close)
                except Exception as error:
                    # Un compte amb dades inesperades no deixa els altres sense avís.
                    log.error("Avís no preparat (%s).", type(error).__name__)
    finally:
        conn.close()
    return sent


def loop(path, config, stop):
    while True:
        started = time.monotonic()
        try:
            tick(path, config)
        except Exception as error:
            log.error("Passada de recordatoris interrompuda (%s).", type(error).__name__)
        if stop.wait(max(1, TICK_SECONDS - (time.monotonic() - started))):
            return


@contextmanager
def running(path):
    """Engega el programador mentre viu l'aplicació (lifespan de backend/app.py)."""
    config = vapid.load()
    if config is None or os.environ.get("DEMA_REMINDERS_SCHEDULER", "1") == "0":
        yield
        return
    stop = threading.Event()
    thread = threading.Thread(target=loop, args=(path, config, stop), name="reminders", daemon=True)
    thread.start()
    try:
        yield
    finally:
        stop.set()
        thread.join(timeout=2 * push.TIMEOUT_SECONDS)
