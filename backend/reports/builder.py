"""Contingut dels informes (setmanal de continuïtat i de crisi) a partir del diari i els episodis del pacient.

El resultat és un diccionari JSON que es desa com a instantània; el PDF es dibuixa a partir d'aquí.
Tot són dades declarades pel pacient. L'informe no fa cap diagnòstic.
"""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from backend.core import catalog


# Marca dels informes d'una persona que encara no ha triat malaltia. Una instantània sense el camp ``disease`` és
# d'abans de l'ampliació i continua sent d'EM: per això cal un valor propi i no n'hi ha prou amb ometre'l.
UNDECLARED = "undeclared"


def profile_disease(profile):
    """Malaltia amb què es redacta l'informe. Sense enquesta no se n'afirma cap."""
    if not profile.get("complete") and not profile.get("disease"):
        return UNDECLARED
    return catalog.disease_of(profile)


def disease_label(disease):
    if disease == UNDECLARED:
        return "Malaltia encara no indicada"
    return "Esclerosi múltiple" if disease == "ms" else catalog.DISEASES[disease]


def items_for(disease):
    # Abans de triar, el diari admet el catàleg per defecte: se'n fan servir només els noms dels símptomes.
    return catalog.CATALOG if disease == UNDECLARED else catalog.catalog_for(disease)


def _domains(disease):
    if disease in ("ms", UNDECLARED):
        items, signs = catalog.CATALOG, catalog.CRISIS_SIGNS
    else:
        items, signs = catalog.catalog_for(disease), catalog.signs_for(disease)
    labels = {item["id"]: item["label"] for item in items}
    rows = [item["id"] for item in items if item["category"] in {"symptom", "wellbeing"}]
    return rows, labels, dict(signs)


TYPE_LABELS = {"relapse": "Brot", "pseudo": "Pseudobrot", "fatigue": "Fluctuació de fatiga", "other": "Altres"}
NON_MS_TYPES = {"fatigue": "Fluctuació de cansament", "other": "Altres"}
SOURCE_LABELS = {"suspected": "sospita del pacient", "self_reported": "declarat pel pacient",
                 "clinician_reported": "indicat per l’equip sanitari"}
CRISIS_FOCUS = ["fatigue", "vision", "sensory", "weakness", "mobility", "pain", "concentration", "urinary"]
WEEKDAYS = ["Dl", "Dt", "Dc", "Dj", "Dv", "Ds", "Dg"]


def is_crisis(episode):
    return episode.get("reported_type") == "relapse" or bool(episode.get("crisis_signs"))


def _local_date(instant, zone):
    return datetime.fromisoformat(instant).astimezone(zone).date()


def _mean(values):
    present = [value for value in values if value is not None]
    return round(sum(present) / len(present), 2) if present else None


def _trend(current, previous, inverse=False):
    if current is None or previous is None:
        return "sense comparació"
    delta = current - previous
    if abs(delta) < 0.3:
        return "estable"
    worse = delta < 0 if inverse else delta > 0
    return "empitjora" if worse else "millora"


def _episode_view(episode, zone, labels, signs, disease):
    start = datetime.fromisoformat(episode["start_at"]).astimezone(zone)
    end = datetime.fromisoformat(episode["end_at"]).astimezone(zone) if episode.get("end_at") else None
    reported = episode.get("reported_type")
    types = TYPE_LABELS if disease == "ms" else NON_MS_TYPES
    selected = [signs[sign] for sign in episode.get("crisis_signs") or [] if sign in signs]
    return {
        "id": episode["id"],
        "start": start.strftime("%Y-%m-%d %H:%M"),
        "end": end.strftime("%Y-%m-%d %H:%M") if end else None,
        "type": types.get(reported),
        "type_source": SOURCE_LABELS.get(episode.get("type_source")) if episode.get("type_source") else None,
        "signs": selected,
        "symptoms": [labels[symptom] for symptom in episode.get("symptoms") or [] if symptom in labels],
        "intensity": episode.get("intensity"),
        "impact": episode.get("impact"),
        "infection": episode.get("infection"),
        "crisis": (disease in ("ms", UNDECLARED) and reported == "relapse") or bool(selected),
    }


