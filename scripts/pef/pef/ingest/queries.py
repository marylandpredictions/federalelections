"""Dedicated research query families for PEF (quota-aware)."""

from __future__ import annotations

from typing import Any


QUERY_FAMILIES: dict[str, list[str]] = {
    "national": [
        '("presidential election" OR "2028 presidential") AND (primary OR debate OR nomination)',
        '("open race" OR "no incumbent") presidential 2028',
        '("presidential approval" OR "White House") 2028 nomination',
    ],
    "democratic": [
        "DNC (primary OR debate OR calendar OR qualification)",
        "Democratic presidential (primary OR caucus OR debate) 2028",
        '"Democratic National Committee" (schedule OR rules OR debate)',
    ],
    "republican": [
        "RNC (primary OR debate OR calendar OR qualification)",
        "Republican presidential (primary OR caucus OR debate) 2028",
        '"Republican National Committee" (schedule OR rules OR debate)',
    ],
    "third_party": [
        "(Green Party OR Libertarian OR independent) presidential (nomination OR ballot OR petition) 2028",
    ],
    "primary_calendar": [
        "(presidential primary OR presidential caucus) (date OR schedule OR calendar) 2028",
        '"Super Tuesday" presidential',
    ],
    "debate_calendar": [
        "presidential debate (schedule OR qualification OR threshold OR deadline) 2028",
    ],
    "ballot_access": [
        "(ballot access OR filing deadline OR petition deadline) presidential 2028",
    ],
    "campaign_finance": [
        "FEC (deadline OR quarterly report) presidential committee",
    ],
    "candidate_discovery": [
        '(running for president OR "presidential bid" OR "exploratory committee") 2028',
    ],
    "formal_announcement": [
        '("announced" OR "launching") ("presidential campaign" OR "presidential bid" OR "candidacy for president")',
    ],
}


def queries_for(family: str, *, extra_terms: list[str] | None = None) -> list[str]:
    base = list(QUERY_FAMILIES.get(family) or [])
    if extra_terms:
        base.extend(extra_terms)
    return base


def candidate_queries(name: str) -> list[str]:
    qname = f'"{name}"'
    return [
        f"{qname} (presidential OR presidency) (campaign OR bid OR candidacy OR running)",
        f"{qname} (exploratory committee OR campaign manager OR hiring) presidential",
        f"{qname} (will not run OR ruled out OR not running) president",
        f"{qname} (decide OR decision OR announce) (president OR presidential)",
    ]


def prioritize_families(*, upcoming_deadlines: int = 0, discovery_needed: bool = False) -> list[str]:
    order = [
        "formal_announcement",
        "debate_calendar",
        "primary_calendar",
        "democratic",
        "republican",
        "ballot_access",
        "national",
        "campaign_finance",
        "third_party",
        "candidate_discovery",
    ]
    if upcoming_deadlines > 0:
        order = ["debate_calendar", "primary_calendar", "ballot_access"] + [
            f for f in order if f not in {"debate_calendar", "primary_calendar", "ballot_access"}
        ]
    if discovery_needed:
        order = ["candidate_discovery", "formal_announcement"] + [
            f for f in order if f not in {"candidate_discovery", "formal_announcement"}
        ]
    return order


def budget_plan(total_calls: int) -> dict[str, int]:
    """Split a search budget across streams without exhausting quotas."""
    total = max(0, int(total_calls))
    weights = {
        "historical_backfill": 0.35,
        "live_monitoring": 0.45,
        "verification": 0.20,
    }
    plan = {k: int(total * w) for k, w in weights.items()}
    # Assign remainder to live monitoring.
    plan["live_monitoring"] += total - sum(plan.values())
    return plan


def describe_query_architecture() -> dict[str, Any]:
    return {
        "families": {k: len(v) for k, v in QUERY_FAMILIES.items()},
        "note": (
            "Candidate-name searches are only one stream. National, party, calendar, "
            "and discovery families run independently with separate budget shares."
        ),
        "budgetShares": budget_plan(100),
    }
