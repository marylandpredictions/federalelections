"""Leakage-aware historical next-announcement backtesting.

Corrections vs the prior CLI backtest:
- Uses each cycle's election date (not 2028).
- Predetermined checkpoints by days-before-election (not relative to known future announcements).
- Leave-one-cycle-out baseline fitting without published-mean prior bleed.
- Prospective pools including non-runners; no synthetic interest/polling features.
- Strips future announcement dates from candidate records used as features.
"""

from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from ..config import DATA_DIR
from ..model.hazard import (
    ELECTION_DATES,
    config_for_cycle,
    fit_baseline,
    generate_forecast,
    load_announcements,
)
from .scoring import brier_score

# Predetermined evaluation checkpoints: days before Election Day.
# Independent of when announcements actually occurred.
CHECKPOINT_DBE = (700, 550, 400, 250, 120)


def load_prospective_pools(path: Path | None = None) -> dict[str, Any]:
    path = path or DATA_DIR / "historical" / "prospective-pools.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _slug(name: str) -> str:
    return "".join(ch.lower() if ch.isalnum() else "-" for ch in name).strip("-")


def checkpoint_dates(cycle: int) -> list[date]:
    election = date.fromisoformat(ELECTION_DATES[cycle])
    out = []
    for dbe in CHECKPOINT_DBE:
        d = election - timedelta(days=dbe)
        out.append(d)
    return out


def announcements_by_cycle(rows: list[dict] | None = None) -> dict[int, list[dict]]:
    rows = rows if rows is not None else load_announcements()
    by: dict[int, list[dict]] = {}
    for row in rows:
        by.setdefault(int(row["cycle"]), []).append(row)
    for cycle in by:
        by[cycle] = sorted(by[cycle], key=lambda r: r["announced"])
    return by


def next_announcement_after(cycle_rows: list[dict], as_of: date) -> dict | None:
    for row in cycle_rows:
        announced = date.fromisoformat(str(row["announced"])[:10])
        if announced > as_of:
            return row
    return None


def pool_for_checkpoint(
    pool_payload: dict[str, Any],
    *,
    cycle: int,
    as_of: date,
    cycle_announcements: list[dict],
) -> list[dict]:
    """Build a risk set using only information available at as_of.

    - Prefer reconstructed prospective pool for the cycle.
    - Fall back to names not yet announced as of as_of (announcers only; weaker).
    - Never attach synthetic interest/polling/staff features.
    - Never pass eventualAnnouncementDate into model features.
    """
    already = {
        str(r["name"]).lower()
        for r in cycle_announcements
        if date.fromisoformat(str(r["announced"])[:10]) <= as_of
    }
    key = str(cycle)
    pools = pool_payload.get("pools") or {}
    raw = []
    if key in pools:
        raw = list(pools[key].get("candidates") or [])
    else:
        # Weak fallback: remaining announced names only (documented as limited).
        for row in cycle_announcements:
            if str(row["name"]).lower() in already:
                continue
            raw.append(
                {
                    "name": row["name"],
                    "party": row.get("party") or "O",
                    "office": row.get("office") or "",
                    "status": "monitoring",
                    "eventuallyAnnounced": True,
                }
            )

    out = []
    for cand in raw:
        name = cand.get("name") or ""
        if name.lower() in already:
            continue
        # If pool has an actualAnnouncementDate before as_of, treat as already announced.
        actual = cand.get("actualAnnouncementDate")
        if actual:
            try:
                if date.fromisoformat(str(actual)[:10]) <= as_of:
                    continue
            except ValueError:
                pass
        out.append(
            {
                "id": _slug(name) or f"cand-{len(out)}",
                "name": name,
                "party": cand.get("party") or "O",
                "office": cand.get("office") or "",
                "status": cand.get("status") or "monitoring",
                # Office-class prior only — no synthetic dynamic features.
                "features": {"coverage_score": 0.35},
                "initialization": "historical_pool",
            }
        )
    return out


