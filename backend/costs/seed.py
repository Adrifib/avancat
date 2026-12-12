"""Escenari econòmic fictici per a comptes demo.

* 3 despeses pagades = 50.000 cèntims (500 EUR), totes vinculades a esperes:
  - fisioteràpia 30.000 (fa 40 dies) -> ajudes A i B
  - transport     8.000 (fa 28 dies) -> ajuda A
  - adaptació    12.000 (fa 12 dies) -> ajudes A i B
* 1 despesa prevista 25.000 (d'aquí 20 dies), exclosa dels totals.
* Ajuda A (discapacitat) pendent des de fa 200 dies (valorada fa 60): supera la
  referència de 6 mesos. A Catalunya l'espera mitjana és de 495 dies (2026).
* Ajuda B (dependència) pendent des de fa 120 dies -> se solapa amb A i supera
  el termini legal de 3 mesos.
* Ajuda C (prestació de transport) aprovada fa 70 dies i cobrada fa 45 dies
  sense despesa assignada (15.000 cèntims, es mostra a part).

* Càrrega fora de la butxaca: hores de cura de la parella i la mare durant les
  darreres setmanes i dos ingressos perduts (baixa per brot i reducció de jornada
  de la parella). No canvien el cost en espera (500 €), però sí la càrrega total.

Sense cobraments vinculats a despeses: net = espera bruta = 50.000. Un cobrament
de 10.000 a la despesa de 30.000 deixa el saldo actual en 40.000.
No fa commit: s'executa dins la transacció de l'alta demo.
"""

from __future__ import annotations

import sqlite3
from datetime import date, timedelta

from . import model


def _demo_pdf(lines: list[str]) -> bytes:
    """PDF mínim d'una pàgina amb text (documents d'exemple de la demo, clarament ficticis)."""
    def esc(text: str) -> str:
        return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    body = "BT /F1 13 Tf 60 780 Td 18 TL " + " ".join(f"({esc(line)}) Tj T*" for line in lines) + " ET"
    stream = body.encode("cp1252")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> "
        b"/Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, obj in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    out += b"".join(f"{offset:010d} 00000 n \n".encode() for offset in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return bytes(out)


