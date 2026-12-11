"""Budgeted, resumable PEF research runner."""

from __future__ import annotations

import json
from datetime import date, datetime, timezone
from typing import Any

from .. import NLP_RULE_VERSION
from ..config import DATA_DIR, PefConfig, ensure_directories
from ..events.verification import classify_extraction, dedupe_syndicated, partition_events
from ..ingest.article_text import fetch_article_text
from ..ingest.mediacloud import (
    fetch_mediacloud_stories,
    mediacloud_configured,
    quota_exhausted,
)
from ..ingest.rate_limit import (
    is_cooling_down,
    load_source_state,
    mark_rate_limited,
    mark_success,
    parse_retry_after,
    throttle_wait,
    weekly_remaining,
)
from ..ingest.sources import fetch_gdelt_docs
from ..nlp.pipeline import extract_events
from .article_store import (
    article_fingerprint,
    import_timeline_articles,
    load_article,
    normalize_url,
    save_article,
)
from .budget import ExecutionBudget
from .checkpoints import load_research_state, save_research_state
from .logging_util import pef_log
from .queue import (
    import_vance_progress,
    load_queue,
    mark_task,
    reset_interrupted,
    save_queue,
)
from .scheduler import build_research_tasks, select_next_tasks


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _load_candidates() -> list[dict]:
    pool = DATA_DIR / "candidates" / "2028-pool.json"
    seed = DATA_DIR / "candidates" / "2028-seed.json"
    path = pool if pool.exists() else seed
    if not path.exists():
        return []
    return list(json.loads(path.read_text(encoding="utf-8")).get("candidates") or [])


def _candidate_index(candidates: list[dict]) -> dict[str, dict]:
    return {c["id"]: c for c in candidates}


CALENDAR_EVENT_TYPES = {
    "presidential_primary_date",
    "presidential_caucus_date",
    "primary_debate_schedule",
    "debate_qualification_rule",
    "ballot_access_deadline",
    "fec_reporting_deadline",
    "party_calendar_development",
}


def _recompute_features(events: list[dict], candidate: dict) -> dict[str, float | str | None]:
    """Recompute features from deduplicated verified/provisional evidence only."""
    features: dict[str, float | str | None] = {
        "coverage_score": 0.25,
        "interest_signal": 0.15 if candidate.get("status") in {"actively_considering", "preparing_campaign"} else 0.05,
        "staff_signal": 0.0,
        "polling_signal": float(candidate.get("pollingSignal") or 0.2),
        "exploratory_signal": 0.0,
        "decline_signal": 1.0 if candidate.get("status") == "explicitly_declined" else 0.0,
        "deadline_proximity": 0.0,
        "decision_window_date": None,
    }
    as_of = date.today()
    seen = set()
    for event in events:
        bucket = event.get("verification_bucket") or classify_extraction(event)
        # Production features require verified evidence only.
        if bucket != "verified":
            continue
        if (event.get("event_type") or "") in CALENDAR_EVENT_TYPES:
            continue  # calendar context is not a candidate readiness spike
        key = event.get("event_id") or f"{event.get('event_type')}|{event.get('excerpt','')[:80]}"
        if key in seen:
            continue
        seen.add(key)
        et = event.get("event_type")
        try:
            ed = event.get("event_date") or event.get("publication_date")
            age = max(0, (as_of - date.fromisoformat(str(ed)[:10])).days) if ed else 60
        except ValueError:
            age = 60
        decay = float(__import__("math").exp(-__import__("math").log(2) * age / 120.0))
        if et == "campaign_staff_hire":
            features["staff_signal"] = min(1.0, float(features["staff_signal"]) + 0.4 * decay)
        elif et == "expression_of_interest":
            features["interest_signal"] = min(1.0, float(features["interest_signal"]) + 0.3 * decay)
        elif et == "exploratory_committee":
            features["exploratory_signal"] = min(1.0, float(features["exploratory_signal"]) + 0.6 * decay)
        elif et == "decision_not_to_run":
            features["decline_signal"] = min(1.0, float(features["decline_signal"]) + 0.8 * decay)
        elif et == "decision_deadline":
            features["deadline_proximity"] = min(1.0, float(features["deadline_proximity"]) + 0.4 * decay)
            if event.get("event_date"):
                features["decision_window_date"] = str(event["event_date"])[:10]
    if seen:
        features["coverage_score"] = min(1.0, 0.35 + 0.05 * len(seen))
    return features


