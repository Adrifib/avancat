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


# Signes d'una possible crisi (brot) que el pacient pot marcar en un episodi. Alimenten l'informe de crisi
# i fan que l'episodi compti per suggerir «empitjorament» a les finestres de predicció que el cobreixen.
CRISIS_SIGNS = (
    ("vision_loss", "Pèrdua de visió o visió borrosa"),
    ("double_vision", "Visió doble"),
    ("hearing_loss", "Pèrdua d’audició"),
    ("speech", "Dificultat per parlar o empassar"),
    ("balance", "Vertigen o pèrdua d’equilibri"),
    ("numbness", "Formigueig o pèrdua de sensibilitat"),
    ("limb_weakness", "Pèrdua de força en braços o cames"),
    ("facial", "Debilitat o dolor a la cara"),
    ("bladder", "Pèrdua de control de la bufeta o l’intestí"),
    ("cognitive", "Confusió o problemes de memòria"),
    ("other", "Altres signes nous"),
)
CRISIS_SIGN_IDS = tuple(sign for sign, _ in CRISIS_SIGNS)
