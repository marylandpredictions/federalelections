"""Integrity cleanup, claim-gate verification, and feature dedupe."""

from __future__ import annotations

import unittest

from pef.events.integrity import claim_fingerprint, merge_whitmer_declines, align_verification_fields
from pef.events.verification import classify_extraction, promote_with_evidence
from pef.research.runner import _recompute_features


class IntegrityCleanupTests(unittest.TestCase):
    def test_high_confidence_decline_does_not_auto_verify(self):
        event = {
            "event_type": "decision_not_to_run",
            "confidence_category": "high",
            "evidence_level": "full_text",
            "source_url": "https://example.com/story",
            "excerpt": "Gretchen Whitmer shuts the door on presidential bid",
            "candidate_id": "gretchen-whitmer",
        }
        self.assertEqual(classify_extraction(event), "provisional")

    def test_promote_verifies_first_person_decline_quote(self):
        event = {
            "event_type": "decision_not_to_run",
            "candidate_id": "gretchen-whitmer",
            "candidate_name": "Gretchen Whitmer",
            "source_url": "https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197",
            "excerpt": '"I am not running for president in 2028," said Whitmer.',
            "evidence_level": "full_text",
            "reliability": "direct_or_reported",
        }
        decision = promote_with_evidence(event)
        self.assertEqual(decision["bucket"], "verified")
        self.assertIn("decline", decision["reason"])

    def test_merge_whitmer_collapses_triplicate(self):
        events = [
            {
                "event_id": "diag-a",
                "event_type": "decision_not_to_run",
                "candidate_id": "gretchen-whitmer",
                "candidate_name": "Gretchen Whitmer",
                "publication_date": "2026-12-10",
                "source_url": "https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197",
                "excerpt": "Gretchen Whitmer shuts the door on presidential bid",
                "diagnosticHarness": True,
                "verification_bucket": "verified",
            },
            {
                "event_id": "diag-quote",
                "event_type": "decision_not_to_run",
                "candidate_id": None,
                "publication_date": "2026-12-10",
                "source_url": "https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197",
                "excerpt": "I am not running for president in 2028,” said Whitmer.",
                "diagnosticHarness": True,
                "verification_bucket": "verified",
            },
            {
                "event_id": "rss-auto",
                "event_type": "decision_not_to_run",
                "candidate_id": "gretchen-whitmer",
                "candidate_name": "Gretchen Whitmer",
                "publication_date": "2026-12-10",
                "source_url": "https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197",
                "excerpt": "Gretchen Whitmer shuts the door on presidential bid headline only",
                "verification_bucket": "verified",
            },
            {
                "event_id": "other",
                "event_type": "decision_not_to_run",
                "candidate_id": "jon-ossoff",
                "excerpt": "I am not running for President in 2028.",
                "source_url": "https://example.com/ossoff",
                "verification_bucket": "rejected",
            },
        ]
        merged, info = merge_whitmer_declines(events)
        self.assertEqual(info["kept"], "rss-auto")
        self.assertEqual(info["merged"], 2)
        kept = next(e for e in merged if e["event_id"] == "rss-auto")
        self.assertEqual(kept["candidate_id"], "gretchen-whitmer")
        self.assertIn("not running for president in 2028", kept["excerpt"].lower())
        self.assertTrue(kept["productionDiscovery"])
        self.assertFalse(kept["diagnosticHarness"])
        self.assertEqual(kept["verification_bucket"], "verified")
        self.assertEqual(kept["verification_status"], "verified")
        superseded = [e for e in merged if e["event_id"] in {"diag-a", "diag-quote"}]
        self.assertTrue(all(e["verification_bucket"] == "rejected" for e in superseded))
        self.assertTrue(all(e.get("supersededBy") == "rss-auto" for e in superseded))
        ossoff = next(e for e in merged if e["event_id"] == "other")
        self.assertEqual(ossoff["verification_bucket"], "rejected")

    def test_feature_dedupe_by_claim_fingerprint(self):
        fp = claim_fingerprint(
            {
                "event_type": "decision_not_to_run",
                "candidate_id": "gretchen-whitmer",
                "excerpt": '"I am not running for president in 2028," said Whitmer.',
            }
        )
        events = [
            {
                "event_id": "a",
                "event_type": "decision_not_to_run",
                "candidate_id": "gretchen-whitmer",
                "verification_bucket": "verified",
                "claimFingerprint": fp,
                "excerpt": '"I am not running for president in 2028," said Whitmer.',
                "event_date": "2026-12-10",
            },
            {
                "event_id": "b",
                "event_type": "decision_not_to_run",
                "candidate_id": "gretchen-whitmer",
                "verification_bucket": "verified",
                "claimFingerprint": fp,
                "excerpt": '"I am not running for president in 2028," said Whitmer.',
                "event_date": "2026-12-10",
                "diagnosticHarness": True,
            },
        ]
        features = _recompute_features(events, {"id": "gretchen-whitmer"})
        # Diagnostic duplicate skipped; one decline contribution only.
        self.assertGreater(float(features["decline_signal"]), 0.0)
        self.assertLessEqual(float(features["decline_signal"]), 0.8 + 1e-9)
        self.assertAlmostEqual(float(features["coverage_score"]), 0.4, places=5)

    def test_align_status_bucket(self):
        row = align_verification_fields(
            {
                "verification_bucket": "verified",
                "verification_status": "needs_review",
                "verificationLocked": True,
            }
        )
        self.assertEqual(row["verification_status"], "verified")


if __name__ == "__main__":
    unittest.main()
