"""Unified durable API quota ledger for PEF sources.

Reserves budget *before* issuing provider requests. Failed attempts are not
silently refunded (conservative accounting when provider behavior is uncertain).
"""

from __future__ import annotations

import json
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _week_monday(day: date | None = None) -> str:
    day = day or _utc_now().date()
    return (day - timedelta(days=day.weekday())).isoformat()


def ledger_path() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "quota-ledger.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


DEFAULTS = {
    "mediacloud": {
        "weeklyBudget": 50,
        "perRunBudget": 5,
        "minIntervalSeconds": 2.0,
        "enabledEnv": "PEF_MEDIACLOUD_ENABLED",
        "enabledDefault": False,
    },
    "gdelt": {
        # Conservative: shared Actions IPs are frequently 429'd by GDELT.
        "weeklyBudget": 400,
        "perRunBudget": 20,
        "minIntervalSeconds": 2.0,
        "enabledEnv": "PEF_GDELT_ENABLED",
        "enabledDefault": True,
    },
    "rss": {
        "weeklyBudget": 2000,
        "perRunBudget": 120,
        "minIntervalSeconds": 0.5,
        "enabledEnv": "PEF_RSS_ENABLED",
        "enabledDefault": True,
    },
    "official": {
        "weeklyBudget": 500,
        "perRunBudget": 40,
        "minIntervalSeconds": 1.0,
        "enabledEnv": "PEF_OFFICIAL_ENABLED",
        "enabledDefault": True,
    },
}


def empty_ledger() -> dict[str, Any]:
    return {
        "updatedAt": None,
        "schemaVersion": "pef-quota-ledger-v1",
        "note": (
            "Conservative local accounting. Media Cloud Python story_list() pages are "
            "assumed to consume provider quota; retries and failed HTTP calls are counted "
            "as attempted. Account-level usage may still differ — reconcile manually."
        ),
        "sources": {},
    }


def load_ledger() -> dict[str, Any]:
    path = ledger_path()
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return empty_ledger()


