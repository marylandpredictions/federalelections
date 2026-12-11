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
from .. import config as pef_config
from ..config import PefConfig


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


def office_class(office: str | None) -> str:
    text = (office or "").lower()
    if re.search(r"\bvice president\b", text):
        return "vice_president"
    if re.search(r"\bformer president\b", text) or (
        re.search(r"\bpresident\b", text) and "presidential" not in text
    ):
        return "president"
    if "governor" in text:
        return "governor"
    if "senator" in text:
        return "senator"
    if "representative" in text or "house" in text:
        return "representative"
    if "mayor" in text or "secretary" in text or "cabinet" in text or "ambassador" in text:
        return "executive_other"
    if "presidential" in text or "prior presidential" in text:
        return "prior_presidential"
    return "other"


DEFAULT_OFFICE_PRIORS = {
    "vice_president": 0.45,
    "president": 0.55,
    "governor": 0.28,
    "senator": 0.22,
    "representative": 0.12,
    "executive_other": 0.10,
    "prior_presidential": 0.18,
    "other": 0.08,
}


@dataclass
class OfficePriorFit:
    priors: dict[str, float]
    counts: dict[str, dict[str, int]]
    n_pool: int
    n_announced: int
    fitted: bool
    source_note: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "priors": self.priors,
            "counts": self.counts,
            "nPool": self.n_pool,
            "nAnnounced": self.n_announced,
            "fitted": self.fitted,
            "sourceNote": self.source_note,
        }


@dataclass
class NextAnnouncementBaseline:
    """Empirical next-announcement waiting process (not individual announcement density)."""

    mean_gap_days: float
    std_gap_days: float
    mean_first_dbe: float
    n_gaps: int
    n_first: int
    source_note: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "meanGapDays": self.mean_gap_days,
            "stdGapDays": self.std_gap_days,
            "meanFirstDaysBeforeElection": self.mean_first_dbe,
            "nGaps": self.n_gaps,
            "nFirst": self.n_first,
            "sourceNote": self.source_note,
        }


@dataclass
class BaselineFit:
    mean_days_before: float
    std_days_before: float
    n: int
    early_share_before_midterm_year_end: float
    by_party_mean: dict[str, float]
    source_note: str
    office_priors: OfficePriorFit | None = None
    next_announcement: NextAnnouncementBaseline | None = None

    def to_dict(self) -> dict[str, Any]:
        payload = {
            "meanDaysBeforeElection": self.mean_days_before,
            "stdDaysBeforeElection": self.std_days_before,
            "n": self.n,
            "earlyShare": self.early_share_before_midterm_year_end,
            "byPartyMean": self.by_party_mean,
            "sourceNote": self.source_note,
            "modelVersion": MODEL_VERSION,
            "officePriorsFitted": bool(self.office_priors and self.office_priors.fitted),
            "nextAnnouncementBaselineFitted": bool(self.next_announcement and self.next_announcement.n_gaps > 0),
        }
        if self.office_priors:
            payload["officePriors"] = self.office_priors.to_dict()
        if self.next_announcement:
            payload["nextAnnouncementBaseline"] = self.next_announcement.to_dict()
        return payload


def load_announcements(path: Path | None = None) -> list[dict]:
    path = path or pef_config.DATA_DIR / "historical" / "announcements-verified.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    return list(payload.get("announcements") or [])


