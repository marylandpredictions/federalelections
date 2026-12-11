"""Unbuffered PEF progress logging."""

from __future__ import annotations

import os
from datetime import datetime, timezone

# Deduplicate bursty identical lines (Actions captures one stream only — do not mirror to stderr).
_LAST_LINE = ""
_LAST_COUNT = 0
_SUPPRESSED = 0


def pef_log(message: str, *, force: bool = False) -> None:
    """Log once to stdout. Never mirror to stderr (that doubled Actions log size ~2x)."""
    global _LAST_LINE, _LAST_COUNT, _SUPPRESSED
    now = datetime.now(timezone.utc).strftime("%H:%M:%S")
    # Collapse exact repeats within a run (empty-feed churn, cooldown spam).
    if not force and message == _LAST_LINE:
        _LAST_COUNT += 1
        _SUPPRESSED += 1
        if _LAST_COUNT in {10, 50, 100} or _LAST_COUNT % 250 == 0:
            print(f"[PEF {now}] (repeated x{_LAST_COUNT}) {message}", flush=True)
        return
    if _LAST_COUNT > 1 and _LAST_LINE:
        print(f"[PEF {now}] (repeated x{_LAST_COUNT} total) {_LAST_LINE}", flush=True)
    _LAST_LINE = message
    _LAST_COUNT = 1
    line = f"[PEF {now}] {message}"
    print(line, flush=True)


def pef_log_stats() -> dict[str, int]:
    return {"suppressedRepeats": _SUPPRESSED}


def reset_pef_log_stats() -> None:
    global _LAST_LINE, _LAST_COUNT, _SUPPRESSED
    _LAST_LINE = ""
    _LAST_COUNT = 0
    _SUPPRESSED = 0
    _ = os.environ  # keep import used for future PEF_LOG_LEVEL hooks
