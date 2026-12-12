"""Dibuixa un informe (instantània JSON de builder.py) com a PDF amb format d'informe mèdic."""
from datetime import date, datetime

from backend.core import catalog

from .builder import date_label, items_for, scale_value, snapshot_view
from .pdf import INK, MARGIN, MUTED, Document

DISCLAIMER = ("Informe generat automàticament per l’app «Demà, millor» a partir de les dades que el pacient ha "
              "registrat. No és un diagnòstic ni substitueix la valoració clínica.")
SCALE = "Escala dels símptomes: 0 cap · 1 lleu · 2 moderat · 3 intens. Benestar (son, activitat, ànim): 0 molt baix · 3 molt bo."


def _long(value):
    months = ["gener", "febrer", "març", "abril", "maig", "juny", "juliol", "agost", "setembre", "octubre",
              "novembre", "desembre"]
    day = date.fromisoformat(value)
    return f"{day.day} de {months[day.month - 1]} de {day.year}"


def _number(value):
    return "–" if value is None else f"{value:.1f}".replace(".", ",")


def render(report):
    data = snapshot_view(report["data"])
    generated = datetime.fromisoformat(report["created_at"]).strftime("%d/%m/%Y %H:%M")

    def header(doc):
        doc.rect(0, doc.height - 6, doc.width, 6, INK)
        doc.text(MARGIN, doc.height - 34, "Demà, millor", 11, bold=True)
        doc.text(MARGIN + 82, doc.height - 34, "· " + data.get("disease_label", "Esclerosi múltiple"), 9, rgb=MUTED)
        right = f"Ref. {report['id'][:8].upper()}"
        doc.text(doc.width - MARGIN - 60, doc.height - 34, right, 8, rgb=MUTED)
        doc.line(MARGIN, doc.height - 44, doc.width - MARGIN, doc.height - 44)
        doc.y = doc.height - 60

    def footer(doc, number, total):
        doc.line(MARGIN, 42, doc.width - MARGIN, 42)
        doc.text(MARGIN, 30, f"Generat el {generated} · Dades declarades pel pacient · Ús clínic confidencial", 7.5, rgb=MUTED)
        doc.text(doc.width - MARGIN - 50, 30, f"Pàgina {number} de {total}", 7.5, rgb=MUTED)

    doc = Document(f"{data['title']} · {data['username']}", header, footer)
    doc.paragraph(data["title"].upper(), 16, bold=True)
    doc.space(4)
    period = data["period"]
    doc.fields([
        ("Pacient (usuari)", data["username"]),
        ("Període", f"Del {_long(period['start'])} al {_long(period['end'])}"),
        ("Tipus de document", "Informe de continuïtat setmanal" if data["kind"] == "weekly" else data["title"]),
        ("Data d’emissió", generated),
    ])
    doc.space(6)
    doc.paragraph(DISCLAIMER, 8.5, rgb=MUTED)

    if data["kind"] == "weekly":
        _weekly(doc, data)
    else:
        _crisis(doc, data)

    doc.heading("Notes", 11)
    doc.paragraph(SCALE, 8.5, rgb=MUTED)
    doc.paragraph("La identitat privada del pacient (nom, DNI/NIE, correu) no s’inclou en aquest document.", 8.5, rgb=MUTED)
    return doc.render()


def _weekly(doc, data):
    doc.heading("1. Resum de la setmana")
    for line in data["summary"]:
        doc.paragraph(f"•  {line}", 10, indent=4)

    doc.heading("2. Valors dels símptomes per dia")
    if data["rows"]:
        headers = ["Símptoma"] + [date_label(day) for day in data["dates"]] + ["Mitjana", "Ant.", "Evolució"]
        rows = [[row["label"]] + [scale_value(row["id"], value) for value in row["values"]]
                + [_number(row["mean"]), _number(row["previous_mean"]), row["trend"]] for row in data["rows"]]
        doc.table(headers, rows, [3.6] + [1] * 7 + [1.3, 1.1, 1.9])
    else:
        doc.paragraph("No hi ha registres del diari aquesta setmana.", 10)

    doc.heading("3. Episodis d’empitjorament")
    if not data["episodes"]:
        doc.paragraph("Cap episodi registrat aquesta setmana.", 10)
    for episode in data["episodes"]:
        _episode(doc, episode, catalog.disease_of(data))

    doc.heading("4. Factors de context")
    if data["context"]:
        for label, days in data["context"].items():
            doc.paragraph(f"•  {label}: " + ", ".join(date_label(day) for day in days), 10, indent=4)
    else:
        doc.paragraph("Sense febre, calor extrema ni canvis de medicació declarats.", 10)


def _episode(doc, episode, disease):
    doc.need(60)
    doc.space(4)
    title = f"{episode['start']}" + (f" – {episode['end']}" if episode["end"] else " (en curs)")
    if episode["type"]:
        title += f" · {episode['type']}"
    doc.paragraph(title, 10, bold=True)
    pairs = [("Intensitat / impacte", f"{episode['intensity']}/3 · {episode['impact']}/3")]
    if episode["type_source"]:
        pairs.append(("Origen del tipus", episode["type_source"]))
    if episode["signs"]:
        pairs.append(("Signes declarats", ", ".join(episode["signs"])))
    # Les instantànies antigues poden contenir tant codis com etiquetes.
    labels = {item["id"]: item["label"] for item in items_for(disease)}
    symptoms = [labels.get(value, value) for value in episode["symptoms"]
                if value in labels or value in labels.values()]
    if symptoms:
        pairs.append(("Símptomes", ", ".join(symptoms)))
    pairs.append(("Febre o infecció", {True: "Sí", False: "No", None: "No consta"}[episode["infection"]]))
    # El text lliure també pot contenir identificadors privats en instantànies antigues.
    doc.fields(pairs, label_width=130)


def _crisis(doc, data):
    episode = data["episode"]
    doc.heading("1. Episodi declarat")
    _episode(doc, episode, catalog.disease_of(data))

    doc.heading("2. Evolució: 10 dies abans i primers dies de l’episodi")
    if data["rows"]:
        headers = ["Símptoma"] + [("*" if day == data.get("crisis_day") else "") + date_label(day)[3:] for day in data["dates"]] + ["7 d", "Basal"]
        rows = [[row["label"]] + [scale_value(row["id"], value) for value in row["values"]]
                + [_number(row["recent_mean"]), _number(row["baseline_mean"])] for row in data["rows"]]
        doc.table(headers, rows, [3.4] + [0.85] * 14 + [1, 1.1], size=7.5)
        doc.paragraph("*: dia d’inici de l’episodi. «7 d»: mitjana dels 7 dies previs a l’inici. «Basal»: mitjana de les 4 setmanes anteriors.",
                      8, rgb=MUTED)
    else:
        doc.paragraph("No hi ha registres del diari els dies previs.", 10)

    doc.heading("3. Consideracions per a la valoració")
    for line in data["considerations"]:
        doc.paragraph(f"•  {line}", 10, indent=4)
    doc.paragraph("Si els signes són nous o greus, el pacient ha de contactar amb el seu equip o trucar al 112.", 9, rgb=MUTED)
