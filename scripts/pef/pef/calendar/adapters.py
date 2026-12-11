"""Source adapters for political calendar data (no paid AI)."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Any
from urllib.request import Request, urlopen

from .schema import normalize_calendar_event

USER_AGENT = "FEA-PEF/1.0 (+https://github.com/marylandpredictions/federalelections)"


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _eid(*parts: str) -> str:
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:16]
    return f"cal_{digest}"


def fetch_url(url: str, *, timeout: int = 30, max_bytes: int = 2_000_000) -> dict[str, Any]:
    """Safe HTTP GET with size cap. Returns {ok, text|error, status}."""
    try:
        req = Request(url, headers={"User-Agent": USER_AGENT})
        with urlopen(req, timeout=timeout) as resp:  # noqa: S310 - curated official URLs
            status = getattr(resp, "status", 200)
            raw = resp.read(max_bytes + 1)
            if len(raw) > max_bytes:
                return {"ok": False, "error": "response_too_large", "status": status, "url": url}
            charset = "utf-8"
            ctype = resp.headers.get_content_charset()
            if ctype:
                charset = ctype
            text = raw.decode(charset, errors="replace")
            return {"ok": True, "text": text, "status": status, "url": url}
    except Exception as error:  # network / DNS / SSL
        return {"ok": False, "error": str(error), "url": url}


def seed_2028_calendar_stubs() -> list[dict[str, Any]]:
    """Minimal confirmed current-cycle stubs only (no placeholder example deadlines).

    Upcoming primary/debate dates remain absent until official sources publish them.
    """
    retrieved = _utc_now()
    rows = [
        {
            "eventId": _eid("2028", "election-day"),
            "electionCycle": 2028,
            "category": "other",
            "name": "U.S. presidential election day",
            "party": "ALL",
            "scheduledDate": "2028-11-07",
            "publiclyAvailableDate": "2024-11-06",
            "status": "confirmed",
            "sourceUrl": "https://www.fec.gov/introduction-campaign-finance/how-to-research-public-records/election-dates/",
            "sourceReliability": "official",
            "layer": "national",
            "dataset": "current_cycle_confirmed",
        },
    ]
    for row in rows:
        row["retrievedAt"] = retrieved
    return [normalize_calendar_event(r) for r in rows]


def upcoming_only(events: list[dict[str, Any]], *, as_of: str | None = None) -> list[dict[str, Any]]:
    """Filter to current-cycle upcoming (or undated unknown) events for public display."""
    today = (as_of or _utc_now()[:10])[:10]
    out = []
    for event in events:
        if event.get("estimated") and event.get("status") == "unknown":
            continue  # never show placeholder examples
        if event.get("dataset") == "historical_training":
            continue
        scheduled = event.get("scheduledDate")
        if scheduled and str(scheduled)[:10] < today:
            continue
        out.append(event)
    return out


def parse_fec_election_dates_html(html: str, *, cycle: int = 2028) -> list[dict[str, Any]]:
    """Best-effort parse of FEC election-dates page for presidential election day."""
    events = []
    # Look for ISO-like or Month Day, Year near "general election"
    for match in re.finditer(
        r"(November|Nov\.?)\s+(\d{1,2}),?\s+(20\d{2})",
        html,
        flags=re.I,
    ):
        year = int(match.group(3))
        if year != cycle:
            continue
        month = 11
        day = int(match.group(2))
        scheduled = f"{year:04d}-{month:02d}-{day:02d}"
        events.append(
            normalize_calendar_event(
                {
                    "eventId": _eid(str(cycle), "fec-general", scheduled),
                    "electionCycle": cycle,
                    "category": "other",
                    "name": "General election (FEC page parse)",
                    "party": "ALL",
                    "scheduledDate": scheduled,
                    "publiclyAvailableDate": _utc_now()[:10],
                    "retrievedAt": _utc_now(),
                    "status": "confirmed",
                    "sourceUrl": "https://www.fec.gov/introduction-campaign-finance/how-to-research-public-records/election-dates/",
                    "sourceReliability": "official",
                    "layer": "national",
                }
            )
        )
        break
    return events


def ingest_fec_election_dates(*, cycle: int = 2028, offline: bool = False) -> dict[str, Any]:
    url = "https://www.fec.gov/introduction-campaign-finance/how-to-research-public-records/election-dates/"
    if offline:
        return {
            "ok": False,
            "source": "fec_election_dates",
            "error": "offline",
            "events": seed_2028_calendar_stubs(),
        }
    fetched = fetch_url(url)
    if not fetched.get("ok"):
        return {
            "ok": False,
            "source": "fec_election_dates",
            "error": fetched.get("error"),
            "events": seed_2028_calendar_stubs(),
        }
    events = parse_fec_election_dates_html(fetched["text"], cycle=cycle)
    if not events:
        events = seed_2028_calendar_stubs()
    return {"ok": True, "source": "fec_election_dates", "events": events, "url": url}


def merge_calendar_store(existing: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id = {e.get("eventId"): e for e in existing if e.get("eventId")}
    for event in incoming:
        eid = event.get("eventId")
        if not eid:
            continue
        prev = by_id.get(eid)
        if not prev:
            by_id[eid] = event
            continue
        # Versioned revision if scheduled date changed.
        if prev.get("scheduledDate") and event.get("scheduledDate") and prev["scheduledDate"] != event["scheduledDate"]:
            history = list(prev.get("revisionHistory") or [])
            history.append(
                {
                    "previousScheduledDate": prev["scheduledDate"],
                    "scheduledDate": event["scheduledDate"],
                    "publiclyAvailableDate": event.get("publiclyAvailableDate") or _utc_now()[:10],
                    "status": event.get("status"),
                }
            )
            merged = {**prev, **event, "previousScheduledDate": prev["scheduledDate"], "revisionHistory": history}
            by_id[eid] = merged
        else:
            by_id[eid] = {**prev, **event}
    return list(by_id.values())


def save_calendar(path, events: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "updatedAt": _utc_now(),
                "count": len(events),
                "events": events,
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
