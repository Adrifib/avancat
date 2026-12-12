import io
import json
import os
import random
import sqlite3
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from backend import forecast
from backend.forecast import episode_types, evaluate, generator, service, weather
from backend.forecast.features import build_features
from backend.forecast.features import FEATURES, vector
from backend.forecast.model import (
    MODEL_VERSION, SCORE_BOUNDS, SHRINK_NO_LABELS, dot, fit_logistic, logit, personal_fit, population_weights,
    predict, prior_weights, served_logit, serving_prior, sigmoid, soft_bound,
)

UTC = timezone.utc
T0 = datetime(2026, 3, 10, 18, 0, tzinfo=UTC)  # 19:00 a Europe/Madrid
DAY0 = date(2026, 3, 10)
DISCLAIMER = "Estimació experimental — model simulat, no validat clínicament"


def entry(offset, created=None, updated=None, usual=False, worsening=None, **values):
    day = DAY0 - timedelta(days=offset)
    created = created or datetime(day.year, day.month, day.day, 17, 0, tzinfo=UTC)
    base = {"fatigue": 1, "sleep_quality": 2, "stress": 1, "activity": 1}
    base.update(values)
    return {
        "date": day.isoformat(), "values": base, "usual": usual, "worsening": worsening,
        "created_at": created.isoformat(), "updated_at": (updated or created).isoformat(),
    }


class ForecastCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "forecast.db"
        self.conn = self.connect()
        self.conn.execute("CREATE TABLE users (id TEXT PRIMARY KEY)")
        forecast.schema(self.conn)
        self.days = {}
        self.episodes = {}
        days = mock.patch.object(service, "_read_days", side_effect=lambda conn, uid: list(self.days.get(uid, [])))
        episodes = mock.patch.object(service, "_read_episodes",
                                     side_effect=lambda conn, uid: list(self.episodes.get(uid, [])))
        days.start()
        episodes.start()
        self.addCleanup(days.stop)
        self.addCleanup(episodes.stop)
        self.user = self.make_user("user-a")

    def connect(self):
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        self.addCleanup(conn.close)
        return conn

    def make_user(self, user_id, demo=False, weather_consent=False, location=None, **profile):
        self.conn.execute("INSERT INTO users (id) VALUES (?)", (user_id,))
        base = {"complete": True, "timezone": "Europe/Madrid", "location": location}
        base.update(profile)
        return {
            "id": user_id, "alias": "DEMO-" + user_id.upper().replace("-", ""), "name": "Prova", "demo": demo,
            "profile": base, "consents": {"health": True, "weather": weather_consent, "research": False},
            "today": DAY0.isoformat(),
        }

    def fill(self, user=None, offsets=range(6), **values):
        self.days[(user or self.user)["id"]] = [entry(offset, **values) for offset in offsets]

    def windows(self, user=None):
        return forecast.export_data(self.conn, (user or self.user)["id"])["windows"]


class FeatureAndModelTests(ForecastCase):
    def assert_cold(self, prediction, coverage):
        self.assertIsInstance(prediction["score"], int)
        self.assertNotIsInstance(prediction["score"], bool)
        self.assertTrue(0 <= prediction["score"] <= 100)
        self.assertIsNone(prediction["target_window"])
        self.assertIsNone(prediction["id"])
        self.assertEqual(prediction["data_sufficiency"],
                         {"level": "insufficient", "coverage": coverage, "label_count": 0})
        self.assertEqual(prediction["disclaimer"], DISCLAIMER)

    def test_cold_start_gives_numeric_score_without_trainable_window(self):
        empty = forecast.issue(self.conn, self.user, T0, forecast.missing_weather())  # sin diario
        self.assert_cold(empty, 0.0)
        self.assertEqual(empty["factors"], [])
        self.assertIn("fatigue", empty["missing_inputs"])
        self.fill(offsets=[0, 1])
        self.assert_cold(forecast.issue(self.conn, self.user, T0, forecast.missing_weather()), round(2 / 7, 2))
        self.fill(offsets=[3, 4, 5])  # sin datos recientes
        self.assert_cold(forecast.issue(self.conn, self.user, T0), round(3 / 7, 2))
        stored = forecast.export_data(self.conn, self.user["id"])
        self.assertEqual(stored["windows"], [])
        self.assertEqual(stored["predictions"], [])
        self.assertEqual(stored["outcomes"], [])
        # Sin ventana no hay nada que confirmar ni pendiente.
        state = service.forecast_state(self.conn, self.user, T0 + timedelta(days=2), forecast.missing_weather())
        self.assertEqual(state["pending"], [])
        self.assertEqual(state["model"]["label_count"], 0)

    def test_cold_start_reuses_reference_and_survey(self):
        never = self.make_user("user-never", prior_frequency="never")
        weekly = self.make_user("user-weekly", prior_frequency="weekly")
        low = forecast.issue(self.conn, never, T0, forecast.missing_weather())["score"]
        high = forecast.issue(self.conn, weekly, T0, forecast.missing_weather())["score"]
        self.assertLess(low, high)
        # Sin entradas puntúa el mismo predictor regularizado con el prior (referencia + encuesta).
        weights = serving_prior(weekly["profile"], population_weights())
        self.assertEqual(high, int(round(100 * predict(weights, {})[0])))
        z = served_logit(weights, vector({}))
        self.assertAlmostEqual(z, soft_bound(weights[0], logit(SCORE_BOUNDS[0]), logit(SCORE_BOUNDS[1])))
        self.assertEqual(self.windows(never) + self.windows(weekly), [])

    def test_sufficiency_threshold_still_opens_the_window(self):
        self.fill(offsets=[0, 1])
        self.assertIsNone(forecast.issue(self.conn, self.user, T0, None)["target_window"])
        self.fill(offsets=[0, 1, 2])
        opened = forecast.issue(self.conn, self.user, T0, None)
        self.assertEqual(opened["data_sufficiency"]["level"], "preliminary")
        self.assertIsNotNone(opened["target_window"])
        self.assertEqual(len(self.windows()), 1)

    def test_prediction_shape_factors_and_missing_inputs(self):
        self.days[self.user["id"]] = [entry(o) for o in range(1, 6)] + [entry(0, fatigue=3)]
        prediction = forecast.issue(self.conn, self.user, T0, forecast.missing_weather())
        self.assertEqual(prediction["disclaimer"], DISCLAIMER)
        self.assertIsInstance(prediction["score"], int)
        self.assertTrue(0 <= prediction["score"] <= 100)
        self.assertEqual(prediction["data_sufficiency"]["level"], "preliminary")
        self.assertAlmostEqual(prediction["data_sufficiency"]["coverage"], round(6 / 7, 2))
        self.assertLessEqual(len(prediction["factors"]), 3)
        contributions = [abs(f["contribution"]) for f in prediction["factors"]]
        self.assertEqual(contributions, sorted(contributions, reverse=True))
        fatigue = next(f for f in prediction["factors"] if f["id"] == "fatigue")
        self.assertGreater(fatigue["contribution"], 0)
        self.assertIn("weather", prediction["missing_inputs"])
        self.assertIn("mood", prediction["missing_inputs"])
        self.assertEqual(prediction["weather"]["source"], "missing")
        self.assertEqual(prediction["model_source"], "synthetic_population")
        self.assertNotIn("confidence", prediction)  # sin porcentaje de confianza

    def test_zero_is_a_value_and_usual_counts_as_baseline(self):
        zero = build_features([entry(0, fatigue=0)], {"baseline": {"fatigue": 1}}, None, T0)[0]
        self.assertLess(zero["fatigue"], 0)
        absent = build_features([entry(0, fatigue=None)], {}, None, T0)[0]
        self.assertIsNone(absent["fatigue"])
        usual = build_features([{**entry(0), "values": {}, "usual": True}], {}, None, T0)[0]
        self.assertEqual(usual["fatigue"], 0.0)
        self.assertIsNone(usual["infection"])

    def test_future_or_later_edited_entries_are_ignored(self):
        known = [entry(o) for o in range(1, 6)]
        later = known + [
            entry(0, created=T0 + timedelta(hours=1), fatigue=3),
            {**entry(-1, created=T0 - timedelta(hours=1)), "date": (DAY0 + timedelta(days=1)).isoformat()},
            entry(2, created=T0 - timedelta(days=2), updated=T0 + timedelta(minutes=5), fatigue=3),
        ]
        self.assertEqual(build_features(known[1:], {}, None, T0)[0]["fatigue"],
                         build_features(later[1:], {}, None, T0)[0]["fatigue"])
        self.assertEqual(build_features(known, {}, None, T0), build_features(later, {}, None, T0))

    def test_logistic_fit_is_regularised_and_deterministic(self):
        prior = [0.0, 0.0]
        self.assertEqual(fit_logistic([], [], prior, [1.0, 1.0]), prior)
        X = [[1.0, 1.0]] * 8 + [[1.0, -1.0]] * 8
        y = [True] * 7 + [False] + [False] * 7 + [True]
        strong = fit_logistic(X, y, prior, [0.1, 0.1])
        weak = fit_logistic(X, y, prior, [50.0, 50.0])
        self.assertGreater(strong[1], weak[1] > 0 and weak[1] or 0)
        self.assertGreater(weak[1], 0)
        self.assertEqual(strong, fit_logistic(X, y, prior, [0.1, 0.1]))
        weights = population_weights()
        self.assertEqual(len(weights), len(forecast.service.LABELS) + 1)
        self.assertGreater(weights[1], 0)  # fatiga


