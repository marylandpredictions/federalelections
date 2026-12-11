"""Recover discovered-but-unprocessed RSS URLs into feed-pending queues."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..ingest.rss_fetch import load_checkpoint, load_pending, save_pending, _utc_now


def recover_seen_into_pending(*, feed_ids: list[str] | None = None) -> dict[str, Any]:
    """Move legacy seenUrls that lack processedUrls into pending for reprocessing."""
    root = pef_config.DATA_DIR / "research" / "feed-checkpoints"
    if not root.exists():
        return {"recovered": 0, "feeds": {}}
    recovered = 0
    detail: dict[str, Any] = {}
    for path in sorted(root.glob("*.json")):
        feed_id = path.stem
        if feed_ids and feed_id not in feed_ids:
            continue
        cp = load_checkpoint(feed_id)
        processed = set(cp.get("processedUrls") or [])
        seen = list(cp.get("seenUrls") or [])
        pending = load_pending(feed_id)
        by_url = {i.get("url"): i for i in (pending.get("items") or []) if i.get("url")}
        added = 0
        for url in seen:
            if not url or url in processed or url in by_url:
                continue
            by_url[url] = {
                "title": "",
                "url": url,
                "published_at": None,
                "summary": "",
                "source": "rss",
                "feedId": feed_id,
                "reliability": "reputable_secondary",
                "isNew": True,
                "recoveredFromSeen": True,
                "discoveredAt": _utc_now(),
            }
            added += 1
        if added:
            pending["feedId"] = feed_id
            pending["items"] = list(by_url.values())
            save_pending(pending)
            recovered += added
        detail[feed_id] = {"added": added, "pending": len(by_url)}
    return {"recovered": recovered, "feeds": detail}


def seed_validation_urls() -> dict[str, Any]:
    """Ensure known validation article URLs are pending for autonomous-style processing."""
    cases_path = pef_config.DATA_DIR / "research" / "validation" / "real-world-cases.json"
    if not cases_path.exists():
        return {"seeded": 0}
    cases = json.loads(cases_path.read_text(encoding="utf-8")).get("cases") or []
    seeded = 0
    mapping = {
        "abc-politics": [],
        "politico-politics": [],
    }
    for case in cases:
        if case.get("negative"):
            continue
        url = case.get("sourceUrl") or ""
        if "abcnews" in url or any("abcnews" in u for u in (case.get("altUrls") or [])):
            mapping["abc-politics"].append(case)
        if "politico.com" in url:
            mapping["politico-politics"].append(case)
    for feed_id, rows in mapping.items():
        pending = load_pending(feed_id)
        by_url = {i.get("url"): i for i in (pending.get("items") or []) if i.get("url")}
        for case in rows:
            urls = [case.get("sourceUrl")] + list(case.get("altUrls") or [])
            for url in urls:
                if not url or url.startswith("fixture:") or url in by_url:
                    continue
                by_url[url] = {
                    "title": case.get("headline") or case.get("claim") or "",
                    "url": url,
                    "published_at": case.get("publicationDate"),
                    "summary": case.get("excerpt") or "",
                    "source": "rss",
                    "feedId": feed_id,
                    "reliability": "reputable_secondary",
                    "isNew": True,
                    "validationSeed": case.get("id"),
                    "discoveredAt": _utc_now(),
                }
                seeded += 1
        pending["feedId"] = feed_id
        pending["items"] = list(by_url.values())
        save_pending(pending)
    return {"seeded": seeded}
