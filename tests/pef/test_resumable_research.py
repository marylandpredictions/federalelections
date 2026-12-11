"""Regression tests for resumable research, budgets, NLP FPs, and partial forecasts."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pef.ingest.rate_limit import load_source_state, mark_rate_limited, save_source_state
from pef.model.hazard import fit_baseline, generate_forecast
from pef.nlp.pipeline import extract_events
from pef.research.article_store import article_fingerprint, import_timeline_articles, load_article, save_article
from pef.research.budget import ExecutionBudget
from pef.research.queue import import_vance_progress, load_queue, mark_task, reset_interrupted, save_queue, upsert_task
from pef.research.scheduler import select_next_tasks


class ResumableResearchTests(unittest.TestCase):
    def test_budget_blocks_new_tasks(self):
        budget = ExecutionBudget(total_seconds=100, research_seconds=1, started_mono=0)
        with mock.patch("pef.research.budget.time.monotonic", return_value=50):
            self.assertTrue(budget.research_exhausted())
            self.assertFalse(budget.can_start_research_task(10))

    def test_queue_resumes_article_batch(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            old = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                queue = {"tasks": {}, "articleProgress": {}, "stats": {}}
                tid = "cand:test:gdelt:abc:p1"
                upsert_task(
                    queue,
                    {
                        "taskId": tid,
                        "layer": "candidate",
                        "source": "gdelt",
                        "query": "test",
                        "candidateId": "test",
                        "status": "running",
                        "articlesProcessed": 100,
                        "articlesTotal": 150,
                        "articleFingerprints": [f"fp{i}" for i in range(100)],
                    },
                )
                reset_interrupted(queue)
                self.assertEqual(queue["tasks"][tid]["status"], "interrupted")
                self.assertEqual(queue["tasks"][tid]["articlesProcessed"], 100)
                # Completed queries stay complete and are not re-queued as pending.
                mark_task(queue, tid, status="complete")
                upsert_task(queue, {"taskId": tid, "status": "pending", "source": "gdelt", "query": "test"})
                self.assertEqual(queue["tasks"][tid]["status"], "complete")
            finally:
                cfg.DATA_DIR = old

    def test_durable_rate_limit_does_not_block_other_sources(self):
        with tempfile.TemporaryDirectory() as tmp:
            import os
            import pef.config as cfg

            old = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                mark_rate_limited("gdelt", retry_after=600, reason="429")
                state = load_source_state()
                self.assertIsNotNone(state["sources"]["gdelt"].get("cooldownUntil"))
                cooling = {"gdelt"}
                # Media Cloud is disabled by default; use a free alternate source.
                queue = {
                    "tasks": {
                        "a": {"taskId": "a", "status": "pending", "source": "gdelt", "priority": 10, "retries": 0},
                        "b": {
                            "taskId": "b",
                            "status": "pending",
                            "source": "rss",
                            "priority": 20,
                            "retries": 0,
                            "candidateId": "x",
                        },
                    }
                }
                selected = select_next_tasks(queue, limit=2, cooling_sources=cooling)
                self.assertTrue(all(t["source"] != "gdelt" for t in selected))
                self.assertTrue(any(t["source"] == "rss" for t in selected))
                # When explicitly enabled, Media Cloud remains selectable while GDELT cools.
                os.environ["PEF_MEDIACLOUD_ENABLED"] = "1"
                try:
                    queue_mc = {
                        "tasks": {
                            "a": {"taskId": "a", "status": "pending", "source": "gdelt", "priority": 10, "retries": 0},
                            "b": {
                                "taskId": "b",
                                "status": "pending",
                                "source": "mediacloud",
                                "priority": 20,
                                "retries": 0,
                                "candidateId": "x",
                            },
                        }
                    }
                    selected_mc = select_next_tasks(queue_mc, limit=2, cooling_sources=cooling)
                    self.assertTrue(any(t["source"] == "mediacloud" for t in selected_mc))
                finally:
                    os.environ.pop("PEF_MEDIACLOUD_ENABLED", None)
            finally:
                cfg.DATA_DIR = old

    def test_article_reuse_across_candidates(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            old = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                fp = article_fingerprint("https://example.com/a", title="Hello")
                # Public store redacts full bodies; metadata + short excerpt retained.
                save_article(
                    {
                        "fingerprint": fp,
                        "url": "https://example.com/a",
                        "title": "Hello",
                        "text": "Full article body " * 40,
                        "evidence_level": "full_text",
                        "candidateId": "cand-a",
                    }
                )
                again = save_article(
                    {
                        "fingerprint": fp,
                        "url": "https://example.com/a",
                        "title": "Hello",
                        "text": "",
                        "evidence_level": "headline_only",
                        "candidateId": "cand-b",
                    }
                )
                self.assertIn(again["evidence_level"], {"excerpt", "headline_only"})
                self.assertIn("cand-a", again["candidateIds"])
                self.assertIn("cand-b", again["candidateIds"])
                loaded = load_article(fp)
                self.assertTrue(loaded.get("fullTextRedacted") or len(loaded.get("text") or "") <= 480)
            finally:
                cfg.DATA_DIR = old

    def test_false_presidential_debate_matches_rejected(self):
        false_positives = [
            "Reassessing NATO's Role and the Intervention Debate",
            "A debate like Germany’s spousal splitting would be unthinkable.",
            "She also enjoys engaging in debates and discussions on Reddit.",
            "There are three different strands to Europe’s tech decoupling where debate can be held freely.",
            "Chancellor Merz, as in the automotive debate, falls before Brussels.",
        ]
        for text in false_positives:
            events = extract_events({"title": "", "text": text, "url": "https://example.com/x", "published_at": "2026-01-01"}, [])
            types = {e.event_type for e in events}
            self.assertNotIn("primary_debate_schedule", types, text)

        true_positive = (
            "The Democratic National Committee confirmed the first presidential primary debate "
            "will be held on June 15, 2027, with a polling qualification threshold."
        )
        events = extract_events(
            {"title": "DNC debate", "text": true_positive, "url": "https://example.com/d", "published_at": "2026-12-01"},
            [],
        )
        types = {e.event_type for e in events}
        self.assertTrue("primary_debate_schedule" in types or "debate_qualification_rule" in types or "party_calendar_development" in types)

    def test_party_attribution_on_calendar_events(self):
        text = "The Republican National Committee set the presidential primary debate schedule for August."
        events = extract_events(
            {"title": "", "text": text + " The debate is scheduled with qualification rules.", "url": "https://example.com/r", "published_at": "2026-01-01"},
            [],
        )
        self.assertTrue(events)
        parties = {(e.extras or {}).get("party_hint") for e in events}
        self.assertIn("R", parties)

    def test_unverified_events_do_not_drive_production_features(self):
        from pef.research.runner import _recompute_features

        features = _recompute_features(
            [
                {
                    "event_type": "primary_debate_schedule",
                    "verification_bucket": "speculative",
                    "excerpt": "NATO debate",
                },
                {
                    "event_type": "exploratory_committee",
                    "verification_bucket": "verified",
                    "event_date": "2026-01-01",
                    "event_id": "e1",
                },
            ],
            {"status": "monitoring", "pollingSignal": 0.2},
        )
        self.assertGreater(features["exploratory_signal"], 0)
        # Speculative calendar FP must not inflate readiness.
        self.assertEqual(features["staff_signal"], 0.0)

    def test_partial_research_still_publishes_forecast(self):
        fit = fit_baseline()
        candidates = [
            {
                "id": "a",
                "name": "A",
                "party": "D",
                "office": "Governor",
                "status": "monitoring",
                "features": {"coverage_score": 0.3},
            }
        ]
        forecast = generate_forecast(candidates, as_of="2026-12-10", fit=fit, announcement_sequence=1)
        self.assertIn(
            forecast["status"],
            {
                "limited_data_baseline",
                "historical_baseline_with_priors",
                "experimental_dynamic_forecast",
                "validated_dynamic_forecast",
                "model_forecast",
            },
        )
        self.assertAlmostEqual(forecast["probabilityAccounting"]["sum"], 1.0, places=2)

    def test_vance_import_preserves_windows(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg
            import pef.research.queue as qmod

            old = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            if hasattr(qmod, "DATA_DIR"):
                qmod.DATA_DIR = Path(tmp)
            try:
                timeline = {
                    "candidateId": "jd-vance",
                    "name": "JD Vance",
                    "mediacloudWindowsCompleted": ["2025-05-10_2025-11-05"],
                    "articleLikeRecords": 174,
                    "events": [
                        {
                            "event_type": "primary_debate_schedule",
                            "source_url": "https://example.com/legacy",
                            "excerpt": "NATO debate",
                            "evidence_level": "full_text",
                        }
                    ],
                }
                queue = {"tasks": {}, "articleProgress": {}, "stats": {}}
                result = import_vance_progress(queue, timeline)
                self.assertEqual(result["importedTasks"], 1)
                arts = import_timeline_articles(timeline)
                self.assertEqual(arts["imported"], 1)
                # Do not invent full text.
                fp = article_fingerprint("https://example.com/legacy", title="NATO debate")
                loaded = load_article(fp)
                self.assertEqual(loaded.get("text"), "")
                self.assertTrue(loaded.get("legacyImport"))
            finally:
                cfg.DATA_DIR = old
                if hasattr(qmod, "DATA_DIR"):
                    qmod.DATA_DIR = old

    def test_live_updates_not_blocked_by_complete_historical(self):
        queue = {
            "tasks": {
                "hist": {
                    "taskId": "hist",
                    "status": "complete",
                    "source": "gdelt",
                    "priority": 60,
                    "candidateId": "jd-vance",
                    "retries": 0,
                },
                "live": {
                    "taskId": "live",
                    "status": "pending",
                    "source": "gdelt",
                    "priority": 40,
                    "candidateId": "jd-vance",
                    "retries": 0,
                },
                "other": {
                    "taskId": "other",
                    "status": "pending",
                    "source": "gdelt",
                    "priority": 41,
                    "candidateId": "gavin-newsom",
                    "retries": 0,
                },
            }
        }
        selected = select_next_tasks(queue, limit=2)
        ids = {t["taskId"] for t in selected}
        self.assertIn("live", ids)
        self.assertIn("other", ids)
        self.assertNotIn("hist", ids)


if __name__ == "__main__":
    unittest.main()
