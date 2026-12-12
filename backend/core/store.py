import json
import sqlite3
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import Request

from .catalog import DEFAULT_DISEASE
from .models import DEFAULT_TIMEZONE


def schema(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY NOT NULL,
            alias TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            demo INTEGER NOT NULL CHECK (demo IN (0, 1)),
            password_hash BLOB,
            password_salt BLOB,
            profile TEXT NOT NULL,
            consents TEXT NOT NULL,
            CHECK (
                (demo = 1 AND password_hash IS NULL AND password_salt IS NULL)
                OR (demo = 0 AND password_hash IS NOT NULL AND password_salt IS NOT NULL)
            )
        );
        CREATE TABLE IF NOT EXISTS sessions (
            token_hash BLOB PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS daily_entries (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            date TEXT NOT NULL,
            timezone TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            values_json TEXT NOT NULL,
            usual INTEGER NOT NULL CHECK (usual IN (0, 1)),
            worsening INTEGER CHECK (worsening IN (0, 1)),
            complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
            weather TEXT,
            PRIMARY KEY (user_id, date)
        );
        CREATE TABLE IF NOT EXISTS episodes (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            start_at TEXT NOT NULL,
            end_at TEXT,
            symptoms TEXT NOT NULL,
            intensity INTEGER NOT NULL,
            impact INTEGER NOT NULL,
            notes TEXT NOT NULL,
            infection INTEGER CHECK (infection IN (0, 1)),
            classification TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS episodes_user_start_idx ON episodes(user_id, start_at);
    """)
    migrate_episodes(conn)
    migrate_profiles(conn)


def migrate_profiles(conn):
    """Els perfils d'abans del camp ``disease`` són d'esclerosi múltiple. Idempotent.

    Només toca els que han completat l'enquesta; la resta l'ha de triar encara.
    """
    conn.execute("""
        UPDATE users SET profile = json_set(profile, '$.disease', ?)
        WHERE json_extract(profile, '$.disease') IS NULL
          AND json_extract(profile, '$.complete') = 1
    """, (DEFAULT_DISEASE,))


# Procedencia de episodios, añadida de forma aditiva. Las filas anteriores conservan null.
EPISODE_PROVENANCE_COLUMNS = (
    ("symptom_change", "TEXT CHECK (symptom_change IN ('new', 'usual_worse', 'unknown'))"),
    ("reported_type", "TEXT CHECK (reported_type IN ('relapse', 'pseudo', 'fatigue', 'other'))"),
    ("type_source", "TEXT CHECK (type_source IN ('suspected', 'self_reported', 'clinician_reported'))"),
    ("crisis_signs", "TEXT"),
    ("recorded_at", "TEXT"),
    ("updated_at", "TEXT"),
)
PROVENANCE_FIELDS = ("symptom_change", "reported_type", "type_source", "crisis_signs")
EDITABLE_EPISODE_FIELDS = (
    "start_at", "end_at", "symptoms", "intensity", "impact", "notes", "infection", "classification",
) + PROVENANCE_FIELDS


def migrate_episodes(conn):
    """Idempotente: añade solo las columnas que faltan. Tolera otro proceso migrando a la vez."""
    existing = {row[1] for row in conn.execute("PRAGMA table_info(episodes)")}
    for name, declaration in EPISODE_PROVENANCE_COLUMNS:
        if name in existing:
            continue
        try:
            conn.execute(f"ALTER TABLE episodes ADD COLUMN {name} {declaration}")
        except sqlite3.OperationalError as error:
            if "duplicate column" not in str(error).lower():
                raise


def utc_now():
    """Reloj del servidor para timestamps de episodios (sustituible en pruebas)."""
    return datetime.now(UTC)


def db(request: Request):
    conn = sqlite3.connect(request.app.state.db_path, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        # Forecast reads can persist issued snapshots and weather cache entries.
        # Algunes lectures escriuen (instantànies de predicció, memòria cau del temps, informes que es generen
        # en consultar-los): obren la transacció com a escriptura per evitar «database is locked».
        path = request.url.path
        write = request.method not in {"GET", "HEAD", "OPTIONS"} or path in {
            "/api/v1/predictions", "/api/v1/weather", "/api/v1/reports",
        } or path.startswith(("/api/v1/pro/patients", "/api/v1/care/relations"))
        with conn:
            conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield conn
    finally:
        conn.close()


def local_today(profile):
    return datetime.now(ZoneInfo(profile.get("timezone", DEFAULT_TIMEZONE))).date()


def user_from_row(row):
    profile = json.loads(row["profile"])
    return {
        "id": row["id"],
        "alias": row["alias"],
        "name": row["name"],
        "demo": bool(row["demo"]),
        "profile": profile,
        "consents": json.loads(row["consents"]),
        "today": local_today(profile).isoformat(),
    }


def day_from_row(row):
    return {
        "date": row["date"],
        "timezone": row["timezone"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
        "values": json.loads(row["values_json"]),
        "usual": bool(row["usual"]),
        "worsening": optional_bool(row["worsening"]),
        "complete": bool(row["complete"]),
        "weather": json.loads(row["weather"]) if row["weather"] is not None else None,
    }


def optional_bool(value):
    return None if value is None else bool(value)


def read_days(conn, user_id):
    rows = conn.execute("SELECT * FROM daily_entries WHERE user_id = ? ORDER BY date DESC", (user_id,))
    return [day_from_row(row) for row in rows]


def write_day(conn, user_id, day, timezone, entry, weather, as_of):
    instant = as_of.astimezone(UTC).isoformat()
    row = conn.execute("""
        INSERT INTO daily_entries (
            user_id, date, timezone, created_at, updated_at, values_json, usual, worsening, complete, weather
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, date) DO UPDATE SET
            updated_at = excluded.updated_at,
            values_json = excluded.values_json,
            usual = excluded.usual,
            worsening = excluded.worsening,
            complete = excluded.complete,
            weather = COALESCE(excluded.weather, daily_entries.weather)
        RETURNING *
    """, (
        user_id, day.isoformat(), timezone, instant, instant, json.dumps(entry.values),
        bool(entry.usual), entry.worsening, entry.complete,
        json.dumps(weather) if weather is not None else None,
    )).fetchone()
    return day_from_row(row)


def streak(entries, today):
    complete_days = sorted(date.fromisoformat(entry["date"]) for entry in entries if entry["complete"])
    best = current = run = 0
    previous = None
    for day in complete_days:
        run = run + 1 if previous is not None and (day - previous).days == 1 else 1
        best = max(best, run)
        if day in (today, today - timedelta(days=1)):
            current = run
        previous = day
    return {"current": current, "best": best}


def episode_from_row(row):
    return {
        "id": row["id"],
        "start_at": row["start_at"],
        "end_at": row["end_at"],
        "symptoms": json.loads(row["symptoms"]),
        "intensity": row["intensity"],
        "impact": row["impact"],
        "notes": row["notes"],
        "infection": optional_bool(row["infection"]),
        "classification": row["classification"],
        "symptom_change": row["symptom_change"],
        "reported_type": row["reported_type"],
        "type_source": row["type_source"],
        "crisis_signs": json.loads(row["crisis_signs"]) if row["crisis_signs"] else [],
        "recorded_at": row["recorded_at"],
        "updated_at": row["updated_at"],
    }


def read_episodes(conn, user_id):
    rows = conn.execute("SELECT * FROM episodes WHERE user_id = ? ORDER BY start_at DESC, id", (user_id,))
    return [episode_from_row(row) for row in rows]


def insert_episode(conn, user_id, episode_id, entry, now=None):
    stamp = (now or utc_now()).astimezone(UTC).isoformat()
    params = {
        **episode_params(user_id, episode_id, entry),
        **{name: None for name in PROVENANCE_FIELDS},
        **entry.provenance(),
        "recorded_at": stamp,
        "updated_at": stamp,
    }
    row = conn.execute("""
        INSERT INTO episodes (
            id, user_id, start_at, end_at, symptoms, intensity, impact, notes, infection, classification,
            symptom_change, reported_type, type_source, crisis_signs, recorded_at, updated_at
        )
        VALUES (
            :id, :user_id, :start_at, :end_at, :symptoms, :intensity, :impact, :notes, :infection, :classification,
            :symptom_change, :reported_type, :type_source, :crisis_signs, :recorded_at, :updated_at
        )
        RETURNING *
    """, params).fetchone()
    return episode_from_row(row)


def update_episode(conn, user_id, episode_id, entry, now=None):
    """Edita un episodio propio. Devuelve None si no existe para esta cuenta.

    Los campos de procedencia omitidos conservan su valor. ``recorded_at`` no cambia nunca (una fila
    anterior a la migración lo mantiene null) y ``updated_at`` solo avanza si algo cambia, de modo que
    reintentar el mismo PUT es idempotente.
    """
    current = conn.execute(
        "SELECT * FROM episodes WHERE id = ? AND user_id = ?", (episode_id, user_id),
    ).fetchone()
    if current is None:
        return None
    params = {
        **episode_params(user_id, episode_id, entry),
        **{name: current[name] for name in PROVENANCE_FIELDS},
        **entry.provenance(),
    }
    # EpisodeInput exige enviar tipo y origen juntos, así que la fusión mantiene el par coherente.
    if all(params[name] == current[name] for name in EDITABLE_EPISODE_FIELDS):
        return episode_from_row(current)
    params["updated_at"] = (now or utc_now()).astimezone(UTC).isoformat()
    row = conn.execute("""
        UPDATE episodes SET
            start_at = :start_at, end_at = :end_at, symptoms = :symptoms, intensity = :intensity,
            impact = :impact, notes = :notes, infection = :infection, classification = :classification,
            symptom_change = :symptom_change, reported_type = :reported_type, type_source = :type_source,
            crisis_signs = :crisis_signs, updated_at = :updated_at
        WHERE id = :id AND user_id = :user_id
        RETURNING *
    """, params).fetchone()
    return episode_from_row(row)


def episode_params(user_id, episode_id, entry):
    record = entry.as_record()
    record["symptoms"] = json.dumps(record["symptoms"])
    return {**record, "id": episode_id, "user_id": user_id}