def snapshot_view(data):
    """Adapta instantànies antigues al catàleg actual sense modificar el registre desat."""
    disease = catalog.disease_of(data)
    if disease in ("ms", UNDECLARED):
        return data
    row_ids, labels, signs = _domains(disease)
    sign_labels = {**signs, **{label: label for label in signs.values()}}
    types = {**NON_MS_TYPES, **{label: label for label in NON_MS_TYPES.values()}}
    for label in ("Fatiga extrema", TYPE_LABELS["fatigue"]):
        types[label] = NON_MS_TYPES["fatigue"]

    def episode_view(entry):
        selected = [sign_labels[value] for value in entry["signs"] if value in sign_labels]
        return {**entry, "signs": selected, "type": types.get(entry["type"])}

    # Les frases calculades en versions prèvies poden incloure signes o tipus d'EM.
    excluded = {"brot", "esclerosi múltiple", "uhthoff"}
    excluded.update(label.casefold() for key, label in catalog.CRISIS_SIGNS if key not in signs)
    excluded.update(item["label"].casefold() for item in catalog.CATALOG if item["id"] not in labels)

    def compatible(line):
        text = line.casefold()
        return not any(term in text for term in excluded)

    view = {**data, "disease_label": catalog.DISEASES[disease],
            "rows": [{**row, "label": labels[row["id"]]} for row in data["rows"] if row["id"] in row_ids]}
    if data["kind"] == "weekly":
        view["title"] = "Informe setmanal de continuïtat"
        view["episodes"] = [episode_view(entry) for entry in data["episodes"]]
        view["summary"] = [line for line in data["summary"] if compatible(line)]
    else:
        view["title"] = "Informe d’episodi"
        view["episode"] = episode_view(data["episode"])
        view["considerations"] = [line for line in data["considerations"] if compatible(line)]
    return view


def _by_date(days):
    return {day["date"]: day for day in days}


def _row(item, dates, days):
    values = [(days.get(day.isoformat()) or {}).get("values", {}).get(item) for day in dates]
    return values


def weekly(username, week_start, days, episodes, zone_name, disease="ms"):
    """Informe de continuïtat de la setmana dilluns–diumenge que comença a ``week_start``."""
    row_ids, labels, signs = _domains(disease)
    zone = ZoneInfo(zone_name)
    dates = [week_start + timedelta(days=offset) for offset in range(7)]
    previous = [week_start - timedelta(days=offset) for offset in range(7, 0, -1)]
    by_date = _by_date(days)
    registered = sum(1 for day in dates if day.isoformat() in by_date)

    rows = []
    changes = []
    for item in row_ids:
        values = _row(item, dates, by_date)
        before = _row(item, previous, by_date)
        mean, prev = _mean(values), _mean(before)
        if mean is None and prev is None:
            continue
        inverse = item in ("sleep_quality", "activity", "mood")
        trend = _trend(mean, prev, inverse)
        rows.append({"id": item, "label": labels[item], "values": values, "mean": mean, "previous_mean": prev,
                     "trend": trend, "max": max((v for v in values if v is not None), default=None)})
        if trend == "empitjora":
            changes.append(labels[item])

    week_episodes = [
        _episode_view(episode, zone, labels, signs, disease) for episode in episodes
        if week_start <= _local_date(episode["start_at"], zone) <= dates[-1]
    ]
    week_episodes.sort(key=lambda item: item["start"])
    context = {}
    for item, label in (("infection", "Febre o infecció"), ("thermal_exposure", "Exposició a temperatures extremes"),
                        ("medication_change", "Canvi de medicació")):
        flagged = [day.isoformat() for day in dates if ((by_date.get(day.isoformat()) or {}).get("values", {}).get(item) or 0) >= 1]
        if flagged:
            context[label] = flagged
    crises = [item for item in week_episodes if item["crisis"]]

    summary = [f"Registre del diari: {registered} de 7 dies."]
    fatigue = next((row for row in rows if row["id"] == "fatigue"), None)
    if fatigue and fatigue["mean"] is not None:
        prev = f"; setmana anterior {fatigue['previous_mean']:.1f}".replace(".", ",") if fatigue["previous_mean"] is not None else ""
        summary.append(f"Fatiga mitjana {fatigue['mean']:.1f}/3".replace(".", ",") + f"{prev} ({fatigue['trend']}).")
    summary.append("Empitjoren respecte a la setmana anterior: " + ", ".join(changes) + "." if changes
                   else "Cap símptoma empitjora de manera clara respecte a la setmana anterior.")
    if crises:
        summary.append(f"Episodis amb signes destacats: {len(crises)} (vegeu l’informe corresponent).")
    elif week_episodes:
        summary.append(f"Episodis d’empitjorament registrats: {len(week_episodes)}; cap amb signes destacats.")
    else:
        summary.append("Sense episodis d’empitjorament registrats.")
    if context:
        summary.append("Factors de context: " + "; ".join(f"{label} ({len(days_)} dies)" for label, days_ in context.items()) + ".")

    return {
        "kind": "weekly",
        "title": "Informe setmanal de continuïtat",
        "username": username,
        "disease": disease,
        "disease_label": disease_label(disease),
        "period": {"start": dates[0].isoformat(), "end": dates[-1].isoformat()},
        "dates": [day.isoformat() for day in dates],
        "registered_days": registered,
        "rows": rows,
        "episodes": week_episodes,
        "context": context,
        "summary": summary,
    }


