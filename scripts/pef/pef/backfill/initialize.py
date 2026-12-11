"""Resumable current-cycle historical backfill for PEF."""

from __future__ import annotations

import json
import math
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def date_from_iso(value: str | None) -> date:
    if not value:
        return date.today()
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return date.today()


def temporal_decay(event_date: str | None, as_of: date, half_life_days: float = 120.0) -> float:
    """Exponential decay so old events weigh less than recent ones."""
    if not event_date:
        return 0.55
    try:
        age = max(0, (as_of - date.fromisoformat(str(event_date)[:10])).days)
    except ValueError:
        return 0.55
    return float(math.exp(-math.log(2) * age / max(half_life_days, 1.0)))

from ..config import DATA_DIR, PefConfig, ensure_directories
from ..events.verification import dedupe_syndicated, partition_events
from ..ingest.article_text import fetch_article_text
from ..ingest.mediacloud import (
    budget_status,
    fetch_mediacloud_stories,
    mediacloud_configured,
    quota_exhausted,
    reserve_budget,
    segmented_historical_windows,
)
from ..ingest.sources import (
    discover_candidates_from_seed,
    fetch_gdelt_docs,
    fetch_gdelt_historical,
    fetch_openfec_filings,
)
from ..nlp.pipeline import extract_events
from ..research.checkpoints import (
    load_research_state,
    merge_candidate_features,
    save_research_state,
    sync_runtime_cache_from_durable,
)


def load_checkpoint() -> dict[str, Any]:
    sync_runtime_cache_from_durable()
    return load_research_state()


def save_checkpoint(state: dict[str, Any]) -> None:
    save_research_state(state)


def _load_seed() -> list[dict]:
    path = DATA_DIR / "candidates" / "2028-seed.json"
    if not path.exists():
        return []
    return list(json.loads(path.read_text(encoding="utf-8")).get("candidates") or [])


def _classify_timeline_status(
    *,
    offline: bool,
    events: list[dict],
    failures: list[dict],
    attempted_network: bool,
) -> str:
    if offline:
        return "awaiting_source_availability" if not events else "partial"
    quota_fail = any(f.get("quota") for f in failures)
    if quota_fail and not events:
        return "temporarily_rate_limited"
    hard_fail = bool(failures) and not events and attempted_network
    if hard_fail:
        return "failed"
    if failures and events:
        return "partial"
    if attempted_network and not failures:
        # Successful research may legitimately return zero relevant results.
        return "complete"
    if not attempted_network:
        return "not_started"
    return "partial" if failures else "complete"


