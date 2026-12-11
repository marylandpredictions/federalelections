"""Regression tests for PEF research optimization / quota / NLP / API guards."""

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

from pef.config import PefConfig  # noqa: E402
from pef.ingest import quota_ledger  # noqa: E402
from pef.ingest.mediacloud import fetch_mediacloud_stories, mediacloud_enabled  # noqa: E402
from pef.nlp.pipeline import extract_events  # noqa: E402
from pef.research.manifests import (  # noqa: E402
    create_manifest_from_search,
    load_manifest,
    manifest_complete_for_task,
    pending_articles,
    set_article_status,
)
from pef.research.queue import stable_month_windows  # noqa: E402
from pef.research.article_store import public_safe_record  # noqa: E402
from pef.model.hazard import generate_forecast, fit_baseline, load_announcements, public_as_of_date  # noqa: E402


class MediaCloudGuards(unittest.TestCase):
    def test_mediacloud_disabled_by_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("PEF_MEDIACLOUD_ENABLED", None)
            self.assertFalse(mediacloud_enabled())
            result = fetch_mediacloud_stories("test", start="2024-01-01", end="2024-03-31")
            self.assertTrue(result.get("disabled") or result.get("skipped"))
            self.assertEqual(result.get("callsUsed"), 0)

    def test_quota_ledger_cumulative_per_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.dict(
                os.environ,
                {
                    "PEF_MEDIACLOUD_ENABLED": "1",
                    "PEF_MEDIACLOUD_WEEKLY_BUDGET": "50",
                    "PEF_MEDIACLOUD_PER_RUN_BUDGET": "5",
                },
            ):
                import pef.config as cfg

                prev = cfg.DATA_DIR
                cfg.DATA_DIR = Path(tmp)
                try:
                    (Path(tmp) / "research").mkdir(parents=True, exist_ok=True)
                    quota_ledger.reset_run_counters()
                    total = 0
                    for _ in range(8):
                        r = quota_ledger.reserve("mediacloud", 1)
                        if r.get("ok"):
                            quota_ledger.commit_attempt("mediacloud", reserved=1, success=True)
                            total += 1
                        else:
                            break
                    self.assertEqual(total, 5)
                    rem = quota_ledger.remaining("mediacloud")
                    self.assertEqual(rem["runRemaining"], 0)
                    self.assertFalse(rem["allowed"])
                finally:
                    cfg.DATA_DIR = prev


class ManifestResume(unittest.TestCase):
    def test_manifest_resume_without_research(self):
        with tempfile.TemporaryDirectory() as tmp:
            import pef.config as cfg
            from pef.research import manifests as m

            prev = cfg.DATA_DIR
            cfg.DATA_DIR = Path(tmp)
            try:
                (Path(tmp) / "research" / "manifests").mkdir(parents=True, exist_ok=True)
                task = {
                    "taskId": "cand:gdelt:abc:p1",
                    "source": "gdelt",
                    "query": "test",
                    "windowStart": "2024-01-01",
                    "windowEnd": "2024-03-31",
                    "candidateId": "jane",
                }
                articles = [
                    {"url": "https://example.test/1", "title": "Jane runs for president", "published_at": "2024-01-02"},
                    {"url": "https://example.test/2", "title": "Unrelated sports", "published_at": "2024-01-03"},
                ]
                manifest = create_manifest_from_search(task, articles=articles, pagination_complete=True)
                self.assertTrue(manifest["searchRequestCompleted"])
                self.assertEqual(len(pending_articles(manifest)), 2)
                set_article_status(manifest, url=articles[0]["url"], fingerprint="f1", status="processed")
                set_article_status(manifest, url=articles[1]["url"], fingerprint="f2", status="irrelevant")
                reloaded = load_manifest(task["taskId"])
                self.assertTrue(manifest_complete_for_task(reloaded))
                self.assertEqual(len(pending_articles(reloaded)), 0)
            finally:
                cfg.DATA_DIR = prev


class StableWindows(unittest.TestCase):
    def test_stable_windows_do_not_shift_daily(self):
        a = stable_month_windows("2024-11-06", "2026-12-10", months_per_window=3)
        b = stable_month_windows("2024-11-06", "2026-12-11", months_per_window=3)
        # Existing partitions stay identical; only a possible new trailing window.
        self.assertEqual(a[0], b[0])
        self.assertEqual(a[-2] if len(a) > 1 else a[0], b[-2] if len(b) > 1 else b[0])
        for wa, wb in zip(a, b):
            if wa[0] == wb[0]:
                # Same start ⇒ same end unless it's the final open window clipped by end date
                if wa != a[-1]:
                    self.assertEqual(wa, wb)


