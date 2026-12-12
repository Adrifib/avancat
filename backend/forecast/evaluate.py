"""Evaluación sintética reproducible: ``python -m backend.forecast.evaluate [--json] [--seed N]``.

* Partición por perfil (sin perfiles compartidos entre entrenamiento y evaluación).
* Brier del modelo frente a la frecuencia de entrenamiento, AUROC y cobertura.
* Prueba de adaptación personal con dos perfiles sintéticos que se apartan del prior.

Los datos y la evaluación son sintéticos: no miden rendimiento clínico.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date

from .features import FEATURES, vector
from .generator import (
    N_DAYS, N_PROFILES, SEED, make_profile, simulate, simulate_cohort, split_profiles, training_matrix,
)
from .model import (
    MODEL_VERSION, dot, fit_population, logit_offset, personal_fit, prior_weights, served_logit, serving_prior, sigmoid,
)

NOTICE = ("Dades i avaluació sintètiques: no hi ha dades de pacients ni validació clínica. "
          "Datos y evaluación sintéticos; no miden rendimiento clínico.")

ARCHETYPES = (
    {
        "name": "sensible_calor",
        "index": 1001,
        "start": date(2025, 5, 20),
        "profile": {"heat_sensitivity": 3, "prior_frequency": "weekly"},
        "weights": {"intercept": 0.9, "heat": 1.6, "stress": -0.8},
    },
    {
        "name": "estres_son",
        "index": 1002,
        "start": date(2025, 1, 8),
        "profile": {"heat_sensitivity": 0, "prior_frequency": "rare"},
        "weights": {"intercept": -0.5, "stress": 2.2, "sleep": 1.6, "fatigue": -1.2},
    },
)
ADAPT_TRAIN_DAYS = 90
ADAPT_EVAL_DAYS = 60
CHECKPOINTS = (15, 45, 90)


def brier(probabilities, labels):
    if not labels:
        return None
    return sum((p - (1.0 if y else 0.0)) ** 2 for p, y in zip(probabilities, labels)) / len(labels)


def auroc(scores, labels):
    """AUROC por rangos (Mann-Whitney) con empates promediados."""
    pairs = sorted(zip(scores, labels), key=lambda item: item[0])
    positives = sum(1 for _, y in pairs if y)
    negatives = len(pairs) - positives
    if positives == 0 or negatives == 0:
        return None
    rank_sum, i, n = 0.0, 0, len(pairs)
    while i < n:
        j = i
        while j + 1 < n and pairs[j + 1][0] == pairs[i][0]:
            j += 1
        average = (i + j) / 2 + 1
        rank_sum += average * sum(1 for k in range(i, j + 1) if pairs[k][1])
        i = j + 1
    return (rank_sum - positives * (positives + 1) / 2) / (positives * negatives)


def _r(value):
    return None if value is None else round(value, 4)


def _probabilities(weights, samples):
    """Probabilidades tal como se sirven con esos pesos."""
    return [sigmoid(served_logit(weights, vector(s.features))) for s in samples]


def adaptation_test(population, seed=SEED):
    results = []
    for archetype in ARCHETYPES:
        sp = make_profile(archetype["index"], seed, archetype)
        samples = simulate(sp, ADAPT_TRAIN_DAYS + ADAPT_EVAL_DAYS)
        train = [s for s in samples[:ADAPT_TRAIN_DAYS] if s.meta["sufficient"]]
        held = [s for s in samples[ADAPT_TRAIN_DAYS:] if s.meta["sufficient"]]
        labels = [s.label for s in held]
        prior = serving_prior(sp.profile, population)
        curve = {}
        adapted = prior
        for n in CHECKPOINTS:
            adapted = personal_fit([(s.features, s.label) for s in train[:n]], prior)
            curve[str(min(n, len(train)))] = _r(brier(_probabilities(adapted, held), labels))
        results.append({
            "profile": sp.key,
            "archetype": archetype["name"],
            "train_labels": len(train),
            "eval_windows": len(held),
            "observed_rate": _r(sum(labels) / len(labels)) if labels else None,
            "brier_population": _r(brier(_probabilities(prior, held), labels)),
            # Referencia exigente: el poblacional sin encoger, para ver el coste de ``SHRINK_NO_LABELS``.
            "brier_unshrunk": _r(brier(_probabilities(prior_weights(sp.profile, population), held), labels)),
            "brier_personal": _r(brier(_probabilities(adapted, held), labels)),
            "brier_by_labels": curve,
            "weight_shift": {
                name: _r(adapted[i] - prior[i])
                for i, name in enumerate(("intercept",) + FEATURES)
                if abs(adapted[i] - prior[i]) >= 0.05
            },
        })
    return results


def run_evaluation(seed: int = SEED, n_profiles: int = N_PROFILES, n_days: int = N_DAYS) -> dict:
    cohort = simulate_cohort(seed, n_profiles, n_days)
    train, test = split_profiles(cohort, seed)
    X, y = training_matrix(train)
    weights = fit_population(X, y)
    base_rate = sum(y) / len(y)
    probabilities, served, labels, windows = [], [], [], 0
    cold_served, cold_labels = [], []  # estimación base servida sin datos suficientes (sin ventana)
    for sp, samples in test:
        offset = logit_offset(sp.profile)
        start = serving_prior(sp.profile, weights)
        for sample in samples:
            windows += 1
            if not sample.meta["sufficient"]:
                cold_served.append(sigmoid(served_logit(start, vector(sample.features))))
                cold_labels.append(sample.label)
                continue
            x = vector(sample.features)
            probabilities.append(sigmoid(dot(weights, x) + offset))
            # Lo que ve una persona sin etiquetas propias: prior encogido y acotado.
            served.append(sigmoid(served_logit(start, x)))
            labels.append(sample.label)
    return {
        "synthetic": True,
        "notice": NOTICE,
        "model_version": MODEL_VERSION,
        "seed": seed,
        "profiles": {
            "train": sorted(sp.key for sp, _ in train),
            "test": sorted(sp.key for sp, _ in test),
        },
        "samples": {"train": len(y), "test": len(labels), "test_windows": windows},
        "base_rate_train": _r(base_rate),
        "observed_rate_test": _r(sum(labels) / len(labels)) if labels else None,
        "mean_predicted_test": _r(sum(probabilities) / len(probabilities)) if probabilities else None,
        "brier_model": _r(brier(probabilities, labels)),
        "brier_frequency": _r(brier([base_rate] * len(labels), labels)),
        "brier_preliminary": _r(brier(served, labels)),
        "auroc": _r(auroc(probabilities, labels)),
        "auroc_preliminary": _r(auroc(served, labels)),
        "coverage": _r(len(labels) / windows) if windows else None,
        # Todas las ventanas de evaluación tal como se sirven sin etiquetas propias: las suficientes
        # (prior encogido y acotado) y las insuficientes (estimación base, que no abre ventana).
        "served_all": {
            "windows": len(served) + len(cold_served),
            "brier": _r(brier(served + cold_served, labels + cold_labels)),
            "brier_frequency": _r(brier([base_rate] * (len(labels) + len(cold_labels)), labels + cold_labels)),
            "auroc": _r(auroc(served + cold_served, labels + cold_labels)),
        },
        "cold": {
            "windows": len(cold_labels),
            "observed_rate": _r(sum(cold_labels) / len(cold_labels)) if cold_labels else None,
            "brier": _r(brier(cold_served, cold_labels)),
            "brier_frequency": _r(brier([base_rate] * len(cold_labels), cold_labels)),
            "auroc": _r(auroc(cold_served, cold_labels)),
        },
        "adaptation": adaptation_test(weights, seed),
        "population_weights": {name: _r(weights[i]) for i, name in enumerate(("intercept",) + FEATURES)},
    }


def format_report(result: dict) -> str:
    lines = [
        f"Demà, millor · avaluació sintètica del model {result['model_version']}",
        result["notice"],
        (f"Llavor {result['seed']} · perfils d'entrenament {len(result['profiles']['train'])} / "
         f"d'avaluació {len(result['profiles']['test'])} (sense perfils compartits)"),
        (f"Finestres: entrenament {result['samples']['train']} · avaluació {result['samples']['test']} "
         f"de {result['samples']['test_windows']}"),
        (f"Brier model {result['brier_model']} · Brier freqüència ({result['base_rate_train']}) "
         f"{result['brier_frequency']} · AUROC {result['auroc']} · cobertura {result['coverage']}"),
        (f"Taxa observada {result['observed_rate_test']} · probabilitat mitjana {result['mean_predicted_test']}"),
        (f"Sense etiquetes pròpies (prior encongit i acotat): Brier {result['brier_preliminary']} · "
         f"AUROC {result['auroc_preliminary']}"),
        (f"Estimació base sense dades suficients ({result['cold']['windows']} finestres, sense finestra "
         f"entrenable): Brier {result['cold']['brier']} · Brier freqüència {result['cold']['brier_frequency']} · "
         f"AUROC {result['cold']['auroc']}"),
        (f"Totes les finestres servides ({result['served_all']['windows']}): Brier {result['served_all']['brier']} · "
         f"Brier freqüència {result['served_all']['brier_frequency']} · AUROC {result['served_all']['auroc']}"),
        "Adaptació personal (dos perfils sintètics, avaluació en dies posteriors):",
    ]
    for item in result["adaptation"]:
        lines.append(
            f"  {item['archetype']} ({item['profile']}): Brier poblacional servit {item['brier_population']} "
            f"(sense encongir {item['brier_unshrunk']}) → personal {item['brier_personal']} amb {item['train_labels']} etiquetes; "
            f"corba {item['brier_by_labels']}"
        )
    return "\n".join(lines)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Avaluació sintètica del model de Demà, millor")
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--json", action="store_true", help="Imprimeix el resultat en JSON")
    args = parser.parse_args(argv)
    result = run_evaluation(seed=args.seed)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    # Consolas con CP1252 no codifica «→»: se sustituye en lugar de abortar (solo en el informe de texto).
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if reconfigure is not None:
        reconfigure(errors="replace")
    print(format_report(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
