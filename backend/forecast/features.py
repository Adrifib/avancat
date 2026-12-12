"""Características del modelo construidas solo con datos disponibles en el instante de emisión.

Una entrada de diario está disponible en ``as_of`` si su fecha local no es posterior a la
fecha local de ``as_of`` y tanto ``created_at`` como ``updated_at`` son anteriores o iguales a
``as_of``. Una entrada editada después de la emisión se excluye, porque sus valores actuales
no eran los conocidos en ese momento.

Todas las características están centradas en la referencia personal (0 = como siempre) y
escaladas aproximadamente a [-1, 1] dividiendo por el rango ordinal (3). Un valor ``None``
es un dato ausente: se imputa a 0 (neutral) al puntuar y se declara en ``missing_inputs``.
"""
from __future__ import annotations

import statistics
from datetime import date, timedelta
from zoneinfo import ZoneInfo

from .timeutil import to_utc

DEFAULT_TIMEZONE = "Europe/Madrid"

FEATURES = (
    "fatigue",
    "fatigue_trend",
    "sleep",
    "stress",
    "mood",
    "symptoms",
    "activity",
    "infection",
    "heat",
    "cold",
    "temp_change",
    "recent_worsening",
)

LABELS = {
    "fatigue": "Fatiga respecte a l'habitual",
    "fatigue_trend": "Tendència recent de la fatiga",
    "sleep": "Son respecte a l'habitual",
    "stress": "Estrès respecte a l'habitual",
    "mood": "Ànim respecte a l'habitual",
    "symptoms": "Altres símptomes respecte a l'habitual",
    "activity": "Activitat respecte a l'habitual",
    "infection": "Infecció o febre indicada",
    "heat": "Calor prevista i sensibilitat a la calor",
    "cold": "Fred previst i sensibilitat al fred",
    "temp_change": "Canvi de temperatura",
    "recent_worsening": "Empitjorament indicat els darrers dies",
}

# Entrada visible que falta cuando la característica es None.
INPUTS = {
    "fatigue": "fatigue",
    "fatigue_trend": "fatigue_history",
    "sleep": "sleep_quality",
    "stress": "stress",
    "mood": "mood",
    "symptoms": "symptoms",
    "activity": "activity",
    "infection": "infection",
    "heat": "weather",
    "cold": "weather",
    "temp_change": "weather",
    "recent_worsening": "worsening",
}

SYMPTOM_KEYS = (
    "pain", "concentration", "weakness", "sensory", "vision", "mobility", "spasticity", "urinary",
)
DEFAULT_BASELINE = {"fatigue": 1.0, "sleep_quality": 2.0, "stress": 1.0, "mood": 2.0, "activity": 1.5}
DEFAULT_SYMPTOM_BASELINE = 0.5

RECENT_DAYS = 7          # ventana para la cobertura
FRESH_DAYS = 2           # hoy y ayer: valores "actuales"
MIN_RECENT_ENTRIES = 3   # suficiencia mínima
BASELINE_DAYS = 90       # historial del que sale la línea base
BASELINE_GAP_DAYS = 7    # los últimos 7 días no definen lo normal
MIN_BASELINE_VALUES = 7
HEAT_THRESHOLD_C = 25.0
COLD_THRESHOLD_C = 8.0


def zone(profile) -> ZoneInfo:
    name = (profile or {}).get("timezone") if isinstance(profile, dict) else None
    try:
        return ZoneInfo(str(name or DEFAULT_TIMEZONE))
    except Exception:  # zona desconocida o mal formada
        return ZoneInfo(DEFAULT_TIMEZONE)


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or value in (float("inf"), float("-inf")):
        return None
    return float(value)


def _ordinal(value):
    value = number(value)
    if value is None or value < 0 or value > 3:
        return None
    return value


def _sensitivity(value) -> float:
    value = _ordinal(value)
    return 1.0 if value is None else value


def _date(value):
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _mean(values):
    return sum(values) / len(values)


def available_entries(entries, as_of, tz) -> dict:
    """Devuelve ``{fecha_local: entrada}`` con las entradas conocidas en ``as_of``."""
    as_of = to_utc(as_of)
    local = as_of.astimezone(tz).date()
    by_date = {}
    for entry in entries or ():
        if not isinstance(entry, dict):
            continue
        day = _date(entry.get("date"))
        if day is None or day > local:
            continue
        created = entry.get("created_at")
        updated = entry.get("updated_at") or created
        if not created:
            continue  # disponibilidad desconocida: no se usa
        try:
            if to_utc(created) > as_of or to_utc(updated) > as_of:
                continue
        except (TypeError, ValueError):
            continue
        by_date[day] = entry
    return by_date


def vector(features) -> list:
    """Vector con término independiente; los ausentes se imputan a 0 (neutral)."""
    return [1.0] + [0.0 if features.get(name) is None else float(features[name]) for name in FEATURES]


