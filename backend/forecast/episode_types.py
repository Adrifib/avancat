"""Tipo de episodio probable y confianza (capa encima de la probabilidad de empeoramiento).

La literatura clínica sobre EM distingue tres formas de empeorar que importan a la persona:

* ``relapse`` — **brot (recaiguda)**: síntomas neurológicos nuevos o que empeoran durante más
  de 24 h, sin fiebre ni infección (criterio clásico de recaída; Recommendations for the
  Diagnosis and Treatment of MS Relapses, PMC8780774). Propio de la forma remitente-recurrente.
* ``pseudo`` — **pseudobrot**: empeoramiento transitorio de síntomas ya conocidos desencadenado
  por fiebre/infección, calor (fenómeno de Uhthoff) o estrés; desaparece al retirar el
  desencadenante (mismo artículo; encuesta de sensibilidad térmica, PubMed 35963205).
* ``fatigue`` — **fluctuació de fatiga**: empeoramiento de la fatiga con variación diaria,
  asociada a sueño, actividad, calor y estrés (NICE NG220; Powell et al., PMC5613039).

El modelo es un clasificador multinomial (softmax) en tres capas, todas deterministas:

1. **Prior de literatura** (``LITERATURE_PRIOR`` + ``WEIGHTS``): proporciones de partida y
   dirección de cada señal tomadas de las fuentes anteriores. Los valores numéricos son
   **supuestos de diseño** coherentes con la literatura, no estimaciones con datos de pacientes.
2. **Ajuste por la encuesta inicial** (``survey_offsets``): diagnóstico declarado (en PPMS no hay
   brotes por definición; en SPMS son menos frecuentes), sensibilidad al calor y frecuencia previa.
3. **Corrección por el diario** (``diary_counts``): los episodios registrados se clasifican con
   reglas de la literatura y actualizan el prior como un Dirichlet (pseudo-conteos
   ``PRIOR_STRENGTH``): cuantos más episodios de un tipo registra la persona, más pesa ese tipo.

La **confianza** (0–100) es una heurística declarada, no una probabilidad: combina cobertura del
diario, confirmaciones propias, entradas que faltan y episodios observados del tipo.
"""
from __future__ import annotations

import math
from datetime import timedelta

from .features import number
from .timeutil import to_utc

TYPE_MODEL_VERSION = "dema-types-lit-1"
TYPES = ("relapse", "pseudo", "fatigue")
TYPE_LABELS = {
    "relapse": "Brot (recaiguda)",
    "pseudo": "Pseudobrot (calor, infecció o estrès)",
    "fatigue": "Fluctuació de fatiga",
}

# Proporciones de partida entre empeoramientos autodeclarados (supuesto de diseño): la fatiga y
# los pseudobrotes son mucho más frecuentes que un brot verdadero.
LITERATURE_PRIOR = {"relapse": 0.20, "pseudo": 0.30, "fatigue": 0.50}

# Dirección y peso (en logit) de cada característica para cada tipo, según la literatura.
WEIGHTS = {
    "relapse": {"symptoms": 2.0, "recent_worsening": 1.2, "infection": -1.5, "heat": -0.5, "fatigue": 0.2},
    "pseudo": {"infection": 2.2, "heat": 1.6, "temp_change": 0.6, "stress": 0.8, "symptoms": 0.6, "cold": 0.4},
    "fatigue": {"fatigue": 1.6, "fatigue_trend": 1.0, "sleep": 0.8, "activity": 0.6, "stress": 0.5, "mood": 0.4},
}

# Entradas clave de cada tipo: si faltan, baja la confianza de ese tipo.
KEY_INPUTS = {
    "relapse": ("symptoms", "recent_worsening"),
    "pseudo": ("infection", "heat", "stress"),
    "fatigue": ("fatigue", "fatigue_trend", "sleep"),
}

DIAGNOSIS_OFFSETS = {"rrms": 0.0, "spms": -0.7, "ppms": -2.5}
PRIOR_STRENGTH = 4.0            # pseudo-conteos del prior frente a los episodios del diario
EPISODE_LOOKBACK = timedelta(days=365)
FOCAL = {"vision", "weakness", "sensory", "mobility", "spasticity", "urinary"}
FATIGUE_LIKE = {"fatigue", "concentration", "pain"}


