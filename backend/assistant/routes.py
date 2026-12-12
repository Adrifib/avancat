"""API de l'assistent de veu. No desa res del registre: la persona el confirma i usa PUT /daily. Cap servei extern."""

import os
import threading
from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from backend.core import catalog, db, require_health, require_user

from . import limits, rules, transcribe


router = APIRouter(prefix="/assistant")
HealthUser = Annotated[dict, Depends(require_health)]
transaction = contextmanager(db)

MAX_BYTES = 3 * 1024 * 1024
MAX_WAITING = int(os.environ.get("DEMA_VOICE_MAX_WAITING", "3"))
_slots = threading.BoundedSemaphore(int(os.environ.get("DEMA_VOICE_CONCURRENCY", "1")))
_waiting = 0
_waiting_lock = threading.Lock()


def schema(conn):
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS assistant_usage (at TEXT NOT NULL, user_id TEXT NOT NULL, ip TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS assistant_usage_idx ON assistant_usage(at);
    """)


@router.get("")
def status(user: HealthUser):
    return {"transcription": transcribe.available(), "max_seconds": transcribe.max_seconds()}


# La transacció de `db` bloqueja les escriptures; per això la veu obre transaccions curtes i no
# en manté cap mentre transcriu.
def authenticate(request):
    with transaction(request) as conn:
        return require_health(require_user(request, conn))


def reserve(request, user_id):
    with transaction(request) as conn:
        return limits.reserve(conn, user_id, limits.client_ip_hash(request))


async def read_audio(request):
    too_big = HTTPException(413, "La gravació és massa gran.")
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_BYTES:
        raise too_big
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_BYTES:
            raise too_big
    if not data:
        raise HTTPException(422, "No s’ha rebut cap gravació.")
    return bytes(data)


def listen(data):
    """Decodifica i transcriu amb un nombre limitat de feines alhora i una cua curta."""
    global _waiting
    busy = HTTPException(503, "Ara mateix hi ha massa gent parlant. Torna-ho a provar d’aquí a un moment.")
    with _waiting_lock:
        if _waiting >= MAX_WAITING:
            raise busy
        _waiting += 1
    try:
        if not _slots.acquire(timeout=60):
            raise busy
    finally:
        with _waiting_lock:
            _waiting -= 1
    try:
        return transcribe.transcribe(transcribe.decode(data))
    except transcribe.AudioTooLong:
        raise HTTPException(413, f"La gravació no pot passar de {transcribe.max_seconds()} segons.") from None
    except transcribe.AudioError:
        raise HTTPException(422, "No s’ha pogut llegir la gravació. Torna-ho a provar.") from None
    finally:
        _slots.release()


@router.post("/voice")
async def voice(request: Request):
    user = await run_in_threadpool(authenticate, request)
    if not request.headers.get("content-type", "").startswith("audio/"):
        raise HTTPException(422, "Cal enviar una gravació d’àudio.")
    if not transcribe.available():
        raise HTTPException(503, "L’assistent de veu no està disponible en aquest servidor.")
    if not await run_in_threadpool(reserve, request, user["id"]):
        raise HTTPException(429, "Has fet servir molt la veu. Torna-ho a provar més tard o fes el registre a mà.")
    data = await read_audio(request)
    text = await run_in_threadpool(listen, data)
    if not text:
        raise HTTPException(422, "No t’he sentit bé. Torna-ho a provar, a prop del micròfon.")
    result = rules.extract(text)
    disease = user["profile"].get("disease")
    if disease and disease != "ms":
        allowed = {item["id"] for item in catalog.catalog_for(disease)}
        result["values"] = {key: value for key, value in result["values"].items() if key in allowed}
        result["mentioned"] = [key for key in result["mentioned"] if key in allowed]
    return {"transcript": text, **result}
