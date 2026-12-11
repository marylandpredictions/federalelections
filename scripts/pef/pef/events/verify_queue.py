"""Pending verification queue for provisional PEF developments."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories
from ..ingest.article_text import fetch_article_text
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
    "decision_not_to_run": 12,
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
            "lastVerificationAt": (existing or {}).get("lastVerificationAt"),
            "evidenceRetrievalAttempts": int((existing or {}).get("evidenceRetrievalAttempts") or 0),
            "evidenceExamined": list((existing or {}).get("evidenceExamined") or []),
            "nextRetryAt": None,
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


def _should_retry(task: dict[str, Any]) -> bool:
    status = task.get("status")
    if status == "pending":
        return True
    if status != "needs_evidence":
        return False
    nxt = task.get("nextRetryAt")
    if not nxt:
        return True
    try:
        return datetime.now(timezone.utc) >= datetime.fromisoformat(str(nxt).replace("Z", "+00:00"))
    except ValueError:
        return True


def _retrieve_additional_evidence(event: dict[str, Any], task: dict[str, Any]) -> dict[str, Any]:
    """Fetch original article when excerpt alone is insufficient. No Media Cloud."""
    url = event.get("source_url") or task.get("sourceUrl")
    if not url:
        return {"retrieved": False, "reason": "no_source_url"}
    examined = set(task.get("evidenceExamined") or [])
    if url in examined and int(task.get("evidenceRetrievalAttempts") or 0) >= 1:
        return {"retrieved": False, "reason": "already_fetched_source"}
    fetched = fetch_article_text(url, title_fallback=event.get("candidate_name") or "", timeout=15)
    text = (fetched.get("text") or "")[:4000]
    task["evidenceRetrievalAttempts"] = int(task.get("evidenceRetrievalAttempts") or 0) + 1
    task.setdefault("evidenceExamined", []).append(url)
    if not text or fetched.get("error"):
        return {"retrieved": False, "reason": str(fetched.get("error") or "empty"), "text": ""}
    # Prefer a sentence containing the strongest presidential claim.
    best = event.get("excerpt") or ""
    for sentence in text.replace("\n", " ").split(". "):
        low = sentence.lower()
        if any(
            k in low
            for k in (
                "not running for president",
                "running for president",
                "presidential bid",
                "2028",
                "exploratory committee",
                "will decide",
            )
        ):
            if len(sentence.strip()) > len(best):
                best = sentence.strip()[:500]
    return {
        "retrieved": True,
        "reason": "source_article",
        "text": text,
        "excerpt": best,
        "evidence_level": fetched.get("evidence_level") or "excerpt",
    }


def process_verification_batch(*, limit: int = 40, retrieve_evidence: bool = True) -> dict[str, Any]:
    """Apply deterministic verification; optionally retrieve original-source evidence once."""
    queue = load_verify_queue()
    pending = sorted(
        [t for t in (queue.get("tasks") or {}).values() if _should_retry(t)],
        key=lambda t: (int(t.get("priority") or 99), t.get("createdAt") or ""),
    )[:limit]
    verified = []
    rejected = []
    needs = []
    evidence_retrievals = 0
    repeated_without_new = 0
    for task in pending:
        event = dict(task.get("eventSnapshot") or {})
        event.setdefault("event_id", task.get("eventId"))
        event.setdefault("source_url", task.get("sourceUrl"))
        event.setdefault("excerpt", task.get("excerpt"))
        prior_excerpt = event.get("excerpt") or ""
        new_evidence = False
        if retrieve_evidence and task.get("status") in {"pending", "needs_evidence"}:
            extra = _retrieve_additional_evidence(event, task)
            if extra.get("retrieved"):
                evidence_retrievals += 1
                new_evidence = True
                if extra.get("excerpt"):
                    event["excerpt"] = extra["excerpt"]
                    task["excerpt"] = extra["excerpt"]
                if extra.get("evidence_level"):
                    event["evidence_level"] = extra["evidence_level"]
            elif task.get("lastVerificationAt") and not extra.get("retrieved"):
                repeated_without_new += 1
        decision = promote_with_evidence(event)
        task["updatedAt"] = _utc_now()
        task["lastVerificationAt"] = _utc_now()
        task["decision"] = decision
        task["lastNewEvidence"] = new_evidence
        row = {**event, **decision.get("eventUpdates", {})}
        row["verification_bucket"] = decision["bucket"]
        row["verifiedAt"] = _utc_now() if decision["bucket"] == VERIFIED else None
        row["verification_note"] = decision.get("reason")
        if decision["bucket"] == VERIFIED:
            task["status"] = "verified"
            verified.append(row)
        elif decision["bucket"] == REJECTED:
            task["status"] = "rejected"
            rejected.append(row)
        else:
            task["status"] = "needs_evidence"
            # Back off repeats when no new evidence arrived.
            delay_h = 12 if new_evidence else 48
            task["nextRetryAt"] = (
                datetime.now(timezone.utc) + timedelta(hours=delay_h)
            ).replace(microsecond=0).isoformat().replace("+00:00", "Z")
            task["unresolvedReason"] = decision.get("reason")
            if not new_evidence and prior_excerpt == (event.get("excerpt") or ""):
                task["unchangedEvidence"] = True
            needs.append(row)
        queue["tasks"][task["eventId"]] = task
    save_verify_queue(queue)
    return {
        "examined": len(pending),
        "verified": verified,
        "rejected": rejected,
        "needsEvidence": needs,
        "evidenceRetrievals": evidence_retrievals,
        "repeatedWithoutNewEvidence": repeated_without_new,
        "stats": queue.get("stats"),
    }