def extreme(sign):
    """Todas las características en su extremo (o en 0 las que no admiten signo negativo)."""
    top = {"fatigue": 1.0, "fatigue_trend": 1.0, "sleep": 1.0, "stress": 1.0, "mood": 1.0, "symptoms": 1.0,
           "activity": 1.0, "infection": 1.0, "heat": 3.0, "cold": 3.0, "temp_change": 3.0,
           "recent_worsening": 1.0}
    if sign > 0:
        return top
    return {name: (-1.0 if name in ("fatigue", "fatigue_trend", "sleep", "stress", "mood", "symptoms",
                                     "activity") else 0.0) for name in FEATURES}


ELEVATED = {**{name: 0.0 for name in FEATURES}, "fatigue": 0.67, "stress": 0.33, "recent_worsening": 1.0}
CALM = {name: 0.0 for name in FEATURES}


def served_score(weights, features):
    return int(round(100 * predict(weights, features)[0]))


class CalibrationTests(ForecastCase):
    """Lo servido nunca es extremo (cuenta demo al 99 %) y cada respuesta mueve la cifra en su sentido."""

    LOW, HIGH = SCORE_BOUNDS

    def test_soft_bound_is_identity_inside_monotone_and_never_reaches_the_limits(self):
        lo, hi = logit(self.LOW), logit(self.HIGH)
        self.assertEqual(soft_bound(0.3, lo, hi), 0.3)
        values = [soft_bound(z / 10.0, lo, hi) for z in range(-80, 81)]
        self.assertTrue(all(a < b for a, b in zip(values, values[1:])))
        self.assertTrue(all(lo < v < hi for v in values))
        self.assertAlmostEqual(soft_bound(hi - 1.0 + 1e-9, lo, hi), hi - 1.0, places=6)  # continua

    def test_extreme_inputs_stay_inside_bounds_for_any_prior_offset_and_any_labels(self):
        for frequency in ("never", "monthly", "weekly"):
            profile = {"prior_frequency": frequency}
            prior = serving_prior(profile, population_weights())
            always_yes = personal_fit([(extreme(+1), True)] * 200, prior)
            always_no = personal_fit([(extreme(-1), False)] * 200, prior)
            for weights in (prior, always_yes, always_no):
                high = predict(weights, extreme(+1))[0]
                low = predict(weights, extreme(-1))[0]
                self.assertLess(high, self.HIGH, frequency)
                self.assertGreater(low, self.LOW, frequency)
                self.assertLessEqual(served_score(weights, extreme(+1)), 85)
            self.assertLess(predict(prior, extreme(-1))[0], predict(prior, extreme(+1))[0])
            # Sin acotar, el mismo vector superaba con creces el límite.
            unbounded = prior_weights(profile, population_weights())
            self.assertGreater(sigmoid(dot(unbounded, vector(extreme(+1)))), self.HIGH, frequency)

    def test_serving_prior_shrinks_features_but_not_the_base_rate(self):
        population = population_weights()
        unshrunk = prior_weights({"prior_frequency": "monthly"}, population)
        prior = serving_prior({"prior_frequency": "monthly"}, population)
        self.assertEqual(prior[0], unshrunk[0])
        for shrunk, full in zip(prior[1:], unshrunk[1:]):
            self.assertAlmostEqual(shrunk, SHRINK_NO_LABELS * full)
        self.assertEqual(personal_fit([], prior), prior)
        # Sin características desviadas (todo «com sempre») no cambia la frecuencia base.
        self.assertAlmostEqual(predict(prior, CALM)[0], sigmoid(prior[0]), places=6)

    def test_labels_move_the_score_towards_the_answer_without_jumps(self):
        prior = serving_prior({"prior_frequency": "monthly"}, population_weights())
        start = predict(prior, ELEVATED)[0]
        for answer, sign in ((False, -1), (True, 1)):
            path = [predict(personal_fit([(ELEVATED, answer)] * n, prior), ELEVATED)[0] for n in range(0, 9)]
            self.assertTrue(all(sign * (b - a) > 0 for a, b in zip(path, path[1:])), (answer, path))
            self.assertGreater(sign * (path[5] - start), 0.05)      # personaliza de verdad
            self.assertLess(abs(path[1] - path[0]), 0.15, answer)   # una sola respuesta no lo voltea

    def test_no_answers_on_calm_days_never_raise_a_bad_day(self):
        prior = serving_prior({}, population_weights())
        path = [predict(personal_fit([(CALM, False)] * n, prior), ELEVATED)[0] for n in range(0, 9)]
        self.assertTrue(all(b < a for a, b in zip(path, path[1:])), path)

    def test_a_no_never_raises_and_a_yes_never_lowers_the_score_of_that_same_day(self):
        rng = random.Random(7)

        def day():
            return {name: round(rng.uniform(-0.3, 1.0), 3) for name in FEATURES}

        prior = serving_prior({"prior_frequency": "weekly"}, population_weights())
        for _ in range(60):
            history = [(day(), rng.random() < 0.4) for _ in range(rng.randint(0, 12))]
            today = day()
            before = predict(personal_fit(history, prior), today)[0]
            after_no = predict(personal_fit(history + [(today, False)], prior), today)[0]
            after_yes = predict(personal_fit(history + [(today, True)], prior), today)[0]
            self.assertLessEqual(after_no, before + 1e-9)
            self.assertGreaterEqual(after_yes, before - 1e-9)

    def test_factor_contributions_explain_the_served_score(self):
        prior = serving_prior({}, population_weights())
        for weights in (prior, personal_fit([(ELEVATED, False)] * 3, prior)):
            probability, contributions = predict(weights, ELEVATED)
            for i, name in enumerate(FEATURES):
                self.assertAlmostEqual(contributions[name], weights[i + 1] * vector(ELEVATED)[i + 1])
            # Dentro de la zona lineal, base + factores es exactamente lo que se muestra.
            self.assertAlmostEqual(logit(probability), weights[0] + sum(contributions.values()))

    def test_weights_saved_by_the_previous_model_version_are_recomputed(self):
        self.fill()
        current = service.ensure_model(self.conn, self.user, T0)
        self.conn.execute("UPDATE forecast_models SET version = 'dema-logit-synth-2', weights = ?",
                          (json.dumps([9.0] * len(current["weights"])),))
        again = service.ensure_model(self.conn, self.user, T0)
        self.assertEqual(again["weights"], current["weights"])
        self.assertEqual(forecast.export_data(self.conn, self.user["id"])["model"]["version"], MODEL_VERSION)

    def test_new_account_with_elevated_inputs_gets_a_moderate_score(self):
        self.days[self.user["id"]] = (
            [entry(o) for o in range(1, 6)]
            + [entry(0, fatigue=3, stress=3, sleep_quality=0, worsening=True)]
        )
        prediction = forecast.issue(self.conn, self.user, T0, forecast.missing_weather())
        self.assertEqual(prediction["data_sufficiency"]["level"], "preliminary")
        self.assertEqual(prediction["data_sufficiency"]["label_count"], 0)
        self.assertLessEqual(prediction["score"], round(self.HIGH * 100))
        self.assertGreaterEqual(prediction["score"], 20)
        self.assertLessEqual(len(prediction["factors"]), 3)


