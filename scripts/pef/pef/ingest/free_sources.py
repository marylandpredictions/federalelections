"""Free / official political monitoring sources (no Media Cloud dependency).

RSS and curated public pages only. Respect robots/terms; no paywall bypass.
"""

from __future__ import annotations

from typing import Any

from .sources import fetch_rss_items

# Curated public politics RSS feeds. Titles/metadata only until relevance passes.
PUBLIC_POLITICS_FEEDS: list[dict[str, str]] = [
    {
        "id": "fec-press",
        "name": "FEC press releases",
        "url": "https://www.fec.gov/rss/press-releases.rss",
        "layer": "national",
        "reliability": "official",
    },
    {
        "id": "whitehouse-briefing",
        "name": "White House briefing room",
        "url": "https://www.whitehouse.gov/briefing-room/feed/",
        "layer": "national",
        "reliability": "official",
    },
    {
        "id": "ballotpedia-elections",
        "name": "Ballotpedia elections",
        "url": "https://ballotpedia.org/feed/news/elections",
        "layer": "calendar",
        "reliability": "reputable_secondary",
    },
]

# Official page bookmarks for verification / calendar (fetched on demand).
OFFICIAL_PAGES: list[dict[str, str]] = [
    {
        "id": "dnc",
        "name": "Democratic National Committee",
        "url": "https://democrats.org/",
        "party": "D",
    },
    {
        "id": "rnc",
        "name": "Republican National Committee",
        "url": "https://www.gop.com/",
        "party": "R",
    },
    {
        "id": "fec-dates",
        "name": "FEC election dates",
        "url": "https://www.fec.gov/introduction-campaign-finance/how-to-research-public-records/election-dates/",
        "party": "ALL",
    },
    {
        "id": "fec-deadlines",
        "name": "FEC dates and deadlines",
        "url": "https://www.fec.gov/help-candidates-and-committees/dates-and-deadlines/",
        "party": "ALL",
    },
    {
        "id": "green-papers",
        "name": "The Green Papers",
        "url": "https://www.thegreenpapers.com/",
        "party": "ALL",
    },
]


def list_free_sources() -> dict[str, Any]:
    return {
        "rssFeeds": PUBLIC_POLITICS_FEEDS,
        "officialPages": OFFICIAL_PAGES,
        "note": (
            "Media Cloud is supplementary and disabled by default. Routine monitoring "
            "uses GDELT, RSS, OpenFEC, and official pages."
        ),
    }


def harvest_politics_rss(*, limit_per_feed: int = 15) -> dict[str, Any]:
    """Fetch metadata from public politics RSS feeds (best-effort)."""
    items: list[dict] = []
    errors: list[dict] = []
    for feed in PUBLIC_POLITICS_FEEDS:
        try:
            rows = fetch_rss_items(feed["url"], limit=limit_per_feed)
            for row in rows:
                items.append(
                    {
                        **row,
                        "feedId": feed["id"],
                        "feedName": feed["name"],
                        "layer": feed.get("layer"),
                        "reliability": feed.get("reliability"),
                        "source": "rss",
                    }
                )
        except Exception as error:
            errors.append({"feedId": feed["id"], "error": str(error)[:300]})
    return {"ok": True, "count": len(items), "items": items, "errors": errors}
