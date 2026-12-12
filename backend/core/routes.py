import json
import secrets
import sqlite3
from datetime import UTC, date, datetime
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse

from .auth import (
    CONSENT_VERSION,
    clear_session_cookie,
    create_session,
    derive_password,
    password_matches,
    request_token_hash,
    require_health,
    require_user,
    session_view,
)
from .catalog import DEFAULT_DISEASE, DISEASES, catalog_for, disease_of, signs_for
from .models import (
    DEFAULT_TIMEZONE,
    Consents,
    DailyInput,
    EpisodeInput,
    LocalDate,
    Login,
    Profile,
    Register,
    check_day,
    check_episode,
)
from . import store
from .store import (
    db,
    insert_episode,
    read_days,
    read_episodes,
    streak,
    user_from_row,
    write_day,
)


router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(db)]
User = Annotated[dict, Depends(require_user)]
HealthUser = Annotated[dict, Depends(require_health)]


def check_disease(body, disease):
    try:
        body.check_disease(disease)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


def incompatible_history(conn, user_id, disease):
    """Registres anteriors a la tria que no són d'aquesta patologia. No se'n toca cap."""
    def fits(check, *values):
        try:
            check(*values, disease)
        except ValueError:
            return False
        return True

    def answered(values):
        return {key: value for key, value in values.items() if value is not None}

    return {
        "dates": [day["date"] for day in read_days(conn, user_id) if not fits(check_day, answered(day["values"]))],
        "episodes": [episode["id"] for episode in read_episodes(conn, user_id) if not fits(
            check_episode, episode["symptoms"], episode["crisis_signs"], episode["reported_type"])],
    }


def insert_user(conn, alias, name, profile, consents, password=None):
    salt = secrets.token_bytes(16) if password is not None else None
    hashed = derive_password(password, salt) if salt is not None else None
    row = conn.execute("""
        INSERT INTO users (id, alias, name, demo, password_hash, password_salt, profile, consents)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (alias) DO NOTHING
        RETURNING *
    """, (
        str(uuid4()), alias, name, password is None, hashed, salt, json.dumps(profile),
        json.dumps({**consents, "version": CONSENT_VERSION, "updated_at": datetime.now(UTC).isoformat()}),
    )).fetchone()
    return user_from_row(row) if row is not None else None


@router.post("/auth/register")
def register(body: Register, conn: Db, request: Request, response: Response):
    from backend.community import store as community
    from backend.community.usernames import MESSAGES

    if body.username is not None:
        code = community.check_username(conn, body.username, name=body.name)
        if code:
            return JSONResponse({"detail": MESSAGES[code], "code": code}, status_code=409 if code == "taken" else 422)
    profile = Profile(complete=False, timezone=DEFAULT_TIMEZONE).as_record()
    user = insert_user(
        conn, body.alias, body.name, profile,
        {"health": False, "weather": False, "research": False},
        password=body.password,
    )
    if user is None:
        raise HTTPException(409, "Aquest identificador ja existeix.")
    if body.username is not None:
        try:
            community.set_username(conn, user["id"], body.username)
        except ValueError as error:  # carrera: otra cuenta lo ha ocupado; se deshace el registro
            raise HTTPException(409, MESSAGES["taken"]) from error
    create_session(conn, request, response, user["id"])
    return session_view(user)


@router.post("/auth/login")
def login(body: Login, conn: Db, request: Request, response: Response):
    row = conn.execute("SELECT * FROM users WHERE alias = ?", (body.alias,)).fetchone()
    if not password_matches(row, body.password):
        raise HTTPException(401, "L’identificador o la contrasenya no són correctes.")
    user = user_from_row(row)
    create_session(conn, request, response, user["id"])
    return session_view(user)


@router.post("/auth/demo")
def demo(conn: Db, request: Request, response: Response):
    from backend.demo import seed_user

    profile = Profile(
        complete=True,
        timezone=DEFAULT_TIMEZONE,
        disease="ms",
        diagnosis="rrms",
        favorites=["pain", "concentration"],
        baseline={"fatigue": 1, "pain": 0, "sleep_quality": 2, "activity": 2, "stress": 1, "concentration": 0},
        heat_sensitivity=2,
        cold_sensitivity=0,
        typical_sleep=2,
        triggers=["Calor", "Dormir poc"],
        prior_frequency="monthly",
        prior_impact=1,
        prior_signs=["Fatiga"],
        location={"mode": "city", "city": "Barcelona"},
    ).as_record()
    user = None
    while user is None:
        user = insert_user(
            conn, "DEMO-" + secrets.token_hex(8).upper(), "Júlia", profile,
            {"health": True, "weather": True, "research": False},
        )
    seed_user(conn, user)
    from backend.community import assign_guest_username
    assign_guest_username(conn, user["id"])
    create_session(conn, request, response, user["id"])
    return session_view(user)


@router.get("/auth/session")
def session(user: User):
    return session_view(user)


@router.post("/auth/logout", status_code=204)
def logout(user: User, conn: Db, request: Request, response: Response):
    conn.execute(
        "DELETE FROM sessions WHERE token_hash = ? AND user_id = ?", (request_token_hash(request), user["id"]),
    )
    clear_session_cookie(request, response)


@router.delete("/auth/account", status_code=204)
def delete_account(user: User, conn: Db, request: Request, response: Response):
    conn.execute("DELETE FROM users WHERE id = ?", (user["id"],))
    clear_session_cookie(request, response)