class WindowTests(ForecastCase):
    def test_windows_last_24h_keep_first_snapshot_and_never_overlap(self):
        self.fill()
        first = forecast.issue(self.conn, self.user, T0, forecast.synthetic_weather(T0))
        window = first["target_window"]
        start, end = datetime.fromisoformat(window["start_at"]), datetime.fromisoformat(window["end_at"])
        self.assertEqual(start, T0)
        self.assertEqual(end - start, timedelta(hours=24))
        snapshot = self.windows()[0]["features"]

        same = forecast.issue(self.conn, self.user, T0 + timedelta(minutes=5), forecast.synthetic_weather(T0))
        self.assertEqual(same["id"], first["id"])

        edited = T0 + timedelta(hours=2)
        self.days[self.user["id"]][0] = entry(0, updated=edited, fatigue=3, stress=3)
        revision = forecast.issue(self.conn, self.user, T0 + timedelta(hours=3), forecast.synthetic_weather(T0))
        self.assertEqual(revision["target_window"]["id"], window["id"])
        self.assertNotEqual(revision["id"], first["id"])
        self.assertGreater(revision["score"], first["score"])
        self.assertEqual(self.windows()[0]["features"], snapshot)
        self.assertEqual(len(forecast.export_data(self.conn, self.user["id"])["predictions"]), 2)

        # Cerrada la ventana, sin registro del nuevo día no se abre otra.
        waiting = forecast.issue(self.conn, self.user, end, forecast.synthetic_weather(end))
        self.assertIsNone(waiting["target_window"])
        self.days[self.user["id"]].append(entry(-1))
        later = forecast.issue(self.conn, self.user, end, forecast.synthetic_weather(end))
        self.assertNotEqual(later["target_window"]["id"], window["id"])
        self.assertEqual(datetime.fromisoformat(later["target_window"]["start_at"]), end)
        windows = self.windows()
        for previous, following in zip(windows, windows[1:]):
            self.assertLessEqual(previous["end_at"], following["start_at"])

    def test_emission_before_an_existing_window_creates_nothing(self):
        self.fill()
        forecast.issue(self.conn, self.user, T0, None)
        past = forecast.issue(self.conn, self.user, T0 - timedelta(hours=1), None)
        self.assertIsNone(past["target_window"])
        self.assertEqual(len(self.windows()), 1)


    def test_no_window_until_todays_check_in_and_then_with_todays_values(self):
        self.fill(offsets=range(1, 6))
        waiting = forecast.issue(self.conn, self.user, T0, None)
        self.assertIsInstance(waiting["score"], int)
        self.assertEqual(waiting["data_sufficiency"]["level"], "preliminary")
        self.assertIsNone(waiting["target_window"])
        self.assertIsNone(waiting["id"])
        self.assertEqual(self.windows(), [])
        self.days[self.user["id"]].append(entry(0, fatigue=3, stress=3))
        opened = forecast.issue(self.conn, self.user, T0 + timedelta(minutes=1), None)
        self.assertIsNotNone(opened["target_window"])
        self.assertGreater(self.windows()[0]["features"]["fatigue"], 0)  # la instantánea ya es de hoy

    def test_an_open_window_is_kept_after_midnight_without_a_new_check_in(self):
        self.fill()
        first = forecast.issue(self.conn, self.user, T0, None)
        night = forecast.issue(self.conn, self.user, T0 + timedelta(hours=10), None)
        self.assertEqual(night["target_window"], first["target_window"])


class BaselineTests(unittest.TestCase):
    """«Lo normal» de cada persona no se desplaza con una mala racha."""

    def fatigue(self, entries):
        return build_features(entries, {}, None, T0)[0]["fatigue"]

    def test_a_bout_does_not_become_the_baseline(self):
        normal = [entry(o) for o in range(14, 50)]
        for flag in (True, None):  # marcada como empeoramiento, o sin marcar (manda la mediana)
            bout = [entry(o, fatigue=3, worsening=flag) for o in range(14)]
            self.assertAlmostEqual(self.fatigue(normal + bout), round(2 / 3, 4))

    def test_days_marked_as_worsening_never_count_as_normal(self):
        mostly_bad = ([entry(o, fatigue=3, worsening=True) for o in range(0, 30)]
                      + [entry(o) for o in range(30, 37)])
        self.assertAlmostEqual(self.fatigue(mostly_bad), round(2 / 3, 4))

    def test_baseline_needs_seven_values_older_than_a_week_and_within_ninety_days(self):
        today = [entry(0, fatigue=3)]
        high = lambda offsets: [entry(o, fatigue=3) for o in offsets]
        default = round((3 - 1) / 3, 4)
        self.assertAlmostEqual(self.fatigue(today + high(range(7, 13))), default)   # solo 6 valores
        self.assertAlmostEqual(self.fatigue(today + high(range(1, 7))), default)    # última semana: no cuenta
        self.assertAlmostEqual(self.fatigue(today + high(range(91, 110))), default)  # demasiado antiguos
        self.assertAlmostEqual(self.fatigue(today + high(range(7, 14))), 0.0)        # 7 valores: ya cuenta


class SymptomTests(unittest.TestCase):
    def symptoms(self, **values):
        return build_features([entry(0, **values)], {}, None, T0)[0]["symptoms"]

    def test_a_new_severe_symptom_is_not_diluted_by_the_unchanged_ones(self):
        alone = self.symptoms(vision=3)
        with_others = self.symptoms(vision=3, pain=0, weakness=0, sensory=0, mobility=0, urinary=0)
        self.assertAlmostEqual(alone, round(2.5 / 3, 4))
        self.assertEqual(with_others, alone)

    def test_without_anything_worse_than_usual_the_mean_still_applies(self):
        self.assertLess(self.symptoms(pain=0, vision=0), 0)
        self.assertIsNone(self.symptoms())


class RecentCrisisTests(ForecastCase):
    def state(self, *episodes, at=T0):
        self.episodes[self.user["id"]] = list(episodes)
        return service.forecast_state(self.conn, self.user, at, forecast.missing_weather())

    def episode(self, days_ago, **extra):
        return {"id": f"e{days_ago}", "start_at": (T0 - timedelta(days=days_ago)).isoformat(), "end_at": None,
                "intensity": 1, "impact": 1, **extra}

    def test_recent_relapse_or_crisis_signs_raise_the_warning_without_moving_the_score(self):
        self.fill()
        quiet = self.state()
        self.assertFalse(quiet["recent_crisis"])
        for marked in (self.episode(1, reported_type="relapse"), self.episode(6, crisis_signs=["vision_loss"])):
            state = self.state(marked)
            self.assertTrue(state["recent_crisis"], marked)
            self.assertEqual(state["current"]["score"], quiet["current"]["score"])

    def test_old_future_or_unmarked_episodes_do_not_warn(self):
        for quiet in (self.episode(8, reported_type="relapse"), self.episode(-1, reported_type="relapse"),
                      self.episode(1, reported_type="pseudo", intensity=3, impact=3),
                      self.episode(1, crisis_signs=[])):
            self.assertFalse(self.state(quiet)["recent_crisis"], quiet)


