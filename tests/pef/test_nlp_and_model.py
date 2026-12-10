import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "pef"))

from pef.evaluate.scoring import brier_score, resolve_horizon, skill_score  # noqa: E402
from pef.model.hazard import fit_baseline, generate_forecast, load_announcements  # noqa: E402
from pef.nlp.pipeline import evaluate_labeled_examples, extract_events  # noqa: E402


class PefTests(unittest.TestCase):
    def test_announcement_extraction_prefers_precision(self):
        events = extract_events(
            {
                "title": "Launch",
                "text": "Jane Example announced her candidacy for president and is running for president in 2028.",
                "url": "https://example.test/a",
                "published_at": "2026-06-01",
            },
            [{"id": "jane-example", "name": "Jane Example", "aliases": []}],
        )
        self.assertTrue(any(e.event_type == "formal_presidential_announcement" for e in events))

        endorsement = extract_events(
            {
                "text": "Jane Example announced support for Other Person's presidential campaign.",
                "url": "https://example.test/b",
                "published_at": "2026-06-01",
            },
            [{"id": "jane-example", "name": "Jane Example", "aliases": []}],
        )
        self.assertTrue(any(e.event_type == "endorsement" for e in endorsement))
        self.assertFalse(any(e.event_type == "formal_presidential_announcement" for e in endorsement))

    def test_labeled_fixtures_produce_scores(self):
        fixtures = json.loads((ROOT / "data/pef/nlp/labeled-fixtures.json").read_text(encoding="utf-8"))
        report = evaluate_labeled_examples(fixtures["examples"])
        self.assertGreaterEqual(report["precision"], 0.5)
        self.assertIn("f1", report)

    def test_baseline_and_forecast_coherent(self):
        fit = fit_baseline(load_announcements())
        self.assertGreater(fit.n, 10)
        seed = json.loads((ROOT / "data/pef/candidates/2028-seed.json").read_text(encoding="utf-8"))
        forecast = generate_forecast(seed["candidates"], as_of="2026-12-10", fit=fit)
        self.assertAlmostEqual(
            forecast["pAnnouncementInHorizon"] + forecast["pNoAnnouncementInHorizon"],
            1.0,
            places=5,
        )
        self.assertGreaterEqual(sum(c["pNext"] for c in forecast["candidates"]), 0.0)
        self.assertLessEqual(sum(c["pNext"] for c in forecast["candidates"]), 1.0 + 1e-6)
        # Sparse early-cycle forecasts may leave median undefined.
        if forecast["pAnnouncementInHorizon"] < 0.5:
            self.assertIsNone(forecast["medianDate"])

    def test_scoring_helpers(self):
        self.assertAlmostEqual(brier_score([(0.7, 1), (0.2, 0)]), ((0.3**2) + (0.2**2)) / 2)
        self.assertEqual(skill_score(0.1, 0.2), 0.5)
        pending = resolve_horizon("2026-01-01", 30, 0.4, None, "2026-01-10")
        self.assertEqual(pending["status"], "pending")
        hit = resolve_horizon("2026-01-01", 30, 0.4, "2026-01-15", "2026-02-10")
        self.assertEqual(hit["outcome"], 1)
        miss = resolve_horizon("2026-01-01", 30, 0.4, None, "2026-02-10")
        self.assertEqual(miss["outcome"], 0)


if __name__ == "__main__":
    unittest.main()
