import hashlib
import hmac
import secrets
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import Depends, HTTPException, Request, Response

from .store import db, user_from_row


COOKIE = "dema_session"
SESSION_DURATION = timedelta(days=30)
PASSWORD_ITERATIONS = 600_000
CONSENT_VERSION = "1"


def derive_password(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS)


def password_matches(row, password):
    stored_hash = row["password_hash"] if row is not None else None
    salt = row["password_salt"] if stored_hash is not None else bytes(16)
    candidate = derive_password(password, salt)
    return hmac.compare_digest(candidate, stored_hash or bytes(32)) and stored_hash is not None


def token_hash(token):
    return hashlib.sha256(token.encode("ascii")).digest()


def request_token_hash(request):
    token = request.cookies.get(COOKIE, "")
    if len(token) != 43 or not token.isascii():
        return None
    return token_hash(token)


def cookie_options(request):
    return {
        "httponly": True,
        "secure": request.url.scheme == "https" or request.app.state.secure_cookies,
        "samesite": "lax",
    }


def create_session(conn, request, response, user_id):
    now = datetime.now(UTC)
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
        (token_hash(token), user_id, (now + SESSION_DURATION).isoformat()),
    )
    conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now.isoformat(),))
    response.set_cookie(COOKIE, token, max_age=int(SESSION_DURATION.total_seconds()), **cookie_options(request))


def clear_session_cookie(request, response):
    response.delete_cookie(COOKIE, **cookie_options(request))


def require_user(request: Request, conn: Annotated[sqlite3.Connection, Depends(db)]):
    fingerprint = request_token_hash(request)
    row = conn.execute("""
        SELECT users.* FROM users
        JOIN sessions ON sessions.user_id = users.id
        WHERE sessions.token_hash = ? AND sessions.expires_at > ?
    """, (fingerprint, datetime.now(UTC).isoformat())).fetchone()
    if row is None:
        raise HTTPException(401, "Cal iniciar sessió.")
    return user_from_row(row)


def require_health(user: Annotated[dict, Depends(require_user)]):
    if not user["consents"]["health"]:
        raise HTTPException(403, "Cal el consentiment per a les dades de salut.")
    return user


def session_view(user):
    profile = user["profile"]
    if not user["consents"]["health"]:
        profile = {"complete": False, "timezone": profile["timezone"]}
    return {
        "user": {key: user[key] for key in ("id", "alias", "name", "demo")},
        "profile": profile,
        "consents": user["consents"],
        "today": user["today"],
    }