def migrate_legacy_research() -> dict[str, Any]:
    """Import Vance (and any) timeline progress into the fine-grained queue/article store."""
    ensure_directories()
    queue = load_queue()
    reset_interrupted(queue)
    results = []
    vance_path = DATA_DIR / "backfill" / "jd-vance" / "timeline.json"
    if vance_path.exists():
        timeline = json.loads(vance_path.read_text(encoding="utf-8"))
        # Preserve original for audit.
        audit = DATA_DIR / "backfill" / "jd-vance" / "timeline.pre-reprocess.json"
        if not audit.exists():
            audit.write_text(json.dumps(timeline, indent=2) + "\n", encoding="utf-8")
        art = import_timeline_articles(timeline)
        qimp = import_vance_progress(queue, timeline)
        results.append({"timeline": "jd-vance", **art, **qimp})
        pef_log(
            f"Recovered Vance research: {qimp.get('importedTasks')} MC windows, "
            f"{art.get('imported')} article fingerprints imported, "
            f"{qimp.get('eventCount')} legacy events retained for audit/reprocess"
        )
    save_queue(queue)
    return {"migrated": results, "queueStats": queue.get("stats")}


def reprocess_legacy_events(candidate_id: str = "jd-vance") -> dict[str, Any]:
    """Re-run improved NLP over available article text / quarantine legacy FPs."""
    from .. import NLP_RULE_VERSION as RULES

    timeline_path = DATA_DIR / "backfill" / candidate_id / "timeline.json"
    audit_path = DATA_DIR / "backfill" / candidate_id / "timeline.pre-reprocess.json"
    if not timeline_path.exists() and not audit_path.exists():
        return {"ok": False, "error": "missing_timeline"}
    # Prefer the original pre-reprocess audit artifact when present.
    source_path = audit_path if audit_path.exists() else timeline_path
    timeline = json.loads(source_path.read_text(encoding="utf-8"))
    if not audit_path.exists() and timeline_path.exists():
        audit_path.write_text(json.dumps(timeline, indent=2) + "\n", encoding="utf-8")
    candidates = _load_candidates()
    cand = next((c for c in candidates if c["id"] == candidate_id), {"id": candidate_id, "name": timeline.get("name")})

    rejected = []
    kept = []
    unresolved = []
    # Prefer article-store text when present; otherwise re-evaluate excerpt alone.
    for event in timeline.get("events") or []:
        url = event.get("source_url")
        fp = article_fingerprint(url, title=(event.get("excerpt") or "")[:80])
        article = load_article(fp)
        text = ""
        title = ""
        evidence_level = "headline_only"
        if article and article.get("text") and article.get("evidence_level") in {"full_text", "excerpt"}:
            text = article["text"]
            title = article.get("title") or ""
            evidence_level = article.get("evidence_level")
        else:
            # Excerpt-only re-score — do not invent full text.
            text = event.get("excerpt") or ""
            title = ""
            evidence_level = event.get("evidence_level") or "headline_only"

        fresh = extract_events(
            {
                "title": title,
                "text": text,
                "url": url,
                "published_at": event.get("publication_date") or event.get("event_date"),
                "source": (event.get("extras") or {}).get("source") or "reprocess",
            },
            [cand],
        )
        matching = [e for e in fresh if e.event_type == event.get("event_type")]
        if not matching and event.get("event_type") in CALENDAR_EVENT_TYPES:
            rejected.append({**event, "rejection_reason": "nlp_v5_rejected_false_positive", "quarantined": True})
            continue
        if not matching and event.get("event_type") not in {
            "formal_presidential_announcement",
            "decision_not_to_run",
            "exploratory_committee",
            "expression_of_interest",
            "campaign_staff_hire",
            "decision_deadline",
            "endorsement",
            "historical_campaign_reference",
            "unverified_speculation",
            "fec_registration",
        }:
            rejected.append({**event, "rejection_reason": "unsupported_or_rejected", "quarantined": True})
            continue
        # Keep if improved NLP still emits the type, or for non-calendar candidate signals
        # when excerpt still matches under v5 for a related type.
        row = dict(event)
        row["evidence_level"] = evidence_level
        row["nlp_rule_version"] = RULES
        row["reprocessedAt"] = _utc_now()
        if matching:
            row["verification_bucket"] = classify_extraction(matching[0].to_dict())
            kept.append(row)
        else:
            # Re-extract whatever v5 finds from the same text; drop old type if none.
            if fresh:
                for e in fresh:
                    d = e.to_dict()
                    d["candidateId"] = candidate_id if d.get("event_type") not in CALENDAR_EVENT_TYPES else d.get("candidate_id")
                    d["evidence_level"] = evidence_level
                    d["verification_bucket"] = classify_extraction(d)
                    if d["verification_bucket"] in {"rejected", "speculative", "historical_reference"}:
                        unresolved.append(d)
                    else:
                        kept.append(d)
            else:
                rejected.append({**event, "rejection_reason": "no_v5_match", "quarantined": True})

    kept, dupes = dedupe_syndicated(kept)
    buckets = partition_events(kept)
    verified = buckets.get("verified") or []
    provisional = buckets.get("provisional") or []
    features = _recompute_features(verified, cand)

    timeline_out = {
        **timeline,
        "status": "partial",
        "reprocessedAt": _utc_now(),
        "nlpRuleVersion": RULES,
        "eventCount": len(kept),
        "events": kept[:500],
        "quarantinedEvents": rejected[:500],
        "rejectedExtractions": len(rejected),
        "unresolvedEvents": len(unresolved),
        "duplicatesRemoved": dupes,
        "features": features,
        "note": (
            "Legacy timeline reprocessed with pef-nlp-rules-v5. Quarantined false positives "
            "are retained for audit but excluded from production features. "
            "Original artifact: timeline.pre-reprocess.json"
        ),
    }
    timeline_path.write_text(json.dumps(timeline_out, indent=2) + "\n", encoding="utf-8")
    # Write quarantine file
    qpath = DATA_DIR / "backfill" / candidate_id / "quarantined-events.json"
    qpath.write_text(
        json.dumps({"updatedAt": _utc_now(), "count": len(rejected), "events": rejected}, indent=2) + "\n",
        encoding="utf-8",
    )
    pef_log(
        f"Reprocessed {candidate_id}: kept={len(kept)} rejected={len(rejected)} "
        f"verified={len(verified)} provisional={len(provisional)}"
    )
    return {
        "ok": True,
        "kept": len(kept),
        "rejected": len(rejected),
        "verified": len(verified),
        "provisional": len(provisional),
        "unresolved": len(unresolved),
        "features": features,
    }


