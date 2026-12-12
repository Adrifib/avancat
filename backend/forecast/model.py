"""Regresión logística con regularización L2 hacia un prior (Python puro, determinista).

* Modelo poblacional: se ajusta con los perfiles de entrenamiento del generador sintético
  (``generator.population_training_set``). Es reproducible: misma semilla, mismos pesos.
* Ajuste personal: parte del prior poblacional (con un desplazamiento suave del término
  independiente según la frecuencia previa declarada) y minimiza
  ``logloss + 0.5 * Σ λ_j (w_j - prior_j)²`` con las etiquetas explícitas del usuario.
"""
from __future__ import annotations

import math
from functools import lru_cache

from .features import FEATURES, vector

MODEL_VERSION = "dema-logit-synth-2"
N_WEIGHTS = len(FEATURES) + 1
PRIOR_OFFSETS = {"never": -0.6, "rare": -0.3, "monthly": 0.0, "weekly": 0.5, "unknown": 0.0}
POPULATION_L2 = (0.01,) + (1.0,) * len(FEATURES)
PERSONAL_L2 = (0.5,) + (2.0,) * len(FEATURES)
MIN_PERSONAL_LABELS = 5

# Calibración del prior sin evidencia personal (ver ``calibrated_logit``).
SHRINK_NO_LABELS = 0.5                 # peso de las características con 0 etiquetas (1.0 con 5+)
PRELIMINARY_BOUNDS = (0.01, 0.85)    # probabilidad mínima/máxima servida con 0 etiquetas
PERSONAL_BOUNDS = (0.005, 0.995)       # cotas a las que se relaja con la evidencia personal
SOFT_MARGIN = 1.0                      # zona (en logit) donde empieza la saturación suave


def sigmoid(z: float) -> float:
    if z >= 0:
        return 1.0 / (1.0 + math.exp(-z))
    e = math.exp(z)
    return e / (1.0 + e)


def softplus(z: float) -> float:
    return max(z, 0.0) + math.log1p(math.exp(-abs(z)))


def dot(weights, x) -> float:
    total = 0.0
    for a, b in zip(weights, x):
        total += a * b
    return total


def solve(matrix, rhs):
    """Eliminación gaussiana con pivote parcial."""
    n = len(rhs)
    m = [list(row) + [rhs[i]] for i, row in enumerate(matrix)]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(m[r][col]))
        if abs(m[pivot][col]) < 1e-15:
            raise ValueError("Sistema singular")
        m[col], m[pivot] = m[pivot], m[col]
        head = m[col]
        for r in range(col + 1, n):
            factor = m[r][col] / head[col]
            if factor:
                row = m[r]
                for c in range(col, n + 1):
                    row[c] -= factor * head[c]
    x = [0.0] * n
    for r in range(n - 1, -1, -1):
        acc = m[r][n]
        for c in range(r + 1, n):
            acc -= m[r][c] * x[c]
        x[r] = acc / m[r][r]
    return x


def fit_logistic(X, y, prior, l2, max_iter: int = 50, tol: float = 1e-8):
    """Newton-Raphson con búsqueda lineal. Sin datos devuelve el prior."""
    n = len(prior)
    prior = [float(v) for v in prior]
    w = list(prior)
    if not X:
        return w
    ys = [1.0 if v else 0.0 for v in y]

    def objective(weights):
        total = 0.0
        for xi, yi in zip(X, ys):
            z = dot(weights, xi)
            total += softplus(z) - yi * z
        for j in range(n):
            d = weights[j] - prior[j]
            total += 0.5 * l2[j] * d * d
        return total

    current = objective(w)
    for _ in range(max_iter):
        grad = [l2[j] * (w[j] - prior[j]) for j in range(n)]
        hess = [[0.0] * n for _ in range(n)]
        for j in range(n):
            hess[j][j] = float(l2[j])
        for xi, yi in zip(X, ys):
            p = sigmoid(dot(w, xi))
            r = p - yi
            s = p * (1.0 - p)
            for j in range(n):
                xj = xi[j]
                if xj == 0.0:
                    continue
                grad[j] += r * xj
                sx = s * xj
                row = hess[j]
                for k in range(j, n):
                    xk = xi[k]
                    if xk != 0.0:
                        row[k] += sx * xk
        for j in range(n):
            for k in range(j):
                hess[j][k] = hess[k][j]
        step = solve(hess, grad)
        t = 1.0
        while True:
            candidate = [w[j] - t * step[j] for j in range(n)]
            value = objective(candidate)
            if value <= current + 1e-12 or t < 1e-6:
                break
            t *= 0.5
        if value > current + 1e-12:
            break
        improvement = current - value
        w, current = candidate, value
        if max(abs(t * s) for s in step) < tol or improvement < 1e-12:
            break
    return w


