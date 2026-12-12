"""API dels recordatoris. Sempre sobre la sessió actual: cap ruta rep un compte ni un altre dispositiu."""
import sqlite3
import time
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import Field, field_validator

from backend.core import db, require_health, require_user
from backend.core.auth import COOKIE, request_token_hash
from backend.core.models import Input

from . import push, store, vapid
from .scheduler import DEFAULT_TIMEZONE, SLOTS

router = APIRouter()
Text = Annotated[str, Field(max_length=200)]
SessionId = Annotated[str | None, Header(alias="X-Reminders-Session")]


class Keys(Input):
    p256dh: Text
    auth: Text

    @field_validator("p256dh")
    @classmethod
    def check_point(cls, value):
        push.client_key(value)
        return value

    @field_validator("auth")
    @classmethod
    def check_auth(cls, value):
        push.auth_secret(value)
        return value


class Subscription(Input):
    endpoint: Annotated[str, Field(max_length=2048)]
    keys: Keys
    # El navegador ha canviat la subscripció sense cap gest: empremta de la que substitueix (endpoint_id).
    previous: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")] | None = None

    @field_validator("endpoint")
    @classmethod
    def check_endpoint(cls, value):
        if not push.valid_endpoint(value):
            raise ValueError("Unknown push service")
        return value


def require_same_session(request, expected):
    if expected != store.session_id(request_token_hash(request)):
        raise HTTPException(409, "La sessió ha canviat. Torna a obrir Perfil i prova-ho de nou.")


def status(conn, request, user):
    config = vapid.load()
    session_hash = request_token_hash(request)
    row = store.current(conn, session_hash, config.key_id) if config else None
    return {
        "configured": config is not None,
        "public_key": config.public_key if config else None,
        "slots": [f"{hour:02d}:00" for hour in SLOTS],
        "timezone": user["profile"].get("timezone", DEFAULT_TIMEZONE),
        "active": row is not None,
        "user_id": user["id"],
        "session_id": store.session_id(session_hash),
        "endpoint_id": store.endpoint_id(row["endpoint"]) if row else None,
    }


@router.get("/reminders")
def get_reminders(request: Request, user=Depends(require_health), conn=Depends(db)):
    return status(conn, request, user)


@router.put("/reminders/subscription")
def put_subscription(body: Subscription, request: Request, session: SessionId = None,
                     user=Depends(require_health), conn=Depends(db)):
    config = vapid.load()
    if config is None:
        raise HTTPException(503, "Els recordatoris encara no estan disponibles en aquest servidor.")
    session_hash = request_token_hash(request)
    if body.previous is None:
        require_same_session(request, session)
    else:
        row = store.current(conn, session_hash, config.key_id)
        if row is None or store.endpoint_id(row["endpoint"]) != body.previous:
            raise HTTPException(409, "Els recordatoris ja no estan activats amb aquesta subscripció.")
    store.save(conn, session_hash, user["id"], body.endpoint, body.keys.p256dh, body.keys.auth,
               config.key_id, time.time(), renewal=body.previous is not None)
    return status(conn, request, user)


@router.delete("/reminders/subscription", status_code=204)
def delete_subscription(request: Request, session: SessionId = None, user=Depends(require_user), conn=Depends(db)):
    require_same_session(request, session)
    store.remove(conn, request_token_hash(request))


def _release(path, session_hash):
    conn = sqlite3.connect(path, timeout=15)
    try:
        with conn:
            store.remove(conn, session_hash)
    finally:
        conn.close()


async def release_replaced_session(request, response):
    """Entrar amb un altre compte sense haver sortit: la galeta canvia, però la sessió anterior encara és vàlida.

    El navegador ja no és d'aquell compte, així que la seva subscripció s'elimina abans de respondre.
    """
    replaced = response.status_code < 400 and any(
        value.startswith(f"{COOKIE}=") for value in response.headers.getlist("set-cookie"))
    session_hash = request_token_hash(request) if replaced else None
    if session_hash is not None:
        await run_in_threadpool(_release, request.app.state.db_path, session_hash)