class OutcomeTests(ForecastCase):
    def test_answering_no_or_yes_moves_that_window_in_the_same_direction(self):
        for answer, sign in ((False, -1), (True, 1)):
            self.conn.execute("DELETE FROM forecast_outcomes")
            self.conn.execute("DELETE FROM forecast_predictions")
            self.conn.execute("DELETE FROM forecast_models")
            self.fill()
            window = self.state(T0)["current"]["target_window"]["id"]
            snapshot = self.windows()[0]["features"]
            before = predict(service.ensure_model(self.conn, self.user, T0)["weights"], snapshot)[0]
            after = T0 + timedelta(hours=25)
            forecast.save_outcome(self.conn, self.user, window, answer, after)
            then = predict(service.ensure_model(self.conn, self.user, after)["weights"], snapshot)[0]
            self.assertGreater(sign * (then - before), 0, answer)

    def state(self, at):
        return service.forecast_state(self.conn, self.user, at, forecast.missing_weather())

    def test_labels_only_after_close_idempotent_editable_and_retractable(self):
        self.fill()
        initial = self.state(T0)
        window_id = initial["current"]["target_window"]["id"]
        self.assertEqual(initial["pending"], [])
        with self.assertRaises(HTTPException) as early:
            forecast.save_outcome(self.conn, self.user, window_id, True, T0 + timedelta(hours=23, minutes=59))
        self.assertEqual(early.exception.status_code, 409)
        self.assertEqual(self.state(T0 + timedelta(hours=1))["model"], initial["model"])

        after = T0 + timedelta(hours=25)
        opened = self.state(after)
        self.assertEqual([w["id"] for w in opened["pending"]], [window_id])
        self.assertFalse(opened["pending"][0]["episode_suggested"])
        outcome = forecast.save_outcome(self.conn, self.user, window_id, True, after)
        self.assertEqual(outcome["worsening"], True)
        labelled = self.state(after)["model"]
        self.assertEqual(labelled["label_count"], 1)
        self.assertNotEqual(labelled["revision"], initial["model"]["revision"])
        self.assertEqual(self.state(after)["pending"], [])

        repeat = forecast.save_outcome(self.conn, self.user, window_id, True, after + timedelta(hours=1))
        self.assertEqual(repeat["updated_at"], outcome["updated_at"])
        self.assertEqual(self.state(after)["model"], labelled)

        corrected = forecast.save_outcome(self.conn, self.user, window_id, False, after + timedelta(hours=2))
        self.assertFalse(corrected["worsening"])
        model = self.state(after + timedelta(hours=2))["model"]
        self.assertEqual(model["label_count"], 1)
        self.assertNotEqual(model["revision"], labelled["revision"])

        forecast.save_outcome(self.conn, self.user, window_id, None, after + timedelta(hours=3))
        retracted = self.state(after + timedelta(hours=3))
        self.assertEqual(retracted["model"], initial["model"])
        self.assertEqual(retracted["outcomes"], [])
        self.assertIn(window_id, [w["id"] for w in retracted["pending"]])

        forecast.save_outcome(self.conn, self.user, window_id, True, after + timedelta(hours=4))
        self.assertEqual(self.state(after + timedelta(hours=4))["model"], labelled)

    def test_learning_uses_first_snapshot_and_persists_after_reopen(self):
        self.fill()
        window_id = self.state(T0)["current"]["target_window"]["id"]
        snapshot = self.windows()[0]["features"]
        self.days[self.user["id"]][0] = entry(0, updated=T0 + timedelta(hours=1), fatigue=3)
        forecast.issue(self.conn, self.user, T0 + timedelta(hours=2), None)
        forecast.save_outcome(self.conn, self.user, window_id, True, T0 + timedelta(hours=24))
        stored = forecast.export_data(self.conn, self.user["id"])
        self.assertEqual(stored["windows"][0]["features"], snapshot)
        self.assertEqual(stored["model"]["label_count"], 1)
        self.conn.commit()
        reopened = self.connect()
        again = forecast.export_data(reopened, self.user["id"])["model"]
        self.assertEqual(again, stored["model"])
        model = service.ensure_model(reopened, self.user, T0 + timedelta(hours=30))
        self.assertEqual(model["revision"], stored["model"]["revision"])
        self.assertEqual(model["weights"], stored["model"]["weights"])

    def test_cold_estimates_keep_post_close_learning(self):
        self.fill()
        initial = self.state(T0)
        window_id = initial["current"]["target_window"]["id"]
        snapshot = self.windows()[0]["features"]
        after = T0 + timedelta(hours=25)
        forecast.save_outcome(self.conn, self.user, window_id, False, after)  # «no» explícito
        labelled = self.state(after)["model"]
        self.assertEqual(labelled["label_count"], 1)

        gap = T0 + timedelta(days=3)  # sin entradas de hoy ni de ayer: estimación base
        # La consulta en frío no debe añadir, quitar ni alterar ninguna ventana.
        before_cold = self.windows()
        cold = self.state(gap)
        after_cold = self.windows()
        self.assertEqual(after_cold, before_cold)
        current = cold["current"]
        self.assertIsNone(current["target_window"])
        self.assertEqual(current["data_sufficiency"]["level"], "insufficient")
        self.assertEqual(current["data_sufficiency"]["label_count"], 1)
        self.assertEqual(current["model_source"], "personal_adjusted")
        weights = service.ensure_model(self.conn, self.user, gap)["weights"]
        features, _ = build_features(self.days[self.user["id"]], self.user["profile"], forecast.missing_weather(), gap)
        self.assertEqual(current["score"], int(round(100 * predict(weights, features)[0])))
        self.assertEqual(cold["model"], labelled)
        self.assertEqual([o["id"] for o in cold["outcomes"]], [window_id])
        self.assertFalse(cold["outcomes"][0]["worsening"])
        first = {w["id"]: w for w in after_cold}[window_id]
        self.assertEqual(first["features"], snapshot)

        # Editar y retirar la confirmación tras el cierre sigue reajustando el modelo personal.
        forecast.save_outcome(self.conn, self.user, window_id, True, gap)
        edited = self.state(gap)
        self.assertNotEqual(edited["model"]["revision"], labelled["revision"])
        self.assertEqual(edited["current"]["data_sufficiency"]["label_count"], 1)
        forecast.save_outcome(self.conn, self.user, window_id, None, gap + timedelta(minutes=1))
        retracted = self.state(gap + timedelta(minutes=1))
        self.assertEqual(retracted["model"], initial["model"])
        self.assertEqual(retracted["current"]["model_source"], "synthetic_population")
        self.assertEqual(retracted["current"]["data_sufficiency"]["label_count"], 0)

    def test_episode_suggests_but_never_labels(self):
        self.fill()
        window_id = self.state(T0)["current"]["target_window"]["id"]
        self.episodes[self.user["id"]] = [
            {"id": "e1", "start_at": (T0 + timedelta(hours=3)).isoformat(),
             "end_at": (T0 + timedelta(hours=6)).isoformat(), "intensity": 1, "impact": 1},
        ]
        after = T0 + timedelta(hours=25)
        self.assertFalse(self.state(after)["pending"][0]["episode_suggested"])
        self.episodes[self.user["id"]].append(
            {"id": "e2", "start_at": (T0 + timedelta(hours=4)).isoformat(), "end_at": None,
             "intensity": 2, "impact": 0})
        state = self.state(after)
        self.assertEqual(state["pending"][0]["id"], window_id)
        self.assertTrue(state["pending"][0]["episode_suggested"])
        self.assertEqual(state["outcomes"], [])
        self.assertEqual(state["model"]["label_count"], 0)

    def test_other_accounts_cannot_label_or_see_windows(self):
        self.fill()
        window_id = self.state(T0)["current"]["target_window"]["id"]
        other = self.make_user("user-b")
        with self.assertRaises(HTTPException) as denied:
            forecast.save_outcome(self.conn, other, window_id, True, T0 + timedelta(days=2))
        self.assertEqual(denied.exception.status_code, 404)
        self.assertEqual(self.windows(other), [])
        self.assertEqual(service.forecast_state(self.conn, other, T0, None)["pending"], [])

    def test_account_deletion_cascades(self):
        self.fill()
        self.state(T0)
        self.conn.execute("DELETE FROM users WHERE id = ?", (self.user["id"],))
        for table in ("forecast_windows", "forecast_predictions", "forecast_models"):
            self.assertEqual(self.conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)