def evaluate_cycle(
    cycle: int,
    *,
    announcements: list[dict],
    pools: dict[str, Any],
    mode: str = "leave_one_cycle_out",
    simulation_count: int = 2_000,
) -> dict[str, Any]:
    """Evaluate one cycle with corrected election date and leakage controls."""
    by = announcements_by_cycle(announcements)
    cycle_rows = by.get(cycle) or []
    if len(cycle_rows) < 1:
        return {"cycle": cycle, "status": "skipped", "reason": "no_announcements"}

    if mode == "chronological":
        train = [r for r in announcements if int(r["cycle"]) < cycle]
        exclude = {c for c in by if c >= cycle}
    else:
        train = [r for r in announcements if int(r["cycle"]) != cycle]
        exclude = {cycle}

    fit = fit_baseline(train, exclude_cycles=exclude, use_published_mean_prior=False)
    cfg = config_for_cycle(cycle, simulation_count=simulation_count)

    checkpoint_results = []
    abs_errors = []
    pairs_30 = []
    pairs_90 = []
    for as_of in checkpoint_dates(cycle):
        if as_of >= date.fromisoformat(ELECTION_DATES[cycle]):
            continue
        # Skip checkpoints before the cycle's first known announcement pool asOf if available.
        pool_meta = (pools.get("pools") or {}).get(str(cycle)) or {}
        pool_as_of = pool_meta.get("asOf")
        if pool_as_of:
            try:
                if as_of < date.fromisoformat(str(pool_as_of)[:10]):
                    continue
            except ValueError:
                pass

        pool = pool_for_checkpoint(pools, cycle=cycle, as_of=as_of, cycle_announcements=cycle_rows)
        if not pool:
            checkpoint_results.append(
                {
                    "asOf": as_of.isoformat(),
                    "electionDate": cfg.election_date,
                    "status": "empty_pool",
                }
            )
            continue

        announced_before = sum(
            1 for r in cycle_rows if date.fromisoformat(str(r["announced"])[:10]) <= as_of
        )
        sequence = announced_before + 1
        forecast = generate_forecast(
            pool,
            as_of=as_of.isoformat(),
            config=cfg,
            fit=fit,
            announcement_sequence=sequence,
        )
        # Sanity: election date used must match cycle.
        assert cfg.election_date == ELECTION_DATES[cycle]
        days_to_election = (date.fromisoformat(cfg.election_date) - as_of).days
        assert days_to_election > 0

        nxt = next_announcement_after(cycle_rows, as_of)
        actual = nxt["announced"] if nxt else None
        err = None
        median = forecast.get("medianDate")
        if actual and median:
            err = (date.fromisoformat(actual) - date.fromisoformat(median)).days
            abs_errors.append(abs(err))
        hit_30 = None
        hit_90 = None
        if actual:
            gap = (date.fromisoformat(actual) - as_of).days
            hit_30 = 1 if gap <= 30 else 0
            hit_90 = 1 if gap <= 90 else 0
            pairs_30.append((forecast["horizons"]["h30"], hit_30))
            pairs_90.append((forecast["horizons"]["h90"], hit_90))
        elif (date.fromisoformat(ELECTION_DATES[cycle]) - as_of).days > 90:
            # No further announcement in cycle within remaining known corpus:
            # treat matured 30/90 windows as negatives only if window ends before election
            # and no later announcement exists at all.
            hit_30 = 0
            hit_90 = 0
            pairs_30.append((forecast["horizons"]["h30"], 0))
            pairs_90.append((forecast["horizons"]["h90"], 0))

        checkpoint_results.append(
            {
                "asOf": as_of.isoformat(),
                "electionDate": cfg.election_date,
                "daysToElection": days_to_election,
                "announcementSequence": sequence,
                "poolSize": len(pool),
                "actualNext": actual,
                "median": median,
                "errorDays": err,
                "p30": forecast["horizons"]["h30"],
                "p90": forecast["horizons"]["h90"],
                "pNoAnnounce": forecast["pNoAnnouncementInHorizon"],
                "status": forecast["status"],
                "baselineFitN": fit.n,
                "baselineMeanDBE": fit.mean_days_before,
            }
        )

    return {
        "cycle": cycle,
        "electionDate": ELECTION_DATES[cycle],
        "mode": mode,
        "checkpoints": checkpoint_results,
        "medianAbsError": (
            sorted(abs_errors)[len(abs_errors) // 2] if abs_errors else None
        ),
        "brier30": brier_score(pairs_30),
        "brier90": brier_score(pairs_90),
        "nCheckpoints": len(checkpoint_results),
    }


def run_corrected_backtest(
    *,
    modes: tuple[str, ...] = ("leave_one_cycle_out", "chronological"),
    simulation_count: int = 2_000,
    cycles: list[int] | None = None,
) -> dict[str, Any]:
    announcements = load_announcements()
    pools = load_prospective_pools()
    by = announcements_by_cycle(announcements)
    target_cycles = cycles or sorted(c for c in by if c in ELECTION_DATES and c != 2028)

    mode_reports = {}
    for mode in modes:
        cycle_reports = []
        all_abs = []
        all_30 = []
        all_90 = []
        for cycle in target_cycles:
            if len(by.get(cycle) or []) < 1:
                continue
            if mode == "chronological" and cycle == min(target_cycles):
                # Need earlier training cycles.
                continue
            report = evaluate_cycle(
                cycle,
                announcements=announcements,
                pools=pools,
                mode=mode,
                simulation_count=simulation_count,
            )
            cycle_reports.append(report)
            if report.get("medianAbsError") is not None:
                all_abs.append(report["medianAbsError"])
            # Aggregate pairs from checkpoints for overall Brier
            for cp in report.get("checkpoints") or []:
                if cp.get("actualNext") and cp.get("p30") is not None:
                    gap = (
                        date.fromisoformat(cp["actualNext"]) - date.fromisoformat(cp["asOf"])
                    ).days
                    all_30.append((cp["p30"], 1 if gap <= 30 else 0))
                    all_90.append((cp["p90"], 1 if gap <= 90 else 0))

        mode_reports[mode] = {
            "cyclesEvaluated": len(cycle_reports),
            "medianAbsError": (
                sorted(all_abs)[len(all_abs) // 2] if all_abs else None
            ),
            "brier30": brier_score(all_30),
            "brier90": brier_score(all_90),
            "cycles": cycle_reports,
        }

    # Diagnostic: quantify old bug (2028 election date) on one checkpoint for selected cycles.
    bug_diag = []
    for cycle in (1972, 2008, 2016, 2020, 2024):
        if cycle not in by:
            continue
        as_of = checkpoint_dates(cycle)[2]  # ~400 DBE
        wrong_cfg = config_for_cycle(2028, simulation_count=500)
        right_cfg = config_for_cycle(cycle, simulation_count=500)
        fit = fit_baseline(
            [r for r in announcements if int(r["cycle"]) != cycle],
            exclude_cycles={cycle},
            use_published_mean_prior=False,
        )
        pool = pool_for_checkpoint(pools, cycle=cycle, as_of=as_of, cycle_announcements=by[cycle])
        if not pool:
            continue
        wrong = generate_forecast(pool, as_of=as_of.isoformat(), config=wrong_cfg, fit=fit, announcement_sequence=1)
        right = generate_forecast(pool, as_of=as_of.isoformat(), config=right_cfg, fit=fit, announcement_sequence=1)
        bug_diag.append(
            {
                "cycle": cycle,
                "asOf": as_of.isoformat(),
                "wrongElectionDate": wrong_cfg.election_date,
                "rightElectionDate": right_cfg.election_date,
                "wrongMedian": wrong.get("medianDate"),
                "rightMedian": right.get("medianDate"),
                "wrongDaysToElectionConfig": (
                    date.fromisoformat(wrong_cfg.election_date) - as_of
                ).days,
                "rightDaysToElectionConfig": (
                    date.fromisoformat(right_cfg.election_date) - as_of
                ).days,
            }
        )

    return {
        "schemaVersion": "pef-backtest-v2",
        "checkpointDaysBeforeElection": list(CHECKPOINT_DBE),
        "modes": mode_reports,
        "electionDateBugDiagnostic": bug_diag,
        "note": (
            "Corrected historical backtest: cycle-specific election dates, predetermined "
            "DBE checkpoints, leave-one-cycle-out / chronological fits without published-mean "
            "prior bleed, prospective pools without synthetic dynamic features. "
            "Prior 504-day MAE results are invalid and must not be cited as model skill."
        ),
        "candidatesInSubset": len(announcements),
        "nonRunnersInPools": sum(
            1
            for p in (pools.get("pools") or {}).values()
            for c in p.get("candidates") or []
            if c.get("eventuallyAnnounced") is False
        ),
    }
