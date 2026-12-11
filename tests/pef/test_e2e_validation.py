"""End-to-end validation and targeted correction regressions for PEF research."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "pef"))

from pef.events.store import merge_event, upsert_events  # noqa: E402
from pef.events.verification import promote_with_evidence  # noqa: E402
from pef.ingest.mediacloud import mediacloud_enabled  # noqa: E402
from pef.ingest.rss_fetch import (  # noqa: E402
    fetch_feed_conditional,
    load_checkpoint,
    load_pending,
    mark_urls_processed,
    save_checkpoint,
)
from pef.ingest.source_registry import SOURCE_CATALOG, empty_registry, load_registry, save_registry  # noqa: E402
from pef.nlp.pipeline import extract_events  # noqa: E402
from pef.research.scheduler import LIVE_REFRESH_SECONDS, _refresh_live_tasks, select_next_tasks  # noqa: E402


class RegistryMigration(unittest.TestCase):
    def test_disabled_catalog_overrides_stale_enabled(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research").mkdir(parents=True)
                reg = empty_registry()
                # Simulate older persisted state that kept broken feeds enabled.
                reg["sources"]["whitehouse-briefing"]["enabled"] = True
                reg["sources"]["ballotpedia-elections"]["enabled"] = True
                save_registry(reg)
                loaded = load_registry()
                self.assertFalse(loaded["sources"]["whitehouse-briefing"]["enabled"])
                self.assertFalse(loaded["sources"]["ballotpedia-elections"]["enabled"])
                # Operator override preserved.
                loaded["sources"]["whitehouse-briefing"]["enabled"] = True
                loaded["sources"]["whitehouse-briefing"]["operatorOverride"] = True
                save_registry(loaded)
                again = load_registry()
                self.assertTrue(again["sources"]["whitehouse-briefing"]["enabled"])
            finally:
                cfg.DATA_DIR = prev


class Http304AndCheckpointSafety(unittest.TestCase):
    def test_304_is_successful_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research").mkdir(parents=True)
                save_checkpoint({"feedId": "npr-politics", "etag": '"x"', "seenUrls": [], "processedUrls": []})

                class Resp:
                    status = 304
                    headers = {}

                    def read(self, *_a, **_k):
                        return b""

                    def __enter__(self):
                        return self

                    def __exit__(self, *_exc):
                        return False

                def boom(*_a, **_k):
                    from urllib.error import HTTPError

                    raise HTTPError("https://example.test/feed", 304, "Not Modified", hdrs=None, fp=None)

                with mock.patch("pef.ingest.rss_fetch.urlopen", side_effect=boom):
                    with mock.patch("pef.ingest.rss_fetch.record_attempt"):
                        out = fetch_feed_conditional({"id": "npr-politics", "url": "https://example.test/feed"})
                self.assertTrue(out["ok"])
                self.assertTrue(out["notModified"])
                self.assertEqual(out["status"], 304)
                self.assertEqual(out["outcome"], "not_modified")
            finally:
                cfg.DATA_DIR = prev

    def test_checkpoint_does_not_mark_seen_before_process(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research").mkdir(parents=True)
                body = b"""<?xml version="1.0"?>
                <rss version="2.0"><channel><title>t</title>
                <item><title>Whitmer not running for president in 2028</title>
                <link>https://example.test/whitmer</link></item></channel></rss>"""

                class Resp:
                    status = 200
                    headers = {"ETag": '"abc"', "Last-Modified": "Fri, 11 Dec 2026 00:00:00 GMT"}

                    def read(self, *_a, **_k):
                        return body

                    def __enter__(self):
                        return self

                    def __exit__(self, *_exc):
                        return False

                with mock.patch("pef.ingest.rss_fetch.urlopen", return_value=Resp()):
                    with mock.patch("pef.ingest.rss_fetch.record_attempt"):
                        out = fetch_feed_conditional({"id": "abc-politics", "url": "https://example.test/feed"})
                self.assertTrue(out["ok"])
                self.assertGreaterEqual(out["newCount"], 1)
                cp = load_checkpoint("abc-politics")
                self.assertNotIn("https://example.test/whitmer", cp.get("processedUrls") or [])
                pending = load_pending("abc-politics")
                self.assertTrue(any(i.get("url") == "https://example.test/whitmer" for i in pending["items"]))
                mark_urls_processed("abc-politics", ["https://example.test/whitmer"])
                cp2 = load_checkpoint("abc-politics")
                self.assertIn("https://example.test/whitmer", cp2.get("processedUrls") or [])
            finally:
                cfg.DATA_DIR = prev


