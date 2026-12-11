"""Verification gates for extracted PEF developments."""

from __future__ import annotations

import re
from typing import Any


VERIFIED = "verified"
PROVISIONAL = "provisional"
UNRESOLVED = "unresolved"
SPECULATIVE = "speculative"
HISTORICAL_REF = "historical_reference"
DISPUTED = "disputed"
REJECTED = "rejected"

# Explicit terminal states that must not be restored by legacy provisional records.
TERMINAL_BUCKETS = {VERIFIED, REJECTED, DISPUTED}

BUCKET_RANK = {
    REJECTED: 0,
    SPECULATIVE: 1,
    UNRESOLVED: 2,
    HISTORICAL_REF: 2,
    PROVISIONAL: 3,
    DISPUTED: 3,
    VERIFIED: 4,
}

DIRECT_QUOTE = re.compile(r'[“"]([^”"]{12,200})[”"]')
OFFICIAL_HOST = re.compile(
    r"(fec\.gov|democrats\.org|gop\.com|whitehouse\.gov|\.gov/)",
    re.I,
)
PRESIDENTIAL_CLAIM = re.compile(
    r"\b(presidential|for president|2028|exploratory committee|candidacy|primary debate|"
    r"running for president|will not run for president)\b",
    re.I,
)
SPECULATION_LANG = re.compile(
    r"\b(reportedly|rumored|could run|might run|may run|speculat(?:e|ion|ed)|sources say|"
    r"according to people familiar|expected to consider)\b",
    re.I,
)
HISTORICAL_CYCLE = re.compile(
    r"\b(19\d{2}|200[0-9]|201[0-9]|2020|2022|2024 primary|blue-wave midterms?)\b",
    re.I,
)


def classify_extraction(event: dict[str, Any]) -> str:
    """Assign a verification bucket. Formal announcements require stronger evidence."""
    # Honor explicit prior verification decisions first.
    prior = (event.get("verification_bucket") or "").lower()
    if prior in TERMINAL_BUCKETS and event.get("verificationLocked"):
        return prior
    if event.get("quarantined") or event.get("rejection_reason"):
        return REJECTED
    if event.get("historical_reference") or event.get("rule_id") == "historical_ref":
        return HISTORICAL_REF
    status = (event.get("verification_status") or "").lower()
    if status in {"rejected", "false_positive"}:
        return REJECTED
    if status in {"disputed"}:
        return DISPUTED
    if event.get("speculation") or status == "speculative" or event.get("speculative"):
        return SPECULATIVE
    if event.get("negated") or (event.get("extras") or {}).get("negated"):
        return REJECTED

    event_type = event.get("event_type") or ""
    reliability = (event.get("reliability") or event.get("source_reliability") or "").lower()
    confidence = (event.get("confidence_category") or "").lower()
    evidence_level = (event.get("evidence_level") or "").lower()
    has_url = bool(event.get("source_url"))

    if event_type in {"formal_announcement", "formal_presidential_announcement"}:
        if reliability in {"official", "primary"} and has_url and evidence_level in {"full_text", "official_record", ""}:
            return VERIFIED
        if reliability in {"official", "primary", "direct_or_reported"} and confidence == "high" and has_url:
            return PROVISIONAL
        if reliability in {"official", "primary"} and has_url:
            return PROVISIONAL
        return UNRESOLVED
    if event_type in {
        "presidential_primary_date",
        "presidential_caucus_date",
        "primary_debate_schedule",
        "debate_qualification_rule",
        "ballot_access_deadline",
        "fec_reporting_deadline",
    }:
        cal_status = (event.get("extras") or {}).get("calendar_status") or event.get("calendar_status")
        if cal_status in {"confirmed", "officially_scheduled"} and has_url:
            return VERIFIED if confidence in {"high", "medium"} else PROVISIONAL
        if cal_status in {"proposed", "tentative"}:
            return SPECULATIVE
        return PROVISIONAL if has_url else UNRESOLVED

    if event_type in {"fec_registration", "exploratory_committee"} and reliability == "official":
        # OpenFEC search hits are not automatically presidential filings.
        if event.get("fec_form_type") in {"F1", "F2"} and "president" in (event.get("excerpt") or "").lower():
            return VERIFIED
        return PROVISIONAL

    # Claim types that require claim-specific promote_with_evidence — never auto-verify
    # from generic high-confidence + full_text NLP classification alone.
    needs_claim_gate = event_type in {
        "decision_not_to_run",
        "expression_of_interest",
        "decision_deadline",
        "exploratory_committee",
        "campaign_staff_hire",
        "formal_announcement",
        "formal_presidential_announcement",
        "endorsement",
    }
    if confidence == "high" and has_url and not event.get("speculation"):
        if needs_claim_gate:
            return PROVISIONAL
        return VERIFIED if evidence_level in {"full_text", "official_record"} else PROVISIONAL
    if confidence == "medium" and has_url:
        return PROVISIONAL
    if confidence == "low" or event.get("speculation"):
        return SPECULATIVE
    return UNRESOLVED


