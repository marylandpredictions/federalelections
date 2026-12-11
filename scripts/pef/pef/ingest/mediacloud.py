"""Media Cloud historical news adapter.

Free tier default: ~4,000 story_list pages per week (Mon–Sun).
PEF enforces a conservative software budget well below that so daily runs
never burn the weekly quota even if the candidate pool grows.

Without a key — or after quota/budget exhaustion — callers get a structured
skip. GDELT / OpenFEC / priors keep the forecast publishing.
"""

from __future__ import annotations

import json
import os
import re
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, RUNTIME_DIR, ensure_directories
from .sources import _cache_get, _cache_set, slug_id

US_NATIONAL_COLLECTION = 34412234

# Media Cloud’s documented free default is 4000 hits/week. We reserve headroom.
DEFAULT_PROVIDER_WEEKLY_LIMIT = 4000
DEFAULT_PEF_WEEKLY_BUDGET = 500  # ≤12.5% of free quota
DEFAULT_MAX_CALLS_PER_RUN = 40
QUOTA_COOLDOWN_HOURS = 24 * 7

_QUOTA_PATTERNS = re.compile(
    r"(quota|rate.?limit|too many requests|429|403.*limit|weekly.?limit|usage.?limit|over.?quota)",
    re.I,
)


def mediacloud_configured() -> bool:
    return bool(os.environ.get("MEDIACLOUD_API_KEY"))


def _week_monday(day: date | None = None) -> date:
    """Media Cloud weeks are keyed to Monday of the current week."""
    day = day or datetime.now(timezone.utc).date()
    return day - timedelta(days=day.weekday())


def _quota_path() -> Path:
    """Prefer durable data/pef path so quotas survive separate Actions runners."""
    ensure_directories()
    durable = DATA_DIR / "research" / "mediacloud-quota.json"
    durable.parent.mkdir(parents=True, exist_ok=True)
    runtime = RUNTIME_DIR / "cache" / "mediacloud-quota.json"
    if durable.exists():
        return durable
    if runtime.exists() and not durable.exists():
        try:
            durable.write_text(runtime.read_text(encoding="utf-8"), encoding="utf-8")
        except Exception:
            return runtime
    return durable


def _budget_path() -> Path:
    ensure_directories()
    durable = DATA_DIR / "research" / "mediacloud-budget.json"
    durable.parent.mkdir(parents=True, exist_ok=True)
    runtime = RUNTIME_DIR / "cache" / "mediacloud-budget.json"
    if durable.exists():
        return durable
    if runtime.exists() and not durable.exists():
        try:
            durable.write_text(runtime.read_text(encoding="utf-8"), encoding="utf-8")
        except Exception:
            return runtime
    return durable


def quota_exhausted() -> dict[str, Any] | None:
    path = _quota_path()
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None
    until = payload.get("until")
    if not until:
        return None
    try:
        until_ts = datetime.fromisoformat(until.replace("Z", "+00:00"))
    except ValueError:
        return None
    if datetime.now(timezone.utc) >= until_ts:
        try:
            path.unlink(missing_ok=True)
        except Exception:
            pass
        return None
    return payload


def mark_quota_exhausted(reason: str) -> dict[str, Any]:
    ensure_directories()
    until = datetime.now(timezone.utc) + timedelta(hours=QUOTA_COOLDOWN_HOURS)
    payload = {
        "exhausted": True,
        "reason": reason[:500],
        "markedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "until": until.replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "note": (
            "Media Cloud calls paused until cooldown ends. PEF continues with "
            "GDELT, OpenFEC, seed priors, and previously cached stories."
        ),
    }
    _quota_path().write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    return payload


def looks_like_quota_error(message: str) -> bool:
    return bool(_QUOTA_PATTERNS.search(message or ""))


def _load_budget(weekly_budget: int) -> dict[str, Any]:
    week = _week_monday().isoformat()
    path = _budget_path()
    if path.exists():
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if payload.get("week") == week:
                payload["weeklyBudget"] = weekly_budget
                return payload
        except Exception:
            pass
    return {
        "week": week,
        "weeklyBudget": weekly_budget,
        "providerWeeklyLimit": DEFAULT_PROVIDER_WEEKLY_LIMIT,
        "used": 0,
        "runs": [],
    }


def _save_budget(payload: dict[str, Any]) -> None:
    _budget_path().write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def budget_status(*, weekly_budget: int = DEFAULT_PEF_WEEKLY_BUDGET) -> dict[str, Any]:
    payload = _load_budget(weekly_budget)
    used = int(payload.get("used") or 0)
    remaining = max(0, weekly_budget - used)
    return {
        **payload,
        "remaining": remaining,
        "exhausted": remaining <= 0,
    }


def reserve_budget(
    requested: int,
    *,
    weekly_budget: int = DEFAULT_PEF_WEEKLY_BUDGET,
    max_per_run: int = DEFAULT_MAX_CALLS_PER_RUN,
) -> dict[str, Any]:
    """Reserve up to requested calls for this run without exceeding weekly budget."""
    requested = max(0, int(requested))
    status = budget_status(weekly_budget=weekly_budget)
    if status["exhausted"]:
        return {
            "allowed": 0,
            "reason": f"PEF Media Cloud weekly budget exhausted ({weekly_budget} calls for week {status['week']})",
            "status": status,
        }
    allowed = min(requested, max_per_run, int(status["remaining"]))
    return {"allowed": allowed, "reason": None, "status": status}


