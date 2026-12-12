"""Proves de l'índex personal i l'aïllament de les finestres per patologia."""

from datetime import date, datetime, timedelta
from unittest import mock

from fastapi import HTTPException

from backend import forecast
from backend.core import catalog
from backend.forecast import routes, service

from test_community import Base
from test_forecast import T0, ForecastCase, entry

DISEASES = ("alzheimer", "parkinson", "als", "huntington", "duchenne", "mg", "sma")


class DiseaseForecastTests(ForecastCase):
    def symptom(self, disease):
        ms_ids = {item["id"] for item in catalog.catalog_for("ms")}
        return next(item for item in catalog.catalog_for(disease)
                    if item["category"] == "symptom" and item["kind"] == "ordinal" and item["id"] not in ms_ids)

    def record(self, age, values, **kwargs):
        return {**entry(age, **kwargs), "values": values}

    def series(self, key, recent=3, baseline=0):
        return [self.record(age, {key: recent if age < 3 else baseline}) for age in range(14)]

    def test_seven_catalogs_compare_each_users_own_symptoms(self):
        for disease in DISEASES:
            with self.subTest(disease=disease):
                symptom = self.symptom(disease)
                key = symptom["id"]
                user = self.make_user(disease, disease=disease, demo=True, prior_frequency="weekly")
                self.days[disease] = self.series(key)
                for record in self.days[disease]:
                    record["values"]["__foreign_symptom__"] = 3
                    record["values"]["infection"] = 1
                self.episodes[disease] = [{"start_at": T0.isoformat(), "crisis_signs": ["legacy"]}]
                with mock.patch.object(service, "serving_prior", side_effect=AssertionError):
                    state = forecast.forecast_state(self.conn, user, T0, forecast.synthetic_weather(T0))
                current = state["current"]
                self.assertEqual(current["score"], 100)
                self.assertEqual(current["score_kind"], "index")
                self.assertEqual(current["model_source"], "personal_diary")
                self.assertEqual(current["episode_types"], [])
                self.assertEqual(current["type_scope"], "unavailable")
                self.assertEqual(current["weather"]["source"], "missing")
                self.assertFalse(state["recent_crisis"])
                self.assertIn("No és una probabilitat", current["disclaimer"])
                self.assertEqual(current["factors"], [
                    {"id": key, "label": symptom["label"], "contribution": 100.0},
                ])
                self.assertEqual(set(self.windows(user)[0]["features"]), {key})

                other = self.make_user(f"{disease}-other", disease=disease)
                cold = forecast.issue(self.conn, other, T0)
                self.assertEqual(cold["data_sufficiency"]["level"], "insufficient")
                self.assertIsNone(cold["score"])
                self.assertIsNone(cold["target_window"])
                self.assertEqual(self.windows(other), [])
                self.days[other["id"]] = self.series(key, recent=3, baseline=3)
                stable = forecast.issue(self.conn, other, T0)
                self.assertEqual(stable["score"], 0)
                self.assertEqual(stable["factors"], [])

    def test_persistence_can_raise_index_without_a_rising_trend(self):
        disease = "alzheimer"
        user = self.make_user("own-alz", disease=disease)
        key = self.symptom(disease)["id"]
        self.days[user["id"]] = [self.record(age, {key: 3 if age < 7 else 0}) for age in range(14)]
        prediction = forecast.issue(self.conn, user, T0)
        self.assertEqual(prediction["score"], 67)
        feature = self.windows(user)[0]["features"][key]
        self.assertEqual(feature, {"baseline": 0, "persistence": 1, "trend": 0})

    def test_future_edits_and_mixed_records_cannot_complete_a_series(self):
        disease = "mg"
        user = self.make_user("own-mg", disease=disease)
        key = self.symptom(disease)["id"]
        days = self.series(key)
        days[0]["updated_at"] = (T0 + timedelta(microseconds=1)).isoformat()
        days.append(self.record(-1, {key: 3}, created=T0 - timedelta(hours=1)))
        self.days[user["id"]] = days
        cold = forecast.issue(self.conn, user, T0)
        self.assertIsNone(cold["score"])
        self.assertIn(key, cold["missing_inputs"])
        # Un registre amb el mateix ID de símptoma, però etiquetat amb una altra patologia.
        days[0]["disease"] = "ms"
        self.assertIsNone(forecast.issue(self.conn, user, T0 + timedelta(seconds=1))["score"])
        days[0]["disease"] = disease
        days[0]["values"][key] = None
        days[0]["usual"] = True
        self.assertIsNone(forecast.issue(self.conn, user, T0 + timedelta(seconds=1))["score"])

    def test_window_freezes_and_only_accepts_later_explicit_labels_for_its_patient_and_disease(self):
        disease = "parkinson"
        user = self.make_user("own-pk", disease=disease)
        key = self.symptom(disease)["id"]
        self.days[user["id"]] = self.series(key)
        instant = T0.replace(microsecond=246_810)
        first = forecast.issue(self.conn, user, instant)
        window = first["target_window"]
        self.assertEqual(datetime.fromisoformat(window["start_at"]), instant)
        end = datetime.fromisoformat(window["end_at"])
        self.assertEqual(end - instant, timedelta(hours=24))
        self.days[user["id"]][0] = self.record(0, {key: 0}, updated=T0 + timedelta(hours=1))
        self.assertEqual(forecast.issue(self.conn, user, T0 + timedelta(hours=2)), first)
        other = self.make_user("other-pk", disease=disease)
        for viewer, at, status in (
            (user, end - timedelta(microseconds=1), 409),
            (other, end, 404),
            ({**user, "profile": {**user["profile"], "disease": "als"}}, end, 404),
        ):
            with self.subTest(status=status), self.assertRaises(HTTPException) as error:
                forecast.save_outcome(self.conn, viewer, window["id"], True, at)
            self.assertEqual(error.exception.status_code, status)
        self.assertEqual(forecast.forecast_state(self.conn, user, end)["pending"][0]["id"], window["id"])
        self.assertIsNone(forecast.issue(self.conn, user, end)["target_window"])
        forecast.save_outcome(self.conn, user, window["id"], False, end + timedelta(hours=1))
        self.assertEqual(forecast.forecast_state(self.conn, user, end)["outcomes"], [])
        self.days[user["id"]].append(self.record(-1, {key: 3}, created=end + timedelta(hours=1)))
        later = forecast.forecast_state(self.conn, user, end + timedelta(hours=1))
        self.assertEqual(later["outcomes"][0]["worsening"], False)
        self.assertEqual(later["model"]["label_count"], 0)
        self.assertGreaterEqual(datetime.fromisoformat(later["current"]["target_window"]["start_at"]), end)
        exported = forecast.export_data(self.conn, user["id"])
        self.assertEqual(exported["predictions"][0], first)
        self.assertEqual(len(exported["windows"]), 2)
        self.assertIsNone(exported["model"])

    def test_ms_preserves_baseline_and_crisis_without_reusing_foreign_outcomes(self):
        user = self.make_user("own-ms", disease="ms", demo=True, baseline={"fatigue": 3})
        self.fill(user, fatigue=3)
        self.episodes[user["id"]] = [{"start_at": T0.isoformat(), "reported_type": "relapse"}]
        state = forecast.forecast_state(self.conn, user, T0)
        current = state["current"]
        self.assertTrue(state["recent_crisis"])
        self.assertEqual(current["model_version"], forecast.MODEL_VERSION)
        self.assertEqual(current["type_scope"], "synthetic_demo")
        self.assertEqual(self.windows(user)[0]["features"]["fatigue"], 0)
        end = T0 + timedelta(days=1)
        forecast.save_outcome(self.conn, user, current["target_window"]["id"], True, end)
        self.assertEqual(forecast.forecast_state(self.conn, user, T0)["model"]["label_count"], 0)
        self.assertEqual(forecast.forecast_state(self.conn, user, end)["model"]["label_count"], 1)

        disease = "sma"
        migrated = {**user, "profile": {**user["profile"], "disease": disease}}
        self.days[user["id"]] = self.series(self.symptom(disease)["id"])
        within = forecast.forecast_state(self.conn, migrated, T0 + timedelta(hours=1))
        self.assertIsNone(within["current"]["target_window"])
        self.assertFalse(within["recent_crisis"])
        self.assertEqual(forecast.forecast_state(self.conn, migrated, end)["outcomes"], [])