def fit_office_priors(
    announcements: list[dict] | None = None,
    *,
    pools_path: Path | None = None,
    exclude_cycles: set[int] | None = None,
) -> OfficePriorFit:
    """Estimate eventual-run priors by office class from prospective pools.

    Uses Laplace-smoothed rates: announced / pool members per office class.
    Cycles without reconstructed pools contribute only announced names (weaker).
    """
    rows = announcements if announcements is not None else load_announcements()
    excluded = exclude_cycles or set()
    pools_path = pools_path or pef_config.DATA_DIR / "historical" / "prospective-pools.json"
    pools: dict[str, Any] = {}
    if pools_path.exists():
        pools = json.loads(pools_path.read_text(encoding="utf-8")).get("pools") or {}

    counts: dict[str, dict[str, int]] = {
        cls: {"announced": 0, "pool": 0} for cls in DEFAULT_OFFICE_PRIORS
    }
    for cycle_key, payload in pools.items():
        try:
            cycle = int(cycle_key)
        except ValueError:
            continue
        if cycle in excluded:
            continue
        for cand in payload.get("candidates") or []:
            cls = office_class(cand.get("office"))
            counts.setdefault(cls, {"announced": 0, "pool": 0})
            counts[cls]["pool"] += 1
            if cand.get("eventuallyAnnounced") or cand.get("actualAnnouncementDate"):
                counts[cls]["announced"] += 1

    # Supplement with announcement corpus offices when pool coverage is thin.
    for row in rows:
        cycle = int(row.get("cycle") or 0)
        if cycle in excluded:
            continue
        cls = office_class(row.get("office"))
        counts.setdefault(cls, {"announced": 0, "pool": 0})
        if counts[cls]["pool"] == 0:
            # No pool for this class yet — count announcers only with weak denominator.
            counts[cls]["announced"] += 1
            counts[cls]["pool"] += 1

    priors = dict(DEFAULT_OFFICE_PRIORS)
    fitted_any = False
    n_pool = sum(int(c["pool"]) for c in counts.values())
    n_ann = sum(int(c["announced"]) for c in counts.values())
    # Many reconstructed pools are still announcer-heavy. If the overall announce
    # rate exceeds 70%, treat empirical rates as upper-biased and shrink hard
    # toward defaults rather than publishing near-certain participation priors.
    announcer_heavy = n_pool > 0 and (n_ann / n_pool) > 0.70
    for cls, c in counts.items():
        pool_n = int(c["pool"])
        ann_n = int(c["announced"])
        if pool_n < 8:
            continue
        default = DEFAULT_OFFICE_PRIORS.get(cls, 0.08)
        alpha = 8.0 if announcer_heavy else 2.0
        rate = (ann_n + alpha * default) / (pool_n + alpha)
        if announcer_heavy:
            # Keep a small empirical nudge only; do not trust near-1 rates.
            rate = 0.15 * rate + 0.85 * default
        priors[cls] = float(np.clip(rate, 0.02, 0.65))
        fitted_any = True
    return OfficePriorFit(
        priors=priors,
        counts=counts,
        n_pool=n_pool,
        n_announced=n_ann,
        fitted=fitted_any and not announcer_heavy,
        source_note=(
            "Office-class priors remain largely default because reconstructed "
            "prospective pools are announcer-heavy (announce rate > 70%). Empirical "
            "rates are recorded but heavily shrunk toward defaults until non-runner "
            "coverage improves."
            if announcer_heavy
            else (
                "Office-class eventual-run priors fitted from historical prospective pools "
                "with Laplace smoothing where n_pool >= 8; defaults retained for sparse classes."
                if fitted_any
                else "Insufficient pool coverage; default office priors retained (experimental)."
            )
        ),
    )


def fit_next_announcement_baseline(
    announcements: list[dict] | None = None,
    *,
    exclude_cycles: set[int] | None = None,
) -> NextAnnouncementBaseline:
    """Fit gaps between successive qualifying announcements and first-in-cycle timing."""
    rows = announcements if announcements is not None else load_announcements()
    excluded = exclude_cycles or set()
    by_cycle: dict[int, list[date]] = {}
    for row in rows:
        cycle = int(row["cycle"])
        if cycle not in ELECTION_DATES or cycle in excluded:
            continue
        by_cycle.setdefault(cycle, []).append(_parse(row["announced"]))
    gaps: list[float] = []
    first_dbe: list[float] = []
    for cycle, dates in by_cycle.items():
        ordered = sorted(dates)
        election = _parse(ELECTION_DATES[cycle])
        if ordered:
            first_dbe.append(float((election - ordered[0]).days))
        for prev, nxt in zip(ordered, ordered[1:]):
            gaps.append(float((nxt - prev).days))
    gap_arr = np.asarray(gaps, dtype=float)
    first_arr = np.asarray(first_dbe, dtype=float)
    return NextAnnouncementBaseline(
        mean_gap_days=float(gap_arr.mean()) if len(gap_arr) else 45.0,
        std_gap_days=float(gap_arr.std(ddof=1)) if len(gap_arr) > 1 else 40.0,
        mean_first_dbe=float(first_arr.mean()) if len(first_arr) else 600.0,
        n_gaps=len(gap_arr),
        n_first=len(first_arr),
        source_note=(
            f"Empirical next-announcement gaps from {len(by_cycle)} cycles "
            f"({len(gap_arr)} successive gaps)."
        ),
    )


