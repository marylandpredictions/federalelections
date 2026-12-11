"""Durable PEF research checkpoints (survive across GitHub Actions runs)."""

from __future__ import annotations

import json
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ..config import DATA_DIR, RUNTIME_DIR, ensure_directories

RESEARCH_STATUSES = {
    "not_started",
    "running",
    "partial",
    "failed",
    "complete",
    "temporarily_rate_limited",
    "awaiting_source_availability",
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def durable_path() -> Path:
    return DATA_DIR / "research" / "checkpoints.json"


def runtime_path() -> Path:
    return RUNTIME_DIR / "checkpoints" / "backfill.json"


def empty_state() -> dict[str, Any]:
    return {
        "startedAt": None,
        "updatedAt": None,
        "completedAt": None,
        "status": "not_started",
        "completedSteps": [],
        "candidateIds": [],
        "completedCandidateBackfills": [],
        "partialCandidateBackfills": [],
        "failedCandidateBackfills": [],
        "rateLimitedCandidates": [],
        "candidateStatuses": {},
        "national": {"status": "not_started", "windowsCompleted": [], "windowsPending": []},
        "party": {
            "D": {"status": "not_started", "windowsCompleted": [], "windowsPending": []},
            "R": {"status": "not_started", "windowsCompleted": [], "windowsPending": []},
            "O": {"status": "not_started", "windowsCompleted": [], "windowsPending": []},
        },
        "calendar": {"status": "not_started", "sources": {}},
        "failedSources": [],
        "quota": {},
        "summary": {},
    }


def load_research_state() -> dict[str, Any]:
    ensure_directories()
    durable = durable_path()
    runtime = runtime_path()
    state = empty_state()
    # Prefer durable data/pef copy (committed by Actions); fall back to runtime.
    for path in (durable, runtime):
        if path.exists():
            try:
                loaded = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    state.update(loaded)
                    break
            except json.JSONDecodeError:
                continue
    if state.get("status") not in RESEARCH_STATUSES:
        state["status"] = "not_started"
    return state


def save_research_state(state: dict[str, Any]) -> None:
    ensure_directories()
    state = dict(state)
    state["updatedAt"] = _utc_now()
    if state.get("status") not in RESEARCH_STATUSES:
        state["status"] = "partial"
    payload = json.dumps(state, indent=2) + "\n"
    durable = durable_path()
    durable.parent.mkdir(parents=True, exist_ok=True)
    durable.write_text(payload, encoding="utf-8")
    runtime = runtime_path()
    runtime.parent.mkdir(parents=True, exist_ok=True)
    runtime.write_text(payload, encoding="utf-8")
    # Mirror into backfill/status.json for existing UI/status readers.
    status_path = DATA_DIR / "backfill" / "status.json"
    status_path.parent.mkdir(parents=True, exist_ok=True)
    status_path.write_text(payload, encoding="utf-8")


def merge_candidate_features(pool_candidates: list[dict], timelines: list[dict]) -> list[dict]:
    """Restore features from completed/partial timelines instead of reseeding blanks."""
    by_id = {t.get("candidateId"): t for t in timelines if t.get("candidateId")}
    out = []
    for cand in pool_candidates:
        row = dict(cand)
        timeline = by_id.get(cand.get("id"))
        if timeline and timeline.get("features"):
            row["features"] = timeline["features"]
            row["initialization"] = (
                "backfill"
                if timeline.get("status") == "complete"
                else "backfill_partial"
            )
        out.append(row)
    return out


def sync_runtime_cache_from_durable() -> None:
    """Copy durable research artifacts into runtime cache at job start."""
    ensure_directories()
    durable = durable_path()
    if durable.exists():
        shutil.copy2(durable, runtime_path())
