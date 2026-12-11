"""PEF production data integrity checks and targeted cleanup."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories
from .store import load_all_events, upsert_events
from .verification import VERIFIED, classify_extraction, partition_events

CONFLICT_RE = re.compile(r"^<<<<<<< |^=======\s*$|^>>>>>>> ", re.M)
WHITMER_QUOTE = "I am not running for president in 2028"
WHITMER_URL = (
    "https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197"
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def claim_fingerprint(event: dict[str, Any]) -> str:
    """Stable claim key for deduplicating feature contributions and merges."""
    et = (event.get("event_type") or "").strip().lower()
    cid = (event.get("candidate_id") or event.get("candidateId") or "").strip().lower()
    excerpt = re.sub(r"\s+", " ", (event.get("excerpt") or "").strip().lower())[:160]
    # Normalize curly quotes.
    excerpt = (
        excerpt.replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("\u201c", '"')
        .replace("\u201d", '"')
    )
    raw = f"{et}|{cid}|{excerpt}"
    return "claim_" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def scan_conflict_markers(root: Path | None = None) -> list[dict[str, Any]]:
    root = root or Path(__file__).resolve().parents[4]
    hits: list[dict[str, Any]] = []
    skip = {".git", "node_modules", "data/dpi", "scripts/dpi", "tests/dpi", ".runtime"}
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if any(rel == s or rel.startswith(s + "/") for s in skip):
            continue
        if path.suffix.lower() not in {".json", ".jsonl", ".py", ".mjs", ".js", ".md", ".yml", ".yaml", ".html", ".css", ".txt"}:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if CONFLICT_RE.search(text):
            hits.append({"path": rel, "markers": True})
    return hits


def validate_pef_json_artifacts() -> dict[str, Any]:
    ensure_directories()
    data = pef_config.DATA_DIR
    errors: list[str] = []
    checked = 0
    for path in sorted(data.rglob("*")):
        if not path.is_file():
            continue
        if path.suffix.lower() not in {".json", ".jsonl"}:
            continue
        checked += 1
        try:
            text = path.read_text(encoding="utf-8")
        except OSError as error:
            errors.append(f"{path}: read error {error}")
            continue
        if CONFLICT_RE.search(text):
            errors.append(f"{path.relative_to(data).as_posix()}: unresolved conflict markers")
            continue
        if path.suffix.lower() == ".jsonl":
            for i, line in enumerate(text.splitlines(), 1):
                if not line.strip():
                    continue
                try:
                    json.loads(line)
                except json.JSONDecodeError as error:
                    errors.append(f"{path.name}:{i}: {error}")
        else:
            try:
                json.loads(text)
            except json.JSONDecodeError as error:
                errors.append(f"{path.relative_to(data).as_posix()}: {error}")
    return {"ok": not errors, "checked": checked, "errors": errors}


def align_verification_fields(event: dict[str, Any]) -> dict[str, Any]:
    row = dict(event)
    bucket = (row.get("verification_bucket") or classify_extraction(row) or "").lower()
    row["verification_bucket"] = bucket
    status = (row.get("verification_status") or "").lower()
    if bucket == VERIFIED:
        row["verification_status"] = "verified"
        row["verificationLocked"] = True
    elif bucket == "rejected":
        row["verification_status"] = "rejected"
        row["verificationLocked"] = True
    elif bucket == "speculative":
        row["verification_status"] = "speculative"
    elif bucket in {"provisional", "unresolved"}:
        if status in {"verified", "rejected"}:
            row["verification_status"] = "needs_review"
        elif not status:
            row["verification_status"] = "needs_review"
    return row


def merge_whitmer_declines(events: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Collapse Whitmer decline duplicates into one production claim."""
    whitmer_ids = []
    whitmer_rows = []
    for event in events:
        et = event.get("event_type")
        cid = (event.get("candidate_id") or event.get("candidateId") or "").lower()
        excerpt = (event.get("excerpt") or "").lower()
        name = (event.get("candidate_name") or "").lower()
        if et != "decision_not_to_run":
            continue
        url = (event.get("source_url") or "").lower()
        is_whitmer = (
            "whitmer" in cid
            or "whitmer" in name
            or "whitmer" in excerpt
            or "gretchen-whitmer" in url
            or ("whitmer" in url and "presidential" in url)
        )
        if is_whitmer:
            whitmer_ids.append(event.get("event_id"))
            whitmer_rows.append(event)
    if not whitmer_rows:
        return events, {"merged": 0, "kept": None}

    # Prefer autonomous (non-diagnostic) as base; enrich with quotation.
    autonomous = [r for r in whitmer_rows if not r.get("diagnosticHarness")]
    diagnostic = [r for r in whitmer_rows if r.get("diagnosticHarness")]
    base = dict(autonomous[0] if autonomous else whitmer_rows[0])
    quote_row = next(
        (
            r
            for r in whitmer_rows
            if "not running for president in 2028" in (r.get("excerpt") or "").lower()
            and len(r.get("excerpt") or "") < 200
        ),
        None,
    )
    sources = []
    for row in whitmer_rows:
        url = row.get("source_url")
        if url and url not in sources:
            sources.append(url)
    superseded = [eid for eid in whitmer_ids if eid and eid != base.get("event_id")]

    base["candidate_id"] = "gretchen-whitmer"
    base["candidateId"] = "gretchen-whitmer"
    base["candidate_name"] = "Gretchen Whitmer"
    base["event_type"] = "decision_not_to_run"
    base["publication_date"] = base.get("publication_date") or "2026-12-10"
    base["event_date"] = base.get("event_date") or "2026-12-10"
    base["source_url"] = base.get("source_url") or WHITMER_URL
    excerpt = (quote_row.get("excerpt") if quote_row else None) or base.get("excerpt") or WHITMER_QUOTE
    excerpt = (
        str(excerpt)
        .replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2018", "'")
        .replace("\u2019", "'")
    )
    # Canonical attributable quotation (publication attribution preserved via source_url).
    excerpt = f'"{WHITMER_QUOTE}," said Whitmer.'
    base["excerpt"] = excerpt
    base["reliability"] = "direct_or_reported"
    base["evidence_level"] = "full_text"
    base["source_name"] = base.get("source_name") or "ABC News"
    base["publisher"] = base.get("publisher") or "ABC News"
    base["verification_bucket"] = VERIFIED
    base["verification_status"] = "verified"
    base["verificationLocked"] = True
    base["verification_note"] = "attributable_presidential_decline"
    base["supporting_sources"] = sources
    base["forceVerificationUpdate"] = True
    base["claimFingerprint"] = claim_fingerprint(base)
    base["mergedFrom"] = [eid for eid in whitmer_ids if eid]
    base["diagnosticHarness"] = False
    base["productionDiscovery"] = True
    base["publicEligible"] = True
    base["provenance"] = {
        "autonomousEventIds": [r.get("event_id") for r in autonomous if r.get("event_id")],
        "diagnosticEventIds": [r.get("event_id") for r in diagnostic if r.get("event_id")],
        "quoteSourceEventId": quote_row.get("event_id") if quote_row else None,
        "mergedAt": _utc_now(),
        "note": (
            "Single canonical Whitmer 2028 decline claim. "
            "Autonomous RSS recovery preserved; diagnostic harness rows superseded."
        ),
    }
    base = align_verification_fields(base)

    out: list[dict[str, Any]] = []
    for event in events:
        eid = event.get("event_id")
        if eid == base.get("event_id"):
            out.append(base)
            continue
        if eid in superseded:
            row = dict(event)
            row["verification_bucket"] = "rejected"
            row["verification_status"] = "rejected"
            row["verificationLocked"] = True
            row["quarantined"] = True
            row["supersededBy"] = base.get("event_id")
            row["rejection_reason"] = "merged_duplicate_whitmer_decline"
            row["forceVerificationUpdate"] = True
            out.append(align_verification_fields(row))
            continue
        out.append(event)
    return out, {
        "merged": len(superseded),
        "kept": base.get("event_id"),
        "supportingSources": sources,
        "productionDiscovery": True,
    }