def record_budget_use(count: int, *, weekly_budget: int = DEFAULT_PEF_WEEKLY_BUDGET) -> dict[str, Any]:
    count = max(0, int(count))
    payload = _load_budget(weekly_budget)
    payload["used"] = int(payload.get("used") or 0) + count
    runs = list(payload.get("runs") or [])
    runs.append(
        {
            "at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
            "calls": count,
        }
    )
    payload["runs"] = runs[-60:]
    _save_budget(payload)
    return budget_status(weekly_budget=weekly_budget)


def fetch_mediacloud_stories(
    query: str,
    *,
    start: str,
    end: str,
    max_pages: int = 1,
    collection_ids: list[int] | None = None,
    weekly_budget: int = DEFAULT_PEF_WEEKLY_BUDGET,
    max_per_run: int = DEFAULT_MAX_CALLS_PER_RUN,
    _budget_reserved: bool = False,
) -> dict[str, Any]:
    """Page through Media Cloud Search API story_list for a date window.

    Each page costs 1 quota hit. PEF defaults to 1 page and tracks a weekly budget.
    """
    api_key = os.environ.get("MEDIACLOUD_API_KEY")
    if not api_key:
        return {
            "ok": False,
            "skipped": True,
            "quota": False,
            "reason": "MEDIACLOUD_API_KEY not set",
            "stories": [],
            "callsUsed": 0,
            "setup": (
                "Set MEDIACLOUD_API_KEY as a GitHub Actions secret. "
                "Render env vars alone do not reach the PEF workflow."
            ),
        }

    cooled = quota_exhausted()
    if cooled:
        return {
            "ok": False,
            "skipped": True,
            "quota": True,
            "reason": f"Media Cloud quota cooldown active until {cooled.get('until')}",
            "stories": [],
            "callsUsed": 0,
            "cooldown": cooled,
        }

    if not _budget_reserved:
        reservation = reserve_budget(max_pages, weekly_budget=weekly_budget, max_per_run=max_per_run)
        if reservation["allowed"] <= 0:
            return {
                "ok": False,
                "skipped": True,
                "quota": True,
                "reason": reservation["reason"],
                "stories": [],
                "callsUsed": 0,
                "budget": reservation["status"],
            }
        max_pages = reservation["allowed"]

    cache_key = "mc_" + slug_id(f"{query}_{start}_{end}_p{max_pages}")[:60]
    cached = _cache_get(cache_key, max_age_seconds=24 * 3600)
    if cached is not None:
        # Cache hits do not consume weekly budget.
        cached = dict(cached)
        cached["callsUsed"] = 0
        cached["fromCache"] = True
        return cached

    try:
        import mediacloud.api  # type: ignore
    except Exception as error:
        return {
            "ok": False,
            "skipped": True,
            "quota": False,
            "reason": f"mediacloud package unavailable: {error}",
            "stories": [],
            "callsUsed": 0,
            "setup": "pip install mediacloud",
        }

    search = mediacloud.api.SearchApi(api_key)
    collection_ids = collection_ids or [US_NATIONAL_COLLECTION]
    start_d = date.fromisoformat(start[:10])
    end_d = date.fromisoformat(end[:10])
    stories: list[dict] = []
    token = None
    pages = 0
    try:
        while pages < max_pages:
            page, token = search.story_list(
                query,
                start_date=start_d,
                end_date=end_d,
                collection_ids=collection_ids,
                pagination_token=token,
            )
            pages += 1
            for story in page or []:
                stories.append(
                    {
                        "title": story.get("title") or story.get("story_title"),
                        "url": story.get("url") or story.get("story_url"),
                        "published_at": str(
                            story.get("publish_date") or story.get("ap_published_date") or ""
                        )[:10]
                        or None,
                        "source": "mediacloud",
                        "media_name": story.get("media_name"),
                        "raw_id": story.get("stories_id") or story.get("id"),
                    }
                )
            if not token:
                break
            time.sleep(0.35)
    except Exception as error:
        message = str(error)
        if pages:
            record_budget_use(pages, weekly_budget=weekly_budget)
        if looks_like_quota_error(message):
            cooldown = mark_quota_exhausted(message)
            payload = {
                "ok": False,
                "skipped": True,
                "quota": True,
                "reason": message,
                "stories": stories,
                "pages": pages,
                "callsUsed": pages,
                "cooldown": cooldown,
            }
            _cache_set(cache_key, payload)
            return payload
        payload = {
            "ok": False,
            "skipped": False,
            "quota": False,
            "error": message,
            "stories": stories,
            "pages": pages,
            "callsUsed": pages,
        }
        _cache_set(cache_key, payload)
        return payload

    if pages:
        record_budget_use(pages, weekly_budget=weekly_budget)

    payload = {
        "ok": True,
        "skipped": False,
        "quota": False,
        "stories": stories,
        "pages": pages,
        "callsUsed": pages,
        "query": query,
        "start": start,
        "end": end,
        "budget": budget_status(weekly_budget=weekly_budget),
    }
    _cache_set(cache_key, payload)
    return payload


def segmented_historical_windows(start: str, end: str, *, days_per_window: int = 90) -> list[tuple[str, str]]:
    cursor = date.fromisoformat(start[:10])
    end_d = date.fromisoformat(end[:10])
    windows = []
    while cursor <= end_d:
        window_end = min(cursor + timedelta(days=days_per_window - 1), end_d)
        windows.append((cursor.isoformat(), window_end.isoformat()))
        cursor = window_end + timedelta(days=1)
    return windows
