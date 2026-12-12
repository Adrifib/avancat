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


DEFAULT_DISEASE = "ms"
DISEASES = {
    "ms": "Esclerosi múltiple",
    "alzheimer": "Malaltia d’Alzheimer",
    "parkinson": "Malaltia de Parkinson",
    "als": "Esclerosi lateral amiotròfica (ELA)",
    "huntington": "Malaltia de Huntington",
    "duchenne": "Distròfia muscular de Duchenne",
    "mg": "Miastènia gravis",
    "sma": "Atròfia muscular espinal (AME)",
}


def symptom(id_, label):
    return item(id_, label, SYMPTOM, SEVERITY)


# Un mateix id té sempre la mateixa definició, sigui quina sigui la patologia.
ITEMS = {entry["id"]: entry for entry in (
    symptom("fatigue", "Fatiga"),
    symptom("pain", "Dolor"),
    item("sleep_quality", "Qualitat del son", WELLBEING, QUALITY),
    item("activity", "Activitat", WELLBEING, ACTIVITY),
    item("stress", "Estrès", WELLBEING, SEVERITY),
    item("mood", "Estat d’ànim", WELLBEING, QUALITY),
    symptom("concentration", "Dificultat per concentrar-se"),
    symptom("weakness", "Debilitat"),
    symptom("sensory", "Alteracions sensitives"),
    symptom("vision", "Problemes de visió"),
    symptom("mobility", "Dificultat de mobilitat"),
    symptom("spasticity", "Espasticitat"),
    symptom("urinary", "Símptomes urinaris"),
    symptom("memory", "Problemes de memòria"),
    symptom("orientation", "Desorientació"),
    symptom("autonomy", "Dificultat amb les tasques quotidianes"),
    symptom("word_finding", "Dificultat per trobar les paraules"),
    symptom("behaviour", "Irritabilitat o canvis de conducta"),
    symptom("slowness", "Lentitud de moviments"),
    symptom("rigidity", "Rigidesa"),
    symptom("tremor", "Tremolor"),
    symptom("off_periods", "Fluctuacions (períodes OFF)"),
    symptom("dyskinesia", "Moviments involuntaris"),
    symptom("chorea", "Moviments involuntaris (corea)"),
    symptom("unsteadiness", "Problemes d’equilibri"),
    symptom("speaking", "Dificultat per parlar"),
    symptom("swallowing", "Dificultat per empassar"),
    symptom("breathing", "Dificultat per respirar"),
    symptom("cramps", "Rampes o contraccions musculars"),
    symptom("cough", "Dificultat per tossir"),
    symptom("hand_use", "Dificultat per fer servir les mans"),
    symptom("ptosis", "Parpelles caigudes"),
    symptom("diplopia", "Visió doble"),
    symptom("fatigability", "Pèrdua de força amb l’esforç"),
    symptom("chewing", "Dificultat per mastegar"),
    item("infection", "Febre o infecció", CONTEXT, BINARY, "ternary"),
    item("thermal_exposure", "Exposició a temperatures extremes", CONTEXT, THERMAL),
    item("medication_change", "Canvi de medicació", CONTEXT, BINARY, "ternary"),
)}

# Dominis de docs/patologies-evidencia.md. Són preguntes pròpies, no ítems de cap escala clínica.
# Comuns a totes les patologies: els informes i la previsió hi compten sempre.
COMMON_START = ("fatigue", "pain", "sleep_quality", "activity", "stress", "mood")
COMMON_END = ("infection", "thermal_exposure", "medication_change")
DISEASE_SYMPTOMS = {
    "ms": ("concentration", "weakness", "sensory", "vision", "mobility", "spasticity", "urinary"),
    "alzheimer": ("memory", "orientation", "autonomy", "word_finding", "concentration", "behaviour"),
    "parkinson": ("slowness", "rigidity", "tremor", "off_periods", "dyskinesia", "unsteadiness", "mobility",
                  "speaking"),
    "als": ("speaking", "swallowing", "breathing", "weakness", "hand_use", "mobility", "autonomy", "cramps"),
    "huntington": ("chorea", "unsteadiness", "behaviour", "concentration", "autonomy", "speaking", "swallowing"),
    "duchenne": ("weakness", "mobility", "hand_use", "breathing", "cough", "cramps"),
    "mg": ("ptosis", "diplopia", "fatigability", "weakness", "chewing", "speaking", "swallowing", "breathing"),
    "sma": ("weakness", "mobility", "hand_use", "autonomy", "breathing", "swallowing", "cough", "speaking"),
}
CATALOGS = {
    disease: tuple(ITEMS[id_] for id_ in COMMON_START + symptoms + COMMON_END)
    for disease, symptoms in DISEASE_SYMPTOMS.items()
}

