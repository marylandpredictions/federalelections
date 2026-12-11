"""Free/public source adapters for PEF. No paywall bypassing."""

from __future__ import annotations

import json
import re
import time
from datetime import datetime
from typing import Any
from urllib.parse import quote_plus, urlencode
from urllib.request import Request, urlopen

# Any is used by historical helpers below.

from ..config import RUNTIME_DIR, ensure_directories

USER_AGENT = "FEA-PEF/0.1 (+https://fedelectionsanalysis.com; research; local-nlp)"


def _cache_get(key: str, max_age_seconds: int = 3600) -> Any | None:
    ensure_directories()
    path = RUNTIME_DIR / "cache" / f"{key}.json"
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        if time.time() - float(payload.get("cachedAt") or 0) > max_age_seconds:
            return None
        return payload.get("data")
    except Exception:
        return None


def _cache_set(key: str, data: Any) -> None:
    ensure_directories()
    path = RUNTIME_DIR / "cache" / f"{key}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"cachedAt": time.time(), "data": data}, indent=2) + "\n",
        encoding="utf-8",
    )


def _http_get_json(url: str, timeout: int = 20) -> Any:
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
    with urlopen(request, timeout=timeout) as response:
        return json.loads(response.read().decode("utf-8"))


def _http_get_text(url: str, timeout: int = 20) -> str:
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    with urlopen(request, timeout=timeout) as response:
        return response.read().decode("utf-8", errors="replace")


