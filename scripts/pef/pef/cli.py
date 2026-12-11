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
from pef.calendar.adapters import ingest_fec_election_dates, merge_calendar_store, save_calendar
from pef.config import DATA_DIR, PefConfig, ensure_directories
from pef.evaluate.resolve import resolve_open_forecasts
from pef.evaluate.scoring import summarize_performance
from pef.events.announcements import current_announcement_sequence, scan_verified_announcements
from pef.ledger import append_forecast, read_ledger
from pef.historical.build_corpus import build as build_historical_corpus
from pef.model.challenger import run_challenger_assessment
from pef.model.hazard import fit_baseline, generate_forecast, load_announcements
from pef.nlp.pipeline import evaluate_labeled_examples, extract_events
from pef.research.budget import ExecutionBudget
from pef.research.checkpoints import load_research_state, sync_runtime_cache_from_durable
from pef.research.logging_util import pef_log
from pef.research.runner import migrate_legacy_research, reprocess_legacy_events, run_research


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
    """Legacy entrypoint — delegates to budgeted research runner."""
    return cmd_research(args)


def cmd_research(args: argparse.Namespace) -> int:
    ensure_directories()
    sync_runtime_cache_from_durable()
    budget = ExecutionBudget.from_env(
        total_minutes=getattr(args, "total_minutes", None),
        research_minutes=getattr(args, "research_minutes", None),
    )
    pef_log(f"Starting budgeted research (research={budget.research_seconds/60:.0f}m total={budget.total_seconds/60:.0f}m)")
    if getattr(args, "migrate_only", False):
        result = migrate_legacy_research()
        print(json.dumps(result, indent=2))
        return 0
    if getattr(args, "reprocess_vance", False):
        result = reprocess_legacy_events("jd-vance")
        print(json.dumps(result, indent=2))
        return 0
    result = run_research(budget=budget)
    # Keep legacy initialize path available for seed pool bootstrap if pool missing.
    if not (DATA_DIR / "candidates" / "2028-pool.json").exists():
        run_initial_backfill(resume=True)
    print(json.dumps(result, indent=2))
    # Exhausting research budget is success.
    return 0


def cmd_fit_baseline(_: argparse.Namespace) -> int:
    fit = fit_baseline()
    path = DATA_DIR / "historical" / "baseline-fit.json"
    ensure_directories()
    path.write_text(json.dumps(fit.to_dict(), indent=2) + "\n", encoding="utf-8")
    print(json.dumps(fit.to_dict(), indent=2))
    return 0


def _component_health(research: dict) -> dict[str, str]:
    overall = research.get("status") or "not_started"
    mapping = {
        "complete": "healthy",
        "partial": "limited_historical_coverage",
        "running": "initializing",
        "failed": "failed",
        "temporarily_rate_limited": "temporarily_rate_limited",
        "awaiting_source_availability": "awaiting_source_availability",
        "not_started": "initializing",
    }
    research_health = mapping.get(overall, "degraded_source_coverage")
    return {
        "nationalNewsIngestion": (research.get("national") or {}).get("status") or research_health,
        "democraticNewsIngestion": ((research.get("party") or {}).get("D") or {}).get("status") or research_health,
        "republicanNewsIngestion": ((research.get("party") or {}).get("R") or {}).get("status") or research_health,
        "otherNominationIngestion": ((research.get("party") or {}).get("O") or {}).get("status") or research_health,
        "politicalCalendarIngestion": (research.get("calendar") or {}).get("status") or "not_started",
        "candidateNewsIngestion": research_health,
        "historicalResearch": research_health,
        "forecastGeneration": "healthy",
        "forecastArchival": "healthy",
        "outcomeResolution": "healthy",
        "performanceEvaluation": "healthy",
    }


