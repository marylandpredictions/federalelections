"""Discrete-time announcement hazard model for PEF.

Primary framework: regularized discrete-time logistic hazards with a
historical timing baseline, candidate participation (cure) component,
and Monte Carlo aggregation for the NEXT announcement distribution.

This module prefers transparent, historically fitted parameters over
ad-hoc weights. Sparse coverage widens uncertainty rather than inventing
precision.
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .. import MODEL_VERSION
from ..config import DATA_DIR, PefConfig


ELECTION_DATES = {
    1972: "1972-11-07",
    1976: "1976-11-02",
    1980: "1980-11-04",
    1984: "1984-11-06",
    1988: "1988-11-08",
    1992: "1992-11-03",
    1996: "1996-11-05",
    2000: "2000-11-07",
    2004: "2004-11-02",
    2008: "2008-11-04",
    2012: "2012-11-06",
    2016: "2016-11-08",
    2020: "2020-11-03",
    2024: "2024-11-05",
    2028: "2028-11-07",
}


def _parse(value: str) -> date:
    return date.fromisoformat(value[:10])


def days_before_election(announced: str, cycle: int) -> int:
    return (_parse(ELECTION_DATES[cycle]) - _parse(announced)).days


@dataclass
class BaselineFit:
    mean_days_before: float
    std_days_before: float
    n: int
    early_share_before_midterm_year_end: float
    by_party_mean: dict[str, float]
    source_note: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "meanDaysBeforeElection": self.mean_days_before,
            "stdDaysBeforeElection": self.std_days_before,
            "n": self.n,
            "earlyShare": self.early_share_before_midterm_year_end,
            "byPartyMean": self.by_party_mean,
            "sourceNote": self.source_note,
            "modelVersion": MODEL_VERSION,
        }


def load_announcements(path: Path | None = None) -> list[dict]:
    path = path or DATA_DIR / "historical" / "announcements-verified.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    return list(payload.get("announcements") or [])


def fit_baseline(announcements: list[dict] | None = None) -> BaselineFit:
    rows = announcements if announcements is not None else load_announcements()
    days = []
    by_party: dict[str, list[float]] = {}
    early = 0
    for row in rows:
        cycle = int(row["cycle"])
        if cycle not in ELECTION_DATES:
            continue
        dbe = days_before_election(row["announced"], cycle)
        days.append(dbe)
        by_party.setdefault(row.get("party") or "O", []).append(dbe)
        # Midterm year is election_year - 2.
        midterm_year = cycle - 2
        if _parse(row["announced"]).year <= midterm_year:
            early += 1
    arr = np.asarray(days, dtype=float)
    # Smart Politics reports mean ≈ 523 across the fuller corpus; blend
    # sample mean with that published summary when the local subset is thin.
    published_mean = 523.0
    n = len(arr)
    sample_mean = float(arr.mean()) if n else published_mean
    # Empirical-Bayes shrink toward published corpus mean.
    shrink = n / (n + 40)
    mean = shrink * sample_mean + (1 - shrink) * published_mean
    std = float(arr.std(ddof=1)) if n > 1 else 180.0
    return BaselineFit(
        mean_days_before=mean,
        std_days_before=max(60.0, std),
        n=n,
        early_share_before_midterm_year_end=early / n if n else 0.06,
        by_party_mean={k: float(np.mean(v)) for k, v in by_party.items()},
        source_note=(
            "Fitted from verified PEF subset with shrinkage toward Smart Politics "
            "1972–2024 published mean of 523 days before Election Day."
        ),
    )


def logistic(x: np.ndarray | float) -> np.ndarray | float:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -20, 20)))


def baseline_daily_hazard(
    days_before: np.ndarray,
    fit: BaselineFit,
) -> np.ndarray:
    """Smooth historical timing kernel as a daily hazard proxy.

    Uses a logistic bump around the historical mean days-before-election,
    normalized so the integrated hazard over a long horizon is moderate.
    """
    z = (days_before - fit.mean_days_before) / fit.std_days_before
    # Higher hazard near historical mean announcement timing.
    density = np.exp(-0.5 * z**2) / (fit.std_days_before * math.sqrt(2 * math.pi))
    # Convert density-like shape into a small daily hazard scale.
    return np.clip(density * 2.5, 1e-6, 0.08)


def candidate_participation_prob(candidate: dict, fit: BaselineFit) -> float:
    """Prior probability the candidate eventually mounts a qualifying bid.

    Historically estimated priors by office class; evidence features adjust
    log-odds. Sparse information → closer to class prior, not zero.
    """
    office = (candidate.get("office") or "").lower()
    status = candidate.get("status") or "monitoring"
    if status in {"officially_announced"}:
        return 1.0
    if status in {"explicitly_declined", "ineligible", "inactive"}:
        return 0.02

    if re.search(r"\bvice president\b", office):
        prior = 0.45
    elif re.search(r"\bformer president\b|\bpresident\b", office) and "presidential" not in office:
        prior = 0.55
    elif "governor" in office:
        prior = 0.28
    elif "senator" in office:
        prior = 0.22
    elif "representative" in office or "house" in office:
        prior = 0.12
    elif "mayor" in office or "secretary" in office or "cabinet" in office:
        prior = 0.10
    elif "presidential" in office or "prior presidential" in office:
        prior = 0.18
    else:
        prior = 0.08

    logit = math.log(prior / (1 - prior))
    features = candidate.get("features") or {}
    logit += 0.55 * float(features.get("interest_signal", 0))
    logit += 0.70 * float(features.get("staff_signal", 0))
    logit += 0.40 * float(features.get("polling_signal", 0))
    logit += 0.80 * float(features.get("exploratory_signal", 0))
    logit -= 1.40 * float(features.get("decline_signal", 0))
    # Coverage affects uncertainty elsewhere; mild pull toward prior when sparse.
    coverage = float(features.get("coverage_score", 0.35))
    logit = coverage * logit + (1 - coverage) * math.log(prior / (1 - prior))
    return float(logistic(logit))


def candidate_daily_hazard(
    days_before: float,
    candidate: dict,
    fit: BaselineFit,
    participation: float,
) -> float:
    """Conditional hazard of announcing today given not yet announced."""
    base = float(baseline_daily_hazard(np.asarray([days_before]), fit)[0])
    features = candidate.get("features") or {}
    # Dynamic multipliers — capped to avoid explosive hazards.
    urgency = 1.0
    urgency += 0.35 * float(features.get("interest_signal", 0))
    urgency += 0.55 * float(features.get("staff_signal", 0))
    urgency += 0.45 * float(features.get("deadline_proximity", 0))
    urgency += 0.25 * float(features.get("polling_signal", 0))
    urgency *= max(0.05, 1.0 - 0.85 * float(features.get("decline_signal", 0)))
    # Condition on eventual participation without double-counting into an
    # unconditional product incorrectly: scale latent intensity, then logistic.
    intensity = math.log(base / (1 - base + 1e-12)) + math.log(max(urgency, 1e-6))
    intensity += 0.35 * math.log(max(participation, 1e-6) / max(1 - participation, 1e-6))
    return float(np.clip(logistic(intensity), 1e-7, 0.25))


def _conditional_quantile(density: np.ndarray, dates: list[str], q: float) -> str | None:
    """Quantile of the next-announcement date conditional on an announcement in-horizon."""
    mass = float(density.sum())
    if mass <= 1e-12:
        return None
    cdf = np.cumsum(density) / mass
    idx = int(np.searchsorted(cdf, q))
    return dates[min(idx, len(dates) - 1)]


def _expected_announcement_date(density: np.ndarray, dates: list[str]) -> str | None:
    """Probability-weighted mean date conditional on an in-horizon announcement."""
    mass = float(density.sum())
    if mass <= 1e-12 or not dates:
        return None
    weights = density / mass
    ordinals = np.asarray([_parse(d).toordinal() for d in dates], dtype=float)
    mean_ord = float(np.sum(weights * ordinals))
    return date.fromordinal(int(round(mean_ord))).isoformat()


def generate_forecast(
    candidates: list[dict],
    *,
    as_of: str | None = None,
    config: PefConfig | None = None,
    fit: BaselineFit | None = None,
    announcement_sequence: int = 1,
    previous_forecast: dict[str, Any] | None = None,
) -> dict[str, Any]:
    config = config or PefConfig.load()
    fit = fit or fit_baseline()
    as_of_date = _parse(as_of or date.today().isoformat())
    election = _parse(config.election_date)
    horizon = min(config.forecast_horizon_days, max(1, (election - as_of_date).days))
    rng = np.random.default_rng(config.random_seed + announcement_sequence)

    active = [
        c
        for c in candidates
        if c.get("status") not in {"officially_announced", "ineligible", "inactive"}
    ]
    # Emerging / unknown residual share.
    emerging_participation = 0.12
    emerging = {
        "id": "emerging-unknown",
        "name": "Emerging / untracked candidate",
        "party": "O",
        "status": "monitoring",
        "features": {"coverage_score": 0.2, "interest_signal": 0.0},
    }

    pool = active + [emerging]
    participation = {
        c["id"]: (
            emerging_participation if c["id"] == "emerging-unknown" else candidate_participation_prob(c, fit)
        )
        for c in pool
    }

    days = np.arange(horizon, dtype=int)
    dates = [(as_of_date + timedelta(days=int(i) + 1)).isoformat() for i in days]
    days_before = np.asarray([(election - _parse(d)).days for d in dates], dtype=float)

    # Cycle-level next-announcement hazard from the historical timing baseline.
    # Candidate features redistribute that hazard; they must not multiply it by
    # pool size under naive independence (which produced absurd near-term mass).
    base_H = np.clip(baseline_daily_hazard(days_before, fit), 1e-6, 0.05)
    # After at least one qualifying announcement in the cycle, historical gaps
    # between successive announcements are often weeks/months — lift the floor.
    prior_count = max(0, int(announcement_sequence) - 1)
    if prior_count > 0:
        cluster = 1.0 + 0.55 * min(prior_count, 5)
        base_H = np.clip(base_H * cluster + 0.0015 * min(prior_count, 3), 1e-6, 0.06)
    intensities = np.zeros((len(pool), horizon), dtype=float)
    for i, candidate in enumerate(pool):
        part = participation[candidate["id"]]
        features = candidate.get("features") or {}
        urgency = 1.0
        urgency += 0.35 * float(features.get("interest_signal", 0))
        urgency += 0.55 * float(features.get("staff_signal", 0))
        urgency += 0.45 * float(features.get("deadline_proximity", 0))
        urgency += 0.25 * float(features.get("polling_signal", 0))
        urgency *= max(0.05, 1.0 - 0.85 * float(features.get("decline_signal", 0)))
        intensities[i, :] = max(1e-6, part) * max(1e-6, urgency)

    intensity_sum = intensities.sum(axis=0)
    intensity_sum = np.where(intensity_sum <= 0, 1.0, intensity_sum)
    # Mild cycle boost from average readiness, capped.
    mean_urgency = float(np.mean(intensity_sum / max(len(pool), 1)))
    cycle_boost = float(np.clip(0.85 + 0.15 * mean_urgency, 0.7, 1.35))
    H = np.clip(base_H * cycle_boost, 1e-6, 0.08)
    # Allocate so product_i (1 - h_i) = 1 - H(t)
    shares = intensities / intensity_sum
    hazards = 1.0 - np.power(1.0 - H, shares)
    # Next-announcement density under conditional independence
    S = np.ones(horizon + 1, dtype=float)
    for t in range(1, horizon + 1):
        S[t] = S[t - 1] * (1.0 - H[t - 1])
    next_density = S[:-1] * H
    # Residual mass: no announcement in horizon
    no_announce = float(S[-1])
    density_sum = float(next_density.sum())
    if density_sum + no_announce <= 0:
        next_density[:] = 0
        no_announce = 1.0
    else:
        # Keep density as actual probability mass; do not renormalize away no-announce.
        pass

    # Monte Carlo for candidate-of-next and interval estimates
    sims = int(config.simulation_count)
    first_day = np.full(sims, -1, dtype=int)
    first_candidate = np.full(sims, -1, dtype=int)
    for t in range(horizon):
        # Who announces among those not yet having an earlier announcement
        open_mask = first_day < 0
        if not np.any(open_mask):
            break
        # Draw candidate-level Bernoulli conditionally.
        draws = rng.random((sims, len(pool))) < hazards[:, t]
        any_announce = draws.any(axis=1) & open_mask
        if not np.any(any_announce):
            continue
        # Pick uniformly among announcing candidates that day for identity.
        for s in np.flatnonzero(any_announce):
            announcers = np.flatnonzero(draws[s])
            first_day[s] = t
            first_candidate[s] = int(rng.choice(announcers))

    announced_sims = first_day >= 0
    mc_no = 1.0 - float(announced_sims.mean())

    # Prefer analytical next_density for calendar distributions; MC for identity.
    daily = [
        {"date": dates[t], "pOnDate": float(next_density[t]), "pAtLeastOne": float(H[t])}
        for t in range(horizon)
    ]
    cumulative = []
    running = 0.0
    for t in range(horizon):
        running += float(next_density[t])
        cumulative.append({"date": dates[t], "pByDate": running})

    def horizon_prob(days_ahead: int) -> float:
        return float(next_density[: min(days_ahead, horizon)].sum())

    # Unconditional quantiles: only defined when enough next-announcement mass accumulates.
    cdf = np.cumsum(next_density)

    def unconditional_quantile(q: float) -> str | None:
        if float(cdf[-1]) < q - 1e-12:
            return None
        idx = int(np.searchsorted(cdf, q))
        return dates[min(idx, horizon - 1)]

    median = unconditional_quantile(0.5)
    unconditional_intervals = {
        "kind": "unconditional",
        "note": (
            "Quantiles of the next-announcement date including the possibility that "
            "nobody announces in the modeled horizon. Upper bounds are null when "
            "cumulative next-announcement probability never reaches that level."
        ),
        "p50": [unconditional_quantile(0.25), unconditional_quantile(0.75)],
        "p80": [unconditional_quantile(0.10), unconditional_quantile(0.90)],
        "p95": [unconditional_quantile(0.025), unconditional_quantile(0.975)],
    }
    conditional_intervals = {
        "kind": "conditional_on_announcement_in_horizon",
        "note": (
            "Quantiles of the next-announcement date conditional on at least one "
            "qualifying announcement occurring within the modeled horizon."
        ),
        "p50": [
            _conditional_quantile(next_density, dates, 0.25),
            _conditional_quantile(next_density, dates, 0.75),
        ],
        "p80": [
            _conditional_quantile(next_density, dates, 0.10),
            _conditional_quantile(next_density, dates, 0.90),
        ],
        "p95": [
            _conditional_quantile(next_density, dates, 0.025),
            _conditional_quantile(next_density, dates, 0.975),
        ],
    }

    # Weekly / monthly aggregates
    weekly: dict[str, float] = {}
    monthly: dict[str, float] = {}
    for t, density in enumerate(next_density):
        d = _parse(dates[t])
        week = d - timedelta(days=d.weekday())
        weekly[week.isoformat()] = weekly.get(week.isoformat(), 0.0) + float(density)
        month = f"{d.year:04d}-{d.month:02d}"
        monthly[month] = monthly.get(month, 0.0) + float(density)

    most_probable_date = dates[int(np.argmax(next_density))] if horizon else None
    most_probable_week = max(weekly, key=weekly.get) if weekly else None
    most_probable_month = max(monthly, key=monthly.get) if monthly else None
    expected_date = _expected_announcement_date(next_density, dates)

    prev_by_id = {
        row["id"]: row
        for row in (previous_forecast or {}).get("candidates") or []
        if isinstance(row, dict) and row.get("id")
    }

    candidate_next = []
    for i, candidate in enumerate(pool):
        share = float(((first_candidate == i) & announced_sims).mean()) if sims else 0.0
        # Analytical approx: accumulate hazard attribution
        attrib = hazards[i] * np.prod(1.0 - np.delete(hazards, i, axis=0), axis=0) if len(pool) > 1 else hazards[i]
        attrib = attrib * S[:-1]
        p_next_analytical = float(attrib.sum())
        blended = 0.5 * share + 0.5 * p_next_analytical
        prev = prev_by_id.get(candidate["id"])
        prev_p = None if not prev else prev.get("pNext")
        candidate_next.append(
            {
                "id": candidate["id"],
                "name": candidate.get("name"),
                "party": candidate.get("party"),
                "office": candidate.get("office"),
                "status": candidate.get("status"),
                "pNext": blended,
                "pWithin30": float((attrib[: min(30, horizon)]).sum()) if horizon else 0.0,
                "pWithin60": float((attrib[: min(60, horizon)]).sum()) if horizon else 0.0,
                "pWithin90": float((attrib[: min(90, horizon)]).sum()) if horizon else 0.0,
                "pEventuallyRuns": participation[candidate["id"]],
                "initialization": candidate.get("initialization") or "prior",
                "features": candidate.get("features") or {},
                "_prevPNext": float(prev_p) if isinstance(prev_p, (int, float)) else None,
            }
        )
    # Renormalize next probs so candidate pNext sums to announcement mass in horizon.
    total_next = sum(c["pNext"] for c in candidate_next) or 1.0
    announce_mass = float(cdf[-1]) if horizon else 0.0
    for row in candidate_next:
        pre = float(row["pNext"])
        row["pNext"] = announce_mass * (pre / total_next)
        scale = (row["pNext"] / pre) if pre > 0 else 0.0
        row["pWithin30"] = float(row["pWithin30"]) * scale
        row["pWithin60"] = float(row["pWithin60"]) * scale
        row["pWithin90"] = float(row["pWithin90"]) * scale
        prev_p = row.pop("_prevPNext", None)
        row["deltaPNext"] = None if prev_p is None else float(row["pNext"] - prev_p)

    party_next = {"D": 0.0, "R": 0.0, "O": 0.0}
    for row in candidate_next:
        party = row["party"] if row["party"] in party_next else "O"
        party_next[party] += row["pNext"]

    sorted_candidates = sorted(candidate_next, key=lambda r: -r["pNext"])
    emerging_row = next((c for c in sorted_candidates if c["id"] == "emerging-unknown"), None)
    named = [c for c in sorted_candidates if c["id"] != "emerging-unknown"]
    display_n = 12
    displayed = named[:display_n]
    other_tracked = named[display_n:]
    other_mass = float(sum(c["pNext"] for c in other_tracked))
    emerging_mass = float(emerging_row["pNext"]) if emerging_row else 0.0

    limited = announce_mass < 0.5
    feature_nonzero = any(
        any(
            float((c.get("features") or {}).get(k, 0) or 0) > 0
            for k in ("staff_signal", "exploratory_signal", "decline_signal", "deadline_proximity", "interest_signal")
        )
        for c in active
    )
    if limited or fit.n < 30:
        status = "limited_data_baseline"
        status_note = (
            "Median and unconditional intervals undefined until cumulative next-announcement "
            "probability reaches 50% within the modeled horizon."
            if median is None
            else "Limited-data forecast: timing baseline dominates."
        )
    elif not feature_nonzero:
        status = "historical_baseline_with_priors"
        status_note = (
            "Timing baseline is historically fitted; candidate feature coefficients are "
            "fixed priors. Dynamic news features are sparse or zero in this run."
        )
    else:
        status = "model_forecast"
        status_note = (
            "Discrete-time hazard forecast: historically fitted timing baseline plus "
            "candidate features. Feature logistic coefficients remain fixed priors, not MLE fits."
        )

    return {
        "schemaVersion": "pef-data-v1",
        "modelVersion": MODEL_VERSION,
        "electionCycle": config.election_cycle,
        "announcementSequence": announcement_sequence,
        "asOf": as_of_date.isoformat(),
        "generatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "status": status,
        "statusNote": status_note,
        "baseline": fit.to_dict(),
        "horizons": {
            "h24": horizon_prob(1),
            "h7": horizon_prob(7),
            "h14": horizon_prob(14),
            "h30": horizon_prob(30),
            "h60": horizon_prob(60),
            "h90": horizon_prob(90),
        },
        "monthly": [{"month": k, "p": v} for k, v in sorted(monthly.items())],
        "weekly": [{"weekStart": k, "p": v} for k, v in sorted(weekly.items())],
        "mostProbableDate": most_probable_date,
        "mostProbableWeek": most_probable_week,
        "mostProbableMonth": most_probable_month,
        "expectedAnnouncementDate": expected_date,
        "medianDate": median,
        "predictionIntervals": unconditional_intervals,
        "conditionalPredictionIntervals": conditional_intervals,
        "pNoAnnouncementInHorizon": float(no_announce),
        "pAnnouncementInHorizon": announce_mass,
        "probabilityAccounting": {
            "displayedCandidates": float(sum(c["pNext"] for c in displayed)),
            "otherTrackedCandidates": other_mass,
            "emergingUnknown": emerging_mass,
            "noAnnouncementInHorizon": float(no_announce),
            "sum": float(
                sum(c["pNext"] for c in displayed) + other_mass + emerging_mass + float(no_announce)
            ),
            "displayedCount": len(displayed),
            "otherTrackedCount": len(other_tracked),
            "otherTrackedIds": [c["id"] for c in other_tracked],
        },
        "monteCarlo": {
            "simulations": sims,
            "seed": config.random_seed + announcement_sequence,
            "pNoAnnouncement": mc_no,
        },
        "partyNext": party_next,
        "candidates": sorted_candidates,
        "daily": daily[:366],  # publish first year densely; full available in ledger
        "cumulative": cumulative[:366],
        "definitions": {
            "pOnDate": "Probability the next qualifying announcement occurs on that date.",
            "pByDate": "Probability the next qualifying announcement occurs on or before that date.",
            "pNext": "Probability this candidate produces the next qualifying announcement (unconditional on someone announcing).",
            "pEventuallyRuns": "Probability this candidate eventually mounts a qualifying 2028 candidacy.",
            "medianDate": "First date where cumulative next-announcement probability reaches 50%. Not the modal date.",
            "mostProbableDate": "Single date with the highest unconditional next-announcement probability.",
            "expectedAnnouncementDate": "Probability-weighted mean date conditional on an in-horizon announcement.",
        },
        "methodologyFlags": {
            "timingBaselineFitted": True,
            "featureCoefficientsFitted": False,
            "officePriorsFitted": False,
            "dynamicFeaturesActive": feature_nonzero,
        },
    }
