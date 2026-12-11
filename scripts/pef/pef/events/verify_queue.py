"""Pending verification queue for provisional PEF developments."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories
from .verification import (
    REJECTED,
    SPECULATIVE,
    VERIFIED,
    classify_extraction,
    promote_with_evidence,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def queue_path() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "events" / "verification-queue.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def load_verify_queue() -> dict[str, Any]:
    path = queue_path()
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return {"updatedAt": None, "tasks": {}, "stats": {}}


def save_verify_queue(queue: dict[str, Any]) -> None:
    tasks = queue.get("tasks") or {}
    queue["stats"] = {
        "pending": sum(1 for t in tasks.values() if t.get("status") == "pending"),
        "verified": sum(1 for t in tasks.values() if t.get("status") == "verified"),
        "rejected": sum(1 for t in tasks.values() if t.get("status") == "rejected"),
        "needs_evidence": sum(1 for t in tasks.values() if t.get("status") == "needs_evidence"),
    }
    queue["updatedAt"] = _utc_now()
    path = queue_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(queue, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


PRIORITY = {
    "formal_presidential_announcement": 10,
    "decision_not_to_run": 15,
    "decision_deadline": 20,
    "exploratory_committee": 25,
    "campaign_staff_hire": 30,
    "expression_of_interest": 35,
    "presidential_primary_date": 22,
    "primary_debate_schedule": 22,
    "endorsement": 50,
}


def enqueue_provisional(events: list[dict[str, Any]]) -> dict[str, Any]:
    queue = load_verify_queue()
    added = 0
    for event in events:
        bucket = event.get("verification_bucket") or classify_extraction(event)
        if bucket not in {"provisional", "unresolved"}:
            continue
        eid = event.get("event_id") or event.get("eventId")
        if not eid:
            continue
        existing = (queue.get("tasks") or {}).get(eid)
        if existing and existing.get("status") in {"verified", "rejected"}:
            continue
        et = event.get("event_type") or ""
        queue.setdefault("tasks", {})[eid] = {
            "eventId": eid,
            "status": "pending",
            "priority": int(PRIORITY.get(et, 60)),
            "eventType": et,
            "candidateId": event.get("candidate_id") or event.get("candidateId"),
            "party": event.get("party") or (event.get("extras") or {}).get("party_hint"),
            "sourceUrl": event.get("source_url"),
            "excerpt": (event.get("excerpt") or "")[:500],
            "reliability": event.get("reliability") or event.get("source_reliability"),
            "evidenceLevel": event.get("evidence_level"),
            "createdAt": (existing or {}).get("createdAt") or _utc_now(),
            "updatedAt": _utc_now(),
            "eventSnapshot": {
                k: event.get(k)
                for k in (
                    "event_id",
                    "event_type",
                    "candidate_id",
                    "candidateId",
                    "candidate_name",
                    "event_date",
                    "publication_date",
                    "source_url",
                    "excerpt",
                    "reliability",
                    "evidence_level",
                    "confidence_category",
                    "verification_status",
                    "extras",
                    "rule_id",
                    "nlp_rule_version",
                )
            },
        }
        added += 1
    save_verify_queue(queue)
    return {"added": added, "pending": queue["stats"]["pending"]}


def process_verification_batch(*, limit: int = 40) -> dict[str, Any]:
    """Apply deterministic verification rules to pending claims using retained evidence."""
    queue = load_verify_queue()
    pending = sorted(
        [t for t in (queue.get("tasks") or {}).values() if t.get("status") == "pending"],
        key=lambda t: (int(t.get("priority") or 99), t.get("createdAt") or ""),
    )[:limit]
    verified = []
    rejected = []
    needs = []
    for task in pending:
        event = dict(task.get("eventSnapshot") or {})
        event.setdefault("event_id", task.get("eventId"))
        event.setdefault("source_url", task.get("sourceUrl"))
        event.setdefault("excerpt", task.get("excerpt"))
        decision = promote_with_evidence(event)
        task["updatedAt"] = _utc_now()
        task["decision"] = decision
        task["status"] = decision["status"]
        queue["tasks"][task["eventId"]] = task
        row = {**event, **decision.get("eventUpdates", {})}
        row["verification_bucket"] = decision["bucket"]
        row["verifiedAt"] = _utc_now() if decision["bucket"] == VERIFIED else None
        row["verification_note"] = decision.get("reason")
        if decision["bucket"] == VERIFIED:
            verified.append(row)
        elif decision["bucket"] == REJECTED:
            rejected.append(row)
        else:
            needs.append(row)
            task["status"] = "needs_evidence"
            queue["tasks"][task["eventId"]] = task
    save_verify_queue(queue)
    return {
        "examined": len(pending),
        "verified": verified,
        "rejected": rejected,
        "needsEvidence": needs,
        "stats": queue.get("stats"),
    }
