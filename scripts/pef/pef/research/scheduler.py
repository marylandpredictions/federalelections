"""Fair research scheduling across layers, parties, candidates, and free sources."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from ..ingest.mediacloud import mediacloud_enabled
from ..ingest.queries import QUERY_FAMILIES, candidate_queries
from ..ingest.source_registry import enabled_sources
from .queue import stable_month_windows, task_id, upsert_task


PRIORITY = {
    # Free sources first so GDELT/Media Cloud unavailability cannot starve research.
    "rss_live": 8,
    "official_monitor": 9,
    "formal_announcement": 10,
    "verification": 16,
    "calendar": 20,
    "national_recent": 30,
    "party_recent": 35,
    "candidate_recent": 40,
    "candidate_historical": 60,
    "party_historical": 65,
    "national_historical": 70,
}

# Live monitoring refresh intervals (seconds). Historical tasks stay permanently complete.
LIVE_REFRESH_SECONDS = {
    "rss": 3 * 3600,
    "official": 6 * 3600,
}


def _owner_key(task: dict) -> str:
    return task.get("candidateId") or task.get("party") or task.get("layer") or task.get("source") or "national"


def migrate_legacy_queue(queue: dict[str, Any]) -> dict[str, Any]:
    """Retire superseded overlapping historical tasks without deleting audit history."""
    tasks = queue.setdefault("tasks", {})
    retired = 0
    archived = queue.setdefault("retiredTasks", {})
    # Group candidate historical windows by candidate+source overlapping ranges.
    by_key: dict[str, list[dict]] = {}
    for task in tasks.values():
        if task.get("layer") != "candidate":
            continue
        if not task.get("windowStart") or not task.get("windowEnd"):
            continue
        # Live daily windows (start==end) are not historical.
        if task.get("windowStart") == task.get("windowEnd"):
            continue
        key = f"{task.get('candidateId')}|{task.get('source')}"
        by_key.setdefault(key, []).append(task)

    for group in by_key.values():
        # Prefer completed stableWindow tasks; retire incomplete overlapping non-stable duplicates.
        completed_stable = [t for t in group if t.get("status") == "complete" and t.get("stableWindow")]
        for task in group:
            if task.get("status") == "complete":
                continue
            if task.get("stableWindow"):
                continue
            # If any completed stable window covers this range, retire the legacy pending task.
            ws, we = task.get("windowStart"), task.get("windowEnd")
            covered = False
            for done in completed_stable:
                if done.get("windowStart") <= ws and done.get("windowEnd") >= we:
                    covered = True
                    break
            # Also retire mediacloud pending when MC disabled.
            if task.get("source") == "mediacloud" and not mediacloud_enabled():
                covered = True
            if covered or (task.get("source") == "mediacloud" and not mediacloud_enabled()):
                tid = task["taskId"]
                archived[tid] = {
                    **task,
                    "status": "retired_superseded",
                    "retiredAt": datetime.now(timezone.utc)
                    .replace(microsecond=0)
                    .isoformat()
                    .replace("+00:00", "Z"),
                }
                del tasks[tid]
                retired += 1
    # Mark disabled-source pending mediacloud tasks as retired even without overlap.
    for tid, task in list(tasks.items()):
        if task.get("source") == "mediacloud" and not mediacloud_enabled() and task.get("status") != "complete":
            archived[tid] = {
                **task,
                "status": "retired_source_disabled",
                "retiredAt": datetime.now(timezone.utc)
                .replace(microsecond=0)
                .isoformat()
                .replace("+00:00", "Z"),
            }
            del tasks[tid]
            retired += 1
    queue["migration"] = {
        "retiredSuperseded": retired,
        "retiredArchiveCount": len(archived),
        "updatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
    }
    return {"retired": retired, "archived": len(archived)}


def _refresh_live_tasks(queue: dict[str, Any]) -> int:
    """Re-open completed live monitoring tasks when their refresh interval elapses."""
    now = datetime.now(timezone.utc)
    refreshed = 0
    for task in (queue.get("tasks") or {}).values():
        if task.get("layer") not in {"rss", "official"}:
            continue
        if task.get("status") != "complete":
            continue
        src = task.get("source") or ""
        interval = LIVE_REFRESH_SECONDS.get(src, 6 * 3600)
        updated = task.get("updatedAt") or task.get("completedAt")
        if not updated:
            continue
        try:
            done_at = datetime.fromisoformat(str(updated).replace("Z", "+00:00"))
        except ValueError:
            continue
        if (now - done_at).total_seconds() < interval:
            continue
        task["status"] = "pending"
        task["liveRefresh"] = True
        task["updatedAt"] = now.replace(microsecond=0).isoformat().replace("+00:00", "Z")
        refreshed += 1
    return refreshed


def build_research_tasks(
    queue: dict[str, Any],
    *,
    candidates: list[dict],
    backfill_start: str,
    as_of: str,
    include_historical: bool = True,
    enable_mediacloud: bool | None = None,
) -> int:
    """Ensure the queue contains fair, prioritized tasks. Idempotent via task ids."""
    created = 0
    mc_on = mediacloud_enabled() if enable_mediacloud is None else bool(enable_mediacloud)
    migrate_legacy_queue(queue)
    _refresh_live_tasks(queue)

    def add(task: dict[str, Any]) -> None:
        nonlocal created
        before = (queue.get("tasks") or {}).get(task["taskId"])
        if task.get("source") == "mediacloud" and not mc_on:
            return
        # Live tasks: if a completed same-day task exists, refresh logic handles re-open.
        if before and before.get("status") == "complete" and task.get("layer") in {"rss", "official"}:
            return
        upsert_task(queue, task)
        if before is None and task["taskId"] in (queue.get("tasks") or {}):
            created += 1

    rr = queue.setdefault("roundRobin", {"candidateOffset": 0, "ownerCursor": {}})

    # 0. RSS live monitoring tasks — one per enabled feed per day (independent of GDELT).
    for feed in enabled_sources(method="rss"):
        fid = feed["id"]
        tid = task_id(
            layer="rss",
            source="rss",
            query=fid,
            window_start=as_of[:10],
            window_end=as_of[:10],
            page=1,
        )
        add(
            {
                "taskId": tid,
                "layer": "rss",
                "source": "rss",
                "feedId": fid,
                "query": fid,
                "windowStart": as_of[:10],
                "windowEnd": as_of[:10],
                "priority": PRIORITY["rss_live"],
                "status": "pending",
            }
        )

    # 0b. Official page monitors.
    for page in enabled_sources(method="page_monitor"):
        pid = page["id"]
        tid = task_id(
            layer="official",
            source="official",
            query=pid,
            window_start=as_of[:10],
            window_end=as_of[:10],
            page=1,
        )
        add(
            {
                "taskId": tid,
                "layer": "official",
                "source": "official",
                "feedId": pid,
                "query": pid,
                "windowStart": as_of[:10],
                "windowEnd": as_of[:10],
                "priority": PRIORITY["official_monitor"],
                "status": "pending",
            }
        )

    # 1. Formal announcement / discovery searches (recent) via GDELT when available.
    for query in (QUERY_FAMILIES.get("formal_announcement") or [])[:2]:
        tid = task_id(
            layer="national",
            source="gdelt",
            query=query,
            window_start=as_of[:10],
            window_end=as_of[:10],
            page=1,
        )
        add(
            {
                "taskId": tid,
                "layer": "national",
                "source": "gdelt",
                "query": query,
                "windowStart": as_of[:10],
                "windowEnd": as_of[:10],
                "priority": PRIORITY["formal_announcement"],
                "status": "pending",
            }
        )

    # 2. Calendar-oriented searches.
    for family in ("debate_calendar", "primary_calendar", "ballot_access"):
        for query in (QUERY_FAMILIES.get(family) or [])[:1]:
            tid = task_id(
                layer="calendar",
                source="gdelt",
                query=query,
                window_start=as_of[:10],
                window_end=as_of[:10],
            )
            add(
                {
                    "taskId": tid,
                    "layer": "calendar",
                    "source": "gdelt",
                    "query": query,
                    "windowStart": as_of[:10],
                    "windowEnd": as_of[:10],
                    "priority": PRIORITY["calendar"],
                    "status": "pending",
                }
            )

    # 3. Party recent.
    for party, family in (("D", "democratic"), ("R", "republican"), ("O", "third_party")):
        for query in (QUERY_FAMILIES.get(family) or [])[:1]:
            tid = task_id(
                layer="party",
                source="gdelt",
                query=query,
                party=party,
                window_start=as_of[:10],
                window_end=as_of[:10],
            )
            add(
                {
                    "taskId": tid,
                    "layer": "party",
                    "party": party,
                    "source": "gdelt",
                    "query": query,
                    "windowStart": as_of[:10],
                    "windowEnd": as_of[:10],
                    "priority": PRIORITY["party_recent"],
                    "status": "pending",
                }
            )

    windows = stable_month_windows(backfill_start, as_of, months_per_window=3) if include_historical else []
    windows_newest_first = list(reversed(windows))

    offset = int(rr.get("candidateOffset") or 0) % max(1, len(candidates) or 1)
    rotated = list(candidates[offset:]) + list(candidates[:offset]) if candidates else []

    for idx, candidate in enumerate(rotated):
        cid = candidate["id"]
        name = candidate.get("name") or cid
        aliases = list(candidate.get("aliases") or [])
        recent_q = candidate_queries(name, aliases=aliases)[0]
        tid = task_id(
            layer="candidate",
            source="gdelt",
            query=recent_q,
            candidate_id=cid,
            window_start=as_of[:10],
            window_end=as_of[:10],
            page=1,
        )
        add(
            {
                "taskId": tid,
                "layer": "candidate",
                "candidateId": cid,
                "source": "gdelt",
                "query": recent_q,
                "windowStart": as_of[:10],
                "windowEnd": as_of[:10],
                "priority": PRIORITY["candidate_recent"] + (idx % 3),
                "status": "pending",
            }
        )

        for w_i, (w_start, w_end) in enumerate(windows_newest_first):
            source = "mediacloud" if (mc_on and w_i % 4 == 0) else "gdelt"
            q = candidate_queries(name, aliases=aliases)[0]
            tid = task_id(
                layer="candidate",
                source=source,
                query=q,
                candidate_id=cid,
                window_start=w_start,
                window_end=w_end,
                page=1,
            )
            add(
                {
                    "taskId": tid,
                    "layer": "candidate",
                    "candidateId": cid,
                    "source": source,
                    "query": q,
                    "windowStart": w_start,
                    "windowEnd": w_end,
                    "priority": PRIORITY["candidate_historical"] + (idx % 7) + min(w_i, 5),
                    "status": "pending",
                    "stableWindow": True,
                }
            )

    if candidates:
        rr["candidateOffset"] = (offset + 1) % len(candidates)
    return created


def _publisher_id(task: dict) -> str | None:
    return task.get("feedId") or (task.get("query") if task.get("source") in {"rss", "official"} else None)


def _deferred_until_passed(task: dict, *, now: datetime | None = None) -> bool:
    """True when task may run (no deferral, or deferral expired)."""
    raw = task.get("deferredUntil") or task.get("nextEligibleAt")
    if not raw:
        return True
    now = now or datetime.now(timezone.utc)
    try:
        until = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return True
    return now >= until


def disabled_publisher_ids(registry: dict[str, Any] | None = None) -> set[str]:
    """Publisher/feed ids marked disabled in the source registry."""
    from ..ingest.source_registry import load_registry

    reg = registry if registry is not None else load_registry()
    out: set[str] = set()
    for row in (reg.get("sources") or {}).values():
        if row.get("enabled") is False and row.get("id"):
            out.add(str(row["id"]))
    return out


def select_next_tasks(
    queue: dict[str, Any],
    *,
    limit: int = 1,
    cooling_sources: set[str] | None = None,
    cooling_publishers: set[str] | None = None,
    disabled_publishers: set[str] | None = None,
    run_excluded_publishers: set[str] | None = None,
    run_excluded_tasks: set[str] | None = None,
    now: datetime | None = None,
) -> list[dict]:
    """Fair selection across owners; skip cooling/disabled/deferred work without starving others.

    cooling_sources: provider families (gdelt, mediacloud, …)
    cooling_publishers: individual feed/page ids (npr-politics, rnc-site, …)
    disabled_publishers: registry-disabled feeds/pages (must not busy-loop)
    run_excluded_*: in-run exclusions after a skip so the same ineligible work is not reselected
    """
    cooling_sources = set(cooling_sources or set())
    cooling_publishers = set(cooling_publishers or set())
    disabled_publishers = set(disabled_publishers or set())
    run_excluded_publishers = set(run_excluded_publishers or set())
    run_excluded_tasks = set(run_excluded_tasks or set())
    now = now or datetime.now(timezone.utc)
    if not mediacloud_enabled():
        cooling_sources.add("mediacloud")
    blocked_publishers = cooling_publishers | disabled_publishers | run_excluded_publishers

    eligible = []
    for t in (queue.get("tasks") or {}).values():
        if t.get("status") not in {"pending", "interrupted", "failed", "rate_limited"}:
            continue
        if t.get("source") in cooling_sources:
            continue
        if int(t.get("retries") or 0) >= 6:
            continue
        tid = t.get("taskId")
        if tid and tid in run_excluded_tasks:
            continue
        pub = _publisher_id(t)
        if pub and pub in blocked_publishers:
            continue
        if not _deferred_until_passed(t, now=now):
            continue
        eligible.append(t)
    rr = queue.setdefault("roundRobin", {"ownerCursor": {}})
    owner_cursor = rr.setdefault("ownerCursor", {})

    eligible.sort(
        key=lambda t: (
            int(t.get("priority") or 99),
            owner_cursor.get(_owner_key(t) or "", ""),
            t.get("updatedAt") or "",
            t.get("taskId") or "",
        )
    )

    selected: list[dict] = []
    seen_owners: set[str] = set()
    for task in eligible:
        owner = _owner_key(task)
        if owner in seen_owners:
            continue
        selected.append(task)
        seen_owners.add(owner)
        owner_cursor[owner] = (
            datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        )
        if len(selected) >= limit:
            return selected
    for task in eligible:
        if task in selected:
            continue
        selected.append(task)
        if len(selected) >= limit:
            break
    return selected


def retire_disabled_publisher_tasks(queue: dict[str, Any]) -> dict[str, Any]:
    """Move pending tasks for registry-disabled publishers out of the active queue."""
    disabled = disabled_publisher_ids()
    if not disabled:
        return {"retired": 0}
    tasks = queue.setdefault("tasks", {})
    archived = queue.setdefault("retiredTasks", {})
    retired = 0
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    for tid, task in list(tasks.items()):
        pub = _publisher_id(task)
        if not pub or pub not in disabled:
            continue
        if task.get("status") == "complete":
            continue
        archived[tid] = {
            **task,
            "status": "retired_source_disabled",
            "retiredAt": now,
            "lastError": task.get("lastError") or f"{pub} disabled",
        }
        del tasks[tid]
        retired += 1
    return {"retired": retired, "disabledPublishers": sorted(disabled)}


def coverage_stats(queue: dict[str, Any]) -> dict[str, Any]:
    tasks = list((queue.get("tasks") or {}).values())
    by_source: dict[str, dict[str, int]] = {}
    by_party = {"D": 0, "R": 0, "O": 0, "ALL": 0}
    for task in tasks:
        src = task.get("source") or "unknown"
        bucket = by_source.setdefault(src, {"pending": 0, "complete": 0, "rate_limited": 0, "other": 0})
        st = task.get("status") or "other"
        if st in bucket:
            bucket[st] += 1
        else:
            bucket["other"] += 1
        party = task.get("party")
        if party in by_party:
            by_party[party] += 1
        elif task.get("layer") in {"national", "rss", "calendar", "official"}:
            by_party["ALL"] += 1
    return {
        "taskCount": len(tasks),
        "retiredArchiveCount": len(queue.get("retiredTasks") or {}),
        "bySource": by_source,
        "byPartyProxy": by_party,
        "migration": queue.get("migration"),
    }
