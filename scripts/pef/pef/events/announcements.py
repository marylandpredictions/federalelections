"""Autonomous verified-announcement processing and sequence progression."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, ensure_directories


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def announcements_state_path() -> Path:
    return DATA_DIR / "announcements" / "sequence-state.json"


def load_sequence_state() -> dict[str, Any]:
    path = announcements_state_path()
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "electionCycle": 2028,
        "announcementSequence": 1,
        "partySequences": {"D": 1, "R": 1, "O": 1},
        "announcedCandidateIds": [],
        "announcements": [],
        "updatedAt": None,
    }


def save_sequence_state(state: dict[str, Any]) -> None:
    ensure_directories()
    path = announcements_state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    state["updatedAt"] = _utc_now()
    path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")


def current_announcement_sequence() -> int:
    return int(load_sequence_state().get("announcementSequence") or 1)


def process_verified_announcement(
    *,
    candidate_id: str,
    candidate_name: str,
    party: str,
    announced_at: str,
    evidence: list[dict[str, Any]] | None = None,
    source_url: str | None = None,
) -> dict[str, Any]:
    """Record a qualifying announcement and advance the unified sequence."""
    ensure_directories()
    state = load_sequence_state()
    announced_ids = list(state.get("announcedCandidateIds") or [])
    if candidate_id in announced_ids:
        return {"status": "already_recorded", "state": state}

    party_key = party if party in {"D", "R", "O"} else "O"
    record = {
        "candidateId": candidate_id,
        "candidateName": candidate_name,
        "party": party_key,
        "announcedAt": announced_at,
        "recordedAt": _utc_now(),
        "sequenceAtRecording": int(state.get("announcementSequence") or 1),
        "evidence": evidence or [],
        "sourceUrl": source_url,
    }
    announcements = list(state.get("announcements") or [])
    announcements.append(record)
    announced_ids.append(candidate_id)
    party_seq = dict(state.get("partySequences") or {"D": 1, "R": 1, "O": 1})
    party_seq[party_key] = int(party_seq.get(party_key) or 1) + 1

    state.update(
        {
            "announcementSequence": int(state.get("announcementSequence") or 1) + 1,
            "partySequences": party_seq,
            "announcedCandidateIds": announced_ids,
            "announcements": announcements,
            "lastAnnouncement": record,
        }
    )
    save_sequence_state(state)

    # Mark candidate ineligible in pool if present.
    pool_path = DATA_DIR / "candidates" / "2028-pool.json"
    if pool_path.exists():
        pool = json.loads(pool_path.read_text(encoding="utf-8"))
        changed = False
        for cand in pool.get("candidates") or []:
            if cand.get("id") == candidate_id:
                cand["status"] = "officially_announced"
                cand["actualAnnouncementDate"] = announced_at[:10]
                changed = True
        if changed:
            pool["updatedAt"] = _utc_now()
            pool_path.write_text(json.dumps(pool, indent=2) + "\n", encoding="utf-8")

    return {"status": "recorded", "state": state, "record": record}


def scan_verified_announcements(events: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Promote verified formal announcements into the sequence state."""
    ensure_directories()
    if events is None:
        path = DATA_DIR / "events" / "verified-developments.json"
        if not path.exists():
            return {"processed": 0, "state": load_sequence_state()}
        events = list(json.loads(path.read_text(encoding="utf-8")).get("events") or [])

    processed = []
    for event in events:
        if event.get("event_type") not in {"formal_announcement", "formal_presidential_announcement"}:
            continue
        if event.get("verification_bucket") not in {None, "verified"} and event.get("verification_status") not in {
            "verified",
            "source_record",
        }:
            # Accept explicit verified bucket or legacy source_record with high confidence.
            if event.get("verification_bucket") != "verified" and event.get("confidence_category") != "high":
                continue
        cand_id = event.get("candidate_id") or event.get("candidateId")
        if not cand_id:
            continue
        result = process_verified_announcement(
            candidate_id=cand_id,
            candidate_name=event.get("candidate_name") or event.get("candidateName") or cand_id,
            party=event.get("party") or "O",
            announced_at=str(event.get("event_date") or event.get("publication_date") or _utc_now()),
            evidence=[{"excerpt": event.get("excerpt"), "rule_id": event.get("rule_id")}],
            source_url=event.get("source_url"),
        )
        if result.get("status") == "recorded":
            processed.append(result["record"])
    return {"processed": len(processed), "announcements": processed, "state": load_sequence_state()}
