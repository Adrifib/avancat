"""Límits d'ús persistents (sobreviuen als reinicis): per persona, per IP i total diari."""

import hashlib
import os
from datetime import UTC, datetime, timedelta


DAY = timedelta(days=1)
MINUTE = timedelta(minutes=1)
# (variable, valor per defecte, columna, finestra)
RULES = (
    ("DEMA_VOICE_USER_PER_MINUTE", 5, "user_id", MINUTE),
    ("DEMA_VOICE_IP_PER_MINUTE", 10, "ip", MINUTE),
    ("DEMA_VOICE_USER_PER_DAY", 30, "user_id", DAY),
    ("DEMA_VOICE_IP_PER_DAY", 100, "ip", DAY),
    ("DEMA_VOICE_GLOBAL_PER_DAY", 300, None, DAY),
)


def client_ip_hash(request):
    # L'última entrada de X-Forwarded-For és la que afegeix el proxy; les anteriors les pot inventar el client.
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
    address = forwarded or (request.client.host if request.client else "")
    return hashlib.sha256(address.encode("utf-8", "replace")).hexdigest()


def reserve(conn, user_id, ip, now=None):
    """Anota un ús si cap límit s'ha exhaurit. Cal una transacció d'escriptura (BEGIN IMMEDIATE)."""
    now = now or datetime.now(UTC)
    conn.execute("DELETE FROM assistant_usage WHERE at <= ?", ((now - DAY).isoformat(),))
    keys = {"user_id": user_id, "ip": ip}
    for variable, default, column, window in RULES:
        query = "SELECT COUNT(*) FROM assistant_usage WHERE at > ?"
        params = [(now - window).isoformat()]
        if column:
            query += f" AND {column} = ?"
            params.append(keys[column])
        if conn.execute(query, params).fetchone()[0] >= int(os.environ.get(variable, default)):
            return False
    conn.execute("INSERT INTO assistant_usage (at, user_id, ip) VALUES (?, ?, ?)", (now.isoformat(), user_id, ip))
    return True
