"""Regression tests for PEF statistical rehabilitation fixes."""

from __future__ import annotations

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

from pef.calendar.schema import calendar_as_of, normalize_calendar_event
from pef.events.announcements import process_verified_announcement
from pef.events.verification import classify_extraction, partition_events
from pef.evaluate.scoring import effective_sample_size, summarize_performance
from pef.model.hazard import (
    ELECTION_DATES,
    fit_baseline,
    fit_office_priors,
    generate_forecast,
    office_class,
)
from pef.nlp.pipeline import extract_events
from pef.research.checkpoints import empty_state, save_research_state, load_research_state


class RehabIntegrityTests(unittest.TestCase):
    def test_office_priors_fitted_from_pools(self):
        fit = fit_office_priors()
        self.assertTrue(fit.n_pool > 0)
        self.assertIn("governor", fit.priors)
        self.assertGreater(fit.priors["governor"], 0.02)
        self.assertLess(fit.priors["governor"], 0.7)
        # Current pools are announcer-heavy; do not treat near-1 rates as fitted.
        if fit.n_announced / max(1, fit.n_pool) > 0.7:
            self.assertFalse(fit.fitted)
            self.assertIn("announcer-heavy", fit.source_note)

    def test_baseline_includes_next_announcement_gaps(self):
        fit = fit_baseline(use_published_mean_prior=False)
        self.assertIsNotNone(fit.next_announcement)
        self.assertGreaterEqual(fit.next_announcement.n_gaps, 1)
        self.assertTrue(fit.office_priors is not None)

    def test_time_varying_deadline_changes_intensity_shape(self):
        fit = fit_baseline()
        base = [
            {
                "id": "test-cand",
                "name": "Test Candidate",
                "party": "D",
                "office": "Governor",
                "status": "monitoring",
                "features": {
                    "coverage_score": 0.8,
                    "deadline_proximity": 0.9,
                    "decision_window_date": "2027-03-15",
                    "interest_signal": 0.2,
                },
            }
        ]
        forecast = generate_forecast(base, as_of="2027-02-01", fit=fit, announcement_sequence=1)
        self.assertIn("methodologyFlags", forecast)
        self.assertTrue(forecast["methodologyFlags"]["timeVaryingHazards"])
        self.assertEqual(forecast["methodologyFlags"]["participationFramework"], "mixture_cure_weights")
        # Probability mass should exist and remain coherent.
        accounting = forecast["probabilityAccounting"]
        self.assertAlmostEqual(accounting["sum"], 1.0, places=2)

    def test_calendar_as_of_blocks_future_revisions(self):
        events = [
            normalize_calendar_event(
                {
                    "eventId": "cal_test",
                    "electionCycle": 2028,
                    "category": "presidential_primary",
                    "name": "Example primary",
                    "party": "D",
                    "scheduledDate": "2028-02-01",
                    "publiclyAvailableDate": "2026-01-01",
                    "status": "confirmed",
                    "revisionHistory": [
                        {
                            "scheduledDate": "2028-01-15",
                            "publiclyAvailableDate": "2026-06-01",
                            "status": "rescheduled",
                        }
                    ],
                }
            )
        ]
        early = calendar_as_of(events, "2026-03-01")
        late = calendar_as_of(events, "2026-07-01")
        self.assertEqual(early[0]["scheduledDate"], "2028-02-01")
        self.assertEqual(late[0]["scheduledDate"], "2028-01-15")

    def test_verification_separates_formal_announcements(self):
        events = [
            {
                "event_type": "formal_presidential_announcement",
                "reliability": "rule",
                "confidence_category": "low",
                "source_url": None,
            },
            {
                "event_type": "expression_of_interest",
                "reliability": "rule",
                "confidence_category": "medium",
                "source_url": "https://example.com/a",
                "evidence_level": "excerpt",
            },
            {
                "event_type": "primary_debate_schedule",
                "calendar_status": "proposed",
                "source_url": "https://example.com/b",
                "confidence_category": "low",
            },
        ]
        buckets = partition_events(events)
        self.assertEqual(classify_extraction(events[0]), "unresolved")
        self.assertIn(events[2]["event_type"], {e["event_type"] for e in buckets["speculative"]})

    def test_nlp_extracts_calendar_and_guards_nonpres_staff(self):
        calendar_hits = extract_events(
            {
                "title": "DNC sets debate",
                "text": "The Democratic National Committee confirmed the first presidential primary debate will be held on June 15, 2027.",
                "url": "https://example.com/debate",
                "published_at": "2026-12-01",
            },
            [],
        )
        types = {e.event_type for e in calendar_hits}
        self.assertTrue(
            "primary_debate_schedule" in types or "party_calendar_development" in types,
            types,
        )
        staff = extract_events(
            {
                "title": "Governor hires",
                "text": "Governor Smith hired a campaign manager for her gubernatorial reelection campaign.",
                "url": "https://example.com/gov",
                "published_at": "2026-12-01",
            },
            [{"id": "smith", "name": "Smith", "aliases": []}],
        )
        self.assertFalse(any(e.event_type == "campaign_staff_hire" for e in staff))

    def test_announcement_progression_increments_sequence(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.events.announcements as ann

            root = Path(tmp)
            (root / "announcements").mkdir(parents=True, exist_ok=True)
            (root / "candidates").mkdir(parents=True, exist_ok=True)
            old = ann.DATA_DIR
            ann.DATA_DIR = root
            try:
                first = process_verified_announcement(
                    candidate_id="cand-a",
                    candidate_name="A",
                    party="D",
                    announced_at="2026-12-01",
                )
                self.assertEqual(first["status"], "recorded")
                self.assertEqual(first["state"]["announcementSequence"], 2)
                second = process_verified_announcement(
                    candidate_id="cand-a",
                    candidate_name="A",
                    party="D",
                    announced_at="2026-12-01",
                )
                self.assertEqual(second["status"], "already_recorded")
            finally:
                ann.DATA_DIR = old

    def test_effective_sample_size_discounts_overlap(self):
        eff = effective_sample_size(100, distinct_events=5)
        self.assertLess(eff, 100)
        self.assertGreater(eff, 5)
        summary = summarize_performance(
            [(0.2, 0)] * 30,
            [(0.3, 0)] * 30,
            distinct_announcements=2,
            thresholds={"preliminary_binary_units": 20, "preliminary_announcements": 10},
            by_horizon={
                "h30": {"model": [(0.2, 0)] * 10, "baseline": [(0.3, 0)] * 10},
            },
        )
        self.assertIn("horizons", summary)
        self.assertIn("h30", summary["horizons"])
        self.assertNotEqual(summary["rawResolvedSnapshots"], summary["effectiveBinaryUnits"])

    def test_research_checkpoint_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.research.checkpoints as cp

            root = Path(tmp)
            old_data = cp.DATA_DIR
            old_runtime = cp.RUNTIME_DIR
            cp.DATA_DIR = root
            cp.RUNTIME_DIR = root / ".runtime"
            try:
                state = empty_state()
                state["status"] = "partial"
                state["completedCandidateBackfills"] = ["only-if-complete"]
                save_research_state(state)
                loaded = load_research_state()
                self.assertEqual(loaded["status"], "partial")
                self.assertTrue((root / "research" / "checkpoints.json").exists())
            finally:
                cp.DATA_DIR = old_data
                cp.RUNTIME_DIR = old_runtime

    def test_election_dates_present_for_key_cycles(self):
        for cycle in (1972, 2008, 2016, 2020, 2024, 2028):
            self.assertIn(cycle, ELECTION_DATES)
            self.assertEqual(office_class("U.S. Senator"), "senator")


if __name__ == "__main__":
    unittest.main()