def crisis(username, episode, days, zone_name, disease="ms"):
    """Informe d'una crisi: l'episode marcat com a brot i l'evolució dels 14 dies anteriors."""
    row_ids, labels, signs = _domains(disease)
    zone = ZoneInfo(zone_name)
    view = _episode_view(episode, zone, labels, signs, disease)
    start_day = _local_date(episode["start_at"], zone)
    # 10 dies abans de l'inici i els 4 primers dies de la crisi.
    window = [start_day + timedelta(days=offset) for offset in range(-10, 4)]
    before = [start_day + timedelta(days=offset) for offset in range(-7, 0)]
    baseline_dates = [start_day - timedelta(days=offset) for offset in range(38, 10, -1)]
    by_date = _by_date(days)
    rows = []
    for item in (CRISIS_FOCUS if disease == "ms" else row_ids):
        recent = _row(item, before, by_date)
        base = _row(item, baseline_dates, by_date)
        values = _row(item, window, by_date)
        if all(value is None for value in values) and all(value is None for value in base):
            continue
        rows.append({"id": item, "label": labels[item], "values": values, "recent_mean": _mean(recent),
                     "baseline_mean": _mean(base), "trend": _trend(_mean(recent), _mean(base))})
    infection_days = [day.isoformat() for day in window if day <= start_day
                      if ((by_date.get(day.isoformat()) or {}).get("values", {}).get("infection") or 0) >= 1]
    heat_days = [day.isoformat() for day in window if day <= start_day
                 if ((by_date.get(day.isoformat()) or {}).get("values", {}).get("thermal_exposure") or 0) >= 2]
    considerations = []
    if disease != "ms":
        considerations.append("Canvi declarat respecte de la situació habitual. Cal interpretar-lo amb l’equip assistencial.")
        if view["infection"] or infection_days:
            considerations.append("Febre o infecció declarada a l’episodi o els dies previs.")
    elif view["infection"] or infection_days:
        considerations.append("Febre o infecció declarada a l’episodi o els dies previs: cal descartar un pseudobrot.")
    if disease == "ms" and heat_days:
        considerations.append("Exposició alta a temperatures extremes els dies previs (fenomen d’Uhthoff possible).")
    if not considerations:
        considerations.append("Sense febre, infecció ni calor declarades els dies previs.")
    return {
        "kind": "crisis",
        "title": "Informe de brot" if disease == "ms" else "Informe d’episodi",
        "username": username,
        "disease": disease,
        "disease_label": disease_label(disease),
        "period": {"start": window[0].isoformat(), "end": window[-1].isoformat()},
        "crisis_day": start_day.isoformat(),
        "episode": view,
        "dates": [day.isoformat() for day in window],
        "rows": rows,
        "considerations": considerations,
    }


def scale_value(item, value):
    if value is None:
        return "–"
    return str(value)


def date_label(value):
    day = date.fromisoformat(value)
    return f"{WEEKDAYS[day.weekday()]} {day.day}"
