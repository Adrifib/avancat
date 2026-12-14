"""Personal game results and automatic, pseudonymous leaderboards."""
import secrets
import sqlite3
from datetime import UTC, date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from backend.core.auth import require_health
from backend.core.store import db

router = APIRouter(prefix="/games")
Db = Annotated[sqlite3.Connection, Depends(db)]
Player = Annotated[dict, Depends(require_health)]
Game = Literal["runner", "music", "pong", "timer", "tap"]
Mode = Literal["Clàssic", "Tranquil"]
# Same order as gameIds in frontend/src/features/gamification/games.ts: both sides must agree on today's game.
ROTATION = ("pong", "runner", "music", "timer", "tap")
# Only today's game is limited: one attempt a day, plus one more once today's journal entry is complete.
# The other games are free to play as often as wanted. Today's ranking only counts the limited attempts.
# Deliberately not configurable: no deployment setting may raise the limit of two.
BASE_ATTEMPTS = 1
JOURNAL_ATTEMPTS = 1


def daily_game(day):
    """Today's game, rotating every day. `day` is the person's local date as ISO text."""
    return ROTATION[(date.fromisoformat(day) - date(1970, 1, 1)).days % len(ROTATION)]


def schema(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS game_results (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            attempt TEXT NOT NULL,
            day TEXT NOT NULL,
            played_at TEXT NOT NULL,
            game TEXT NOT NULL,
            mode TEXT NOT NULL,
            score INTEGER NOT NULL,
            PRIMARY KEY (user_id, attempt)
        );
        CREATE INDEX IF NOT EXISTS game_board ON game_results(game, mode, day, user_id, score);
        CREATE TABLE IF NOT EXISTS game_attempts (
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            attempt TEXT NOT NULL,
            day TEXT NOT NULL,
            game TEXT NOT NULL,
            daily INTEGER NOT NULL DEFAULT 1,
            PRIMARY KEY (user_id, attempt)
        );
        CREATE INDEX IF NOT EXISTS game_attempts_day ON game_attempts(user_id, day);
        CREATE TABLE IF NOT EXISTS game_players (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            nickname TEXT NOT NULL UNIQUE,
            since TEXT NOT NULL DEFAULT ''
        );
    """)
    # Attempts from before free play were all limited ones, hence the default of 1.
    if "daily" not in {row[1] for row in conn.execute("PRAGMA table_info(game_attempts)")}:
        conn.execute("ALTER TABLE game_attempts ADD COLUMN daily INTEGER NOT NULL DEFAULT 1")
    # Only results from `since` on are ranked. Players who had opted in before this column keep their history.
    if "since" not in {row[1] for row in conn.execute("PRAGMA table_info(game_players)")}:
        conn.execute("ALTER TABLE game_players ADD COLUMN since TEXT NOT NULL DEFAULT ''")


class Result(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attempt: str = Field(pattern=r"^[a-f0-9]{32}$")
    game: Game
    mode: Mode
    score: int = Field(strict=True, ge=0, le=10_000_000)


class Start(BaseModel):
    model_config = ConfigDict(extra="forbid")
    game: Game


def nickname(conn, user_id):
    row = conn.execute("SELECT nickname FROM game_players WHERE user_id = ?", (user_id,)).fetchone()
    return row[0] if row else None


def timestamp():
    return datetime.now(UTC).isoformat(timespec="microseconds")


def join_board(conn, user_id):
    """Give a player their pseudonym. Whatever they played before joining stays private."""
    label = secrets.choice(("Guineu", "Lluna", "Estel", "Corall", "Brisa", "Onada"))
    conn.execute("""
        INSERT INTO game_players(user_id, nickname, since) VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO NOTHING
    """, (user_id, f"{label} {secrets.token_hex(4).upper()}", timestamp()))


def used_attempts(conn, user):
    # Later days count too, so moving the profile's time zone back does not hand out new games.
    return conn.execute(
        "SELECT COUNT(*) FROM game_attempts WHERE user_id = ? AND daily = 1 AND day >= ?", (user["id"], user["today"]),
    ).fetchone()[0]


def allowance(conn, user):
    journal = conn.execute(
        "SELECT 1 FROM daily_entries WHERE user_id = ? AND date = ? AND complete = 1", (user["id"], user["today"]),
    ).fetchone() is not None
    used = used_attempts(conn, user)
    allowed = BASE_ATTEMPTS + (JOURNAL_ATTEMPTS if journal else 0)
    return {"used": used, "allowed": allowed, "remaining": max(0, allowed - used), "journal": journal}


def export_data(conn, user_id):
    rows = conn.execute("""
        SELECT day, played_at, game, mode, score FROM game_results
        WHERE user_id = ? ORDER BY played_at DESC
    """, (user_id,))
    return {"nickname": nickname(conn, user_id), "results": [dict(row) for row in rows]}


@router.get("/overview")
def overview(user: Player, conn: Db):
    rows = conn.execute("""
        SELECT game, mode, MAX(score) AS best, MAX(CASE WHEN day = ? THEN score END) AS today
        FROM game_results WHERE user_id = ? GROUP BY game, mode
    """, (user["today"], user["id"]))
    return {"day": user["today"], "daily": daily_game(user["today"]), "records": [dict(row) for row in rows],
            "attempts": allowance(conn, user)}


@router.post("/attempts", status_code=201)
def start(body: Start, user: Player, conn: Db):
    """Start a game. Today's game spends one of today's attempts from the start, so leaving it does not give it back;
    the other games are unlimited."""
    attempt = secrets.token_hex(16)
    if body.game != daily_game(user["today"]):
        conn.execute("""
            INSERT INTO game_attempts(user_id, attempt, day, game, daily) VALUES (?, ?, ?, ?, 0)
        """, (user["id"], attempt, user["today"], body.game))
        join_board(conn, user["id"])
        return {"attempt": attempt, "attempts": allowance(conn, user)}
    allowed = allowance(conn, user)["allowed"]
    # A single statement inside a write transaction, so simultaneous requests cannot both take the last attempt.
    spent = conn.execute("""
        INSERT INTO game_attempts(user_id, attempt, day, game, daily)
        SELECT ?, ?, ?, ?, 1 WHERE (SELECT COUNT(*) FROM game_attempts WHERE user_id = ? AND daily = 1 AND day >= ?) < ?
    """, (user["id"], attempt, user["today"], body.game, user["id"], user["today"], allowed))
    if not spent.rowcount:
        raise HTTPException(429, "Ja no et queden intents per al joc d’avui.")
    join_board(conn, user["id"])
    return {"attempt": attempt, "attempts": allowance(conn, user)}


@router.get("/board")
def board(game: Game, mode: Mode, user: Player, conn: Db, daily: bool = False):
    # Today's ranking is only for today's game and only counts its limited attempts; the historic one counts every game.
    day = user["today"] if daily else None
    own_filter = (user["id"], game, mode, day, day)
    limited = """(? IS NULL OR EXISTS (SELECT 1 FROM game_attempts a
        WHERE a.user_id = r.user_id AND a.attempt = r.attempt AND a.daily = 1))"""
    best = conn.execute(f"""
        SELECT MAX(score) FROM game_results r WHERE user_id = ? AND game = ? AND mode = ?
        AND (? IS NULL OR day = ?) AND {limited}
    """, (*own_filter, day)).fetchone()[0]
    own = conn.execute(f"""
        SELECT score, day FROM game_results r WHERE user_id = ? AND game = ? AND mode = ?
        AND (? IS NULL OR day = ?) AND {limited} ORDER BY played_at DESC LIMIT 5
    """, (*own_filter, day))
    # Only what was played since joining is ranked. Equal best scores share a place.
    rows = conn.execute(f"""
        WITH best AS (
            SELECT p.nickname, p.user_id = ? AS mine, MAX(r.score) AS score
            FROM game_players p JOIN game_results r ON r.user_id = p.user_id
            JOIN users u ON u.id = p.user_id
            WHERE u.demo = ? AND r.played_at >= p.since AND r.game = ? AND r.mode = ? AND (? IS NULL OR r.day = ?)
            AND {limited}
            GROUP BY p.user_id
        ), ranked AS (
            SELECT *, RANK() OVER (ORDER BY score DESC) AS place,
                   ROW_NUMBER() OVER (ORDER BY score DESC, nickname) AS position
            FROM best
        )
        SELECT nickname, mine, score, place FROM ranked
        WHERE position <= 10 OR mine ORDER BY position
    """, (user["id"], user["demo"], game, mode, day, day, day))
    return {"best": best, "nickname": nickname(conn, user["id"]), "leaders": [dict(row) for row in rows],
            "recent": [dict(row) for row in own]}


@router.put("/scores")
def save(body: Result, user: Player, conn: Db):
    if body.game == "timer" and body.score > 10_000:
        raise HTTPException(422, "Puntuació impossible.")
    if body.game == "tap" and body.score > 200:
        raise HTTPException(422, "Puntuació impossible.")
    if body.game == "music" and body.mode != "Clàssic":
        raise HTTPException(422, "Mode de joc incorrecte.")
    if body.game == "pong" and not any(
        body.score >= 100 * perfect and (body.score - 100 * perfect) % 60 == 0
        for perfect in range(3)
    ):
        raise HTTPException(422, "Puntuació impossible.")
    started = conn.execute(
        "SELECT day, game FROM game_attempts WHERE user_id = ? AND attempt = ?", (user["id"], body.attempt),
    ).fetchone()
    if started is None or started["game"] != body.game:
        raise HTTPException(409, "Aquesta partida no s’ha iniciat.")
    conn.execute("""
        INSERT INTO game_results(user_id, attempt, day, played_at, game, mode, score)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, attempt) DO NOTHING
    """, (user["id"], body.attempt, started["day"], timestamp(),
          body.game, body.mode, body.score))
    row = conn.execute("""
        SELECT game, mode, score FROM game_results WHERE user_id = ? AND attempt = ?
    """, (user["id"], body.attempt)).fetchone()
    if tuple(row) != (body.game, body.mode, body.score):
        raise HTTPException(409, "Aquesta partida ja té un altre resultat.")
    return overview(user, conn)
