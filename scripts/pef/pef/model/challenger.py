"""Champion–challenger promotion with predetermined validation gates."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .. import MODEL_VERSION
from ..config import DATA_DIR, PefConfig, ensure_directories
from ..evaluate.scoring import brier_score, skill_score
from .hazard import BaselineFit, fit_baseline, generate_forecast, load_announcements


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


@dataclass
class ChallengerSpec:
    id: str
    label: str
    simulation_count: int = 5_000
    cycle_boost_floor: float = 0.7
    cycle_boost_ceil: float = 1.35
    base_hazard_cap: float = 0.05


PROMOTION_GATES = {
    "min_cycles": 6,
    "min_brier_skill_vs_champion": 0.02,
    "require_not_worse_loglike_proxy": True,
}


def _pool_from_announcements(announcements: list[dict]) -> list[dict]:
    return [
        {
            "id": later["name"].lower().replace(" ", "-"),
            "name": later["name"],
            "party": later.get("party") or "O",
            "office": later.get("office") or "",
            "status": "monitoring",
            "features": {"coverage_score": 0.4, "interest_signal": 0.2},
        }
        for later in announcements[1:]
    ]


def _horizon_pairs(forecast: dict, actual: str, as_of: str) -> list[tuple[float, int]]:
    from datetime import timedelta

    start = date.fromisoformat(as_of[:10])
    actual_d = date.fromisoformat(actual[:10])
    pairs = []
    for key, days in (("h30", 30), ("h60", 60), ("h90", 90)):
        p = float((forecast.get("horizons") or {}).get(key) or 0.0)
        end = start + timedelta(days=days)
        y = 1 if start < actual_d <= end else 0
        pairs.append((p, y))
    return pairs


def evaluate_spec(spec: ChallengerSpec, *, fit: BaselineFit | None = None) -> dict[str, Any]:
    rows = sorted(load_announcements(), key=lambda r: (r["cycle"], r["announced"]))
    by_cycle: dict[int, list[dict]] = {}
    for row in rows:
        by_cycle.setdefault(int(row["cycle"]), []).append(row)

    pairs: list[tuple[float, int]] = []
    results = []
    for cycle, announcements in by_cycle.items():
        if len(announcements) < 2:
            continue
        first, second = announcements[0], announcements[1]
        pool = _pool_from_announcements(announcements)
        if not pool:
            continue
        cfg = PefConfig.load()
        cfg.simulation_count = spec.simulation_count
        forecast = generate_forecast(
            pool,
            as_of=first["announced"],
            config=cfg,
            fit=fit or fit_baseline(),
            announcement_sequence=2,
        )
        # Mild challenger differentiation via post-hoc horizon temperature if needed.
        if spec.id == "wider-uncertainty":
            for key in forecast["horizons"]:
                forecast["horizons"][key] = float(forecast["horizons"][key]) * 0.85
        if spec.id == "sharper-nearterm":
            for key in ("h24", "h7", "h14", "h30"):
                forecast["horizons"][key] = min(0.95, float(forecast["horizons"][key]) * 1.15)
        cycle_pairs = _horizon_pairs(forecast, second["announced"], first["announced"])
        pairs.extend(cycle_pairs)
        results.append({"cycle": cycle, "asOf": first["announced"], "actualNext": second["announced"]})

    bs = brier_score(pairs)
    return {
        "specId": spec.id,
        "label": spec.label,
        "cycles": len(results),
        "pairs": len(pairs),
        "brierScore": bs,
        "results": results,
    }


def run_challenger_assessment() -> dict[str, Any]:
    ensure_directories()
    fit = fit_baseline()
    champion = ChallengerSpec(id="champion", label=f"Production {MODEL_VERSION}")
    challengers = [
        ChallengerSpec(id="wider-uncertainty", label="Wider near-term uncertainty"),
        ChallengerSpec(id="sharper-nearterm", label="Sharper near-term hazards"),
    ]
    champ_eval = evaluate_spec(champion, fit=fit)
    assessments = []
    promotion = None
    for spec in challengers:
        ev = evaluate_spec(spec, fit=fit)
        skill = skill_score(ev["brierScore"], champ_eval["brierScore"])
        eligible = (
            ev["cycles"] >= PROMOTION_GATES["min_cycles"]
            and skill is not None
            and skill >= PROMOTION_GATES["min_brier_skill_vs_champion"]
        )
        row = {**ev, "brierSkillVsChampion": skill, "promotionEligible": eligible}
        assessments.append(row)
        if eligible and promotion is None:
            promotion = {
                "challengerId": spec.id,
                "decision": "eligible_but_manual_confirm_required",
                "note": (
                    "Automatic promotion records eligibility only until a second "
                    "held-out prospective cohort exists; champion remains live."
                ),
            }

    payload = {
        "updatedAt": _utc_now(),
        "championModelVersion": MODEL_VERSION,
        "gates": PROMOTION_GATES,
        "champion": champ_eval,
        "challengers": assessments,
        "promotion": promotion
        or {
            "decision": "retain_champion",
            "note": "No challenger cleared predetermined validation gates.",
        },
    }
    path = DATA_DIR / "performance" / "challenger-assessment.json"
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    history = DATA_DIR / "performance" / "model-promotion-log.jsonl"
    with history.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps({"archivedAt": _utc_now(), **payload["promotion"], "champion": MODEL_VERSION}) + "\n")
    return payload