class DiseaseForecastHttpTests(Base):
    def test_registration_diary_episode_and_forecast_history_for_every_catalog(self):
        ms_ids = catalog.ids_for("ms")
        for index, disease in enumerate(("ms", *DISEASES)):
            with self.subTest(disease=disease):
                client = self.open_client()
                session = self.register(f"DEMO-PREV{index}", f"boira_{index}", client=client).json()
                self.complete_patient_profile(disease, client=client)
                items = self.call("GET", "/catalog", client=client).json()
                symptom = next(item for item in items if item["category"] == "symptom"
                               and item["kind"] == "ordinal"
                               and (item["id"] == "vision" if disease == "ms" else item["id"] not in ms_ids))
                key = symptom["id"]
                sign, _ = catalog.signs_for(disease)[0]
                cold = self.call("GET", "/predictions", client=client).json()["current"]
                self.assertEqual(cold["data_sufficiency"]["level"], "insufficient")
                self.assertIsNone(cold["target_window"])
                if disease == "ms":
                    self.assertIsInstance(cold["score"], int)
                else:
                    self.assertIsNone(cold["score"])

                today = date.fromisoformat(session["today"])
                days = {}
                for age in range(13, -1, -1):
                    day = (today - timedelta(days=age)).isoformat()
                    values = {key: 3 if age < 3 else 0}
                    saved = self.call("PUT", f"/daily/{day}", client=client, json={"values": values}).json()
                    days[day] = saved
                latest = datetime.fromisoformat(days[today.isoformat()]["updated_at"])
                episode = self.call("POST", "/episodes", client=client, json={
                    "start_at": (latest - timedelta(hours=2)).isoformat(),
                    "end_at": (latest - timedelta(hours=1)).isoformat(),
                    "symptoms": [key], "intensity": 2, "impact": 1, "crisis_signs": [sign],
                    "classification": "self_reported",
                    "reported_type": "relapse" if disease == "ms" else "other", "type_source": "self_reported",
                }).json()
                self.assertEqual(self.call("GET", "/daily", client=client).json()["entries"],
                                 list(reversed(days.values())))
                self.assertEqual(self.call("GET", "/episodes", client=client).json(), [episode])

                issued_at = datetime.fromisoformat(episode["recorded_at"])
                with mock.patch.object(routes, "utc_now", return_value=issued_at):
                    state = self.call("GET", "/predictions", client=client).json()
                prediction = state["current"]
                self.assertEqual(prediction["data_sufficiency"]["level"], "preliminary")
                self.assertEqual(state["recent_crisis"], disease == "ms")
                if disease == "ms":
                    self.assertEqual(prediction["model_source"], "synthetic_population")
                    self.assertIsInstance(prediction["score"], int)
                else:
                    self.assertEqual(prediction["model_source"], "personal_diary")
                    self.assertEqual(prediction["score_kind"], "index")
                    self.assertEqual(prediction["score"], 100)
                    self.assertEqual(prediction["episode_types"], [])
                    self.assertEqual(prediction["factors"],
                                     [{"id": key, "label": symptom["label"], "contribution": 100.0}])

                window = prediction["target_window"]
                end = datetime.fromisoformat(window["end_at"])
                with mock.patch.object(routes, "utc_now", return_value=end):
                    pending = self.call("GET", "/predictions", client=client).json()["pending"]
                    self.assertEqual([row["id"] for row in pending], [window["id"]])
                    outcome = self.call("PUT", f"/outcomes/{window['id']}", client=client,
                                        json={"worsening": False}).json()
                    closed = self.call("GET", "/predictions", client=client).json()
                self.assertEqual(closed["outcomes"], [outcome])
                self.assertEqual(closed["model"]["label_count"], 1 if disease == "ms" else 0)
                exported = self.call("GET", "/export", client=client).json()["forecast"]
                self.assertEqual(exported["predictions"][0], prediction)
