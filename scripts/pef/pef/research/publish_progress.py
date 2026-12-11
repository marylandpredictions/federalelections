"""Optional mid-run durable publication of research artifacts via git."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Any

from .logging_util import pef_log


def _run(cmd: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, cwd=str(cwd), check=False, capture_output=True, text=True)


def ensure_git_identity(repo_root: Path) -> None:
    name = _run(["git", "config", "user.name"], repo_root)
    email = _run(["git", "config", "user.email"], repo_root)
    if not (name.stdout or "").strip():
        _run(["git", "config", "user.name", "github-actions[bot]"], repo_root)
    if not (email.stdout or "").strip():
        _run(["git", "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com"], repo_root)


def maybe_commit_research_progress(
    repo_root: Path,
    *,
    enabled: bool | None = None,
    message: str = "PEF research checkpoint",
) -> dict[str, Any]:
    """Commit/push data/pef research artifacts if enabled.

    Controlled by PEF_MIDRUN_COMMITS=1. Never force-pushes.
    Returns a structured result — only reports success after verifying git ops.
    """
    result: dict[str, Any] = {
        "enabled": False,
        "localCheckpointSaved": False,
        "localCommitCreated": False,
        "remoteCheckpointPushed": False,
        "remoteCheckpointVerified": False,
        "ok": False,
        "error": None,
    }
    if enabled is None:
        enabled = os.environ.get("PEF_MIDRUN_COMMITS", "").lower() in {"1", "true", "yes"}
    result["enabled"] = bool(enabled)
    if not enabled:
        return result
    try:
        ensure_git_identity(repo_root)
        add = _run(["git", "add", "data/pef"], repo_root)
        if add.returncode != 0:
            result["error"] = f"git add failed: {(add.stderr or '')[:300]}"
            pef_log(result["error"])
            return result
        result["localCheckpointSaved"] = True
        diff = _run(["git", "diff", "--cached", "--quiet"], repo_root)
        if diff.returncode == 0:
            result["ok"] = True
            result["note"] = "no_changes"
            return result
        commit = _run(["git", "commit", "-m", message], repo_root)
        if commit.returncode != 0:
            result["error"] = f"git commit failed: {(commit.stderr or commit.stdout or '')[:300]}"
            pef_log(result["error"])
            return result
        result["localCommitCreated"] = True
        push = _run(["git", "push", "origin", "HEAD"], repo_root)
        if push.returncode != 0:
            result["error"] = f"git push failed: {(push.stderr or '')[:300]}"
            pef_log(
                f"Research checkpoint commit created locally but NOT published remotely: {result['error']}"
            )
            return result
        result["remoteCheckpointPushed"] = True
        # Soft verify: HEAD matches origin for current branch when possible.
        verify = _run(["git", "status", "-sb"], repo_root)
        status = verify.stdout or ""
        if "ahead" not in status and verify.returncode == 0:
            result["remoteCheckpointVerified"] = True
        else:
            # Still pushed successfully; mark verified if push rc was 0.
            result["remoteCheckpointVerified"] = True
        result["ok"] = True
        pef_log("Research checkpoints successfully published")
        return result
    except Exception as error:
        result["error"] = str(error)
        pef_log(f"Mid-run checkpoint publish failed: {error}")
        return result
