"""Regression: historical forecasts must use cycle-specific election dates."""

from __future__ import annotations

import sys
import unittest
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "pef"))

from pef.evaluate.backtest import checkpoint_dates, pool_for_checkpoint, run_corrected_backtest  # noqa: E402
from pef.model.hazard import (  # noqa: E402
    ELECTION_DATES,
    config_for_cycle,
    fit_baseline,
    generate_forecast,
    load_announcements,
)


class HistoricalElectionDateTests(unittest.TestCase):
    def test_config_for_cycle_maps_known_elections(self):
        for cycle in (1972, 2008, 2016, 2020, 2024):
            cfg = config_for_cycle(cycle, simulation_count=100)
            self.assertEqual(cfg.election_cycle, cycle)
            self.assertEqual(cfg.election_date, ELECTION_DATES[cycle])
            self.assertNotEqual(cfg.election_date, ELECTION_DATES[2028])

    def test_forecast_days_to_election_use_historical_date(self):
        announcements = load_announcements()
        fit = fit_baseline(
            [r for r in announcements if int(r["cycle"]) != 2016],
            exclude_cycles={2016},
            use_published_mean_prior=False,
        )
        for cycle in (1972, 2008, 2016, 2020, 2024):
            cfg = config_for_cycle(cycle, simulation_count=400)
            as_of = date.fromisoformat(ELECTION_DATES[cycle]) - timedelta(days=400)
            pool = [
                {
                    "id": "test-cand",
                    "name": "Test Candidate",
                    "party": "D",
                    "office": "U.S. Senator",
                    "status": "monitoring",
                    "features": {"coverage_score": 0.35},
                }
            ]
            forecast = generate_forecast(
                pool,
                as_of=as_of.isoformat(),
                config=cfg,
                fit=fit,
                announcement_sequence=1,
            )
            election = date.fromisoformat(ELECTION_DATES[cycle])
            self.assertEqual(cfg.election_date, ELECTION_DATES[cycle])
            self.assertEqual((election - as_of).days, 400)
            # Published daily is truncated, but dates must stay in the historical cycle window.
            last = date.fromisoformat(forecast["daily"][-1]["date"])
            self.assertLessEqual(last, election)
            self.assertLess(last.year, 2028)
            if forecast.get("medianDate"):
                self.assertLessEqual(date.fromisoformat(forecast["medianDate"]), election)

    def test_wrong_2028_config_produces_farther_horizon(self):
        announcements = load_announcements()
        fit = fit_baseline(announcements, use_published_mean_prior=False)
        cycle = 2008
        as_of = date.fromisoformat(ELECTION_DATES[cycle]) - timedelta(days=400)
        pool = [
            {
                "id": "test-cand",
                "name": "Test Candidate",
                "party": "R",
                "office": "Governor",
                "status": "monitoring",
                "features": {"coverage_score": 0.35},
            }
        ]
        wrong_cfg = config_for_cycle(2028, simulation_count=300)
        right_cfg = config_for_cycle(cycle, simulation_count=300)
        wrong = generate_forecast(
            pool,
            as_of=as_of.isoformat(),
            config=wrong_cfg,
            fit=fit,
        )
        right = generate_forecast(
            pool,
            as_of=as_of.isoformat(),
            config=right_cfg,
            fit=fit,
        )
        wrong_dte = (date.fromisoformat(wrong_cfg.election_date) - as_of).days
        right_dte = (date.fromisoformat(right_cfg.election_date) - as_of).days
        self.assertGreater(wrong_dte, right_dte + 1000)
        # Wrong config points timing mass far into the future relative to 2008.
        if wrong.get("expectedAnnouncementDate") and right.get("expectedAnnouncementDate"):
            self.assertGreater(
                date.fromisoformat(wrong["expectedAnnouncementDate"]),
                date.fromisoformat(right["expectedAnnouncementDate"]),
            )

    def test_checkpoints_independent_of_announcement_dates(self):
        for cycle in (1972, 2008, 2016, 2020, 2024):
            dates = checkpoint_dates(cycle)
            election = date.fromisoformat(ELECTION_DATES[cycle])
            for d in dates:
                self.assertEqual((election - d).days in (700, 550, 400, 250, 120), True)

    def test_pool_strips_future_announcement_leakage_fields(self):
        pools = {
            "pools": {
                "2016": {
                    "asOf": "2015-01-01",
                    "candidates": [
                        {
                            "name": "Future Person",
                            "party": "D",
                            "office": "Senator",
                            "eventuallyAnnounced": True,
                            "actualAnnouncementDate": "2015-06-01",
                        },
                        {
                            "name": "Already Out",
                            "party": "D",
                            "office": "Governor",
                            "eventuallyAnnounced": True,
                            "actualAnnouncementDate": "2014-12-01",
                        },
                    ],
                }
            }
        }
        as_of = date(2015, 3, 1)
        cycle_announcements = [
            {"name": "Someone Else", "announced": "2015-02-01", "cycle": 2016},
        ]
        pool = pool_for_checkpoint(
            pools,
            cycle=2016,
            as_of=as_of,
            cycle_announcements=cycle_announcements,
        )
        names = {c["name"] for c in pool}
        self.assertIn("Future Person", names)
        self.assertNotIn("Already Out", names)
        for cand in pool:
            self.assertNotIn("actualAnnouncementDate", cand)
            self.assertEqual(cand["features"].get("interest_signal", 0), 0)
            self.assertEqual(cand["features"].get("polling_signal", 0), 0)

    def test_corrected_backtest_reports_right_election_dates(self):
        # Lightweight smoke: only two cycles to keep runtime bounded.
        summary = run_corrected_backtest(
            modes=("leave_one_cycle_out",),
            simulation_count=400,
            cycles=[2016, 2020],
        )
        self.assertEqual(summary["schemaVersion"], "pef-backtest-v2")
        for cycle_report in summary["modes"]["leave_one_cycle_out"]["cycles"]:
            cycle = cycle_report["cycle"]
            self.assertEqual(cycle_report["electionDate"], ELECTION_DATES[cycle])
            for cp in cycle_report.get("checkpoints") or []:
                if cp.get("electionDate"):
                    self.assertEqual(cp["electionDate"], ELECTION_DATES[cycle])


if __name__ == "__main__":
    unittest.main()
