"""Sanitized PEF recovery artifacts and restore without repeating completed research."""

from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .. import config as pef_config
from ..config import ensure_directories
from ..events.store import load_all_events, upsert_events
from .logging_util import pef_log
from .queue import load_queue, save_queue


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


SECRET_KEY_FRAGMENTS = (
    "api_key",
    "apikey",
    "authorization",
    "password",
    "secret",
    "token",
    "mediacloud",
    "openfec",
)


def _is_secret_key(key: str) -> bool:
    lowered = key.lower()
    return any(part in lowered for part in SECRET_KEY_FRAGMENTS)


def sanitize_mapping(value: Any) -> Any:
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if _is_secret_key(str(key)):
                out[key] = "[redacted]"
                continue
            out[key] = sanitize_mapping(item)
        return out
    if isinstance(value, list):
        return [sanitize_mapping(v) for v in value]
    return value


def sanitize_article_record(record: dict[str, Any]) -> dict[str, Any]:
    """Metadata-only article row — no copyrighted full bodies."""
    keep = {
        "fingerprint",
        "url",
        "title",
        "published_at",
        "source",
        "evidence_level",
        "contentHash",
        "candidateId",
        "candidateIds",
        "retrievedAt",
        "updatedAt",
        "nlpRuleVersion",
        "fullTextRedacted",
        "note",
    }
    out = {k: record.get(k) for k in keep if k in record}
    text = record.get("text") or ""
    # Cap excerpt hard for recovery packs.
    if text:
        out["excerptChars"] = min(len(text), 240)
        out["excerptPreview"] = text[:240]
    out["fullTextIncluded"] = False
    return sanitize_mapping(out)


