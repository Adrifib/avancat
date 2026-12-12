"""Herramienta administrativa controlada (no hay endpoint HTTP que cambie la verificación).

Uso, con la misma base que el servidor (``DEMA_DB_PATH``):

    python -m backend.community.admin verify DEMO-ALIAS            # profesional verificado
    python -m backend.community.admin reject DEMO-ALIAS            # solicitud rechazada
    python -m backend.community.admin pending DEMO-ALIAS           # vuelve a pendiente
    python -m backend.community.admin patient DEMO-ALIAS           # quita el rol profesional
    python -m backend.community.admin fictitious DEMO-ALIAS        # marca la cuenta como ficticia (demo)

No comprueba colegiación ni identidad: eso queda fuera del prototipo.
"""
from __future__ import annotations

import argparse
import os
import sqlite3
from pathlib import Path

from backend.app import ROOT

from . import store

ACTIONS = {"verify": "verified", "reject": "rejected", "pending": "pending"}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=[*ACTIONS, "patient", "fictitious"])
    parser.add_argument("alias")
    parser.add_argument("--db", default=os.environ.get("DEMA_DB_PATH", ROOT / "data/dema.db"))
    args = parser.parse_args(argv)
    conn = sqlite3.connect(Path(args.db))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    with conn:
        row = conn.execute("SELECT id FROM users WHERE alias = ?", (args.alias,)).fetchone()
        if row is None:
            parser.exit(1, f"No existeix cap compte amb l’identificador {args.alias}.\n")
        if args.action == "patient":
            store.set_role(conn, row["id"], "patient", None)
        elif args.action == "fictitious":
            role = store.role_of(conn, row["id"])
            store.set_role(conn, row["id"], role["role"], role["verification"], fictitious=True)
        else:
            store.set_role(conn, row["id"], "professional", ACTIONS[args.action])
        print(store.me(conn, row["id"]))
    conn.close()


if __name__ == "__main__":
    main()
