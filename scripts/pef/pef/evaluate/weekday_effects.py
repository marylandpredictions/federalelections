"""Historical weekday distribution for presidential campaign announcements.

Investigative only — do not inject weekday multipliers into production unless
out-of-sample evaluation supports them.
"""

from __future__ import annotations

import json
import math
from collections import Counter
from datetime import date
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, ensure_directories
from ..model.hazard import load_announcements

WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def analyze_weekday_effects(announcements: list[dict] | None = None) -> dict[str, Any]:
    rows = announcements if announcements is not None else load_announcements()
    counts = Counter()
    by_cycle: dict[str, Counter] = {}
    by_party: dict[str, Counter] = {}
    parsed = 0
    for row in rows:
        raw = row.get("announced") or row.get("announcementDate") or row.get("date")
        if not raw:
            continue
        try:
            d = date.fromisoformat(str(raw)[:10])
        except ValueError:
            continue
        parsed += 1
        wd = d.weekday()  # Mon=0
        counts[wd] += 1
        cycle = str(row.get("cycle") or row.get("electionCycle") or d.year)
        by_cycle.setdefault(cycle, Counter())[wd] += 1
        party = str(row.get("party") or "U")
        by_party.setdefault(party, Counter())[wd] += 1

    n = sum(counts.values()) or 1
    dist = [
        {
            "weekday": WEEKDAYS[i],
            "weekdayIndex": i,
            "count": int(counts.get(i, 0)),
            "share": float(counts.get(i, 0)) / n,
        }
        for i in range(7)
    ]
    weekend = counts.get(5, 0) + counts.get(6, 0)
    weekday = n - weekend
    # Uniform null + Wilson-ish uncertainty band (rough).
    expected = n / 7.0
    chi2 = sum((counts.get(i, 0) - expected) ** 2 / expected for i in range(7)) if n else 0.0
    # Do not claim significance without formal test; report descriptive stats only.
    recommendation = (
        "insufficient_evidence_for_production"
        if n < 40
        else (
            "evaluate_as_experimental_challenger"
            if chi2 > 12.6  # rough df=6 5% critical value
            else "no_strong_weekday_pattern"
        )
    )
    return {
        "nAnnouncements": parsed,
        "distribution": dist,
        "weekdayCount": int(weekday),
        "weekendCount": int(weekend),
        "weekendShare": float(weekend) / n,
        "chiSquareVsUniform": chi2,
        "byCycle": {k: dict(v) for k, v in by_cycle.items()},
        "byParty": {k: dict(v) for k, v in by_party.items()},
        "recommendation": recommendation,
        "productionAdjustmentApplied": False,
        "note": (
            "Weekday effects are investigative. Production hazard model does not apply "
            "weekday multipliers unless a validated challenger outperforms the baseline."
        ),
    }


def write_weekday_report(path: Path | None = None) -> dict[str, Any]:
    ensure_directories()
    report = analyze_weekday_effects()
    out = path or (DATA_DIR / "performance" / "weekday-effects.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    return report
