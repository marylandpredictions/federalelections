"""Fine-grained resumable research task queue for PEF."""

from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories
from .article_store import atomic_write_json


TASK_STATUSES = {
    "pending",
    "running",
    "complete",
    "failed",
    "rate_limited",
    "interrupted",
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def queue_path() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "task-queue.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def empty_queue() -> dict[str, Any]:
    return {
        "updatedAt": None,
        "schemaVersion": "pef-research-queue-v1",
        "tasks": {},
        "articleProgress": {},  # fingerprint -> {nlpRuleVersion, status}
        "stats": {
            "tasksComplete": 0,
            "tasksPending": 0,
            "articlesRetrieved": 0,
            "articlesCachedReused": 0,
            "verifiedEvents": 0,
            "rejectedExtractions": 0,
        },
    }


def load_queue() -> dict[str, Any]:
    path = queue_path()
    if path.exists():
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(payload, dict) and "tasks" in payload:
                return payload
        except json.JSONDecodeError:
            pass
    return empty_queue()


def save_queue(queue: dict[str, Any]) -> None:
    # Mutate the caller's dict so in-memory stats stay consistent with disk.
    tasks = queue.get("tasks") or {}
    queue["stats"] = {
        **(queue.get("stats") or {}),
        "tasksComplete": sum(1 for t in tasks.values() if t.get("status") == "complete"),
        "tasksPending": sum(
            1
            for t in tasks.values()
            if t.get("status") in {"pending", "interrupted", "rate_limited", "failed"}
        ),
        "tasksRunning": sum(1 for t in tasks.values() if t.get("status") == "running"),
    }
    queue["updatedAt"] = _utc_now()
    atomic_write_json(queue_path(), dict(queue))


def task_id(
    *,
    layer: str,
    source: str,
    query: str,
    window_start: str | None = None,
    window_end: str | None = None,
    page: int = 1,
    candidate_id: str | None = None,
    party: str | None = None,
) -> str:
    raw = "|".join(
        [
            layer,
            candidate_id or "",
            party or "",
            source,
            query,
            window_start or "",
            window_end or "",
            str(page),
        ]
    )
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]
    prefix = candidate_id or party or layer
    return f"{prefix}:{source}:{digest}:p{page}"


def upsert_task(queue: dict[str, Any], task: dict[str, Any]) -> dict[str, Any]:
    tid = task["taskId"]
    existing = (queue.get("tasks") or {}).get(tid)
    if existing and existing.get("status") == "complete":
        return existing
    row = {
        "taskId": tid,
        "layer": task.get("layer") or "candidate",
        "source": task.get("source"),
        "query": task.get("query"),
        "candidateId": task.get("candidateId"),
        "party": task.get("party"),
        "windowStart": task.get("windowStart"),
        "windowEnd": task.get("windowEnd"),
        "page": int(task.get("page") or 1),
        "priority": int(task.get("priority") or 50),
        "status": task.get("status") or "pending",
        "articleFingerprints": list(task.get("articleFingerprints") or []),
        "articlesProcessed": int(task.get("articlesProcessed") or 0),
        "articlesTotal": int(task.get("articlesTotal") or 0),
        "retries": int(task.get("retries") or 0),
        "createdAt": (existing or {}).get("createdAt") or _utc_now(),
        "updatedAt": _utc_now(),
        "completedAt": None,
        "lastError": None,
    }
    if existing:
        # Preserve progress.
        row["articleFingerprints"] = list(
            dict.fromkeys(list(existing.get("articleFingerprints") or []) + row["articleFingerprints"])
        )
        row["articlesProcessed"] = max(int(existing.get("articlesProcessed") or 0), row["articlesProcessed"])
        row["retries"] = max(int(existing.get("retries") or 0), row["retries"])
        # Preserve deferrals so build_research_tasks cannot re-arm a busy-loop.
        for key in ("deferredUntil", "nextEligibleAt", "skipReason", "feedId"):
            if existing.get(key) and not row.get(key):
                row[key] = existing.get(key)
        if task.get("feedId"):
            row["feedId"] = task.get("feedId")
        elif existing.get("feedId"):
            row["feedId"] = existing.get("feedId")
        if existing.get("status") == "complete":
            return existing
        if existing.get("status") in {"pending", "interrupted", "failed", "rate_limited"} and row["status"] == "pending":
            row["status"] = existing["status"] if existing["status"] != "running" else "pending"
    elif task.get("feedId"):
        row["feedId"] = task.get("feedId")
    queue.setdefault("tasks", {})[tid] = row
    return row