def save_ledger(ledger: dict[str, Any]) -> None:
    ledger = dict(ledger)
    ledger["updatedAt"] = _iso(_utc_now())
    path = ledger_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(ledger, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def source_enabled(source: str) -> bool:
    meta = DEFAULTS.get(source) or {}
    env = meta.get("enabledEnv")
    default = bool(meta.get("enabledDefault", True))
    if not env:
        return default
    raw = os.environ.get(env)
    if raw is None:
        # Also allow config file override via PEF data config later.
        if source == "mediacloud":
            # Hard default OFF pending accounting reconciliation.
            return False
        return default
    return raw.lower() in {"1", "true", "yes", "on"}


def _bucket(ledger: dict[str, Any], source: str) -> dict[str, Any]:
    sources = ledger.setdefault("sources", {})
    defaults = DEFAULTS.get(source) or {"weeklyBudget": 100, "perRunBudget": 20}
    week = _week_monday()
    bucket = sources.setdefault(
        source,
        {
            "week": week,
            "weeklyBudget": int(os.environ.get(f"PEF_{source.upper()}_WEEKLY_BUDGET", defaults["weeklyBudget"])),
            "perRunBudget": int(os.environ.get(f"PEF_{source.upper()}_PER_RUN_BUDGET", defaults.get("perRunBudget", 20))),
            "attempted": 0,
            "succeeded": 0,
            "failed": 0,
            "retried": 0,
            "cached": 0,
            "reservedOpen": 0,
            "runAttempted": 0,
            "cooldownUntil": None,
            "lastRequestAt": None,
            "uncertainty": True,
        },
    )
    if bucket.get("week") != week:
        bucket["week"] = week
        bucket["attempted"] = 0
        bucket["succeeded"] = 0
        bucket["failed"] = 0
        bucket["retried"] = 0
        bucket["cached"] = 0
        bucket["reservedOpen"] = 0
        bucket["runAttempted"] = 0
    # Refresh budgets from env each load for operability without code edits.
    bucket["weeklyBudget"] = int(os.environ.get(f"PEF_{source.upper()}_WEEKLY_BUDGET", bucket.get("weeklyBudget") or defaults["weeklyBudget"]))
    bucket["perRunBudget"] = int(os.environ.get(f"PEF_{source.upper()}_PER_RUN_BUDGET", bucket.get("perRunBudget") or defaults.get("perRunBudget", 20)))
    return bucket


def remaining(source: str, ledger: dict[str, Any] | None = None) -> dict[str, Any]:
    ledger = ledger or load_ledger()
    bucket = _bucket(ledger, source)
    weekly_left = max(0, int(bucket["weeklyBudget"]) - int(bucket["attempted"]) - int(bucket.get("reservedOpen") or 0))
    run_left = max(0, int(bucket["perRunBudget"]) - int(bucket.get("runAttempted") or 0) - int(bucket.get("reservedOpen") or 0))
    enabled = source_enabled(source)
    cooling = False
    until = bucket.get("cooldownUntil")
    if until:
        try:
            cooling = _utc_now() < datetime.fromisoformat(until.replace("Z", "+00:00"))
        except ValueError:
            cooling = False
    return {
        "source": source,
        "enabled": enabled,
        "cooling": cooling,
        "weeklyRemaining": weekly_left,
        "runRemaining": run_left,
        "allowed": enabled and (not cooling) and weekly_left > 0 and run_left > 0,
        "bucket": bucket,
        "uncertainty": True,
    }


def reserve(source: str, n: int = 1) -> dict[str, Any]:
    """Atomically reserve n request units before an HTTP call."""
    n = max(0, int(n))
    ledger = load_ledger()
    status = remaining(source, ledger)
    if not status["allowed"] or n <= 0:
        return {"ok": False, "reserved": 0, **status, "reason": "disabled_cooling_or_budget"}
    allowed = min(n, status["weeklyRemaining"], status["runRemaining"])
    if allowed <= 0:
        return {"ok": False, "reserved": 0, **status, "reason": "budget_exhausted"}
    bucket = _bucket(ledger, source)
    bucket["reservedOpen"] = int(bucket.get("reservedOpen") or 0) + allowed
    save_ledger(ledger)
    return {"ok": True, "reserved": allowed, **remaining(source)}


def commit_attempt(
    source: str,
    *,
    reserved: int = 1,
    success: bool = True,
    retried: bool = False,
    cached: bool = False,
) -> dict[str, Any]:
    ledger = load_ledger()
    bucket = _bucket(ledger, source)
    reserved = max(0, int(reserved))
    bucket["reservedOpen"] = max(0, int(bucket.get("reservedOpen") or 0) - reserved)
    if cached:
        bucket["cached"] = int(bucket.get("cached") or 0) + 1
    else:
        bucket["attempted"] = int(bucket.get("attempted") or 0) + reserved
        bucket["runAttempted"] = int(bucket.get("runAttempted") or 0) + reserved
        if success:
            bucket["succeeded"] = int(bucket.get("succeeded") or 0) + reserved
        else:
            bucket["failed"] = int(bucket.get("failed") or 0) + reserved
        if retried:
            bucket["retried"] = int(bucket.get("retried") or 0) + 1
        bucket["lastRequestAt"] = _iso(_utc_now())
    save_ledger(ledger)
    return remaining(source)


def mark_cooldown(source: str, seconds: float, reason: str = "") -> dict[str, Any]:
    ledger = load_ledger()
    bucket = _bucket(ledger, source)
    until = _utc_now() + timedelta(seconds=max(1.0, float(seconds)))
    bucket["cooldownUntil"] = _iso(until)
    bucket["lastError"] = reason[:500]
    save_ledger(ledger)
    return remaining(source)


def reset_run_counters() -> None:
    """Call at the start of each workflow execution."""
    ledger = load_ledger()
    for source in list((ledger.get("sources") or {}).keys()) + list(DEFAULTS.keys()):
        bucket = _bucket(ledger, source)
        bucket["runAttempted"] = 0
        bucket["reservedOpen"] = 0
    save_ledger(ledger)