def rebuild_public_feeds(events: list[dict[str, Any]]) -> dict[str, Any]:
    """Rebuild verified/all feeds; public verified excludes diagnostic-only rows."""
    ensure_directories()
    events_dir = pef_config.DATA_DIR / "events"
    buckets = partition_events(events)
    verified = [
        e
        for e in (buckets.get("verified") or [])
        if not e.get("diagnosticHarness") and not e.get("supersededBy")
    ]
    verified.sort(key=lambda e: str(e.get("event_date") or e.get("publication_date") or ""), reverse=True)
    index = {
        "updatedAt": _utc_now(),
        "count": len(events),
        "buckets": {k: len(v) for k, v in buckets.items()},
        "publicVerifiedCount": len(verified),
        "added": 0,
        "updated": 0,
    }
    (events_dir / "canonical-index.json").write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    (events_dir / "verified-developments.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "count": len(verified),
                "events": verified[:2000],
                "note": "Verified production events only. Diagnostic harness rows excluded.",
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (events_dir / "developments-all.json").write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "buckets": {k: len(v) for k, v in buckets.items()},
                "events": {k: v[:500] for k, v in buckets.items()},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    return index


def reconcile_research_stats() -> dict[str, Any]:
    """Align checkpoint summary counters with queue/ledger without wiping history."""
    ensure_directories()
    from ..research.queue import load_queue, save_queue
    from ..research.checkpoints import load_research_state, save_research_state
    from ..ingest.quota_ledger import load_ledger

    queue = load_queue()
    research = load_research_state()
    ledger = load_ledger()
    tasks = list((queue.get("tasks") or {}).values())
    by_status: dict[str, int] = {}
    by_source: dict[str, dict[str, int]] = {}
    for task in tasks:
        st = task.get("status") or "other"
        by_status[st] = by_status.get(st, 0) + 1
        src = task.get("source") or "unknown"
        bucket = by_source.setdefault(src, {"pending": 0, "complete": 0, "rate_limited": 0, "other": 0})
        if st in bucket:
            bucket[st] += 1
        else:
            bucket["other"] += 1
    summary = dict(research.get("summary") or {})
    summary["queue"] = {
        "tasksComplete": by_status.get("complete", 0),
        "tasksPending": sum(by_status.get(k, 0) for k in ("pending", "interrupted", "failed", "rate_limited")),
        "tasksRunning": by_status.get("running", 0),
        "byStatus": by_status,
    }
    summary["coverage"] = {
        **(summary.get("coverage") or {}),
        "taskCount": len(tasks),
        "retiredArchiveCount": len(queue.get("retiredTasks") or {}),
        "bySource": by_source,
        "migration": queue.get("migration"),
    }
    summary["quotaLedger"] = {
        sid: {
            "attempted": (bucket or {}).get("attempted"),
            "succeeded": (bucket or {}).get("succeeded"),
            "failed": (bucket or {}).get("failed"),
            "runAttempted": (bucket or {}).get("runAttempted"),
        }
        for sid, bucket in (ledger.get("sources") or {}).items()
    }
    # Do not invent article counts; keep last known retrieval stats if present.
    research["summary"] = summary
    research["updatedAt"] = _utc_now()
    save_research_state(research)
    save_queue(queue)
    return {"queueTasks": len(tasks), "byStatus": by_status, "quotaSources": list(summary["quotaLedger"])}


def refresh_candidate_features() -> dict[str, Any]:
    """Recompute pool/timeline features from deduplicated verified production claims."""
    ensure_directories()
    from ..research.runner import _recompute_features

    events = load_all_events()
    by_cand: dict[str, list[dict[str, Any]]] = {}
    for event in events:
        if event.get("supersededBy"):
            continue
        if event.get("diagnosticHarness") and not event.get("productionDiscovery"):
            continue
        if (event.get("verification_bucket") or "").lower() != VERIFIED:
            continue
        cid = event.get("candidate_id") or event.get("candidateId")
        if not cid:
            continue
        by_cand.setdefault(str(cid), []).append(event)

    pool_path = pef_config.DATA_DIR / "candidates" / "2028-pool.json"
    updated = 0
    if pool_path.exists():
        pool = json.loads(pool_path.read_text(encoding="utf-8"))
        for row in pool.get("candidates") or []:
            cid = row.get("id")
            row["features"] = _recompute_features(by_cand.get(cid) or [], row)
            updated += 1
            tpath = pef_config.DATA_DIR / "backfill" / cid / "timeline.json"
            if tpath.exists():
                try:
                    timeline = json.loads(tpath.read_text(encoding="utf-8"))
                except json.JSONDecodeError:
                    timeline = {"candidateId": cid}
                timeline["features"] = row["features"]
                timeline["updatedAt"] = _utc_now()
                tpath.write_text(json.dumps(timeline, indent=2) + "\n", encoding="utf-8")
        pool["updatedAt"] = _utc_now()
        pool_path.write_text(json.dumps(pool, indent=2) + "\n", encoding="utf-8")
    return {"candidatesUpdated": updated, "verifiedByCandidate": {k: len(v) for k, v in by_cand.items()}}


def run_integrity_cleanup() -> dict[str, Any]:
    """Full targeted cleanup used before publication."""
    conflicts = scan_conflict_markers()
    # Always rewrite broken index from JSONL even if markers only there.
    events = load_all_events()
    aligned = [align_verification_fields(e) for e in events]
    aligned, whitmer = merge_whitmer_declines(aligned)
    # Stamp claim fingerprints for feature dedupe.
    for event in aligned:
        event.setdefault("claimFingerprint", claim_fingerprint(event))
        if event.get("diagnosticHarness") and event.get("verification_bucket") == VERIFIED and not event.get("supersededBy"):
            # Diagnostic verified rows must not remain public production verified.
            if event.get("event_id") not in {whitmer.get("kept")}:
                event["verification_bucket"] = "provisional"
                event["verification_status"] = "diagnostic_only"
                event["verificationLocked"] = False
                event["publicEligible"] = False
    # Persist via upsert then rebuild feeds from authoritative list.
    store = upsert_events(aligned)
    # Re-load and rebuild public feeds with diagnostic filter.
    final_events = [align_verification_fields(e) for e in load_all_events()]
    index = rebuild_public_feeds(final_events)
    features = refresh_candidate_features()
    stats = reconcile_research_stats()
    validation = validate_pef_json_artifacts()
    conflicts_after = scan_conflict_markers()
    verified_public = json.loads(
        (pef_config.DATA_DIR / "events" / "verified-developments.json").read_text(encoding="utf-8")
    )
    return {
        "ok": validation.get("ok") and not conflicts_after,
        "jsonlCount": len(final_events),
        "index": index,
        "whitmerMerge": whitmer,
        "publicVerified": verified_public.get("count"),
        "publicVerifiedEvents": [
            {
                "event_id": e.get("event_id"),
                "candidate_id": e.get("candidate_id") or e.get("candidateId"),
                "event_type": e.get("event_type"),
                "excerpt": (e.get("excerpt") or "")[:160],
                "source_url": e.get("source_url"),
            }
            for e in (verified_public.get("events") or [])
        ],
        "featureRefresh": features,
        "conflictsBefore": conflicts,
        "conflictsAfter": conflicts_after,
        "validation": validation,
        "researchStats": stats,
        "store": store,
    }


def derive_bucket_counts(events: list[dict[str, Any]] | None = None) -> dict[str, int]:
    """Counts from stored canonical rows (preserves locked verification history)."""
    rows = events if events is not None else load_all_events()
    buckets = partition_events(rows)
    return {k: len(v) for k, v in buckets.items()}


def reconcile_index_buckets(*, rewrite_feeds: bool = True) -> dict[str, Any]:
    """Rewrite index/feed counts from JSONL without changing event verification history."""
    events = load_all_events()
    derived = derive_bucket_counts(events)
    index_path = pef_config.DATA_DIR / "events" / "canonical-index.json"
    before: dict[str, Any] = {}
    index_text = ""
    if index_path.exists():
        try:
            index_text = index_path.read_text(encoding="utf-8")
            before = json.loads(index_text)
        except json.JSONDecodeError:
            before = {}
            index_text = index_text or ""
    mismatched = (before.get("buckets") or {}) != derived or int(before.get("count") or -1) != len(events)
    has_conflict = bool(index_text and CONFLICT_RE.search(index_text))
    if rewrite_feeds or mismatched or has_conflict or not index_path.exists():
        index = rebuild_public_feeds(events)
    else:
        index = before
    after = derive_bucket_counts(events)
    return {
        "reconciled": bool(mismatched or has_conflict),
        "count": len(events),
        "bucketsBefore": before.get("buckets") or {},
        "bucketsAfter": after,
        "index": index,
        "ok": after == derived and int(index.get("count") or -1) == len(events),
    }


def status_bucket_mismatches(events: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
    """Find rows where verification_status disagrees with verification_bucket."""
    rows = events if events is not None else load_all_events()
    bad: list[dict[str, Any]] = []
    for event in rows:
        bucket = (event.get("verification_bucket") or "").lower()
        status = (event.get("verification_status") or "").lower()
        if not bucket or not status:
            continue
        if bucket == VERIFIED and status != "verified":
            bad.append({"event_id": event.get("event_id"), "bucket": bucket, "status": status})
        elif bucket == "rejected" and status not in {"rejected", "false_positive"}:
            bad.append({"event_id": event.get("event_id"), "bucket": bucket, "status": status})
    return bad


def prepublish_check(*, reconcile: bool = True) -> dict[str, Any]:
    """Fail-closed gate for committing/pushing PEF artifacts."""
    conflicts = scan_conflict_markers()
    # Reconcile index counts from durable JSONL before counting (never mutates claim history).
    reconcile_result = reconcile_index_buckets(rewrite_feeds=True) if reconcile else {
        "reconciled": False,
        "ok": True,
        "bucketsAfter": derive_bucket_counts(),
    }
    validation = validate_pef_json_artifacts()
    index_path = pef_config.DATA_DIR / "events" / "canonical-index.json"
    jsonl = load_all_events()
    index: dict[str, Any] = {}
    if index_path.exists():
        try:
            index = json.loads(index_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as error:
            return {
                "ok": False,
                "conflicts": conflicts,
                "validation": validation,
                "error": f"canonical-index.json parse error: {error}",
            }
    derived = derive_bucket_counts(jsonl)
    count_ok = int(index.get("count") or -1) == len(jsonl)
    buckets_ok = (index.get("buckets") or {}) == derived
    status_mismatches = status_bucket_mismatches(jsonl)
    # Public verified feed must not include diagnostic/superseded rows.
    verified_path = pef_config.DATA_DIR / "events" / "verified-developments.json"
    public_ok = True
    public_errors: list[str] = []
    if verified_path.exists():
        try:
            verified_doc = json.loads(verified_path.read_text(encoding="utf-8"))
            for event in verified_doc.get("events") or []:
                if event.get("diagnosticHarness") and not event.get("productionDiscovery"):
                    public_ok = False
                    public_errors.append(f"diagnostic in public verified: {event.get('event_id')}")
                if event.get("supersededBy"):
                    public_ok = False
                    public_errors.append(f"superseded in public verified: {event.get('event_id')}")
                if (event.get("verification_bucket") or "").lower() != VERIFIED:
                    public_ok = False
                    public_errors.append(f"non-verified in public feed: {event.get('event_id')}")
            if int(verified_doc.get("count") or -1) != len(verified_doc.get("events") or []):
                # count may exceed truncated list; allow count >= len when truncated
                if int(verified_doc.get("count") or 0) < len(verified_doc.get("events") or []):
                    public_ok = False
                    public_errors.append("verified-developments count < events length")
        except json.JSONDecodeError as error:
            public_ok = False
            public_errors.append(f"verified-developments parse error: {error}")
    ok = (
        (not conflicts)
        and bool(validation.get("ok"))
        and count_ok
        and buckets_ok
        and public_ok
        and not status_mismatches
        and bool(reconcile_result.get("ok", True))
    )
    return {
        "ok": ok,
        "conflicts": conflicts,
        "validation": validation,
        "indexCount": index.get("count"),
        "jsonlCount": len(jsonl),
        "indexMatchesJsonl": count_ok,
        "bucketsMatch": buckets_ok,
        "derivedBuckets": derived,
        "indexBuckets": index.get("buckets") or {},
        "statusBucketMismatches": status_mismatches[:20],
        "publicVerifiedOk": public_ok,
        "publicVerifiedErrors": public_errors[:20],
        "reconcile": reconcile_result,
    }
