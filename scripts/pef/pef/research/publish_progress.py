"""Optional mid-run durable publication of research artifacts via git."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from .logging_util import pef_log


def maybe_commit_research_progress(
    repo_root: Path,
    *,
    enabled: bool | None = None,
    message: str = "PEF research checkpoint",
) -> bool:
    """Commit data/pef research artifacts if enabled.

    Controlled by PEF_MIDRUN_COMMITS=1. Never force-pushes. Returns True if a
    commit was created. Failures are logged and non-fatal.
    """
    if enabled is None:
        enabled = os.environ.get("PEF_MIDRUN_COMMITS", "").lower() in {"1", "true", "yes"}
    if not enabled:
        return False
    try:
        subprocess.run(
            ["git", "add", "data/pef"],
            cwd=str(repo_root),
            check=False,
            capture_output=True,
            text=True,
        )
        diff = subprocess.run(
            ["git", "diff", "--cached", "--quiet"],
            cwd=str(repo_root),
            check=False,
        )
        if diff.returncode == 0:
            return False
        subprocess.run(
            ["git", "commit", "-m", message],
            cwd=str(repo_root),
            check=False,
            capture_output=True,
            text=True,
        )
        # Push is best-effort; Actions permissions may allow it.
        push = subprocess.run(
            ["git", "push", "origin", "HEAD"],
            cwd=str(repo_root),
            check=False,
            capture_output=True,
            text=True,
        )
        if push.returncode == 0:
            pef_log("Research checkpoints successfully published")
            return True
        pef_log(f"Research checkpoint commit local-only (push failed: {push.stderr[:200] if push.stderr else 'unknown'})")
        return True
    except Exception as error:
        pef_log(f"Mid-run checkpoint publish skipped: {error}")
        return False