def report(user_tag, kind="relapse", source="clinician_reported", end=True, recorded=None, updated=None,
           symptoms=("vision", "weakness")):
    start = T0 - timedelta(days=5)
    recorded = recorded or start + timedelta(days=2)
    return {
        "id": f"{user_tag}-{kind}-{source}", "start_at": start.isoformat(),
        "end_at": (start + timedelta(days=2)).isoformat() if end else None,
        "symptoms": list(symptoms), "intensity": 3, "impact": 3, "infection": None,
        "classification": "self_reported", "symptom_change": "new",
        "reported_type": kind, "type_source": source,
        "recorded_at": recorded.isoformat(), "updated_at": (updated or recorded).isoformat(),
    }


class EpisodeTypeScopeTests(ForecastCase):
    """Desglose de tipos: simulado solo en demo, nulo en cuentas ordinarias, sin reglas diagnósticas."""

    def rows(self, prediction):
        return {item["id"]: item for item in prediction["episode_types"]}

    def test_ordinary_account_has_no_type_estimate_even_with_focal_symptoms(self):
        self.fill(offsets=range(6), vision=3, weakness=3, worsening=True)
        self.episodes[self.user["id"]] = [report("a", source="suspected"), report("a", source="self_reported")]
        cold_user = self.make_user("user-cold", diagnosis="rrms")
        self.episodes[cold_user["id"]] = [report("c", source="suspected", end=False)]
        warm = forecast.issue(self.conn, self.user, T0, None)
        cold = forecast.issue(self.conn, cold_user, T0, None)
        self.assertEqual(warm["data_sufficiency"]["level"], "preliminary")
        self.assertEqual(cold["data_sufficiency"]["level"], "insufficient")
        for prediction in (warm, cold):
            self.assertIsInstance(prediction["score"], int)
            self.assertEqual(prediction["type_scope"], "unavailable")
            self.assertEqual([item["id"] for item in prediction["episode_types"]], ["relapse", "pseudo", "fatigue"])
            for item in prediction["episode_types"]:
                self.assertIsNone(item["share"])
                self.assertIsNone(item["probability"])
                self.assertEqual(item["confidence_level"], "low")
                self.assertEqual(item["diary_episodes"], 0)
                self.assertNotIn("confidence", item)

    def test_demo_uses_reproducible_simulated_reference(self):
        demo = self.make_user("user-demo", demo=True, diagnosis="ppms")
        self.fill(user=demo)
        first = forecast.issue(self.conn, demo, T0, None)
        cold = forecast.issue(self.conn, self.make_user("user-demo2", demo=True), T0, None)
        reference = episode_types.synthetic_reference()
        self.assertEqual(reference, episode_types.synthetic_reference(episode_types.SIM_SEED))
        self.assertEqual(sum(reference["counts"].values()), reference["n"])
        for prediction in (first, cold):
            self.assertEqual(prediction["type_scope"], "synthetic_demo")
            rows = self.rows(prediction)
            self.assertEqual(sum(item["share"] for item in rows.values()), 100)
            for name, item in rows.items():
                self.assertEqual(item["share"], reference["shares"][name])
                exact = prediction["score"] * reference["counts"][name] / reference["n"]
                self.assertEqual(item["probability"], int(exact + 0.5))
                self.assertEqual(item["confidence_level"], "low")
            self.assertLessEqual(abs(sum(item["probability"] for item in rows.values()) - prediction["score"]), 1)
        # El diagnóstico declarado no mueve la referencia simulada (sin afirmaciones sobre PPMS).
        rrms = self.make_user("user-demo3", demo=True, diagnosis="rrms")
        self.assertEqual(
            [i["share"] for i in forecast.issue(self.conn, rrms, T0, None)["episode_types"]],
            [i["share"] for i in cold["episode_types"]])

    def test_only_closed_clinician_reports_known_at_emission_are_counted(self):
        self.fill()
        future = T0 + timedelta(hours=1)
        self.episodes[self.user["id"]] = [
            report("a"),                                    # elegible
            report("a", kind="pseudo"),                     # elegible
            report("a", kind="other"),                      # elegible, fuera de las tres filas
            report("a", source="suspected"),
            report("a", source="self_reported"),
            report("a", source=None, kind=None),
            report("a", end=False),                         # abierto
            report("a", recorded=future),                   # registrado después
            report("a", updated=future),                    # editado después
            {**report("a"), "recorded_at": None, "updated_at": None},  # fila antigua
        ]
        other = self.make_user("user-b")
        self.fill(user=other)
        self.episodes[other["id"]] = [report("b"), report("b"), report("b", kind="fatigue")]
        control = self.make_user("user-c")  # mismo diario, sin informes
        self.days[control["id"]] = list(self.days[self.user["id"]])
        baseline = forecast.issue(self.conn, control, T0, None)

        mine = forecast.issue(self.conn, self.user, T0, None)
        counts = {item["id"]: item["diary_episodes"] for item in mine["episode_types"]}
        self.assertEqual(counts, {"relapse": 1, "pseudo": 1, "fatigue": 0})
        theirs = {item["id"]: item["diary_episodes"] for item in forecast.issue(self.conn, other, T0, None)["episode_types"]}
        self.assertEqual(theirs, {"relapse": 2, "pseudo": 0, "fatigue": 1})
        # Los informes son descriptivos: no cambian el score ni generan confirmaciones.
        self.assertEqual(mine["score"], baseline["score"])
        state = service.forecast_state(self.conn, self.user, T0 + timedelta(days=2), forecast.missing_weather())
        self.assertEqual(state["outcomes"], [])
        self.assertEqual(state["model"]["label_count"], 0)
        # Más tarde, los informes registrados o editados después de T0 ya son conocidos y elegibles.
        later = {item["id"]: item["diary_episodes"]
                 for item in episode_types.episode_types("unavailable", 50, self.episodes[self.user["id"]],
                                                         T0 + timedelta(hours=2))}
        self.assertEqual(later["relapse"], 3)

    def test_report_saved_in_the_same_second_is_available_at_its_recorded_instant(self):
        self.fill()
        recorded = T0 + timedelta(microseconds=100)
        self.episodes[self.user["id"]] = [report("a", recorded=recorded, updated=recorded)]
        before = forecast.issue(self.conn, self.user, recorded - timedelta(microseconds=1))
        after = forecast.issue(self.conn, self.user, recorded)
        self.assertEqual(before["episode_types"][0]["diary_episodes"], 0)
        self.assertEqual(after["episode_types"][0]["diary_episodes"], 1)
        self.assertEqual(after["generated_at"], before["generated_at"])
        self.assertEqual(after["target_window"], before["target_window"])
        self.assertNotEqual(after["id"], before["id"])
        self.assertEqual(after["score"], before["score"])

    def test_previous_snapshots_are_kept_verbatim(self):
        self.fill()
        first = forecast.issue(self.conn, self.user, T0, None)
        legacy = {**first, "score": None, "confidence": {"value": 40, "level": "medium"}}
        legacy.pop("type_scope")
        self.conn.execute("UPDATE forecast_predictions SET payload = ?, fingerprint = 'old' WHERE id = ?",
                          (json.dumps(legacy), first["id"]))
        revision = forecast.issue(self.conn, self.user, T0 + timedelta(minutes=5), None)
        self.assertIsInstance(revision["score"], int)
        self.assertEqual(revision["target_window"], first["target_window"])
        exported = forecast.export_data(self.conn, self.user["id"])["predictions"]
        self.assertEqual(exported[0], legacy)
        self.assertEqual(exported[1]["id"], revision["id"])


