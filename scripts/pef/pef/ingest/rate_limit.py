"""Source-specific throttling, backoff, and durable cooldowns for PEF."""

from __future__ import annotations

import json
import random
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError

from .. import config as pef_config
from ..config import ensure_directories


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def durable_quota_path() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "source-quotas.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def load_source_state() -> dict[str, Any]:
    path = durable_quota_path()
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return {"updatedAt": None, "sources": {}}


def save_source_state(state: dict[str, Any]) -> None:
    state = dict(state)
    state["updatedAt"] = _iso(_utc_now())
    path = durable_quota_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _source_bucket(state: dict[str, Any], source: str) -> dict[str, Any]:
    sources = state.setdefault("sources", {})
    bucket = sources.setdefault(
        source,
        {
            "cooldownUntil": None,
            "failures": 0,
            "successes": 0,
            "rateLimited": 0,
            "circuitOpen": False,
            "minIntervalSeconds": 1.0,
            "lastRequestAt": None,
            "week": None,
            "weeklyUsed": 0,
            "runUsed": 0,
            "pendingWindows": [],
            "completedWindows": [],
        },
    )
    return bucket


def is_cooling_down(source: str, state: dict[str, Any] | None = None) -> dict[str, Any] | None:
    state = state or load_source_state()
    bucket = _source_bucket(state, source)
    until = bucket.get("cooldownUntil")
    if not until:
        return None
    try:
        until_dt = datetime.fromisoformat(until.replace("Z", "+00:00"))
    except ValueError:
        return None
    if _utc_now() >= until_dt:
        bucket["cooldownUntil"] = None
        bucket["circuitOpen"] = False
        save_source_state(state)
        return None
    return {"source": source, "until": until, "failures": bucket.get("failures")}


def mark_rate_limited(
    source: str,
    *,
    retry_after: float | None = None,
    reason: str = "rate_limited",
    state: dict[str, Any] | None = None,
) -> dict[str, Any]:
    state = state or load_source_state()
    bucket = _source_bucket(state, source)
    bucket["rateLimited"] = int(bucket.get("rateLimited") or 0) + 1
    bucket["failures"] = int(bucket.get("failures") or 0) + 1
    # Exponential backoff with jitter; honor Retry-After when present.
    attempt = min(8, int(bucket["failures"]))
    base = retry_after if retry_after and retry_after > 0 else (2 ** attempt)
    delay = min(3600.0, float(base) + random.uniform(0, 1.5))
    until = _utc_now() + timedelta(seconds=delay)
    bucket["cooldownUntil"] = _iso(until)
    bucket["circuitOpen"] = attempt >= 4
    bucket["lastError"] = reason[:500]
    save_source_state(state)
    return {"source": source, "cooldownUntil": bucket["cooldownUntil"], "circuitOpen": bucket["circuitOpen"]}


def mark_success(source: str, state: dict[str, Any] | None = None) -> None:
    state = state or load_source_state()
    bucket = _source_bucket(state, source)
    bucket["successes"] = int(bucket.get("successes") or 0) + 1
    bucket["failures"] = 0
    bucket["circuitOpen"] = False
    bucket["lastRequestAt"] = _iso(_utc_now())
    save_source_state(state)


def throttle_wait(source: str, *, min_interval: float = 1.0, state: dict[str, Any] | None = None) -> float:
    """Sleep only the required throttle interval; return seconds waited."""
    state = state or load_source_state()
    bucket = _source_bucket(state, source)
    interval = float(bucket.get("minIntervalSeconds") or min_interval)
    last = bucket.get("lastRequestAt")
    waited = 0.0
    if last:
        try:
            last_dt = datetime.fromisoformat(last.replace("Z", "+00:00"))
            elapsed = (_utc_now() - last_dt).total_seconds()
            if elapsed < interval:
                waited = interval - elapsed + random.uniform(0, 0.25)
                time.sleep(waited)
        except ValueError:
            pass
    bucket["lastRequestAt"] = _iso(_utc_now())
    bucket["runUsed"] = int(bucket.get("runUsed") or 0) + 1
    save_source_state(state)
    return waited


def parse_retry_after(error: Exception) -> float | None:
    if isinstance(error, HTTPError):
        raw = error.headers.get("Retry-After") if error.headers else None
        if raw:
            try:
                return float(raw)
            except ValueError:
                pass
        if error.code == 429:
            return 60.0
    message = str(error)
    if "429" in message:
        return 60.0
    return None


def record_weekly_use(source: str, n: int = 1, *, weekly_budget: int | None = None) -> dict[str, Any]:
    from datetime import date, timedelta

    state = load_source_state()
    bucket = _source_bucket(state, source)
    today = _utc_now().date()
    week = (today - timedelta(days=today.weekday())).isoformat()
    if bucket.get("week") != week:
        bucket["week"] = week
        bucket["weeklyUsed"] = 0
        bucket["runUsed"] = 0
    bucket["weeklyUsed"] = int(bucket.get("weeklyUsed") or 0) + n
    if weekly_budget is not None:
        bucket["weeklyBudget"] = weekly_budget
    save_source_state(state)
    return bucket


def weekly_remaining(source: str, weekly_budget: int) -> int:
    bucket = record_weekly_use(source, 0, weekly_budget=weekly_budget)
    used = int(bucket.get("weeklyUsed") or 0)
    return max(0, weekly_budget - used)
