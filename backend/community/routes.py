"""API de comunidad, foro y relaciones paciente–profesional (``docs/forum.md`` §5)."""
from __future__ import annotations

import sqlite3
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints

from backend.core import db, require_user

from . import store
from .usernames import MESSAGES

router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(db)]
User = Annotated[dict, Depends(require_user)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class UsernameInput(Input):
    username: Annotated[str, StringConstraints(max_length=64)]


class PostInput(Input):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    reply_to: str | None = None


class RelationInput(Input):
    professional_username: Annotated[str, StringConstraints(max_length=64)]


class RelationAction(Input):
    action: Literal["accept", "reject", "revoke"]


class Permissions(Input):
    daily: StrictBool = False
    episodes: StrictBool = False
    predictions: StrictBool = False
    costs: StrictBool = False
    reports: StrictBool = False


def username_error(code):
    return JSONResponse({"detail": MESSAGES[code], "code": code}, status_code=409 if code == "taken" else 422)


def fail(status, detail, code):
    return JSONResponse({"detail": detail, "code": code}, status_code=status)


# --- Comunidad ------------------------------------------------------------------------------------

@router.get("/community/me")
def get_me(user: User, conn: Db):
    return store.me(conn, user["id"])


@router.put("/community/me")
def put_me(body: UsernameInput, user: User, conn: Db):
    try:
        store.set_username(conn, user["id"], body.username)
    except ValueError as error:
        return username_error(str(error))
    return store.me(conn, user["id"])


class AvatarInput(Input):
    # data URL d'una imatge ja retallada i reduïda al navegador (quadrada, ~256 px).
    image: Annotated[str, StringConstraints(max_length=400_000)]


AVATAR_TYPES = {"image/png": b"\x89PNG\r\n\x1a\n", "image/jpeg": b"\xff\xd8\xff", "image/webp": b"RIFF"}
AVATAR_MAX_BYTES = 200_000


@router.put("/community/me/avatar")
def put_avatar(body: AvatarInput, user: User, conn: Db):
    import base64
    import binascii

    if store.username_of(conn, user["id"]) is None:
        return fail(403, "Tria un nom d’usuari públic abans de posar una foto de perfil.", "username_required")
    header, _, encoded = body.image.partition(",")
    mime = header.removeprefix("data:").removesuffix(";base64")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        data = b""
    signature = AVATAR_TYPES.get(mime)
    if not signature or not header.endswith(";base64") or not data.startswith(signature) \
            or (mime == "image/webp" and data[8:12] != b"WEBP"):
        return fail(422, "La foto ha de ser una imatge PNG, JPEG o WebP.", "avatar_format")
    if len(data) > AVATAR_MAX_BYTES:
        return fail(422, "La foto és massa gran (màxim 200 kB).", "avatar_size")
    store.set_avatar(conn, user["id"], mime, data)
    return store.me(conn, user["id"])


@router.delete("/community/me/avatar")
def delete_avatar(user: User, conn: Db):
    conn.execute("DELETE FROM avatars WHERE user_id = ?", (user["id"],))
    return store.me(conn, user["id"])


@router.get("/community/avatars/{username}")
def get_avatar(username: str, user: User, conn: Db):
    from fastapi import Response

    row = store.avatar_of(conn, username)
    if row is None:
        raise HTTPException(404, "Sense foto de perfil.")
    return Response(bytes(row["data"]), media_type=row["mime"],
                    headers={"Cache-Control": "private, max-age=86400", "Content-Security-Policy": "default-src 'none'"})


def optional_user(request: Request, conn: Db):
    """La comprobación también se usa en el registro, antes de tener sesión."""
    try:
        return require_user(request, conn)
    except HTTPException:
        return None


@router.get("/community/username-check")
def username_check(conn: Db, user: Annotated[dict | None, Depends(optional_user)],
                   username: Annotated[str, Query(max_length=64)] = "", name: Annotated[str, Query(max_length=100)] = ""):
    code = store.check_username(conn, username, user["id"] if user else None, name or None)
    return {"available": code is None, "code": code, "detail": MESSAGES[code] if code else None}


@router.post("/community/professional-request")
def professional_request(user: User, conn: Db):
    role = store.role_of(conn, user["id"])
    if role["role"] == "patient":
        store.set_role(conn, user["id"], "professional", "pending")
    return store.me(conn, user["id"])


# --- Foro -----------------------------------------------------------------------------------------

@router.get("/forum/channels")
def list_channels(user: User, conn: Db):
    return store.channels(conn, user)


@router.get("/forum/channels/{channel_id}/posts")
def list_posts(channel_id: str, user: User, conn: Db,
               before: datetime | None = None, limit: Annotated[int, Query(ge=1, le=50)] = 30):
    if store.channel(conn, channel_id) is None:
        raise HTTPException(404, "No s’ha trobat el canal.")
    cursor = None
    if before is not None:
        cursor = (before if before.tzinfo else before.replace(tzinfo=UTC)).astimezone(UTC).isoformat()
    return store.posts(conn, channel_id, user["id"], cursor, limit)


@router.post("/forum/channels/{channel_id}/posts", status_code=201)
def create_post(channel_id: str, body: PostInput, user: User, conn: Db):
    channel = store.channel(conn, channel_id)
    if channel is None:
        raise HTTPException(404, "No s’ha trobat el canal.")
    denial = store.posting_denial(channel, store.forum_access(conn, user))
    if denial:
        messages = {
            "username_required": "Tria un nom d’usuari públic per poder publicar.",
            "professional_only": "En aquest canal només hi publiquen professionals sanitaris verificats.",
            "read_only": "Aquest canal és de lectura.",
            "disease_channel_only": (
                "Per publicar al canal que et correspon, cal un compte de pacient, "
                "el consentiment de salut i l’enquesta inicial completada."
            ),
        }
        return fail(403, messages[denial], denial)
    if body.reply_to is not None:
        parent = store.post(conn, body.reply_to)
        if parent is None or parent["channel_id"] != channel_id:
            raise HTTPException(422, "La resposta ha de ser a una publicació d’aquest canal.")
    row = store.add_post(conn, channel_id, user["id"], body.body, body.reply_to)
    return store.post_view(conn, row, user["id"])


@router.delete("/forum/posts/{post_id}", status_code=204)
def delete_post(post_id: str, user: User, conn: Db):
    row = store.post(conn, post_id)
    if row is None or row["author_id"] != user["id"]:
        raise HTTPException(404, "No s’ha trobat la publicació.")
    conn.execute("DELETE FROM forum_posts WHERE id = ?", (post_id,))
    return Response(status_code=204)


# --- Relaciones paciente–profesional --------------------------------------------------------------

@router.get("/care/relations")
def list_relations(user: User, conn: Db):
    return store.relation_details(conn, user["id"])


@router.post("/care/relations", status_code=201)
def create_relation(body: RelationInput, user: User, conn: Db):
    from . import usernames

    if store.is_verified_professional(store.role_of(conn, user["id"])):
        raise HTTPException(403, "Només un pacient pot demanar associar-se a un professional.")
    if store.username_of(conn, user["id"]) is None:
        return fail(403, "Tria un nom d’usuari públic abans d’associar-te a un professional.", "username_required")
    row = conn.execute(
        "SELECT user_id FROM public_profiles WHERE username_key = ?", (usernames.key(body.professional_username),),
    ).fetchone()
    if row is None or row["user_id"] == user["id"] or not store.is_verified_professional(store.role_of(conn, row["user_id"])):
        raise HTTPException(404, "No hi ha cap professional verificat amb aquest nom d’usuari.")
    created = store.request_relation(conn, user["id"], row["user_id"], "patient")
    if created is None:
        raise HTTPException(409, "Ja hi ha una sol·licitud pendent o una relació activa amb aquest professional.")
    return store.relation_detail(conn, created, user["id"])


def own_relation(conn, relation_id, user_id):
    row = store.relation(conn, relation_id)
    if row is None or user_id not in (row["patient_id"], row["professional_id"]):
        raise HTTPException(404, "No s’ha trobat la relació.")
    return row


@router.get("/care/relations/{relation_id}")
def get_relation(relation_id: str, user: User, conn: Db):
    return store.relation_detail(conn, own_relation(conn, relation_id, user["id"]), user["id"])


@router.put("/care/relations/{relation_id}")
def update_relation(relation_id: str, body: RelationAction, user: User, conn: Db):
    row = own_relation(conn, relation_id, user["id"])
    side = "professional" if row["professional_id"] == user["id"] else "patient"
    if body.action in ("accept", "reject"):
        # Respon qui NO ha fet la sol·licitud.
        if row["status"] != "pending" or row["requested_by"] == side:
            raise HTTPException(409, "Aquesta sol·licitud no es pot respondre ara.")
        if body.action == "accept" and not store.is_verified_professional(store.role_of(conn, row["professional_id"])):
            raise HTTPException(403, "La relació només es pot activar amb un professional verificat.")
        row = store.transition(conn, relation_id, "active" if body.action == "accept" else "rejected",
                               "accepted_at" if body.action == "accept" else "rejected_at")
    else:
        if row["status"] not in ("pending", "active"):
            raise HTTPException(409, "Aquesta relació ja no està activa.")
        row = store.transition(conn, relation_id, "revoked", "revoked_at")
    return store.relation_detail(conn, row, user["id"])


def active_relation(conn, relation_id, user_id):
    row = own_relation(conn, relation_id, user_id)
    require_active_relation(conn, row)
    return row


def require_active_relation(conn, row):
    if row["status"] != "active":
        raise HTTPException(409, "Cal que la relació estigui activa.")
    if not store.is_verified_professional(store.role_of(conn, row["professional_id"])):
        raise HTTPException(403, "Cal que el professional estigui verificat.")


class MessageInput(Input):
    body: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


class MedicationInput(Input):
    kind: Literal["renewal", "new", "change", "other"]
    medication: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""


class MedicationAnswer(Input):
    status: Literal["accepted", "rejected", "needs_visit", "cancelled"]
    response: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""


Phone = Annotated[str, StringConstraints(strip_whitespace=True, max_length=30, pattern=r"^\+?[0-9 ]{6,29}$")]
Email = Annotated[str, StringConstraints(strip_whitespace=True, max_length=120, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]


class PatientContact(Input):
    phone: Phone | None = None
    email: Email | None = None
    preferred: Literal["chat", "phone", "email"] = "chat"
    notes: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""


@router.get("/care/relations/{relation_id}/messages")
def list_messages(relation_id: str, user: User, conn: Db, after: datetime | None = None):
    row = active_relation(conn, relation_id, user["id"])
    cursor = None
    if after is not None:
        cursor = (after if after.tzinfo else after.replace(tzinfo=UTC)).astimezone(UTC).isoformat()
    return store.messages(conn, row, user["id"], cursor)


@router.post("/care/relations/{relation_id}/messages", status_code=201)
def send_message(relation_id: str, body: MessageInput, user: User, conn: Db):
    row = active_relation(conn, relation_id, user["id"])
    return store.add_message(conn, row, user["id"], body.body)


@router.get("/care/relations/{relation_id}/medication-requests")
def list_medication(relation_id: str, user: User, conn: Db):
    row = own_relation(conn, relation_id, user["id"])
    if row["professional_id"] == user["id"]:
        require_active_relation(conn, row)
    return store.medication_requests(conn, row)


@router.post("/care/relations/{relation_id}/medication-requests", status_code=201)
def create_medication(relation_id: str, body: MedicationInput, user: User, conn: Db):
    row = active_relation(conn, relation_id, user["id"])
    if row["patient_id"] != user["id"]:
        raise HTTPException(403, "Les peticions de medicació les fa el pacient.")
    return store.add_medication_request(conn, row["id"], body.kind, body.medication, body.note)


@router.put("/care/relations/{relation_id}/medication-requests/{request_id}")
def answer_medication(relation_id: str, request_id: str, body: MedicationAnswer, user: User, conn: Db):
    row = active_relation(conn, relation_id, user["id"])
    request = store.medication_request(conn, request_id)
    if request is None or request["relation_id"] != row["id"] or request["generation"] != row["link_generation"]:
        raise HTTPException(404, "No s’ha trobat la petició.")
    if request["status"] != "pending":
        raise HTTPException(409, "Aquesta petició ja està resolta.")
    patient = row["patient_id"] == user["id"]
    if patient != (body.status == "cancelled"):
        raise HTTPException(403, "El pacient només pot cancel·lar; el professional respon.")
    if patient:
        return store.cancel_medication_request(conn, request_id)
    return store.answer_medication_request(conn, request_id, body.status, body.response)


@router.put("/care/relations/{relation_id}/contact")
def update_contact(relation_id: str, body: PatientContact, user: User, conn: Db):
    row = own_relation(conn, relation_id, user["id"])
    if row["patient_id"] != user["id"]:
        raise HTTPException(403, "Només el pacient decideix quin contacte comparteix.")
    if row["status"] in ("rejected", "revoked"):
        raise HTTPException(409, "Aquesta relació ja no està activa.")
    store.set_patient_contact(conn, row["id"], body.model_dump())
    return store.relation_detail(conn, store.relation(conn, row["id"]), user["id"])


@router.put("/care/relations/{relation_id}/permissions")
def update_permissions(relation_id: str, body: Permissions, user: User, conn: Db):
    row = own_relation(conn, relation_id, user["id"])
    if row["patient_id"] != user["id"]:
        raise HTTPException(403, "Només el pacient decideix què comparteix.")
    if row["status"] in ("rejected", "revoked"):
        raise HTTPException(409, "Aquesta relació ja no està activa.")
    row = store.set_permissions(conn, relation_id, body.model_dump())
    return store.relation_detail(conn, row, user["id"])
