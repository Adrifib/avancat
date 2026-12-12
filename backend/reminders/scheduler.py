"""Programador persistent: decideix quina franja toca, la reserva a SQLite i n'envia l'avís un sol cop."""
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
TICK_SECONDS = 30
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
    if row is None:
        return None
    due = due_slot(now, json.loads(row["profile"]).get("timezone", DEFAULT_TIMEZONE))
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


def finish(conn, job, result, now):
    state, retry_at = result.state, None
    with transaction(conn):
        if state == "gone":
            # Si mentrestant s'ha renovat, l'endpoint nou es conserva.
            conn.execute("DELETE FROM reminder_subscriptions WHERE session_hash = ? AND endpoint = ?",
                         (job["session_hash"], job["endpoint"]))
            state = "failed"
        elif state == "retry":
            if job["attempts"] > len(BACKOFF_SECONDS):
                state = "failed"
            else:
                wait = max(BACKOFF_SECONDS[job["attempts"] - 1], result.retry_after or 0)
                retry_at = math.ceil(now.timestamp()) + wait
        conn.execute("""
            UPDATE reminder_deliveries SET state = ?, retry_at = ? WHERE session_hash = ? AND day = ? AND slot = ?
        """, (state, retry_at, job["session_hash"], job["day"], job["slot"]))


def tick(path, config, transport=push.send, clock=lambda: datetime.now(UTC)):
    """Una passada. Retorna quants avisos ha acceptat el servei de push."""
    sent = 0
    conn = connect(path)
    try:
        now = clock()
        conn.execute("DELETE FROM reminder_deliveries WHERE day < ?",
                     ((now - timedelta(days=KEEP_DAYS)).date().isoformat(),))
        rows = conn.execute(CANDIDATES, (config.key_id, now.isoformat())).fetchall()
        for row in rows:
            job = claim(conn, row["session_hash"], config.key_id, clock())
            if job is None:
                continue
            try:
                result = transport(job, config, clock().timestamp(),
                                   lambda job=job: unchanged(conn, job, config.key_id, clock()))
            except Exception as error:
                # Només el tipus: el missatge podria contenir l'endpoint.
                log.error("Recordatori no enviat (%s).", type(error).__name__)
                result = push.Result("failed")
            finish(conn, job, result, clock())
            sent += result.state == "sent"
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
