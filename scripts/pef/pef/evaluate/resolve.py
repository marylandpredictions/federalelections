"""Autonomous forecast window resolution against verified announcements."""

from __future__ import annotations

import json
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, PefConfig, ensure_directories
from ..ledger import read_ledger
from .scoring import resolve_horizon, summarize_performance


def load_verified_announcements() -> list[dict[str, Any]]:
    path = DATA_DIR / "announcements" / "verified.json"
    if not path.exists():
        return []
    payload = json.loads(path.read_text(encoding="utf-8"))
    return list(payload.get("announcements") or [])


def resolve_open_forecasts(*, today: str | None = None) -> dict[str, Any]:
    """Resolve fixed-horizon outcomes for archived production forecasts."""
    ensure_directories()
    config = PefConfig.load()
    today = today or date.today().isoformat()
    announcements = load_verified_announcements()
    # Earliest qualifying announcement after each forecast as_of (sequence-aware later).
    next_dates = sorted(
        a["announced"][:10] for a in announcements if a.get("announced") and a.get("qualifying", True)
    )

    resolved_pairs: list[tuple[float, int]] = []
    baseline_pairs: list[tuple[float, int]] = []
    by_horizon: dict[str, dict[str, list[tuple[float, int]]]] = {}
    rows: list[dict[str, Any]] = []

    # Monitoring coverage gate for negative resolutions.
    research = {}
    research_path = DATA_DIR / "research" / "checkpoints.json"
    if research_path.exists():
        try:
            research = json.loads(research_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            research = {}
    coverage_ok = (research.get("status") in {"complete", "partial"}) and not (
        (research.get("summary") or {}).get("offlineTimelines")
    )
    status_path = DATA_DIR / "status.json"
    if status_path.exists():
        try:
            st = json.loads(status_path.read_text(encoding="utf-8"))
            if st.get("health") in {"failed", "degraded"}:
                coverage_ok = False
        except json.JSONDecodeError:
            pass

    for record in read_ledger():
        forecast = record.get("forecast") or {}
        baseline = record.get("baseline") or {}
        if record.get("kind") not in {None, "production"}:
            continue
        as_of = forecast.get("asOf")
        if not as_of:
            continue
        actual = None
        for announced in next_dates:
            if announced > as_of[:10]:
                actual = announced
                break
        horizons = forecast.get("horizons") or {}
        base_horizons = baseline.get("horizons") or {}
        for key, days in (("h24", 1), ("h7", 7), ("h14", 14), ("h30", 30), ("h60", 60), ("h90", 90)):
            p = horizons.get(key)
            if p is None:
                continue
            outcome = resolve_horizon(as_of, days, float(p), actual, today)
            # Do not score negative outcomes during significant source outages / no coverage.
            if (
                outcome.get("eligible")
                and outcome.get("outcome") == 0
                and not coverage_ok
            ):
                outcome = {
                    **outcome,
                    "eligible": False,
                    "status": "deferred",
                    "reason": "insufficient_monitoring_coverage",
                }
            row = {
                "forecastId": record.get("forecastId"),
                "horizon": key,
                "asOf": as_of,
                "actual": actual,
                **outcome,
            }
            rows.append(row)
            if outcome.get("eligible") and outcome.get("outcome") is not None:
                resolved_pairs.append((float(p), int(outcome["outcome"])))
                by_horizon.setdefault(key, {"model": [], "baseline": []})
                by_horizon[key]["model"].append((float(p), int(outcome["outcome"])))
                bp = base_horizons.get(key)
                if bp is not None:
                    baseline_pairs.append((float(bp), int(outcome["outcome"])))
                    by_horizon[key]["baseline"].append((float(bp), int(outcome["outcome"])))

    summary = summarize_performance(
        resolved_pairs,
        baseline_pairs,
        distinct_announcements=len({a.get("announced") for a in announcements if a.get("announced")}),
        thresholds=config.publication_thresholds,
        by_horizon=by_horizon,
    )
    out = {
        "updatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "today": today,
        "summary": summary,
        "resolutions": rows[-2000:],
        "note": (
            "Live prospective scoring only uses production ledger rows. "
            "Historical backtests are stored separately."
        ),
    }
    path = DATA_DIR / "performance" / "latest.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out["summary"], indent=2) + "\n", encoding="utf-8")
    (DATA_DIR / "performance" / "resolutions.json").write_text(
        json.dumps(out, indent=2) + "\n", encoding="utf-8"
    )
    return out