class PublisherCooldownIsolation(unittest.TestCase):
    def test_failed_publisher_does_not_block_other_feeds(self):
        queue = {
            "tasks": {
                "bad": {
                    "taskId": "bad",
                    "status": "pending",
                    "source": "official",
                    "feedId": "rnc-site",
                    "priority": 9,
                    "retries": 0,
                    "layer": "official",
                },
                "good": {
                    "taskId": "good",
                    "status": "pending",
                    "source": "rss",
                    "feedId": "npr-politics",
                    "priority": 8,
                    "retries": 0,
                    "layer": "rss",
                },
            },
            "roundRobin": {"ownerCursor": {}},
        }
        selected = select_next_tasks(
            queue,
            limit=1,
            cooling_sources={"gdelt", "mediacloud"},
            cooling_publishers={"rnc-site"},
        )
        self.assertEqual(selected[0]["feedId"], "npr-politics")


class LiveRefresh(unittest.TestCase):
    def test_completed_live_task_refreshes_after_interval(self):
        past = "2020-01-01T00:00:00Z"
        queue = {
            "tasks": {
                "rss1": {
                    "taskId": "rss1",
                    "status": "complete",
                    "source": "rss",
                    "layer": "rss",
                    "updatedAt": past,
                }
            }
        }
        n = _refresh_live_tasks(queue)
        self.assertEqual(n, 1)
        self.assertEqual(queue["tasks"]["rss1"]["status"], "pending")
        self.assertGreater(LIVE_REFRESH_SECONDS["rss"], 0)


class NlpFalsePositivesAndWhitmer(unittest.TestCase):
    def test_senate_challenge_not_presidential_announcement(self):
        events = extract_events(
            {
                "title": "Van Hollen challenge",
                "text": "On Thursday evening Chris Van Hollen announced his candidacy to challenge Schumer, setting up a potential split within the party.",
                "url": "https://example.test/van-hollen",
                "published_at": "2026-12-01",
            },
            [{"id": "x", "name": "Chris Van Hollen", "aliases": []}],
        )
        types = {e.event_type for e in events}
        self.assertNotIn("formal_presidential_announcement", types)

    def test_primary_polling_not_primary_date(self):
        events = extract_events(
            {
                "title": "Poll",
                "text": "A new presidential primary poll shows the frontrunner consolidating support among Democratic voters.",
                "url": "https://example.test/poll",
                "published_at": "2026-12-01",
            },
            [],
        )
        types = {e.event_type for e in events}
        self.assertNotIn("presidential_primary_date", types)

    def test_whitmer_decline_extracts_and_verifies(self):
        text = (
            'Long considered one of Democrats\' most promising presidential prospects, Whitmer made it clear. '
            '"I\'m not going to change my mind. I am not running for president in 2028," said Whitmer.'
        )
        events = extract_events(
            {
                "title": "Gretchen Whitmer shuts the door on presidential bid",
                "text": text,
                "url": "https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197",
                "published_at": "2026-12-10",
                "source": "rss",
            },
            [{"id": "gretchen-whitmer", "name": "Gretchen Whitmer", "aliases": ["Whitmer"], "party": "D"}],
        )
        self.assertTrue(events)
        decline = [e for e in events if e.event_type == "decision_not_to_run"]
        self.assertTrue(decline)
        verified_any = False
        for event in decline:
            row = event.to_dict()
            row["reliability"] = "direct_or_reported"
            row["evidence_level"] = "excerpt"
            decision = promote_with_evidence(row)
            if decision["bucket"] == "verified":
                verified_any = True
                break
        self.assertTrue(verified_any, "expected at least one verified decline claim from Whitmer statement")

    def test_politico_advisers_meeting_not_forced_verified_launch(self):
        decision = promote_with_evidence(
            {
                "event_type": "campaign_staff_hire",
                "excerpt": (
                    "A retinue of advisers to potential 2028 Democratic presidential candidates "
                    "have descended on London to meet Labour Party aides."
                ),
                "source_url": "https://www.politico.com/news/2026/12/10/democrats-labour-presidential-2028-01202405",
                "reliability": "reputable_secondary",
                "evidence_level": "excerpt",
            }
        )
        self.assertNotEqual(decision["bucket"], "verified")


class MediaCloudAndForecast(unittest.TestCase):
    def test_mediacloud_disabled(self):
        os.environ.pop("PEF_MEDIACLOUD_ENABLED", None)
        self.assertFalse(mediacloud_enabled())

    def test_verified_survives_merge(self):
        existing = {
            "event_id": "evt_whitmer",
            "verification_bucket": "verified",
            "verificationLocked": True,
            "excerpt": "I am not running for president in 2028.",
        }
        merged = merge_event(
            existing,
            {"event_id": "evt_whitmer", "verification_bucket": "provisional", "excerpt": "I am not running for president in 2028."},
        )
        self.assertEqual(merged["verification_bucket"], "verified")


if __name__ == "__main__":
    unittest.main()
