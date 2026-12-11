"""Official page change monitoring (hash-based; no indiscriminate site scraping)."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from .. import config as pef_config
from ..config import ensure_directories
from .source_registry import record_attempt
from .sources import USER_AGENT

# Lightweight keyword screen for presidential-relevance on official pages.
RELEVANCE = re.compile(
    r"\b(presidential|2028|primary|caucus|debate|nomination|ballot|filing deadline|"
    r"exploratory|candidacy|convention|delegate)\b",
    re.I,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def state_dir() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "official-pages"
    path.mkdir(parents=True, exist_ok=True)
    return path


def page_state_path(source_id: str) -> Path:
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in source_id)[:120]
    return state_dir() / f"{safe}.json"


def load_page_state(source_id: str) -> dict[str, Any]:
    path = page_state_path(source_id)
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    return {"sourceId": source_id, "contentHash": None, "lastSuccessAt": None, "excerpts": []}


def save_page_state(payload: dict[str, Any]) -> None:
    path = page_state_path(payload["sourceId"])
    tmp = path.with_suffix(".tmp")
    payload = dict(payload)
    payload["updatedAt"] = _utc_now()
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _strip_html(html: str) -> str:
    text = re.sub(r"(?is)<(script|style).*?>.*?</\1>", " ", html)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def monitor_official_page(source: dict[str, Any], *, timeout: int = 25) -> dict[str, Any]:
    """Fetch one official page, detect meaningful hash changes, return relevant excerpts."""
    source_id = source["id"]
    url = source["url"]
    state = load_page_state(source_id)
    try:
        req = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/html,*/*"})
        with urlopen(req, timeout=timeout) as resp:  # noqa: S310 - curated official URLs
            raw = resp.read(1_500_000)
            status = getattr(resp, "status", 200)
            html = raw.decode("utf-8", errors="replace")
    except (HTTPError, URLError, TimeoutError, OSError) as error:
        msg = str(error)[:300]
        record_attempt(source_id, success=False, error=msg, cooldown_seconds=600)
        return {"ok": False, "sourceId": source_id, "error": msg, "changed": False, "items": []}

    text = _strip_html(html)
    content_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()[:32]
    changed = content_hash != state.get("contentHash")
    # Extract sentences mentioning presidential/calendar cues.
    sentences = re.split(r"(?<=[.!?])\s+", text)
    relevant = []
    for sentence in sentences:
        if len(sentence) < 40 or len(sentence) > 400:
            continue
        if RELEVANCE.search(sentence):
            relevant.append(sentence.strip())
        if len(relevant) >= 12:
            break

    state["contentHash"] = content_hash
    state["lastSuccessAt"] = _utc_now()
    state["excerpts"] = relevant[:20]
    state["url"] = url
    state["publisher"] = source.get("publisher")
    save_page_state(state)
    record_attempt(
        source_id,
        success=True,
        relevant_articles=len(relevant) if changed else 0,
        content_hash=content_hash,
    )

    items = []
    if changed and relevant:
        for excerpt in relevant[:8]:
            items.append(
                {
                    "title": f"{source.get('publisher') or source_id} page update",
                    "url": url,
                    "published_at": _utc_now()[:10],
                    "summary": excerpt,
                    "text": excerpt,
                    "source": "official",
                    "feedId": source_id,
                    "reliability": source.get("reliability") or "official",
                    "layer": "official",
                    "evidence_level": "official_record",
                    "isNew": True,
                }
            )
    return {
        "ok": True,
        "sourceId": source_id,
        "changed": changed,
        "status": status,
        "relevantExcerpts": len(relevant),
        "items": items,
    }