def cmd_forecast(args: argparse.Namespace) -> int:
    ensure_directories()
    sync_runtime_cache_from_durable()
    # Keep candidate features aligned with deduplicated verified production claims.
    from pef.events.integrity import refresh_candidate_features

    refresh_candidate_features()
    config = PefConfig.load()
    candidates = _load_candidates()
    if not candidates:
        print("No candidates found. Run backfill or provide seed.", file=sys.stderr)
        return 1
    # Auto-progress sequence unless explicitly overridden.
    sequence = int(args.sequence) if args.sequence and args.sequence > 0 else current_announcement_sequence()
    # Exclude already-announced candidates from the risk set.
    announced_ids = set()
    seq_path = DATA_DIR / "announcements" / "sequence-state.json"
    if seq_path.exists():
        try:
            announced_ids = set(json.loads(seq_path.read_text(encoding="utf-8")).get("announcedCandidateIds") or [])
        except json.JSONDecodeError:
            announced_ids = set()
    candidates = [
        c
        for c in candidates
        if c.get("id") not in announced_ids and c.get("status") != "officially_announced"
    ]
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
        announcement_sequence=sequence,
        previous_forecast=previous,
    )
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
        announcement_sequence=sequence,
    )
    baseline["status"] = "historical_baseline"
    # Attach calendar version pointer when available.
    cal_path = DATA_DIR / "calendar" / "events.json"
    if cal_path.exists():
        try:
            cal = json.loads(cal_path.read_text(encoding="utf-8"))
            forecast["politicalCalendarVersion"] = cal.get("updatedAt")
            forecast["politicalCalendarEventCount"] = cal.get("count")
        except json.JSONDecodeError:
            pass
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
    research = load_research_state()
    components = _component_health(research)
    research_status = research.get("status") or "not_started"
    if research_status == "complete":
        health = "ok"
    elif research_status in {"partial", "temporarily_rate_limited"}:
        health = "limited_historical_coverage"
    elif research_status == "awaiting_source_availability":
        health = "initializing"
    elif research_status == "failed":
        health = "degraded"
    else:
        health = "initializing"
    status = {
        **prev_status,
        "updatedAt": now,
        "lastForecastAttemptedAt": now,
        "lastForecastSuccessfulAt": now,
        "forecastId": record["forecastId"],
        "modelVersion": MODEL_VERSION,
        "nlpRuleVersion": NLP_RULE_VERSION,
        "forecastStatus": forecast.get("status"),
        "announcementSequence": sequence,
        "candidateCount": len(candidates),
        "health": health,
        "componentHealth": components,
        "computeHost": "github-actions-or-local",
        "backfill": research,
        "researchQueue": (
            json.loads((DATA_DIR / "research" / "task-queue.json").read_text(encoding="utf-8")).get("stats")
            if (DATA_DIR / "research" / "task-queue.json").exists()
            else None
        ),
    }
    status_path.write_text(json.dumps(status, indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                "forecastId": record["forecastId"],
                "status": forecast.get("status"),
                "announcementSequence": sequence,
                "health": health,
            },
            indent=2,
        )
    )
    return 0


