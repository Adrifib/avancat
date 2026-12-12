"""Regresión logística con regularización L2 hacia un prior (Python puro, determinista).

* Modelo poblacional: se ajusta con los perfiles de entrenamiento del generador sintético
  (``generator.population_training_set``). Es reproducible: misma semilla, mismos pesos.
* Ajuste personal: parte del prior poblacional (con un desplazamiento suave del término
  independiente según la frecuencia previa declarada y las características encogidas, ver
  ``serving_prior``) y minimiza ``logloss + 0.5 * Σ λ_j (w_j - prior_j)²`` con las etiquetas
  explícitas del usuario.
"""
from __future__ import annotations

import math
from functools import lru_cache

from .features import FEATURES, vector

MODEL_VERSION = "dema-logit-synth-3"
N_WEIGHTS = len(FEATURES) + 1
PRIOR_OFFSETS = {"never": -0.6, "rare": -0.3, "monthly": 0.0, "weekly": 0.5, "unknown": 0.0}
POPULATION_L2 = (0.01,) + (1.0,) * len(FEATURES)
PERSONAL_L2 = (3.0,) + (8.0,) * len(FEATURES)
MIN_PERSONAL_LABELS = 5

# Prudencia del modelo servido (ver ``serving_prior`` y ``served_logit``). Supuestos de diseño.
SHRINK_NO_LABELS = 0.75                # peso de las características en el prior antes del ajuste personal
SCORE_BOUNDS = (0.01, 0.85)            # probabilidad mínima/máxima servida, con o sin etiquetas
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


def serving_prior(profile, population=None) -> list:
    """Punto de partida de cada persona: ``prior_weights`` con las características encogidas.

    El encogimiento se aplica antes del ajuste personal y no al resultado: así una respuesta mueve la
    cifra en su misma dirección y no hay saltos al acumular confirmaciones.
    """
    weights = prior_weights(profile, population)
    return [weights[0]] + [SHRINK_NO_LABELS * w for w in weights[1:]]


def personal_fit(samples, prior) -> list:
    """``samples``: lista ordenada de ``(features, etiqueta_bool)`` (primer snapshot)."""
    X = [vector(features) for features, _ in samples]
    y = [bool(label) for _, label in samples]
    return fit_logistic(X, y, prior, PERSONAL_L2)


def logit(p: float) -> float:
    return math.log(p / (1.0 - p))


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


def served_logit(weights, x) -> float:
    """Logit que se sirve: el del modelo, saturado suavemente dentro de ``SCORE_BOUNDS``.

    El prior poblacional es sintético y no justifica probabilidades extremas, así que la cifra nunca
    sale de esas cotas. No depende del número de etiquetas: una respuesta solo cambia el resultado a
    través de los pesos que ajusta.
    """
    low, high = SCORE_BOUNDS
    return soft_bound(dot(weights, x), logit(low), logit(high))


def predict(weights, features):
    """Probabilidad servida y contribuciones firmadas en logit de las entradas disponibles.

    La saturación suave final no se reparte entre factores.
    """
    x = vector(features)
    probability = sigmoid(served_logit(weights, x))
    contributions = {
        name: weights[i + 1] * x[i + 1]
        for i, name in enumerate(FEATURES)
        if features.get(name) is not None
    }
    return probability, contributions