def build_features(entries, profile, weather, as_of):
    """Calcula ``(features, meta)`` para una emisión en ``as_of``."""
    profile = profile if isinstance(profile, dict) else {}
    as_of = to_utc(as_of)
    tz = zone(profile)
    local = as_of.astimezone(tz).date()
    by_date = available_entries(entries, as_of, tz)
    configured = profile.get("baseline") if isinstance(profile.get("baseline"), dict) else {}
    cache = {}

    def raw(entry, key):
        values = entry.get("values")
        return _ordinal(values.get(key)) if isinstance(values, dict) else None

    def baseline(key):
        if key in cache:
            return cache[key]
        result = _ordinal(configured.get(key))
        if result is None and key == "sleep_quality":
            result = _ordinal(profile.get("typical_sleep"))
        if result is None:
            low = local - timedelta(days=BASELINE_DAYS)
            high = local - timedelta(days=BASELINE_GAP_DAYS)
            # Los días marcados como empeoramiento no redefinen lo normal.
            history = [raw(e, key) for d, e in by_date.items()
                       if low <= d <= high and e.get("worsening") is not True]
            history = [v for v in history if v is not None]
            if len(history) >= MIN_BASELINE_VALUES:
                result = float(statistics.median(history))
        if result is None:
            result = DEFAULT_BASELINE.get(key, DEFAULT_SYMPTOM_BASELINE)
        cache[key] = result
        return result

    def value(entry, key):
        found = raw(entry, key)
        if found is None and entry.get("usual") is True:
            return baseline(key)  # «com sempre» confirmado explícitamente
        return found

    fresh = sorted((d for d in by_date if d >= local - timedelta(days=FRESH_DAYS - 1)), reverse=True)
    recent = [d for d in by_date if d >= local - timedelta(days=RECENT_DAYS - 1)]

    def latest(key):
        for day in fresh:
            found = value(by_date[day], key)
            if found is not None:
                return found
        return None

    def delta(key, sign=1.0):
        found = latest(key)
        return None if found is None else sign * (found - baseline(key)) / 3.0

    f = {
        "fatigue": delta("fatigue"),
        "sleep": delta("sleep_quality", -1.0),
        "stress": delta("stress"),
        "mood": delta("mood", -1.0),
        "activity": delta("activity"),
    }

    near = [value(by_date[d], "fatigue") for d in by_date if d >= local - timedelta(days=2)]
    far = [value(by_date[d], "fatigue") for d in by_date
           if local - timedelta(days=RECENT_DAYS - 1) <= d <= local - timedelta(days=3)]
    near = [v for v in near if v is not None]
    far = [v for v in far if v is not None]
    f["fatigue_trend"] = (_mean(near) - _mean(far)) / 3.0 if near and far else None

    symptoms = None
    for day in fresh:
        deltas = []
        for key in SYMPTOM_KEYS:
            found = value(by_date[day], key)
            if found is not None:
                deltas.append((found - baseline(key)) / 3.0)
        if deltas:
            # Un síntoma peor de lo habitual manda; promediarlo con los que no cambian lo ocultaría.
            worst = max(deltas)
            symptoms = worst if worst > 0 else _mean(deltas)
            break
    f["symptoms"] = symptoms

    infection = None
    for day in fresh:
        found = raw(by_date[day], "infection")  # contexto ternario: null = no sé
        if found is not None:
            infection = 1.0 if found >= 1 else 0.0
            break
    f["infection"] = infection

    high = low = change = None
    if isinstance(weather, dict) and weather.get("source") != "missing":
        # Calor con la máxima y frío con la mínima de las próximas 24 h; si faltan, la temperatura puntual.
        current = number(weather.get("temperature_c"))
        high = number(weather.get("temperature_max_c"))
        low = number(weather.get("temperature_min_c"))
        high = current if high is None else high
        low = current if low is None else low
        change = number(weather.get("temperature_change_c"))
    heat_multiplier = (1.0 + _sensitivity(profile.get("heat_sensitivity"))) / 2.0
    cold_multiplier = (1.0 + _sensitivity(profile.get("cold_sensitivity"))) / 2.0
    f["heat"] = None if high is None else min(max(high - HEAT_THRESHOLD_C, 0.0), 15.0) / 5.0 * heat_multiplier
    f["cold"] = None if low is None else min(max(COLD_THRESHOLD_C - low, 0.0), 15.0) / 5.0 * cold_multiplier
    f["temp_change"] = None if change is None else min(abs(change), 15.0) / 5.0

    flags = [by_date[d].get("worsening") for d in by_date if d >= local - timedelta(days=2)]
    if any(flag is True for flag in flags):
        f["recent_worsening"] = 1.0
    elif any(flag is False for flag in flags):
        f["recent_worsening"] = 0.0
    else:
        f["recent_worsening"] = None

    features = {name: (None if f[name] is None else round(f[name], 4)) for name in FEATURES}
    missing = []
    for name in FEATURES:
        if features[name] is None and INPUTS[name] not in missing:
            missing.append(INPUTS[name])
    meta = {
        "local_date": local.isoformat(),
        "recent_entries": len(recent),
        "fresh_entries": len(fresh),
        "today_entry": local in by_date,
        "coverage": round(len(recent) / RECENT_DAYS, 2),
        "sufficient": len(recent) >= MIN_RECENT_ENTRIES and len(fresh) >= 1,
        "missing_inputs": missing,
    }
    return features, meta
