"""Versioned political calendar event schema for PEF."""

from __future__ import annotations

from typing import Any


EVENT_CATEGORIES = {
    "presidential_primary",
    "presidential_caucus",
    "super_tuesday",
    "primary_debate",
    "debate_qualification_deadline",
    "ballot_filing_deadline",
    "petition_deadline",
    "fec_reporting_deadline",
    "national_convention",
    "candidate_decision_deadline",
    "party_meeting",
    "other",
}

EVENT_STATUSES = {
    "proposed",
    "tentative",
    "officially_scheduled",
    "confirmed",
    "rescheduled",
    "cancelled",
    "completed",
    "disputed",
    "unknown",
}

PARTIES = {"D", "R", "O", "ALL"}


def normalize_calendar_event(raw: dict[str, Any]) -> dict[str, Any]:
    status = raw.get("status") or "unknown"
    if status not in EVENT_STATUSES:
        status = "unknown"
    category = raw.get("category") or "other"
    if category not in EVENT_CATEGORIES:
        category = "other"
    party = (raw.get("party") or "ALL").upper()
    if party not in PARTIES:
        party = "O"
    return {
        "eventId": raw.get("eventId") or raw.get("event_id"),
        "electionCycle": int(raw.get("electionCycle") or raw.get("election_cycle") or 0) or None,
        "category": category,
        "name": raw.get("name") or "",
        "party": party,
        "candidateIds": list(raw.get("candidateIds") or raw.get("candidate_ids") or []),
        "jurisdiction": raw.get("jurisdiction"),
        "scheduledDate": raw.get("scheduledDate") or raw.get("scheduled_date"),
        "scheduledEndDate": raw.get("scheduledEndDate") or raw.get("scheduled_end_date"),
        "announcedDate": raw.get("announcedDate") or raw.get("announced_date"),
        "publicationDate": raw.get("publicationDate") or raw.get("publication_date"),
        "publiclyAvailableDate": raw.get(
            "publiclyAvailableDate",
            raw.get("publicly_available_date") or raw.get("announcedDate") or raw.get("publicationDate"),
        ),
        "retrievedAt": raw.get("retrievedAt") or raw.get("retrieved_at"),
        "status": status,
        "sourceUrl": raw.get("sourceUrl") or raw.get("source_url"),
        "evidence": raw.get("evidence") or [],
        "previousScheduledDate": raw.get("previousScheduledDate") or raw.get("previous_scheduled_date"),
        "revisionHistory": list(raw.get("revisionHistory") or []),
        "cancelled": bool(raw.get("cancelled") or status == "cancelled"),
        "qualificationRequirements": raw.get("qualificationRequirements") or raw.get("qualification_requirements"),
        "filingRequirements": raw.get("filingRequirements") or raw.get("filing_requirements"),
        "sourceReliability": raw.get("sourceReliability") or raw.get("source_reliability") or "unknown",
        "estimated": bool(raw.get("estimated") or False),
        "layer": raw.get("layer") or "calendar",
    }


def calendar_as_of(events: list[dict[str, Any]], as_of: str) -> list[dict[str, Any]]:
    """Return calendar state known at as_of (prevents future calendar leakage)."""
    cutoff = as_of[:10]
    visible = []
    for event in events:
        available = (event.get("publiclyAvailableDate") or event.get("retrievedAt") or "")[:10]
        if not available or available <= cutoff:
            # Apply revisions only if revision became public by as_of.
            history = event.get("revisionHistory") or []
            current = dict(event)
            for rev in history:
                rev_date = (rev.get("publiclyAvailableDate") or "")[:10]
                if rev_date and rev_date <= cutoff:
                    current.update({k: v for k, v in rev.items() if k != "publiclyAvailableDate"})
            visible.append(current)
    return visible