def open_meteo_payload(start, hours=72, temperature=20.0):
    times = [(start + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M") for h in range(hours)]
    return {
        "latitude": 41.4, "longitude": 2.2, "elevation": 12,
        "hourly": {
            "time": times,
            "temperature_2m": [temperature + (h % 24) / 4 for h in range(hours)],
            "relative_humidity_2m": [60] * hours,
            "pressure_msl": [1013.2] * hours,
        },
    }


class WeatherTests(ForecastCase):
    def test_synthetic_weather_is_deterministic_with_provenance(self):
        a = forecast.synthetic_weather(T0)
        self.assertEqual(a, forecast.synthetic_weather(T0 + timedelta(minutes=20)))
        self.assertEqual(a["source"], "synthetic")
        self.assertTrue(a["provider"])
        self.assertEqual(datetime.fromisoformat(a["valid_to"]) - datetime.fromisoformat(a["valid_from"]),
                         timedelta(hours=24))
        for key in ("temperature_c", "temperature_max_c", "temperature_min_c", "humidity_pct", "pressure_hpa",
                    "temperature_change_c", "temperature_range_c"):
            self.assertIsInstance(a[key], float)
        self.assertTrue(900 < a["pressure_hpa"] < 1100)
        self.assertNotEqual(a, forecast.synthetic_weather(T0, "another"))

    def test_heat_and_cold_use_the_next_24_hours_at_any_emission_hour(self):
        start = datetime(2026, 7, 9, 0, 0, tzinfo=UTC)
        payload = open_meteo_payload(start, hours=96)
        series = [36.0 if h % 24 == 13 else 5.0 if h % 24 == 3 else 20.0 for h in range(96)]
        payload["hourly"]["temperature_2m"] = series
        seen = set()
        for hour in (5, 13, 21):
            as_of = datetime(2026, 7, 10, hour, 0, tzinfo=UTC)
            result = weather.summarize_open_meteo(payload, as_of, as_of, "forecast")
            self.assertEqual((result["temperature_max_c"], result["temperature_min_c"]), (36.0, 5.0))
            features = build_features([], {}, weather.normalize_weather(result), as_of)[0]
            seen.add((features["heat"], features["cold"]))
        self.assertEqual(seen, {(2.2, 0.6)})

    def test_heat_and_cold_fall_back_to_the_point_temperature(self):
        for temperature, expected in ((31.0, (1.2, 0.0)), (3.0, (0.0, 1.0))):
            old = {"source": "cache", "temperature_c": temperature}  # instantánea sin máxima ni mínima
            features = build_features([], {}, old, T0)[0]
            self.assertEqual((features["heat"], features["cold"]), expected)

    def test_coordinates_are_rounded(self):
        self.assertEqual(weather.coordinates({"mode": "city", "city": "Barcelona"}), (41.4, 2.2))
        self.assertEqual(weather.coordinates({"mode": "gps", "latitude": 41.38723, "longitude": 2.16992}),
                         (41.4, 2.2))
        self.assertIsNone(weather.coordinates({"mode": "city", "city": "Madrid"}))
        self.assertIsNone(weather.coordinates(None))

    def test_open_meteo_uses_consent_rounded_coordinates_timeout_and_cache(self):
        user = self.make_user("user-w", weather_consent=True,
                              location={"mode": "gps", "latitude": 41.38723, "longitude": 2.16992})
        start = T0 - timedelta(hours=24)
        calls = []

        def fake(url, timeout):
            calls.append((url, timeout))
            return open_meteo_payload(start)

        with mock.patch.object(weather, "http_get_json", side_effect=fake):
            fresh = forecast.resolve_weather(self.conn, user, T0)
            cached = forecast.resolve_weather(self.conn, user, T0 + timedelta(minutes=10))
        self.assertEqual(len(calls), 1)
        url, timeout = calls[0]
        self.assertIn("latitude=41.4&", url)
        self.assertIn("longitude=2.2&", url)
        self.assertNotIn("41.387", url)
        self.assertNotIn(user["id"], url)
        self.assertEqual(timeout, weather.TIMEOUT_S)
        self.assertEqual(fresh["source"], "forecast")
        self.assertIn("Open-Meteo", fresh["provider"])
        self.assertEqual(fresh["valid_from"], T0.isoformat())
        self.assertEqual(fresh["pressure_hpa"], 1013.2)
        self.assertEqual(fresh["humidity_pct"], 60.0)
        self.assertIsNotNone(fresh["temperature_change_c"])
        self.assertIsNotNone(fresh["temperature_range_c"])
        self.assertEqual(cached["source"], "cache")
        self.assertEqual(cached["issued_at"], fresh["issued_at"])

        with mock.patch.object(weather, "http_get_json", side_effect=OSError("down")):
            self.assertEqual(forecast.resolve_weather(self.conn, user, T0 + timedelta(hours=2))["source"], "cache")
            self.assertEqual(forecast.resolve_weather(self.conn, user, T0 + timedelta(hours=20))["source"],
                             "missing")
        stored = self.conn.execute("SELECT payload FROM forecast_weather_cache").fetchone()[0]
        self.assertNotIn("elevation", stored)

        with mock.patch.object(weather, "http_get_json", side_effect=AssertionError("sense xarxa")):
            self.days[user["id"]] = [entry(o) for o in range(6)]
            self.assertEqual(forecast.issue(self.conn, user, T0 + timedelta(minutes=30))["weather"]["source"],
                             "cache")
            self.assertEqual(forecast.day_weather(self.conn, user)["source"], "cache")
            revoked = {**user, "consents": {**user["consents"], "weather": False}}
            self.assertEqual(forecast.resolve_weather(self.conn, revoked, T0)["source"], "missing")
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM forecast_weather_cache").fetchone()[0], 0)

    def test_demo_local_mode_and_no_consent_never_call_network(self):
        demo = self.make_user("user-demo", demo=True, weather_consent=True,
                              location={"mode": "city", "city": "Girona"})
        local = self.make_user("user-local", weather_consent=True, location={"mode": "city", "city": "Lleida"})
        with mock.patch.object(weather, "http_get_json", side_effect=AssertionError("sense xarxa")):
            self.assertEqual(forecast.resolve_weather(self.conn, demo, T0)["source"], "synthetic")
            self.assertEqual(forecast.resolve_weather(self.conn, self.user, T0)["source"], "missing")
            with mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "synthetic"}):
                self.assertEqual(forecast.resolve_weather(self.conn, local, T0)["source"], "synthetic")
            with mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "off"}):
                self.assertEqual(forecast.resolve_weather(self.conn, local, T0)["source"], "missing")
                # ``off`` también gana a la rama sintética de las cuentas demo.
                self.assertEqual(forecast.resolve_weather(self.conn, demo, T0)["source"], "missing")
            self.assertEqual(forecast.resolve_weather(self.conn, demo, T0)["source"], "synthetic")

    def test_day_weather_reads_saved_predictions_only(self):
        self.assertIsNone(forecast.day_weather(self.conn, self.user))
        self.fill()
        forecast.issue(self.conn, self.user, T0, forecast.synthetic_weather(T0))
        saved = forecast.day_weather(self.conn, self.user, DAY0)
        self.assertEqual(saved["source"], "synthetic")
        self.assertIsNone(forecast.day_weather(self.conn, self.user, DAY0 - timedelta(days=5)))


