"""Conditional RSS/Atom retrieval with interruption-safe feed checkpoints."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .. import config as pef_config
from ..config import ensure_directories
from .source_registry import record_attempt
from .sources import USER_AGENT


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def checkpoints_dir() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "feed-checkpoints"
    path.mkdir(parents=True, exist_ok=True)
    return path


def pending_dir() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "feed-pending"
    path.mkdir(parents=True, exist_ok=True)
    return path


def checkpoint_path(feed_id: str) -> Path:
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in feed_id)[:120]
    return checkpoints_dir() / f"{safe}.json"


def pending_path(feed_id: str) -> Path:
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in feed_id)[:120]
    return pending_dir() / f"{safe}.json"


def load_checkpoint(feed_id: str) -> dict[str, Any]:
    path = checkpoint_path(feed_id)
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return {
        "feedId": feed_id,
        "etag": None,
        "lastModified": None,
        "contentHash": None,
        "seenUrls": [],
        "processedUrls": [],
        "lastSuccessAt": None,
        "lastAttemptAt": None,
    }


def save_checkpoint(payload: dict[str, Any]) -> None:
    path = checkpoint_path(payload["feedId"])
    tmp = path.with_suffix(".tmp")
    payload = dict(payload)
    payload["updatedAt"] = _utc_now()
    payload["seenUrls"] = list(dict.fromkeys(payload.get("seenUrls") or []))[-2000:]
    payload["processedUrls"] = list(dict.fromkeys(payload.get("processedUrls") or []))[-2000:]
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def load_pending(feed_id: str) -> dict[str, Any]:
    path = pending_path(feed_id)
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return {"feedId": feed_id, "items": [], "updatedAt": None}


def save_pending(payload: dict[str, Any]) -> None:
    path = pending_path(payload["feedId"])
    tmp = path.with_suffix(".tmp")
    payload = dict(payload)
    payload["updatedAt"] = _utc_now()
    # Bound pending queue.
    payload["items"] = list(payload.get("items") or [])[-500:]
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def mark_urls_processed(feed_id: str, urls: list[str]) -> None:
    """Advance processed/seen only after durable article processing succeeds."""
    if not urls:
        return
    cp = load_checkpoint(feed_id)
    processed = list(dict.fromkeys(list(cp.get("processedUrls") or []) + list(urls)))
    seen = list(dict.fromkeys(list(cp.get("seenUrls") or []) + list(urls)))
    cp["processedUrls"] = processed[-2000:]
    cp["seenUrls"] = seen[-2000:]
    save_checkpoint(cp)
    pending = load_pending(feed_id)
    remaining = [i for i in (pending.get("items") or []) if (i.get("url") or "") not in set(urls)]
    pending["items"] = remaining
    save_pending(pending)


def fetch_feed_conditional(
    feed: dict[str, Any],
    *,
    limit: int = 40,
    timeout: int = 25,
) -> dict[str, Any]:
    """Fetch one RSS/Atom feed using If-None-Match / If-Modified-Since when available.

    Ordering for interruption safety:
    1) retrieve feed
    2) persist newly discovered article metadata to feed-pending
    3) return items for processing
    4) caller advances processed/seen only after durable processing
    """
    feed_id = feed["id"]
    url = feed["url"]
    cp = load_checkpoint(feed_id)
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
    }
    if cp.get("etag"):
        headers["If-None-Match"] = cp["etag"]
    if cp.get("lastModified"):
        headers["If-Modified-Since"] = cp["lastModified"]

    cp["lastAttemptAt"] = _utc_now()
    http_request = True
    try:
        req = Request(url, headers=headers)
        with urlopen(req, timeout=timeout) as resp:  # noqa: S310 - curated feed URLs
            status = getattr(resp, "status", 200)
            raw = resp.read(2_000_000)
            etag = resp.headers.get("ETag")
            last_mod = resp.headers.get("Last-Modified")
            body = raw.decode("utf-8", errors="replace")
    except HTTPError as error:
        if error.code == 304:
            save_checkpoint(cp)
            record_attempt(feed_id, success=True, error=None)
            pending_items = list((load_pending(feed_id).get("items") or []))
            return {
                "ok": True,
                "notModified": True,
                "feedId": feed_id,
                "items": pending_items,
                "newCount": 0,
                "pendingCount": len(pending_items),
                "status": 304,
                "httpRequest": True,
                "outcome": "not_modified",
            }
        msg = f"HTTP {error.code}: {error.reason}"
        # Persistent 404 vs temporary 429/503 vs access denied 403.
        if error.code == 404:
            cooldown = 86400
        elif error.code == 403:
            cooldown = 3600
        elif error.code in {429, 503}:
            cooldown = 1800
        else:
            cooldown = 300
        record_attempt(feed_id, success=False, error=msg, cooldown_seconds=cooldown)
        save_checkpoint(cp)
        return {
            "ok": False,
            "feedId": feed_id,
            "error": msg,
            "status": error.code,
            "items": [],
            "httpRequest": True,
            "outcome": "http_error",
        }
    except (URLError, TimeoutError, OSError) as error:
        msg = str(error)[:300]
        record_attempt(feed_id, success=False, error=msg, cooldown_seconds=300)
        save_checkpoint(cp)
        return {
            "ok": False,
            "feedId": feed_id,
            "error": msg,
            "items": [],
            "httpRequest": True,
            "outcome": "network_error",
        }

    content_hash = hashlib.sha256(raw).hexdigest()[:32]
    if content_hash and content_hash == cp.get("contentHash"):
        # Persist validators without claiming new discoveries.
        cp["etag"] = etag or cp.get("etag")
        cp["lastModified"] = last_mod or cp.get("lastModified")
        save_checkpoint(cp)
        record_attempt(feed_id, success=True)
        pending_items = list((load_pending(feed_id).get("items") or []))
        return {
            "ok": True,
            "notModified": True,
            "feedId": feed_id,
            "items": pending_items,
            "newCount": 0,
            "pendingCount": len(pending_items),
            "status": status,
            "httpRequest": http_request,
            "outcome": "unchanged_hash",
        }

    try:
        import feedparser
    except Exception as error:
        record_attempt(feed_id, success=False, error=f"feedparser unavailable: {error}")
        return {
            "ok": False,
            "feedId": feed_id,
            "error": str(error),
            "items": [],
            "httpRequest": True,
            "outcome": "parser_unavailable",
        }

    parsed = feedparser.parse(body)
    processed = set(cp.get("processedUrls") or [])
    # Legacy: older checkpoints only tracked seenUrls; treat those as discovered but
    # still allow unprocessed pending recovery via pending file.
    seen_legacy = set(cp.get("seenUrls") or [])
    pending = load_pending(feed_id)
    pending_by_url = {i.get("url"): i for i in (pending.get("items") or []) if i.get("url")}
    items: list[dict] = []
    newly_discovered = 0

    for entry in (parsed.entries or [])[:limit]:
        link = entry.get("link") or ""
        title = entry.get("title") or ""
        published = None
        if getattr(entry, "published_parsed", None):
            try:
                published = datetime(*entry.published_parsed[:6]).date().isoformat()
            except Exception:
                published = None
        elif getattr(entry, "updated_parsed", None):
            try:
                published = datetime(*entry.updated_parsed[:6]).date().isoformat()
            except Exception:
                published = None
        summary = entry.get("summary") or entry.get("description") or ""
        already_processed = bool(link) and link in processed
        row = {
            "title": title,
            "url": link or None,
            "published_at": published,
            "summary": summary[:2000] if summary else "",
            "source": "rss",
            "feedId": feed_id,
            "feedName": feed.get("publisher") or feed.get("name") or feed_id,
            "reliability": feed.get("reliability") or "reputable_secondary",
            "layer": (feed.get("infoCategories") or ["national"])[0],
            "isNew": bool(link) and not already_processed,
            "discoveredAt": _utc_now(),
        }
        if link and not already_processed:
            if link not in pending_by_url:
                newly_discovered += 1
            pending_by_url[link] = row
            items.append(row)
        elif link and already_processed:
            row["isNew"] = False
            # Do not re-queue processed URLs.

    # Persist discovered metadata BEFORE advancing validators that would skip re-download.
    pending["feedId"] = feed_id
    pending["items"] = list(pending_by_url.values())
    save_pending(pending)

    cp["etag"] = etag or cp.get("etag")
    cp["lastModified"] = last_mod or cp.get("lastModified")
    cp["contentHash"] = content_hash
    cp["lastSuccessAt"] = _utc_now()
    # Do NOT add to seenUrls/processedUrls here — only after processing.
    # Keep legacy seen list for diagnostics only.
    cp["seenUrls"] = list(seen_legacy)
    save_checkpoint(cp)
    record_attempt(
        feed_id,
        success=True,
        relevant_articles=newly_discovered,
        etag=cp.get("etag"),
        last_modified=cp.get("lastModified"),
        content_hash=content_hash,
    )
    # Prefer newly discovered; include prior pending unprocessed.
    if not items:
        items = [i for i in pending["items"] if i.get("url") not in processed]
    return {
        "ok": True,
        "notModified": False,
        "feedId": feed_id,
        "items": items,
        "newCount": newly_discovered,
        "pendingCount": len(items),
        "status": status,
        "publisher": feed.get("publisher"),
        "httpRequest": True,
        "outcome": "fetched",
    }