@router.put("/consents")
def update_consents(body: Consents, user: User, conn: Db):
    flags = body.model_dump()
    previous = user["consents"]
    profile = user["profile"]
    if previous["version"] != CONSENT_VERSION or any(previous[key] != value for key, value in flags.items()):
        user["consents"] = {**flags, "version": CONSENT_VERSION, "updated_at": datetime.now(UTC).isoformat()}
    if not body.weather:
        profile["location"] = None
        # The cached forecast keeps the rounded coordinates: drop it in the same transaction.
        from backend.forecast import forget_weather
        forget_weather(conn, user["id"])
    if not body.health:
        conn.execute("DELETE FROM game_players WHERE user_id = ?", (user["id"],))
    conn.execute(
        "UPDATE users SET consents = ?, profile = ? WHERE id = ?",
        (json.dumps(user["consents"]), json.dumps(profile), user["id"]),
    )
    return session_view(user)


@router.put("/profile")
def update_profile(body: Profile, user: HealthUser, conn: Db):
    if body.location is not None and not user["consents"]["weather"]:
        raise HTTPException(403, "Cal el consentiment per a la ubicació meteorològica.")
    # La patologia es desa en completar l'enquesta i queda fixada, també si l'enquesta es torna a obrir.
    # Un esborrany la pot portar, però no la fixa.
    stored = user["profile"].get("disease")
    if stored is not None and body.disease not in (None, stored):
        raise HTTPException(409, "La patologia del perfil no es pot canviar.")
    body.disease = body.disease or stored
    if body.disease is None and body.complete:
        raise HTTPException(422, "Cal indicar la patologia per completar el perfil.")
    check_disease(body, body.disease or DEFAULT_DISEASE)
    if stored is None and body.complete:
        # Abans de triar, el diari i els episodis admeten el catàleg d'EM: una altra patologia els barrejaria.
        history = incompatible_history(conn, user["id"], body.disease)
        if any(history.values()):
            return JSONResponse({
                "detail": "Ja tens registres amb símptomes, signes o tipus d’episodi que no són d’aquesta patologia. "
                          "No hem canviat res. Revisa la patologia triada, o corregeix o esborra aquests registres.",
                "code": "incompatible_history",
                **history,
            }, status_code=409)
    if not body.complete:
        body.disease = stored
    row = conn.execute(
        "UPDATE users SET profile = ? WHERE id = ? RETURNING *", (json.dumps(body.as_record()), user["id"]),
    ).fetchone()
    return session_view(user_from_row(row))


@router.get("/export")
def export(user: User, conn: Db):
    from backend import community, costs, forecast, games

    user_id = user["id"]
    return JSONResponse({
        **session_view(user),
        "profile": user["profile"],
        "daily": read_days(conn, user_id),
        "episodes": read_episodes(conn, user_id),
        "costs": costs.export_data(conn, user_id),
        "forecast": forecast.export_data(conn, user_id),
        "community": community.export_data(conn, user_id),
        "games": games.export_data(conn, user_id),
    }, headers={"Content-Disposition": 'attachment; filename="dema-millor.json"'})


@router.get("/catalog")
def get_catalog(user: User):
    # Sense el permís de salut no es fa servir la patologia del perfil.
    return catalog_for(disease_of(user["profile"]) if user["consents"]["health"] else DEFAULT_DISEASE)


@router.get("/diseases")
def get_diseases(user: User):
    return [{
        "id": disease,
        "label": label,
        "signs": [{"id": sign, "label": text} for sign, text in signs_for(disease)],
        "catalog": catalog_for(disease),
    } for disease, label in DISEASES.items()]


@router.get("/daily")
def get_daily(user: HealthUser, conn: Db):
    entries = read_days(conn, user["id"])
    return {"entries": entries, "streak": streak(entries, date.fromisoformat(user["today"]))}


@router.put("/daily/{day}")
def put_daily(day: LocalDate, body: DailyInput, user: HealthUser, conn: Db):
    from backend.forecast import day_weather

    today = date.fromisoformat(user["today"])
    if day > today:
        raise HTTPException(422, "La data del diari no pot ser futura.")
    check_disease(body, disease_of(user["profile"]))
    weather = day_weather(conn, user) if day == today and user["consents"]["weather"] else None
    return write_day(conn, user["id"], day, user["profile"]["timezone"], body, weather, datetime.now(UTC))


@router.delete("/daily/{day}", status_code=204)
def delete_daily(day: LocalDate, user: HealthUser, conn: Db):
    result = conn.execute("DELETE FROM daily_entries WHERE user_id = ? AND date = ?", (user["id"], day.isoformat()))
    if not result.rowcount:
        raise HTTPException(404, "No s’ha trobat l’entrada del diari.")


@router.get("/episodes")
def get_episodes(user: HealthUser, conn: Db):
    return read_episodes(conn, user["id"])


@router.post("/episodes")
def create_episode(body: EpisodeInput, user: HealthUser, conn: Db):
    check_disease(body, disease_of(user["profile"]))
    return insert_episode(conn, user["id"], str(uuid4()), body, store.utc_now())


@router.put("/episodes/{episode_id}")
def update_episode(episode_id: UUID, body: EpisodeInput, user: HealthUser, conn: Db):
    check_disease(body, disease_of(user["profile"]))
    episode = store.update_episode(conn, user["id"], str(episode_id), body, store.utc_now())
    if episode is None:
        raise HTTPException(404, "No s’ha trobat l’episodi.")
    return episode


@router.delete("/episodes/{episode_id}", status_code=204)
def delete_episode(episode_id: UUID, user: HealthUser, conn: Db):
    result = conn.execute("DELETE FROM episodes WHERE id = ? AND user_id = ?", (str(episode_id), user["id"]))
    if not result.rowcount:
        raise HTTPException(404, "No s’ha trobat l’episodi.")