def _fetch_task_articles(task: dict[str, Any], *, config: PefConfig) -> tuple[list[dict], dict | None]:
    """Return (articles, error_info)."""
    source = task.get("source")
    query = task.get("query") or ""
    if source == "gdelt":
        cool = is_cooling_down("gdelt")
        if cool:
            return [], {"quota": True, "error": f"cooldown until {cool.get('until')}"}
        try:
            throttle_wait("gdelt", min_interval=1.25)
            rows = fetch_gdelt_docs(
                query.replace('"', ""),
                maxrecords=25,
                start=task.get("windowStart"),
                end=task.get("windowEnd"),
            )
            mark_success("gdelt")
            articles = []
            for row in rows:
                published = row.get("seendate") or row.get("published_at")
                if published and len(str(published)) >= 8 and "-" not in str(published):
                    raw = str(published)
                    published = f"{raw[0:4]}-{raw[4:6]}-{raw[6:8]}"
                articles.append(
                    {
                        "title": row.get("title") or "",
                        "url": row.get("url"),
                        "published_at": published,
                        "source": "gdelt",
                    }
                )
            return articles, None
        except Exception as error:
            retry_after = parse_retry_after(error)
            if retry_after or "429" in str(error):
                mark_rate_limited("gdelt", retry_after=retry_after, reason=str(error))
                return [], {"quota": True, "error": str(error)}
            return [], {"error": str(error)}

    if source == "mediacloud":
        if not mediacloud_configured():
            return [], {"error": "MEDIACLOUD_API_KEY not set"}
        if quota_exhausted():
            return [], {"quota": True, "error": "mediacloud provider quota cooldown"}
        remaining = weekly_remaining("mediacloud", int(getattr(config, "mediacloud_weekly_budget", 500) or 500))
        if remaining <= 0:
            mark_rate_limited("mediacloud", retry_after=3600, reason="weekly_budget_exhausted")
            return [], {"quota": True, "error": "weekly budget exhausted"}
        cool = is_cooling_down("mediacloud")
        if cool:
            return [], {"quota": True, "error": f"cooldown until {cool.get('until')}"}
        try:
            throttle_wait("mediacloud", min_interval=1.0)
            mc = fetch_mediacloud_stories(
                query,
                start=task.get("windowStart"),
                end=task.get("windowEnd"),
                max_pages=1,
                weekly_budget=int(getattr(config, "mediacloud_weekly_budget", 500) or 500),
                max_per_run=int(getattr(config, "mediacloud_max_calls_per_run", 40) or 40),
            )
            if mc.get("quota") or mc.get("skipped"):
                mark_rate_limited("mediacloud", retry_after=3600, reason=str(mc.get("reason") or mc.get("error")))
                return [], {"quota": True, "error": mc.get("reason") or mc.get("error")}
            mark_success("mediacloud")
            return [
                {
                    "title": s.get("title") or "",
                    "url": s.get("url"),
                    "published_at": s.get("published_at"),
                    "source": "mediacloud",
                }
                for s in (mc.get("stories") or [])
            ], None
        except Exception as error:
            mark_rate_limited("mediacloud", retry_after=parse_retry_after(error), reason=str(error))
            return [], {"quota": True, "error": str(error)}

    return [], {"error": f"unknown_source:{source}"}