class EvaluationTests(unittest.TestCase):
    def test_evaluation_is_reproducible_profile_split_and_adapts(self):
        result = evaluate.run_evaluation()
        generator.simulate_cohort.cache_clear()
        self.assertEqual(result, evaluate.run_evaluation())
        self.assertTrue(result["synthetic"])
        train, test = set(result["profiles"]["train"]), set(result["profiles"]["test"])
        self.assertTrue(train and test)
        self.assertFalse(train & test)
        for key in ("brier_model", "brier_frequency", "coverage"):
            self.assertTrue(0 <= result[key] <= 1, key)
        self.assertLess(result["brier_model"], result["brier_frequency"])
        self.assertGreater(result["auroc"], 0.5)
        self.assertEqual(len(result["adaptation"]), 2)
        population = sum(item["brier_population"] for item in result["adaptation"])
        personal = sum(item["brier_personal"] for item in result["adaptation"])
        self.assertLess(personal, population)
        report = evaluate.format_report(result)
        self.assertIn("sintètic", report)
        self.assertIn("AUROC", report)
        json.dumps(result)

    def test_default_output_survives_cp1252(self):
        raw = io.BytesIO()
        stream = io.TextIOWrapper(raw, encoding="cp1252", errors="strict", newline="")
        with mock.patch.object(sys, "stdout", stream):
            self.assertEqual(evaluate.main([]), 0)
            stream.flush()
        text = raw.getvalue().decode("cp1252")
        self.assertIn("AUROC", text)
        self.assertIn("personal", text)


class WeatherRouteTests(unittest.TestCase):
    PROFILE = {
        "complete": True, "disease": "ms", "timezone": "Europe/Madrid",
        "location": {"mode": "city", "city": "Barcelona"},
    }

    def setUp(self):
        from fastapi.testclient import TestClient

        from backend.app import create_app

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.client = self.enterContext(TestClient(create_app(Path(directory.name) / "dema.db")))
        # Sin red ni modos de entorno heredados: solo cuentas reales con consentimiento y ubicación.
        self.enterContext(mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "live"}))
        self.enterContext(mock.patch.object(weather, "http_get_json", side_effect=AssertionError("sense xarxa")))
        self.call("POST", "/auth/register", json={
            "alias": "DEMO-WCAST01", "password": "prova segura", "name": "Prova"})

    def call(self, method, route, status=200, **options):
        response = self.client.request(method, "/api/v1" + route, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def consent(self, health=True, weather_on=False):
        return self.call("PUT", "/consents", json={"health": health, "weather": weather_on, "research": False})

    def test_weather_requires_session_and_health_and_403_after_revocation(self):
        from fastapi.testclient import TestClient

        anonymous = self.enterContext(TestClient(self.client.app))
        self.assertEqual(anonymous.get("/api/v1/weather").status_code, 401)
        self.call("GET", "/weather", 403)  # registro sin consentimiento de salud
        self.consent()
        self.assertEqual(self.call("GET", "/weather")["source"], "missing")
        self.consent(health=False)
        self.call("GET", "/weather", 403)
        self.call("GET", "/predictions", 403)

    def test_weather_disabled_gives_missing_without_network(self):
        self.consent(weather_on=True)
        self.call("PUT", "/profile", json=self.PROFILE)
        self.consent(weather_on=False)  # revocar clima borra la ubicación y la caché
        result = self.call("GET", "/weather")
        self.assertEqual(result["source"], "missing")
        self.assertIsNone(result["provider"])
        self.assertIsNone(result["temperature_c"])

    def test_health_active_without_location_gives_missing_with_weather_consent(self):
        self.consent(weather_on=True)
        self.assertIsNone(self.call("GET", "/auth/session")["profile"].get("location"))
        result = self.call("GET", "/weather")
        self.assertEqual(result["source"], "missing")
        self.assertIsNone(result["valid_from"])
        self.call("GET", "/predictions")  # sigue respondiendo con salud activa


class SyntheticSourceGateTests(unittest.TestCase):
    """La fuente sintética no salta el consentimiento climático ni la ubicación (HTTP)."""

    def setUp(self):
        from fastapi.testclient import TestClient

        from backend.app import create_app

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.client = self.enterContext(TestClient(create_app(Path(directory.name) / "dema.db")))
        self.enterContext(mock.patch.object(weather, "http_get_json", side_effect=AssertionError("sense xarxa")))

    def call(self, method, route, status=200, **options):
        response = self.client.request(method, "/api/v1" + route, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def consent(self, weather_on):
        return self.call("PUT", "/consents", json={"health": True, "weather": weather_on, "research": False})

    def assert_missing(self):
        self.assertEqual(self.call("GET", "/weather")["source"], "missing")
        self.assertEqual(self.call("GET", "/predictions")["current"]["weather"]["source"], "missing")

    def test_demo_revoking_and_reactivating_weather_never_returns_synthetic(self):
        self.enterContext(mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "live"}))
        self.call("POST", "/auth/demo")
        self.assertEqual(self.call("GET", "/weather")["source"], "synthetic")
        self.assertEqual(self.call("GET", "/predictions")["current"]["weather"]["source"], "synthetic")
        self.consent(False)
        self.assert_missing()
        self.consent(True)  # reactivar clima no devuelve la ubicación: sigue sin clima
        self.assertIsNone(self.call("GET", "/auth/session")["profile"].get("location"))
        self.assert_missing()

    def test_fresh_demo_account_is_not_extreme_without_personal_labels(self):
        self.enterContext(mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "live"}))
        self.call("POST", "/auth/demo")
        state = self.call("GET", "/predictions")
        current = state["current"]
        self.assertEqual(state["model"]["label_count"], 0)
        self.assertEqual(current["data_sufficiency"]["level"], "preliminary")
        self.assertIsNotNone(current["score"])
        self.assertTrue(20 <= current["score"] <= round(SCORE_BOUNDS[1] * 100), current["score"])
        self.assertIsNotNone(current["target_window"])
        self.assertFalse(state["recent_crisis"])  # la crisis ficticia empezó hace 10 días
        self.assertLessEqual(len(current["factors"]), 3)
        self.assertEqual(current["type_scope"], "synthetic_demo")
        self.assertEqual(sum(item["share"] for item in current["episode_types"]), 100)
        self.assertEqual([item["share"] for item in current["episode_types"]],
                         [episode_types.synthetic_reference()["shares"][name] for name in episode_types.TYPES])

    def test_demo_opens_its_windows_when_seeded_just_after_midnight(self):
        today = date.fromisoformat(self.call("POST", "/auth/demo")["today"])
        for clock in (datetime(2000, 1, 1, 0, 0, 30), datetime(2000, 1, 1, 1, 0, 30)):
            local = clock.replace(year=today.year, month=today.month, day=today.day,
                                  tzinfo=ZoneInfo("Europe/Madrid")).astimezone(UTC)

            class Frozen(datetime):
                @classmethod
                def now(cls, tz=None):
                    return local

            with mock.patch("backend.demo.datetime", Frozen):
                self.call("POST", "/auth/demo")

    def test_synthetic_mode_respects_consent_and_location(self):
        self.enterContext(mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "synthetic"}))
        self.call("POST", "/auth/register", json={
            "alias": "DEMO-SYNTH01", "password": "prova segura", "name": "Prova"})
        self.consent(False)
        self.assert_missing()
        self.consent(True)  # consentimiento sin ubicación
        self.assert_missing()
        self.call("PUT", "/profile", json={
            "complete": True, "disease": "ms", "timezone": "Europe/Madrid", "location": {"mode": "city", "city": "Barcelona"}})
        self.assertEqual(self.call("GET", "/weather")["source"], "synthetic")
        self.consent(False)
        self.assert_missing()


