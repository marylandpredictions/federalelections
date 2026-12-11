"""Verification gates for extracted PEF developments."""

from __future__ import annotations

from typing import Any


VERIFIED = "verified"
PROVISIONAL = "provisional"
UNRESOLVED = "unresolved"
SPECULATIVE = "speculative"
HISTORICAL_REF = "historical_reference"
DISPUTED = "disputed"
REJECTED = "rejected"


def classify_extraction(event: dict[str, Any]) -> str:
    """Assign a verification bucket. Formal announcements require stronger evidence."""
    if event.get("historical_reference") or event.get("rule_id") == "historical_ref":
        return HISTORICAL_REF
    status = (event.get("verification_status") or "").lower()
    if status in {"rejected", "false_positive"}:
        return REJECTED
    if status in {"disputed"}:
        return DISPUTED
    if event.get("speculation") or status == "speculative":
        return SPECULATIVE
    if event.get("negated"):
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

    if confidence == "high" and has_url and not event.get("speculation"):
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
        bucket = classify_extraction(event)
        row = dict(event)
        row["verification_bucket"] = bucket
        buckets.setdefault(bucket, []).append(row)
    return buckets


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
