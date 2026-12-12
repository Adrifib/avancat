"""Generador sintético reproducible de perfiles, diarios, clima y etiquetas.

Todos los datos son ficticios. Los pesos «verdaderos» son supuestos de simulación elegidos
para que el problema sea aprendible; NO proceden de la literatura (ver docs/model.md).

Cada día ``d`` el perfil simulado registra (o no) su diario a las 19:00 locales y a las
20:00 se emite una predicción para la ventana [d 20:00, d+1 20:00). Las características se
construyen con ``features.build_features`` —exactamente el mismo código que en producción—
y la etiqueta se extrae de ``Bernoulli(sigmoid(w_perfil · x))``.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

from .features import FEATURES, SYMPTOM_KEYS, build_features, vector
from .model import sigmoid
from .timeutil import UTC, iso
from .weather import synthetic_weather

SEED = 2026
N_PROFILES = 200         # con 40 los pesos aprendidos variaban demasiado entre semillas
N_DAYS = 60
TEST_FRACTION = 0.25
TIMEZONE = "Europe/Madrid"
HISTORY_LIMIT = 30

TRUE_WEIGHTS = {
    "intercept": -2.2,
    "fatigue": 3.0,
    "fatigue_trend": 1.5,
    "sleep": 1.8,
    "stress": 1.8,
    "mood": 0.8,
    "symptoms": 2.4,
    "activity": 0.0,
    "infection": 1.5,
    "heat": 0.8,
    "cold": 0.4,
    "temp_change": 0.3,
    "recent_worsening": 1.0,
}


@dataclass(frozen=True)
class SimProfile:
    key: str
    seed: int
    profile: dict
    weights: dict
    latent: dict
    symptoms: tuple
    skip_prob: float
    missing_prob: float
    usual_prob: float
    start: date


@dataclass(frozen=True)
class Sample:
    profile_key: str
    as_of: datetime
    features: dict
    meta: dict
    label: bool
    probability: float = field(default=0.0)


def _frequency(intercept_deviation: float) -> str:
    if intercept_deviation > 0.4:
        return "weekly"
    if intercept_deviation > -0.2:
        return "monthly"
    if intercept_deviation > -0.6:
        return "rare"
    return "never"


def make_profile(index: int, seed: int = SEED, overrides: dict | None = None) -> SimProfile:
    """Perfil sintético. ``overrides`` admite ``weights`` (deltas exactos sobre TRUE_WEIGHTS),
    ``profile`` (campos de perfil) y ``start`` (fecha de inicio)."""
    rng = random.Random(seed * 1009 + index)
    weights = {}
    for name, base in TRUE_WEIGHTS.items():
        if name == "intercept":
            continue
        weights[name] = base + rng.gauss(0.0, 0.25 + 0.2 * abs(base))
    deviation = rng.gauss(0.0, 0.5)
    weights["intercept"] = TRUE_WEIGHTS["intercept"] + deviation
    frequency = "unknown" if rng.random() < 0.2 else _frequency(deviation)
    profile = {
        "complete": True,
        "timezone": TIMEZONE,
        "heat_sensitivity": rng.randint(0, 3),
        "cold_sensitivity": rng.randint(0, 3),
        "prior_frequency": frequency,
        "baseline": {},
    }
    latent = {
        "fatigue": rng.uniform(0.6, 2.0),
        "stress": rng.uniform(0.5, 1.8),
        "sleep_quality": rng.uniform(1.2, 2.6),
        "mood": rng.uniform(1.2, 2.6),
        "activity": rng.uniform(0.8, 2.2),
        "symptom": rng.uniform(0.2, 1.2),
    }
    symptoms = tuple(rng.sample(SYMPTOM_KEYS, 3))
    skip_prob = rng.uniform(0.05, 0.3)
    missing_prob = rng.uniform(0.03, 0.2)
    start = date(2025, 1, 1) + timedelta(days=rng.randrange(365))
    if overrides:
        if "weights" in overrides:
            weights = {name: base + overrides["weights"].get(name, 0.0) for name, base in TRUE_WEIGHTS.items()}
        profile.update(overrides.get("profile", {}))
        start = overrides.get("start", start)
    return SimProfile(
        key=f"sim-{seed}-{index:03d}", seed=seed * 1009 + index, profile=profile, weights=weights,
        latent=latent, symptoms=symptoms, skip_prob=skip_prob, missing_prob=missing_prob,
        usual_prob=0.05, start=start,
    )


def _ordinal(value: float) -> int:
    return max(0, min(3, int(round(value))))


def simulate(sp: SimProfile, n_days: int) -> tuple:
    rng = random.Random(sp.seed * 7919 + 17)
    tz = ZoneInfo(TIMEZONE)
    lat = sp.latent
    fatigue, stress = lat["fatigue"], lat["stress"]
    heat_multiplier = (1 + sp.profile.get("heat_sensitivity", 1)) / 2
    entries, samples = [], []
    previous_label = None
    infection_left = 0
    for k in range(n_days):
        day = sp.start + timedelta(days=k)
        as_of = datetime.combine(day, time(20, 0), tzinfo=tz).astimezone(UTC)
        weather = synthetic_weather(as_of, sp.key)
        heat = max(0.0, weather["temperature_c"] - 25.0) / 5.0 * heat_multiplier
        fatigue = (lat["fatigue"] + 0.55 * (fatigue - lat["fatigue"]) + rng.gauss(0.0, 0.55)
                   + 0.4 * heat + (0.5 if previous_label else 0.0))
        stress = lat["stress"] + 0.5 * (stress - lat["stress"]) + rng.gauss(0.0, 0.6)
        if infection_left > 0:
            infection_left -= 1
        elif rng.random() < 0.02:
            infection_left = rng.randint(2, 4)
        latent = {
            "fatigue": fatigue,
            "stress": stress,
            "sleep_quality": lat["sleep_quality"] - 0.35 * (stress - lat["stress"]) + rng.gauss(0.0, 0.5),
            "mood": (lat["mood"] - 0.3 * (fatigue - lat["fatigue"]) - 0.2 * (stress - lat["stress"])
                     + rng.gauss(0.0, 0.45)),
            "activity": lat["activity"] - 0.35 * (fatigue - lat["fatigue"]) + rng.gauss(0.0, 0.5),
        }
        for key in sp.symptoms:
            latent[key] = lat["symptom"] + 0.4 * (fatigue - lat["fatigue"]) + rng.gauss(0.0, 0.4)
        if rng.random() >= sp.skip_prob:
            created = iso(datetime.combine(day, time(19, 0), tzinfo=tz))
            if rng.random() < sp.usual_prob:
                values, usual = {}, True
            else:
                values = {key: (None if rng.random() < sp.missing_prob else _ordinal(v))
                          for key, v in latent.items()}
                usual = False
            values["infection"] = None if rng.random() < sp.missing_prob else (1 if infection_left > 0 else 0)
            worsening = previous_label if previous_label is not None and rng.random() < 0.6 else None
            entries.append({
                "date": day.isoformat(), "values": values, "usual": usual, "worsening": worsening,
                "created_at": created, "updated_at": created,
            })
        features, meta = build_features(entries[-HISTORY_LIMIT:], sp.profile, weather, as_of)
        x = vector(features)
        z = sp.weights["intercept"] + sum(sp.weights[name] * x[i + 1] for i, name in enumerate(FEATURES))
        probability = sigmoid(z)
        label = rng.random() < probability
        samples.append(Sample(sp.key, as_of, features, meta, label, probability))
        previous_label = label
    return tuple(samples)


@lru_cache(maxsize=4)
def simulate_cohort(seed: int = SEED, n_profiles: int = N_PROFILES, n_days: int = N_DAYS) -> tuple:
    return tuple((sp, simulate(sp, n_days)) for sp in (make_profile(i, seed) for i in range(n_profiles)))


def split_profiles(cohort, seed: int = SEED):
    """Partición por perfil: ningún perfil aparece a la vez en entrenamiento y evaluación."""
    keys = sorted(sp.key for sp, _ in cohort)
    random.Random(seed).shuffle(keys)
    n_test = max(1, round(len(keys) * TEST_FRACTION))
    test_keys = set(keys[:n_test])
    train = [item for item in cohort if item[0].key not in test_keys]
    test = [item for item in cohort if item[0].key in test_keys]
    return train, test


def training_matrix(part):
    X, y = [], []
    for _, samples in part:
        for sample in samples:
            if sample.meta["sufficient"]:
                X.append(vector(sample.features))
                y.append(sample.label)
    return X, y


def population_training_set():
    train, _ = split_profiles(simulate_cohort())
    return training_matrix(train)