def _process_articles_for_task(
    task: dict[str, Any],
    articles: list[dict],
    *,
    candidates: list[dict],
    queue: dict[str, Any],
    budget: ExecutionBudget,
) -> dict[str, Any]:
    cand_id = task.get("candidateId")
    cand = next((c for c in candidates if c["id"] == cand_id), None)
    focus = [cand] if cand else candidates
    processed = int(task.get("articlesProcessed") or 0)
    fps = list(task.get("articleFingerprints") or [])
    new_events: list[dict] = []
    cached_reused = 0
    retrieved = 0
    already = set(fps)

    for article in articles:
        if not budget.can_start_research_task(20):
            break
        url = normalize_url(article.get("url"))
        title = article.get("title") or ""
        fp = article_fingerprint(url, title=title)
        if fp in already and queue.get("articleProgress", {}).get(fp, {}).get("nlpRuleVersion") == NLP_RULE_VERSION:
            cached_reused += 1
            continue

        stored = load_article(fp)
        if stored and stored.get("text") and stored.get("evidence_level") in {"full_text", "excerpt"}:
            body = stored["text"]
            evidence_level = stored["evidence_level"]
            cached_reused += 1
        else:
            fetched = fetch_article_text(url, title_fallback=title, timeout=12)
            body = fetched.get("text") or title
            evidence_level = fetched.get("evidence_level") or "headline_only"
            retrieved += 1
            stored = save_article(
                {
                    "fingerprint": fp,
                    "url": url,
                    "title": title,
                    "text": body if evidence_level in {"full_text", "excerpt"} else "",
                    "evidence_level": evidence_level,
                    "published_at": article.get("published_at"),
                    "source": article.get("source"),
                    "candidateId": cand_id,
                }
            )

        # Cheap relevance filter before NLP when focused on one candidate.
        if cand and cand.get("name"):
            blob = f"{title} {body[:2000]}".lower()
            name = cand["name"].lower()
            last = name.split()[-1] if name else ""
            if last and last not in blob and "presidential" not in blob and "primary" not in blob:
                already.add(fp)
                continue

        extracted = extract_events(
            {
                "title": title,
                "text": body or title,
                "url": url,
                "published_at": article.get("published_at"),
                "source": article.get("source"),
            },
            focus,
        )
        extractions = []
        for e in extracted:
            row = e.to_dict()
            row["evidence_level"] = evidence_level
            row["verification_bucket"] = classify_extraction(row)
            # Do not stamp focused candidate onto calendar events lacking candidate match.
            if row.get("event_type") in CALENDAR_EVENT_TYPES and not row.get("candidate_id"):
                row["layer"] = "calendar"
            elif cand_id and not row.get("candidate_id") and row.get("event_type") not in CALENDAR_EVENT_TYPES:
                # Only attach if sentence matched somehow; leave unmatched national.
                pass
            extractions.append(row)
            new_events.append(row)

        save_article(
            {
                **(stored or {}),
                "fingerprint": fp,
                "candidateId": cand_id,
                "extractions": extractions,
                "nlpRuleVersion": NLP_RULE_VERSION,
            }
        )
        queue.setdefault("articleProgress", {})[fp] = {
            "status": "processed",
            "nlpRuleVersion": NLP_RULE_VERSION,
            "needsReprocess": False,
            "candidateId": cand_id,
            "processedAt": _utc_now(),
        }
        already.add(fp)
        fps.append(fp)
        processed += 1

    return {
        "events": new_events,
        "articlesProcessed": processed,
        "articleFingerprints": list(dict.fromkeys(fps)),
        "cachedReused": cached_reused,
        "retrieved": retrieved,
    }


