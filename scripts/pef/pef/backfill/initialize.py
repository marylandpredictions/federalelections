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

from ..config import DATA_DIR, RUNTIME_DIR, PefConfig, ensure_directories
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


def _checkpoint_path() -> Path:
    ensure_directories()
    return RUNTIME_DIR / "checkpoints" / "backfill.json"


def load_checkpoint() -> dict[str, Any]:
    path = _checkpoint_path()
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "startedAt": None,
        "completedSteps": [],
        "candidateIds": [],
        "failedSources": [],
        "status": "not_started",
    }


def save_checkpoint(state: dict[str, Any]) -> None:
    path = _checkpoint_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")


def _load_seed() -> list[dict]:
    path = DATA_DIR / "candidates" / "2028-seed.json"
    if not path.exists():
        return []
    return list(json.loads(path.read_text(encoding="utf-8")).get("candidates") or [])


def backfill_candidate(candidate: dict, *, config: PefConfig | None = None) -> dict[str, Any]:
    """Retrospective research pass for one candidate (resumable per candidate file)."""
    config = config or PefConfig.load()
    ensure_directories()
    cand_dir = DATA_DIR / "backfill" / candidate["id"]
    cand_dir.mkdir(parents=True, exist_ok=True)
    timeline_path = cand_dir / "timeline.json"
    if timeline_path.exists():
        existing = json.loads(timeline_path.read_text(encoding="utf-8"))
        if existing.get("status") == "complete":
            return existing

    events: list[dict] = []
    failures: list[dict] = []

    if config.offline_mode:
        failures.append({"source": "network", "error": "PEF_OFFLINE=1; skipped OpenFEC/GDELT"})
    else:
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
                extracted.extend(
                    e.to_dict()
                    for e in extract_events(
                        {
                            "title": doc.get("title") or "",
                            "text": doc.get("title") or "",
                            "url": doc.get("url"),
                            "published_at": published,
                            "source": "gdelt",
                        },
                        [candidate],
                    )
                )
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
                # Newest windows only — incremental monitoring, not full historical replay each day.
                windows = segmented_historical_windows(
                    config.backfill_start_date, _utc_now()[:10], days_per_window=180
                )[-n_windows:]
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
                        events.extend(
                            e.to_dict()
                            for e in extract_events(
                                {
                                    "title": story.get("title") or "",
                                    "text": story.get("title") or "",
                                    "url": story.get("url"),
                                    "published_at": story.get("published_at"),
                                    "source": "mediacloud",
                                },
                                [candidate],
                            )
                        )
            except Exception as error:
                failures.append({"source": "mediacloud", "error": str(error)})

    # Deduplicate by event_id / excerpt fingerprint.
    deduped: list[dict] = []
    seen: set[str] = set()
    duplicates_removed = 0
    for event in events:
        key = str(event.get("event_id") or "") or f"{event.get('event_type')}|{event.get('excerpt','')[:160]}|{event.get('source_url')}"
        if key in seen:
            duplicates_removed += 1
            continue
        seen.add(key)
        event.setdefault("retrievedAt", _utc_now())
        event.setdefault("candidateId", candidate["id"])
        event.setdefault("candidateName", candidate.get("name"))
        event.setdefault("party", candidate.get("party"))
        deduped.append(event)
    events = deduped

    # Seed features from status / known signals without inventing events.
    features = {
        "coverage_score": 0.45 if events else 0.25,
        "interest_signal": 0.35 if candidate.get("status") in {"actively_considering", "preparing_campaign"} else 0.15,
        "staff_signal": 0.0,
        "polling_signal": float(candidate.get("pollingSignal") or 0.2),
        "exploratory_signal": 0.0,
        "decline_signal": 1.0 if candidate.get("status") == "explicitly_declined" else 0.0,
        "deadline_proximity": 0.0,
    }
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

    article_like = sum(1 for e in events if e.get("source_url"))
    timeline = {
        "candidateId": candidate["id"],
        "name": candidate.get("name"),
        "status": "complete" if events and not any(f.get("source") == "network" for f in failures) else ("partial" if failures else "complete"),
        "backfillStart": config.backfill_start_date,
        "completedAt": _utc_now(),
        "eventCount": len(events),
        "articleLikeRecords": article_like,
        "duplicatesRemoved": duplicates_removed,
        "events": events[:500],
        "features": features,
        "failedSources": failures,
        "offline": bool(config.offline_mode),
        "note": (
            "Backfill attempted via OpenFEC, segmented GDELT historical windows, "
            "optional Media Cloud (MEDIACLOUD_API_KEY), and seed priors. "
            "Incomplete source coverage is recorded explicitly. "
            "Empty events with offline=true means network research did not run."
        ),
    }
    timeline_path.write_text(json.dumps(timeline, indent=2) + "\n", encoding="utf-8")
    return timeline


