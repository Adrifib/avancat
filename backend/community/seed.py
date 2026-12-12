"""Cuentas y publicaciones de demostración, todas marcadas como ficticias (``docs/forum.md`` §2).

Las cuentas sembradas son ``demo = 1`` sin contraseña: no se puede iniciar sesión con ellas.
Sirven para que el foro no esté vacío y para mostrar el distintivo de profesional verificado.
Se siembran (de forma idempotente) al abrir una cuenta demo, no al arrancar: una base sin demos no
recibe cuentas ficticias. Desactivable con ``DEMA_SEED_COMMUNITY=0``.
"""
from __future__ import annotations

import json
import os
from uuid import uuid4

from . import store

CONSENTS = {"health": False, "weather": False, "research": False, "version": "1", "updated_at": "2026-12-01T00:00:00+00:00"}
PROFILE = {"complete": False, "timezone": "Europe/Madrid"}

# (alias de acceso, nombre interno, username, rol, verificación)
ACCOUNTS = (
    ("DEMO-PROFSERRA", "Professional fictícia 1", "serra_neurologia", "professional", "verified"),
    ("DEMO-PROFROCA", "Professional fictici 2", "roca_infermeria", "professional", "verified"),
    ("DEMO-COMUNITAT1", "Membre fictici", "marina_demo", "patient", None),
    ("DEMO-COMUNITAT2", "Membre fictici 2", "jordi_demo", "patient", None),
)

POSTS = (
    ("seed-prof-calor", "professionals", "serra_neurologia", "2026-12-01T09:00:00+00:00", None,
     "[Contingut fictici de demostració] Amb calor, alguns símptomes poden notar-se més durant unes hores "
     "i després tornar a l’habitual. Si un símptoma nou dura més d’un dia, parla-ho amb el teu equip sanitari."),
    ("seed-prof-registre", "professionals", "roca_infermeria", "2026-12-02T10:00:00+00:00", None,
     "[Contingut fictici de demostració] Portar a la consulta el registre de les últimes setmanes ajuda a "
     "explicar com han anat els dies. No cal que sigui perfecte."),
    ("seed-consell-descans", "consells", "marina_demo", "2026-12-03T18:00:00+00:00", None,
     "[Contingut fictici de demostració] A mi em va bé repartir les tasques en estones curtes i deixar-me "
     "una pausa després de dinar."),
    ("seed-general-hola", "general", "marina_demo", "2026-12-04T08:30:00+00:00", None,
     "[Contingut fictici de demostració] Hola a tothom! Com porteu aquesta setmana?"),
    ("seed-general-resposta", "general", "roca_infermeria", "2026-12-04T09:15:00+00:00", "seed-general-hola",
     "[Contingut fictici de demostració] Benvinguda! Recorda que aquí no es fan diagnòstics."),
)


def seed(conn):
    if os.environ.get("DEMA_SEED_COMMUNITY", "1") == "0":
        return
    ids = {}
    for alias, name, username, role, verification in ACCOUNTS:
        profile = {**PROFILE, "disease": "ms"} if username == "marina_demo" else PROFILE
        conn.execute("""
            INSERT INTO users (id, alias, name, demo, password_hash, password_salt, profile, consents)
            VALUES (?, ?, ?, 1, NULL, NULL, ?, ?) ON CONFLICT (alias) DO NOTHING
        """, (str(uuid4()), alias, name, json.dumps(profile), json.dumps(CONSENTS)))
        user_id = conn.execute("SELECT id FROM users WHERE alias = ?", (alias,)).fetchone()[0]
        ids[username] = user_id
        if store.username_of(conn, user_id) is None:
            store.set_username(conn, user_id, username, validate=False)
        store.set_role(conn, user_id, role, verification, fictitious=True)
    for post_id, channel_id, username, created_at, reply_to, body in POSTS:
        conn.execute("""
            INSERT INTO forum_posts (id, channel_id, author_id, body, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO NOTHING
        """, (post_id, channel_id, ids[username], body, reply_to, created_at))


def seed_pro_demo(conn, professional_id):
    """Pacients ficticis per a una cuenta profesional de demo: uno activo con chat y una petición, otro pendiente."""
    from .store import add_medication_request, add_message, relation, request_relation, set_patient_contact, transition

    def patient(username):
        return conn.execute("SELECT user_id FROM public_profiles WHERE username = ?", (username,)).fetchone()[0]

    active = request_relation(conn, patient("marina_demo"), professional_id, "professional")
    if active is not None:
        transition(conn, active["id"], "active", "accepted_at")
        row = relation(conn, active["id"])
        set_patient_contact(conn, row["id"], {"phone": "600 000 000", "email": None, "preferred": "chat",
                                               "notes": "[Fictici] Millor a la tarda."})
        conn.execute("UPDATE care_relations SET permissions = ? WHERE id = ?",
                     (json.dumps({"daily": False, "episodes": False, "predictions": False, "costs": False,
                                  "reports": True}), row["id"]))
        add_message(conn, row, row["patient_id"], "[Fictici] Bon dia! Aquesta setmana he notat més cansament a la tarda.")
        add_message(conn, row, professional_id, "[Fictici] Gràcies per avisar. Ho comentem a la propera visita.")
        add_medication_request(conn, row["id"], "renewal", "[Fictici] Medicació habitual",
                               "[Fictici] Em queden pastilles per a una setmana.")
        from backend.reports.demo import seed_history

        seed_history(conn, row["patient_id"])
    request_relation(conn, patient("jordi_demo"), professional_id, "patient")


def seed_patient_demo(conn, patient_id):
    """La demo del paciente arranca con un equipo ficticio: serra_neurologia activa (con chat y contacto)
    y una invitación pendiente de roca_infermeria, para ver el chat y el flujo de aceptar sin pasos previos."""
    from .store import add_message, relation, request_relation, set_professional_contact, transition, professional_contact

    def user(username):
        row = conn.execute("SELECT user_id FROM public_profiles WHERE username = ?", (username,)).fetchone()
        return row[0] if row else None

    serra, roca = user("serra_neurologia"), user("roca_infermeria")
    if serra is None:  # comunidad ficticia desactivada (DEMA_SEED_COMMUNITY=0)
        return
    if professional_contact(conn, serra) is None:
        set_professional_contact(conn, serra, {"center": "[Fictici] Unitat de neuroimmunologia de demo",
                                               "phone": "+34 900 000 000", "email": None,
                                               "hours": "Dimarts i dijous de 9 a 13"})
    active = request_relation(conn, patient_id, serra, "professional")
    if active is not None:
        transition(conn, active["id"], "active", "accepted_at")
        # A la demo, el pacient comparteix els informes amb la seva neuròloga.
        conn.execute("UPDATE care_relations SET permissions = ? WHERE id = ?",
                     (json.dumps({"daily": False, "episodes": False, "predictions": False, "costs": False,
                                  "reports": True}), active["id"]))
        row = relation(conn, active["id"])
        add_message(conn, row, serra, "[Fictici] Hola! Sóc la teva neuròloga de demo. Per aquí em pots escriure dubtes no urgents.")
        add_message(conn, row, patient_id, "[Fictici] Gràcies! Aquesta setmana he tingut més fatiga a la tarda.")
        add_message(conn, row, serra, "[Fictici] Apunta-ho al diari i ho mirem a la propera visita. Si empitjora, truca al centre.")
    if roca is not None:
        request_relation(conn, patient_id, roca, "professional")