def run_research(*, budget: ExecutionBudget | None = None, config: PefConfig | None = None) -> dict[str, Any]:
    """Execute fair, budgeted research; always leaves a publishable partial state."""
    ensure_directories()
    config = config or PefConfig.load()
    budget = budget or ExecutionBudget.from_env()
    pef_log(f"Historical research budget: {budget.research_seconds / 60:.0f} minutes")
    pef_log("Resuming existing research checkpoints")

    migrate_legacy_research()
    # Reprocess Vance once if quarantine file missing.
    qpath = DATA_DIR / "backfill" / "jd-vance" / "quarantined-events.json"
    if (DATA_DIR / "backfill" / "jd-vance" / "timeline.json").exists() and not qpath.exists():
        reprocess_legacy_events("jd-vance")

    queue = load_queue()
    reset_n = reset_interrupted(queue)
    if reset_n:
        pef_log(f"Marked {reset_n} interrupted running tasks for retry")

    candidates = _load_candidates()
    as_of = _utc_now()[:10]
    created = build_research_tasks(
        queue,
        candidates=candidates,
        backfill_start=config.backfill_start_date,
        as_of=as_of,
        include_historical=True,
    )
    save_queue(queue)
    pef_log(f"Queue ready: +{created} new tasks; pending={queue.get('stats', {}).get('tasksPending')}")

    stats = {
        "tasksAttempted": 0,
        "tasksCompleted": 0,
        "articlesRetrieved": 0,
        "cachedArticlesReused": 0,
        "eventsExtracted": 0,
        "rateLimitedSkips": 0,
    }
    all_new_events: list[dict] = []

    while budget.can_start_research_task(40):
        state = load_source_state()
        cooling = {s for s, b in (state.get("sources") or {}).items() if is_cooling_down(s, state)}
        batch = select_next_tasks(queue, limit=1, cooling_sources=cooling)
        if not batch:
            pef_log("No eligible research tasks remaining (or all sources cooling down)")
            break
        task = batch[0]
        tid = task["taskId"]
        mark_task(queue, tid, status="running")
        save_queue(queue)
        stats["tasksAttempted"] += 1
        owner = task.get("candidateId") or task.get("party") or task.get("layer")
        pef_log(
            f"Task {stats['tasksAttempted']}: {owner} / {task.get('source')} "
            f"{task.get('windowStart')}→{task.get('windowEnd')} "
            f"(research remaining {budget.remaining_research()/60:.1f}m)"
        )

        articles, err = _fetch_task_articles(task, config=config)
        if err:
            if err.get("quota"):
                stats["rateLimitedSkips"] += 1
                mark_task(queue, tid, status="rate_limited", lastError=err.get("error"), retries=int(task.get("retries") or 0) + 1)
                pef_log(f"{task.get('source')} rate limited; switching sources")
            else:
                mark_task(queue, tid, status="failed", lastError=err.get("error"), retries=int(task.get("retries") or 0) + 1)
            save_queue(queue)
            continue

        result = _process_articles_for_task(task, articles, candidates=candidates, queue=queue, budget=budget)
        stats["articlesRetrieved"] += result["retrieved"]
        stats["cachedArticlesReused"] += result["cachedReused"]
        stats["eventsExtracted"] += len(result["events"])
        all_new_events.extend(result["events"])

        # Incomplete article batch → interrupted so remaining articles resume later.
        if result["articlesProcessed"] < len(articles) and not budget.can_start_research_task(20):
            mark_task(
                queue,
                tid,
                status="interrupted",
                articlesProcessed=result["articlesProcessed"],
                articlesTotal=len(articles),
                articleFingerprints=result["articleFingerprints"],
            )
            pef_log("Research budget reached mid-task; saving article progress")
            save_queue(queue)
            break

        mark_task(
            queue,
            tid,
            status="complete",
            articlesProcessed=result["articlesProcessed"],
            articlesTotal=len(articles),
            articleFingerprints=result["articleFingerprints"],
        )
        stats["tasksCompleted"] += 1
        save_queue(queue)

        if stats["tasksCompleted"] % 5 == 0:
            pef_log(
                f"Progress: tasks completed={stats['tasksCompleted']} "
                f"articles retrieved={stats['articlesRetrieved']} "
                f"cached reused={stats['cachedArticlesReused']} "
                f"events extracted={stats['eventsExtracted']}"
            )
            try:
                from pathlib import Path

                from .publish_progress import maybe_commit_research_progress

                maybe_commit_research_progress(
                    Path(__file__).resolve().parents[4],
                    message=f"PEF research checkpoint ({stats['tasksCompleted']} tasks)",
                )
            except Exception:
                pass

    # Persist developments from this run + reprocessed timelines.
    _publish_events_and_features(candidates, all_new_events)

    save_queue(queue)
    pending = int((queue.get("stats") or {}).get("tasksPending") or 0)
    research = load_research_state()
    research["status"] = "partial" if pending > 0 or budget.research_exhausted() else "complete"
    research["summary"] = {
        **(research.get("summary") or {}),
        **stats,
        "queue": queue.get("stats"),
        "budget": budget.snapshot(),
        "coverageNote": (
            "Research budget exhausted; progress persisted for resume"
            if budget.research_exhausted() or pending > 0
            else "Research pass finished eligible work"
        ),
    }
    research["updatedAt"] = _utc_now()
    save_research_state(research)
    pef_log(
        f"Research pass done: completed={stats['tasksCompleted']} "
        f"pending={queue.get('stats', {}).get('tasksPending')} "
        f"budget_exhausted={budget.research_exhausted()}"
    )
    return {"ok": True, "stats": stats, "budget": budget.snapshot(), "researchStatus": research["status"]}


