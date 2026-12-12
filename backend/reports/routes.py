"""API d'informes. El pacient veu i descarrega els seus; un professional, només si la relació és activa, el
pacient manté el permís de salut i ha autoritzat «Informes». Cada lectura del professional queda marcada."""
import json
import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import JSONResponse

from backend.core import db, require_health
from backend.community.pro import Verified

from . import store
from .render import render

router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(db)]
HealthUser = Annotated[dict, Depends(require_health)]


def _pdf(report):
    data = report["data"]
    kind = "setmanal"
    if report["kind"] == "crisis":
        kind = "brot" if data.get("disease", "ms") == "ms" else "episodi"
    name = f"informe-{kind}-{data['period']['end']}.pdf"
    return Response(render(report), media_type="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="{name}"'})


def shared_with(conn, patient_id):
    rows = conn.execute("""
        SELECT p.username, c.permissions FROM care_relations c JOIN public_profiles p ON p.user_id = c.professional_id
        WHERE c.patient_id = ? AND c.status = 'active' ORDER BY p.username
    """, (patient_id,)).fetchall()
    return [row[0] for row in rows if json.loads(row[1]).get("reports")]


@router.get("/reports")
def list_reports(user: HealthUser, conn: Db):
    store.ensure(conn, user["id"])
    return {"reports": store.listing(conn, user["id"]), "shared_with": shared_with(conn, user["id"])}


@router.get("/reports/{report_id}/pdf")
def report_pdf(report_id: str, user: HealthUser, conn: Db):
    report = store.get(conn, user["id"], report_id)
    if report is None:
        raise HTTPException(404, "No s’ha trobat l’informe.")
    return _pdf(report)


def sharing(conn, relation_row):
    """(compartit, motiu) per a un professional i la seva relació."""
    if relation_row["status"] != "active":
        return False, "relation_inactive"
    if not json.loads(relation_row["permissions"]).get("reports"):
        return False, "reports_not_shared"
    consents = conn.execute("SELECT consents FROM users WHERE id = ?", (relation_row["patient_id"],)).fetchone()
    if not consents or not json.loads(consents[0]).get("health"):
        return False, "health_consent_revoked"
    return True, None


MESSAGES = {
    "relation_inactive": "La relació no està activa.",
    "reports_not_shared": "El pacient no ha autoritzat compartir els informes.",
    "health_consent_revoked": "El pacient ha retirat el permís de dades de salut.",
}


def _relation(conn, relation_id, professional_id):
    """(fila, codi d'error o None). 404 si la relació no és d'aquest professional."""
    row = conn.execute("SELECT * FROM care_relations WHERE id = ?", (relation_id,)).fetchone()
    if row is None or row["professional_id"] != professional_id:
        raise HTTPException(404, "No s’ha trobat el pacient.")
    ok, code = sharing(conn, row)
    return row, None if ok else code


def denied(code):
    return JSONResponse({"detail": MESSAGES[code], "code": code}, status_code=403)


@router.get("/pro/patients/{relation_id}/reports")
def pro_reports(relation_id: str, user: Verified, conn: Db):
    row, code = _relation(conn, relation_id, user["id"])
    if code:
        return denied(code)
    store.ensure(conn, row["patient_id"])
    reports = store.listing(conn, row["patient_id"], user["id"])
    return {"reports": reports, "unread": sum(1 for item in reports if item["read_at"] is None)}


@router.get("/pro/patients/{relation_id}/reports/{report_id}/pdf")
def pro_report_pdf(relation_id: str, report_id: str, user: Verified, conn: Db):
    row, code = _relation(conn, relation_id, user["id"])
    if code:
        return denied(code)
    report = store.get(conn, row["patient_id"], report_id)
    if report is None:
        raise HTTPException(404, "No s’ha trobat l’informe.")
    store.mark_read(conn, report_id, user["id"])
    return _pdf(report)


@router.post("/pro/patients/{relation_id}/reports/{report_id}/read", status_code=204)
def pro_report_read(relation_id: str, report_id: str, user: Verified, conn: Db):
    row, code = _relation(conn, relation_id, user["id"])
    if code:
        return denied(code)
    if store.get(conn, row["patient_id"], report_id) is None:
        raise HTTPException(404, "No s’ha trobat l’informe.")
    store.mark_read(conn, report_id, user["id"])
    return Response(status_code=204)
