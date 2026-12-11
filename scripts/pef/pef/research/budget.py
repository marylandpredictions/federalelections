"""Monotonic execution budgets for PEF research vs forecast stages."""

from __future__ import annotations

import os
import time
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ExecutionBudget:
    """Wall-clock budget using a monotonic clock.

    Exhausting the research budget is a normal condition: stop accepting new
    research tasks, persist progress, then continue to forecast publication.
    """

    total_seconds: float
    research_seconds: float
    started_mono: float = field(default_factory=time.monotonic)
    label: str = "pef"

    @classmethod
    def from_env(
        cls,
        *,
        total_minutes: float | None = None,
        research_minutes: float | None = None,
    ) -> "ExecutionBudget":
        total = float(
            total_minutes
            if total_minutes is not None
            else os.environ.get("PEF_JOB_BUDGET_MINUTES", "42")
        )
        research = float(
            research_minutes
            if research_minutes is not None
            else os.environ.get("PEF_RESEARCH_BUDGET_MINUTES", "28")
        )
        # Keep a safety margin inside the Actions timeout.
        research = min(research, max(1.0, total - 8.0))
        return cls(total_seconds=total * 60.0, research_seconds=research * 60.0)

    def elapsed(self) -> float:
        return time.monotonic() - self.started_mono

    def remaining_total(self) -> float:
        return max(0.0, self.total_seconds - self.elapsed())

    def remaining_research(self) -> float:
        return max(0.0, self.research_seconds - self.elapsed())

    def research_exhausted(self) -> bool:
        return self.elapsed() >= self.research_seconds

    def can_start_research_task(self, estimated_seconds: float = 45.0) -> bool:
        """Refuse new research tasks when remaining research budget is too small."""
        if self.research_exhausted():
            return False
        # Also protect overall job budget so forecast/publication still fit.
        if self.remaining_total() < max(estimated_seconds, 120.0):
            return False
        return self.remaining_research() >= estimated_seconds

    def snapshot(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "elapsedSeconds": round(self.elapsed(), 1),
            "remainingTotalSeconds": round(self.remaining_total(), 1),
            "remainingResearchSeconds": round(self.remaining_research(), 1),
            "researchExhausted": self.research_exhausted(),
            "totalSeconds": self.total_seconds,
            "researchSeconds": self.research_seconds,
        }
