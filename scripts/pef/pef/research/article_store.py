"""Persistent cross-candidate article cache for PEF."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse, urlunparse

from ..config import DATA_DIR, ensure_directories


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def normalize_url(url: str | None) -> str | None:
    if not url:
        return None
    try:
        parsed = urlparse(url.strip())
    except Exception:
        return None
    if parsed.scheme not in {"http", "https"}:
        return None
    # Drop fragments; keep query (may be required) but strip common tracking params later if needed.
    cleaned = parsed._replace(fragment="")
    return urlunparse(cleaned)


def article_fingerprint(url: str | None, *, title: str = "") -> str:
    key = normalize_url(url) or f"title:{title.strip().lower()[:200]}"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()[:20]


def articles_dir() -> Path:
    ensure_directories()
    path = DATA_DIR / "articles" / "store"
    path.mkdir(parents=True, exist_ok=True)
    return path


def article_path(fingerprint: str) -> Path:
    return articles_dir() / f"{fingerprint}.json"


def load_article(fingerprint: str) -> dict[str, Any] | None:
    path = article_path(fingerprint)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def save_article(record: dict[str, Any]) -> dict[str, Any]:
    fp = record.get("fingerprint") or article_fingerprint(record.get("url"), title=record.get("title") or "")
    existing = load_article(fp) or {}
    merged = {**existing, **record, "fingerprint": fp, "updatedAt": _utc_now()}
    # Never discard previously retrieved full text for a weaker evidence level.
    prev_level = existing.get("evidence_level") or ""
    new_level = record.get("evidence_level") or ""
    rank = {"unavailable": 0, "headline_only": 1, "excerpt": 2, "full_text": 3}
    if rank.get(prev_level, 0) > rank.get(new_level, 0) and existing.get("text"):
        merged["text"] = existing["text"]
        merged["evidence_level"] = prev_level
    # Merge candidate associations.
    cands = set(existing.get("candidateIds") or [])
    cands.update(record.get("candidateIds") or [])
    if record.get("candidateId"):
        cands.add(record["candidateId"])
    merged["candidateIds"] = sorted(cands)
    # Merge NLP extractions by rule version + event id.
    by_id = {e.get("event_id"): e for e in (existing.get("extractions") or []) if e.get("event_id")}
    for event in record.get("extractions") or []:
        eid = event.get("event_id")
        if eid:
            by_id[eid] = event
    merged["extractions"] = list(by_id.values())
    if not merged.get("retrievedAt"):
        merged["retrievedAt"] = existing.get("retrievedAt") or _utc_now()
    atomic_write_json(article_path(fp), merged)
    return merged


def import_timeline_articles(timeline: dict[str, Any]) -> dict[str, Any]:
    """Import fingerprints/URLs from a legacy candidate timeline without inventing full text."""
    candidate_id = timeline.get("candidateId")
    imported = 0
    reused = 0
    for event in timeline.get("events") or []:
        url = event.get("source_url") or event.get("sourceUrl")
        title = (event.get("excerpt") or "")[:120]
        fp = article_fingerprint(url, title=title)
        existing = load_article(fp)
        if existing:
            reused += 1
            save_article(
                {
                    **existing,
                    "candidateId": candidate_id,
                    "candidateIds": list(existing.get("candidateIds") or []) + ([candidate_id] if candidate_id else []),
                }
            )
            continue
        # Persist metadata only — do not pretend full text exists.
        save_article(
            {
                "fingerprint": fp,
                "url": normalize_url(url),
                "title": title,
                "text": "",
                "evidence_level": event.get("evidence_level") or "headline_only",
                "published_at": event.get("publication_date") or event.get("event_date"),
                "source": (event.get("extras") or {}).get("source") or event.get("source") or "legacy_timeline",
                "candidateId": candidate_id,
                "candidateIds": [candidate_id] if candidate_id else [],
                "legacyImport": True,
                "note": "Imported from timeline metadata; full text not available in original artifact.",
            }
        )
        imported += 1
    return {"imported": imported, "reused": reused, "candidateId": candidate_id}
