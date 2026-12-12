"""Índex descriptiu del diari per a patologies diferents de l'EM."""

from statistics import median, mean

from .features import _ordinal, available_entries, zone

MODEL_PREFIX = "dema-diary:"
MODEL_VERSION = f"{MODEL_PREFIX}1:"
DISCLAIMER = (
    "Índex experimental de canvi respecte al teu patró habitual. "
    "No és una probabilitat ni té validació clínica."
)
RECENT_DAYS = 7
BASELINE_DAYS = 90
MIN_BASELINE_DAYS = 7


def build_index(entries, profile, disease, as_of):
    from backend.core import catalog

    # Durant la integració, un catàleg encara no disponible no pot donar cap índex.
    catalog_for = getattr(catalog, "catalog_for", None)
    try:
        items = catalog_for(disease) if catalog_for else ()
    except KeyError:
        items = ()
    symptoms = {
        item["id"]: item["label"]
        for item in items
        if item["category"] == "symptom" and item["kind"] == "ordinal"
    }
    tz = zone(profile)
    today = as_of.astimezone(tz).date()
    history = [
        ((today - day).days, entry)
        for day, entry in available_entries(entries, as_of, tz).items()
        if (today - day).days <= BASELINE_DAYS and entry.get("disease", disease) == disease
    ]
    recent_days = set()
    features = {}
    factors = []
    missing = []
    for key, label in symptoms.items():
        series = {}
        for age, entry in history:
            values = entry.get("values")
            value = _ordinal(values.get(key)) if isinstance(values, dict) else None
            if value is not None:
                series[age] = value
        recent_days.update(age for age in series if age < RECENT_DAYS)
        reference = [
            series[age] for age, entry in history
            if age >= RECENT_DAYS and age in series and entry.get("worsening") is not True
        ]
        recent = [series[age] for age in range(3) if age in series]
        previous = [series[age] for age in range(3, RECENT_DAYS) if age in series]
        if len(reference) < MIN_BASELINE_DAYS or 0 not in series or len(recent) < 2 or len(previous) < 2:
            missing.append(key)
            continue
        baseline = median(reference)
        current = mean(recent)
        persistence = mean(max(value - baseline, 0) for value in recent) / 3
        trend = max(current - mean(previous), 0) / 3
        points = round(100 * (2 * persistence + trend) / 3, 2)
        features[key] = {"baseline": baseline, "persistence": round(persistence, 4), "trend": round(trend, 4)}
        if points > 0:
            factors.append({"id": key, "label": label, "contribution": points})

    factors.sort(key=lambda factor: (-factor["contribution"], factor["id"]))
    score = round(factors[0]["contribution"]) if factors else 0
    return {
        "features": features,
        "score": score if features else None,
        "coverage": round(len(recent_days) / RECENT_DAYS, 2),
        "factors": factors[:3],
        "missing_inputs": missing,
    }
