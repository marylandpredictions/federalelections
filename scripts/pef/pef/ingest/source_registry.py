"""Durable PEF research source registry and health monitoring."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories

# Curated feeds with publicly documented RSS/Atom URLs only.
# Status fields are filled at runtime; do not treat catalog presence as operational proof.
SOURCE_CATALOG: list[dict[str, Any]] = [
    {
        "id": "npr-politics",
        "publisher": "NPR",
        "category": "national_news",
        "method": "rss",
        "url": "https://feeds.npr.org/1014/rss.xml",
        "infoCategories": ["national", "presidential", "congress"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": True,
    },
    {
        "id": "pbs-newshour-politics",
        "publisher": "PBS NewsHour",
        "category": "national_news",
        "method": "rss",
        "url": "https://www.pbs.org/newshour/feeds/rss/politics",
        "infoCategories": ["national", "presidential"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": True,
    },
    {
        "id": "the-hill-news",
        "publisher": "The Hill",
        "category": "national_news",
        "method": "rss",
        "url": "https://thehill.com/news/feed/",
        "infoCategories": ["national", "congress", "presidential"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": True,
    },
    {
        "id": "politico-politics",
        "publisher": "Politico",
        "category": "national_news",
        "method": "rss",
        "url": "https://rss.politico.com/politics-news.xml",
        "infoCategories": ["national", "presidential", "campaign"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": True,
    },
    {
        # Live probe 2026-12-10: prior /rss/press-releases.rss returned HTTP 404.
        # Prefer page monitor of the press landing page until a stable feed is confirmed.
        "id": "fec-press",
        "publisher": "Federal Election Commission",
        "category": "official",
        "method": "page_monitor",
        "url": "https://www.fec.gov/press/",
        "infoCategories": ["campaign_finance", "calendar"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "press_archive",
        "enabledDefault": True,
    },
    {
        # Live probe 2026-12-10: /briefing-room/feed/ returned HTTP 404. Disabled pending a working URL.
        "id": "whitehouse-briefing",
        "publisher": "White House",
        "category": "official",
        "method": "rss",
        "url": "https://www.whitehouse.gov/briefing-room/feed/",
        "infoCategories": ["national", "administration"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "recent_feed_only",
        "enabledDefault": False,
    },
    {
        # Live probe returned HTTP 202 with zero parseable entries — keep disabled until usable.
        "id": "ballotpedia-elections",
        "publisher": "Ballotpedia",
        "category": "election_research",
        "method": "rss",
        "url": "https://ballotpedia.org/feed/news/elections",
        "infoCategories": ["calendar", "elections"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": False,
    },
    {
        "id": "gdelt",
        "publisher": "GDELT Project",
        "category": "news_index",
        "method": "api",
        "url": "https://api.gdeltproject.org/api/v2/doc/doc",
        "infoCategories": ["national", "candidate", "historical"],
        "parties": ["ALL"],
        "reliability": "index",
        "historical": "api_windows",
        "enabledDefault": True,
        "optional": True,
    },
    {
        "id": "mediacloud",
        "publisher": "Media Cloud",
        "category": "news_index",
        "method": "api",
        "url": "https://api.mediacloud.org/",
        "infoCategories": ["historical"],
        "parties": ["ALL"],
        "reliability": "index",
        "historical": "api_windows",
        "enabledDefault": False,
        "optional": True,
    },
    {
        "id": "openfec",
        "publisher": "OpenFEC / FEC API",
        "category": "official",
        "method": "api",
        "url": "https://api.open.fec.gov/v1/",
        "infoCategories": ["campaign_finance", "candidate_discovery"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "filings",
        "enabledDefault": True,
    },
    {
        "id": "dnc-site",
        "publisher": "Democratic National Committee",
        "category": "official_party",
        "method": "page_monitor",
        "url": "https://democrats.org/",
        "infoCategories": ["party", "calendar", "democratic"],
        "parties": ["D"],
        "reliability": "official",
        "historical": "site_archive_limited",
        "enabledDefault": True,
    },
    {
        "id": "rnc-site",
        "publisher": "Republican National Committee",
        "category": "official_party",
        "method": "page_monitor",
        "url": "https://www.gop.com/",
        "infoCategories": ["party", "calendar", "republican"],
        "parties": ["R"],
        "reliability": "official",
        "historical": "site_archive_limited",
        "enabledDefault": True,
    },
    {
        "id": "fec-election-dates",
        "publisher": "FEC election dates",
        "category": "calendar",
        "method": "page_monitor",
        "url": "https://www.fec.gov/introduction-campaign-finance/how-to-research-public-records/election-dates/",
        "infoCategories": ["calendar"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "page",
        "enabledDefault": True,
    },
    {
        "id": "fec-deadlines",
        "publisher": "FEC dates and deadlines",
        "category": "calendar",
        "method": "page_monitor",
        "url": "https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/",
        "infoCategories": ["calendar", "campaign_finance"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "page",
        "enabledDefault": True,
    },
    {
        "id": "green-papers",
        "publisher": "The Green Papers",
        "category": "election_research",
        "method": "page_monitor",
        "url": "https://www.thegreenpapers.com/",
        "infoCategories": ["calendar", "primaries"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "site_archive",
        "enabledDefault": True,
    },
    {
        "id": "iowa-sos",
        "publisher": "Iowa Secretary of State",
        "category": "early_state",
        "method": "page_monitor",
        "url": "https://sos.iowa.gov/elections",
        "infoCategories": ["calendar", "primaries", "caucus"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "page",
        "enabledDefault": True,
    },
    {
        "id": "nh-sos",
        "publisher": "New Hampshire Secretary of State",
        "category": "early_state",
        "method": "page_monitor",
        "url": "https://www.sos.nh.gov/elections/elections",
        "infoCategories": ["calendar", "primaries"],
        "parties": ["ALL"],
        "reliability": "official",
        "historical": "page",
        "enabledDefault": True,
    },
    {
        "id": "abc-politics",
        "publisher": "ABC News",
        "category": "national_news",
        "method": "rss",
        "url": "https://abcnews.go.com/abcnews/politicsheadlines",
        "infoCategories": ["national", "presidential"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": True,
    },
    {
        "id": "cbs-politics",
        "publisher": "CBS News",
        "category": "national_news",
        "method": "rss",
        "url": "https://www.cbsnews.com/latest/rss/politics",
        "infoCategories": ["national", "presidential"],
        "parties": ["ALL"],
        "reliability": "reputable_secondary",
        "historical": "recent_feed_only",
        "enabledDefault": True,
    },
]


def load_candidate_official_sources() -> list[dict[str, Any]]:
    """Load curated candidate official page monitors (government/campaign URLs only)."""
    path = pef_config.DATA_DIR / "research" / "candidate-official-sources.json"
    if not path.exists():
        return []
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    out: list[dict[str, Any]] = []
    for cand in (payload.get("candidates") or {}).values():
        cid = cand.get("candidateId")
        party = cand.get("party") or "ALL"
        for src in cand.get("sources") or []:
            sid = src.get("id")
            url = src.get("url")
            if not sid or not url:
                continue
            out.append(
                {
                    "id": sid,
                    "publisher": src.get("label") or sid,
                    "category": "candidate_official",
                    "method": "page_monitor",
                    "url": url,
                    "infoCategories": ["candidate", "presidential"],
                    "parties": [party],
                    "reliability": "official",
                    "historical": "site_archive_limited",
                    "enabledDefault": True,
                    "candidateId": cid,
                }
            )
    return out


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def registry_path() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "source-registry.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def empty_registry() -> dict[str, Any]:
    sources = {}
    catalog = list(SOURCE_CATALOG) + load_candidate_official_sources()
    for row in catalog:
        sources[row["id"]] = {
            **row,
            "enabled": bool(row.get("enabledDefault", True)),
            "lastAttemptAt": None,
            "lastSuccessAt": None,
            "lastError": None,
            "consecutiveFailures": 0,
            "relevantArticles": 0,
            "verifiedDevelopments": 0,
            "cooldownUntil": None,
            "etag": None,
            "lastModified": None,
            "contentHash": None,
            "status": "never_contacted",
        }
    return {
        "schemaVersion": "pef-source-registry-v1",
        "updatedAt": None,
        "sources": sources,
        "note": (
            "Catalog entries are candidates. Operational status requires successful retrieval, "
            "usable content, and pipeline processing — not merely a listed URL."
        ),
    }


def load_registry() -> dict[str, Any]:
    path = registry_path()
    if path.exists():
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            # Merge new catalog entries without wiping health.
            base = empty_registry()
            existing = payload.get("sources") or {}
            for sid, meta in base["sources"].items():
                if sid in existing:
                    prior = existing[sid]
                    merged = {**meta, **prior}
                    # Catalog URL/method/publisher fields remain authoritative.
                    for key in (
                        "url",
                        "method",
                        "publisher",
                        "category",
                        "reliability",
                        "historical",
                        "enabledDefault",
                        "infoCategories",
                        "parties",
                        "optional",
                    ):
                        if key in meta:
                            merged[key] = meta.get(key)
                    # Enabled: catalog enabledDefault wins unless an explicit operator override.
                    if prior.get("operatorOverride") is True:
                        merged["enabled"] = bool(prior.get("enabled", meta.get("enabledDefault", True)))
                        merged["operatorOverride"] = True
                    else:
                        merged["enabled"] = bool(meta.get("enabledDefault", True))
                        merged.pop("operatorOverride", None)
                    base["sources"][sid] = merged
                else:
                    base["sources"][sid] = meta
            return base
        except json.JSONDecodeError:
            pass
    return empty_registry()


def save_registry(registry: dict[str, Any]) -> None:
    registry = dict(registry)
    registry["updatedAt"] = _utc_now()
    path = registry_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(registry, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def record_attempt(
    source_id: str,
    *,
    success: bool,
    error: str | None = None,
    relevant_articles: int = 0,
    verified: int = 0,
    etag: str | None = None,
    last_modified: str | None = None,
    content_hash: str | None = None,
    cooldown_seconds: float | None = None,
) -> dict[str, Any]:
    registry = load_registry()
    row = registry["sources"].setdefault(source_id, {"id": source_id, "enabled": True})
    row["lastAttemptAt"] = _utc_now()
    if success:
        row["lastSuccessAt"] = _utc_now()
        row["lastError"] = None
        row["consecutiveFailures"] = 0
        row["status"] = "ok"
        row["relevantArticles"] = int(row.get("relevantArticles") or 0) + int(relevant_articles)
        row["verifiedDevelopments"] = int(row.get("verifiedDevelopments") or 0) + int(verified)
        if etag is not None:
            row["etag"] = etag
        if last_modified is not None:
            row["lastModified"] = last_modified
        if content_hash is not None:
            row["contentHash"] = content_hash
        row["cooldownUntil"] = None
    else:
        row["lastError"] = (error or "unknown")[:500]
        row["consecutiveFailures"] = int(row.get("consecutiveFailures") or 0) + 1
        row["status"] = "error"
        if cooldown_seconds:
            from datetime import timedelta

            until = datetime.now(timezone.utc) + timedelta(seconds=float(cooldown_seconds))
            row["cooldownUntil"] = until.replace(microsecond=0).isoformat().replace("+00:00", "Z")
            row["status"] = "cooling"
        # Auto-disable only after sustained failures (not a single miss).
        if int(row["consecutiveFailures"]) >= 8:
            row["status"] = "degraded"
    save_registry(registry)
    return row


def enabled_sources(*, method: str | None = None) -> list[dict[str, Any]]:
    registry = load_registry()
    out = []
    for row in (registry.get("sources") or {}).values():
        if not row.get("enabled", True):
            continue
        if method and row.get("method") != method:
            continue
        cool = row.get("cooldownUntil")
        if cool:
            try:
                if datetime.now(timezone.utc) < datetime.fromisoformat(cool.replace("Z", "+00:00")):
                    continue
            except ValueError:
                pass
        out.append(row)
    return out


def public_health_summary() -> dict[str, Any]:
    registry = load_registry()
    sources = list((registry.get("sources") or {}).values())
    return {
        "updatedAt": registry.get("updatedAt"),
        "enabled": sum(1 for s in sources if s.get("enabled")),
        "ok": sum(1 for s in sources if s.get("status") == "ok"),
        "cooling": sum(1 for s in sources if s.get("status") == "cooling"),
        "error": sum(1 for s in sources if s.get("status") == "error"),
        "neverContacted": sum(1 for s in sources if s.get("status") == "never_contacted"),
        "sources": [
            {
                "id": s.get("id"),
                "publisher": s.get("publisher"),
                "method": s.get("method"),
                "enabled": s.get("enabled"),
                "status": s.get("status"),
                "lastSuccessAt": s.get("lastSuccessAt"),
                "lastError": s.get("lastError"),
                "relevantArticles": s.get("relevantArticles"),
                "verifiedDevelopments": s.get("verifiedDevelopments"),
            }
            for s in sources
        ],
    }
