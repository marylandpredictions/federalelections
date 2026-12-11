"""Media Cloud historical news adapter.

Media Cloud is DISABLED by default (PEF_MEDIACLOUD_ENABLED unset/false) until
quota accounting is reconciled with the provider dashboard.

Free tier default: ~4,000 story_list pages per week (Mon–Sun).
Each story_list() page is assumed to consume one provider quota unit.
The Python client may issue additional HTTP traffic; we count pages
conservatively and mark accounting as uncertain.

When disabled or budget-exhausted, callers get a structured skip. GDELT /
OpenFEC / priors keep the forecast publishing.
"""

from __future__ import annotations

import json
import os
import re
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, RUNTIME_DIR, PefConfig, ensure_directories
from . import quota_ledger
from .sources import _cache_get, _cache_set, slug_id

US_NATIONAL_COLLECTION = 34412234

DEFAULT_PROVIDER_WEEKLY_LIMIT = 4000
QUOTA_COOLDOWN_HOURS = 24 * 7

_QUOTA_PATTERNS = re.compile(
    r"(quota|rate.?limit|too many requests|429|403.*limit|weekly.?limit|usage.?limit|over.?quota)",
    re.I,
)


def mediacloud_configured() -> bool:
    return bool(os.environ.get("MEDIACLOUD_API_KEY"))


def mediacloud_enabled(config: PefConfig | None = None) -> bool:
    """Explicit opt-in. Default OFF pending quota reconciliation."""
    if not quota_ledger.source_enabled("mediacloud"):
        return False
    if config is not None and not getattr(config, "mediacloud_enabled", False):
        return False
    return True


def _week_monday(day: date | None = None) -> date:
    day = day or datetime.now(timezone.utc).date()
    return day - timedelta(days=day.weekday())


def _quota_path() -> Path:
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
    """Legacy path kept for backwards-compatible status reads; ledger is authoritative."""
    ensure_directories()
    durable = DATA_DIR / "research" / "mediacloud-budget.json"
    durable.parent.mkdir(parents=True, exist_ok=True)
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
    quota_ledger.mark_cooldown("mediacloud", QUOTA_COOLDOWN_HOURS * 3600, reason)
    return payload


def looks_like_quota_error(message: str) -> bool:
    return bool(_QUOTA_PATTERNS.search(message or ""))


def budget_status(*, weekly_budget: int | None = None) -> dict[str, Any]:
    """Unified status from quota ledger (+ legacy mirror for ops UI)."""
    rem = quota_ledger.remaining("mediacloud")
    bucket = rem.get("bucket") or {}
    weekly = weekly_budget if weekly_budget is not None else int(bucket.get("weeklyBudget") or 50)
    used = int(bucket.get("attempted") or 0)
    mirror = {
        "week": bucket.get("week") or _week_monday().isoformat(),
        "weeklyBudget": weekly,
        "providerWeeklyLimit": DEFAULT_PROVIDER_WEEKLY_LIMIT,
        "used": used,
        "remaining": max(0, weekly - used),
        "exhausted": not rem.get("allowed"),
        "enabled": rem.get("enabled"),
        "runAttempted": int(bucket.get("runAttempted") or 0),
        "perRunBudget": int(bucket.get("perRunBudget") or 5),
        "succeeded": int(bucket.get("succeeded") or 0),
        "failed": int(bucket.get("failed") or 0),
        "retried": int(bucket.get("retried") or 0),
        "cached": int(bucket.get("cached") or 0),
        "uncertainty": True,
        "accounting": "quota-ledger-v1",
        "note": (
            "Local counters may under- or over-state provider dashboard usage. "
            "Treat as conservative operational budget, not a billable invoice."
        ),
    }
    _budget_path().write_text(json.dumps(mirror, indent=2) + "\n", encoding="utf-8")
    return mirror


# Back-compat aliases used by older callers / tests.
def reserve_budget(
    requested: int,
    *,
    weekly_budget: int = 50,
    max_per_run: int = 5,
) -> dict[str, Any]:
    if not mediacloud_enabled():
        return {
            "allowed": 0,
            "reason": "Media Cloud disabled (set PEF_MEDIACLOUD_ENABLED=1 to reenable)",
            "status": budget_status(weekly_budget=weekly_budget),
        }
    reserved = quota_ledger.reserve("mediacloud", requested)
    allowed = int(reserved.get("reserved") or 0)
    # Cap against legacy args if tighter than ledger env.
    status = budget_status(weekly_budget=weekly_budget)
    allowed = min(allowed, max_per_run, max(0, weekly_budget - int(status.get("used") or 0)))
    if allowed <= 0 and reserved.get("ok"):
        # Refund open reservation if legacy cap zeros it.
        quota_ledger.commit_attempt("mediacloud", reserved=int(reserved.get("reserved") or 0), success=False, cached=True)
        return {"allowed": 0, "reason": "legacy_cap", "status": status}
    return {
        "allowed": allowed if reserved.get("ok") else 0,
        "reason": None if reserved.get("ok") and allowed else reserved.get("reason"),
        "status": status,
        "ledgerReserved": int(reserved.get("reserved") or 0),
    }


