"""Permitted full-text article retrieval for PEF (no paywall bypass)."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse
from urllib.request import Request, urlopen

USER_AGENT = "FEA-PEF/1.0 (+https://github.com/marylandpredictions/federalelections)"
BLOCKED_SCHEMES = {"file", "ftp", "data", "javascript"}
MAX_BYTES = 1_500_000


def _is_public_host(host: str) -> bool:
    host = (host or "").lower().strip(".")
    if not host or host in {"localhost", "127.0.0.1", "0.0.0.0", "::1"}:
        return False
    if host.endswith(".local") or host.endswith(".internal"):
        return False
    # Block obvious private / link-local literals.
    if host.startswith("10.") or host.startswith("192.168.") or host.startswith("169.254."):
        return False
    if host.startswith("172."):
        try:
            second = int(host.split(".")[1])
            if 16 <= second <= 31:
                return False
        except (IndexError, ValueError):
            pass
    return True


def _safe_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
    except Exception:
        return False
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    if parsed.scheme.lower() in BLOCKED_SCHEMES:
        return False
    # Strip credentials from consideration; never log userinfo.
    if parsed.username or parsed.password:
        return False
    return _is_public_host(parsed.hostname or "")


def extract_with_trafilatura(html: str, url: str | None = None) -> str | None:
    try:
        import trafilatura
    except Exception:
        return None
    try:
        text = trafilatura.extract(html, url=url, include_comments=False, include_tables=False)
        return text.strip() if text else None
    except Exception:
        return None


def extract_with_bs4(html: str) -> str | None:
    try:
        from bs4 import BeautifulSoup
    except Exception:
        return None
    try:
        soup = BeautifulSoup(html, "html.parser")
        for tag in soup(["script", "style", "noscript", "nav", "footer", "header"]):
            tag.decompose()
        text = " ".join(soup.get_text(" ", strip=True).split())
        return text if len(text) > 120 else None
    except Exception:
        return None


def fetch_article_text(url: str | None, *, title_fallback: str = "", timeout: int = 20) -> dict[str, Any]:
    """Retrieve accessible article body. Never bypasses paywalls.

    Returns evidence_level: full_text | excerpt | headline_only | unavailable
    """
    if not url or not _safe_url(url):
        return {
            "ok": False,
            "text": title_fallback or "",
            "evidence_level": "headline_only" if title_fallback else "unavailable",
            "error": "invalid_or_blocked_url",
        }
    try:
        req = Request(url, headers={"User-Agent": USER_AGENT})
        with urlopen(req, timeout=timeout) as resp:  # noqa: S310
            final = resp.geturl()
            if not _safe_url(final):
                return {
                    "ok": False,
                    "text": title_fallback or "",
                    "evidence_level": "headline_only" if title_fallback else "unavailable",
                    "error": "unsafe_redirect",
                }
            raw = resp.read(MAX_BYTES + 1)
            if len(raw) > MAX_BYTES:
                return {
                    "ok": False,
                    "text": title_fallback or "",
                    "evidence_level": "headline_only" if title_fallback else "unavailable",
                    "error": "response_too_large",
                }
            charset = resp.headers.get_content_charset() or "utf-8"
            html = raw.decode(charset, errors="replace")
    except Exception as error:
        return {
            "ok": False,
            "text": title_fallback or "",
            "evidence_level": "headline_only" if title_fallback else "unavailable",
            "error": str(error),
        }

    text = extract_with_trafilatura(html, url=url) or extract_with_bs4(html)
    if text and len(text) >= 400:
        return {"ok": True, "text": text, "evidence_level": "full_text", "url": url}
    if text and len(text) >= 80:
        return {"ok": True, "text": text, "evidence_level": "excerpt", "url": url}
    return {
        "ok": False,
        "text": title_fallback or "",
        "evidence_level": "headline_only" if title_fallback else "unavailable",
        "error": "extract_empty",
        "url": url,
    }
