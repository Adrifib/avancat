"""Pruebas unitarias del desglose por tipo (``dema-types-sim-1``).

Sustituyen a las de ``dema-types-lit-1`` (reglas por síntomas y priors de literatura), que el
contrato «Revisión del predictor tras PR #4» retiró.
"""
import unittest
from datetime import datetime, timedelta, timezone

from backend.forecast import episode_types as types

NOW = datetime(2026, 6, 1, 12, tzinfo=timezone.utc)


def report(kind="relapse", source="clinician_reported", start_days=10, hours=48, recorded=None, updated=None,
           symptoms=("vision",)):
    start = NOW - timedelta(days=start_days)
    end = start + timedelta(hours=hours) if hours is not None else None
    recorded = recorded if recorded is not None else (end or start) + timedelta(hours=1)
    return {
        "start_at": start.isoformat(), "end_at": end.isoformat() if end else None,
        "symptoms": list(symptoms), "intensity": 3, "impact": 3, "infection": None,
        "classification": "self_reported", "symptom_change": "new",
        "reported_type": kind, "type_source": source,
        "recorded_at": recorded.isoformat(), "updated_at": (updated or recorded).isoformat(),
    }


class EligibilityTests(unittest.TestCase):
    def test_only_closed_clinician_reports_known_at_as_of(self):
        self.assertTrue(types.is_eligible(report(), NOW))
        self.assertTrue(types.is_eligible(report(kind="other"), NOW))
        for source in ("suspected", "self_reported", None):
            self.assertFalse(types.is_eligible(report(source=source), NOW), source)
        self.assertFalse(types.is_eligible(report(kind=None), NOW))
        self.assertFalse(types.is_eligible(report(kind="unknown"), NOW))
        self.assertFalse(types.is_eligible(report(hours=None), NOW))  # abierto
        self.assertFalse(types.is_eligible(report(recorded=NOW + timedelta(seconds=1)), NOW))
        self.assertFalse(types.is_eligible(report(updated=NOW + timedelta(seconds=1)), NOW))
        self.assertFalse(types.is_eligible(report(start_days=1, hours=48), NOW))  # termina en el futuro
        legacy = {**report(), "recorded_at": None, "updated_at": None}
        self.assertFalse(types.is_eligible(legacy, NOW))
        self.assertFalse(types.is_eligible({**report(), "recorded_at": "no és una data"}, NOW))
        self.assertFalse(types.is_eligible(None, NOW))

    def test_symptoms_never_decide_the_type(self):
        # Mismos síntomas «focales», distinto origen: solo cuenta la valoración comunicada.
        focal = ("vision", "weakness", "sensory", "mobility")
        suspected = report(source="suspected", symptoms=focal)
        reported = report(kind="fatigue", symptoms=focal)
        counts = types.diary_counts([suspected, reported], NOW)
        self.assertEqual(counts, {"relapse": 0, "pseudo": 0, "fatigue": 1})
        self.assertFalse(hasattr(types, "classify_episode"))
        self.assertFalse(hasattr(types, "LITERATURE_PRIOR"))

    def test_counts_are_descriptive_and_ignore_other(self):
        episodes = [report(), report(), report(kind="pseudo"), report(kind="other")]
        self.assertEqual(types.diary_counts(episodes, NOW), {"relapse": 2, "pseudo": 1, "fatigue": 0})
        self.assertEqual(types.diary_counts([], NOW), {"relapse": 0, "pseudo": 0, "fatigue": 0})
        self.assertEqual(types.diary_counts(None, NOW), {"relapse": 0, "pseudo": 0, "fatigue": 0})


class SyntheticReferenceTests(unittest.TestCase):
    def test_reference_is_reproducible_and_sums_to_100(self):
        first = types.synthetic_reference()
        self.assertEqual(first, types.synthetic_reference(types.SIM_SEED, types.SIM_EPISODES))
        self.assertEqual(first["seed"], 2026)
        self.assertEqual(first["n"], 60)
        self.assertEqual(sum(first["counts"].values()), 60)
        self.assertEqual(sum(first["shares"].values()), 100)
        self.assertIn("simulades", first["source"])
        other = types.synthetic_reference(7)
        self.assertEqual(sum(other["shares"].values()), 100)

    def test_largest_remainder_breaks_ties_in_fixed_order(self):
        self.assertEqual(types._largest_remainder({"relapse": 1, "pseudo": 1, "fatigue": 1}, 3),
                         {"relapse": 34, "pseudo": 33, "fatigue": 33})

    def test_joint_probability_uses_exact_fraction_and_half_up(self):
        self.assertEqual(types.joint_probability(50, 21, 60), 18)   # 17,5 -> 18
        self.assertEqual(types.joint_probability(47, 20, 60), 16)   # 15,67 -> 16
        self.assertIsNone(types.joint_probability(None, 20, 60))
        self.assertIsNone(types.joint_probability(50, 20, 0))


class OutputTests(unittest.TestCase):
    def test_scope_follows_demo_flag_only(self):
        self.assertEqual(types.type_scope({"demo": True}), "synthetic_demo")
        self.assertEqual(types.type_scope({"demo": False, "profile": {"diagnosis": "rrms"}}), "unavailable")
        self.assertEqual(types.type_scope({"demo": 1}), "unavailable")  # solo True explícito
        self.assertEqual(types.type_scope(None), "unavailable")

    def test_unavailable_rows_are_null_and_demo_rows_are_simulated(self):
        episodes = [report(), report(kind="fatigue", source="suspected")]
        hidden = types.episode_types("unavailable", 60, episodes, NOW)
        self.assertEqual([row["id"] for row in hidden], ["relapse", "pseudo", "fatigue"])
        for row in hidden:
            self.assertEqual(set(row), {"id", "label", "share", "probability", "confidence_level", "diary_episodes"})
            self.assertIsNone(row["share"])
            self.assertIsNone(row["probability"])
            self.assertEqual(row["confidence_level"], "low")
        self.assertEqual([row["diary_episodes"] for row in hidden], [1, 0, 0])

        reference = types.synthetic_reference()
        demo = types.episode_types("synthetic_demo", 60, episodes, NOW)
        self.assertEqual([row["share"] for row in demo], [reference["shares"][name] for name in types.TYPES])
        self.assertLessEqual(abs(sum(row["probability"] for row in demo) - 60), 1)
        self.assertEqual([row["diary_episodes"] for row in demo], [1, 0, 0])
        # Los recuentos del diario no mueven la referencia simulada.
        self.assertEqual([row["share"] for row in types.episode_types("synthetic_demo", 60, [], NOW)],
                         [row["share"] for row in demo])


if __name__ == "__main__":
    unittest.main()