def _publish_events_and_features(candidates: list[dict], new_events: list[dict]) -> None:
    # Merge events from all candidate timelines + new events.
    all_events: list[dict] = list(new_events)
    for cand in candidates:
        path = DATA_DIR / "backfill" / cand["id"] / "timeline.json"
        if not path.exists():
            continue
        timeline = json.loads(path.read_text(encoding="utf-8"))
        # Skip quarantined.
        for event in timeline.get("events") or []:
            row = dict(event)
            row.setdefault("candidateId", cand["id"])
            row.setdefault("candidateName", cand.get("name"))
            all_events.append(row)

    all_events, dupes = dedupe_syndicated(all_events)
    buckets = partition_events(all_events)
    verified = buckets.get("verified") or []
    events_path = DATA_DIR / "events" / "verified-developments.json"
    events_path.parent.mkdir(parents=True, exist_ok=True)
    events_path.write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "count": len(verified),
                "events": verified[:2000],
                "note": "verification_bucket=verified only",
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (DATA_DIR / "events" / "developments-all.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "buckets": {k: len(v) for k, v in buckets.items()},
                "duplicatesRemoved": dupes,
                "events": {k: v[:500] for k, v in buckets.items()},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    # Update pool features from verified+provisional only.
    pool_path = DATA_DIR / "candidates" / "2028-pool.json"
    if pool_path.exists():
        pool = json.loads(pool_path.read_text(encoding="utf-8"))
        by_cand: dict[str, list] = {}
        for event in buckets.get("verified") or []:
            cid = event.get("candidateId") or event.get("candidate_id")
            if cid:
                by_cand.setdefault(cid, []).append(event)
        for row in pool.get("candidates") or []:
            # Prefer timeline features recomputed after NLP reprocess (verified-only).
            tpath = DATA_DIR / "backfill" / row["id"] / "timeline.json"
            if tpath.exists():
                t = json.loads(tpath.read_text(encoding="utf-8"))
                if t.get("features") is not None and t.get("reprocessedAt"):
                    row["features"] = t["features"]
                    continue
            row["features"] = _recompute_features(by_cand.get(row["id"]) or [], row)
        pool["updatedAt"] = _utc_now()
        pool_path.write_text(json.dumps(pool, indent=2) + "\n", encoding="utf-8")
