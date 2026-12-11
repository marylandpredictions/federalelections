"""Durable search-result manifests so interrupted tasks resume without re-searching."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def manifests_dir() -> Path:
    ensure_directories()
    path = pef_config.DATA_DIR / "research" / "manifests"
    path.mkdir(parents=True, exist_ok=True)
    return path


def manifest_path(task_id: str) -> Path:
    safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in task_id)[:180]
    return manifests_dir() / f"{safe}.json"


ARTICLE_TERMINAL = {
    "processed",
    "irrelevant",
    "duplicate",
    "inaccessible",
    "rejected",
    "permanently_unavailable",
    "deferred",
}


def load_manifest(task_id: str) -> dict[str, Any] | None:
    path = manifest_path(task_id)
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None


def save_manifest(manifest: dict[str, Any]) -> dict[str, Any]:
    tid = manifest.get("taskId")
    if not tid:
        raise ValueError("manifest requires taskId")
    manifest = dict(manifest)
    manifest["updatedAt"] = _utc_now()
    path = manifest_path(tid)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)
    return manifest


def create_manifest_from_search(
    task: dict[str, Any],
    *,
    articles: list[dict[str, Any]],
    pagination_token: str | None = None,
    pagination_complete: bool = True,
    search_ok: bool = True,
) -> dict[str, Any]:
    existing = load_manifest(task["taskId"])
    if existing and existing.get("searchRequestCompleted") and existing.get("articles"):
        # Do not overwrite a completed search with another provider hit.
        return existing

    rows = []
    for article in articles:
        url = article.get("url")
        title = article.get("title") or ""
        rows.append(
            {
                "url": url,
                "title": title,
                "published_at": article.get("published_at"),
                "media_name": article.get("media_name"),
                "raw_id": article.get("raw_id"),
                "source": article.get("source") or task.get("source"),
                "status": "pending",
                "fingerprint": None,
            }
        )
    manifest = {
        "taskId": task["taskId"],
        "source": task.get("source"),
        "query": task.get("query"),
        "windowStart": task.get("windowStart"),
        "windowEnd": task.get("windowEnd"),
        "candidateId": task.get("candidateId"),
        "layer": task.get("layer"),
        "searchParams": {
            "maxPages": 1,
            "page": int(task.get("page") or 1),
        },
        "searchRequestCompleted": bool(search_ok),
        "searchResultPageCompleted": bool(search_ok),
        "allRelevantPagesRetrieved": bool(pagination_complete),
        "paginationToken": pagination_token,
        "paginationComplete": bool(pagination_complete),
        "articleScreeningCompleted": False,
        "articleProcessingCompleted": False,
        "verificationCompleted": False,
        "historicalCoverageCompleted": False,
        "articles": rows,
        "createdAt": _utc_now(),
    }
    return save_manifest(manifest)


def pending_articles(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    return [a for a in (manifest.get("articles") or []) if a.get("status") == "pending"]


def set_article_status(
    manifest: dict[str, Any],
    *,
    url: str | None,
    fingerprint: str | None,
    status: str,
    **extra: Any,
) -> dict[str, Any]:
    if status not in ARTICLE_TERMINAL and status != "pending":
        status = status  # allow transitional if needed
    for article in manifest.get("articles") or []:
        if (url and article.get("url") == url) or (fingerprint and article.get("fingerprint") == fingerprint):
            article["status"] = status
            if fingerprint:
                article["fingerprint"] = fingerprint
            article.update({k: v for k, v in extra.items() if v is not None})
            article["resolvedAt"] = _utc_now()
            break
    unresolved = [a for a in (manifest.get("articles") or []) if a.get("status") == "pending"]
    deferred = [a for a in (manifest.get("articles") or []) if a.get("status") == "deferred"]
    manifest["articleProcessingCompleted"] = len(unresolved) == 0 and len(deferred) == 0
    manifest["articleScreeningCompleted"] = all(
        a.get("status") != "pending" for a in (manifest.get("articles") or [])
    )
    return save_manifest(manifest)


def manifest_complete_for_task(manifest: dict[str, Any] | None) -> bool:
    if not manifest or not manifest.get("searchRequestCompleted"):
        return False
    if not manifest.get("allRelevantPagesRetrieved") and manifest.get("paginationToken"):
        return False
    articles = manifest.get("articles") or []
    if not articles:
        return True
    return all(a.get("status") in ARTICLE_TERMINAL for a in articles)
