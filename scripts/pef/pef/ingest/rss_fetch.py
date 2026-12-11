"""Conditional RSS/Atom retrieval with durable feed checkpoints."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from email.utils import format_datetime, parsedate_to_datetime
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .. import config as pef_config
from ..config import ensure_directories
from .source_registry import record_attempt
from .sources import USER_AGENT, slug_id


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def checkpoints_dir() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "feed-checkpoints"
    path.mkdir(parents=True, exist_ok=True)
    return path


def checkpoint_path(feed_id: str) -> Path:
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in feed_id)[:120]
    return checkpoints_dir() / f"{safe}.json"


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
        "lastSuccessAt": None,
        "lastAttemptAt": None,
    }


def save_checkpoint(payload: dict[str, Any]) -> None:
    path = checkpoint_path(payload["feedId"])
    tmp = path.with_suffix(".tmp")
    payload = dict(payload)
    payload["updatedAt"] = _utc_now()
    # Bound seen URL list.
    seen = list(dict.fromkeys(payload.get("seenUrls") or []))[-2000:]
    payload["seenUrls"] = seen
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def fetch_feed_conditional(
    feed: dict[str, Any],
    *,
    limit: int = 40,
    timeout: int = 25,
) -> dict[str, Any]:
    """Fetch one RSS/Atom feed using If-None-Match / If-Modified-Since when available."""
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
            return {
                "ok": True,
                "notModified": True,
                "feedId": feed_id,
                "items": [],
                "status": 304,
            }
        msg = f"HTTP {error.code}: {error.reason}"
        cooldown = 900 if error.code in {429, 503} else 300
        record_attempt(feed_id, success=False, error=msg, cooldown_seconds=cooldown)
        save_checkpoint(cp)
        return {"ok": False, "feedId": feed_id, "error": msg, "status": error.code, "items": []}
    except (URLError, TimeoutError, OSError) as error:
        msg = str(error)[:300]
        record_attempt(feed_id, success=False, error=msg, cooldown_seconds=300)
        save_checkpoint(cp)
        return {"ok": False, "feedId": feed_id, "error": msg, "items": []}

    content_hash = hashlib.sha256(raw).hexdigest()[:32]
    if content_hash and content_hash == cp.get("contentHash"):
        save_checkpoint(cp)
        record_attempt(feed_id, success=True)
        return {"ok": True, "notModified": True, "feedId": feed_id, "items": [], "status": status}

    try:
        import feedparser
    except Exception as error:
        record_attempt(feed_id, success=False, error=f"feedparser unavailable: {error}")
        return {"ok": False, "feedId": feed_id, "error": str(error), "items": []}

    parsed = feedparser.parse(body)
    seen = set(cp.get("seenUrls") or [])
    items: list[dict] = []
    new_urls: list[str] = []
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
        is_new = bool(link) and link not in seen
        if link:
            new_urls.append(link)
        items.append(
            {
                "title": title,
                "url": link or None,
                "published_at": published,
                "summary": summary[:2000] if summary else "",
                "source": "rss",
                "feedId": feed_id,
                "feedName": feed.get("publisher") or feed.get("name") or feed_id,
                "reliability": feed.get("reliability") or "reputable_secondary",
                "layer": (feed.get("infoCategories") or ["national"])[0],
                "isNew": is_new,
            }
        )

    cp["etag"] = etag or cp.get("etag")
    cp["lastModified"] = last_mod or cp.get("lastModified")
    cp["contentHash"] = content_hash
    cp["lastSuccessAt"] = _utc_now()
    cp["seenUrls"] = list(dict.fromkeys(list(cp.get("seenUrls") or []) + new_urls))
    save_checkpoint(cp)
    record_attempt(
        feed_id,
        success=True,
        relevant_articles=sum(1 for i in items if i.get("isNew")),
        etag=cp.get("etag"),
        last_modified=cp.get("lastModified"),
        content_hash=content_hash,
    )
    return {
        "ok": True,
        "notModified": False,
        "feedId": feed_id,
        "items": items,
        "newCount": sum(1 for i in items if i.get("isNew")),
        "status": status,
        "publisher": feed.get("publisher"),
    }
