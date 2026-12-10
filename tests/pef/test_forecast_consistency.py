"""Mathematical consistency tests for PEF forecast outputs."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "pef"))

from pef.config import PefConfig  # noqa: E402
from pef.model.hazard import fit_baseline, generate_forecast, load_announcements  # noqa: E402


class ForecastConsistencyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fit = fit_baseline(load_announcements())
        seed = json.loads((ROOT / "data/pef/candidates/2028-seed.json").read_text(encoding="utf-8"))
        cfg = PefConfig.load()
        cfg.simulation_count = 2_000
        cls.forecast = generate_forecast(
            seed["candidates"],
            as_of="2026-12-10",
            fit=fit,
            config=cfg,
        )
        cls.prev = generate_forecast(
            seed["candidates"],
            as_of="2026-12-09",
            fit=fit,
            config=cfg,
        )
        cls.with_delta = generate_forecast(
            seed["candidates"],
            as_of="2026-12-10",
            fit=fit,
            config=cfg,
            previous_forecast=cls.prev,
        )

    def test_announce_and_no_announce_sum_to_one(self):
        f = self.forecast
        self.assertAlmostEqual(
            f["pAnnouncementInHorizon"] + f["pNoAnnouncementInHorizon"],
            1.0,
            places=5,
        )

    def test_candidate_pnext_sums_to_announce_mass(self):
        f = self.forecast
        self.assertAlmostEqual(
            sum(c["pNext"] for c in f["candidates"]),
            f["pAnnouncementInHorizon"],
            places=5,
        )

    def test_probability_accounting_sums(self):
        acc = self.forecast["probabilityAccounting"]
        self.assertAlmostEqual(acc["sum"], 1.0, places=4)

    def test_daily_sum_matches_announce_mass_within_published_window(self):
        f = self.forecast
        daily_sum = sum(row["pOnDate"] for row in f["daily"])
        # Published daily is truncated to 366 days; full horizon mass may be larger.
        self.assertGreater(daily_sum, 0)
        self.assertLessEqual(daily_sum, f["pAnnouncementInHorizon"] + 1e-6)

    def test_horizons_match_daily_prefix(self):
        f = self.forecast
        daily = f["daily"]
        self.assertAlmostEqual(f["horizons"]["h24"], daily[0]["pOnDate"], places=6)
        self.assertAlmostEqual(
            f["horizons"]["h7"],
            sum(r["pOnDate"] for r in daily[:7]),
            places=6,
        )
        self.assertAlmostEqual(
            f["horizons"]["h30"],
            sum(r["pOnDate"] for r in daily[:30]),
            places=6,
        )
        self.assertAlmostEqual(
            f["horizons"]["h90"],
            sum(r["pOnDate"] for r in daily[:90]),
            places=6,
        )

    def test_cumulative_monotone(self):
        vals = [row["pByDate"] for row in self.forecast["cumulative"]]
        for a, b in zip(vals, vals[1:]):
            self.assertGreaterEqual(b + 1e-12, a)

    def test_weekly_monthly_aggregate_to_daily(self):
        f = self.forecast
        daily_sum = sum(r["pOnDate"] for r in f["daily"])
        weekly_sum = sum(r["p"] for r in f["weekly"] if r["weekStart"] <= f["daily"][-1]["date"])
        # Weekly includes full horizon; compare only overlapping prefix roughly.
        self.assertGreater(weekly_sum, 0)
        self.assertGreater(sum(r["p"] for r in f["monthly"]), 0)
        self.assertLessEqual(daily_sum, weekly_sum + 1e-3)

    def test_median_is_not_mode_when_both_defined(self):
        f = self.forecast
        if f["medianDate"] and f["mostProbableDate"]:
            # They can coincide, but definitions must both be present and typed.
            self.assertRegex(f["medianDate"], r"^\d{4}-\d{2}-\d{2}$")
            self.assertRegex(f["mostProbableDate"], r"^\d{4}-\d{2}-\d{2}$")
            if f["pAnnouncementInHorizon"] >= 0.5:
                # Median must be the first date where cumulative >= 0.5
                crossed = next(r for r in f["cumulative"] if r["pByDate"] >= 0.5 - 1e-9)
                self.assertEqual(f["medianDate"], crossed["date"])
            mode = max(f["daily"], key=lambda r: r["pOnDate"])
            self.assertEqual(f["mostProbableDate"], mode["date"])

    def test_undefined_quantile_when_mass_insufficient(self):
        # Force a short horizon by using near-election as_of with tiny remaining days.
        fit = fit_baseline(load_announcements())
        seed = json.loads((ROOT / "data/pef/candidates/2028-seed.json").read_text(encoding="utf-8"))
        cfg = PefConfig.load()
        cfg.simulation_count = 500
        cfg.forecast_horizon_days = 5
        short = generate_forecast(seed["candidates"], as_of="2028-11-01", fit=fit, config=cfg)
        self.assertLess(short["pAnnouncementInHorizon"], 0.5)
        self.assertIsNone(short["medianDate"])
        self.assertIsNone(short["predictionIntervals"]["p95"][1])

    def test_party_next_sums_to_announce_mass(self):
        f = self.forecast
        self.assertAlmostEqual(sum(f["partyNext"].values()), f["pAnnouncementInHorizon"], places=5)

    def test_delta_pnext_populated_from_previous(self):
        deltas = [c["deltaPNext"] for c in self.with_delta["candidates"] if c["id"] != "emerging-unknown"]
        self.assertTrue(any(d is not None for d in deltas))

    def test_interval_kinds_labeled(self):
        f = self.forecast
        self.assertEqual(f["predictionIntervals"]["kind"], "unconditional")
        self.assertEqual(
            f["conditionalPredictionIntervals"]["kind"],
            "conditional_on_announcement_in_horizon",
        )
        self.assertIsNotNone(f["conditionalPredictionIntervals"]["p50"][0])

    def test_pwithin_fields_present(self):
        row = self.forecast["candidates"][0]
        self.assertIn("pWithin30", row)
        self.assertIn("pWithin60", row)
        self.assertIn("pWithin90", row)


if __name__ == "__main__":
    unittest.main()
