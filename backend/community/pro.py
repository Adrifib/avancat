"""API de la web de profesionales (``docs/professional-web.md``).

Acceso con username y contraseña. No hay encuesta ni perfil sanitario: la cuenta profesional no
usa el diario, la predicción ni los costes. Solo una cuenta con rol ``professional`` entra; solo una
verificada ve y asocia pacientes. Nada de esto expone datos clínicos del paciente.
"""
from __future__ import annotations

import os
import secrets
import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import StringConstraints

from backend.core import db, require_user
from backend.core.auth import create_session, password_matches

from . import store, usernames
from .routes import Email, Input, Phone

router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(db)]
User = Annotated[dict, Depends(require_user)]


def require_professional(user: User, conn: Db):
    if store.role_of(conn, user["id"])["role"] != "professional":
        raise HTTPException(403, "Aquesta web és només per a professionals sanitaris.")
    return user


def require_verified(user: Annotated[dict, Depends(require_professional)], conn: Db):
    if not store.is_verified_professional(store.role_of(conn, user["id"])):
        raise HTTPException(403, "El teu compte professional encara no està verificat.")
    return user


Professional = Annotated[dict, Depends(require_professional)]
Verified = Annotated[dict, Depends(require_verified)]


class ProLogin(Input):
    username: Annotated[str, StringConstraints(max_length=64)]
    password: Annotated[str, StringConstraints(min_length=1, max_length=1024)]


class ProContact(Input):
    center: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120)] = ""
    phone: Phone | None = None
    email: Email | None = None
    hours: Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)] = ""


class PatientInvite(Input):
    patient_username: Annotated[str, StringConstraints(max_length=64)]


def pro_view(conn, user):
    return {**store.me(conn, user["id"]), "contact": store.professional_contact(conn, user["id"])}


@router.post("/pro/auth/login")
def pro_login(body: ProLogin, conn: Db, request: Request, response: Response):
    row = conn.execute("""
        SELECT users.* FROM users JOIN public_profiles p ON p.user_id = users.id WHERE p.username_key = ?
    """, (usernames.key(body.username),)).fetchone()
    # Misma respuesta y mismo coste si no existe, si la contraseña falla o si no es profesional.
    ok = password_matches(row, body.password)
    if not ok or store.role_of(conn, row["id"])["role"] != "professional":
        raise HTTPException(401, "El nom d’usuari o la contrasenya no són correctes.")
    create_session(conn, request, response, row["id"])
    return pro_view(conn, row)


def demo_enabled():
    return os.environ.get("DEMA_PRO_DEMO", "1") != "0"


@router.post("/pro/auth/demo")
def pro_demo(conn: Db, request: Request, response: Response):
    """Cuenta profesional FICTICIA y verificada para la demo, con un paciente ficticio asociado."""
    if not demo_enabled():
        raise HTTPException(404, "No s’ha trobat el recurs.")
    from backend.core.routes import insert_user
    from .seed import seed, seed_pro_demo

    seed(conn)
    user = None
    while user is None:
        user = insert_user(conn, "DEMO-" + secrets.token_hex(8).upper(), "Professional fictici",
                           {"complete": False, "timezone": "Europe/Madrid"},
                           {"health": False, "weather": False, "research": False})
    while True:
        candidate = f"sanitari_demo_{secrets.randbelow(9000) + 1000}"
        if store.username_available(conn, candidate):
            store.set_username(conn, user["id"], candidate, validate=False)
            break
    store.set_role(conn, user["id"], "professional", "verified", fictitious=True)
    seed_pro_demo(conn, user["id"])
    create_session(conn, request, response, user["id"])
    return pro_view(conn, user)


@router.get("/pro/me")
def get_pro(user: Professional, conn: Db):
    return pro_view(conn, user)


@router.put("/pro/me/contact")
def put_pro_contact(body: ProContact, user: Professional, conn: Db):
    store.set_professional_contact(conn, user["id"], body.model_dump())
    return pro_view(conn, user)


@router.get("/pro/patients")
def list_patients(user: Verified, conn: Db):
    # Les relacions rebutjades o revocades desapareixen: ni llista, ni fitxa, ni dades.
    rows = conn.execute("""
        SELECT * FROM care_relations WHERE professional_id = ? AND status IN ('pending', 'active')
        ORDER BY status = 'active' DESC, requested_at DESC
    """, (user["id"],)).fetchall()
    return [store.relation_detail(conn, row, user["id"]) for row in rows]


@router.post("/pro/patients", status_code=201)
def invite_patient(body: PatientInvite, user: Verified, conn: Db):
    row = conn.execute(
        "SELECT user_id FROM public_profiles WHERE username_key = ?", (usernames.key(body.patient_username),),
    ).fetchone()
    if row is None or row["user_id"] == user["id"] or store.role_of(conn, row["user_id"])["role"] != "patient":
        raise HTTPException(404, "No hi ha cap pacient amb aquest nom d’usuari.")
    created = store.request_relation(conn, row["user_id"], user["id"], "professional")
    if created is None:
        raise HTTPException(409, "Ja hi ha una sol·licitud pendent o una relació activa amb aquest pacient.")
    return store.relation_detail(conn, created, user["id"])


@router.get("/pro/patients/{relation_id}")
def get_patient(relation_id: str, user: Verified, conn: Db):
    row = store.relation(conn, relation_id)
    if not store.is_open(row) or row["professional_id"] != user["id"]:
        raise HTTPException(404, "No s’ha trobat el pacient.")
    return store.relation_detail(conn, row, user["id"])


@router.post("/pro/auth/logout", status_code=204)
def pro_logout(user: User, conn: Db, request: Request, response: Response):
    from backend.core.auth import clear_session_cookie, request_token_hash

    conn.execute("DELETE FROM sessions WHERE token_hash = ? AND user_id = ?", (request_token_hash(request), user["id"]))
    clear_session_cookie(request, response)