def seed_demo(conn: sqlite3.Connection, user_id: str, today: date) -> None:
    today = model.user_today({"today": today})  # accepta date, datetime o 'YYYY-MM-DD'
    already = conn.execute("SELECT 1 FROM cost_expenses WHERE user_id = ? LIMIT 1", (user_id,)).fetchone()
    if already is not None:
        return  # idempotent: mai duplica ni elimina dades

    stamp = model.now_utc()

    def day(offset: int) -> str:
        return (today + timedelta(days=offset)).isoformat()

    def aid(kind: str, applied: int, status: str, resolved: int | None, expected: int | None, text: str,
            assessed: int | None = None, outcome: str = "") -> str:
        item_id = model.new_id()
        conn.execute(
            "INSERT INTO cost_aids (id, user_id, type, applied_on, status, resolved_on, expected_cents, "
            "description, assessed_on, outcome, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (item_id, user_id, kind, day(applied), status, None if resolved is None else day(resolved),
             expected, text, None if assessed is None else day(assessed), outcome, stamp, stamp))
        return item_id

    def expense(offset: int, category: str, amount: int, status: str, title: str, aids: list[str],
                text: str = "") -> str:
        item_id = model.new_id()
        conn.execute(
            "INSERT INTO cost_expenses (id, user_id, date, category, amount_cents, title, description, status, "
            "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (item_id, user_id, day(offset), category, amount, title, text, status, stamp, stamp))
        conn.executemany("INSERT INTO cost_expense_aids (user_id, expense_id, aid_id) VALUES (?, ?, ?)",
                         [(user_id, item_id, aid_id) for aid_id in sorted(aids)])
        return item_id

    disability = aid("disability", -200, "pending", None, None,
                     "Reconeixement del grau de discapacitat (fictici)", assessed=-60)
    dependence = aid("dependence", -120, "pending", None, None,
                     "Valoració de dependència (fictícia)")
    transport_aid = aid("benefit", -120, "approved", -70, 15_000,
                        "Ajut municipal de transport adaptat (fictici)", outcome="Concedit")

    physio = expense(-40, "therapy", 30_000, "paid", "Fisioteràpia neurològica", [disability, dependence],
                     "Bloc de 10 sessions al centre de rehabilitació (fictici)")
    invoice = _demo_pdf([
        "FACTURA (DOCUMENT FICTICI DE DEMOSTRACIO)", "", "Centre de rehabilitacio neurologica",
        f"Data: {day(-40)}", "", "10 sessions de fisioterapia neurologica .... 300,00 EUR",
        "", "TOTAL .... 300,00 EUR"])
    conn.execute(
        "INSERT INTO cost_receipts (user_id, expense_id, mime, data, size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (user_id, physio, "application/pdf", sqlite3.Binary(invoice), len(invoice), stamp))
    expense(-28, "transport", 8_000, "paid", "Taxis a l’hospital de dia", [disability],
            "Quatre trajectes d’anada i tornada durant el brot")
    expense(-12, "adaptation", 12_000, "paid", "Barres i seient de dutxa", [disability, dependence],
            "Instal·lació inclosa")
    expense(20, "care", 25_000, "planned", "Assistència a domicili", [disability],
            "Pressupost per a 10 hores al mes")

    # Hores de cura no remunerada (minuts) i ingressos perduts, dins de les esperes.
    care = [(-38, 120, "Parella", "accompany", "Acompanyament a fisioteràpia"),
            (-33, 180, "Mare", "home", "Compra i neteja durant el brot"),
            (-30, 150, "Parella", "personal", "Ajuda per dutxar-se i vestir-se"),
            (-28, 240, "Parella", "accompany", "Hospital de dia"),
            (-21, 90, "Parella", "admin", "Paperassa de la sol·licitud de dependència"),
            (-14, 120, "Mare", "home", "Àpats de la setmana"),
            (-7, 60, "Parella", "supervision", "Nit amb fatiga forta"),
            (-3, 90, "Parella", "accompany", "Visita de neurologia")]
    conn.executemany(
        "INSERT INTO cost_care_logs (id, user_id, date, minutes, carer, task, description, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [(model.new_id(), user_id, day(offset), minutes, carer, task, text, stamp, stamp)
         for offset, minutes, carer, task, text in care])
    sick_leave = model.new_id()
    conn.executemany(
        "INSERT INTO cost_income_losses (id, user_id, date, amount_cents, reason, person, description, created_at, "
        "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [(sick_leave, user_id, day(-25), 38_000, "sick_leave", "patient",
          "Baixa de 15 dies per brot: els 3 primers dies sense cobrar i després el 60 % (fictici)", stamp, stamp),
         (model.new_id(), user_id, day(-15), 22_000, "reduced_hours", "carer",
          "La parella redueix la jornada per acompanyar (fictici)", stamp, stamp)])

    conn.execute(
        "INSERT INTO cost_payments (id, user_id, date, amount_cents, expense_id, aid_id, created_at, "
        "updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
        (model.new_id(), user_id, day(-45), 15_000, transport_aid, stamp, stamp))
    proof = _demo_pdf([
        "NOMINA DEL MES (DOCUMENT FICTICI DE DEMOSTRACIO)", "", f"Periode amb baixa per incapacitat temporal: {day(-40)} a {day(-25)}",
        "", "Salari habitual del periode .... 1.000,00 EUR", "Prestacio i complement cobrats .... 620,00 EUR",
        "", "Diferencia (ingres perdut) .... 380,00 EUR"])
    conn.execute(
        "INSERT INTO cost_income_docs (user_id, income_id, mime, data, size, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (user_id, sick_leave, "application/pdf", sqlite3.Binary(proof), len(proof), stamp))
