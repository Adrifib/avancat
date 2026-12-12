"""Comunidad: rol y verificación, username público, relaciones paciente–profesional y foro."""
import os

from . import store
from .pro import router as pro_router
from .routes import router
from .seed import seed, seed_patient_demo
from .store import export_data


def schema(conn):
    store.schema(conn)


def assign_guest_username(conn, user_id, prefix="convidat"):
    """Username libre ``convidat_NNNN`` para cuentas demo. Siembra también la comunidad ficticia."""
    import secrets

    seed(conn)
    while True:
        candidate = f"{prefix}_{secrets.randbelow(9000) + 1000}"
        if store.username_available(conn, candidate):
            store.set_username(conn, user_id, candidate)
            if prefix == "convidat" and os.environ.get("DEMA_DEMO_CARE", "1") != "0":
                seed_patient_demo(conn, user_id)
            return candidate


__all__ = ["assign_guest_username", "export_data", "pro_router", "router", "schema", "store"]
