"""Diagnòstic dels avisos al servidor. No escriu cap clau, compte, adreça de dispositiu ni text.

``python -m backend.reminders.diagnose [--xarxa]``. Amb --xarxa contacta amb el servei de push de Chrome amb una
subscripció inventada: només comprova la sortida a Internet, el xifratge i la signatura.
"""
import os
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric import ec

from . import push, vapid
from .routes import ALIVE_SECONDS


def provider(endpoint):
    """Servei de push, sense el camí, que és l'adreça privada del dispositiu."""
    return ".".join((urlsplit(endpoint).hostname or "?").split(".")[-3:])


def report(path, config, now):
    """(línies, tot correcte)."""
    lines, good = [], config is not None
    lines.append("Claus VAPID: correctes" if config else
                 "Claus VAPID: FALTEN o no són vàlides (DEMA_VAPID_PRIVATE_KEY i DEMA_VAPID_SUBJECT). No s'envia cap avís.")
    if os.environ.get("DEMA_REMINDERS_SCHEDULER", "1") == "0":
        lines.append("Programador: apagat en aquest entorn (DEMA_REMINDERS_SCHEDULER=0)")
    if not Path(path).is_file():
        return lines + ["Base de dades: no existeix en aquest camí"], False
    conn = sqlite3.connect(f"{Path(path).resolve().as_uri()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        beat = conn.execute("SELECT ticked_at FROM reminder_heartbeat WHERE id = 1").fetchone()
        age = None if beat is None else int(now - beat[0])
        alive = age is not None and age < ALIVE_SECONDS
        good = good and alive
        lines.append("Programador: no ha fet mai cap passada" if age is None else
                     f"Programador: {'en marxa' if alive else 'ATURAT'}, última passada fa {age} s")
        rows = conn.execute("SELECT endpoint, key_id, checkin, messages_since FROM reminder_subscriptions").fetchall()
        valid = [row for row in rows if config and row["key_id"] == config.key_id]
        lines.append(f"Dispositius: {len(valid)} amb la clau actual, {len(rows) - len(valid)} d'una altra clau (cal tornar-los a activar)")
        lines.append(f"  registre: {sum(row['checkin'] for row in valid)} · "
                     f"missatges: {sum(row['messages_since'] is not None for row in valid)}")
        for name in sorted({provider(row["endpoint"]) for row in valid}):
            lines.append(f"  {name}: {sum(provider(row['endpoint']) == name for row in valid)}")
        for title, table in (("Registre", "reminder_deliveries"), ("Missatges", "reminder_messages")):
            found = conn.execute(f"SELECT state, COALESCE(reason, '-') AS reason, COUNT(*) AS total FROM {table} "
                                 "GROUP BY 1, 2 ORDER BY 3 DESC").fetchall()
            lines.append(f"{title}, últims 7 dies: "
                         + (", ".join(f"{row['total']} {row['state']} ({row['reason']})" for row in found) or "cap enviament"))
    except sqlite3.OperationalError as error:
        return lines + [f"Base de dades: sense les taules d'avisos actuals ({error})"], False
    finally:
        conn.close()
    return lines, good


def network(config, now):
    """Un 404 o 410 vol dir que el servei ha entès la petició i que, com toca, el dispositiu no existeix."""
    key = vapid.b64encode(vapid.public_bytes(ec.generate_private_key(ec.SECP256R1()).public_key()))
    fake = {"endpoint": "https://fcm.googleapis.com/fcm/send/diagnostic", "p256dh": key,
            "auth": vapid.b64encode(os.urandom(16)), "kind": "test"}
    result = push.send(fake, config, now, lambda: True)
    return (f"Sortida al servei de push: {'correcta' if result.state == 'gone' else 'FALLA'} ({result.reason})",
            result.state == "gone")


def main(arguments):
    config, now = vapid.load(), time.time()
    lines, good = report(os.environ.get("DEMA_DB_PATH", "data/dema.db"), config, now)
    if "--xarxa" in arguments and config:
        line, reachable = network(config, now)
        lines.append(line)
        good = good and reachable
    print("\n".join(lines))
    return 0 if good else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