# Signes que es poden marcar en un episodi. A l'EM indiquen un possible brot i alimenten l'informe de crisi.
# A la resta són canvis observats: no signifiquen cap brot ni cap progressió de la malaltia.
SIGNS = {
    "vision_loss": "Pèrdua de visió o visió borrosa",
    "double_vision": "Visió doble",
    "hearing_loss": "Pèrdua d’audició",
    "speech": "Dificultat per parlar o empassar",
    "balance": "Vertigen o pèrdua d’equilibri",
    "numbness": "Formigueig o pèrdua de sensibilitat",
    "limb_weakness": "Pèrdua de força en braços o cames",
    "facial": "Debilitat o dolor a la cara",
    "bladder": "Pèrdua de control de la bufeta o l’intestí",
    "cognitive": "Confusió o problemes de memòria",
    "sudden_confusion": "Confusió sobtada",
    "got_lost": "Perdre’s en un lloc conegut",
    "behaviour_change": "Canvi sobtat de conducta o agitació",
    "hallucinations": "Veure o sentir coses que no hi són",
    "low_intake": "Menjar o beure molt menys",
    "fall": "Caiguda",
    "off_episode": "Període OFF (els símptomes tornen o empitjoren)",
    "freezing": "Bloqueig en caminar",
    "involuntary_movements": "Moviments involuntaris més intensos",
    "choking": "Ennuegament",
    "breathless": "Falta d’aire",
    "weak_cough": "Tos més feble",
    "unclear_speech": "Parla menys clara",
    "palpitations": "Palpitacions o dolor al pit",
    "mobility_change": "Canvi en la mobilitat habitual",
    "droopy_eyelid": "Parpella més caiguda",
    "head_drop": "Dificultat per aguantar el cap",
    "other": "Altres signes nous",
}
DISEASE_SIGNS = {
    "ms": ("vision_loss", "double_vision", "hearing_loss", "speech", "balance", "numbness", "limb_weakness", "facial",
           "bladder", "cognitive", "other"),
    "alzheimer": ("sudden_confusion", "got_lost", "behaviour_change", "hallucinations", "low_intake", "fall", "other"),
    "parkinson": ("off_episode", "freezing", "involuntary_movements", "fall", "choking", "hallucinations", "other"),
    "als": ("breathless", "choking", "weak_cough", "unclear_speech", "limb_weakness", "fall", "other"),
    "huntington": ("involuntary_movements", "fall", "behaviour_change", "choking", "sudden_confusion", "other"),
    "duchenne": ("mobility_change", "limb_weakness", "breathless", "weak_cough", "palpitations", "fall", "other"),
    "mg": ("droopy_eyelid", "double_vision", "breathless", "choking", "unclear_speech", "head_drop", "limb_weakness",
           "other"),
    "sma": ("breathless", "weak_cough", "choking", "limb_weakness", "head_drop", "fall", "other"),
}


def catalog_for(disease):
    return CATALOGS[disease]


def signs_for(disease):
    return tuple((sign, SIGNS[sign]) for sign in DISEASE_SIGNS[disease])


def ids_for(disease):
    return {entry["id"] for entry in CATALOGS[disease]}


def favorites_for(disease):
    return {entry["id"] for entry in CATALOGS[disease] if entry["category"] == SYMPTOM} - {"fatigue"}


def disease_of(profile):
    """Patologia d'un perfil. Els perfils anteriors a aquest camp són d'esclerosi múltiple."""
    return profile.get("disease") or DEFAULT_DISEASE


# Noms anteriors: catàleg i signes de l'esclerosi múltiple.
CATALOG = CATALOGS[DEFAULT_DISEASE]
CRISIS_SIGNS = signs_for(DEFAULT_DISEASE)

# De totes les patologies. Cada petició es valida després amb la patologia del perfil.
CATALOG_IDS = set(ITEMS)
COMPLETENESS_IDS = {entry["id"] for entry in ITEMS.values() if entry["category"] in {SYMPTOM, WELLBEING}}
TERNARY_IDS = {entry["id"] for entry in ITEMS.values() if entry["kind"] == "ternary"}
CRISIS_SIGN_IDS = tuple(SIGNS)
