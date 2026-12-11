"""Reassess provisional/speculative canonical events without new network research."""

from __future__ import annotations

from typing import Any

from .store import load_all_events, upsert_events
from .verification import REJECTED, classify_extraction, promote_with_evidence
from .verify_queue import enqueue_provisional


def reassess_provisional_archive(*, limit: int = 500) -> dict[str, Any]:
    events = load_all_events()
    examined = 0
    rejected = 0
    retained_provisional = 0
    retained_speculative = 0
    promoted = 0
    needs_evidence = 0
    duplicates_skipped = 0
    updates: list[dict] = []
    seen = set()

    for event in events:
        bucket = (event.get("verification_bucket") or classify_extraction(event)).lower()
        if bucket not in {"provisional", "speculative", "unresolved"}:
            continue
        eid = event.get("event_id") or event.get("eventId")
        if not eid or eid in seen:
            duplicates_skipped += 1
            continue
        seen.add(eid)
        examined += 1
        if examined > limit:
            break
        decision = promote_with_evidence(event)
        row = dict(event)
        row.update(decision.get("eventUpdates") or {})
        row["verification_bucket"] = decision["bucket"]
        row["reassessedAt"] = decision.get("reason")
        if decision["bucket"] == "verified":
            promoted += 1
            row["verificationLocked"] = True
        elif decision["bucket"] == REJECTED:
            rejected += 1
            row["quarantined"] = True
            row["verificationLocked"] = True
        elif bucket == "speculative" or decision["bucket"] == "speculative":
            retained_speculative += 1
            needs_evidence += 1
        else:
            retained_provisional += 1
            needs_evidence += 1
        updates.append(row)

    index = upsert_events(updates) if updates else {"count": len(events), "added": 0, "updated": 0}
    enqueue_provisional([u for u in updates if u.get("verification_bucket") == "provisional"])
    return {
        "examined": examined,
        "rejected": rejected,
        "promotedVerified": promoted,
        "retainedProvisional": retained_provisional,
        "retainedSpeculative": retained_speculative,
        "needsEvidence": needs_evidence,
        "duplicatesSkipped": duplicates_skipped,
        "store": index,
        "note": (
            "Reassessment uses retained excerpts/metadata only. "
            "No verified events are manufactured without attributable evidence."
        ),
    }
