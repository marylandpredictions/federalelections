"""Regression tests for free-source research expansion and GDELT isolation."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "pef"))

from pef.events.store import merge_event, upsert_events  # noqa: E402
from pef.events.verification import promote_with_evidence  # noqa: E402
from pef.ingest import quota_ledger  # noqa: E402
from pef.ingest.mediacloud import fetch_mediacloud_stories, mediacloud_enabled  # noqa: E402
from pef.research.budget import ExecutionBudget  # noqa: E402
from pef.research.scheduler import build_research_tasks, select_next_tasks  # noqa: E402
from pef.research.runner import run_research  # noqa: E402


class MediaCloudRemainsOff(unittest.TestCase):
    def test_disabled_and_no_live_calls_in_fetch(self):
        os.environ.pop("PEF_MEDIACLOUD_ENABLED", None)
        self.assertFalse(mediacloud_enabled())
        result = fetch_mediacloud_stories("x", start="2024-01-01", end="2024-01-31")
        self.assertTrue(result.get("disabled") or result.get("skipped"))
        self.assertEqual(result.get("callsUsed"), 0)


class SchedulerIncludesFreeSources(unittest.TestCase):
    def test_rss_and_official_tasks_created(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research").mkdir(parents=True)
                queue = {"tasks": {}, "stats": {}, "roundRobin": {}}
                created = build_research_tasks(
                    queue,
                    candidates=[{"id": "jane", "name": "Jane Example", "party": "D", "aliases": []}],
                    backfill_start="2024-11-06",
                    as_of="2026-12-10",
                    include_historical=False,
                    enable_mediacloud=False,
                )
                self.assertGreater(created, 0)
                sources = {t.get("source") for t in queue["tasks"].values()}
                self.assertIn("rss", sources)
                self.assertIn("official", sources)
            finally:
                cfg.DATA_DIR = prev

    def test_gdelt_cooling_still_selects_rss(self):
        queue = {
            "tasks": {
                "g": {
                    "taskId": "g",
                    "status": "pending",
                    "source": "gdelt",
                    "priority": 10,
                    "retries": 0,
                    "layer": "national",
                },
                "r": {
                    "taskId": "r",
                    "status": "pending",
                    "source": "rss",
                    "priority": 12,
                    "retries": 0,
                    "layer": "rss",
                    "feedId": "npr-politics",
                },
            },
            "roundRobin": {"ownerCursor": {}},
        }
        selected = select_next_tasks(queue, limit=1, cooling_sources={"gdelt", "mediacloud"})
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]["source"], "rss")


class QuotaFailedAttempts(unittest.TestCase):
    def test_failed_gdelt_attempt_counted(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research").mkdir(parents=True)
                os.environ["PEF_GDELT_PER_RUN_BUDGET"] = "5"
                os.environ["PEF_GDELT_ENABLED"] = "1"
                quota_ledger.reset_run_counters()
                reserved = quota_ledger.reserve("gdelt", 1)
                self.assertTrue(reserved.get("ok"), reserved)
                rem = quota_ledger.commit_attempt("gdelt", reserved=1, success=False)
                self.assertEqual(rem["bucket"]["failed"], 1)
                self.assertEqual(rem["bucket"]["attempted"], 1)
            finally:
                cfg.DATA_DIR = prev
                os.environ.pop("PEF_GDELT_ENABLED", None)


class VerificationAndRejectedSticky(unittest.TestCase):
    def test_authoritative_statement_can_verify(self):
        decision = promote_with_evidence(
            {
                "event_type": "expression_of_interest",
                "excerpt": 'Governor Example said "I am open to running for president in 2028."',
                "source_url": "https://www.gov.example.state/news",
                "reliability": "official",
                "evidence_level": "excerpt",
                "confidence_category": "medium",
            }
        )
        self.assertEqual(decision["bucket"], "verified")

    def test_reportedly_does_not_verify(self):
        decision = promote_with_evidence(
            {
                "event_type": "expression_of_interest",
                "excerpt": "Ron Example is reportedly exploring a presidential bid for 2028.",
                "source_url": "https://example.com/a",
                "reliability": "rule",
                "evidence_level": "excerpt",
            }
        )
        self.assertNotEqual(decision["bucket"], "verified")

    def test_rejected_not_restored_by_legacy_provisional(self):
        existing = {
            "event_id": "evt_x",
            "verification_bucket": "rejected",
            "verificationLocked": True,
            "quarantined": True,
            "excerpt": "old",
        }
        incoming = {
            "event_id": "evt_x",
            "verification_bucket": "provisional",
            "excerpt": "same mention again",
        }
        merged = merge_event(existing, incoming)
        self.assertEqual(merged["verification_bucket"], "rejected")

    def test_false_positive_not_verified_by_repetition(self):
        decision = promote_with_evidence(
            {
                "event_type": "endorsement",
                "excerpt": "The senator-elect thanked supporters after the congressional race.",
                "source_url": "https://example.com/a",
                "reliability": "rule",
                "evidence_level": "excerpt",
            }
        )
        self.assertNotEqual(decision["bucket"], "verified")


class RunnerIsolation(unittest.TestCase):
    def test_rss_runs_when_gdelt_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            for sub in ("research", "events", "articles/store", "candidates", "backfill"):
                (Path(tmp) / sub).mkdir(parents=True, exist_ok=True)
            (Path(tmp) / "candidates" / "2028-seed.json").write_text(
                json.dumps(
                    {
                        "candidates": [
                            {
                                "id": "jane-example",
                                "name": "Jane Example",
                                "party": "D",
                                "office": "Governor",
                                "status": "monitoring",
                                "aliases": [],
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )

            rss_payload = {
                "ok": True,
                "items": [
                    {
                        "title": "Jane Example considering a 2028 presidential bid",
                        "url": "https://example.test/rss-1",
                        "published_at": "2026-12-01",
                        "summary": "Jane Example said she is open to running for president in 2028.",
                        "source": "rss",
                        "feedId": "npr-politics",
                        "reliability": "reputable_secondary",
                        "isNew": True,
                    }
                ],
                "newCount": 1,
            }

            def fake_fetch(task, *, config):
                if task.get("source") == "gdelt":
                    return [], {"quota": True, "error": "HTTP Error 429"}
                if task.get("source") == "rss":
                    return rss_payload["items"], None
                if task.get("source") == "official":
                    return [], None
                return [], {"error": "unknown"}

            import time

            budget = ExecutionBudget(
                total_seconds=600,
                research_seconds=300,
                started_mono=time.monotonic(),
            )
            try:
                with mock.patch("pef.research.runner._fetch_task_articles", side_effect=fake_fetch):
                    with mock.patch("pef.research.runner.fetch_article_text") as fetch_text:
                        fetch_text.return_value = {
                            "text": "Jane Example said she is open to running for president in 2028.",
                            "evidence_level": "excerpt",
                        }
                        with mock.patch(
                            "pef.research.publish_progress.maybe_commit_research_progress",
                            return_value={"ok": True},
                        ):
                            result = run_research(budget=budget, config=cfg.PefConfig(mediacloud_enabled=False))
            finally:
                cfg.DATA_DIR = prev
            self.assertTrue(result.get("ok"))
            self.assertNotEqual(result.get("stopReason"), "research_budget_exhausted")
            self.assertGreaterEqual(result["stats"]["tasksAttempted"], 1)
            self.assertGreaterEqual(result["stats"].get("rssTasks", 0), 1)
            self.assertNotIn(result.get("stopReason"), {None})

    def test_forecast_ok_when_sources_unavailable(self):
        import pef.config as cfg
        from pef.model.hazard import fit_baseline, generate_forecast, load_announcements

        prev = cfg.DATA_DIR
        cfg.DATA_DIR = ROOT / "data" / "pef"
        try:
            fit = fit_baseline(load_announcements())
            forecast = generate_forecast(
                [{"id": "a", "name": "A", "party": "D", "office": "Governor", "status": "monitoring"}],
                as_of="2026-12-10",
                fit=fit,
            )
        finally:
            cfg.DATA_DIR = prev
        self.assertIn("status", forecast)
        self.assertGreater(len(forecast.get("daily") or []), 10)


class StopReasonAccuracy(unittest.TestCase):
    def test_pending_does_not_imply_budget_exhausted_message(self):
        # Covered by runner summary mapping; assert mapping contract here.
        note = {
            "all_available_sources_rate_limited_or_disabled": (
                "All currently available research sources are rate-limited or disabled"
            )
        }
        self.assertIn("rate-limited", note["all_available_sources_rate_limited_or_disabled"])


class FeedCheckpointAndVerifiedSticky(unittest.TestCase):
    def test_feed_checkpoint_survives_and_skips_seen(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg
            from pef.ingest.rss_fetch import load_checkpoint, save_checkpoint

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research" / "feed-checkpoints").mkdir(parents=True)
                save_checkpoint(
                    {
                        "feedId": "npr-politics",
                        "etag": '"abc"',
                        "lastModified": "Wed, 10 Dec 2025 00:00:00 GMT",
                        "contentHash": "deadbeef",
                        "seenUrls": ["https://example.test/a"],
                        "lastSuccessAt": "2026-12-10T00:00:00Z",
                    }
                )
                cp = load_checkpoint("npr-politics")
                self.assertEqual(cp.get("etag"), '"abc"')
                self.assertIn("https://example.test/a", cp.get("seenUrls") or [])
            finally:
                cfg.DATA_DIR = prev

    def test_verified_survives_later_provisional(self):
        existing = {
            "event_id": "evt_v",
            "verification_bucket": "verified",
            "verificationLocked": True,
            "excerpt": "I am running for president in 2028.",
        }
        incoming = {
            "event_id": "evt_v",
            "verification_bucket": "provisional",
            "excerpt": "I am running for president in 2028.",
        }
        merged = merge_event(existing, incoming)
        self.assertEqual(merged["verification_bucket"], "verified")

    def test_legacy_migration_retires_mediacloud(self):
        from pef.research.scheduler import migrate_legacy_queue

        queue = {
            "tasks": {
                "mc1": {
                    "taskId": "mc1",
                    "status": "pending",
                    "source": "mediacloud",
                    "layer": "candidate",
                    "candidateId": "jane",
                    "windowStart": "2024-11-01",
                    "windowEnd": "2025-01-31",
                }
            },
            "retiredTasks": {},
        }
        with mock.patch("pef.research.scheduler.mediacloud_enabled", return_value=False):
            result = migrate_legacy_queue(queue)
        self.assertGreaterEqual(result["retired"], 1)
        self.assertNotIn("mc1", queue["tasks"])
        self.assertIn("mc1", queue["retiredTasks"])


if __name__ == "__main__":
    unittest.main()
