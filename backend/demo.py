from datetime import UTC, date, datetime, time, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

from backend.core.models import DailyInput, EpisodeInput
from backend.core.store import insert_episode, write_day


def seed_user(conn, user):
    from backend.costs import seed_demo
    from backend.forecast import issue, synthetic_weather

    user_id = user["id"]
    zone = ZoneInfo(user["profile"]["timezone"])
    today = date.fromisoformat(user["today"])
    now = datetime.now(UTC)
    opening = now - timedelta(hours=25)
    opening_day = opening.astimezone(zone).date()
    before_opening = opening - timedelta(minutes=1)
    last_observed_day = before_opening.astimezone(zone).date()
    days = [today - timedelta(days=offset) for offset in range(27, -1, -1)]

    def add_day(index, day, latest):
        noon = datetime.combine(day, time(12), tzinfo=zone).astimezone(UTC)
        available = min(noon, latest)
        fatigue = (1, 0, 1, 2, 1, 3, 2)[index % 7]
        entry = DailyInput(
            values={
                "fatigue": fatigue,
                "sleep_quality": 3 - fatigue,
                "activity": (2, 3, 2, 1, 2, 0, 1)[index % 7],
                "stress": fatigue,
                "pain": index % 3,
                "concentration": fatigue - 1 if fatigue > 0 else 0,
                "infection": None if index % 5 == 0 else 0,
            },
            usual=fatigue <= 1,
            worsening=fatigue >= 3 if index % 6 else None,
        )
        weather = synthetic_weather(available, profile_key=user_id)
        write_day(conn, user_id, day, zone.key, entry, weather, available)

    for index, day in enumerate(days):
        if day <= last_observed_day:
            add_day(index, day, before_opening)
    historical_user = {**user, "today": opening_day.isoformat()}
    prediction = issue(conn, historical_user, opening, weather=synthetic_weather(opening, profile_key=user_id))
    if prediction["target_window"] is None:
        raise RuntimeError("The demo history did not open a forecast window")
    for index, day in enumerate(days):
        if day > last_observed_day:
            add_day(index, day, now)

    start = opening + timedelta(hours=4)
    insert_episode(conn, user_id, str(uuid4()), EpisodeInput(
        start_at=start.isoformat(),
        end_at=(start + timedelta(hours=4)).isoformat(),
        symptoms=["fatigue", "concentration"],
        intensity=2,
        impact=2,
        notes="Episodi fictici de la demostració.",
        infection=False,
        classification="self_reported",
    ))
    seed_demo(conn, user_id, today)
