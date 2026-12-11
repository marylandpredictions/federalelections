"""Durable canonical PEF event store (survives executions; no overwrite-by-run)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, ensure_directories
from .verification import classify_extraction, dedupe_syndicated, partition_events


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def store_path() -> Path:
    ensure_directories()
    path = DATA_DIR / "events" / "canonical-events.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def index_path() -> Path:
    return DATA_DIR / "events" / "canonical-index.json"


def load_all_events() -> list[dict[str, Any]]:
    path = store_path()
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return out


def merge_event(existing: dict[str, Any] | None, incoming: dict[str, Any]) -> dict[str, Any]:
    if not existing:
        row = dict(incoming)
        row.setdefault("createdAt", _utc_now())
        row["updatedAt"] = _utc_now()
        row.setdefault("revisionHistory", [])
        return row
    merged = dict(existing)
    history = list(existing.get("revisionHistory") or [])
    changed = False
    for key, value in incoming.items():
        if key in {"revisionHistory", "createdAt"}:
            continue
        if value is None:
            continue
        if existing.get(key) != value and key not in {"updatedAt"}:
            if key in {"verification_bucket", "verification_status", "event_type", "event_date"}:
                history.append({"at": _utc_now(), "field": key, "from": existing.get(key), "to": value})
                changed = True
            merged[key] = value
            changed = True
    if changed:
        merged["revisionHistory"] = history[-40:]
        merged["updatedAt"] = _utc_now()
    return merged


def upsert_events(events: list[dict[str, Any]]) -> dict[str, Any]:
    existing = {e.get("event_id") or e.get("eventId"): e for e in load_all_events() if e.get("event_id") or e.get("eventId")}
    added = updated = 0
    for event in events:
        eid = event.get("event_id") or event.get("eventId")
        if not eid:
            continue
        prev = existing.get(eid)
        merged = merge_event(prev, event)
        if prev is None:
            added += 1
        elif merged.get("updatedAt") != prev.get("updatedAt"):
            updated += 1
        existing[eid] = merged
    path = store_path()
    tmp = path.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8") as handle:
        for row in existing.values():
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    tmp.replace(path)
    buckets = partition_events(list(existing.values()))
    index = {
        "updatedAt": _utc_now(),
        "count": len(existing),
        "buckets": {k: len(v) for k, v in buckets.items()},
        "added": added,
        "updated": updated,
    }
    index_path().write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    # Rebuild public verified feed from canonical store only.
    verified = buckets.get("verified") or []
    verified.sort(key=lambda e: str(e.get("event_date") or e.get("publication_date") or ""), reverse=True)
    (DATA_DIR / "events" / "verified-developments.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "count": len(verified),
                "events": verified[:2000],
                "note": "Verified events only. Empty is a valid result.",
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (DATA_DIR / "events" / "developments-all.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "buckets": {k: len(v) for k, v in buckets.items()},
                "events": {k: v[:500] for k, v in buckets.items()},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    return index


def events_for_candidate(candidate_id: str) -> list[dict[str, Any]]:
    return [
        e
        for e in load_all_events()
        if (e.get("candidate_id") or e.get("candidateId")) == candidate_id
    ]


def bootstrap_from_timelines_and_developments() -> dict[str, Any]:
    """One-time / idempotent import of existing timeline and developments files."""
    events: list[dict] = []
    all_path = DATA_DIR / "events" / "developments-all.json"
    if all_path.exists():
        payload = json.loads(all_path.read_text(encoding="utf-8"))
        for bucket, rows in (payload.get("events") or {}).items():
            for row in rows or []:
                item = dict(row)
                item.setdefault("verification_bucket", bucket if bucket != "events" else classify_extraction(item))
                events.append(item)
    backfill = DATA_DIR / "backfill"
    if backfill.exists():
        for path in backfill.glob("*/timeline.json"):
            timeline = json.loads(path.read_text(encoding="utf-8"))
            for event in timeline.get("events") or []:
                row = dict(event)
                row.setdefault("candidateId", timeline.get("candidateId"))
                row.setdefault("candidateName", timeline.get("name"))
                row.setdefault("verification_bucket", classify_extraction(row))
                events.append(row)
            for event in timeline.get("quarantinedEvents") or []:
                row = dict(event)
                row["verification_bucket"] = "rejected"
                row.setdefault("candidateId", timeline.get("candidateId"))
                events.append(row)
    events, _ = dedupe_syndicated(events)
    for event in events:
        if not event.get("event_id"):
            # Stable-ish fallback id
            import hashlib

            key = f"{event.get('event_type')}|{event.get('candidateId')}|{(event.get('excerpt') or '')[:120]}"
            event["event_id"] = "evt_" + hashlib.sha256(key.encode()).hexdigest()[:16]
    return upsert_events(events)
