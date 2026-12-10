"""Predetermined PEF definitions for qualifying announcements and eligibility.

These rules are versioned. Do not change them retrospectively to improve
reported accuracy. Methodological changes require a new NLP/model version.
"""

from __future__ import annotations

QUALIFYING_ANNOUNCEMENT = {
    "id": "formal-presidential-campaign-announcement-v1",
    "requires": [
        "explicit_public_declaration_running_for_president_2028",
        "verifiable_candidate_campaign_or_credible_reporting",
        "meets_eligibility_criteria",
    ],
    "does_not_qualify_alone": [
        "exploratory_committee_formation",
        "fec_registration_without_public_declaration",
        "expression_of_interest",
        "campaign_preparation",
        "anonymous_speculation",
        "decision_not_to_run",
    ],
    "simultaneous_announcements": (
        "If two or more qualifying announcements share the same calendar date "
        "in America/New_York, both are recorded; the next-announcement sequence "
        "advances once for that date; candidate-identity scoring treats ties as "
        "shared credit for top-ranked evaluation."
    ),
    "ambiguous_dates": (
        "Prefer the candidate's stated announcement event date; otherwise the "
        "first credible publication date of the declaration. Preserve both when "
        "they differ."
    ),
    "withdrawals_and_reentries": (
        "A withdrawal removes the candidate from the remaining next-announcement "
        "pool. A later re-entry creates a new candidacy episode and requires a "
        "new qualifying announcement to resolve subsequent forecasts."
    ),
}

ELIGIBILITY_CRITERIA = {
    "id": "candidate-eligibility-v1",
    "any_of": [
        "current_or_previous_elected_office",
        "previous_major_presidential_candidacy",
        "inclusion_in_credible_national_presidential_primary_polling",
        "demonstrated_national_political_organization",
        "documented_campaign_infrastructure",
        "cabinet_or_national_executive_office",
        "vice_president_or_president",
    ],
    "notes": (
        "Criteria apply symmetrically to historical and contemporary candidates. "
        "Ideological preference is not an eligibility factor."
    ),
}

EVENT_TYPES = [
    "formal_presidential_announcement",
    "exploratory_committee",
    "fec_registration",
    "campaign_manager_hire",
    "campaign_staff_hire",
    "consultant_recruitment",
    "fundraising_development",
    "pac_activity",
    "early_primary_state_visit",
    "decision_deadline",
    "expression_of_interest",
    "denial_of_interest",
    "decision_not_to_run",
    "endorsement",
    "polling_development",
    "competitor_announcement",
    "campaign_infrastructure",
    "historical_campaign_reference",
    "unverified_speculation",
]

CANDIDATE_STATUSES = [
    "monitoring",
    "potential",
    "actively_considering",
    "preparing_campaign",
    "exploratory_committee",
    "officially_announced",
    "explicitly_declined",
    "ineligible",
    "inactive",
]

# Distinct statistical quantities — keep definitions public and stable.
PROBABILITY_DEFINITIONS = {
    "on_date": "Probability the next qualifying announcement occurs on calendar day t.",
    "by_date": "Cumulative probability the next qualifying announcement occurs on or before day t.",
    "next_candidate": "Probability candidate i produces the next qualifying announcement.",
    "eventually_runs": "Probability candidate i eventually mounts a qualifying 2028 candidacy.",
    "within_horizon": "Probability at least one qualifying announcement occurs within horizon H.",
    "no_announcement": "Probability no qualifying announcement occurs within horizon H.",
}
