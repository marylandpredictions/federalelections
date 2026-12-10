"""Autonomous PEF forecast scoring and publication-threshold logic."""

from __future__ import annotations

import math
from datetime import date, timedelta
from typing import Any


def brier_score(pairs: list[tuple[float, int]]) -> float | None:
    if not pairs:
        return None
    return sum((p - y) ** 2 for p, y in pairs) / len(pairs)


def log_loss(pairs: list[tuple[float, int]], eps: float = 1e-6) -> float | None:
    if not pairs:
        return None
    total = 0.0
    for p, y in pairs:
        p = min(1 - eps, max(eps, p))
        total += -(y * math.log(p) + (1 - y) * math.log(1 - p))
    return total / len(pairs)


def skill_score(model_bs: float | None, baseline_bs: float | None) -> float | None:
    if model_bs is None or baseline_bs is None or baseline_bs == 0:
        return None
    return 1.0 - (model_bs / baseline_bs)


def resolve_horizon(
    forecast_as_of: str,
    horizon_days: int,
    probability: float,
    actual_announcement_date: str | None,
    today: str,
) -> dict[str, Any]:
    start = date.fromisoformat(forecast_as_of[:10])
    end = start + timedelta(days=horizon_days)
    today_d = date.fromisoformat(today[:10])
    if actual_announcement_date:
        actual = date.fromisoformat(actual_announcement_date[:10])
        if start < actual <= end:
            return {
                "status": "resolved",
                "outcome": 1,
                "eligible": True,
                "resolvedOn": actual.isoformat(),
                "p": probability,
            }
        if actual <= start:
            return {
                "status": "ineligible",
                "outcome": None,
                "eligible": False,
                "reason": "announcement_preceded_forecast",
                "p": probability,
            }
    if today_d > end:
        return {
            "status": "resolved",
            "outcome": 0,
            "eligible": True,
            "resolvedOn": end.isoformat(),
            "p": probability,
        }
    return {
        "status": "pending",
        "outcome": None,
        "eligible": False,
        "windowEnd": end.isoformat(),
        "p": probability,
    }


def maturity_stage(stats: dict[str, Any], thresholds: dict[str, int]) -> str:
    announcements = int(stats.get("distinctAnnouncements") or 0)
    units = int(stats.get("effectiveBinaryUnits") or 0)
    if announcements >= thresholds.get("established_announcements", 30) and units >= thresholds.get(
        "preliminary_binary_units", 20
    ):
        return "established"
    if announcements >= thresholds.get("preliminary_announcements", 10) or units >= thresholds.get(
        "preliminary_binary_units", 20
    ):
        return "preliminary"
    return "collecting"


def summarize_performance(
    resolved_pairs: list[tuple[float, int]],
    baseline_pairs: list[tuple[float, int]],
    *,
    distinct_announcements: int,
    thresholds: dict[str, int],
    date_errors: list[float] | None = None,
    top1_hits: int = 0,
    top1_total: int = 0,
) -> dict[str, Any]:
    model_bs = brier_score(resolved_pairs)
    base_bs = brier_score(baseline_pairs)
    stage = maturity_stage(
        {
            "distinctAnnouncements": distinct_announcements,
            "effectiveBinaryUnits": len(resolved_pairs),
        },
        thresholds,
    )
    payload = {
        "maturity": stage,
        "distinctAnnouncements": distinct_announcements,
        "effectiveBinaryUnits": len(resolved_pairs),
        "rawResolvedSnapshots": len(resolved_pairs),
        "brierScore": model_bs,
        "baselineBrierScore": base_bs,
        "brierSkillScore": skill_score(model_bs, base_bs),
        "logLoss": log_loss(resolved_pairs),
        "medianAbsDateError": None,
        "top1Accuracy": (top1_hits / top1_total) if top1_total else None,
        "publishable": stage != "collecting",
        "progress": {
            "announcementsTowardPreliminary": min(
                1.0, distinct_announcements / max(1, thresholds.get("preliminary_announcements", 10))
            ),
            "unitsTowardPreliminary": min(
                1.0, len(resolved_pairs) / max(1, thresholds.get("preliminary_binary_units", 20))
            ),
        },
        "note": (
            "Aggregate live performance statistics remain withheld until publication "
            "thresholds are met. Individual resolved forecast records may still be archived."
            if stage == "collecting"
            else "Preliminary live performance — interpret with dependence-aware uncertainty."
            if stage == "preliminary"
            else "Established live performance cohort."
        ),
    }
    if date_errors:
        ordered = sorted(abs(x) for x in date_errors)
        mid = len(ordered) // 2
        payload["medianAbsDateError"] = (
            ordered[mid] if len(ordered) % 2 else 0.5 * (ordered[mid - 1] + ordered[mid])
        )
    return payload