def fit_baseline(
    announcements: list[dict] | None = None,
    *,
    exclude_cycles: set[int] | None = None,
    use_published_mean_prior: bool = True,
) -> BaselineFit:
    """Fit timing baseline, optionally excluding evaluation cycles (leakage control).

    When ``use_published_mean_prior`` is False, do not shrink toward the Smart
    Politics published mean (which mixes all cycles including held-out ones).
    """
    rows = announcements if announcements is not None else load_announcements()
    excluded = exclude_cycles or set()
    days = []
    by_party: dict[str, list[float]] = {}
    early = 0
    for row in rows:
        cycle = int(row["cycle"])
        if cycle not in ELECTION_DATES or cycle in excluded:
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
    if use_published_mean_prior and n:
        # Empirical-Bayes shrink toward published corpus mean.
        shrink = n / (n + 40)
        mean = shrink * sample_mean + (1 - shrink) * published_mean
        prior_note = "with shrinkage toward Smart Politics published mean of 523 days"
    else:
        mean = sample_mean if n else published_mean
        prior_note = "without published-mean prior (leave-one-cycle evaluation)"
    std = float(arr.std(ddof=1)) if n > 1 else 180.0
    excluded_note = f" Excluded cycles: {sorted(excluded)}." if excluded else ""
    office = fit_office_priors(rows, exclude_cycles=excluded)
    next_base = fit_next_announcement_baseline(rows, exclude_cycles=excluded)
    return BaselineFit(
        mean_days_before=mean,
        std_days_before=max(60.0, std),
        n=n,
        early_share_before_midterm_year_end=early / n if n else 0.06,
        by_party_mean={k: float(np.mean(v)) for k, v in by_party.items()},
        source_note=(
            f"Fitted from verified PEF subset {prior_note}.{excluded_note}"
        ),
        office_priors=office,
        next_announcement=next_base,
    )


def config_for_cycle(cycle: int, *, simulation_count: int | None = None) -> PefConfig:
    """Build a PefConfig pinned to a historical (or current) election cycle."""
    if cycle not in ELECTION_DATES:
        raise ValueError(f"Unknown election cycle: {cycle}")
    cfg = PefConfig.load()
    cfg.election_cycle = int(cycle)
    cfg.election_date = ELECTION_DATES[cycle]
    if simulation_count is not None:
        cfg.simulation_count = int(simulation_count)
    # Horizon: from as_of will still be capped by days to election inside generate_forecast.
    return cfg


def logistic(x: np.ndarray | float) -> np.ndarray | float:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -20, 20)))


def baseline_daily_hazard(
    days_before: np.ndarray,
    fit: BaselineFit,
    *,
    announcement_sequence: int = 1,
) -> np.ndarray:
    """Cycle-level next-announcement daily hazard proxy.

    Sequence 1 uses the individual-announcement timing kernel centered on the
    historical mean days-before-election (and first-announcement DBE when available).
    Later sequences blend in the empirical successive-gap waiting process.
    """
    center = fit.mean_days_before
    width = fit.std_days_before
    next_base = fit.next_announcement
    if next_base and next_base.n_first >= 3 and announcement_sequence <= 1:
        # Prefer first-in-cycle timing for the opening announcement forecast.
        center = 0.65 * next_base.mean_first_dbe + 0.35 * fit.mean_days_before
        width = max(width, 120.0)
    z = (days_before - center) / max(width, 1.0)
    density = np.exp(-0.5 * z**2) / (max(width, 1.0) * math.sqrt(2 * math.pi))
    hazard = density * 2.5
    if next_base and next_base.n_gaps >= 5 and announcement_sequence > 1:
        # After prior announcements, elevate hazard with a gap-scale floor.
        mean_gap = max(7.0, next_base.mean_gap_days)
        gap_hazard = 1.0 / mean_gap
        hazard = 0.55 * hazard + 0.45 * gap_hazard
    return np.clip(hazard, 1e-6, 0.08)


def candidate_participation_prob(candidate: dict, fit: BaselineFit) -> float:
    """Mixture-cure participation probability π_i (eventual qualifying bid).

    Office-class priors are historically fitted when pool coverage allows.
    Feature logistic coefficients remain documented fixed priors until ablation
    supports fitted replacements. π_i enters the next-announcement model as a
    mixture weight on conditional timing intensity — not as a second independent
    multiplication of already-normalized next-announcement mass.
    """
    status = candidate.get("status") or "monitoring"
    if status in {"officially_announced"}:
        return 1.0
    if status in {"explicitly_declined", "ineligible", "inactive"}:
        return 0.02

    cls = office_class(candidate.get("office"))
    priors = (fit.office_priors.priors if fit.office_priors else DEFAULT_OFFICE_PRIORS)
    prior = float(priors.get(cls, DEFAULT_OFFICE_PRIORS["other"]))

    logit = math.log(prior / (1 - prior))
    features = candidate.get("features") or {}
    # Fixed-prior feature adjustments (experimental until historically fitted).
    logit += 0.55 * float(features.get("interest_signal", 0))
    logit += 0.70 * float(features.get("staff_signal", 0))
    logit += 0.40 * float(features.get("polling_signal", 0))
    logit += 0.80 * float(features.get("exploratory_signal", 0))
    logit -= 1.40 * float(features.get("decline_signal", 0))
    coverage = float(features.get("coverage_score", 0.35))
    logit = coverage * logit + (1 - coverage) * math.log(prior / (1 - prior))
    return float(logistic(logit))