def run_initial_backfill(*, config: PefConfig | None = None, resume: bool = True) -> dict[str, Any]:
    config = config or PefConfig.load()
    ensure_directories()
    state = load_checkpoint() if resume else {
        "startedAt": None,
        "completedSteps": [],
        "candidateIds": [],
        "failedSources": [],
        "status": "not_started",
    }
    if not state.get("startedAt"):
        state["startedAt"] = _utc_now()
    state["status"] = "running"
    save_checkpoint(state)

    seed = _load_seed()
    discovered = discover_candidates_from_seed(seed)
    # Merge by id
    by_id = {c["id"]: c for c in discovered}
    candidates = list(by_id.values())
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
    save_checkpoint(state)

    timelines = []
    for candidate in candidates:
        if candidate["id"] in (state.get("completedCandidateBackfills") or []):
            path = DATA_DIR / "backfill" / candidate["id"] / "timeline.json"
            if path.exists():
                timelines.append(json.loads(path.read_text(encoding="utf-8")))
            continue
        timeline = backfill_candidate(candidate, config=config)
        timelines.append(timeline)
        done = list(state.get("completedCandidateBackfills") or [])
        done.append(candidate["id"])
        state["completedCandidateBackfills"] = done
        # Apply features onto pool snapshot
        for row in candidates:
            if row["id"] == candidate["id"]:
                row["features"] = timeline.get("features") or {}
                row["initialization"] = "backfill_partial" if timeline.get("status") == "partial" else "backfill"
        save_checkpoint(state)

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

    # Flatten verified/extracted developments for the public events API.
    all_events: list[dict] = []
    for timeline in timelines:
        for event in timeline.get("events") or []:
            row = dict(event)
            row.setdefault("candidateId", timeline.get("candidateId"))
            row.setdefault("candidateName", timeline.get("name"))
            all_events.append(row)
    all_events.sort(key=lambda e: str(e.get("event_date") or e.get("publication_date") or ""), reverse=True)
    events_path = DATA_DIR / "events" / "verified-developments.json"
    events_path.parent.mkdir(parents=True, exist_ok=True)
    events_path.write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "count": len(all_events),
                "events": all_events[:2000],
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    # Name harvest review queue (not auto-promoted into the pool).
    review_queue = {
        "updatedAt": _utc_now(),
        "note": "Names seen in backfill text that are not in the seed pool. Manual review required before promotion.",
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

    state["completedSteps"] = list(
        set(state.get("completedSteps") or [])
        | {"candidate_discovery", "candidate_timelines", "feature_initialization", "events_index"}
    )
    state["status"] = "complete"
    state["completedAt"] = _utc_now()
    state["summary"] = {
        "candidateCount": len(candidates),
        "timelines": len(timelines),
        "partialTimelines": sum(1 for t in timelines if t.get("status") == "partial"),
        "verifiedEvents": total_events,
        "articleLikeRecords": total_articles,
        "duplicatesRemoved": duplicates,
        "offlineTimelines": offline_runs,
        "coverageNote": (
            "Network research incomplete"
            if offline_runs or total_events == 0
            else "Events extracted from network sources"
        ),
    }
    save_checkpoint(state)
    status_path = DATA_DIR / "backfill" / "status.json"
    status_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    return state