def record_budget_use(count: int, *, weekly_budget: int = 50, success: bool = True) -> dict[str, Any]:
    """Commit previously reserved units (or record unreserved use conservatively)."""
    count = max(0, int(count))
    if count:
        quota_ledger.commit_attempt("mediacloud", reserved=count, success=success)
    return budget_status(weekly_budget=weekly_budget)


def fetch_mediacloud_stories(
    query: str,
    *,
    start: str,
    end: str,
    max_pages: int = 1,
    collection_ids: list[int] | None = None,
    weekly_budget: int = 50,
    max_per_run: int = 5,
    _budget_reserved: bool = False,
    config: PefConfig | None = None,
) -> dict[str, Any]:
    """Page through Media Cloud Search API story_list for a date window.

    Each page costs 1 assumed quota hit. Default max_pages=1.
    Media Cloud must be explicitly enabled.
    """
    if not mediacloud_enabled(config):
        return {
            "ok": False,
            "skipped": True,
            "quota": False,
            "disabled": True,
            "reason": "Media Cloud disabled by default (PEF_MEDIACLOUD_ENABLED not set)",
            "stories": [],
            "callsUsed": 0,
            "budget": budget_status(weekly_budget=weekly_budget),
        }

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

    ledger_reserved = 0
    if not _budget_reserved:
        reservation = reserve_budget(max_pages, weekly_budget=weekly_budget, max_per_run=max_per_run)
        if reservation["allowed"] <= 0:
            return {
                "ok": False,
                "skipped": True,
                "quota": True,
                "reason": reservation.get("reason") or "budget_exhausted",
                "stories": [],
                "callsUsed": 0,
                "budget": reservation.get("status"),
            }
        max_pages = reservation["allowed"]
        ledger_reserved = int(reservation.get("ledgerReserved") or max_pages)

    cache_key = "mc_" + slug_id(f"{query}_{start}_{end}_p{max_pages}")[:60]
    cached = _cache_get(cache_key, max_age_seconds=24 * 3600)
    if cached is not None:
        if ledger_reserved:
            quota_ledger.commit_attempt("mediacloud", reserved=ledger_reserved, success=True, cached=True)
        cached = dict(cached)
        cached["callsUsed"] = 0
        cached["fromCache"] = True
        return cached

    try:
        import mediacloud.api  # type: ignore
    except Exception as error:
        if ledger_reserved:
            # Package missing — no HTTP issued; safe to release as cached/no-op.
            quota_ledger.commit_attempt("mediacloud", reserved=ledger_reserved, success=False, cached=True)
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
        # Failed pages still count — provider may have consumed quota.
        used = pages if pages else 1
        commit_n = ledger_reserved if ledger_reserved else used
        quota_ledger.commit_attempt("mediacloud", reserved=commit_n, success=False)
        if looks_like_quota_error(message):
            cooldown = mark_quota_exhausted(message)
            payload = {
                "ok": False,
                "skipped": True,
                "quota": True,
                "reason": message,
                "stories": stories,
                "pages": pages,
                "callsUsed": used,
                "cooldown": cooldown,
                "budget": budget_status(weekly_budget=weekly_budget),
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
            "callsUsed": used,
            "budget": budget_status(weekly_budget=weekly_budget),
        }
        _cache_set(cache_key, payload)
        return payload

    if pages or ledger_reserved:
        commit_n = ledger_reserved if ledger_reserved else pages
        # If we reserved more than pages used, still commit reserved amount (conservative).
        # Unused reserved units beyond actual pages: release excess as cached no-op only when
        # zero pages were attempted (shouldn't happen on success path).
        if pages:
            quota_ledger.commit_attempt("mediacloud", reserved=min(commit_n, pages), success=True)
            excess = max(0, commit_n - pages)
            if excess:
                quota_ledger.commit_attempt("mediacloud", reserved=excess, success=False, cached=True)
        else:
            quota_ledger.commit_attempt("mediacloud", reserved=commit_n, success=False, cached=True)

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
        "paginationToken": token,
        "paginationComplete": not bool(token),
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