def _deadline_window_multiplier(features: dict, forecast_date: date) -> float:
    """Time-varying boost near a stated decision window; decays outside it."""
    raw = features.get("decision_window_date") or features.get("decisionWindowDate")
    proximity = float(features.get("deadline_proximity", 0) or 0)
    if not raw:
        # Without a dated window, deadline_proximity is a mild constant readiness
        # signal — not a manufactured spike.
        return 1.0 + 0.20 * proximity
    try:
        target = _parse(str(raw))
    except ValueError:
        return 1.0 + 0.20 * proximity
    delta = (target - forecast_date).days
    # Smooth bump in the 45 days before the stated window; small after miss.
    if -7 <= delta <= 45:
        # Peak at the window date.
        bump = math.exp(-0.5 * ((delta - 0) / 18.0) ** 2)
        return 1.0 + 0.85 * proximity * bump
    if delta < -7:
        return 1.0 + 0.05 * proximity
    return 1.0 + 0.10 * proximity


def candidate_daily_hazard(
    days_before: float,
    candidate: dict,
    fit: BaselineFit,
    participation: float,
    *,
    forecast_date: date | None = None,
) -> float:
    """Conditional daily hazard contribution given not yet announced.

    Uses mixture weight π_i on conditional readiness. Does not claim that
    integrating these hazards recovers π_i; eventual participation is a
    separate cure probability.
    """
    base = float(baseline_daily_hazard(np.asarray([days_before]), fit)[0])
    features = candidate.get("features") or {}
    urgency = 1.0
    urgency += 0.35 * float(features.get("interest_signal", 0))
    urgency += 0.55 * float(features.get("staff_signal", 0))
    urgency += 0.25 * float(features.get("polling_signal", 0))
    urgency += 0.35 * float(features.get("exploratory_signal", 0))
    if forecast_date is not None:
        urgency *= _deadline_window_multiplier(features, forecast_date)
    else:
        urgency += 0.20 * float(features.get("deadline_proximity", 0))
    urgency *= max(0.05, 1.0 - 0.85 * float(features.get("decline_signal", 0)))
    # Mixture-cure style intensity: π scales conditional timing urgency.
    intensity = math.log(base / (1 - base + 1e-12)) + math.log(max(urgency, 1e-6))
    intensity += math.log(max(participation, 1e-6))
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