def mark_task(queue: dict[str, Any], task_id_value: str, **updates: Any) -> dict[str, Any]:
    task = (queue.get("tasks") or {}).get(task_id_value)
    if not task:
        raise KeyError(task_id_value)
    task.update(updates)
    task["updatedAt"] = _utc_now()
    if updates.get("status") == "complete":
        task["completedAt"] = _utc_now()
    queue["tasks"][task_id_value] = task
    return task


def reset_interrupted(queue: dict[str, Any]) -> int:
    """Convert abandoned running tasks into retryable interrupted tasks."""
    n = 0
    for task in (queue.get("tasks") or {}).values():
        if task.get("status") == "running":
            task["status"] = "interrupted"
            task["updatedAt"] = _utc_now()
            n += 1
    return n


def date_windows(start: str, end: str, days_per_window: int = 180) -> list[tuple[str, str]]:
    """Legacy rolling windows (prefer stable_month_windows for historical tasks)."""
    cursor = date.fromisoformat(start[:10])
    end_d = date.fromisoformat(end[:10])
    out = []
    while cursor <= end_d:
        win_end = min(cursor + timedelta(days=days_per_window - 1), end_d)
        out.append((cursor.isoformat(), win_end.isoformat()))
        cursor = win_end + timedelta(days=1)
    return out


def stable_month_windows(start: str, end: str, *, months_per_window: int = 3) -> list[tuple[str, str]]:
    """Fixed calendar partitions anchored to month starts (stable across forecast days).

    Window ids do not shift when `end` advances by one day — only new trailing
    months are appended. Small intentional overlap is handled by article dedupe.
    """
    start_d = date.fromisoformat(start[:10]).replace(day=1)
    end_d = date.fromisoformat(end[:10])
    out: list[tuple[str, str]] = []
    cursor = start_d
    months_per_window = max(1, int(months_per_window))
    while cursor <= end_d:
        # Advance months_per_window months, then back one day for inclusive end.
        year = cursor.year
        month = cursor.month + months_per_window
        while month > 12:
            month -= 12
            year += 1
        next_start = date(year, month, 1)
        win_end = min(next_start - timedelta(days=1), end_d)
        out.append((cursor.isoformat(), win_end.isoformat()))
        cursor = next_start
        if win_end >= end_d:
            break
    return out


def import_vance_progress(queue: dict[str, Any], timeline: dict[str, Any]) -> dict[str, Any]:
    """Seed queue progress from the first production Vance timeline without inventing metadata."""
    candidate_id = timeline.get("candidateId") or "jd-vance"
    completed_windows = list(timeline.get("mediacloudWindowsCompleted") or [])
    imported_tasks = 0
    for win_key in completed_windows:
        if "_" not in win_key:
            continue
        start, end = win_key.split("_", 1)
        tid = task_id(
            layer="candidate",
            source="mediacloud",
            query=f'"{timeline.get("name") or "JD Vance"}" presidential',
            window_start=start,
            window_end=end,
            page=1,
            candidate_id=candidate_id,
        )
        upsert_task(
            queue,
            {
                "taskId": tid,
                "layer": "candidate",
                "source": "mediacloud",
                "query": f'"{timeline.get("name") or "JD Vance"}" presidential',
                "candidateId": candidate_id,
                "windowStart": start,
                "windowEnd": end,
                "page": 1,
                "priority": 40,
                "status": "complete",
                "articlesProcessed": int(timeline.get("articleLikeRecords") or 0),
            },
        )
        # Force complete even if upsert preserved older state.
        mark_task(queue, tid, status="complete", articlesProcessed=int(timeline.get("articleLikeRecords") or 0))
        imported_tasks += 1

    # Record article fingerprints from event URLs.
    fps = []
    from .article_store import article_fingerprint

    for event in timeline.get("events") or []:
        fp = article_fingerprint(event.get("source_url"), title=(event.get("excerpt") or "")[:80])
        fps.append(fp)
        queue.setdefault("articleProgress", {})[fp] = {
            "status": "legacy_extracted",
            "nlpRuleVersion": event.get("nlp_rule_version") or "legacy",
            "needsReprocess": True,
            "candidateId": candidate_id,
        }
    return {
        "importedTasks": imported_tasks,
        "articleFingerprints": len(set(fps)),
        "candidateId": candidate_id,
        "eventCount": len(timeline.get("events") or []),
    }