def backfill_candidate(candidate: dict, *, config: PefConfig | None = None) -> dict[str, Any]:
    """Retrospective research pass for one candidate (resumable per candidate file)."""
    config = config or PefConfig.load()
    ensure_directories()
    cand_dir = DATA_DIR / "backfill" / candidate["id"]
    cand_dir.mkdir(parents=True, exist_ok=True)
    timeline_path = cand_dir / "timeline.json"
    existing: dict[str, Any] = {}
    if timeline_path.exists():
        existing = json.loads(timeline_path.read_text(encoding="utf-8"))
        if existing.get("status") == "complete":
            return existing

    events: list[dict] = list(existing.get("events") or [])
    failures: list[dict] = []
    attempted_network = False
    full_text_count = 0
    headline_only_count = 0

    if config.offline_mode:
        failures.append({"source": "network", "error": "PEF_OFFLINE=1; skipped OpenFEC/GDELT"})
    else:
        attempted_network = True
        # OpenFEC personal filings search (best-effort; may be empty without network).
        try:
            fec = fetch_openfec_filings(candidate.get("name") or "", cycle=config.election_cycle)
            for row in fec:
                events.append(
                    {
                        "event_type": "fec_registration",
                        "event_date": row.get("receipt_date") or row.get("coverage_end_date"),
                        "source_url": row.get("pdf_url") or "https://www.fec.gov/",
                        "excerpt": f"OpenFEC filing for {candidate.get('name')}",
                        "verification_status": "source_record",
                        "reliability": "official",
                        "confidence_category": "medium",
                    }
                )
        except Exception as error:  # network / schema
            failures.append({"source": "openfec", "error": str(error)})

        # Deep multi-year GDELT via date-window segmentation from backfill start → today.
        try:
            hist = fetch_gdelt_historical(
                candidate.get("name") or "",
                start=config.backfill_start_date,
                end=_utc_now()[:10],
                days_per_window=120,
                maxrecords_per_window=30,
            )
            extracted = []
            for doc in hist.get("articles") or []:
                published = doc.get("seendate") or doc.get("published_at")
                if published and len(str(published)) >= 8 and "-" not in str(published):
                    # GDELT seendate often like 20260315T123045Z
                    raw = str(published)
                    published = f"{raw[0:4]}-{raw[4:6]}-{raw[6:8]}"
                title = doc.get("title") or ""
                fetched = fetch_article_text(doc.get("url"), title_fallback=title)
                body = fetched.get("text") or title
                if fetched.get("evidence_level") == "full_text":
                    full_text_count += 1
                elif fetched.get("evidence_level") == "headline_only":
                    headline_only_count += 1
                for e in extract_events(
                    {
                        "title": title,
                        "text": body,
                        "url": doc.get("url"),
                        "published_at": published,
                        "source": "gdelt",
                    },
                    [candidate],
                ):
                    row = e.to_dict()
                    row["evidence_level"] = fetched.get("evidence_level") or "headline_only"
                    extracted.append(row)
            events.extend(extracted)
            if hist.get("failedWindows"):
                failures.append({"source": "gdelt_historical", "error": hist["failedWindows"][:5]})
        except Exception as error:
            failures.append({"source": "gdelt_historical", "error": str(error)})
            try:
                docs = fetch_gdelt_docs(candidate.get("name") or "", maxrecords=25)
                for doc in docs:
                    events.extend(
                        e.to_dict()
                        for e in extract_events(
                            {
                                "title": doc.get("title") or "",
                                "text": doc.get("title") or "",
                                "url": doc.get("url"),
                                "published_at": doc.get("seendate"),
                                "source": "gdelt",
                            },
                            [candidate],
                        )
                    )
            except Exception as fallback_error:
                failures.append({"source": "gdelt", "error": str(fallback_error)})

        # Media Cloud (optional free key). Quota exhaustion pauses MC only;
        # GDELT/OpenFEC/priors continue so forecasts still publish.
        if not mediacloud_configured():
            failures.append(
                {
                    "source": "mediacloud",
                    "error": "MEDIACLOUD_API_KEY not set; Media Cloud historical search skipped",
                }
            )
        elif quota_exhausted():
            cooled = quota_exhausted() or {}
            failures.append(
                {
                    "source": "mediacloud",
                    "error": f"quota cooldown until {cooled.get('until')}; using other sources",
                    "quota": True,
                }
            )
        else:
            try:
                weekly_budget = int(getattr(config, "mediacloud_weekly_budget", 500) or 500)
                max_per_run = int(getattr(config, "mediacloud_max_calls_per_run", 40) or 40)
                n_windows = max(1, int(getattr(config, "mediacloud_windows_per_candidate", 1) or 1))
                pages = max(1, int(getattr(config, "mediacloud_pages_per_window", 1) or 1))
                # Persistent window queue: prioritize recent windows, then older unsearched ones.
                all_windows = segmented_historical_windows(
                    config.backfill_start_date, _utc_now()[:10], days_per_window=180
                )
                done_windows = set(existing.get("mediacloudWindowsCompleted") or [])
                pending = [w for w in all_windows if f"{w[0]}_{w[1]}" not in done_windows]
                # Newest first among pending, then take up to n_windows this run.
                pending = list(reversed(pending))[:n_windows]
                windows = pending or all_windows[-n_windows:]
                completed_this_run: list[str] = list(existing.get("mediacloudWindowsCompleted") or [])
                for win_start, win_end in windows:
                    reservation = reserve_budget(
                        pages, weekly_budget=weekly_budget, max_per_run=max_per_run
                    )
                    if reservation["allowed"] <= 0:
                        failures.append(
                            {
                                "source": "mediacloud",
                                "error": reservation["reason"],
                                "quota": True,
                                "budget": reservation["status"],
                            }
                        )
                        break
                    mc = fetch_mediacloud_stories(
                        f'"{candidate.get("name")}" AND (presidential OR candidacy OR campaign)',
                        start=win_start,
                        end=win_end,
                        max_pages=reservation["allowed"],
                        weekly_budget=weekly_budget,
                        max_per_run=max_per_run,
                        _budget_reserved=True,
                    )
                    if mc.get("quota") or mc.get("skipped"):
                        failures.append(
                            {
                                "source": "mediacloud",
                                "error": mc.get("reason") or mc.get("error") or "skipped",
                                "quota": bool(mc.get("quota")),
                                "budget": mc.get("budget") or budget_status(weekly_budget=weekly_budget),
                            }
                        )
                        break
                    if mc.get("error"):
                        failures.append({"source": "mediacloud", "error": mc.get("error")})
                        continue
                    for story in mc.get("stories") or []:
                        title = story.get("title") or ""
                        fetched = fetch_article_text(story.get("url"), title_fallback=title)
                        body = fetched.get("text") or title
                        if fetched.get("evidence_level") == "full_text":
                            full_text_count += 1
                        elif fetched.get("evidence_level") == "headline_only":
                            headline_only_count += 1
                        for e in extract_events(
                            {
                                "title": title,
                                "text": body,
                                "url": story.get("url"),
                                "published_at": story.get("published_at"),
                                "source": "mediacloud",
                            },
                            [candidate],
                        ):
                            row = e.to_dict()
                            row["evidence_level"] = fetched.get("evidence_level") or "headline_only"
                            events.append(row)
                    completed_this_run.append(f"{win_start}_{win_end}")
                existing["mediacloudWindowsCompleted"] = completed_this_run
            except Exception as error:
                failures.append({"source": "mediacloud", "error": str(error)})

    events, duplicates_removed = dedupe_syndicated(events)
    for event in events:
        event.setdefault("retrievedAt", _utc_now())
        event.setdefault("candidateId", candidate["id"])
        event.setdefault("candidateName", candidate.get("name"))
        event.setdefault("party", candidate.get("party"))

    # Preserve prior features when present; rebuild from merged events.
    prior_features = dict(existing.get("features") or {})
    features = {
        "coverage_score": max(0.25, float(prior_features.get("coverage_score") or 0.25)),
        "interest_signal": float(prior_features.get("interest_signal") or 0.0),
        "staff_signal": float(prior_features.get("staff_signal") or 0.0),
        "polling_signal": float(
            prior_features.get("polling_signal")
            if prior_features.get("polling_signal") is not None
            else (candidate.get("pollingSignal") or 0.2)
        ),
        "exploratory_signal": float(prior_features.get("exploratory_signal") or 0.0),
        "decline_signal": float(prior_features.get("decline_signal") or 0.0),
        "deadline_proximity": float(prior_features.get("deadline_proximity") or 0.0),
        "decision_window_date": prior_features.get("decision_window_date"),
    }
    if candidate.get("status") in {"actively_considering", "preparing_campaign"}:
        features["interest_signal"] = max(features["interest_signal"], 0.35)
    if candidate.get("status") == "explicitly_declined":
        features["decline_signal"] = max(features["decline_signal"], 1.0)
    as_of = date_from_iso(_utc_now()[:10])
    for event in events:
        et = event.get("event_type")
        decay = temporal_decay(event.get("event_date") or event.get("publication_date"), as_of)
        if et == "campaign_staff_hire":
            features["staff_signal"] = min(1.0, features["staff_signal"] + 0.4 * decay)
        elif et == "expression_of_interest":
            features["interest_signal"] = min(1.0, features["interest_signal"] + 0.3 * decay)
        elif et == "exploratory_committee":
            features["exploratory_signal"] = min(1.0, features["exploratory_signal"] + 0.6 * decay)
        elif et == "decision_not_to_run":
            features["decline_signal"] = min(1.0, features["decline_signal"] + 0.8 * decay)
        elif et == "decision_deadline":
            features["deadline_proximity"] = min(1.0, features["deadline_proximity"] + 0.4 * decay)
            if event.get("event_date"):
                features["decision_window_date"] = str(event["event_date"])[:10]
    if events:
        features["coverage_score"] = min(1.0, max(features["coverage_score"], 0.45))

    status = _classify_timeline_status(
        offline=bool(config.offline_mode),
        events=events,
        failures=failures,
        attempted_network=attempted_network,
    )
    article_like = sum(1 for e in events if e.get("source_url"))
    timeline = {
        "candidateId": candidate["id"],
        "name": candidate.get("name"),
        "status": status,
        "backfillStart": config.backfill_start_date,
        "completedAt": _utc_now() if status == "complete" else None,
        "lastAttemptAt": _utc_now(),
        "eventCount": len(events),
        "articleLikeRecords": article_like,
        "fullTextArticles": full_text_count,
        "headlineOnlyRecords": headline_only_count,
        "duplicatesRemoved": duplicates_removed,
        "events": events[:500],
        "features": features,
        "failedSources": failures,
        "offline": bool(config.offline_mode),
        "mediacloudWindowsCompleted": list(existing.get("mediacloudWindowsCompleted") or []),
        "note": (
            "Backfill attempted via OpenFEC, segmented GDELT historical windows, "
            "optional Media Cloud (MEDIACLOUD_API_KEY), article-text retrieval when "
            "accessible, and seed priors. Offline or failed runs are never marked complete. "
            "A successful search with zero relevant results is distinct from a failed search."
        ),
    }
    timeline_path.write_text(json.dumps(timeline, indent=2) + "\n", encoding="utf-8")
    return timeline