def public_as_of_date(tz_name: str = "America/New_York") -> date:
    """Forecast effective date in the configured public timezone (not raw UTC date)."""
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo(tz_name)).date()
    except Exception:
        # Windows without tzdata / fallback: approximate via UTC-5 (EST) floor.
        return (datetime.now(timezone.utc) - timedelta(hours=5)).date()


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
    tz_name = getattr(config, "public_timezone", None) or getattr(config, "timezone_public", None) or "America/New_York"
    as_of_date = _parse(as_of) if as_of else public_as_of_date(tz_name)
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

    # Cycle-level next-announcement hazard from the historical timing / gap baseline.
    # Candidate features redistribute that hazard; they must not multiply it by
    # pool size under naive independence (which produced absurd near-term mass).
    base_H = np.clip(
        baseline_daily_hazard(days_before, fit, announcement_sequence=announcement_sequence),
        1e-6,
        0.05,
    )
    prior_count = max(0, int(announcement_sequence) - 1)
    if prior_count > 0:
        cluster = 1.0 + 0.35 * min(prior_count, 5)
        base_H = np.clip(base_H * cluster + 0.0010 * min(prior_count, 3), 1e-6, 0.06)

    # Time-varying candidate intensities (deadline windows shift over the horizon).
    intensities = np.zeros((len(pool), horizon), dtype=float)
    for i, candidate in enumerate(pool):
        part = participation[candidate["id"]]
        features = candidate.get("features") or {}
        for t in range(horizon):
            fdate = _parse(dates[t])
            urgency = 1.0
            urgency += 0.35 * float(features.get("interest_signal", 0))
            urgency += 0.55 * float(features.get("staff_signal", 0))
            urgency += 0.25 * float(features.get("polling_signal", 0))
            urgency += 0.35 * float(features.get("exploratory_signal", 0))
            urgency *= _deadline_window_multiplier(features, fdate)
            urgency *= max(0.05, 1.0 - 0.85 * float(features.get("decline_signal", 0)))
            # Mixture weight π_i on conditional readiness.
            intensities[i, t] = max(1e-6, part) * max(1e-6, urgency)

    intensity_sum = intensities.sum(axis=0)
    intensity_sum = np.where(intensity_sum <= 0, 1.0, intensity_sum)
    mean_urgency = float(np.mean(intensity_sum / max(len(pool), 1)))
    cycle_boost = float(np.clip(0.85 + 0.15 * mean_urgency, 0.7, 1.35))
    H = np.clip(base_H * cycle_boost, 1e-6, 0.08)
    # Unified cross-party hazard: allocate so product_i (1 - h_i) = 1 - H(t)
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
    # Seed / prior features must NOT trigger a validated dynamic forecast label.
    verified_feature_signal = False
    for c in active:
        init = (c.get("initialization") or "").lower()
        if init in {"seed", "prior", "seed_list", ""}:
            # Ignore default seed interest/polling placeholders.
            continue
        feats = c.get("features") or {}
        if any(
            float(feats.get(k, 0) or 0) > 0
            for k in ("staff_signal", "exploratory_signal", "decline_signal", "deadline_proximity")
        ):
            verified_feature_signal = True
            break

    feature_coeffs_fitted = bool((fit.to_dict().get("methodologyFlags") or {}).get("featureCoefficientsFitted"))
    # Operational + statistical maturity (internal). Public labels are derived separately.
    if fit.n < 30 or limited:
        maturity = "limited_data_forecast"
        status = "limited_data_baseline"
        public_label = "Preliminary forecast"
        status_note = (
            "We're still gathering information. Median timing is undefined until cumulative "
            "probability reaches 50% within the modeled horizon."
            if median is None
            else "Preliminary forecast: limited historical coverage; timing baseline dominates."
        )
    elif not verified_feature_signal:
        maturity = "historical_baseline"
        status = "historical_baseline_with_priors"
        public_label = "Preliminary forecast"
        status_note = (
            "Timing baseline is historically fitted. Candidate readiness uses priors and seed "
            "assumptions — not newly verified campaign developments."
        )
    elif not feature_coeffs_fitted:
        maturity = "experimental_dynamic_forecast"
        status = "experimental_dynamic_forecast"
        public_label = "Preliminary forecast"
        status_note = (
            "Uses verified candidate signals with historically fitted timing, but feature "
            "coefficients remain fixed priors (not yet statistically fitted)."
        )
    else:
        maturity = "validated_dynamic_forecast"
        status = "validated_dynamic_forecast"
        public_label = "Updated using newly verified political developments"
        status_note = (
            "Discrete-time hazard forecast with fitted timing and validated dynamic features."
        )

    generated_at = datetime.now(timezone.utc).replace(microsecond=0)
    try:
        from zoneinfo import ZoneInfo

        published_local = generated_at.astimezone(ZoneInfo(tz_name)).isoformat()
    except Exception:
        published_local = generated_at.isoformat().replace("+00:00", "Z")

    return {
        "schemaVersion": "pef-data-v1",
        "modelVersion": MODEL_VERSION,
        "electionCycle": config.election_cycle,
        "announcementSequence": announcement_sequence,
        "asOf": as_of_date.isoformat(),
        "asOfTimezone": tz_name,
        "generatedAt": generated_at.isoformat().replace("+00:00", "Z"),
        "publishedAtLocal": published_local,
        "status": status,
        "maturity": maturity,
        "publicLabel": public_label,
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
        "daily": daily,  # full horizon; frontend timeframe controls truncate for display
        "cumulative": cumulative,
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
            "nextAnnouncementBaselineFitted": bool(fit.next_announcement and fit.next_announcement.n_gaps > 0),
            "featureCoefficientsFitted": False,
            "officePriorsFitted": bool(fit.office_priors and fit.office_priors.fitted),
            "participationFramework": "mixture_cure_weights",
            "dynamicFeaturesActive": verified_feature_signal,
            "maturity": maturity,
            "weekdayEffectsInProduction": False,
            "timeVaryingHazards": True,
            "unifiedCrossPartyTarget": True,
        },
        "participationFramework": {
            "type": "mixture_cure_weights",
            "formula": "S_i(t)=(1-π_i)+π_i S_i,run(t); next-announcement intensities use π_i as mixture weights",
            "note": (
                "pEventuallyRuns is the cure probability π_i. It is not recovered by "
                "integrating next-announcement hazards, which are conditioned on the "
                "unified next-announcement process across the risk set."
            ),
        },
    }
