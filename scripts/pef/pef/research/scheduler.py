"""Fair research scheduling across layers, parties, and candidates."""

from __future__ import annotations

from typing import Any

from ..ingest.mediacloud import mediacloud_enabled
from ..ingest.queries import QUERY_FAMILIES, candidate_queries
from .queue import stable_month_windows, task_id, upsert_task


PRIORITY = {
    "formal_announcement": 10,
    "calendar": 20,
    "national_recent": 30,
    "party_recent": 35,
    "candidate_recent": 40,
    "verification": 25,
    "candidate_historical": 60,
    "party_historical": 65,
    "national_historical": 70,
}


def build_research_tasks(
    queue: dict[str, Any],
    *,
    candidates: list[dict],
    backfill_start: str,
    as_of: str,
    include_historical: bool = True,
    enable_mediacloud: bool | None = None,
) -> int:
    """Ensure the queue contains fair, prioritized tasks. Idempotent via task ids.

    Historical windows use stable month partitions so advancing `as_of` by one day
    does not rewrite window boundaries or task ids.
    """
    created = 0
    mc_on = mediacloud_enabled() if enable_mediacloud is None else bool(enable_mediacloud)

    def add(task: dict[str, Any]) -> None:
        nonlocal created
        before = (queue.get("tasks") or {}).get(task["taskId"])
        # Skip scheduling Media Cloud tasks when MC is disabled (preserve existing).
        if task.get("source") == "mediacloud" and not mc_on:
            if before is None:
                return
        upsert_task(queue, task)
        after = (queue.get("tasks") or {})[task["taskId"]]
        if before is None:
            created += 1
        elif before.get("status") != after.get("status") and after.get("status") == "pending":
            pass

    # Persist round-robin cursor for fairness across runs.
    rr = queue.setdefault("roundRobin", {"candidateOffset": 0, "ownerCursor": {}})

    # 1. Formal announcement / discovery searches (recent).
    for query in (QUERY_FAMILIES.get("formal_announcement") or [])[:2]:
        tid = task_id(layer="national", source="gdelt", query=query, window_start=as_of[:10], window_end=as_of[:10], page=1)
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
            tid = task_id(layer="calendar", source="gdelt", query=query, window_start=as_of[:10], window_end=as_of[:10])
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
            tid = task_id(layer="party", source="gdelt", query=query, party=party, window_start=as_of[:10], window_end=as_of[:10])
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

    # 4/5. Candidate recent + stable historical windows.
    windows = stable_month_windows(backfill_start, as_of, months_per_window=3) if include_historical else []
    # Newest windows first for live relevance; older remain pending.
    windows_newest_first = list(reversed(windows))

    offset = int(rr.get("candidateOffset") or 0) % max(1, len(candidates) or 1)
    rotated = list(candidates[offset:]) + list(candidates[:offset]) if candidates else []

    for idx, candidate in enumerate(rotated):
        cid = candidate["id"]
        name = candidate.get("name") or cid
        aliases = list(candidate.get("aliases") or [])
        # Recent live monitoring — one high-precision query per candidate per day.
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
            # Media Cloud only when explicitly enabled; otherwise GDELT-only historical.
            source = "mediacloud" if (mc_on and w_i % 4 == 0) else "gdelt"
            # Use a single high-precision historical query (not broad OR campaign).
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


def select_next_tasks(queue: dict[str, Any], *, limit: int = 1, cooling_sources: set[str] | None = None) -> list[dict]:
    """Fair selection: priority first, then round-robin by candidate/party; skip cooling sources entirely."""
    cooling_sources = cooling_sources or set()
    # When Media Cloud disabled, never select MC tasks.
    if not mediacloud_enabled():
        cooling_sources = set(cooling_sources) | {"mediacloud"}

    eligible = [
        t
        for t in (queue.get("tasks") or {}).values()
        if t.get("status") in {"pending", "interrupted", "failed", "rate_limited"}
        and t.get("source") not in cooling_sources
        and int(t.get("retries") or 0) < 6
    ]
    eligible.sort(key=lambda t: (int(t.get("priority") or 99), t.get("updatedAt") or "", t.get("taskId") or ""))

    selected: list[dict] = []
    seen_owners: set[str] = set()
    rr = queue.setdefault("roundRobin", {"ownerCursor": {}})
    owner_cursor = rr.setdefault("ownerCursor", {})

    # Prefer owners with older last-selected timestamps (anti-starvation).
    def owner_key(task: dict) -> str:
        return task.get("candidateId") or task.get("party") or task.get("layer") or "national"

    eligible.sort(
        key=lambda t: (
            int(t.get("priority") or 99),
            owner_cursor.get(owner_key(t) or "", ""),
            t.get("updatedAt") or "",
            t.get("taskId") or "",
        )
    )

    for task in eligible:
        owner = owner_key(task)
        if owner in seen_owners:
            continue
        selected.append(task)
        seen_owners.add(owner)
        from datetime import datetime, timezone

        owner_cursor[owner] = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        if len(selected) >= limit:
            return selected
    for task in eligible:
        if task in selected:
            continue
        selected.append(task)
        if len(selected) >= limit:
            break
    return selected
