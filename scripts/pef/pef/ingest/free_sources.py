"""Free / official political monitoring sources (no Media Cloud dependency).

Operational retrieval lives in rss_fetch.py / official_monitor.py and is invoked
by the research runner. This module remains a thin catalog facade.
"""

from __future__ import annotations

from typing import Any

from .rss_fetch import fetch_feed_conditional
from .source_registry import SOURCE_CATALOG, enabled_sources, public_health_summary


def list_free_sources() -> dict[str, Any]:
    return {
        "catalog": SOURCE_CATALOG,
        "enabledRss": enabled_sources(method="rss"),
        "enabledOfficialPages": enabled_sources(method="page_monitor"),
        "health": public_health_summary(),
        "note": (
            "Media Cloud is disabled by default. Routine monitoring uses RSS, official "
            "page monitors, OpenFEC, and optional GDELT. Catalog presence ≠ operational proof."
        ),
    }


def harvest_politics_rss(*, limit_per_feed: int = 15) -> dict[str, Any]:
    """Fetch metadata from enabled politics RSS feeds (used by research runner)."""
    items: list[dict] = []
    errors: list[dict] = []
    tested: list[dict] = []
    for feed in enabled_sources(method="rss"):
        result = fetch_feed_conditional(feed, limit=limit_per_feed)
        tested.append(
            {
                "feedId": feed["id"],
                "ok": bool(result.get("ok")),
                "notModified": bool(result.get("notModified")),
                "newCount": int(result.get("newCount") or 0),
                "error": result.get("error"),
            }
        )
        if not result.get("ok"):
            errors.append({"feedId": feed["id"], "error": result.get("error")})
            continue
        for row in result.get("items") or []:
            items.append(row)
    return {
        "ok": True,
        "count": len(items),
        "items": items,
        "errors": errors,
        "tested": tested,
    }
