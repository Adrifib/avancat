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

KEYS = ("DEMA_VAPID_PRIVATE_KEY", "DEMA_VAPID_SUBJECT")
REJECTED = "el servei no accepta la signatura: revisa les claus, el contacte i el rellotge del servidor"
EXPIRED = "la subscripció del dispositiu ha caducat i s'ha esborrat: cal tornar a activar els avisos a Perfil"
CAUSES = {
    "http_401": REJECTED, "http_403": REJECTED, "http_404": EXPIRED, "http_410": EXPIRED,
    "http_429": "el servei demana enviar menys avisos", "http_503": "el servei de push no estava disponible",
    "dns": "el servidor no resol noms d'Internet", "connection": "el servidor no pot connectar amb el servei de push",
    "no_answer": "el servei no ha contestat a temps; no es repeteix per no duplicar l'avís",
    "private_address": "el nom del servei apunta a una xarxa privada: revisa el DNS del servidor",
    "endpoint": "l'adreça desada no és d'un servei de push conegut", "error": "error intern: mira els registres",
}


def provider(endpoint):
    """Servei de push, sense el camí, que és l'adreça privada del dispositiu."""
    return ".".join((urlsplit(endpoint).hostname or "?").split(".")[-3:])


def keys_line(config):
    """Què falla de les claus, només pel nom de la variable: mai el valor."""
    if config:
        return "Claus VAPID: correctes"
    missing = [name for name in KEYS if not os.environ.get(name, "").strip()]
    if missing:
        return f"Claus VAPID: FALTEN a l'entorn ({' i '.join(missing)}). No s'envia cap avís"
    return "Claus VAPID: FALTEN unes de vàlides. Les variables hi són, però el contingut no és correcte. No s'envia cap avís"


def scheduler_line(config, age, alive):
    if alive:
        return f"Programador: en marxa, última passada fa {age} s"
    if config is None:
        return "Programador: no s'engega sense claus vàlides"
    last = "no ha fet mai cap passada" if age is None else f"última passada fa {age} s"
    if os.environ.get("DEMA_REMINDERS_SCHEDULER", "1") == "0":
        return f"Programador: APAGAT a la configuració (DEMA_REMINDERS_SCHEDULER=0), {last}"
    return f"Programador: ATURAT, {last}. Mira si l'aplicació funciona i els seus registres"


def failure_lines(conn):
    """Causes dels enviaments que no han arribat, del registre, els missatges i les proves."""
    found = conn.execute("""
        SELECT reason, COUNT(*) AS total FROM (
            SELECT reason FROM reminder_deliveries WHERE state IN ('failed', 'retry')
            UNION ALL SELECT reason FROM reminder_messages WHERE state IN ('failed', 'retry')
            UNION ALL SELECT test_reason FROM reminder_subscriptions WHERE test_state = 'failed'
        ) WHERE reason IS NOT NULL AND reason != 'not_needed' GROUP BY reason ORDER BY total DESC, reason
    """).fetchall()
    return [f"  {row['reason']} ({row['total']}): {CAUSES.get(row['reason'], 'el servei de push no ha acceptat l’avís')}"
            for row in found]


def report(path, config, now):
    """(línies, servidor a punt). Els errors d'enviaments passats s'expliquen, però no canvien el resultat."""
    lines, good = [keys_line(config)], config is not None
    if not Path(path).is_file():
        return lines + ["Base de dades: no existeix en aquest camí"], False
    conn = sqlite3.connect(f"{Path(path).resolve().as_uri()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        beat = conn.execute("SELECT ticked_at FROM reminder_heartbeat WHERE id = 1").fetchone()
        age = None if beat is None else int(now - beat[0])
        alive = age is not None and abs(age) < ALIVE_SECONDS  # també si el rellotge ha anat enrere
        good = good and alive
        lines.append(scheduler_line(config, age, alive))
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
        failures = failure_lines(conn)
        if failures:
            lines += ["Per què han fallat:", *failures]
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