class DiaryAvailabilityTests(unittest.TestCase):
    """Reloj real: microsegundos del diario y cobertura en la huella (HTTP)."""

    def setUp(self):
        from fastapi.testclient import TestClient

        from backend.app import create_app

        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.client = self.enterContext(TestClient(create_app(Path(directory.name) / "dema.db")))
        self.enterContext(mock.patch.dict(os.environ, {"DEMA_WEATHER_MODE": "live"}))
        self.session = self.call("POST", "/auth/register", json={
            "alias": "DEMO-DIARY01", "password": "prova segura", "name": "Prova"})
        self.call("PUT", "/consents", json={"health": True, "weather": False, "research": False})
        self.today = date.fromisoformat(self.session["today"])

    def call(self, method, route, status=200, **options):
        response = self.client.request(method, "/api/v1" + route, **options)
        self.assertEqual(response.status_code, status, response.text)
        return response.json() if response.content else None

    def save(self, offset, values):
        return self.call("PUT", f"/daily/{self.today - timedelta(days=offset)}", json={
            "values": values, "usual": False, "worsening": False})

    FULL = {"fatigue": 2, "sleep_quality": 1, "stress": 2, "activity": 1}

    def test_new_account_without_diary_gets_numeric_score_and_no_window(self):
        state = self.call("GET", "/predictions")
        current = state["current"]
        self.assertIsInstance(current["score"], int)
        self.assertTrue(0 <= current["score"] <= 100)
        self.assertIsNone(current["target_window"])
        self.assertEqual(current["data_sufficiency"], {"level": "insufficient", "coverage": 0.0, "label_count": 0})
        self.assertEqual(current["type_scope"], "unavailable")
        self.assertTrue(all(item["share"] is None and item["probability"] is None
                            for item in current["episode_types"]))
        self.assertEqual(state["pending"], [])
        self.assertEqual(state["model"]["label_count"], 0)
        exported = self.call("GET", "/export")["forecast"]
        self.assertEqual(exported["windows"], [])
        self.assertEqual(exported["predictions"], [])

    def test_entry_saved_a_moment_ago_is_available_to_the_next_emission(self):
        for offset in range(3):
            self.save(offset, self.FULL)
        current = self.call("GET", "/predictions")["current"]  # sin esperar al segundo siguiente
        self.assertIsNotNone(current["score"])
        self.assertEqual(current["data_sufficiency"]["coverage"], 0.43)

    def test_coverage_change_creates_a_revision_and_keeps_the_first_snapshot(self):
        for offset in range(3):
            self.save(offset, self.FULL)
        first = self.call("GET", "/predictions")["current"]
        self.assertEqual(first["data_sufficiency"]["coverage"], 0.43)
        self.assertEqual(self.call("GET", "/predictions")["current"]["id"], first["id"])  # sin cambios: misma revisión
        # Cuarto registro que solo aporta medication_change: el vector no cambia, la cobertura sí.
        self.save(3, {"medication_change": 1})
        second = self.call("GET", "/predictions")["current"]
        self.assertEqual(second["data_sufficiency"]["coverage"], 0.57)
        self.assertNotEqual(second["id"], first["id"])
        self.assertEqual(second["target_window"], first["target_window"])
        self.assertEqual(second["score"], first["score"])
        self.assertEqual(self.call("GET", "/predictions")["current"]["id"], second["id"])
        exported = self.call("GET", "/export")["forecast"]
        self.assertEqual(len(exported["windows"]), 1)
        self.assertEqual([p["id"] for p in exported["predictions"]], [first["id"], second["id"]])
        self.assertEqual([p["data_sufficiency"]["coverage"] for p in exported["predictions"]], [0.43, 0.57])


class HttpCrisisTests(unittest.TestCase):
    def test_marking_a_brot_over_http_raises_the_warning(self):
        from fastapi.testclient import TestClient

        from backend.app import create_app

        with tempfile.TemporaryDirectory() as directory:
            client = self.enterContext(TestClient(create_app(Path(directory) / "dema.db")))

            def call(method, route, status=200, **options):
                response = client.request(method, "/api/v1" + route, **options)
                self.assertEqual(response.status_code, status, response.text)
                return response.json() if response.content else None

            call("POST", "/auth/register", json={
                "alias": "DEMO-BROT01", "password": "prova segura", "name": "Prova"})
            call("PUT", "/consents", json={"health": True, "weather": False, "research": False})
            self.assertFalse(call("GET", "/predictions")["recent_crisis"])
            response = client.post("/api/v1/episodes", json={
                "start_at": (datetime.now(UTC) - timedelta(hours=2)).isoformat(), "symptoms": ["vision"],
                "intensity": 2, "impact": 2, "reported_type": "relapse", "type_source": "suspected",
                "crisis_signs": ["vision_loss"], "classification": "self_reported"})
            self.assertLess(response.status_code, 300, response.text)
            self.assertTrue(call("GET", "/predictions")["recent_crisis"])


class HttpFlowTests(unittest.TestCase):
    def test_predictions_and_outcomes_over_http_with_controlled_clock(self):
        from fastapi.testclient import TestClient

        from backend.app import create_app

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "dema.db"
            client = self.enterContext(TestClient(create_app(path)))

            def call(method, route, status=200, using=None, **options):
                response = (using or client).request(method, "/api/v1" + route, **options)
                self.assertEqual(response.status_code, status, response.text)
                return response.json() if response.content else None

            session = call("POST", "/auth/register", json={
                "alias": "DEMO-FCAST01", "password": "prova segura", "name": "Prova"})
            call("PUT", "/consents", json={"health": True, "weather": False, "research": False})
            today = date.fromisoformat(session["today"])
            for offset in range(4):
                call("PUT", f"/daily/{today - timedelta(days=offset)}", json={
                    "values": {"fatigue": 2, "sleep_quality": 1, "stress": 2, "activity": 1},
                    "usual": False, "worsening": False})
            start = datetime.now(UTC).replace(microsecond=0) + timedelta(minutes=1)
            clock = "backend.forecast.routes.utc_now"
            with mock.patch(clock, return_value=start):
                first = call("GET", "/predictions")
                self.assertEqual(call("GET", "/weather")["source"], "missing")
            current = first["current"]
            self.assertIsNotNone(current["score"])
            self.assertEqual(current["disclaimer"], DISCLAIMER)
            self.assertEqual(current["weather"]["source"], "missing")
            window = current["target_window"]
            self.assertEqual(datetime.fromisoformat(window["end_at"]) - datetime.fromisoformat(window["start_at"]),
                             timedelta(hours=24))
            with mock.patch(clock, return_value=start + timedelta(hours=1)):
                call("PUT", "/outcomes/" + window["id"], 409, json={"worsening": True})
            later = start + timedelta(hours=25)
            with mock.patch(clock, return_value=later):
                state = call("GET", "/predictions")
                self.assertIn(window["id"], [w["id"] for w in state["pending"]])
                call("PUT", "/outcomes/" + window["id"], 422, json={"worsening": "sí"})
                call("PUT", "/outcomes/" + window["id"], 422, json={})
                saved = call("PUT", "/outcomes/" + window["id"], json={"worsening": True})
                self.assertTrue(saved["worsening"])
                model = call("GET", "/predictions")["model"]
                self.assertEqual(model["label_count"], first["model"]["label_count"] + 1)
                call("PUT", "/outcomes/" + window["id"], json={"worsening": True})
                self.assertEqual(call("GET", "/predictions")["model"], model)

                other = self.enterContext(TestClient(create_app(path)))
                call("POST", "/auth/register", using=other, json={
                    "alias": "DEMO-FCAST02", "password": "prova segura", "name": "Altra"})
                call("PUT", "/consents", using=other, json={"health": True, "weather": False, "research": False})
                call("PUT", "/outcomes/" + window["id"], 404, using=other, json={"worsening": False})
                self.assertEqual(call("GET", "/predictions", using=other)["pending"], [])

                retracted = call("PUT", "/outcomes/" + window["id"], json={"worsening": None})
                self.assertIsNone(retracted["worsening"])
                self.assertEqual(call("GET", "/predictions")["model"], first["model"])


if __name__ == "__main__":
    unittest.main()
