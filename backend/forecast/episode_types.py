"""Desglose por tipo de episodio: referencia simulada para la demo y nada más.

No existe un modelo de tipos validado. Este módulo **no** clasifica episodios, no deduce tipos a
partir de síntomas, duración, infección o diagnóstico declarado, y no usa proporciones ni pesos
atribuidos a la literatura clínica. Hace tres cosas:

1. ``eligible_reports(episodes, as_of)``: filtra los informes de tipo que una persona consignó
   explícitamente como valoración profesional recibida (``type_source == "clinician_reported"``),
   ya terminados y con fin, registro y última edición no posteriores a ``as_of``. Una sospecha, una
   descripción propia, un episodio abierto, una fila antigua sin origen o un informe editado después
   de ``as_of`` no son elegibles.
2. ``diary_counts(episodes, as_of)``: recuentos **descriptivos** de esos informes elegibles por tipo.
   No alteran la distribución simulada ni el predictor binario, y nunca son confirmaciones de
   ventanas.
3. ``synthetic_reference(seed)``: un generador pequeño, determinista, que sortea etiquetas
   **simuladas** de forma uniforme entre los tres tipos. Las cuotas resultantes son un artefacto
   reproducible de la simulación (ruido de muestreo alrededor de un tercio), no una estimación de
   frecuencia en personas con EM. Solo se sirven en cuentas demo (``type_scope = "synthetic_demo"``).

Fuera de la demo ``type_scope`` es ``"unavailable"`` y ``share``/``probability`` son ``null``.
"""
from __future__ import annotations

import math
import random
from functools import lru_cache

from .timeutil import to_utc

TYPE_MODEL_VERSION = "dema-types-sim-1"
TYPES = ("relapse", "pseudo", "fatigue")
REPORTED_TYPES = TYPES + ("other",)
TYPE_LABELS = {
    "relapse": "Brot (recaiguda)",
    "pseudo": "Pseudobrot",
    "fatigue": "Fluctuació de fatiga",
}

SCOPE_DEMO = "synthetic_demo"
SCOPE_UNAVAILABLE = "unavailable"

# Generador de la referencia simulada. Son parámetros de simulación, no datos clínicos.
SIM_SEED = 2026
SIM_EPISODES = 60
SIM_SOURCE = "Etiquetes simulades: sorteig uniforme amb llavor fixa (sense dades clíniques)"

# Sin modelo validado la suficiencia de evidencia del tipo es siempre baja, también en la demo:
# las etiquetas simuladas no son evidencia sobre la persona.
TYPE_CONFIDENCE_LEVEL = "low"


# --- Elegibilidad temporal de informes explícitos ------------------------------------------

def _instant(value):
    if value is None or value == "":
        return None
    try:
        return to_utc(value)
    except (TypeError, ValueError):
        return None


def is_eligible(episode, as_of) -> bool:
    """Informe de tipo explícito, comunicado como valoración profesional y conocido en ``as_of``."""
    if not isinstance(episode, dict):
        return False
    if episode.get("type_source") != "clinician_reported":
        return False
    if episode.get("reported_type") not in REPORTED_TYPES:
        return False
    as_of = to_utc(as_of)
    start = _instant(episode.get("start_at"))
    end = _instant(episode.get("end_at"))
    recorded = _instant(episode.get("recorded_at"))
    updated = _instant(episode.get("updated_at"))
    if start is None or end is None or recorded is None or updated is None:
        return False  # episodio abierto o fila sin tiempos de servidor: no elegible
    if end < start:
        return False
    return end <= as_of and recorded <= as_of and updated <= as_of


def eligible_reports(episodes, as_of) -> list:
    return [episode for episode in episodes or () if is_eligible(episode, as_of)]


def diary_counts(episodes, as_of) -> dict:
    """Recuentos descriptivos de informes elegibles para ``relapse``, ``pseudo`` y ``fatigue``."""
    counts = {name: 0 for name in TYPES}
    for episode in eligible_reports(episodes, as_of):
        kind = episode.get("reported_type")
        if kind in counts:
            counts[kind] += 1
    return counts


# --- Referencia simulada para la demo --------------------------------------------------------

def _largest_remainder(counts: dict, total: int) -> dict:
    """Porcentajes enteros que suman 100 (método del mayor resto; empates por orden de ``TYPES``)."""
    exact = {name: 100 * counts[name] / total for name in TYPES}
    result = {name: math.floor(exact[name]) for name in TYPES}
    missing = 100 - sum(result.values())
    order = sorted(TYPES, key=lambda name: (-(exact[name] - result[name]), TYPES.index(name)))
    for name in order[:missing]:
        result[name] += 1
    return result


@lru_cache(maxsize=8)
def _reference(seed: int, n: int) -> tuple:
    rng = random.Random(seed)
    labels = [rng.choice(TYPES) for _ in range(n)]
    counts = {name: labels.count(name) for name in TYPES}
    shares = _largest_remainder(counts, n)
    return tuple(counts[name] for name in TYPES), tuple(shares[name] for name in TYPES)


def synthetic_reference(seed: int = SIM_SEED, n: int = SIM_EPISODES) -> dict:
    """Distribución condicional simulada: ``{seed, n, counts, shares, source}``.

    ``counts`` son etiquetas simuladas por tipo; ``shares`` son porcentajes enteros que suman 100.
    """
    counts, shares = _reference(int(seed), int(n))
    return {
        "seed": int(seed),
        "n": int(n),
        "counts": dict(zip(TYPES, counts)),
        "shares": dict(zip(TYPES, shares)),
        "source": SIM_SOURCE,
    }


def _half_up(value: float) -> int:
    return int(math.floor(value + 0.5))


def joint_probability(score, count, n) -> int | None:
    """Porcentaje conjunto a 24 h: ``score · count / n`` redondeado al entero (medio hacia arriba).

    Usa la fracción exacta de la simulación, no la cuota ya redondeada, así que la suma de los tres
    valores puede diferir del ``score`` en ±1 por redondeo.
    """
    if score is None or not n:
        return None
    return _half_up(score * count / n)


# --- Salida para la predicción ----------------------------------------------------------------

def type_scope(user) -> str:
    return SCOPE_DEMO if isinstance(user, dict) and user.get("demo") is True else SCOPE_UNAVAILABLE


def episode_types(scope, score, episodes, as_of, seed: int = SIM_SEED) -> list:
    """Tres filas ``{id,label,share,probability,confidence_level,diary_episodes}`` en orden fijo.

    En ``synthetic_demo`` ``share`` sale de ``synthetic_reference`` y ``probability`` de
    ``joint_probability``. En cualquier otro ámbito ambos son ``None``.
    """
    counts = diary_counts(episodes, as_of)
    reference = synthetic_reference(seed) if scope == SCOPE_DEMO else None
    rows = []
    for name in TYPES:
        share = probability = None
        if reference is not None:
            share = reference["shares"][name]
            probability = joint_probability(score, reference["counts"][name], reference["n"])
        rows.append({
            "id": name,
            "label": TYPE_LABELS[name],
            "share": share,
            "probability": probability,
            "confidence_level": TYPE_CONFIDENCE_LEVEL,
            "diary_episodes": counts[name],
        })
    return rows