def slug_id(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def discover_candidates_from_seed(seed: list[dict]) -> list[dict]:
    """Expand/normalize the seed list. Network discovery is additive and best-effort."""
    out = []
    seen = set()
    for row in seed:
        cand = {
            "id": row.get("id") or slug_id(row["name"]),
            "name": row["name"],
            "party": row.get("party") or "O",
            "office": row.get("office") or "",
            "state": row.get("state"),
            "status": row.get("status") or "monitoring",
            "aliases": row.get("aliases") or [],
            "pollingSignal": row.get("pollingSignal") or 0.2,
            "eligibility": row.get("eligibility") or ["seed_list"],
            "source": row.get("source") or "seed",
        }
        if cand["id"] in seen:
            continue
        seen.add(cand["id"])
        out.append(cand)
    # Always retain emerging bucket as conceptual residual (handled in model).
    return out


def fetch_gdelt_docs(
    query: str,
    *,
    maxrecords: int = 25,
    start: str | None = None,
    end: str | None = None,
) -> list[dict]:
    """GDELT DOC 2.0 ArtList. Optional startdatetime/enddatetime enable segmented historical pulls."""
    key = "gdelt_" + slug_id(f"{query}_{start or ''}_{end or ''}")[:50]
    cached = _cache_get(key, max_age_seconds=1800)
    if cached is not None:
        return cached
    params: dict[str, str] = {
        "query": f'"{query}" (president OR presidential OR candidacy OR campaign OR announce)',
        "mode": "ArtList",
        "format": "json",
        "maxrecords": str(maxrecords),
        "sort": "DateDesc",
    }
    # GDELT expects YYYYMMDDHHMMSS for bounded historical queries.
    if start:
        params["startdatetime"] = start.replace("-", "")[:8] + "000000"
    if end:
        params["enddatetime"] = end.replace("-", "")[:8] + "235959"
    url = f"https://api.gdeltproject.org/api/v2/doc/doc?{urlencode(params)}"
    try:
        payload = _http_get_json(url)
        articles = payload.get("articles") or []
        _cache_set(key, articles)
        return articles
    except Exception as error:
        # Do not cache empty results for rate limits / transient failures.
        if "429" in str(error) or "rate" in str(error).lower():
            raise
        raise


def fetch_gdelt_historical(
    query: str,
    *,
    start: str,
    end: str,
    days_per_window: int = 90,
    maxrecords_per_window: int = 40,
) -> dict[str, Any]:
    """Deep multi-year GDELT retrieval via date-range segmentation + dedupe."""
    from datetime import date, timedelta

    cursor = date.fromisoformat(start[:10])
    end_d = date.fromisoformat(end[:10])
    seen_urls: set[str] = set()
    articles: list[dict] = []
    failures: list[dict] = []
    windows = 0
    while cursor <= end_d:
        window_end = min(cursor + timedelta(days=days_per_window - 1), end_d)
        windows += 1
        try:
            batch = fetch_gdelt_docs(
                query,
                maxrecords=maxrecords_per_window,
                start=cursor.isoformat(),
                end=window_end.isoformat(),
            )
            for row in batch:
                url = row.get("url") or ""
                if url and url in seen_urls:
                    continue
                if url:
                    seen_urls.add(url)
                articles.append(row)
            time.sleep(0.35)
        except Exception as error:
            failures.append(
                {
                    "window": [cursor.isoformat(), window_end.isoformat()],
                    "error": str(error),
                }
            )
        cursor = window_end + timedelta(days=1)
    return {
        "ok": True,
        "query": query,
        "start": start,
        "end": end,
        "windows": windows,
        "articleCount": len(articles),
        "articles": articles,
        "failedWindows": failures,
    }


def fetch_openfec_candidate_search(name: str, *, cycle: int = 2028, api_key: str = "DEMO_KEY") -> list[dict]:
    """OpenFEC candidate search hits — NOT proof of a presidential campaign filing."""
    key = f"fec_search_{cycle}_" + slug_id(name)[:40]
    cached = _cache_get(key, max_age_seconds=6 * 3600)
    if cached is not None:
        return cached
    import os

    api_key = os.environ.get("OPENFEC_API_KEY") or api_key
    q = quote_plus(name)
    url = (
        f"https://api.open.fec.gov/v1/candidates/search/?q={q}&cycle={cycle}"
        f"&office=P&api_key={api_key}&per_page=20"
    )
    try:
        payload = _http_get_json(url)
        results = payload.get("results") or []
        _cache_set(key, results)
        time.sleep(0.25)
        return results
    except Exception:
        _cache_set(key, [])
        raise


def fetch_openfec_filings(name: str, *, cycle: int = 2028, api_key: str = "DEMO_KEY") -> list[dict]:
    """Retrieve filings only after resolving a presidential candidate id.

    Candidate search results alone are never returned as filings.
    """
    key = f"fec_filings_{cycle}_" + slug_id(name)[:40]
    cached = _cache_get(key, max_age_seconds=6 * 3600)
    if cached is not None:
        return cached
    import os

    api_key = os.environ.get("OPENFEC_API_KEY") or api_key
    matches = fetch_openfec_candidate_search(name, cycle=cycle, api_key=api_key)
    filings: list[dict] = []
    for match in matches[:3]:
        cand_id = match.get("candidate_id")
        office = (match.get("office") or match.get("office_full") or "").upper()
        if not cand_id:
            continue
        # Require presidential office when the field is present.
        if office and office not in {"P", "PRESIDENT", ""} and "PRESIDENT" not in office:
            continue
        url = (
            f"https://api.open.fec.gov/v1/candidate/{cand_id}/filings/"
            f"?cycle={cycle}&api_key={api_key}&per_page=20"
        )
        try:
            payload = _http_get_json(url)
            for row in payload.get("results") or []:
                form_type = str(row.get("form_type") or "")
                # Keep only forms commonly associated with candidacy registration.
                if form_type and not form_type.upper().startswith(("F1", "F2")):
                    continue
                filings.append(
                    {
                        **row,
                        "candidate_id": cand_id,
                        "candidate_name": match.get("name"),
                        "fec_form_type": form_type,
                        "is_presidential_filing": True,
                        "source_note": "openfec_filings_endpoint",
                    }
                )
            time.sleep(0.25)
        except Exception:
            continue
    _cache_set(key, filings)
    return filings


def fetch_rss_items(feed_url: str, *, limit: int = 40) -> list[dict]:
    key = "rss_" + slug_id(feed_url)[-40:]
    cached = _cache_get(key, max_age_seconds=900)
    if cached is not None:
        return cached
    try:
        import feedparser
    except Exception as error:
        raise RuntimeError("feedparser is required for RSS ingestion") from error
    parsed = feedparser.parse(feed_url)
    items = []
    for entry in parsed.entries[:limit]:
        published = None
        if getattr(entry, "published_parsed", None):
            published = datetime(*entry.published_parsed[:6]).date().isoformat()
        items.append(
            {
                "title": entry.get("title"),
                "url": entry.get("link"),
                "published_at": published,
                "summary": entry.get("summary"),
                "source": feed_url,
            }
        )
    _cache_set(key, items)
    return items
