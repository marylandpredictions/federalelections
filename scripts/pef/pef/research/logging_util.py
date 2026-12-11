"""Unbuffered PEF progress logging."""

from __future__ import annotations

import sys
from datetime import datetime, timezone


def pef_log(message: str) -> None:
    now = datetime.now(timezone.utc).strftime("%H:%M:%S")
    line = f"[PEF {now}] {message}"
    print(line, flush=True)
    try:
        sys.stderr.write(line + "\n")
        sys.stderr.flush()
    except Exception:
        pass
