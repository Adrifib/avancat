import unittest
from datetime import datetime, timedelta, timezone

from backend.forecast.episode_types import (
    LITERATURE_PRIOR,
    TYPES,
    base_confidence,
    classify_episode,
    diary_counts,
    episode_types,
)

NOW = datetime(2026, 6, 1, 12, tzinfo=timezone.utc)
NEUTRAL = {}


def episode(symptoms, hours=48, infection=None, days_ago=10):
    start = NOW - timedelta(days=days_ago)
    return {"start_at": start.isoformat(), "end_at": (start + timedelta(hours=hours)).isoformat(),
            "symptoms": symptoms, "infection": infection}


def shares(features=NEUTRAL, profile=None, episodes=(), probability=50, confidence=50):
    result = episode_types(features, profile or {}, list(episodes), NOW, probability, confidence)
    return {item["id"]: item for item in result}, result


class EpisodeTypeTests(unittest.TestCase):
    def test_neutral_day_returns_literature_prior(self):
        by_id, result = shares()
        for name in TYPES:
            self.assertEqual(by_id[name]["share"], round(100 * LITERATURE_PRIOR[name]))
        self.assertEqual(sum(item["share"] for item in result), 100)
        self.assertEqual(result[0]["id"], "fatigue")  # ordenado de más a menos probable

    def test_probability_is_episode_probability_times_share(self):
        by_id, _ = shares(probability=40)
        self.assertEqual(by_id["fatigue"]["probability"], 20)

    def test_signals_move_the_right_type(self):
        self.assertEqual(shares({"infection": 1.0})[1][0]["id"], "pseudo")
        self.assertEqual(shares({"symptoms": 0.8, "recent_worsening": 1.0, "infection": 0.0})[1][0]["id"], "relapse")
        self.assertEqual(shares({"fatigue": 0.6, "fatigue_trend": 0.4})[1][0]["id"], "fatigue")

    def test_survey_diagnosis_lowers_relapse_in_progressive_forms(self):
        rrms = shares(profile={"diagnosis": "rrms"})[0]["relapse"]["share"]
        ppms = shares(profile={"diagnosis": "ppms"})[0]["relapse"]["share"]
        self.assertLess(ppms, rrms)
        hot = shares(profile={"heat_sensitivity": 3})[0]["pseudo"]["share"]
        self.assertGreater(hot, shares()[0]["pseudo"]["share"])

    def test_diary_episodes_correct_the_prior(self):
        relapses = [episode(["vision"], hours=72, days_ago=d) for d in (5, 40, 90)]
        by_id, _ = shares(episodes=relapses)
        self.assertGreater(by_id["relapse"]["share"], round(100 * LITERATURE_PRIOR["relapse"]))
        self.assertEqual(by_id["relapse"]["diary_episodes"], 3)
        self.assertGreater(by_id["relapse"]["confidence"], shares()[0]["relapse"]["confidence"])

    def test_classification_rules(self):
        self.assertEqual(classify_episode(episode(["weakness"], hours=48)), "relapse")
        self.assertEqual(classify_episode(episode(["weakness"], hours=6)), "pseudo")
        self.assertEqual(classify_episode(episode(["weakness"], infection=True)), "pseudo")
        self.assertEqual(classify_episode(episode(["fatigue"])), "fatigue")
        old = episode(["vision"], days_ago=400)
        self.assertEqual(sum(diary_counts([old], NOW).values()), 0)
        future = episode(["vision"], days_ago=-1)
        self.assertEqual(sum(diary_counts([future], NOW).values()), 0)

    def test_confidence_grows_with_evidence(self):
        low = base_confidence(0.3, 0, 6, 12)
        high = base_confidence(1.0, 5, 0, 12)
        self.assertLess(low, high)
        self.assertTrue(10 <= low <= 95 and 10 <= high <= 95)


if __name__ == "__main__":
    unittest.main()
