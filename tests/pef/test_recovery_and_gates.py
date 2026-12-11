"""Interrupted research, integrity failures, and recovery artifact tests."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import pef.config as cfg
from pef.events.integrity import prepublish_check, validate_pef_json_artifacts
from pef.events.store import merge_event
from pef.events.verification import classify_extraction
from pef.nlp.pipeline import extract_events
from pef.research import logging_util
from pef.research.recovery import build_recovery_artifact, restore_from_recovery


class RecoveryAndGateTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name) / "pef"
        for sub in ("events", "research", "articles/store", "forecasts", "ledger", "candidates", "backfill"):
            (self.data_dir / sub).mkdir(parents=True, exist_ok=True)

        self._orig_data = cfg.DATA_DIR
        cfg.DATA_DIR = self.data_dir

        self._scan = mock.patch(
            "pef.events.integrity.scan_conflict_markers",
            return_value=[],
        )
        self._scan.start()
        self._seed_minimal_store()

    def tearDown(self) -> None:
        cfg.DATA_DIR = self._orig_data
        self._scan.stop()
        self._tmp.cleanup()

    def _seed_minimal_store(self) -> None:
        events = [
            {
                "event_id": "ok1",
                "verification_bucket": "rejected",
                "verification_status": "rejected",
                "verificationLocked": True,
            }
        ]
        (self.data_dir / "events" / "canonical-events.jsonl").write_text(
            "".join(json.dumps(e) + "\n" for e in events), encoding="utf-8"
        )
        buckets = {
            "verified": 0,
            "provisional": 0,
            "unresolved": 0,
            "speculative": 0,
            "historical_reference": 0,
            "disputed": 0,
            "rejected": 1,
        }
        index = {"count": 1, "buckets": buckets, "publicVerifiedCount": 0, "added": 0, "updated": 0}
        (self.data_dir / "events" / "canonical-index.json").write_text(json.dumps(index) + "\n", encoding="utf-8")
        (self.data_dir / "events" / "verified-developments.json").write_text(
            json.dumps({"count": 0, "events": []}) + "\n", encoding="utf-8"
        )
        (self.data_dir / "events" / "developments-all.json").write_text(
            json.dumps({"buckets": buckets, "events": {}}) + "\n", encoding="utf-8"
        )
        (self.data_dir / "research" / "task-queue.json").write_text(
            json.dumps(
                {
                    "tasks": {
                        "t-complete": {"taskId": "t-complete", "status": "complete", "articlesProcessed": 3},
                        "t-pending": {"taskId": "t-pending", "status": "pending", "articlesProcessed": 0},
                    },
                    "stats": {},
                }
            )
            + "\n",
            encoding="utf-8",
        )
        (self.data_dir / "research" / "checkpoints.json").write_text(
            json.dumps({"summary": {"articlesRetrieved": 3}, "status": "partial"}) + "\n", encoding="utf-8"
        )
        (self.data_dir / "status.json").write_text(json.dumps({"health": "ok"}) + "\n", encoding="utf-8")
        (self.data_dir / "config.json").write_text(json.dumps({"modelVersion": "pef-hazard-v2.0"}) + "\n", encoding="utf-8")
        (self.data_dir / "articles" / "store" / "abc123.json").write_text(
            json.dumps(
                {
                    "fingerprint": "abc123",
                    "url": "https://example.com/a",
                    "title": "Example",
                    "text": "short excerpt only",
                    "api_key": "SECRET_SHOULD_NOT_APPEAR",
                }
            )
            + "\n",
            encoding="utf-8",
        )

    def test_calendar_extract_aligns_status_on_merge(self):
        article = {
            "title": "Iowa sets 2028 presidential caucus date",
            "text": (
                "The Iowa Democratic Party confirmed the presidential caucus will be held "
                "on February 5, 2028. Officials said the date is officially scheduled."
            ),
            "url": "https://example.com/caucus",
            "published_at": "2026-12-11",
            "source": "rss",
        }
        extracted = extract_events(article, [])
        self.assertTrue(extracted)
        raw = extracted[0].to_dict()
        raw["verification_bucket"] = classify_extraction(raw)
        self.assertEqual(raw["verification_status"], "calendar_extracted")
        self.assertEqual(raw["verification_bucket"], "verified")
        merged = merge_event(None, raw)
        self.assertEqual(merged["verification_bucket"], "verified")
        self.assertEqual(merged["verification_status"], "verified")

    def test_research_scope_ignores_broken_forecast(self):
        (self.data_dir / "forecasts" / "latest.json").write_text("{not-valid-json", encoding="utf-8")
        research = validate_pef_json_artifacts(scope="research")
        full = validate_pef_json_artifacts(scope="all")
        self.assertTrue(research["ok"])
        self.assertFalse(full["ok"])
        gate_research = prepublish_check(reconcile=True, scope="research")
        gate_all = prepublish_check(reconcile=True, scope="all")
        self.assertTrue(gate_research["ok"])
        self.assertFalse(gate_all["ok"])

    def test_prepublish_repairs_interim_status_mismatch(self):
        events = [
            {
                "event_id": "cal1",
                "event_type": "presidential_caucus_date",
                "verification_bucket": "verified",
                "verification_status": "calendar_extracted",
                "confidence_category": "medium",
                "source_url": "https://example.com/c",
                "extras": {"calendar_status": "confirmed"},
            }
        ]
        (self.data_dir / "events" / "canonical-events.jsonl").write_text(
            "".join(json.dumps(e) + "\n" for e in events), encoding="utf-8"
        )
        gate = prepublish_check(reconcile=True, scope="research")
        self.assertTrue(gate["ok"])
        self.assertGreaterEqual(int(gate.get("statusRepaired") or 0), 1)
        self.assertFalse(gate.get("statusBucketMismatches"))

    def test_logging_suppresses_repeats_without_stderr_mirror(self):
        logging_util.reset_pef_log_stats()
        prints: list[str] = []

        def capture(msg, flush=False):
            prints.append(str(msg))

        with mock.patch("builtins.print", side_effect=capture):
            logging_util.pef_log("hello once")
            logging_util.pef_log("hello once")
            logging_util.pef_log("hello once")
        # First line printed; repeats suppressed until threshold.
        self.assertEqual(sum(1 for p in prints if p.startswith("[PEF ") and "hello once" in p and "repeated" not in p), 1)
        self.assertGreaterEqual(logging_util.pef_log_stats()["suppressedRepeats"], 2)

    def test_recovery_skips_completed_tasks(self):
        with mock.patch("pef.ingest.source_registry.public_health_summary", return_value={"ok": True}):
            built = build_recovery_artifact(self.data_dir / "recovery" / "latest")
        self.assertTrue(built["ok"])
        pack = self.data_dir / "recovery" / "latest"
        art = json.loads((pack / "articles" / "store" / "abc123.json").read_text(encoding="utf-8"))
        self.assertNotIn("text", art)
        self.assertNotIn("api_key", art)
        self.assertNotIn("SECRET", (pack / "articles" / "store" / "abc123.json").read_text(encoding="utf-8"))
        report = restore_from_recovery(pack, dry_run=False)
        self.assertTrue(report["ok"])
        self.assertGreaterEqual(report["tasksSkippedComplete"], 1)
        queue = json.loads((self.data_dir / "research" / "task-queue.json").read_text(encoding="utf-8"))
        self.assertEqual(queue["tasks"]["t-complete"]["status"], "complete")


if __name__ == "__main__":
    unittest.main()
