"""Guarded publication of PEF artifacts via git (mid-run and final)."""

from __future__ import annotations

import json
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


RESEARCH_PUBLISH_PATHS = [
    "data/pef/events",
    "data/pef/research",
    "data/pef/articles",
    "data/pef/ledger",
    "data/pef/candidates",
    "data/pef/backfill",
    "data/pef/status.json",
    "data/pef/config.json",
]


def run_prepublish_gate(*, reconcile: bool = True, scope: str = "all") -> dict[str, Any]:
    """Fail-closed integrity gate. Never skipped for PEF publish paths."""
    from ..events.integrity import prepublish_check

    result = prepublish_check(reconcile=reconcile, scope=scope)
    if not result.get("ok"):
        pef_log(
            "prepublish-check FAILED: "
            + json.dumps(
                {
                    k: result.get(k)
                    for k in (
                        "scope",
                        "conflicts",
                        "indexMatchesJsonl",
                        "bucketsMatch",
                        "publicVerifiedOk",
                        "statusBucketMismatches",
                        "statusRepaired",
                        "validation",
                    )
                },
                default=str,
            )[:800]
        )
    else:
        pef_log(f"prepublish-check OK (scope={scope})")
    return result


def publish_pef_artifacts(
    repo_root: Path,
    *,
    message: str,
    paths: list[str] | None = None,
    rebase_ref: str | None = None,
    push: bool = True,
    require_prepublish: bool = True,
    scope: str = "all",
) -> dict[str, Any]:
    """Commit/push PEF paths only after successful prepublish-check.

    Re-runs the gate after any rebase. Never force-pushes. Fail-closed.
    scope='research' ignores unfinished/invalid forecast artifacts.
    """
    result: dict[str, Any] = {
        "ok": False,
        "scope": scope,
        "localCommitCreated": False,
        "rebased": False,
        "remoteCheckpointPushed": False,
        "skipped": False,
        "error": None,
        "gateBefore": None,
        "gateAfterRebase": None,
    }
    if paths is None:
        paths = list(RESEARCH_PUBLISH_PATHS) if scope == "research" else ["data/pef"]
    try:
        ensure_git_identity(repo_root)
        if require_prepublish:
            gate = run_prepublish_gate(reconcile=True, scope=scope)
            result["gateBefore"] = {
                "ok": gate.get("ok"),
                "scope": scope,
                "jsonlCount": gate.get("jsonlCount"),
                "bucketsMatch": gate.get("bucketsMatch"),
                "statusRepaired": gate.get("statusRepaired"),
            }
            if not gate.get("ok"):
                result["error"] = f"prepublish-check failed (scope={scope}); refusing commit/push"
                return result

        add = _run(["git", "add", *paths], repo_root)
        if add.returncode != 0:
            result["error"] = f"git add failed: {(add.stderr or '')[:300]}"
            pef_log(result["error"])
            return result

        diff = _run(["git", "diff", "--cached", "--quiet"], repo_root)
        if diff.returncode == 0:
            result["ok"] = True
            result["skipped"] = True
            result["note"] = "no_changes"
            return result

        # Re-gate after staging in case add pulled conflicted/malformed content.
        if require_prepublish:
            gate = run_prepublish_gate(reconcile=True, scope=scope)
            result["gateBefore"] = {
                "ok": gate.get("ok"),
                "scope": scope,
                "jsonlCount": gate.get("jsonlCount"),
                "bucketsMatch": gate.get("bucketsMatch"),
            }
            if not gate.get("ok"):
                _run(["git", "reset", "HEAD", "--", *paths], repo_root)
                result["error"] = f"prepublish-check failed after git add (scope={scope}); refusing commit"
                return result

        commit = _run(["git", "commit", "-m", message], repo_root)
        if commit.returncode != 0:
            result["error"] = f"git commit failed: {(commit.stderr or commit.stdout or '')[:300]}"
            pef_log(result["error"])
            return result
        result["localCommitCreated"] = True

        if rebase_ref:
            pull = _run(["git", "pull", "--rebase", "--autostash", "origin", rebase_ref], repo_root)
            if pull.returncode != 0:
                result["error"] = f"git rebase failed: {(pull.stderr or pull.stdout or '')[:300]}"
                pef_log(result["error"])
                return result
            result["rebased"] = True
            if require_prepublish:
                gate2 = run_prepublish_gate(reconcile=True, scope=scope)
                result["gateAfterRebase"] = {
                    "ok": gate2.get("ok"),
                    "scope": scope,
                    "jsonlCount": gate2.get("jsonlCount"),
                    "bucketsMatch": gate2.get("bucketsMatch"),
                    "conflicts": gate2.get("conflicts"),
                }
                if not gate2.get("ok"):
                    result["error"] = f"prepublish-check failed after rebase (scope={scope}); refusing push"
                    pef_log(result["error"])
                    return result

        if not push:
            result["ok"] = True
            return result

        push_proc = _run(["git", "push", "origin", "HEAD"], repo_root)
        if push_proc.returncode != 0:
            # Retry with explicit ref if caller provided one.
            if rebase_ref:
                push_proc = _run(["git", "push", "origin", f"HEAD:{rebase_ref}"], repo_root)
        if push_proc.returncode != 0:
            result["error"] = f"git push failed: {(push_proc.stderr or '')[:300]}"
            pef_log(result["error"])
            return result
        result["remoteCheckpointPushed"] = True
        result["ok"] = True
        pef_log(f"PEF artifacts published: {message}")
        return result
    except Exception as error:
        result["error"] = str(error)
        pef_log(f"PEF publish failed: {error}")
        return result


def maybe_commit_research_progress(
    repo_root: Path,
    *,
    enabled: bool | None = None,
    message: str = "PEF research checkpoint",
    rebase_ref: str | None = None,
) -> dict[str, Any]:
    """Commit/push research checkpoints if enabled (independent of forecast artifacts).

    Controlled by PEF_MIDRUN_COMMITS=1. Always requires research-scoped prepublish-check.
    Never force-pushes.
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

    ref = rebase_ref or os.environ.get("GITHUB_REF_NAME") or os.environ.get("PEF_PUBLISH_REF")
    published = publish_pef_artifacts(
        repo_root,
        message=message,
        paths=list(RESEARCH_PUBLISH_PATHS),
        rebase_ref=ref,
        push=True,
        require_prepublish=True,
        scope="research",
    )
    result["localCheckpointSaved"] = True
    result["localCommitCreated"] = bool(published.get("localCommitCreated"))
    result["remoteCheckpointPushed"] = bool(published.get("remoteCheckpointPushed"))
    result["remoteCheckpointVerified"] = bool(published.get("remoteCheckpointPushed"))
    result["ok"] = bool(published.get("ok"))
    result["error"] = published.get("error")
    result["gate"] = published.get("gateBefore")
    result["gateAfterRebase"] = published.get("gateAfterRebase")
    if published.get("skipped"):
        result["note"] = published.get("note") or "no_changes"
    return result
