"""PEF command-line entrypoint."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

# Allow `python -m pef.cli` from scripts/pef
ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from pef import MODEL_VERSION, NLP_RULE_VERSION, __version__
from pef.backfill.initialize import run_initial_backfill
from pef.config import DATA_DIR, PefConfig, ensure_directories
from pef.evaluate.resolve import resolve_open_forecasts
from pef.evaluate.scoring import summarize_performance
from pef.ledger import append_forecast, read_ledger
from pef.historical.build_corpus import build as build_historical_corpus
from pef.model.challenger import run_challenger_assessment
from pef.model.hazard import fit_baseline, generate_forecast, load_announcements
from pef.nlp.pipeline import evaluate_labeled_examples, extract_events


def _load_candidates() -> list[dict]:
    pool = DATA_DIR / "candidates" / "2028-pool.json"
    seed = DATA_DIR / "candidates" / "2028-seed.json"
    path = pool if pool.exists() else seed
    payload = json.loads(path.read_text(encoding="utf-8"))
    return list(payload.get("candidates") or [])


def cmd_status(_: argparse.Namespace) -> int:
    ensure_directories()
    backfill = DATA_DIR / "backfill" / "status.json"
    latest = DATA_DIR / "forecasts" / "latest.json"
    payload = {
        "pefVersion": __version__,
        "modelVersion": MODEL_VERSION,
        "nlpRuleVersion": NLP_RULE_VERSION,
        "dataDir": str(DATA_DIR),
        "backfill": json.loads(backfill.read_text(encoding="utf-8")) if backfill.exists() else None,
        "latestForecast": bool(latest.exists()),
        "asOf": date.today().isoformat(),
    }
    print(json.dumps(payload, indent=2))
    return 0


def cmd_backfill(args: argparse.Namespace) -> int:
    state = run_initial_backfill(resume=not args.fresh)
    print(json.dumps(state, indent=2))
    return 0


def cmd_fit_baseline(_: argparse.Namespace) -> int:
    fit = fit_baseline()
    path = DATA_DIR / "historical" / "baseline-fit.json"
    ensure_directories()
    path.write_text(json.dumps(fit.to_dict(), indent=2) + "\n", encoding="utf-8")
    print(json.dumps(fit.to_dict(), indent=2))
    return 0


def cmd_forecast(args: argparse.Namespace) -> int:
    ensure_directories()
    config = PefConfig.load()
    candidates = _load_candidates()
    if not candidates:
        print("No candidates found. Run backfill or provide seed.", file=sys.stderr)
        return 1
    fit = fit_baseline()
    previous = None
    latest_path = DATA_DIR / "forecasts" / "latest.json"
    if latest_path.exists():
        try:
            previous = json.loads(latest_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            previous = None
    forecast = generate_forecast(
        candidates,
        as_of=args.as_of,
        config=config,
        fit=fit,
        announcement_sequence=args.sequence,
        previous_forecast=previous,
    )
    # Baseline = historical timing only (no candidate dynamic features)
    baseline_candidates = [
        {
            **c,
            "features": {"coverage_score": 0.3},
            "status": c.get("status") if c.get("status") != "explicitly_declined" else "monitoring",
        }
        for c in candidates
    ]
    for row in baseline_candidates:
        row["features"] = {"coverage_score": 0.3}
    baseline = generate_forecast(
        baseline_candidates,
        as_of=args.as_of,
        config=config,
        fit=fit,
        announcement_sequence=args.sequence,
    )
    baseline["status"] = "historical_baseline"
    record = append_forecast(forecast, baseline=baseline)
    perf_path = DATA_DIR / "performance" / "latest.json"
    if not perf_path.exists():
        perf = summarize_performance(
            [],
            [],
            distinct_announcements=0,
            thresholds=config.publication_thresholds,
        )
        perf_path.parent.mkdir(parents=True, exist_ok=True)
        perf_path.write_text(json.dumps(perf, indent=2) + "\n", encoding="utf-8")
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    prev_status = {}
    status_path = DATA_DIR / "status.json"
    if status_path.exists():
        try:
            prev_status = json.loads(status_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            prev_status = {}
    status = {
        **prev_status,
        "updatedAt": now,
        "lastForecastAttemptedAt": now,
        "lastForecastSuccessfulAt": now,
        "forecastId": record["forecastId"],
        "modelVersion": MODEL_VERSION,
        "nlpRuleVersion": NLP_RULE_VERSION,
        "forecastStatus": forecast.get("status"),
        "candidateCount": len(candidates),
        "health": "ok",
        "computeHost": "github-actions-or-local",
        "backfill": json.loads((DATA_DIR / "backfill" / "status.json").read_text(encoding="utf-8"))
        if (DATA_DIR / "backfill" / "status.json").exists()
        else {"status": "not_started"},
    }
    status_path.write_text(json.dumps(status, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"forecastId": record["forecastId"], "status": forecast.get("status")}, indent=2))
    return 0


def cmd_nlp_eval(_: argparse.Namespace) -> int:
    fixtures = json.loads((DATA_DIR / "nlp" / "labeled-fixtures.json").read_text(encoding="utf-8"))
    report = evaluate_labeled_examples(fixtures["examples"])
    out = DATA_DIR / "performance" / "nlp-evaluation.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))
    return 0


def cmd_backtest(_: argparse.Namespace) -> int:
    """Chronological next-announcement backtest on verified historical subset."""
    from datetime import timedelta

    from pef.evaluate.scoring import brier_score

    rows = sorted(load_announcements(), key=lambda r: (r["cycle"], r["announced"]))
    by_cycle: dict[int, list[dict]] = {}
    for row in rows:
        by_cycle.setdefault(int(row["cycle"]), []).append(row)

    results = []
    abs_errors = []
    dynamic_pairs = []
    baseline_pairs = []
    for cycle, announcements in by_cycle.items():
        if len(announcements) < 2:
            continue
        first = announcements[0]
        second = announcements[1]
        actual = second["announced"]
        actual_date = date.fromisoformat(actual)
        # Evaluate 90 days before the known next announcement when possible.
        as_of_date = actual_date - timedelta(days=90)
        if as_of_date <= date.fromisoformat(first["announced"]):
            as_of_date = date.fromisoformat(first["announced"]) + timedelta(days=1)
        as_of = as_of_date.isoformat()

        pool = []
        for later in announcements[1:]:
            pool.append(
                {
                    "id": later["name"].lower().replace(" ", "-"),
                    "name": later["name"],
                    "party": later.get("party") or "O",
                    "office": later.get("office") or "",
                    "status": "monitoring",
                    "features": {
                        "coverage_score": 0.45,
                        "interest_signal": 0.25,
                        "polling_signal": 0.3,
                    },
                }
            )
        if not pool:
            continue
        light = PefConfig.load()
        light.simulation_count = 3_000
        dynamic = generate_forecast(pool, as_of=as_of, config=light, announcement_sequence=2)
        baseline_pool = [{**c, "features": {"coverage_score": 0.3}} for c in pool]
        baseline = generate_forecast(baseline_pool, as_of=as_of, config=light, announcement_sequence=2)

        median = dynamic.get("medianDate")
        err = None
        if median:
            err = (actual_date - date.fromisoformat(median)).days
            abs_errors.append(abs(err))
        hit_30 = 1 if (actual_date - as_of_date).days <= 30 else 0
        dynamic_pairs.append((dynamic["horizons"]["h30"], hit_30))
        baseline_pairs.append((baseline["horizons"]["h30"], hit_30))
        results.append(
            {
                "cycle": cycle,
                "asOf": as_of,
                "actualNext": actual,
                "median": median,
                "errorDays": err,
                "p30": dynamic["horizons"]["h30"],
                "baselineP30": baseline["horizons"]["h30"],
                "status": dynamic["status"],
            }
        )

    dynamic_brier = brier_score(dynamic_pairs) if dynamic_pairs else None
    baseline_brier = brier_score(baseline_pairs) if baseline_pairs else None
    summary = {
        "cyclesEvaluated": len(results),
        "candidatesInSubset": len(rows),
        "medianAbsError": (
            sorted(abs_errors)[len(abs_errors) // 2] if abs_errors else None
        ),
        "baselineComparison": {
            "dynamicBrier": dynamic_brier,
            "baselineBrier": baseline_brier,
            "dynamicOutperformsBaseline": (
                None
                if dynamic_brier is None or baseline_brier is None
                else dynamic_brier < baseline_brier - 1e-6
            ),
            "metric": "Brier on 30-day next-announcement hit, evaluated ~90 days before actual next announcement",
        },
        "results": results,
        "note": (
            "Partial historical subset backtest on cited PEF corpus rows only. "
            "Not a claim of full-corpus validation. Prospective live scores remain separate."
        ),
    }
    out = DATA_DIR / "performance" / "historical-backtest.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, indent=2))
    return 0


def cmd_sensitivity(_: argparse.Namespace) -> int:
    """Perturb one candidate feature at a time and record aggregate response."""
    fit = fit_baseline()
    seed = _load_candidates()
    if not seed:
        print("No candidates", file=sys.stderr)
        return 1
    cfg = PefConfig.load()
    cfg.simulation_count = 2_000
    base = generate_forecast(seed, as_of="2026-12-10", fit=fit, config=cfg)
    target_id = next((c["id"] for c in seed if c["id"] != "emerging-unknown"), seed[0]["id"])
    features = [
        "interest_signal",
        "staff_signal",
        "exploratory_signal",
        "decline_signal",
        "deadline_proximity",
        "polling_signal",
    ]
    rows = []
    for feature in features:
        bumped = []
        for cand in seed:
            row = dict(cand)
            feats = dict(cand.get("features") or {})
            if cand["id"] == target_id:
                feats[feature] = 0.9 if feature != "decline_signal" else 0.9
            row["features"] = feats
            bumped.append(row)
        alt = generate_forecast(bumped, as_of="2026-12-10", fit=fit, config=cfg)
        base_row = next(c for c in base["candidates"] if c["id"] == target_id)
        alt_row = next(c for c in alt["candidates"] if c["id"] == target_id)
        rows.append(
            {
                "feature": feature,
                "targetId": target_id,
                "deltaPNext": alt_row["pNext"] - base_row["pNext"],
                "deltaH30": alt["horizons"]["h30"] - base["horizons"]["h30"],
            }
        )
    payload = {
        "asOf": "2026-12-10",
        "targetId": target_id,
        "baseH30": base["horizons"]["h30"],
        "rows": rows,
        "note": "One-at-a-time feature bumps to 0.9. Not a full Sobol sensitivity analysis.",
    }
    out = DATA_DIR / "performance" / "sensitivity.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(payload, indent=2))
    return 0


def cmd_extract(args: argparse.Namespace) -> int:
    text = Path(args.text_file).read_text(encoding="utf-8") if args.text_file else args.text
    events = extract_events(
        {"title": args.title or "", "text": text, "url": args.url, "published_at": args.published},
        _load_candidates(),
    )
    print(json.dumps([e.to_dict() for e in events], indent=2))
    return 0


def cmd_resolve(args: argparse.Namespace) -> int:
    payload = resolve_open_forecasts(today=args.today)
    print(json.dumps({"summary": payload["summary"], "resolvedRows": len(payload["resolutions"])}, indent=2))
    return 0


def cmd_build_corpus(_: argparse.Namespace) -> int:
    print(json.dumps(build_historical_corpus(), indent=2))
    return 0


def cmd_assess_challengers(_: argparse.Namespace) -> int:
    print(json.dumps(run_challenger_assessment(), indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pef", description="Presidential Entry Forecast CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status")
    p_backfill = sub.add_parser("backfill")
    p_backfill.add_argument("--fresh", action="store_true")
    sub.add_parser("fit-baseline")
    p_forecast = sub.add_parser("forecast")
    p_forecast.add_argument("--as-of", default=None)
    p_forecast.add_argument("--sequence", type=int, default=1)
    sub.add_parser("nlp-eval")
    sub.add_parser("backtest")
    sub.add_parser("sensitivity")
    p_resolve = sub.add_parser("resolve")
    p_resolve.add_argument("--today", default=None)
    sub.add_parser("build-corpus")
    sub.add_parser("assess-challengers")
    p_extract = sub.add_parser("extract")
    p_extract.add_argument("--text", default="")
    p_extract.add_argument("--text-file")
    p_extract.add_argument("--title")
    p_extract.add_argument("--url")
    p_extract.add_argument("--published")

    args = parser.parse_args(argv)
    commands = {
        "status": cmd_status,
        "backfill": cmd_backfill,
        "fit-baseline": cmd_fit_baseline,
        "forecast": cmd_forecast,
        "nlp-eval": cmd_nlp_eval,
        "backtest": cmd_backtest,
        "sensitivity": cmd_sensitivity,
        "resolve": cmd_resolve,
        "build-corpus": cmd_build_corpus,
        "assess-challengers": cmd_assess_challengers,
        "extract": cmd_extract,
    }
    return commands[args.command](args)


if __name__ == "__main__":
    raise SystemExit(main())
