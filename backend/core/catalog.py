SYMPTOM = "symptom"
WELLBEING = "wellbeing"
CONTEXT = "context"

SEVERITY = ("Cap", "Lleu", "Moderat", "Intens")
QUALITY = ("Molt baixa", "Baixa", "Bona", "Molt bona")
ACTIVITY = ("Cap", "Poca", "Moderada", "Molta")
THERMAL = ("Cap", "Lleu", "Moderada", "Alta")
BINARY = ("No", "Sí", "No aplicable", "No aplicable")


def item(id_, label, category, options, kind="ordinal"):
    return {"id": id_, "label": label, "category": category, "kind": kind, "options": options}


CATALOG = (
    item("fatigue", "Fatiga", SYMPTOM, SEVERITY),
    item("pain", "Dolor", SYMPTOM, SEVERITY),
    item("sleep_quality", "Qualitat del son", WELLBEING, QUALITY),
    item("activity", "Activitat", WELLBEING, ACTIVITY),
    item("stress", "Estrès", WELLBEING, SEVERITY),
    item("mood", "Estat d’ànim", WELLBEING, QUALITY),
    item("concentration", "Dificultat per concentrar-se", SYMPTOM, SEVERITY),
    item("weakness", "Debilitat", SYMPTOM, SEVERITY),
    item("sensory", "Alteracions sensitives", SYMPTOM, SEVERITY),
    item("vision", "Problemes de visió", SYMPTOM, SEVERITY),
    item("mobility", "Dificultat de mobilitat", SYMPTOM, SEVERITY),
    item("spasticity", "Espasticitat", SYMPTOM, SEVERITY),
    item("urinary", "Símptomes urinaris", SYMPTOM, SEVERITY),
    item("infection", "Febre o infecció", CONTEXT, BINARY, "ternary"),
    item("thermal_exposure", "Exposició a temperatures extremes", CONTEXT, THERMAL),
    item("medication_change", "Canvi de medicació", CONTEXT, BINARY, "ternary"),
)

CATALOG_IDS = {entry["id"] for entry in CATALOG}
FAVORITE_IDS = {entry["id"] for entry in CATALOG if entry["category"] == SYMPTOM} - {"fatigue"}
COMPLETENESS_IDS = {entry["id"] for entry in CATALOG if entry["category"] in {SYMPTOM, WELLBEING}}
TERNARY_IDS = {entry["id"] for entry in CATALOG if entry["kind"] == "ternary"}