def run_initial_backfill(*, config: PefConfig | None = None, resume: bool = True) -> dict[str, Any]:
    config = config or PefConfig.load()
    ensure_directories()
    from ..research.checkpoints import empty_state

    state = load_checkpoint() if resume else empty_state()
    if not state.get("startedAt"):
        state["startedAt"] = _utc_now()
    state["status"] = "running"
    save_checkpoint(state)

    seed = _load_seed()
    discovered = discover_candidates_from_seed(seed)
    by_id = {c["id"]: c for c in discovered}
    candidates = list(by_id.values())
    # Restore previously researched features before rewriting the pool.
    prior_timelines = []
    for cand in candidates:
        path = DATA_DIR / "backfill" / cand["id"] / "timeline.json"
        if path.exists():
            prior_timelines.append(json.loads(path.read_text(encoding="utf-8")))
    candidates = merge_candidate_features(candidates, prior_timelines)

    (DATA_DIR / "candidates" / "2028-pool.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "backfillStart": config.backfill_start_date,
                "candidates": candidates,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    state["completedSteps"] = list(set(state.get("completedSteps") or []) | {"candidate_discovery"})
    state["candidateIds"] = [c["id"] for c in candidates]
    state.setdefault("candidateStatuses", {})
    save_checkpoint(state)

    timelines = []
    completed = list(state.get("completedCandidateBackfills") or [])
    partial = list(state.get("partialCandidateBackfills") or [])
    failed = list(state.get("failedCandidateBackfills") or [])
    rate_limited = list(state.get("rateLimitedCandidates") or [])

    for candidate in candidates:
        cand_status = (state.get("candidateStatuses") or {}).get(candidate["id"])
        if candidate["id"] in completed and cand_status == "complete":
            path = DATA_DIR / "backfill" / candidate["id"] / "timeline.json"
            if path.exists():
                timelines.append(json.loads(path.read_text(encoding="utf-8")))
            continue
        timeline = backfill_candidate(candidate, config=config)
        timelines.append(timeline)
        status = timeline.get("status") or "partial"
        state.setdefault("candidateStatuses", {})[candidate["id"]] = status
        # Only truly complete research enters completedCandidateBackfills.
        completed = [c for c in completed if c != candidate["id"]]
        partial = [c for c in partial if c != candidate["id"]]
        failed = [c for c in failed if c != candidate["id"]]
        rate_limited = [c for c in rate_limited if c != candidate["id"]]
        if status == "complete":
            completed.append(candidate["id"])
        elif status == "temporarily_rate_limited":
            rate_limited.append(candidate["id"])
            partial.append(candidate["id"])
        elif status == "failed":
            failed.append(candidate["id"])
        else:
            partial.append(candidate["id"])
        state["completedCandidateBackfills"] = completed
        state["partialCandidateBackfills"] = partial
        state["failedCandidateBackfills"] = failed
        state["rateLimitedCandidates"] = rate_limited
        for row in candidates:
            if row["id"] == candidate["id"]:
                row["features"] = timeline.get("features") or row.get("features") or {}
                row["initialization"] = (
                    "backfill" if status == "complete" else f"backfill_{status}"
                )
        save_checkpoint(state)

    candidates = merge_candidate_features(candidates, timelines)
    (DATA_DIR / "candidates" / "2028-pool.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "backfillStart": config.backfill_start_date,
                "candidates": candidates,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    all_events: list[dict] = []
    for timeline in timelines:
        for event in timeline.get("events") or []:
            row = dict(event)
            row.setdefault("candidateId", timeline.get("candidateId"))
            row.setdefault("candidateName", timeline.get("name"))
            all_events.append(row)
    buckets = partition_events(all_events)
    verified = buckets.get("verified") or []
    verified.sort(key=lambda e: str(e.get("event_date") or e.get("publication_date") or ""), reverse=True)
    events_path = DATA_DIR / "events" / "verified-developments.json"
    events_path.parent.mkdir(parents=True, exist_ok=True)
    events_path.write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "count": len(verified),
                "events": verified[:2000],
                "note": "Only verification_bucket=verified events. See developments-all.json for other buckets.",
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    all_path = DATA_DIR / "events" / "developments-all.json"
    all_path.write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "buckets": {k: len(v) for k, v in buckets.items()},
                "events": {k: v[:1000] for k, v in buckets.items()},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    review_queue = {
        "updatedAt": _utc_now(),
        "note": "Ambiguous discovery cases only. Ordinary eligibility promotions are automatic.",
        "candidates": [],
    }
    (DATA_DIR / "candidates" / "discovery-review-queue.json").write_text(
        json.dumps(review_queue, indent=2) + "\n",
        encoding="utf-8",
    )

    total_events = sum(int(t.get("eventCount") or 0) for t in timelines)
    total_articles = sum(int(t.get("articleLikeRecords") or 0) for t in timelines)
    duplicates = sum(int(t.get("duplicatesRemoved") or 0) for t in timelines)
    offline_runs = sum(1 for t in timelines if t.get("offline"))
    complete_n = sum(1 for t in timelines if t.get("status") == "complete")
    partial_n = sum(1 for t in timelines if t.get("status") in {"partial", "temporarily_rate_limited", "awaiting_source_availability"})
    failed_n = sum(1 for t in timelines if t.get("status") == "failed")

    state["completedSteps"] = list(
        set(state.get("completedSteps") or [])
        | {"candidate_discovery", "candidate_timelines", "feature_initialization", "events_index"}
    )
    if complete_n == len(timelines) and timelines and not offline_runs:
        state["status"] = "complete"
        state["completedAt"] = _utc_now()
    elif offline_runs and complete_n == 0:
        state["status"] = "awaiting_source_availability"
        state["completedAt"] = None
    elif failed_n == len(timelines) and timelines:
        state["status"] = "failed"
        state["completedAt"] = None
    else:
        state["status"] = "partial"
        state["completedAt"] = None
    state["summary"] = {
        "candidateCount": len(candidates),
        "timelines": len(timelines),
        "completeTimelines": complete_n,
        "partialTimelines": partial_n,
        "failedTimelines": failed_n,
        "verifiedEvents": len(verified),
        "extractedEvents": total_events,
        "articleLikeRecords": total_articles,
        "fullTextArticles": sum(int(t.get("fullTextArticles") or 0) for t in timelines),
        "headlineOnlyRecords": sum(int(t.get("headlineOnlyRecords") or 0) for t in timelines),
        "duplicatesRemoved": duplicates,
        "offlineTimelines": offline_runs,
        "bucketCounts": {k: len(v) for k, v in buckets.items()},
        "coverageNote": (
            "Network research incomplete"
            if state["status"] != "complete"
            else "Candidate research windows completed"
        ),
    }
    save_checkpoint(state)
    return state
