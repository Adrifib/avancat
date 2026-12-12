"""Persistencia de comunidad: rol y verificación, perfil público, relaciones paciente–profesional y foro.

Tablas separadas de ``users`` para no mezclar identidad, perfil sanitario y perfil público
(``docs/forum.md`` §1). Todas cuelgan de ``users(id)`` con borrado en cascada.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from uuid import uuid4

from . import usernames

PERMISSION_KEYS = ("daily", "episodes", "predictions", "costs", "reports")
CLINICAL_PERMISSIONS = ("daily", "episodes", "predictions", "reports")
NO_PERMISSIONS = {name: False for name in PERMISSION_KEYS}

CHANNELS = (
    ("general", "General", "Converses obertes entre la comunitat.", False),
    ("consells", "Consells", "Trucs i idees pràctiques per al dia a dia.", False),
    ("experiencies", "Experiències", "Explica com ho vius i llegeix com ho viuen altres persones.", False),
    ("professionals", "Informació de professionals",
     "Informació publicada només per professionals sanitaris verificats. Tothom la pot llegir.", True),
    ("fora-de-context", "Fora de context", "Temes que no tenen a veure amb la salut.", False),
)


def diseases():
    from backend.core.catalog import DISEASES

    return DISEASES


def profile_disease(profile, labels):
    disease = profile.get("disease")
    if disease is None and profile.get("complete") is True:
        disease = "ms"
    return disease if isinstance(disease, str) and disease in labels else None


def now() -> str:
    return datetime.now(UTC).isoformat()


def _add_column(conn, table, name, declaration):
    try:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {declaration}")
    except sqlite3.OperationalError as error:
        if "duplicate column" not in str(error).lower():
            raise


def schema(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS account_roles (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role TEXT NOT NULL DEFAULT 'patient' CHECK (role IN ('patient', 'professional')),
            verification TEXT CHECK (verification IN ('pending', 'verified', 'rejected')),
            fictitious INTEGER NOT NULL DEFAULT 0 CHECK (fictitious IN (0, 1)),
            updated_at TEXT NOT NULL,
            CHECK ((role = 'patient' AND verification IS NULL) OR (role = 'professional' AND verification IS NOT NULL))
        );
        CREATE TABLE IF NOT EXISTS public_profiles (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            username TEXT NOT NULL,
            username_key TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS avatars (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
            data BLOB NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS care_relations (
            id TEXT PRIMARY KEY NOT NULL,
            patient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            professional_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'rejected', 'revoked')),
            requested_at TEXT NOT NULL,
            accepted_at TEXT,
            rejected_at TEXT,
            revoked_at TEXT,
            permissions TEXT NOT NULL,
            UNIQUE (patient_id, professional_id),
            CHECK (patient_id <> professional_id)
        );
        CREATE INDEX IF NOT EXISTS care_relations_professional_idx ON care_relations(professional_id);
        CREATE TABLE IF NOT EXISTS forum_channels (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL,
            professional_only INTEGER NOT NULL CHECK (professional_only IN (0, 1)),
            position INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS forum_posts (
            id TEXT PRIMARY KEY NOT NULL,
            channel_id TEXT NOT NULL REFERENCES forum_channels(id),
            author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            body TEXT NOT NULL,
            reply_to TEXT REFERENCES forum_posts(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS forum_posts_channel_idx ON forum_posts(channel_id, created_at);
        CREATE INDEX IF NOT EXISTS forum_posts_author_idx ON forum_posts(author_id);
    """)
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS care_messages (
            id TEXT PRIMARY KEY NOT NULL,
            relation_id TEXT NOT NULL REFERENCES care_relations(id) ON DELETE CASCADE,
            sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL,
            read_at TEXT
        );
        CREATE INDEX IF NOT EXISTS care_messages_relation_idx ON care_messages(relation_id, created_at);
        CREATE TABLE IF NOT EXISTS medication_requests (
            id TEXT PRIMARY KEY NOT NULL,
            relation_id TEXT NOT NULL REFERENCES care_relations(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN ('renewal', 'new', 'change', 'other')),
            medication TEXT NOT NULL,
            note TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'needs_visit', 'cancelled')),
            response TEXT,
            created_at TEXT NOT NULL,
            answered_at TEXT
        );
        CREATE INDEX IF NOT EXISTS medication_requests_relation_idx ON medication_requests(relation_id, created_at);
        CREATE TABLE IF NOT EXISTS professional_contacts (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            contact TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
    """)
    existing = {row[1] for row in conn.execute("PRAGMA table_info(care_relations)")}
    for name, declaration in (
        ("requested_by", "TEXT NOT NULL DEFAULT 'patient' CHECK (requested_by IN ('patient', 'professional'))"),
        ("patient_contact", "TEXT"),
        # Generació del vincle: puja cada vegada que una relació tancada es torna a sol·licitar.
        ("link_generation", "INTEGER NOT NULL DEFAULT 0"),
    ):
        if name not in existing:
            _add_column(conn, "care_relations", name, declaration)
    # Cada missatge i petició pertany a la generació del vincle en què es va crear. Així l'accés no depèn
    # del rellotge (created_at >= requested_at falla si el rellotge s'atura o va enrere).
    for table in ("care_messages", "medication_requests"):
        if "generation" not in {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
            _add_column(conn, table, "generation", "INTEGER NOT NULL DEFAULT 0")
            # Dades antigues: el que es va crear abans de l'última sol·licitud era d'un vincle anterior.
            conn.execute(f"""
                UPDATE {table} SET generation = -1 WHERE created_at < (
                    SELECT r.requested_at FROM care_relations r WHERE r.id = {table}.relation_id)
            """)
    disease_channels = tuple(
        (disease, label, f"Converses de la comunitat sobre {label.lower()}.", False)
        for disease, label in diseases().items()
    )
    for position, (channel_id, name, description, professional_only) in enumerate(CHANNELS + disease_channels):
        conn.execute("""
            INSERT INTO forum_channels (id, name, description, professional_only, position) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET name = excluded.name, description = excluded.description,
                professional_only = excluded.professional_only, position = excluded.position
        """, (channel_id, name, description, professional_only, position))


# --- Rol, verificación y perfil público -----------------------------------------------------------

def role_of(conn, user_id):
    row = conn.execute("SELECT * FROM account_roles WHERE user_id = ?", (user_id,)).fetchone()
    if row is None:
        return {"role": "patient", "verification": None, "fictitious": False}
    return {"role": row["role"], "verification": row["verification"], "fictitious": bool(row["fictitious"])}


def is_verified_professional(role) -> bool:
    return role["role"] == "professional" and role["verification"] == "verified"


def set_role(conn, user_id, role, verification, fictitious=None):
    """Solo para semillas, la herramienta administrativa y la petición de rol (que fija ``pending``)."""
    current = role_of(conn, user_id)
    conn.execute("""
        INSERT INTO account_roles (user_id, role, verification, fictitious, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET role = excluded.role, verification = excluded.verification,
            fictitious = excluded.fictitious, updated_at = excluded.updated_at
    """, (user_id, role, verification, current["fictitious"] if fictitious is None else bool(fictitious), now()))


def username_of(conn, user_id):
    row = conn.execute("SELECT username FROM public_profiles WHERE user_id = ?", (user_id,)).fetchone()
    return row["username"] if row else None


def username_available(conn, username, user_id=None):
    row = conn.execute("SELECT user_id FROM public_profiles WHERE username_key = ?", (usernames.key(username),)).fetchone()
    return row is None or row["user_id"] == user_id


def check_username(conn, username, user_id=None, name=None):
    """``None`` si se puede usar; si no, el código del contrato. Con ``name`` evita el nombre real."""
    code = usernames.problem(username)
    if code is None and name is None and user_id is not None:
        row = conn.execute("SELECT name FROM users WHERE id = ?", (user_id,)).fetchone()
        name = row["name"] if row else None
    if code is None and name and usernames.contains_name(username, name):
        code = "identifier"
    if code is None and not username_available(conn, username, user_id):
        code = "taken"
    return code


def set_username(conn, user_id, username, validate=True, name=None):
    """Fija el username. Lanza ``ValueError(code)``. ``validate=False`` solo para semillas administrativas."""
    username = username.strip()
    if validate:
        code = check_username(conn, username, user_id, name)
        if code:
            raise ValueError(code)
    stamp = now()
    try:
        conn.execute("""
            INSERT INTO public_profiles (user_id, username, username_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (user_id) DO UPDATE SET username = excluded.username, username_key = excluded.username_key,
                updated_at = excluded.updated_at
        """, (user_id, username, usernames.key(username), stamp, stamp))
    except sqlite3.IntegrityError as error:  # carrera con otra cuenta
        raise ValueError("taken") from error


def avatar_url(conn, user_id):
    """URL de la foto de perfil pujada (amb versió per evitar la memòria cau) o None: llavors el client dibuixa
    un avatar generat a partir del nom d'usuari."""
    row = conn.execute("""
        SELECT p.username, a.updated_at FROM avatars a JOIN public_profiles p ON p.user_id = a.user_id
        WHERE a.user_id = ?
    """, (user_id,)).fetchone()
    if row is None:
        return None
    version = "".join(char for char in row[1] if char.isdigit())[-12:]
    return f"/api/v1/community/avatars/{row[0]}?v={version}"


def set_avatar(conn, user_id, mime, data):
    conn.execute("""
        INSERT INTO avatars (user_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at
    """, (user_id, mime, data, now()))


def avatar_of(conn, username):
    from . import usernames

    return conn.execute("""
        SELECT a.mime, a.data FROM avatars a JOIN public_profiles p ON p.user_id = a.user_id WHERE p.username_key = ?
    """, (usernames.key(username),)).fetchone()


def me(conn, user_id):
    role = role_of(conn, user_id)
    verified = is_verified_professional(role)
    return {
        "username": username_of(conn, user_id),
        "avatar": avatar_url(conn, user_id),
        "role": role["role"],
        "verification": role["verification"],
        "badge": "verified_professional" if verified else None,
        "fictitious": role["fictitious"],
        "can_post_professional": verified,
    }


def author_of(conn, user_id):
    """Vista pública: nunca id, alias ni nombre."""
    view = me(conn, user_id)
    return {"username": view["username"] or "compte esborrat", "badge": view["badge"], "fictitious": view["fictitious"],
            "avatar": view["avatar"]}


# --- Foro ---------------------------------------------------------------------------------------

# Canals oberts on qualsevol pacient (amb username) escriu i respon.
OPEN_CHANNELS = ("general", "consells", "experiencies", "fora-de-context")


def forum_access(conn, user):
    role = role_of(conn, user["id"])
    labels = diseases()
    profile = user["profile"]
    own_channel = None
    patient = role["role"] == "patient"
    if patient and user["consents"].get("health") is True and profile.get("complete") is True:
        own_channel = profile_disease(profile, labels)
    return username_of(conn, user["id"]), is_verified_professional(role), labels, own_channel, patient


def posting_denial(channel, access):
    """Pacients: canals oberts i el de la seva malaltia. Professionals verificats: tots. Pendents: lectura."""
    username, verified, labels, own_channel, patient = access
    if username is None:
        return "username_required"
    if verified:
        return None
    if channel["professional_only"]:
        return "professional_only"
    if channel["id"] in labels:
        return None if channel["id"] == own_channel else "disease_channel_only"
    return None if patient and channel["id"] in OPEN_CHANNELS else "read_only"


def channels(conn, user):
    access = forum_access(conn, user)
    rows = conn.execute("""
        SELECT c.*, COUNT(p.id) AS post_count, MAX(p.created_at) AS last_post_at
        FROM forum_channels c LEFT JOIN forum_posts p ON p.channel_id = c.id
        GROUP BY c.id ORDER BY c.position
    """).fetchall()
    return [{
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "professional_only": bool(row["professional_only"]),
        "can_post": posting_denial(row, access) is None,
        "post_count": row["post_count"],
        "last_post_at": row["last_post_at"],
    } for row in rows]


def channel(conn, channel_id):
    return conn.execute("SELECT * FROM forum_channels WHERE id = ?", (channel_id,)).fetchone()


def post_view(conn, row, viewer_id):
    return {
        "id": row["id"],
        "channel_id": row["channel_id"],
        "body": row["body"],
        "created_at": row["created_at"],
        "author": author_of(conn, row["author_id"]),
        "mine": row["author_id"] == viewer_id,
        "reply_to": row["reply_to"],
    }


def posts(conn, channel_id, viewer_id, before=None, limit=30):
    rows = conn.execute("""
        SELECT * FROM forum_posts WHERE channel_id = ? AND (? IS NULL OR created_at < ?)
        ORDER BY created_at DESC, id DESC LIMIT ?
    """, (channel_id, before, before, limit + 1)).fetchall()
    page = rows[:limit]
    return {
        "posts": [post_view(conn, row, viewer_id) for row in page],
        "next_before": page[-1]["created_at"] if len(rows) > limit else None,
    }


def add_post(conn, channel_id, author_id, body, reply_to=None, created_at=None):
    post_id = str(uuid4())
    row = conn.execute("""
        INSERT INTO forum_posts (id, channel_id, author_id, body, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?)
        RETURNING *
    """, (post_id, channel_id, author_id, body, reply_to, created_at or now())).fetchone()
    return row


def post(conn, post_id):
    return conn.execute("SELECT * FROM forum_posts WHERE id = ?", (post_id,)).fetchone()


# --- Relaciones paciente–profesional --------------------------------------------------------------

def relation_view(conn, row, viewer_id):
    patient_side = row["patient_id"] == viewer_id
    permissions = json.loads(row["permissions"]) if patient_side or row["status"] == "active" else {}
    return {
        "id": row["id"],
        "status": row["status"],
        "my_side": "patient" if patient_side else "professional",
        "counterpart": author_of(conn, row["professional_id"] if patient_side else row["patient_id"]),
        "requested_at": row["requested_at"],
        "accepted_at": row["accepted_at"],
        "rejected_at": row["rejected_at"],
        "revoked_at": row["revoked_at"],
        "permissions": {**NO_PERMISSIONS, **permissions},
        "requested_by": row["requested_by"],
        "can_answer": row["status"] == "pending" and row["requested_by"] != ("patient" if patient_side else "professional"),
    }


def relations(conn, user_id):
    rows = conn.execute("""
        SELECT * FROM care_relations WHERE patient_id = ? OR professional_id = ? ORDER BY requested_at DESC
    """, (user_id, user_id)).fetchall()
    return [relation_view(conn, row, user_id) for row in rows]


OPEN_STATUSES = ("pending", "active")


def is_open(row) -> bool:
    return row is not None and row["status"] in OPEN_STATUSES


def relation_details(conn, user_id):
    """Les relacions vigents (pendents o actives). Les rebutjades o revocades no es mostren a cap banda:
    el seu historial només surt a l'exportació de dades de cada persona."""
    rows = conn.execute("""
        SELECT * FROM care_relations WHERE (patient_id = ? OR professional_id = ?) AND status IN ('pending', 'active')
        ORDER BY requested_at DESC
    """, (user_id, user_id)).fetchall()
    return [relation_detail(conn, row, user_id) for row in rows]


def relation(conn, relation_id):
    return conn.execute("SELECT * FROM care_relations WHERE id = ?", (relation_id,)).fetchone()


def request_relation(conn, patient_id, professional_id, requested_by="patient"):
    existing = conn.execute(
        "SELECT * FROM care_relations WHERE patient_id = ? AND professional_id = ?", (patient_id, professional_id),
    ).fetchone()
    stamp = now()
    if existing is not None:
        if existing["status"] in ("pending", "active"):
            return None
        return conn.execute("""
            UPDATE care_relations SET status = 'pending', requested_at = ?, accepted_at = NULL, rejected_at = NULL,
                revoked_at = NULL, permissions = ?, requested_by = ?, patient_contact = NULL,
                link_generation = link_generation + 1 WHERE id = ? RETURNING *
        """, (stamp, json.dumps(NO_PERMISSIONS), requested_by, existing["id"])).fetchone()
    return conn.execute("""
        INSERT INTO care_relations (id, patient_id, professional_id, status, requested_at, permissions, requested_by)
        VALUES (?, ?, ?, 'pending', ?, ?, ?) RETURNING *
    """, (str(uuid4()), patient_id, professional_id, stamp, json.dumps(NO_PERMISSIONS), requested_by)).fetchone()


def transition(conn, relation_id, status, column):
    if status in OPEN_STATUSES:
        return conn.execute(
            f"UPDATE care_relations SET status = ?, {column} = ? WHERE id = ? RETURNING *", (status, now(), relation_id),
        ).fetchone()
    # En tancar-se, el vincle perd permisos i contacte: res no queda compartit ni es pot reaprofitar en tornar a vincular.
    # Els missatges i peticions es conserven (historial privat), lligats a la generació tancada.
    return conn.execute(
        f"UPDATE care_relations SET status = ?, {column} = ?, permissions = ?, patient_contact = NULL "
        "WHERE id = ? RETURNING *", (status, now(), json.dumps(NO_PERMISSIONS), relation_id),
    ).fetchone()


def set_permissions(conn, relation_id, permissions):
    return conn.execute(
        "UPDATE care_relations SET permissions = ? WHERE id = ? RETURNING *", (json.dumps(permissions), relation_id),
    ).fetchone()


# --- Canales de la relación: chat, peticiones de medicación y contacto ---------------------------

def message_view(row, relation, viewer_id):
    return {
        "id": row["id"],
        "from": "patient" if row["sender_id"] == relation["patient_id"] else "professional",
        "body": row["body"],
        "created_at": row["created_at"],
        "mine": row["sender_id"] == viewer_id,
        "read_at": row["read_at"],
    }


def messages(conn, relation, viewer_id, after=None):
    rows = conn.execute("""
        SELECT * FROM care_messages WHERE relation_id = ? AND generation = ? AND (? IS NULL OR created_at > ?)
        ORDER BY created_at, id LIMIT 200
    """, (relation["id"], relation["link_generation"], after, after)).fetchall()
    conn.execute("""
        UPDATE care_messages SET read_at = ?
        WHERE relation_id = ? AND generation = ? AND sender_id <> ? AND read_at IS NULL
    """, (now(), relation["id"], relation["link_generation"], viewer_id))
    return [message_view(row, relation, viewer_id) for row in rows]


def add_message(conn, relation, sender_id, body):
    row = conn.execute("""
        INSERT INTO care_messages (id, relation_id, sender_id, body, created_at, generation)
        VALUES (?, ?, ?, ?, ?, (SELECT link_generation FROM care_relations WHERE id = ?)) RETURNING *
    """, (str(uuid4()), relation["id"], sender_id, body, now(), relation["id"])).fetchone()
    return message_view(row, relation, sender_id)


def unread(conn, relation, viewer_id):
    return conn.execute(
        "SELECT COUNT(*) FROM care_messages WHERE relation_id = ? AND generation = ? AND sender_id <> ? "
        "AND read_at IS NULL",
        (relation["id"], relation["link_generation"], viewer_id),
    ).fetchone()[0]


def medication_view(row):
    return {key: row[key] for key in
            ("id", "kind", "medication", "note", "status", "response", "created_at", "answered_at")}


def medication_requests(conn, relation):
    rows = conn.execute(
        "SELECT * FROM medication_requests WHERE relation_id = ? AND generation = ? ORDER BY created_at DESC",
        (relation["id"], relation["link_generation"]),
    ).fetchall()
    return [medication_view(row) for row in rows]


def add_medication_request(conn, relation_id, kind, medication, note):
    return medication_view(conn.execute("""
        INSERT INTO medication_requests (id, relation_id, kind, medication, note, status, created_at, generation)
        VALUES (?, ?, ?, ?, ?, 'pending', ?, (SELECT link_generation FROM care_relations WHERE id = ?)) RETURNING *
    """, (str(uuid4()), relation_id, kind, medication, note, now(), relation_id)).fetchone())


def medication_request(conn, request_id):
    return conn.execute("SELECT * FROM medication_requests WHERE id = ?", (request_id,)).fetchone()


def answer_medication_request(conn, request_id, status, response):
    return medication_view(conn.execute("""
        UPDATE medication_requests SET status = ?, response = ?, answered_at = ? WHERE id = ? RETURNING *
    """, (status, response, now(), request_id)).fetchone())


def cancel_medication_request(conn, request_id):
    return medication_view(conn.execute(
        "UPDATE medication_requests SET status = 'cancelled', answered_at = ? WHERE id = ? RETURNING *",
        (now(), request_id),
    ).fetchone())


def patient_contact(row):
    return json.loads(row["patient_contact"]) if row["patient_contact"] else None


def set_patient_contact(conn, relation_id, contact):
    conn.execute("UPDATE care_relations SET patient_contact = ? WHERE id = ?",
                 (json.dumps(contact) if contact else None, relation_id))


def professional_contact(conn, user_id):
    row = conn.execute("SELECT contact FROM professional_contacts WHERE user_id = ?", (user_id,)).fetchone()
    return json.loads(row["contact"]) if row else None


def set_professional_contact(conn, user_id, contact):
    conn.execute("""
        INSERT INTO professional_contacts (user_id, contact, updated_at) VALUES (?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET contact = excluded.contact, updated_at = excluded.updated_at
    """, (user_id, json.dumps(contact), now()))


def relation_detail(conn, row, viewer_id):
    """Vista de la relació amb els accessos vigents del professional."""
    view = relation_view(conn, row, viewer_id)
    verified = is_verified_professional(role_of(conn, row["professional_id"]))
    active = row["status"] == "active" and verified
    view["unread"] = 0
    view["open_medication_requests"] = 0
    if active:
        view["unread"] = unread(conn, row, viewer_id)
        view["open_medication_requests"] = conn.execute(
            "SELECT COUNT(*) FROM medication_requests WHERE relation_id = ? AND generation = ? AND status = 'pending'",
            (row["id"], row["link_generation"]),
        ).fetchone()[0]
    view["disease"] = view["disease_label"] = None
    if view["my_side"] == "patient":
        view["professional_contact"] = professional_contact(conn, row["professional_id"]) if active else None
        view["my_contact"] = patient_contact(row)
    else:
        if not active:
            view["permissions"] = NO_PERMISSIONS.copy()
        contact = patient_contact(row) if active else None
        available = contact and any(contact.get(key) for key in ("phone", "email", "notes"))
        view["patient_contact"] = contact if available else None
        if active and any(view["permissions"][key] is True for key in CLINICAL_PERMISSIONS):
            view["disease"], view["disease_label"] = shared_disease(conn, row["patient_id"])
    view["reports"] = report_status(conn, row, view["my_side"], viewer_id, verified)
    return view


def shared_disease(conn, patient_id):
    record = conn.execute("SELECT profile, consents FROM users WHERE id = ?", (patient_id,)).fetchone()
    if record is None or json.loads(record["consents"]).get("health") is not True:
        return None, None
    labels = diseases()
    disease = profile_disease(json.loads(record["profile"]), labels)
    return disease, labels.get(disease)


def report_status(conn, row, side, viewer_id, verified):
    """``shared``: el professional pot veure els informes. Al costat professional, també el total i els no llegits."""
    from backend.reports import sharing
    from backend.reports import store as reports

    shared, reason = sharing(conn, row) if verified else (False, "relation_inactive")
    status = {"available": shared, "shared": shared, "reason": reason}
    if side == "professional" and shared:
        reports.ensure(conn, row["patient_id"])
        status["total"] = conn.execute("SELECT COUNT(*) FROM reports WHERE user_id = ?", (row["patient_id"],)).fetchone()[0]
        status["unread"] = reports.unread(conn, row["patient_id"], viewer_id)
    return status


def export_data(conn, user_id):
    own = conn.execute("SELECT * FROM forum_posts WHERE author_id = ? ORDER BY created_at", (user_id,)).fetchall()
    verified = is_verified_professional(role_of(conn, user_id))
    return {
        "me": me(conn, user_id),
        "posts": [{key: row[key] for key in ("id", "channel_id", "body", "reply_to", "created_at")} for row in own],
        "relations": relations(conn, user_id),
        "care_messages": [dict(row) for row in conn.execute("""
            SELECT m.relation_id, m.body, m.created_at, CASE WHEN m.sender_id = ? THEN 'me' ELSE 'other' END AS sender
            FROM care_messages m JOIN care_relations r ON r.id = m.relation_id
            WHERE r.patient_id = ?
                OR (r.professional_id = ? AND r.status = 'active' AND ? AND m.generation = r.link_generation)
            ORDER BY m.created_at
        """, (user_id, user_id, user_id, verified))],
        "medication_requests": [dict(medication_view(row), relation_id=row["relation_id"]) for row in conn.execute("""
            SELECT q.* FROM medication_requests q JOIN care_relations r ON r.id = q.relation_id
            WHERE r.patient_id = ?
                OR (r.professional_id = ? AND r.status = 'active' AND ? AND q.generation = r.link_generation)
            ORDER BY q.created_at
        """, (user_id, user_id, verified))],
    }
