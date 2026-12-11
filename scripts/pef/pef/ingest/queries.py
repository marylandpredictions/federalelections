"""Dedicated research query families for PEF (quota-aware, high-precision)."""

from __future__ import annotations

from typing import Any


QUERY_FAMILIES: dict[str, list[str]] = {
    "national": [
        '("2028 presidential" OR "presidential race 2028") AND (nomination OR primary OR candidacy)',
        '("no incumbent" OR "open race") "2028 presidential"',
    ],
    "democratic": [
        'DNC ("2028" OR presidential) (primary OR debate OR calendar OR qualification)',
        '"Democratic presidential" (primary OR caucus OR debate) 2028',
    ],
    "republican": [
        'RNC ("2028" OR presidential) (primary OR debate OR calendar OR qualification)',
        '"Republican presidential" (primary OR caucus OR debate) 2028',
    ],
    "third_party": [
        '(Green Party OR Libertarian OR independent) ("presidential nomination" OR "presidential ballot") 2028',
    ],
    "primary_calendar": [
        '("presidential primary" OR "presidential caucus") (date OR schedule OR calendar OR "moved to") 2028',
        '"Super Tuesday" (2028 OR presidential primary)',
    ],
    "debate_calendar": [
        '("presidential debate" OR "primary debate") (schedule OR qualification OR threshold OR "set for") 2028',
    ],
    "ballot_access": [
        '("ballot access" OR "filing deadline" OR "petition deadline") presidential 2028',
    ],
    "campaign_finance": [
        'FEC (deadline OR "quarterly report") ("presidential" OR "principal campaign committee")',
    ],
    "candidate_discovery": [
        '("running for president" OR "presidential bid" OR "exploratory committee") 2028',
        '("launching a presidential" OR "announcing a presidential") (campaign OR bid) 2028',
    ],
    "formal_announcement": [
        '("announced" OR "launching" OR "launched") ("presidential campaign" OR "presidential bid" OR "candidacy for president")',
    ],
}

# Targeted candidate query templates — prefer precision over broad OR-chains.
CANDIDATE_QUERY_TEMPLATES = [
    '{name} ("2028 presidential" OR "presidential candidacy" OR "running for president")',
    '{name} ("presidential campaign announcement" OR "announced for president" OR "launching a presidential")',
    '{name} ("exploratory committee" OR "presidential exploratory")',
    '{name} ("campaign manager" OR "campaign staff" OR hiring) presidential',
    '{name} ("will not run" OR "ruled out" OR "not running for president")',
    '{name} ("decide whether to run" OR "decision on a presidential" OR "presidential decision")',
    '{name} ("presidential fundraising" OR "presidential campaign filing" OR FEC) presidential',
]


def queries_for(family: str, *, extra_terms: list[str] | None = None) -> list[str]:
    base = list(QUERY_FAMILIES.get(family) or [])
    if extra_terms:
        base.extend(extra_terms)
    return base


def candidate_queries(name: str, *, aliases: list[str] | None = None) -> list[str]:
    names = [name] + [a for a in (aliases or []) if a and a != name]
    # Use primary display name for most queries; fold aliases into one discovery query.
    qname = f'"{name}"'
    out = [tmpl.format(name=qname) for tmpl in CANDIDATE_QUERY_TEMPLATES]
    if len(names) > 1:
        alt = " OR ".join(f'"{a}"' for a in names[:4])
        out.append(f"({alt}) (\"running for president\" OR \"presidential campaign\" OR \"exploratory committee\")")
    return out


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
        "historical_backfill": 0.25,
        "live_monitoring": 0.45,
        "verification": 0.20,
        "priority_reserve": 0.10,  # reserved for formal announcements / verification
    }
    plan = {k: int(total * w) for k, w in weights.items()}
    plan["live_monitoring"] += total - sum(plan.values())
    return plan


def describe_query_architecture() -> dict[str, Any]:
    return {
        "families": {k: len(v) for k, v in QUERY_FAMILIES.items()},
        "candidateTemplates": len(CANDIDATE_QUERY_TEMPLATES),
        "note": (
            "Candidate-name searches use 2028/presidential-specific phrasing. "
            "National, party, calendar, and discovery families run independently."
        ),
        "budgetShares": budget_plan(100),
    }
