"""Historial fictici per al pacient de la demo professional (marina_demo): 5 setmanes de diari i una crisi."""
import json
from datetime import UTC, datetime, time, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

from backend.core.models import DailyInput, EpisodeInput
from backend.core.store import insert_episode, local_today, write_day


def seed_history(conn, user_id):
    if conn.execute("SELECT 1 FROM daily_entries WHERE user_id = ? LIMIT 1", (user_id,)).fetchone():
        return
    row = conn.execute("SELECT profile, consents FROM users WHERE id = ?", (user_id,)).fetchone()
    profile, consents = json.loads(row[0]), json.loads(row[1])
    # Compte fictici: accepta les dades de salut per poder compartir informes a la demo.
    conn.execute("UPDATE users SET consents = ? WHERE id = ?", (json.dumps({**consents, "health": True}), user_id))
    zone = ZoneInfo(profile.get("timezone", "Europe/Madrid"))
    today = local_today(profile)
    crisis_day = today - timedelta(days=12)
    for offset in range(35, 0, -1):
        day = today - timedelta(days=offset)
        if offset % 9 == 4:
            continue  # alguns dies sense registre, com a la vida real
        near = (day - crisis_day).days
        fatigue = (1, 1, 2, 1, 0, 2, 1)[offset % 7] + (1 if 0 <= near <= 4 else 0)
        values = {
            "fatigue": min(fatigue, 3), "pain": (0, 1, 1, 0, 2, 1, 0)[offset % 7],
            "sleep_quality": (2, 2, 1, 3, 2, 1, 2)[offset % 7], "activity": (2, 1, 2, 3, 2, 1, 2)[offset % 7],
            "mood": (2, 2, 1, 2, 3, 2, 2)[offset % 7], "stress": (1, 1, 2, 1, 0, 2, 1)[offset % 7],
            "weakness": 2 if 0 <= near <= 3 else 0, "mobility": 2 if 0 <= near <= 3 else (1 if offset % 5 == 0 else 0),
            "sensory": 1 if near in (-1, 4) else (2 if 0 <= near <= 3 else 0), "vision": 0,
            "thermal_exposure": 2 if near in (-2, -1) else 0, "infection": 0,
        }
        noon = datetime.combine(day, time(12), tzinfo=zone).astimezone(UTC)
        write_day(conn, user_id, day, zone.key, DailyInput(values=values, usual=fatigue <= 1), None, noon)
    start = datetime.combine(crisis_day, time(8), tzinfo=zone).astimezone(UTC)
    insert_episode(conn, user_id, str(uuid4()), EpisodeInput(
        start_at=start.isoformat(), end_at=(start + timedelta(days=4)).isoformat(),
        symptoms=["weakness", "mobility", "sensory"], intensity=3, impact=3,
        notes="[Fictici] Debilitat a la cama dreta i formigueig des de fa dos dies.", infection=False,
        classification="self_reported", reported_type="relapse", type_source="self_reported",
        crisis_signs=["limb_weakness", "balance", "numbness"],
    ), start + timedelta(hours=2))