def build_recovery_artifact(dest: Path | None = None) -> dict[str, Any]:
    """Write a sanitized recovery tree for Actions artifact upload."""
    ensure_directories()
    data = pef_config.DATA_DIR
    dest = dest or (data / "recovery" / "latest")
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True, exist_ok=True)

    copied: list[str] = []
    # Core research checkpoints / manifests / queue.
    for rel in (
        "research/checkpoints.json",
        "research/task-queue.json",
        "research/source-state.json",
        "events/canonical-events.jsonl",
        "events/canonical-index.json",
        "events/verified-developments.json",
        "events/developments-all.json",
        "status.json",
        "config.json",
    ):
        src = data / rel
        if not src.exists():
            continue
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if src.suffix == ".json":
            payload = json.loads(src.read_text(encoding="utf-8"))
            target.write_text(json.dumps(sanitize_mapping(payload), indent=2) + "\n", encoding="utf-8")
        else:
            shutil.copy2(src, target)
        copied.append(rel)

    # Search manifests (no article bodies).
    manifests_src = data / "research" / "manifests"
    if manifests_src.exists():
        out_m = dest / "research" / "manifests"
        out_m.mkdir(parents=True, exist_ok=True)
        for path in manifests_src.glob("*.json"):
            payload = json.loads(path.read_text(encoding="utf-8"))
            # Drop any embedded full text fields if present.
            arts = []
            for art in payload.get("articles") or []:
                row = dict(art)
                row.pop("text", None)
                row.pop("body", None)
                row.pop("html", None)
                arts.append(sanitize_mapping(row))
            payload["articles"] = arts
            (out_m / path.name).write_text(json.dumps(sanitize_mapping(payload), indent=2) + "\n", encoding="utf-8")
            copied.append(f"research/manifests/{path.name}")

    # Article metadata only.
    store_src = data / "articles" / "store"
    if store_src.exists():
        out_a = dest / "articles" / "store"
        out_a.mkdir(parents=True, exist_ok=True)
        n = 0
        for path in store_src.glob("*.json"):
            record = json.loads(path.read_text(encoding="utf-8"))
            (out_a / path.name).write_text(
                json.dumps(sanitize_article_record(record), indent=2) + "\n", encoding="utf-8"
            )
            n += 1
        copied.append(f"articles/store ({n} records)")

    # Diagnostics summary (no secrets).
    from ..ingest.source_registry import public_health_summary
    from .queue import load_queue as _lq

    queue = _lq()
    events = load_all_events()
    diagnostics = {
        "builtAt": _utc_now(),
        "eventCount": len(events),
        "queueStats": queue.get("stats"),
        "taskCount": len(queue.get("tasks") or {}),
        "completedTasks": sum(1 for t in (queue.get("tasks") or {}).values() if t.get("status") == "complete"),
        "pendingTasks": sum(
            1 for t in (queue.get("tasks") or {}).values() if t.get("status") in {"pending", "interrupted", "failed"}
        ),
        "sourceHealth": sanitize_mapping(public_health_summary()),
        "note": "Sanitized PEF recovery pack. No API secrets. No full article bodies.",
    }
    (dest / "diagnostics.json").write_text(json.dumps(diagnostics, indent=2) + "\n", encoding="utf-8")
    manifest = {"builtAt": _utc_now(), "files": copied, "diagnostics": diagnostics}
    (dest / "RECOVERY_MANIFEST.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    pef_log(f"Recovery artifact written to {dest} ({len(copied)} entries)")
    return {"ok": True, "path": str(dest), "files": len(copied), "diagnostics": diagnostics}


def restore_from_recovery(source: Path, *, dry_run: bool = False) -> dict[str, Any]:
    """Merge recovery pack into local DATA_DIR without redoing completed research."""
    ensure_directories()
    data = pef_config.DATA_DIR
    source = Path(source)
    if not source.exists():
        return {"ok": False, "error": f"recovery path missing: {source}"}

    report: dict[str, Any] = {
        "ok": True,
        "dryRun": dry_run,
        "eventsAdded": 0,
        "eventsUpdated": 0,
        "tasksMerged": 0,
        "tasksSkippedComplete": 0,
        "manifestsRestored": 0,
        "articlesRestored": 0,
    }

    # Events: upsert by id; locked verified/rejected history wins via merge_event.
    events_path = source / "events" / "canonical-events.jsonl"
    if events_path.exists():
        incoming = []
        for line in events_path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                incoming.append(json.loads(line))
        if not dry_run and incoming:
            store = upsert_events(incoming)
            report["eventsAdded"] = store.get("added")
            report["eventsUpdated"] = store.get("updated")
        else:
            report["eventsWouldMerge"] = len(incoming)

    # Queue: keep local completed; import missing / unfinished from recovery.
    qpath = source / "research" / "task-queue.json"
    if qpath.exists():
        recovered = json.loads(qpath.read_text(encoding="utf-8"))
        local = load_queue()
        local_tasks = local.setdefault("tasks", {})
        for tid, task in (recovered.get("tasks") or {}).items():
            existing = local_tasks.get(tid)
            if existing and existing.get("status") == "complete":
                report["tasksSkippedComplete"] += 1
                continue
            if existing and existing.get("status") == "complete":
                continue
            # Prefer recovered progress when local is missing or less advanced.
            if not existing:
                if not dry_run:
                    local_tasks[tid] = task
                report["tasksMerged"] += 1
            elif existing.get("status") in {"pending", "interrupted", "failed", "rate_limited"}:
                # Keep higher articlesProcessed.
                if int(task.get("articlesProcessed") or 0) > int(existing.get("articlesProcessed") or 0):
                    if not dry_run:
                        local_tasks[tid] = {**existing, **task, "status": task.get("status") or existing.get("status")}
                    report["tasksMerged"] += 1
        if not dry_run:
            save_queue(local)

    # Manifests: restore if missing locally (resume point).
    man_src = source / "research" / "manifests"
    man_dst = data / "research" / "manifests"
    if man_src.exists():
        man_dst.mkdir(parents=True, exist_ok=True)
        for path in man_src.glob("*.json"):
            target = man_dst / path.name
            if target.exists():
                continue
            if not dry_run:
                shutil.copy2(path, target)
            report["manifestsRestored"] += 1

    # Article metadata: fill gaps only.
    art_src = source / "articles" / "store"
    art_dst = data / "articles" / "store"
    if art_src.exists():
        art_dst.mkdir(parents=True, exist_ok=True)
        for path in art_src.glob("*.json"):
            target = art_dst / path.name
            if target.exists():
                continue
            if not dry_run:
                shutil.copy2(path, target)
            report["articlesRestored"] += 1

    # Checkpoints summary: merge without wiping.
    ck_src = source / "research" / "checkpoints.json"
    if ck_src.exists() and not dry_run:
        from .checkpoints import load_research_state, save_research_state

        recovered_ck = json.loads(ck_src.read_text(encoding="utf-8"))
        local_ck = load_research_state()
        # Preserve local progress counters when higher.
        local_summary = dict(local_ck.get("summary") or {})
        rec_summary = dict(recovered_ck.get("summary") or {})
        for key, value in rec_summary.items():
            if key not in local_summary:
                local_summary[key] = value
        local_ck["summary"] = local_summary
        local_ck["updatedAt"] = _utc_now()
        local_ck["restoredFromRecoveryAt"] = _utc_now()
        save_research_state(local_ck)

    pef_log(
        f"Recovery restore: events +{report.get('eventsAdded')} "
        f"tasksMerged={report['tasksMerged']} skippedComplete={report['tasksSkippedComplete']} "
        f"manifests={report['manifestsRestored']}"
    )
    return report