def cmd_ingest_calendar(args: argparse.Namespace) -> int:
    ensure_directories()
    config = PefConfig.load()
    result = ingest_fec_election_dates(cycle=config.election_cycle, offline=config.offline_mode)
    path = DATA_DIR / "calendar" / "events.json"
    existing = []
    if path.exists():
        try:
            existing = list(json.loads(path.read_text(encoding="utf-8")).get("events") or [])
        except json.JSONDecodeError:
            existing = []
    historical_basics = DATA_DIR / "calendar" / "historical-basics.json"
    hist_events = []
    if historical_basics.exists():
        try:
            from pef.calendar.schema import normalize_calendar_event

            hist_events = [
                normalize_calendar_event(e)
                for e in (json.loads(historical_basics.read_text(encoding="utf-8")).get("events") or [])
            ]
        except (json.JSONDecodeError, TypeError):
            hist_events = []
    merged = merge_calendar_store(existing, list(result.get("events") or []) + hist_events)
    save_calendar(path, merged)
    research = load_research_state()
    research.setdefault("calendar", {})
    research["calendar"]["status"] = "complete" if result.get("ok") else "partial"
    research["calendar"]["sources"] = {
        "fec_election_dates": {
            "ok": bool(result.get("ok")),
            "error": result.get("error"),
            "updatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        }
    }
    from pef.research.checkpoints import save_research_state

    save_research_state(research)
    print(json.dumps({"ok": result.get("ok"), "eventCount": len(merged), "source": result.get("source")}, indent=2))
    return 0


def cmd_process_announcements(_: argparse.Namespace) -> int:
    ensure_directories()
    result = scan_verified_announcements()
    print(json.dumps({"processed": result.get("processed"), "sequence": result.get("state", {}).get("announcementSequence")}, indent=2))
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
    """Leakage-aware historical backtest with cycle-specific election dates."""
    from pef.evaluate.backtest import run_corrected_backtest

    summary = run_corrected_backtest(simulation_count=1_500)
    out = DATA_DIR / "performance" / "historical-backtest.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    # Keep a deprecated alias note for readers of the old schema.
    legacy = {
        "deprecated": True,
        "replacedBy": "data/pef/performance/historical-backtest.json (schema pef-backtest-v2)",
        "note": (
            "The previous backtest used 2028 election dates for historical cycles and "
            "leaked future announcement timing into checkpoint selection. Those results "
            "are invalid."
        ),
    }
    (DATA_DIR / "performance" / "historical-backtest-v1-invalid.json").write_text(
        json.dumps(legacy, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps({
        "schemaVersion": summary.get("schemaVersion"),
        "leaveOneCycleOut": {
            "cycles": summary["modes"]["leave_one_cycle_out"]["cyclesEvaluated"],
            "medianAbsError": summary["modes"]["leave_one_cycle_out"]["medianAbsError"],
            "brier30": summary["modes"]["leave_one_cycle_out"]["brier30"],
        },
        "chronological": {
            "cycles": summary["modes"]["chronological"]["cyclesEvaluated"],
            "medianAbsError": summary["modes"]["chronological"]["medianAbsError"],
            "brier30": summary["modes"]["chronological"]["brier30"],
        },
        "bugDiagnosticCycles": len(summary.get("electionDateBugDiagnostic") or []),
    }, indent=2))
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


def cmd_redact_articles(args: argparse.Namespace) -> int:
    from pef.research.article_store import redact_all_stored_articles

    result = redact_all_stored_articles(dry_run=bool(args.dry_run))
    print(json.dumps(result, indent=2))
    return 0


def cmd_weekday_effects(_: argparse.Namespace) -> int:
    from pef.evaluate.weekday_effects import write_weekday_report

    print(json.dumps(write_weekday_report(), indent=2))
    return 0


def cmd_bootstrap_events(_: argparse.Namespace) -> int:
    from pef.events.store import bootstrap_from_timelines_and_developments

    print(json.dumps(bootstrap_from_timelines_and_developments(), indent=2))
    return 0


def cmd_reassess_events(args: argparse.Namespace) -> int:
    from pef.events.reassess import reassess_provisional_archive

    print(json.dumps(reassess_provisional_archive(limit=int(args.limit)), indent=2))
    return 0


def cmd_source_health(_: argparse.Namespace) -> int:
    from pef.ingest.source_registry import public_health_summary

    print(json.dumps(public_health_summary(), indent=2))
    return 0


def cmd_integrity_cleanup(_: argparse.Namespace) -> int:
    from pef.events.integrity import run_integrity_cleanup

    result = run_integrity_cleanup()
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 2


def cmd_prepublish_check(args: argparse.Namespace) -> int:
    from pef.events.integrity import prepublish_check

    scope = getattr(args, "scope", None) or "all"
    result = prepublish_check(scope=scope)
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 2


def cmd_publish_artifacts(args: argparse.Namespace) -> int:
    """Guarded commit/push of PEF artifacts (requires prepublish-check)."""
    from pathlib import Path

    from pef.research.publish_progress import publish_pef_artifacts

    repo = Path(__file__).resolve().parents[3]
    scope = getattr(args, "scope", None) or "all"
    result = publish_pef_artifacts(
        repo,
        message=getattr(args, "message", None) or "Update Presidential Entry Forecast",
        rebase_ref=getattr(args, "rebase_ref", None) or None,
        push=not getattr(args, "no_push", False),
        require_prepublish=True,
        scope=scope,
    )
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 2


def cmd_build_recovery(_: argparse.Namespace) -> int:
    from pef.research.recovery import build_recovery_artifact

    result = build_recovery_artifact()
    print(json.dumps({"ok": result.get("ok"), "path": result.get("path"), "files": result.get("files"), "diagnostics": result.get("diagnostics")}, indent=2))
    return 0 if result.get("ok") else 2


def cmd_restore_recovery(args: argparse.Namespace) -> int:
    from pathlib import Path

    from pef.research.recovery import restore_from_recovery

    result = restore_from_recovery(Path(args.path), dry_run=bool(args.dry_run))
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 2


def cmd_recover_feed_pending(_: argparse.Namespace) -> int:
    from pef.research.recover_pending import recover_seen_into_pending, seed_validation_urls

    print(json.dumps({"recover": recover_seen_into_pending(), "seed": seed_validation_urls()}, indent=2))
    return 0


def cmd_process_article(args: argparse.Namespace) -> int:
    """Diagnostic harness: process one article URL through extract→verify→store."""
    from pef.events.store import upsert_events
    from pef.events.verification import classify_extraction, promote_with_evidence
    from pef.events.verify_queue import enqueue_provisional
    from pef.ingest.article_text import fetch_article_text
    from pef.nlp.pipeline import extract_events
    from pef.research.runner import _load_candidates

    text = args.text or ""
    if args.url and not text:
        fetched = fetch_article_text(args.url, title_fallback=args.title or "", timeout=20)
        text = fetched.get("text") or ""
        evidence = fetched.get("evidence_level") or "excerpt"
    else:
        evidence = "excerpt"
    candidates = _load_candidates()
    events = [
        e.to_dict()
        for e in extract_events(
            {
                "title": args.title or "",
                "text": text or args.excerpt or "",
                "url": args.url,
                "published_at": args.published,
                "source": "diagnostic",
            },
            candidates,
        )
    ]
    for row in events:
        row["evidence_level"] = evidence
        row["diagnosticHarness"] = True
        row["publicEligible"] = False
        # Do not let generic classify() auto-verify; require claim-specific promote.
        row["verification_bucket"] = "provisional"
        decision = promote_with_evidence(row)
        row.update(decision.get("eventUpdates") or {})
        row["verification_bucket"] = decision["bucket"]
        row["verification_note"] = decision.get("reason")
        if decision["bucket"] == "verified":
            row["verification_status"] = "verified"
        # Diagnostic verified claims stay out of the public production feed.
        row["diagnosticHarness"] = True
    if events:
        upsert_events(events)
        enqueue_provisional([e for e in events if e.get("verification_bucket") == "provisional"])
    print(json.dumps({"count": len(events), "events": events}, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pef", description="Presidential Entry Forecast CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status")
    p_backfill = sub.add_parser("backfill")
    p_backfill.add_argument("--fresh", action="store_true")
    p_backfill.add_argument("--research-minutes", type=float, default=None)
    p_backfill.add_argument("--total-minutes", type=float, default=None)
    p_research = sub.add_parser("research")
    p_research.add_argument("--research-minutes", type=float, default=None)
    p_research.add_argument("--total-minutes", type=float, default=None)
    p_research.add_argument("--migrate-only", action="store_true")
    p_research.add_argument("--reprocess-vance", action="store_true")
    sub.add_parser("fit-baseline")
    p_forecast = sub.add_parser("forecast")
    p_forecast.add_argument("--as-of", default=None)
    p_forecast.add_argument(
        "--sequence",
        type=int,
        default=0,
        help="Announcement sequence (0 = auto from verified announcement state)",
    )
    sub.add_parser("nlp-eval")
    sub.add_parser("backtest")
    sub.add_parser("sensitivity")
    p_resolve = sub.add_parser("resolve")
    p_resolve.add_argument("--today", default=None)
    sub.add_parser("build-corpus")
    sub.add_parser("assess-challengers")
    sub.add_parser("ingest-calendar")
    sub.add_parser("process-announcements")
    p_extract = sub.add_parser("extract")
    p_extract.add_argument("--text", default="")
    p_extract.add_argument("--text-file")
    p_extract.add_argument("--title")
    p_extract.add_argument("--url")
    p_extract.add_argument("--published")
    p_redact = sub.add_parser("redact-articles")
    p_redact.add_argument("--dry-run", action="store_true")
    sub.add_parser("weekday-effects")
    sub.add_parser("bootstrap-events")
    p_reassess = sub.add_parser("reassess-events")
    p_reassess.add_argument("--limit", type=int, default=500)
    sub.add_parser("source-health")
    sub.add_parser("integrity-cleanup")
    pre = sub.add_parser("prepublish-check")
    pre.add_argument("--scope", choices=["all", "research"], default="all")
    pub = sub.add_parser("publish-artifacts")
    pub.add_argument("-m", "--message", default="Update Presidential Entry Forecast")
    pub.add_argument("--rebase-ref", default=None, help="Branch name for pull --rebase before push")
    pub.add_argument("--scope", choices=["all", "research"], default="all")
    pub.add_argument("--no-push", action="store_true")
    sub.add_parser("build-recovery")
    restore = sub.add_parser("restore-recovery")
    restore.add_argument("path", help="Path to sanitized recovery artifact directory")
    restore.add_argument("--dry-run", action="store_true")
    sub.add_parser("recover-feed-pending")
    p_article = sub.add_parser("process-article")
    p_article.add_argument("--url")
    p_article.add_argument("--title")
    p_article.add_argument("--text")
    p_article.add_argument("--excerpt")
    p_article.add_argument("--published")

    args = parser.parse_args(argv)
    commands = {
        "status": cmd_status,
        "backfill": cmd_backfill,
        "research": cmd_research,
        "fit-baseline": cmd_fit_baseline,
        "forecast": cmd_forecast,
        "nlp-eval": cmd_nlp_eval,
        "backtest": cmd_backtest,
        "sensitivity": cmd_sensitivity,
        "resolve": cmd_resolve,
        "build-corpus": cmd_build_corpus,
        "assess-challengers": cmd_assess_challengers,
        "ingest-calendar": cmd_ingest_calendar,
        "process-announcements": cmd_process_announcements,
        "extract": cmd_extract,
        "redact-articles": cmd_redact_articles,
        "weekday-effects": cmd_weekday_effects,
        "bootstrap-events": cmd_bootstrap_events,
        "reassess-events": cmd_reassess_events,
        "source-health": cmd_source_health,
        "integrity-cleanup": cmd_integrity_cleanup,
        "prepublish-check": cmd_prepublish_check,
        "publish-artifacts": cmd_publish_artifacts,
        "build-recovery": cmd_build_recovery,
        "restore-recovery": cmd_restore_recovery,
        "recover-feed-pending": cmd_recover_feed_pending,
        "process-article": cmd_process_article,
    }
    return commands[args.command](args)


if __name__ == "__main__":
    raise SystemExit(main())