def survey_offsets(profile) -> dict:
    """Desplazamientos en logit por tipo a partir de la encuesta inicial (perfil)."""
    profile = profile if isinstance(profile, dict) else {}
    offsets = {name: 0.0 for name in TYPES}
    offsets["relapse"] += DIAGNOSIS_OFFSETS.get(profile.get("diagnosis"), 0.0)
    heat = number(profile.get("heat_sensitivity"))
    if heat is not None and 0 <= heat <= 3:
        offsets["pseudo"] += 0.35 * (heat - 1.0)  # Uhthoff: más sensibilidad, más pseudobrotes
    if profile.get("prior_frequency") == "weekly":
        offsets["fatigue"] += 0.4  # empeoramientos semanales encajan con fluctuaciones, no con brotes
    return offsets


def classify_episode(episode) -> str | None:
    """Clasifica un episodio del diario con las reglas de la literatura (o ``None``)."""
    if not isinstance(episode, dict):
        return None
    symptoms = set(episode.get("symptoms") or [])
    if episode.get("infection") is True:
        return "pseudo"
    try:
        start = to_utc(episode["start_at"])
        end = to_utc(episode["end_at"]) if episode.get("end_at") else None
    except (KeyError, TypeError, ValueError):
        return None
    lasting = end is None or end - start >= timedelta(hours=24)
    if symptoms & FOCAL:
        return "relapse" if lasting else "pseudo"
    if symptoms & FATIGUE_LIKE or not symptoms:
        return "fatigue"
    return None


def diary_counts(episodes, as_of) -> dict:
    """Episodios del último año, por tipo, empezados antes de ``as_of``."""
    counts = {name: 0 for name in TYPES}
    as_of = to_utc(as_of)
    for episode in episodes or []:
        kind = classify_episode(episode)
        if kind is None:
            continue
        try:
            start = to_utc(episode["start_at"])
        except (KeyError, TypeError, ValueError):
            continue
        if as_of - EPISODE_LOOKBACK <= start <= as_of:
            counts[kind] += 1
    return counts


def _softmax(logits: dict) -> dict:
    top = max(logits.values())
    exps = {k: math.exp(v - top) for k, v in logits.items()}
    total = sum(exps.values())
    return {k: v / total for k, v in exps.items()}


def _level(value: int) -> str:
    return "high" if value >= 70 else "medium" if value >= 40 else "low"


def base_confidence(coverage, label_count, missing_count, n_features) -> int:
    """Confianza global de la estimación (0–100, heurística declarada)."""
    coverage = max(0.0, min(1.0, float(coverage or 0.0)))
    evidence = min(max(int(label_count or 0), 0), 5) / 5
    present = 1.0 - min(missing_count, n_features) / n_features if n_features else 0.0
    value = 100 * (0.35 * coverage + 0.35 * evidence + 0.30 * present)
    return int(round(max(10.0, min(95.0, value))))


def episode_types(features, profile, episodes, as_of, episode_probability, confidence) -> list:
    """Distribución de tipos, ordenada de más a menos probable.

    ``share``: probabilidad del tipo si hay empeoramiento (suma 1). ``probability``: probabilidad
    del tipo en la ventana (``episode_probability · share``). Ambas en 0–100.
    """
    counts = diary_counts(episodes, as_of)
    total = sum(counts.values())
    offsets = survey_offsets(profile)
    logits = {}
    for name in TYPES:
        alpha = PRIOR_STRENGTH * LITERATURE_PRIOR[name] + counts[name]
        prior = alpha / (PRIOR_STRENGTH + total)
        signal = sum(w * (number(features.get(f)) or 0.0) for f, w in WEIGHTS[name].items())
        logits[name] = math.log(prior) + offsets[name] + signal
    shares = _softmax(logits)
    result = []
    for name in TYPES:
        keys = KEY_INPUTS[name]
        available = sum(features.get(k) is not None for k in keys) / len(keys)
        observed = min(counts[name], 3) / 3
        value = int(round(max(5.0, min(95.0, 0.6 * confidence + 25 * available + 15 * observed))))
        result.append({
            "id": name,
            "label": TYPE_LABELS[name],
            "share": int(round(100 * shares[name])),
            "probability": int(round(episode_probability * shares[name])),
            "confidence": value,
            "confidence_level": _level(value),
            "diary_episodes": counts[name],
        })
    result.sort(key=lambda item: (-item["share"], TYPES.index(item["id"])))
    return result


def confidence_block(value: int) -> dict:
    return {"value": value, "level": _level(value)}
