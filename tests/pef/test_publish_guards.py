"""Publication safeguards: invalid PEF artifacts must not be committed/pushed."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from pef.events import integrity as integrity_mod
from pef.events.integrity import (
    derive_bucket_counts,
    prepublish_check,
    reconcile_index_buckets,
)
from pef.research import publish_progress


def _write_store(data_dir: Path, events: list[dict], *, bump_index: dict | None = None) -> None:
    events_dir = data_dir / "events"
    events_dir.mkdir(parents=True, exist_ok=True)
    (events_dir / "canonical-events.jsonl").write_text(
        "".join(json.dumps(e) + "\n" for e in events),
        encoding="utf-8",
    )
    buckets = derive_bucket_counts(events)
    index = {
        "updatedAt": "2026-12-11T00:00:00Z",
        "count": len(events),
        "buckets": buckets,
        "publicVerifiedCount": buckets.get("verified", 0),
        "added": 0,
        "updated": 0,
    }
    if bump_index:
        index.update(bump_index)
    (events_dir / "canonical-index.json").write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    verified = [e for e in events if e.get("verification_bucket") == "verified" and not e.get("supersededBy")]
    (events_dir / "verified-developments.json").write_text(
        json.dumps({"updatedAt": "2026-12-11T00:00:00Z", "count": len(verified), "events": verified}, indent=2)
        + "\n",
        encoding="utf-8",
    )
    (events_dir / "developments-all.json").write_text(
        json.dumps({"updatedAt": "2026-12-11T00:00:00Z", "buckets": buckets, "events": {}}, indent=2) + "\n",
        encoding="utf-8",
    )


class PublishGuardTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name) / "pef"
        self.data_dir.mkdir(parents=True)
        self._data_patch = mock.patch.object(integrity_mod.pef_config, "DATA_DIR", self.data_dir)
        self._data_patch.start()
        # validate_pef_json_artifacts / scan walk DATA_DIR only for JSON — also patch root scan to temp.
        self._scan_patch = mock.patch.object(
            integrity_mod,
            "scan_conflict_markers",
            side_effect=lambda root=None: integrity_mod.scan_conflict_markers(self.data_dir.parent),
        )
        # Default: only scan our temp tree (avoid whole repo).
        self._scan_patch.stop()
        self._scan_patch = mock.patch(
            "pef.events.integrity.scan_conflict_markers",
            side_effect=lambda root=None: integrity_mod.CONFLICT_RE
            and [
                {"path": p.relative_to(self.data_dir).as_posix(), "markers": True}
                for p in self.data_dir.rglob("*")
                if p.is_file()
                and integrity_mod.CONFLICT_RE.search(p.read_text(encoding="utf-8", errors="ignore"))
            ],
        )
        self._scan_patch.start()

    def tearDown(self) -> None:
        self._data_patch.stop()
        self._scan_patch.stop()
        self._tmp.cleanup()

    def test_prepublish_fails_on_conflict_markers(self):
        events = [
            {
                "event_id": "e1",
                "verification_bucket": "rejected",
                "verification_status": "rejected",
                "verificationLocked": True,
            }
        ]
        _write_store(self.data_dir, events)
        idx = self.data_dir / "events" / "canonical-index.json"
        idx.write_text("<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> other\n", encoding="utf-8")
        result = prepublish_check(reconcile=False)
        self.assertFalse(result["ok"])
        self.assertTrue(result["conflicts"] or not result["validation"]["ok"])

    def test_prepublish_fails_on_malformed_jsonl(self):
        events_dir = self.data_dir / "events"
        events_dir.mkdir(parents=True, exist_ok=True)
        (events_dir / "canonical-events.jsonl").write_text("{not-json\n", encoding="utf-8")
        (events_dir / "canonical-index.json").write_text(
            json.dumps({"count": 0, "buckets": {}}) + "\n", encoding="utf-8"
        )
        (events_dir / "verified-developments.json").write_text(
            json.dumps({"count": 0, "events": []}) + "\n", encoding="utf-8"
        )
        result = prepublish_check(reconcile=False)
        self.assertFalse(result["ok"])
        self.assertFalse(result["validation"]["ok"])

    def test_reconcile_repairs_stale_index_buckets_without_changing_events(self):
        events = [
            {
                "event_id": "keep",
                "verification_bucket": "verified",
                "verification_status": "verified",
                "verificationLocked": True,
                "candidate_id": "gretchen-whitmer",
                "event_type": "decision_not_to_run",
                "excerpt": '"I am not running for president in 2028," said Whitmer.',
                "source_url": "https://example.com/w",
            },
            {
                "event_id": "rej",
                "verification_bucket": "rejected",
                "verification_status": "rejected",
                "verificationLocked": True,
            },
        ]
        _write_store(
            self.data_dir,
            events,
            bump_index={"count": 99, "buckets": {"verified": 50, "rejected": 0}},
        )
        before_lines = (self.data_dir / "events" / "canonical-events.jsonl").read_text(encoding="utf-8")
        repaired = reconcile_index_buckets(rewrite_feeds=True)
        self.assertTrue(repaired["ok"])
        self.assertTrue(repaired["reconciled"])
        after_lines = (self.data_dir / "events" / "canonical-events.jsonl").read_text(encoding="utf-8")
        self.assertEqual(before_lines, after_lines)
        index = json.loads((self.data_dir / "events" / "canonical-index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["count"], 2)
        self.assertEqual(index["buckets"]["verified"], 1)
        self.assertEqual(index["buckets"]["rejected"], 1)
        gate = prepublish_check(reconcile=True)
        self.assertTrue(gate["ok"])
        self.assertTrue(gate["bucketsMatch"])

    def test_status_bucket_mismatch_blocks_publish(self):
        # Hard contradiction (not an NLP interim status) must still fail the gate.
        events = [
            {
                "event_id": "bad",
                "verification_bucket": "verified",
                "verification_status": "rejected",
                "verificationLocked": True,
            }
        ]
        _write_store(self.data_dir, events)
        result = prepublish_check(reconcile=True)
        self.assertFalse(result["ok"])
        self.assertTrue(result["statusBucketMismatches"])

    def test_publish_refuses_commit_when_gate_fails(self):
        events = [
            {
                "event_id": "bad",
                "verification_bucket": "verified",
                "verification_status": "rejected",
                "verificationLocked": True,
            }
        ]
        _write_store(self.data_dir, events)
        calls: list[list[str]] = []

        def fake_run(cmd, cwd):
            calls.append(list(cmd))
            class R:
                returncode = 0
                stdout = ""
                stderr = ""
            return R()

        with mock.patch.object(publish_progress, "_run", side_effect=fake_run):
            result = publish_progress.publish_pef_artifacts(
                Path(self._tmp.name),
                message="should not commit",
                push=True,
                require_prepublish=True,
            )
        self.assertFalse(result["ok"])
        self.assertIn("prepublish-check failed", result["error"] or "")
        self.assertFalse(any(cmd[:2] == ["git", "commit"] for cmd in calls))
        self.assertFalse(any(cmd[:2] == ["git", "push"] for cmd in calls))

    def test_publish_rechecks_after_rebase_before_push(self):
        events = [
            {
                "event_id": "ok",
                "verification_bucket": "rejected",
                "verification_status": "rejected",
                "verificationLocked": True,
            }
        ]
        _write_store(self.data_dir, events)
        gate_calls = {"n": 0}
        real_gate = publish_progress.run_prepublish_gate

        def counting_gate(**kwargs):
            gate_calls["n"] += 1
            # After rebase (3rd gate call: before, after add, after rebase), inject failure.
            if gate_calls["n"] >= 3:
                return {"ok": False, "conflicts": [{"path": "data/pef/events/canonical-index.json"}]}
            return real_gate(**kwargs)

        def fake_run(cmd, cwd):
            class R:
                returncode = 0
                stdout = ""
                stderr = ""
            # Make staged diff non-empty so commit path runs.
            if cmd[:3] == ["git", "diff", "--cached"]:
                R.returncode = 1
            return R()

        with mock.patch.object(publish_progress, "_run", side_effect=fake_run):
            with mock.patch.object(publish_progress, "run_prepublish_gate", side_effect=counting_gate):
                result = publish_progress.publish_pef_artifacts(
                    Path(self._tmp.name),
                    message="checkpoint",
                    rebase_ref="main",
                    push=True,
                    require_prepublish=True,
                )
        self.assertFalse(result["ok"])
        self.assertIn("after rebase", result["error"] or "")
        self.assertTrue(result.get("localCommitCreated"))
        self.assertFalse(result.get("remoteCheckpointPushed"))
        self.assertGreaterEqual(gate_calls["n"], 3)


if __name__ == "__main__":
    unittest.main()