def partition_events(events: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    buckets = {
        VERIFIED: [],
        PROVISIONAL: [],
        UNRESOLVED: [],
        SPECULATIVE: [],
        HISTORICAL_REF: [],
        DISPUTED: [],
        REJECTED: [],
    }
    for event in events:
        # Prefer stored terminal bucket over reclassification when locked/quarantined.
        stored = (event.get("verification_bucket") or "").lower()
        if stored in TERMINAL_BUCKETS and (
            event.get("verificationLocked") or event.get("quarantined") or stored == REJECTED
        ):
            bucket = stored
        else:
            bucket = classify_extraction(event)
        row = dict(event)
        row["verification_bucket"] = bucket
        buckets.setdefault(bucket, []).append(row)
    return buckets


def merge_verification_state(existing: dict[str, Any] | None, incoming: dict[str, Any]) -> str:
    """Transition rules: rejected/verified are sticky unless explicitly corrected."""
    if not existing:
        return incoming.get("verification_bucket") or classify_extraction(incoming)
    old = (existing.get("verification_bucket") or "").lower()
    new = (incoming.get("verification_bucket") or classify_extraction(incoming)).lower()
    if existing.get("verificationLocked") and old in TERMINAL_BUCKETS:
        # Allow explicit documented upgrades/corrections only.
        if incoming.get("forceVerificationUpdate"):
            return new
        return old
    if old == REJECTED and new != REJECTED and not incoming.get("forceVerificationUpdate"):
        return REJECTED
    if old == VERIFIED and new != VERIFIED and not incoming.get("forceVerificationUpdate"):
        # Do not silently downgrade verified events.
        return VERIFIED
    # Otherwise allow monotonic improvement by rank.
    if BUCKET_RANK.get(new, 0) >= BUCKET_RANK.get(old, 0):
        return new
    return old


def promote_with_evidence(event: dict[str, Any]) -> dict[str, Any]:
    """Deterministic verification decision from retained evidence metadata + excerpt."""
    et = event.get("event_type") or ""
    excerpt = event.get("excerpt") or ""
    url = event.get("source_url") or ""
    reliability = (event.get("reliability") or event.get("source_reliability") or "").lower()
    evidence = (event.get("evidence_level") or "").lower()
    extras = event.get("extras") or {}

    # Hard rejects — but decision_not_to_run is an affirmative decline claim that contains "not".
    if extras.get("negated") and et != "decision_not_to_run":
        return {
            "status": "rejected",
            "bucket": REJECTED,
            "reason": "negated_or_non_affirmative_claim",
            "eventUpdates": {"verification_status": "rejected", "verificationLocked": True, "quarantined": True},
        }
    if event.get("speculative") and et == "formal_presidential_announcement":
        return {
            "status": "needs_evidence",
            "bucket": SPECULATIVE,
            "reason": "speculative_formal_announcement",
            "eventUpdates": {"speculative": True},
        }
    if not PRESIDENTIAL_CLAIM.search(excerpt) and et not in {
        "presidential_primary_date",
        "presidential_caucus_date",
        "primary_debate_schedule",
        "debate_qualification_rule",
        "ballot_access_deadline",
        "fec_reporting_deadline",
        "party_calendar_development",
        "fec_registration",
    }:
        return {
            "status": "rejected",
            "bucket": REJECTED,
            "reason": "no_presidential_cycle_context_in_excerpt",
            "eventUpdates": {
                "verification_status": "rejected",
                "verificationLocked": True,
                "quarantined": True,
                "rejection_reason": "no_presidential_context",
            },
        }

    official = bool(OFFICIAL_HOST.search(url)) or reliability in {"official", "primary"}
    has_quote = bool(DIRECT_QUOTE.search(excerpt))
    attributable = official or has_quote or reliability in {"direct_or_reported", "official", "primary"}
    speculative_lang = bool(SPECULATION_LANG.search(excerpt))
    historical_cycle = bool(HISTORICAL_CYCLE.search(excerpt)) and "2028" not in excerpt

    if speculative_lang and not (official and has_quote):
        return {
            "status": "rejected" if et in {"formal_presidential_announcement", "formal_announcement"} else "needs_evidence",
            "bucket": REJECTED if et in {"formal_presidential_announcement", "formal_announcement"} else SPECULATIVE,
            "reason": "speculative_reporting_language",
            "eventUpdates": {
                "verification_status": "speculative",
                "speculative": True,
                "rejection_reason": "speculative_language" if et.startswith("formal") else None,
            },
        }

    if historical_cycle and et in {
        "expression_of_interest",
        "exploratory_committee",
        "formal_presidential_announcement",
        "formal_announcement",
        "campaign_staff_hire",
        "decision_deadline",
    }:
        return {
            "status": "rejected",
            "bucket": REJECTED,
            "reason": "historical_cycle_reference_not_contemporary",
            "eventUpdates": {
                "verification_status": "rejected",
                "verificationLocked": True,
                "quarantined": True,
                "historical_reference": True,
                "rejection_reason": "historical_reference",
            },
        }

    if et in {"formal_presidential_announcement", "formal_announcement"}:
        if official and attributable and ("announc" in excerpt.lower() or "running for president" in excerpt.lower()):
            return {
                "status": "verified",
                "bucket": VERIFIED,
                "reason": "official_or_direct_announcement_statement",
                "eventUpdates": {
                    "verification_status": "verified",
                    "verificationLocked": True,
                    "reliability": "official" if official else reliability,
                },
            }
        return {
            "status": "needs_evidence",
            "bucket": PROVISIONAL,
            "reason": "formal_announcement_requires_stronger_confirmation",
            "eventUpdates": {},
        }

    if et in {
        "presidential_primary_date",
        "presidential_caucus_date",
        "primary_debate_schedule",
        "debate_qualification_rule",
        "ballot_access_deadline",
        "fec_reporting_deadline",
    }:
        cal = extras.get("calendar_status") or event.get("calendar_status")
        if official and cal in {"confirmed", "officially_scheduled"}:
            return {
                "status": "verified",
                "bucket": VERIFIED,
                "reason": "official_calendar_confirmation",
                "eventUpdates": {"verification_status": "verified", "verificationLocked": True},
            }
        if official and PRESIDENTIAL_CLAIM.search(excerpt):
            return {
                "status": "needs_evidence",
                "bucket": PROVISIONAL,
                "reason": "official_page_mentions_calendar_without_confirmed_status",
                "eventUpdates": {},
            }

    if et == "exploratory_committee":
        if not re.search(r"\bexploratory committee\b", excerpt, re.I):
            return {
                "status": "rejected",
                "bucket": REJECTED,
                "reason": "exploratory_label_without_committee_phrase",
                "eventUpdates": {
                    "verification_status": "rejected",
                    "verificationLocked": True,
                    "quarantined": True,
                    "rejection_reason": "missing_exploratory_committee_phrase",
                },
            }
        if official and PRESIDENTIAL_CLAIM.search(excerpt):
            return {
                "status": "verified",
                "bucket": VERIFIED,
                "reason": "official_exploratory_committee",
                "eventUpdates": {"verification_status": "verified", "verificationLocked": True},
            }
        return {
            "status": "needs_evidence",
            "bucket": PROVISIONAL,
            "reason": "exploratory_committee_needs_official_confirmation",
            "eventUpdates": {},
        }

    if et in {"decision_not_to_run", "expression_of_interest", "decision_deadline"}:
        strong_decline = bool(
            re.search(
                r"\b(?:I am|I'm|I will)\s+not\s+running\s+for\s+president\b|"
                r"\bwill not run for president\b|"
                r"\bnot going to change my mind\b.{0,80}\bnot running for president\b",
                excerpt,
                re.I,
            )
        )
        if speculative_lang and et != "decision_not_to_run":
            return {
                "status": "needs_evidence",
                "bucket": SPECULATIVE,
                "reason": "speculative_reporting_language",
                "eventUpdates": {"speculative": True},
            }
        if attributable and PRESIDENTIAL_CLAIM.search(excerpt) and not extras.get("negated") and (
            not speculative_lang or strong_decline
        ):
            # Direct first-person decline / interest with attributable reporting.
            if official or has_quote or strong_decline:
                return {
                    "status": "verified",
                    "bucket": VERIFIED,
                    "reason": (
                        "attributable_presidential_decline"
                        if et == "decision_not_to_run" or strong_decline
                        else "attributable_presidential_statement"
                    ),
                    "eventUpdates": {"verification_status": "verified", "verificationLocked": True},
                }
            return {
                "status": "needs_evidence",
                "bucket": PROVISIONAL,
                "reason": "presidential_claim_lacks_direct_quote_or_official_source",
                "eventUpdates": {},
            }

    if et == "campaign_staff_hire":
        if "presidential" in excerpt.lower() and attributable:
            return {
                "status": "verified",
                "bucket": VERIFIED,
                "reason": "attributable_presidential_staffing",
                "eventUpdates": {"verification_status": "verified", "verificationLocked": True},
            }

    # Default: remain provisional / speculative — do not invent verification.
    bucket = classify_extraction(event)
    if bucket in {SPECULATIVE, UNRESOLVED, PROVISIONAL}:
        return {
            "status": "needs_evidence",
            "bucket": bucket if bucket != UNRESOLVED else PROVISIONAL,
            "reason": "insufficient_attributable_evidence",
            "eventUpdates": {},
        }
    return {"status": bucket, "bucket": bucket, "reason": "classified", "eventUpdates": {}}


def dedupe_syndicated(events: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    """Collapse syndicated copies of the same underlying report."""
    seen: dict[str, dict[str, Any]] = {}
    removed = 0
    for event in events:
        key = (
            f"{event.get('event_type')}|{event.get('candidate_id') or event.get('candidateId')}|"
            f"{(event.get('event_date') or '')[:10]}|"
            f"{(event.get('excerpt') or '')[:120].lower()}"
        )
        if key in seen:
            removed += 1
            prev = seen[key]
            sources = list(prev.get("supporting_sources") or [])
            url = event.get("source_url")
            if url and url not in sources:
                sources.append(url)
            prev["supporting_sources"] = sources
            continue
        row = dict(event)
        if event.get("source_url"):
            row["supporting_sources"] = [event["source_url"]]
        seen[key] = row
    return list(seen.values()), removed
