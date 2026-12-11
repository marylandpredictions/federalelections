"""Budgeted, resumable PEF research runner."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from typing import Any

from .. import NLP_RULE_VERSION
from ..config import DATA_DIR, PefConfig, ensure_directories
from ..events.store import upsert_events
from ..events.verification import classify_extraction, dedupe_syndicated, partition_events
from ..events.verify_queue import enqueue_provisional, process_verification_batch
from ..ingest import quota_ledger
from ..ingest.article_text import fetch_article_text
from ..ingest.mediacloud import (
    fetch_mediacloud_stories,
    mediacloud_configured,
    mediacloud_enabled,
    quota_exhausted,
)
from ..ingest.official_monitor import monitor_official_page
from ..ingest.rate_limit import (
    is_cooling_down,
    load_source_state,
    mark_rate_limited,
    mark_success,
    parse_retry_after,
    throttle_wait,
)
from ..ingest.rss_fetch import fetch_feed_conditional, mark_urls_processed
from ..ingest.source_registry import enabled_sources, load_registry, public_health_summary, record_attempt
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
from .manifests import (
    create_manifest_from_search,
    load_manifest,
    manifest_complete_for_task,
    pending_articles,
    set_article_status,
)
from .queue import (
    import_vance_progress,
    load_queue,
    mark_task,
    reset_interrupted,
    save_queue,
)
from .scheduler import (
    build_research_tasks,
    coverage_stats,
    disabled_publisher_ids,
    retire_disabled_publisher_tasks,
    select_next_tasks,
    _publisher_id,
)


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
        if event.get("diagnosticHarness") and not event.get("productionDiscovery"):
            continue
        if event.get("supersededBy"):
            continue
        if (event.get("event_type") or "") in CALENDAR_EVENT_TYPES:
            continue  # calendar context is not a candidate readiness spike
        # Deduplicate by stable claim fingerprint so merged duplicates cannot stack.
        from ..events.integrity import claim_fingerprint

        key = event.get("claimFingerprint") or claim_fingerprint(event)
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

    if source == "rss":
        feed_id = task.get("feedId") or query
        # Per-publisher cooldown — never cool the whole RSS family for one feed.
        cool = is_cooling_down(f"pub:{feed_id}")
        if cool:
            return [], {
                "skipped": True,
                "publisherCooldown": True,
                "error": f"{feed_id} cooldown until {cool.get('until')}",
                "httpRequest": False,
            }
        registry = load_registry()
        feed = (registry.get("sources") or {}).get(feed_id)
        if not feed:
            feeds = {f["id"]: f for f in enabled_sources(method="rss")}
            feed = feeds.get(feed_id)
        if not feed:
            return [], {"error": f"unknown_rss_feed:{feed_id}", "httpRequest": False}
        if feed.get("enabled") is False:
            return [], {"disabled": True, "error": f"{feed_id} disabled", "httpRequest": False}
        reserved = quota_ledger.reserve("rss", 1)
        if not reserved.get("ok"):
            return [], {"quota": True, "error": reserved.get("reason") or "rss_budget", "httpRequest": False}
        try:
            result = fetch_feed_conditional(feed, limit=40)
        except Exception as error:
            quota_ledger.commit_attempt("rss", reserved=1, success=False)
            record_attempt(feed_id, success=False, error=str(error), cooldown_seconds=300)
            mark_rate_limited(f"pub:{feed_id}", retry_after=300, reason=str(error))
            return [], {"error": str(error), "httpRequest": True}
        task["_fetchMeta"] = {
            "outcome": result.get("outcome"),
            "status": result.get("status"),
            "notModified": result.get("notModified"),
            "newCount": result.get("newCount"),
            "pendingCount": result.get("pendingCount"),
            "httpRequest": result.get("httpRequest", True),
        }
        if not result.get("ok"):
            quota_ledger.commit_attempt("rss", reserved=1, success=False)
            status = result.get("status")
            # Publisher-specific cooldown only — do not mark_rate_limited("rss").
            retry = 1800 if status in {429, 503} else (86400 if status == 404 else 3600 if status == 403 else 300)
            mark_rate_limited(f"pub:{feed_id}", retry_after=retry, reason=str(result.get("error")))
            return [], {
                "error": result.get("error") or "rss_fetch_failed",
                "quota": status in {429, 503},
                "httpRequest": True,
                "status": status,
            }
        quota_ledger.commit_attempt("rss", reserved=1, success=True)
        items = [i for i in (result.get("items") or []) if i.get("isNew") or i.get("url")]
        # Deduplicate by URL while preserving order.
        seen = set()
        uniq = []
        for item in items:
            u = item.get("url")
            if u and u in seen:
                continue
            if u:
                seen.add(u)
            uniq.append(item)
        return uniq, None

    if source == "official":
        page_id = task.get("feedId") or query
        cool = is_cooling_down(f"pub:{page_id}")
        if cool:
            return [], {
                "skipped": True,
                "publisherCooldown": True,
                "error": f"{page_id} cooldown until {cool.get('until')}",
                "httpRequest": False,
            }
        registry = load_registry()
        page = (registry.get("sources") or {}).get(page_id)
        if not page:
            pages = {p["id"]: p for p in enabled_sources(method="page_monitor")}
            page = pages.get(page_id)
        if not page:
            return [], {"error": f"unknown_official_page:{page_id}", "httpRequest": False}
        if page.get("enabled") is False:
            return [], {"disabled": True, "error": f"{page_id} disabled", "httpRequest": False}
        reserved = quota_ledger.reserve("official", 1)
        if not reserved.get("ok"):
            return [], {"quota": True, "error": reserved.get("reason") or "official_budget", "httpRequest": False}
        try:
            result = monitor_official_page(page)
        except Exception as error:
            quota_ledger.commit_attempt("official", reserved=1, success=False)
            record_attempt(page_id, success=False, error=str(error), cooldown_seconds=600)
            mark_rate_limited(f"pub:{page_id}", retry_after=600, reason=str(error))
            return [], {"error": str(error), "httpRequest": True}
        task["_fetchMeta"] = {
            "outcome": "unchanged" if not result.get("changed") else "changed",
            "changed": result.get("changed"),
            "httpRequest": True,
        }
        if not result.get("ok"):
            quota_ledger.commit_attempt("official", reserved=1, success=False)
            err = str(result.get("error") or "")
            retry = 3600 if "403" in err else (1800 if "429" in err or "503" in err else 600)
            mark_rate_limited(f"pub:{page_id}", retry_after=retry, reason=err)
            return [], {"error": result.get("error") or "official_monitor_failed", "httpRequest": True}
        quota_ledger.commit_attempt("official", reserved=1, success=True)
        return list(result.get("items") or []), None

    if source == "gdelt":
        cool = is_cooling_down("gdelt")
        if cool:
            return [], {"quota": True, "error": f"cooldown until {cool.get('until')}"}
        reserved = quota_ledger.reserve("gdelt", 1)
        if not reserved.get("ok"):
            mark_rate_limited("gdelt", retry_after=600, reason=str(reserved.get("reason")))
            return [], {"quota": True, "error": reserved.get("reason") or "gdelt_budget"}
        try:
            throttle_wait("gdelt", min_interval=2.0)
            rows = fetch_gdelt_docs(
                query.replace('"', ""),
                maxrecords=25,
                start=task.get("windowStart"),
                end=task.get("windowEnd"),
            )
            quota_ledger.commit_attempt("gdelt", reserved=1, success=True)
            mark_success("gdelt")
            record_attempt("gdelt", success=True, relevant_articles=len(rows or []))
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
            # Failed attempts still count — GDELT 429s consume operational budget.
            quota_ledger.commit_attempt("gdelt", reserved=1, success=False)
            record_attempt("gdelt", success=False, error=str(error), cooldown_seconds=1800)
            retry_after = parse_retry_after(error) or (1800 if "429" in str(error) else None)
            if retry_after or "429" in str(error):
                mark_rate_limited("gdelt", retry_after=retry_after or 1800, reason=str(error))
                return [], {"quota": True, "error": str(error)}
            return [], {"error": str(error)}

    if source == "mediacloud":
        if not mediacloud_enabled(config):
            return [], {"disabled": True, "error": "Media Cloud disabled (PEF_MEDIACLOUD_ENABLED)"}
        if not mediacloud_configured():
            return [], {"error": "MEDIACLOUD_API_KEY not set"}
        if quota_exhausted():
            return [], {"quota": True, "error": "mediacloud provider quota cooldown"}
        cool = is_cooling_down("mediacloud")
        if cool:
            return [], {"quota": True, "error": f"cooldown until {cool.get('until')}"}
        rem = quota_ledger.remaining("mediacloud")
        if not rem.get("allowed"):
            mark_rate_limited("mediacloud", retry_after=3600, reason="weekly_or_run_budget_exhausted")
            return [], {"quota": True, "error": "Media Cloud budget exhausted or cooling"}
        try:
            throttle_wait("mediacloud", min_interval=2.0)
            mc = fetch_mediacloud_stories(
                query,
                start=task.get("windowStart"),
                end=task.get("windowEnd"),
                max_pages=1,
                weekly_budget=int(getattr(config, "mediacloud_weekly_budget", 50) or 50),
                max_per_run=int(getattr(config, "mediacloud_max_calls_per_run", 5) or 5),
                config=config,
            )
            if mc.get("disabled"):
                return [], {"disabled": True, "error": mc.get("reason")}
            if mc.get("quota") or mc.get("skipped"):
                mark_rate_limited("mediacloud", retry_after=3600, reason=str(mc.get("reason") or mc.get("error")))
                return [], {"quota": True, "error": mc.get("reason") or mc.get("error"), "mc": mc}
            mark_success("mediacloud")
            task["_searchMeta"] = {
                "paginationToken": mc.get("paginationToken"),
                "paginationComplete": mc.get("paginationComplete", True),
                "callsUsed": mc.get("callsUsed") or 0,
                "fromCache": mc.get("fromCache") or False,
            }
            return [
                {
                    "title": s.get("title") or "",
                    "url": s.get("url"),
                    "published_at": s.get("published_at"),
                    "source": "mediacloud",
                    "media_name": s.get("media_name"),
                    "raw_id": s.get("raw_id"),
                }
                for s in (mc.get("stories") or [])
            ], None
        except Exception as error:
            mark_rate_limited("mediacloud", retry_after=parse_retry_after(error), reason=str(error))
            return [], {"quota": True, "error": str(error)}

    return [], {"error": f"unknown_source:{source}"}


def _screen_headline(title: str, cand: dict | None) -> str | None:
    """Return rejection reason if headline is obviously irrelevant; else None.

    National/RSS tasks pass cand=None — retain presidential-cycle cues without requiring
    an explicit year token when surrounding context is present.
    """
    blob = (title or "").lower()
    if not blob:
        return "missing_title"
    # Reject clear non-presidential noise early.
    noise = ("sports", "recipe", "horoscope", "crossword", "box score", "nfl ", "nba ", "mlb ")
    if any(n in blob for n in noise) and "presidential" not in blob and "2028" not in blob:
        return "irrelevant_topic"
    presidential = any(
        k in blob
        for k in (
            "presidential",
            "president",
            "2028",
            "candidacy",
            "primary",
            "campaign",
            "white house",
            "exploratory",
            "nomination",
            "running for",
            "will not run",
            "rules out",
            "shuts the door",
        )
    )
    if cand and cand.get("name"):
        name = cand["name"].lower()
        last = name.split()[-1] if name else ""
        aliases = [a.lower() for a in (cand.get("aliases") or [])]
        name_hit = (last and last in blob) or any(a and a in blob for a in aliases) or (name and name in blob)
        if not name_hit and not presidential:
            return "irrelevant_no_candidate_or_presidential"
        return None
    # National feed: keep when presidential-cycle cues present; otherwise soft-keep
    # for NLP (false negatives are costlier than a cheap extract miss).
    if presidential:
        return None
    return None


def _process_articles_for_task(
    task: dict[str, Any],
    articles: list[dict],
    *,
    candidates: list[dict],
    queue: dict[str, Any],
    budget: ExecutionBudget,
    manifest: dict[str, Any] | None = None,
) -> dict[str, Any]:
    cand_id = task.get("candidateId")
    cand = next((c for c in candidates if c["id"] == cand_id), None)
    focus = [cand] if cand else candidates
    processed = int(task.get("articlesProcessed") or 0)
    fps = list(task.get("articleFingerprints") or [])
    new_events: list[dict] = []
    cached_reused = 0
    retrieved = 0
    irrelevant = 0
    duplicates = 0
    already = set(fps)

    # Prefer pending rows from durable manifest (resume without re-search).
    work_list = pending_articles(manifest) if manifest else articles
    if manifest and not work_list and manifest.get("searchRequestCompleted"):
        return {
            "events": [],
            "articlesProcessed": processed,
            "articleFingerprints": list(dict.fromkeys(fps)),
            "cachedReused": 0,
            "retrieved": 0,
            "irrelevant": 0,
            "duplicates": 0,
            "manifestComplete": manifest_complete_for_task(manifest),
        }

    for article in work_list:
        if not budget.can_start_research_task(20):
            break
        url = normalize_url(article.get("url"))
        title = article.get("title") or ""
        fp = article_fingerprint(url, title=title)

        # Stage 2 — metadata relevance screening before body fetch.
        screen_reason = _screen_headline(title, cand)
        if screen_reason:
            irrelevant += 1
            if manifest:
                set_article_status(manifest, url=url, fingerprint=fp, status="irrelevant", reason=screen_reason)
            queue.setdefault("articleProgress", {})[fp] = {
                "status": "irrelevant",
                "reason": screen_reason,
                "candidateId": cand_id,
                "processedAt": _utc_now(),
            }
            already.add(fp)
            fps.append(fp)
            processed += 1
            continue

        if fp in already and queue.get("articleProgress", {}).get(fp, {}).get("nlpRuleVersion") == NLP_RULE_VERSION:
            duplicates += 1
            cached_reused += 1
            if manifest:
                set_article_status(manifest, url=url, fingerprint=fp, status="duplicate")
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
            if evidence_level in {"unavailable", "inaccessible"} or fetched.get("error"):
                if manifest:
                    set_article_status(
                        manifest,
                        url=url,
                        fingerprint=fp,
                        status="inaccessible",
                        reason=str(fetched.get("error") or evidence_level),
                    )
                processed += 1
                continue
            retrieved += 1
            # Public store: metadata + short excerpt only (no full copyrighted body).
            stored = save_article(
                {
                    "fingerprint": fp,
                    "url": url,
                    "title": title,
                    "text": body,
                    "evidence_level": evidence_level,
                    "published_at": article.get("published_at"),
                    "source": article.get("source"),
                    "candidateId": cand_id,
                },
                allow_full_text=False,
            )
            # NLP may still use in-memory body this run.
            body = body or title

        # Secondary relevance on body snippet.
        if cand and cand.get("name"):
            blob = f"{title} {body[:2000]}".lower()
            name = cand["name"].lower()
            last = name.split()[-1] if name else ""
            if last and last not in blob and "presidential" not in blob and "primary" not in blob:
                irrelevant += 1
                if manifest:
                    set_article_status(manifest, url=url, fingerprint=fp, status="irrelevant", reason="body_screen")
                already.add(fp)
                fps.append(fp)
                processed += 1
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
            if row.get("event_type") in CALENDAR_EVENT_TYPES and not row.get("candidate_id"):
                row["layer"] = "calendar"
            extractions.append(row)
            new_events.append(row)

        save_article(
            {
                **(stored or {}),
                "fingerprint": fp,
                "candidateId": cand_id,
                "extractions": extractions,
                "nlpRuleVersion": NLP_RULE_VERSION,
            },
            allow_full_text=False,
        )
        queue.setdefault("articleProgress", {})[fp] = {
            "status": "processed",
            "nlpRuleVersion": NLP_RULE_VERSION,
            "needsReprocess": False,
            "candidateId": cand_id,
            "processedAt": _utc_now(),
        }
        if manifest:
            set_article_status(manifest, url=url, fingerprint=fp, status="processed")
        already.add(fp)
        fps.append(fp)
        processed += 1

    complete = manifest_complete_for_task(manifest) if manifest else processed >= len(articles)
    return {
        "events": new_events,
        "articlesProcessed": processed,
        "articleFingerprints": list(dict.fromkeys(fps)),
        "cachedReused": cached_reused,
        "retrieved": retrieved,
        "irrelevant": irrelevant,
        "duplicates": duplicates,
        "manifestComplete": complete,
        "articlesTotal": len((manifest or {}).get("articles") or articles),
    }


def run_research(*, budget: ExecutionBudget | None = None, config: PefConfig | None = None) -> dict[str, Any]:
    """Execute fair, budgeted research; always leaves a publishable partial state."""
    ensure_directories()
    config = config or PefConfig.load()
    budget = budget or ExecutionBudget.from_env()
    quota_ledger.reset_run_counters()
    pef_log(f"Historical research budget: {budget.research_seconds / 60:.0f} minutes")
    pef_log("Resuming existing research checkpoints")
    if not mediacloud_enabled(config):
        pef_log("Media Cloud ingestion paused (PEF_MEDIACLOUD_ENABLED unset/false)")

    migrate_legacy_research()
    try:
        from .recover_pending import recover_seen_into_pending, seed_validation_urls

        recovered = recover_seen_into_pending()
        seeded = seed_validation_urls()
        if recovered.get("recovered") or seeded.get("seeded"):
            pef_log(
                f"Recovered unprocessed feed URLs: recovered={recovered.get('recovered')} "
                f"seeded={seeded.get('seeded')}"
            )
    except Exception as error:  # noqa: BLE001
        pef_log(f"Feed pending recovery skipped: {error}")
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
        enable_mediacloud=mediacloud_enabled(config),
    )
    retired_disabled = retire_disabled_publisher_tasks(queue)
    if retired_disabled.get("retired"):
        pef_log(
            f"Retired {retired_disabled['retired']} tasks for disabled publishers "
            f"{retired_disabled.get('disabledPublishers')}"
        )
    save_queue(queue)
    pef_log(f"Queue ready: +{created} new tasks; pending={queue.get('stats', {}).get('tasksPending')}")

    stats = {
        # tasksAttempted/researchAttempts = real fetch/process work (not scheduler skips)
        "tasksAttempted": 0,
        "researchAttempts": 0,
        "schedulerSelections": 0,
        "tasksCompleted": 0,
        "tasksSkipped": 0,
        "schedulerSkips": 0,
        "httpRequests": 0,
        "httpNotModified": 0,
        "httpFailures": 0,
        "articlesRetrieved": 0,
        "cachedArticlesReused": 0,
        "eventsExtracted": 0,
        "rateLimitedSkips": 0,
        "irrelevantArticles": 0,
        "duplicateArticles": 0,
        "rssTasks": 0,
        "officialTasks": 0,
        "newArticlesDiscovered": 0,
        "mediacloudEnabled": mediacloud_enabled(config),
        "stopReason": None,
    }
    all_new_events: list[dict] = []
    stop_reason = None
    run_excluded_publishers: set[str] = set()
    run_excluded_tasks: set[str] = set()
    consecutive_scheduler_skips = 0

    while budget.can_start_research_task(40):
        state = load_source_state()
        cooling = set()
        cooling_publishers = set()
        for sid, bucket in (state.get("sources") or {}).items():
            if not is_cooling_down(sid, state):
                continue
            if str(sid).startswith("pub:"):
                cooling_publishers.add(str(sid)[4:])
            else:
                # Only family-level cool for index APIs — never rss/official families.
                if sid in {"gdelt", "mediacloud"}:
                    cooling.add(sid)
        if not mediacloud_enabled(config):
            cooling.add("mediacloud")
        if not quota_ledger.source_enabled("gdelt"):
            cooling.add("gdelt")
        registry = load_registry()
        disabled_pubs = disabled_publisher_ids(registry)
        # Registry publisher cooldowns.
        for row in (registry.get("sources") or {}).values():
            cool_until = row.get("cooldownUntil")
            if cool_until and row.get("id"):
                try:
                    if datetime.fromisoformat(str(cool_until).replace("Z", "+00:00")) > datetime.now(timezone.utc):
                        cooling_publishers.add(row["id"])
                except ValueError:
                    pass
        batch = select_next_tasks(
            queue,
            limit=1,
            cooling_sources=cooling,
            cooling_publishers=cooling_publishers,
            disabled_publishers=disabled_pubs,
            run_excluded_publishers=run_excluded_publishers,
            run_excluded_tasks=run_excluded_tasks,
        )
        if not batch:
            pending_any = [
                t
                for t in (queue.get("tasks") or {}).values()
                if t.get("status") in {"pending", "interrupted", "failed", "rate_limited"}
            ]
            live_pending = [t for t in pending_any if t.get("source") in {"rss", "official"}]
            archive_pending = [t for t in pending_any if t.get("source") in {"gdelt", "mediacloud"}]
            if not pending_any:
                stop_reason = "no_eligible_research_tasks"
                pef_log("No eligible research tasks remaining")
            elif archive_pending and (cooling & {"gdelt", "mediacloud"}) and not live_pending:
                stop_reason = "live_monitoring_complete_archive_sources_unavailable"
                pef_log(
                    "Daily/live news checks finished or unavailable; "
                    f"historical/archive research blocked "
                    f"(cooling/disabled={sorted(cooling)}); pending={len(archive_pending)} preserved"
                )
            else:
                stop_reason = "no_eligible_work_remaining_this_run"
                pef_log(
                    f"No eligible work remaining this run "
                    f"(cooling={sorted(cooling)} disabled={sorted(disabled_pubs)[:8]} "
                    f"run_excluded={sorted(run_excluded_publishers)[:8]}); "
                    f"pending={len(pending_any)} preserved"
                )
            break
        task = batch[0]
        tid = task["taskId"]
        stats["schedulerSelections"] += 1
        mark_task(queue, tid, status="running", deferredUntil=None, nextEligibleAt=None)
        save_queue(queue)
        owner = task.get("candidateId") or task.get("party") or task.get("feedId") or task.get("layer")
        pub_id = _publisher_id(task)

        # Resume from durable search manifest when present — do not re-hit the provider.
        manifest = load_manifest(tid)
        articles: list[dict] = []
        if manifest and manifest.get("searchRequestCompleted") and pending_articles(manifest):
            articles = list(manifest.get("articles") or [])
            stats["researchAttempts"] += 1
            stats["tasksAttempted"] += 1
            if task.get("source") == "rss":
                stats["rssTasks"] += 1
            if task.get("source") == "official":
                stats["officialTasks"] += 1
            consecutive_scheduler_skips = 0
            pef_log(
                f"Task {stats['researchAttempts']}: {owner} / {task.get('source')} "
                f"{task.get('windowStart')}→{task.get('windowEnd')} "
                f"(research remaining {budget.remaining_research()/60:.1f}m)"
            )
            pef_log(f"Resuming from search manifest ({len(pending_articles(manifest))} articles pending)")
        else:
            articles, err = _fetch_task_articles(task, config=config)
            fetch_meta = task.get("_fetchMeta") or {}
            if err and (err.get("disabled") or err.get("skipped") or err.get("publisherCooldown")):
                # Do NOT return immediately to bare pending — defer + exclude for this run.
                cool = is_cooling_down(f"pub:{pub_id}") if pub_id else None
                defer_s = 6 * 3600 if err.get("disabled") else 1800
                if cool and cool.get("until"):
                    try:
                        until_dt = datetime.fromisoformat(str(cool["until"]).replace("Z", "+00:00"))
                        defer_s = max(60, int((until_dt - datetime.now(timezone.utc)).total_seconds()))
                    except ValueError:
                        pass
                until = (
                    datetime.now(timezone.utc) + timedelta(seconds=max(60, defer_s))
                ).replace(microsecond=0).isoformat().replace("+00:00", "Z")
                mark_task(
                    queue,
                    tid,
                    status="pending",
                    lastError=err.get("error"),
                    deferredUntil=until,
                    nextEligibleAt=until,
                    skipReason=err.get("error"),
                )
                run_excluded_tasks.add(tid)
                if pub_id:
                    run_excluded_publishers.add(pub_id)
                consecutive_scheduler_skips += 1
                stats["schedulerSkips"] += 1
                stats["tasksSkipped"] += 1
                if consecutive_scheduler_skips <= 5 or consecutive_scheduler_skips % 50 == 0:
                    pef_log(
                        f"Scheduler skip ({consecutive_scheduler_skips}): "
                        f"{task.get('feedId') or task.get('source')}: {err.get('error')}"
                    )
                save_queue(queue)
                if consecutive_scheduler_skips >= 25 and stats["researchAttempts"] == 0:
                    stop_reason = "no_eligible_work_remaining_this_run"
                    pef_log("Repeated scheduler skips with no research attempts; ending research loop")
                    break
                continue
            # Count only real research attempts (eligible fetch/process).
            stats["researchAttempts"] += 1
            stats["tasksAttempted"] += 1
            if task.get("source") == "rss":
                stats["rssTasks"] += 1
            if task.get("source") == "official":
                stats["officialTasks"] += 1
            consecutive_scheduler_skips = 0
            pef_log(
                f"Task {stats['researchAttempts']}: {owner} / {task.get('source')} "
                f"{task.get('windowStart')}→{task.get('windowEnd')} "
                f"(research remaining {budget.remaining_research()/60:.1f}m)"
            )
            if fetch_meta.get("httpRequest"):
                stats["httpRequests"] += 1
            if fetch_meta.get("notModified") or fetch_meta.get("outcome") in {"not_modified", "unchanged_hash"}:
                stats["httpNotModified"] += 1
            if fetch_meta.get("newCount"):
                stats["newArticlesDiscovered"] += int(fetch_meta["newCount"] or 0)
            if err:
                if err.get("quota"):
                    stats["rateLimitedSkips"] += 1
                    src = str(task.get("source") or "unknown")
                    # Family cooldown only for index APIs.
                    if src in {"gdelt", "mediacloud"}:
                        mark_rate_limited(src, retry_after=1800, reason=str(err.get("error") or "quota"))
                    elif pub_id:
                        mark_rate_limited(f"pub:{pub_id}", retry_after=1800, reason=str(err.get("error") or "quota"))
                        run_excluded_publishers.add(pub_id)
                    until = (
                        datetime.now(timezone.utc) + timedelta(seconds=1800)
                    ).replace(microsecond=0).isoformat().replace("+00:00", "Z")
                    mark_task(
                        queue,
                        tid,
                        status="rate_limited",
                        lastError=err.get("error"),
                        retries=int(task.get("retries") or 0) + 1,
                        deferredUntil=until,
                        nextEligibleAt=until,
                    )
                    run_excluded_tasks.add(tid)
                    pef_log(f"{src} rate limited; switching sources")
                else:
                    stats["httpFailures"] += 1
                    until = (
                        datetime.now(timezone.utc) + timedelta(seconds=900)
                    ).replace(microsecond=0).isoformat().replace("+00:00", "Z")
                    mark_task(
                        queue,
                        tid,
                        status="failed",
                        lastError=err.get("error"),
                        retries=int(task.get("retries") or 0) + 1,
                        deferredUntil=until,
                        nextEligibleAt=until,
                    )
                    if pub_id:
                        run_excluded_publishers.add(pub_id)
                    run_excluded_tasks.add(tid)
                    pef_log(
                        f"{task.get('feedId') or task.get('source')} failed: {err.get('error')} "
                        f"(publisher cooldown applied; other sources continue)"
                    )
                save_queue(queue)
                continue
            meta = task.get("_searchMeta") or {}
            manifest = create_manifest_from_search(
                task,
                articles=articles,
                pagination_token=meta.get("paginationToken"),
                pagination_complete=bool(meta.get("paginationComplete", True)),
                search_ok=True,
            )

        # Official/RSS may return zero new items (unchanged) — still a successful check.
        if task.get("source") in {"official", "rss"} and not articles:
            mark_task(queue, tid, status="complete", articlesProcessed=0, articlesTotal=0)
            stats["tasksCompleted"] += 1
            outcome = (task.get("_fetchMeta") or {}).get("outcome") or "empty"
            # Avoid flooding Actions logs with empty official/RSS checks.
            if stats["tasksCompleted"] <= 3 or stats["tasksCompleted"] % 25 == 0:
                pef_log(
                    f"{task.get('feedId') or task.get('source')} ok ({outcome}); "
                    f"0 articles (empty-check #{stats['tasksCompleted']})"
                )
            save_queue(queue)
            continue

        result = _process_articles_for_task(
            task,
            articles,
            candidates=candidates,
            queue=queue,
            budget=budget,
            manifest=manifest,
        )
        stats["articlesRetrieved"] += result["retrieved"]
        stats["cachedArticlesReused"] += result["cachedReused"]
        stats["eventsExtracted"] += len(result["events"])
        stats["irrelevantArticles"] += int(result.get("irrelevant") or 0)
        stats["duplicateArticles"] += int(result.get("duplicates") or 0)
        all_new_events.extend(result["events"])
        # Persist extracted events incrementally so interruption cannot lose work.
        if result["events"]:
            upsert_events(result["events"])
            enqueue_provisional(result["events"])

        # Advance RSS processed/seen only after durable processing of this batch.
        if task.get("source") == "rss" and result.get("manifestComplete"):
            processed_urls = [a.get("url") for a in articles if a.get("url")]
            mark_urls_processed(str(task.get("feedId") or task.get("query")), processed_urls)

        total = int(result.get("articlesTotal") or len(articles))
        if not result.get("manifestComplete") and not budget.can_start_research_task(20):
            mark_task(
                queue,
                tid,
                status="interrupted",
                articlesProcessed=result["articlesProcessed"],
                articlesTotal=total,
                articleFingerprints=result["articleFingerprints"],
            )
            stop_reason = "research_budget_exhausted"
            pef_log("Research budget reached mid-task; search manifest preserved for resume")
            save_queue(queue)
            break

        if result.get("manifestComplete"):
            mark_task(
                queue,
                tid,
                status="complete",
                articlesProcessed=result["articlesProcessed"],
                articlesTotal=total,
                articleFingerprints=result["articleFingerprints"],
            )
            stats["tasksCompleted"] += 1
        else:
            mark_task(
                queue,
                tid,
                status="interrupted",
                articlesProcessed=result["articlesProcessed"],
                articlesTotal=total,
                articleFingerprints=result["articleFingerprints"],
            )
        save_queue(queue)

        if stats["tasksCompleted"] % 5 == 0 and stats["tasksCompleted"]:
            pef_log(
                f"Progress: tasks completed={stats['tasksCompleted']} "
                f"articles retrieved={stats['articlesRetrieved']} "
                f"cached reused={stats['cachedArticlesReused']} "
                f"events extracted={stats['eventsExtracted']}"
            )
            try:
                from pathlib import Path

                from .publish_progress import maybe_commit_research_progress

                pub = maybe_commit_research_progress(
                    Path(__file__).resolve().parents[4],
                    message=f"PEF research checkpoint ({stats['tasksCompleted']} tasks)",
                )
                if pub and not pub.get("ok") and pub.get("error"):
                    pef_log(f"Checkpoint publish incomplete: {pub.get('error')}")
            except Exception:
                pass
    else:
        # while-else: loop ended because can_start_research_task became false
        if stop_reason is None:
            stop_reason = (
                "research_budget_exhausted"
                if budget.research_exhausted()
                else "job_budget_reserved_for_forecast"
            )

    if stop_reason is None:
        stop_reason = "research_pass_finished"
    stats["stopReason"] = stop_reason

    # Verification pass (independent of GDELT / Media Cloud).
    if budget.can_start_research_task(30):
        vresult = process_verification_batch(limit=50)
        stats["verificationExamined"] = vresult.get("examined")
        stats["verificationPromoted"] = len(vresult.get("verified") or [])
        stats["verificationRejected"] = len(vresult.get("rejected") or [])
        verified_rows = list(vresult.get("verified") or []) + list(vresult.get("rejected") or [])
        if verified_rows:
            upsert_events(verified_rows)
            all_new_events.extend(verified_rows)
        pef_log(
            f"Verification: examined={vresult.get('examined')} "
            f"verified={len(vresult.get('verified') or [])} "
            f"rejected={len(vresult.get('rejected') or [])}"
        )

    # Persist developments from this run + reprocessed timelines.
    _publish_events_and_features(candidates, all_new_events)

    save_queue(queue)
    pending = int((queue.get("stats") or {}).get("tasksPending") or 0)
    research = load_research_state()
    research["status"] = "partial" if pending > 0 or stop_reason not in {
        "no_eligible_research_tasks",
        "research_pass_finished",
    } else ("complete" if pending == 0 else "partial")
    if stop_reason == "all_available_sources_rate_limited_or_disabled":
        research["status"] = "partial_sources_unavailable"
    research["summary"] = {
        **(research.get("summary") or {}),
        **stats,
        "queue": queue.get("stats"),
        "coverage": coverage_stats(queue),
        "sourceHealth": public_health_summary(),
        "budget": budget.snapshot(),
        "stopReason": stop_reason,
        "coverageNote": {
            "research_budget_exhausted": "Research budget exhausted; progress persisted for resume",
            "job_budget_reserved_for_forecast": "Stopped early to reserve time for forecast publication",
            "all_available_sources_rate_limited_or_disabled": (
                "All currently available research sources are rate-limited or disabled; "
                "pending tasks preserved for later"
            ),
            "no_eligible_work_remaining_this_run": (
                "No eligible research work remained this run after deferring "
                "disabled/cooling publishers; pending tasks preserved for later"
            ),
            "live_monitoring_complete_archive_sources_unavailable": (
                "Daily news checks completed or had no new items. "
                "Historical research remains blocked by unavailable archive sources (GDELT/Media Cloud)."
            ),
            "live_sources_temporarily_unavailable": (
                "Some live publishers are in cooldown after errors; other work preserved for later"
            ),
            "no_eligible_research_tasks": "No eligible research tasks remaining",
            "research_pass_finished": "Research pass finished eligible work",
        }.get(stop_reason, stop_reason),
    }
    research["updatedAt"] = _utc_now()
    save_research_state(research)
    pef_log(
        f"Research pass done: completed={stats['tasksCompleted']} "
        f"pending={queue.get('stats', {}).get('tasksPending')} "
        f"stopReason={stop_reason} "
        f"budget_exhausted={budget.research_exhausted()}"
    )
    return {
        "ok": True,
        "stats": stats,
        "budget": budget.snapshot(),
        "researchStatus": research["status"],
        "stopReason": stop_reason,
    }


def _publish_events_and_features(candidates: list[dict], new_events: list[dict]) -> None:
    """Merge into durable canonical event store; derive timelines and features from it."""
    incoming: list[dict] = []
    for event in new_events:
        row = dict(event)
        row.setdefault("verification_bucket", classify_extraction(row))
        incoming.append(row)

    # Also fold current timeline events so nothing accumulated is lost on first migration.
    for cand in candidates:
        path = DATA_DIR / "backfill" / cand["id"] / "timeline.json"
        if not path.exists():
            continue
        timeline = json.loads(path.read_text(encoding="utf-8"))
        for event in timeline.get("events") or []:
            row = dict(event)
            row.setdefault("candidateId", cand["id"])
            row.setdefault("candidateName", cand.get("name"))
            row.setdefault("verification_bucket", classify_extraction(row))
            incoming.append(row)

    incoming, dupes = dedupe_syndicated(incoming)
    index = upsert_events(incoming)
    pef_log(
        f"Canonical event store updated: count={index.get('count')} "
        f"added={index.get('added')} updated={index.get('updated')} dupes={dupes}"
    )

    from ..events.store import events_for_candidate, load_all_events

    all_events = load_all_events()
    buckets = partition_events(all_events)
    verified = buckets.get("verified") or []

    # Derived candidate timelines from canonical store (verified + provisional for audit).
    for cand in candidates:
        cid = cand["id"]
        cand_events = events_for_candidate(cid)
        # Include events matched by candidate_id snake_case.
        for event in all_events:
            if (event.get("candidate_id") == cid or event.get("candidateId") == cid) and event not in cand_events:
                cand_events.append(event)
        cand_buckets = partition_events(cand_events)
        features = _recompute_features(cand_buckets.get("verified") or [], cand)
        tpath = DATA_DIR / "backfill" / cid / "timeline.json"
        tpath.parent.mkdir(parents=True, exist_ok=True)
        prior = {}
        if tpath.exists():
            try:
                prior = json.loads(tpath.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                prior = {}
        timeline_out = {
            **prior,
            "candidateId": cid,
            "name": cand.get("name"),
            "party": cand.get("party"),
            "updatedAt": _utc_now(),
            "status": prior.get("status") or "partial",
            "nlpRuleVersion": NLP_RULE_VERSION,
            "eventCount": len(cand_buckets.get("verified") or []) + len(cand_buckets.get("provisional") or []),
            "events": (cand_buckets.get("verified") or []) + (cand_buckets.get("provisional") or []),
            "features": features,
            "note": "Timeline is a derived view of the canonical event store. Features use verified events only.",
        }
        # Do not let stale reprocessedAt features override freshly computed store features.
        timeline_out.pop("reprocessedAt", None)
        tpath.write_text(json.dumps(timeline_out, indent=2) + "\n", encoding="utf-8")

    pool_path = DATA_DIR / "candidates" / "2028-pool.json"
    if pool_path.exists():
        pool = json.loads(pool_path.read_text(encoding="utf-8"))
        by_cand: dict[str, list] = {}
        for event in verified:
            cid = event.get("candidateId") or event.get("candidate_id")
            if cid:
                by_cand.setdefault(cid, []).append(event)
        for row in pool.get("candidates") or []:
            # Always recompute from current verified set — never prefer stale reprocessed features.
            row["features"] = _recompute_features(by_cand.get(row["id"]) or [], row)
        pool["updatedAt"] = _utc_now()
        pool_path.write_text(json.dumps(pool, indent=2) + "\n", encoding="utf-8")
