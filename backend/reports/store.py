"""Informes desats: es generen quan es consulten (setmanes tancades i crisis) i es guarda qui els ha llegit."""
import json
from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

from backend.core import local_today, read_days, read_episodes
from backend.core.catalog import disease_of

from . import builder

MAX_WEEKS = 26


def schema(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS reports (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('weekly', 'crisis')),
            period_start TEXT NOT NULL,
            period_end TEXT NOT NULL,
            episode_id TEXT REFERENCES episodes(id) ON DELETE CASCADE,
            source_updated_at TEXT,
            created_at TEXT NOT NULL,
            data TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS reports_weekly_idx ON reports(user_id, period_start) WHERE kind = 'weekly';
        CREATE UNIQUE INDEX IF NOT EXISTS reports_crisis_idx ON reports(user_id, episode_id) WHERE kind = 'crisis';
        CREATE TABLE IF NOT EXISTS report_reads (
            report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
            reader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            read_at TEXT NOT NULL,
            PRIMARY KEY (report_id, reader_id)
        );
    """)


def _now():
    return datetime.now(UTC).replace(microsecond=0).isoformat()


def _username(conn, user_id):
    row = conn.execute("SELECT username FROM public_profiles WHERE user_id = ?", (user_id,)).fetchone()
    return row[0] if row else "pacient"


def _user(conn, user_id):
    row = conn.execute("SELECT profile FROM users WHERE id = ?", (user_id,)).fetchone()
    profile = json.loads(row[0]) if row else {}
    return profile


def ensure(conn, user_id, now=None):
    """Crea els informes que falten: una per setmana tancada amb dades i un per cada crisi declarada."""
    profile = _user(conn, user_id)
    zone = profile.get("timezone", "Europe/Madrid")
    today = local_today(profile)
    days = read_days(conn, user_id)
    episodes = read_episodes(conn, user_id)
    username = _username(conn, user_id)
    stamp = now or _now()
    disease = builder.profile_disease(profile)

    # En triar malaltia es refan els informes neutres, i els que una versió anterior va rotular com a EM sense
    # enquesta passen a neutres. Es conserven les URL ja compartides.
    saved = conn.execute("""
        SELECT id, period_start, kind, episode_id FROM reports
        WHERE user_id = ? AND COALESCE(json_extract(data, '$.disease'), 'ms') != ?
    """, (user_id, disease)).fetchall()
    if saved:
        by_id = {episode["id"]: episode for episode in episodes}
        for report in saved:
            if report["kind"] == "weekly":
                start = date.fromisoformat(report["period_start"])
                data = builder.weekly(username, start, days, episodes, zone, disease)
            else:
                data = builder.crisis(username, by_id[report["episode_id"]], days, zone, disease)
            conn.execute("UPDATE reports SET data = ?, created_at = ? WHERE id = ?",
                         (json.dumps(data), stamp, report["id"]))
            conn.execute("DELETE FROM report_reads WHERE report_id = ?", (report["id"],))

    dated = [date.fromisoformat(day["date"]) for day in days]
    dated += [builder._local_date(episode["start_at"], builder.ZoneInfo(zone)) for episode in episodes]
    if dated:
        this_monday = today - timedelta(days=today.weekday())
        first = max(min(dated), this_monday - timedelta(weeks=MAX_WEEKS))
        week = first - timedelta(days=first.weekday())
        existing = {row[0] for row in conn.execute(
            "SELECT period_start FROM reports WHERE user_id = ? AND kind = 'weekly'", (user_id,))}
        while week < this_monday:
            end = week + timedelta(days=6)
            has_data = any(week <= day <= end for day in dated)
            if has_data and week.isoformat() not in existing:
                data = builder.weekly(username, week, days, episodes, zone, disease)
                conn.execute("""
                    INSERT INTO reports (id, user_id, kind, period_start, period_end, created_at, data)
                    VALUES (?, ?, 'weekly', ?, ?, ?, ?) ON CONFLICT DO NOTHING
                """, (str(uuid4()), user_id, week.isoformat(), end.isoformat(), stamp, json.dumps(data)))
            week += timedelta(weeks=1)

    for episode in episodes:
        if not builder.is_crisis(episode):
            continue
        source = episode.get("updated_at") or episode.get("recorded_at") or ""
        row = conn.execute("SELECT id, source_updated_at FROM reports WHERE user_id = ? AND episode_id = ?",
                           (user_id, episode["id"])).fetchone()
        if row is not None and row[1] == source:
            continue
        data = builder.crisis(username, episode, days, zone, disease)
        if row is None:
            conn.execute("""
                INSERT INTO reports (id, user_id, kind, period_start, period_end, episode_id, source_updated_at,
                                     created_at, data)
                VALUES (?, ?, 'crisis', ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
            """, (str(uuid4()), user_id, data["period"]["start"], data["period"]["end"], episode["id"], source,
                  stamp, json.dumps(data)))
        else:
            # L'episodi ha canviat: s'actualitza l'informe i torna a quedar pendent de llegir.
            conn.execute("UPDATE reports SET data = ?, source_updated_at = ?, created_at = ?, period_start = ?, "
                         "period_end = ? WHERE id = ?",
                         (json.dumps(data), source, stamp, data["period"]["start"], data["period"]["end"], row[0]))
            conn.execute("DELETE FROM report_reads WHERE report_id = ?", (row[0],))
    # Un episodi que ja no és una crisi deixa de tenir informe de crisi.
    crisis_ids = {episode["id"] for episode in episodes if builder.is_crisis(episode)}
    for row in conn.execute("SELECT id, episode_id FROM reports WHERE user_id = ? AND kind = 'crisis'", (user_id,)).fetchall():
        if row[1] not in crisis_ids:
            conn.execute("DELETE FROM reports WHERE id = ?", (row[0],))


def _summary(row, reader_id=None, read_at=None):
    data = builder.snapshot_view(json.loads(row["data"]))
    if row["kind"] == "weekly":
        summary = data["summary"]
        highlight = summary[1] if len(summary) > 1 else data["title"]
    else:
        episode = data["episode"]
        fallback = "Brot declarat" if disease_of(data) == "ms" else "Episodi declarat"
        highlight = ", ".join(episode["signs"]) or episode["type"] or fallback
    view = {
        "id": row["id"],
        "kind": row["kind"],
        "title": data["title"],
        "period_start": row["period_start"],
        "period_end": row["period_end"],
        "created_at": row["created_at"],
        "highlight": highlight,
    }
    if reader_id is not None:
        view["read_at"] = read_at
    return view


def _ordered(conn, user_id, reader_id=None):
    return conn.execute("""
        SELECT r.*, rr.read_at FROM reports r
        LEFT JOIN report_reads rr ON rr.report_id = r.id AND rr.reader_id = ?
        WHERE r.user_id = ? ORDER BY r.period_end DESC, r.kind = 'weekly', r.created_at DESC
    """, (reader_id or "", user_id)).fetchall()


def listing(conn, user_id, reader_id=None):
    return [_summary(row, reader_id, row["read_at"]) for row in _ordered(conn, user_id, reader_id)]


def unread(conn, user_id, reader_id):
    return conn.execute("""
        SELECT COUNT(*) FROM reports r LEFT JOIN report_reads rr ON rr.report_id = r.id AND rr.reader_id = ?
        WHERE r.user_id = ? AND rr.read_at IS NULL
    """, (reader_id, user_id)).fetchone()[0]


def get(conn, user_id, report_id):
    row = conn.execute("SELECT * FROM reports WHERE id = ? AND user_id = ?", (report_id, user_id)).fetchone()
    if row is None:
        return None
    data = json.loads(row["data"])
    if disease_of(data) != builder.profile_disease(_user(conn, user_id)):
        ensure(conn, user_id)
        row = conn.execute("SELECT * FROM reports WHERE id = ? AND user_id = ?", (report_id, user_id)).fetchone()
        if row is None:
            return None
        data = json.loads(row["data"])
    return {"id": row["id"], "kind": row["kind"], "created_at": row["created_at"], "data": data}


def mark_read(conn, report_id, reader_id):
    conn.execute("INSERT INTO report_reads (report_id, reader_id, read_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
                 (report_id, reader_id, _now()))