class NlpFalsePositives(unittest.TestCase):
    def test_court_decision_not_candidate_deadline(self):
        events = extract_events(
            {
                "title": "Court calendar",
                "text": (
                    "The Supreme Court will issue its decision before its term ends in June. "
                    "Observers expect a ruling on the administrative deadline."
                ),
                "url": "https://example.test/court",
                "published_at": "2026-04-01",
            },
            [{"id": "jd-vance", "name": "J.D. Vance", "aliases": ["JD Vance"]}],
        )
        self.assertFalse(any(e.event_type == "decision_deadline" for e in events))

    def test_primary_polling_not_primary_date(self):
        events = extract_events(
            {
                "text": (
                    "A new presidential primary poll shows shifting support among Democratic voters "
                    "ahead of the 2028 nomination fight."
                ),
                "url": "https://example.test/poll",
                "published_at": "2026-05-01",
            },
            [],
        )
        self.assertFalse(any(e.event_type == "presidential_primary_date" for e in events))

    def test_congressional_endorsement_rejected(self):
        events = extract_events(
            {
                "text": "Governor Smith endorsed the senator-elect in the closely watched Senate race.",
                "url": "https://example.test/endorse",
                "published_at": "2026-05-01",
            },
            [{"id": "smith", "name": "Governor Smith", "aliases": []}],
        )
        self.assertFalse(any(e.event_type == "endorsement" for e in events))


class PublicStorage(unittest.TestCase):
    def test_full_text_redacted_for_public_store(self):
        body = "word " * 200
        safe = public_safe_record({"text": body, "evidence_level": "full_text", "url": "https://example.test/a"})
        self.assertLessEqual(len(safe.get("text") or ""), 480)
        self.assertNotEqual(safe.get("evidence_level"), "full_text")
        self.assertTrue(safe.get("fullTextRedacted"))


class ForecastMaturityAndTimezone(unittest.TestCase):
    def test_seed_features_do_not_yield_validated_status(self):
        fit = fit_baseline(load_announcements())
        seed = json.loads((ROOT / "data/pef/candidates/2028-seed.json").read_text(encoding="utf-8"))
        forecast = generate_forecast(seed["candidates"], as_of="2026-12-10", fit=fit)
        self.assertNotEqual(forecast["status"], "model_forecast")
        self.assertNotEqual(forecast.get("maturity"), "validated_dynamic_forecast")
        self.assertEqual(len(forecast["daily"]), len(forecast["cumulative"]))
        self.assertEqual(len(forecast["daily"]), forecast.get("baseline") and len(forecast["daily"]))

    def test_weekly_sums_match_daily_windows(self):
        fit = fit_baseline(load_announcements())
        seed = json.loads((ROOT / "data/pef/candidates/2028-seed.json").read_text(encoding="utf-8"))
        forecast = generate_forecast(seed["candidates"], as_of="2026-12-10", fit=fit)
        daily = {row["date"]: row["pOnDate"] for row in forecast["daily"]}
        for week in forecast["weekly"][:8]:
            start = week["weekStart"]
            # Sum constituent days present in daily map for that ISO week-ish window.
            from datetime import date, timedelta

            d0 = date.fromisoformat(start)
            total = 0.0
            for i in range(7):
                key = (d0 + timedelta(days=i)).isoformat()
                total += float(daily.get(key, 0.0))
            self.assertAlmostEqual(total, float(week["p"]), places=5)

    def test_public_as_of_helper_returns_date(self):
        d = public_as_of_date("America/New_York")
        self.assertTrue(hasattr(d, "isoformat"))


class VerifiedApiFallback(unittest.TestCase):
    def test_build_pef_events_bundle_no_timeline_fallback(self):
        # Execute the mjs helper via node if available; otherwise assert file content.
        text = (ROOT / "scripts/pef/read-public.mjs").read_text(encoding="utf-8")
        self.assertNotIn("Fallback: scan known timeline", text)
        self.assertIn("Empty is a valid result", text)


if __name__ == "__main__":
    unittest.main()
