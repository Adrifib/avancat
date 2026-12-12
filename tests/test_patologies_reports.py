"""Regression checks for cross-module report generation without relying on the seed."""
from datetime import date
import unittest
from unittest.mock import patch

from backend.core import catalog
from backend.reports import builder, render


class ReportDomains(unittest.TestCase):
    def test_isolated_disease_domains_and_pdf(self):
        day = {"date": "2026-11-30", "values": {"motor_change": 2, "vision": 1}}
        episode = {"id": "test", "start_at": "2026-11-30T12:00:00+00:00",
                   "symptoms": ["motor_change"], "crisis_signs": ["off_period"],
                   "intensity": 2, "impact": 2, "reported_type": "other", "infection": True}
        items = [catalog.item("motor_change", "Lentitud", "symptom", catalog.SEVERITY)]
        with patch.object(catalog, "catalog_for", return_value=items, create=True), \
                patch.object(catalog, "signs_for", return_value=[("off_period", "Període OFF")], create=True), \
                patch.object(catalog, "DISEASES", {"parkinson": "Parkinson"}, create=True):
            weekly = builder.weekly("ponent", date(2026, 11, 30), [day], [episode], "UTC", "parkinson")
            report = builder.crisis("ponent", episode, [day], "UTC", "parkinson")
        for data in (weekly, report):
            self.assertEqual(data["disease_label"], "Parkinson")
            self.assertEqual([row["label"] for row in data["rows"]], ["Lentitud"])
            self.assertNotIn("brot", str(data).lower())
            content = render.render({"data": data, "created_at": "2026-12-01T10:00:00Z", "id": "01234567"})
            self.assertTrue(content.startswith(b"%PDF"))
        self.assertEqual(report["episode"]["signs"], ["Període OFF"])
        self.assertEqual(report["episode"]["symptoms"], ["Lentitud"])
        legacy = builder.weekly("ponent", date(2026, 11, 30), [day], [], "UTC")
        self.assertEqual(legacy["disease"], "ms")
        self.assertEqual([row["id"] for row in legacy["rows"]], ["vision"])
