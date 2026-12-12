"""Subscripcions i control de cada franja a SQLite.

Una subscripció penja de la sessió iniciada en aquell navegador. Tancar la sessió o esborrar el compte
l'elimina en cascada i retirar el permís de salut l'elimina amb un disparador, dins la mateixa transacció.
El control de franges penja de la sessió, no de la subscripció: desactivar i reactivar no repeteix cap avís.
"""
import hashlib
import math
import sqlite3

MAX_DEVICES = 10

# Columnes afegides després de la primera versió. Les subscripcions que ja hi havia només van acceptar el
# recordatori del registre: els missatges hi queden apagats fins que la persona els activi.
ADDED = {
    "reminder_subscriptions": {
        "checkin": "INTEGER NOT NULL DEFAULT 1",
        "messages_since": "REAL",  # NULL: apagats. Si no, només compten els missatges posteriors
        "test_at": "REAL",
        "test_state": "TEXT",
        "test_reason": "TEXT",
    },
    "reminder_deliveries": {"reason": "TEXT"},
}


def schema(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS reminder_subscriptions (
            session_hash BLOB PRIMARY KEY NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            endpoint TEXT UNIQUE NOT NULL,
            p256dh TEXT NOT NULL,
            auth TEXT NOT NULL,
            key_id TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS reminder_subscriptions_user_idx ON reminder_subscriptions(user_id);
        CREATE TABLE IF NOT EXISTS reminder_deliveries (
            session_hash BLOB NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
            day TEXT NOT NULL,
            slot INTEGER NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'retry', 'failed')),
            attempts INTEGER NOT NULL,
            retry_at INTEGER,
            PRIMARY KEY (session_hash, day, slot)
        );
        CREATE TRIGGER IF NOT EXISTS reminder_health_revoked AFTER UPDATE OF consents ON users
        WHEN NOT COALESCE(json_extract(NEW.consents, '$.health'), 0)
        BEGIN
            DELETE FROM reminder_subscriptions WHERE user_id = NEW.id;
        END;
        -- Sense clau forana a care_messages: aquest mòdul només llegeix el xat.
        CREATE TABLE IF NOT EXISTS reminder_messages (
            session_hash BLOB NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
            message_id TEXT NOT NULL,
            state TEXT NOT NULL CHECK (state IN ('sending', 'sent', 'retry', 'failed')),
            attempts INTEGER NOT NULL,
            retry_at INTEGER,
            reason TEXT,
            claimed_at REAL NOT NULL,
            PRIMARY KEY (session_hash, message_id)
        );
        CREATE TABLE IF NOT EXISTS reminder_heartbeat (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            ticked_at REAL NOT NULL
        );
    """)
    for table, columns in ADDED.items():
        existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
        for name, declaration in columns.items():
            if name in existing:
                continue
            try:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {declaration}")
            except sqlite3.OperationalError as error:
                if "duplicate column" not in str(error):  # un altre procés ho ha fet alhora
                    raise


def endpoint_id(endpoint):
    """Empremta que el navegador compara amb la seva subscripció sense que l'API en retorni l'endpoint."""
    return hashlib.sha256(endpoint.encode("ascii")).hexdigest()


def session_id(session_hash):
    """Lliga un gest a la sessió on va començar, encara que una altra pestanya canviï la galeta pel camí."""
    return hashlib.sha256(b"dema-reminders:" + session_hash).hexdigest()


def current(conn, session_hash, key_id):
    return conn.execute(
        "SELECT * FROM reminder_subscriptions WHERE session_hash = ? AND key_id = ?", (session_hash, key_id),
    ).fetchone()


def save(conn, session_hash, user_id, endpoint, p256dh, auth, key_id, now, *, renewal=False, messages=False):
    # El mateix navegador amb una altra sessió o un altre compte: la subscripció anterior deixa de valer.
    conn.execute(
        "DELETE FROM reminder_subscriptions WHERE endpoint = ? AND session_hash != ?", (endpoint, session_hash),
    )
    # Una renovació conserva les preferències i la data d'activació. Una alta nova la posa a ara: comença a la franja següent.
    conn.execute("""
        INSERT INTO reminder_subscriptions (session_hash, user_id, endpoint, p256dh, auth, key_id, created_at,
                                            messages_since)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (session_hash) DO UPDATE SET
            endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, key_id = excluded.key_id,
            created_at = CASE WHEN ? THEN reminder_subscriptions.created_at ELSE excluded.created_at END,
            checkin = CASE WHEN ? THEN reminder_subscriptions.checkin ELSE 1 END,
            messages_since = CASE WHEN ? THEN reminder_subscriptions.messages_since ELSE excluded.messages_since END
    """, (session_hash, user_id, endpoint, p256dh, auth, key_id, math.ceil(now), now if messages else None,
          renewal, renewal, renewal))
    conn.execute("""
        DELETE FROM reminder_subscriptions WHERE user_id = ? AND session_hash NOT IN (
            SELECT session_hash FROM reminder_subscriptions WHERE user_id = ?
            ORDER BY session_hash = ? DESC, created_at DESC LIMIT ?
        )
    """, (user_id, user_id, session_hash, MAX_DEVICES))


def remove(conn, session_hash):
    conn.execute("DELETE FROM reminder_subscriptions WHERE session_hash = ?", (session_hash,))


def set_preferences(conn, session_hash, checkin, messages, now):
    """Encendre els missatges els compta des d'ara: mai s'avisa dels que ja hi havia."""
    conn.execute("""
        UPDATE reminder_subscriptions SET checkin = ?,
            messages_since = CASE WHEN ? THEN COALESCE(messages_since, ?) END
        WHERE session_hash = ?
    """, (checkin, messages, now, session_hash))


def request_test(conn, session_hash, now):
    conn.execute("UPDATE reminder_subscriptions SET test_at = ?, test_state = 'queued', test_reason = NULL "
                 "WHERE session_hash = ?", (now, session_hash))


def last_delivery(conn, session_hash):
    return conn.execute(
        "SELECT day, slot, state, reason FROM reminder_deliveries WHERE session_hash = ? ORDER BY day DESC, slot DESC LIMIT 1",
        (session_hash,),
    ).fetchone()


def heartbeat(conn):
    row = conn.execute("SELECT ticked_at FROM reminder_heartbeat WHERE id = 1").fetchone()
    return row[0] if row else None
