"""Append-only forecast ledger for PEF."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from .config import DATA_DIR, ensure_directories


def ledger_path() -> Path:
    ensure_directories()
    return DATA_DIR / "ledger" / "forecasts.jsonl"


def append_forecast(forecast: dict[str, Any], *, baseline: dict[str, Any] | None = None) -> dict[str, Any]:
    ensure_directories()
    record = {
        "forecastId": str(uuid4()),
        "archivedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "forecast": forecast,
        "baseline": baseline,
        "kind": "production" if forecast.get("status") != "experimental" else "experimental",
        "mutable": False,
    }
    path = ledger_path()
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, separators=(",", ":")) + "\n")
    # Also mirror latest public snapshot.
    latest = DATA_DIR / "forecasts" / "latest.json"
    latest.write_text(json.dumps(forecast, indent=2) + "\n", encoding="utf-8")
    if baseline is not None:
        (DATA_DIR / "forecasts" / "latest-baseline.json").write_text(
            json.dumps(baseline, indent=2) + "\n", encoding="utf-8"
        )
    index_path = DATA_DIR / "ledger" / "index.json"
    index = {"count": 0, "ids": []}
    if index_path.exists():
        index = json.loads(index_path.read_text(encoding="utf-8"))
    index["count"] = int(index.get("count") or 0) + 1
    ids = list(index.get("ids") or [])
    ids.append(record["forecastId"])
    index["ids"] = ids[-5000:]
    index["latestForecastId"] = record["forecastId"]
    index_path.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")
    return record


def read_ledger(limit: int | None = None) -> list[dict[str, Any]]:
    path = ledger_path()
    if not path.exists():
        return []
    rows = []
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            rows.append(json.loads(line))
    if limit:
        return rows[-limit:]
    return rows