def fit_population(X, y):
    return fit_logistic(X, y, [0.0] * N_WEIGHTS, POPULATION_L2)


@lru_cache(maxsize=1)
def population_weights() -> tuple:
    from .generator import population_training_set

    X, y = population_training_set()
    return tuple(fit_population(X, y))


def logit_offset(profile) -> float:
    value = (profile or {}).get("prior_frequency") if isinstance(profile, dict) else None
    return PRIOR_OFFSETS.get(value, 0.0) if isinstance(value, str) else 0.0


def prior_weights(profile, population=None) -> list:
    weights = list(population if population is not None else population_weights())
    weights[0] += logit_offset(profile)
    return weights


def personal_fit(samples, prior) -> list:
    """``samples``: lista ordenada de ``(features, etiqueta_bool)`` (primer snapshot)."""
    X = [vector(features) for features, _ in samples]
    y = [bool(label) for _, label in samples]
    return fit_logistic(X, y, prior, PERSONAL_L2)


def logit(p: float) -> float:
    return math.log(p / (1.0 - p))


def evidence(label_count) -> float:
    """Fracción de evidencia personal: 0 sin etiquetas, 1 con ``MIN_PERSONAL_LABELS`` o más."""
    try:
        n = int(label_count or 0)
    except (TypeError, ValueError):
        n = 0
    return min(max(n, 0), MIN_PERSONAL_LABELS) / MIN_PERSONAL_LABELS


def shrinkage(label_count) -> float:
    """Factor (0,1] que reduce la parte de las características respecto a la frecuencia base."""
    e = evidence(label_count)
    return SHRINK_NO_LABELS + (1.0 - SHRINK_NO_LABELS) * e


def soft_bound(z: float, lo: float, hi: float, margin: float = SOFT_MARGIN) -> float:
    """Identidad dentro de ``[lo+margin, hi-margin]`` y saturación suave (tanh) hacia ``lo``/``hi``.

    Continua, derivable y estrictamente monótona: nunca alcanza los extremos, así que dos entradas
    distintas siguen dando logits distintos.
    """
    upper = hi - margin
    lower = lo + margin
    if z > upper:
        return upper + margin * math.tanh((z - upper) / margin)
    if z < lower:
        return lower - margin * math.tanh((lower - z) / margin)
    return z


def calibrated_logit(weights, x, label_count=0):
    """Logit servido y factor de reducción aplicado a las contribuciones.

    El prior poblacional es sintético y sus pesos pueden sumar valores extremos cuando varias
    características se apartan a la vez de la referencia (p. ej. una cuenta nueva con fatiga, estrés
    y empeoramiento reciente). Sin etiquetas propias eso no es evidencia suficiente para una
    probabilidad extrema, así que:

    1. la suma de contribuciones se reduce hacia la frecuencia base (``weights[0]``) con ``shrinkage``;
    2. el logit se satura suavemente entre ``PRELIMINARY_BOUNDS``; el margen se relaja
       linealmente con la evidencia personal y desaparece con ``MIN_PERSONAL_LABELS`` etiquetas.
    """
    e = evidence(label_count)
    scale = shrinkage(label_count)
    z = weights[0] * x[0] + scale * dot(weights[1:], x[1:])
    if e < 1.0:
        (low_p, high_p), (low_full, high_full) = PRELIMINARY_BOUNDS, PERSONAL_BOUNDS
        lo = logit(low_p) + e * (logit(low_full) - logit(low_p))
        hi = logit(high_p) + e * (logit(high_full) - logit(high_p))
        z = soft_bound(z, lo, hi)
    return z, scale


def predict(weights, features, label_count=0):
    """Probabilidad calibrada y contribuciones firmadas en logit de las entradas disponibles.

    Las contribuciones se reescalan con el mismo factor que la puntuación, de modo que siguen
    explicando el valor mostrado (la saturación suave final no se reparte entre factores).
    """
    x = vector(features)
    z, scale = calibrated_logit(weights, x, label_count)
    probability = sigmoid(z)
    contributions = {
        name: scale * weights[i + 1] * x[i + 1]
        for i, name in enumerate(FEATURES)
        if features.get(name) is not None
    }
    return probability, contributions
