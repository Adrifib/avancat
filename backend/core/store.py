import json
import sqlite3
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import Request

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


def db(request: Request):
    conn = sqlite3.connect(request.app.state.db_path, timeout=15, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys = ON")
        # Forecast reads can persist issued snapshots and weather cache entries.
        write = request.method not in {"GET", "HEAD", "OPTIONS"} or request.url.path in {
            "/api/v1/predictions", "/api/v1/weather",
        }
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
    }


def read_episodes(conn, user_id):
    rows = conn.execute("SELECT * FROM episodes WHERE user_id = ? ORDER BY start_at DESC, id", (user_id,))
    return [episode_from_row(row) for row in rows]


def insert_episode(conn, user_id, episode_id, entry):
    row = conn.execute("""
        INSERT INTO episodes (id, user_id, start_at, end_at, symptoms, intensity, impact, notes, infection, classification)
        VALUES (:id, :user_id, :start_at, :end_at, :symptoms, :intensity, :impact, :notes, :infection, :classification)
        RETURNING *
    """, episode_params(user_id, episode_id, entry)).fetchone()
    return episode_from_row(row)


def episode_params(user_id, episode_id, entry):
    record = entry.as_record()
    record["symptoms"] = json.dumps(record["symptoms"])
    return {**record, "id": episode_id, "user_id": user_id}
