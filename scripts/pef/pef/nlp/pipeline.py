"""Rule-driven local NLP for PEF political event extraction.

External LLM APIs are prohibited. spaCy is optional; regex/rules always run.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import asdict, dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

from .. import NLP_RULE_VERSION

try:
    import spacy
    from spacy.matcher import Matcher

    _SPACY_AVAILABLE = True
except Exception:  # pragma: no cover - optional dependency
    spacy = None
    Matcher = None
    _SPACY_AVAILABLE = False

NEGATION = re.compile(
    r"\b(not|never|no|without|ruled out|will not|won't|declined to|has not|isn't|aren't)\b",
    re.I,
)
SPECULATION = re.compile(
    r"\b(could|might|may|possibly|reportedly|sources say|rumored|considering whether)\b",
    re.I,
)
# Do not treat bare "in 2028" as historical — that falsely guards current-cycle announcements.
HISTORICAL_REF = re.compile(
    r"\b("
    r"ran for president in (?:19\d{2}|20[0-1]\d|202[0-4])|"
    r"previously ran(?: for president)?|"
    r"former presidential candidate|"
    r"during the (?:19\d{2}|20[0-1]\d|202[0-4]) (?:presidential )?(?:campaign|election)"
    r")\b",
    re.I,
)
ANNOUNCE = re.compile(
    r"\b("
    r"announc(?:e|ed|es|ing)\s+(?:(?:his|her|their|a|an)\s+)?presidential\s+(?:candidacy|campaign|bid)|"
    r"announc(?:e|ed|es|ing)\s+(?:(?:he|she|they)\s+)?(?:is|are|will\s+be)\s+running\s+for\s+president|"
    r"launch(?:ed|es|ing)?\s+(?:(?:his|her|their|a|an)\s+)?presidential\s+(?:campaign|bid)|"
    r"is running for president|will run for president|"
    r"declaring (?:his|her|their) presidential candidacy"
    r")\b",
    re.I,
)
# Bare "announced his candidacy" for Senate/House/etc. must never become presidential.
DOWNBALLOT_CANDIDACY = re.compile(
    r"\b("
    r"candidacy\s+to\s+challenge|"
    r"challenge\s+(?:Chuck\s+)?Schumer|challenge\s+(?:Mitch\s+)?McConnell|"
    r"run(?:ning)?\s+for\s+(?:the\s+)?(?:U\.?S\.?\s+)?(?:Senate|House|Congress)|"
    r"Senate\s+(?:leadership|majority|minority)|"
    r"House\s+(?:leadership|majority|minority)|"
    r"congressional\s+(?:seat|race|campaign)|"
    r"gubernatorial\s+(?:race|campaign|bid)|"
    r"mayor(?:al)?\s+(?:race|campaign|bid)"
    r")\b",
    re.I,
)
ENDORSE = re.compile(
    r"\b(endors(?:e|ed|es|ing)|announc(?:e|ed)\s+support\s+for)\b",
    re.I,
)
EXPLORATORY = re.compile(r"\bexploratory committee\b", re.I)
FEC = re.compile(r"\b(FEC|Federal Election Commission).{0,40}\b(file|filed|registration|form)\b", re.I)
DECLINE = re.compile(
    r"\b("
    r"will not run|won't run|ruled out running|not running for president|"
    r"declined to run|am not running for president|is not running for president|"
    r"shuts? the door on (?:a |her |his |their )?(?:presidential )?bid|"
    r"rules? out (?:a |her |his |their )?(?:2028 )?(?:presidential )?(?:bid|run|campaign)"
    r")\b",
    re.I,
)
INTEREST = re.compile(
    r"\b(open to running|considering a (?:presidential )?run|exploring a presidential bid|"
    r"seriously considering)\b",
    re.I,
)
STAFF = re.compile(
    r"\b(hir(?:e|ed|ing)|recruit(?:ed|ing)?)\b.{0,40}\b(campaign manager|campaign staff|consultant|strategist)\b",
    re.I,
)
PRESIDENTIAL_CONTEXT = re.compile(
    r"\b(presidential|white house|for president|2028 campaign|national campaign)\b",
    re.I,
)
NONPRES_OFFICE_CONTEXT = re.compile(
    r"\b(reelection|re-election|governor(?:ial)? campaign|senate campaign|house campaign|"
    r"mayoral|attorney general|statehouse)\b",
    re.I,
)
DEADLINE = re.compile(
    r"\b(decide|decision|will announce).{0,40}\b(by|in|before|next)\b.{0,30}\b("
    r"january|february|march|april|may|june|july|august|september|october|november|december|"
    r"spring|summer|fall|winter|month|year)\b",
    re.I,
)
# Court / legislative / administrative decisions are not candidate run deadlines.
COURT_OR_ADMIN_DECISION = re.compile(
    r"\b("
    r"Supreme Court|court(?:'s)?\s+decision|judicial|ruling|opinion\s+of\s+the\s+court|"
    r"term\s+ends|before\s+(?:its|the)\s+term|legislative\s+decision|"
    r"administrative\s+deadline|agency\s+deadline|regulatory\s+deadline|"
    r"Congress\s+(?:must|will)\s+decide|committee\s+vote"
    r")\b",
    re.I,
)
RUN_FOR_PRESIDENT_CUE = re.compile(
    r"\b("
    r"run(?:ning)?\s+for\s+president|presidential\s+(?:bid|campaign|candidacy|race)|"
    r"enter(?:ing)?\s+the\s+(?:presidential\s+)?race|seek(?:ing)?\s+the\s+(?:presidency|nomination)|"
    r"whether\s+to\s+run|decision\s+on\s+(?:a\s+)?(?:presidential\s+)?(?:run|bid|campaign)"
    r")\b",
    re.I,
)
PRIMARY_POLLING_NOT_DATE = re.compile(
    r"\b("
    r"primary\s+poll(?:ing|s)?|poll(?:ing)?\s+(?:in|of|for)\s+(?:the\s+)?(?:presidential\s+)?primary|"
    r"poll\s+numbers| favorability|approval\s+rating|horse\s+race\s+poll"
    r")\b",
    re.I,
)
PRIMARY_SCHEDULE_CUE = re.compile(
    r"\b("
    r"schedul(?:e|ed|ing)|set\s+for|will\s+be\s+held|calendar|date\s+(?:is|was|of)|"
    r"moved\s+to|reschedul|on\s+(?:January|February|March|April|May|June|July|August|"
    r"September|October|November|December)\s+\d{1,2}"
    r")\b",
    re.I,
)
CONGRESSIONAL_OR_DOWNBALLOT_ENDORSE = re.compile(
    r"\b("
    r"senator[- ]elect|congress(?:man|woman|person)?[- ]elect|representative[- ]elect|"
    r"endorse(?:d|s|ment)?\s+(?:for\s+)?(?:Senate|House|governor|mayoral|attorney\s+general)|"
    r"(?:Senate|House|gubernatorial|congressional)\s+(?:race|campaign|candidate)|"
    r"endorse(?:d|s)?\s+(?:the\s+)?(?:bill|legislation|proposal|plan|administration|policy)"
    r")\b",
    re.I,
)
PRESIDENTIAL_ENDORSE_CUE = re.compile(
    r"\b("
    r"endorse(?:d|s|ing|ment)?\s+.{0,40}\b(?:for\s+president|presidential\s+(?:bid|campaign|candidacy))|"
    r"presidential\s+(?:endorsement|campaign)|nomination\s+endorsement"
    r")\b",
    re.I,
)
RELATIVE_DATE = re.compile(
    r"\b(next month|next week|early next year|later this year|this spring|this fall|"
    r"within \d+ days|in \d+ months?)\b",
    re.I,
)
ABSOLUTE_DATE = re.compile(
    r"\b((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2})\b"
)
# Require explicit US presidential nomination context — bare "debate"/"primary" is insufficient.
PRESIDENTIAL_PRIMARY_EVENT = re.compile(
    r"\b("
    r"(?:Democratic|Republican|GOP)\s+presidential\s+(?:primary|caucus)|"
    r"presidential\s+(?:primary|caucus)(?:\s+date|\s+calendar)?|"
    r"Super Tuesday|"
    r"Iowa\s+(?:Democratic|Republican|GOP)?\s*caucuses?|"
    r"New Hampshire\s+presidential\s+primary|"
    r"first[- ]in[- ]the[- ]nation\s+(?:primary|caucus)"
    r")\b",
    re.I,
)
PRESIDENTIAL_DEBATE_EVENT = re.compile(
    r"\b("
    r"(?:Democratic|Republican|GOP|CNN|Fox|ABC|NBC|CBS|RNC|DNC)?\s*"
    r"(?:presidential|primary)\s+debate(?:s)?|"
    r"debate\s+(?:qualification|qualifying)\s+(?:threshold|deadline|rules?|requirements?)|"
    r"(?:first|second|third|next)\s+presidential\s+debate|"
    r"primary\s+debate\s+(?:stage|schedule|night)"
    r")\b",
    re.I,
)
DEBATE_SCHEDULE_CUE = re.compile(
    r"\b(schedul(?:e|ed|ing)|will (?:be )?held|set for|slated|qualification|qualifying|"
    r"polling threshold|donor threshold|moderat(?:e|or)|debate stage)\b",
    re.I,
)
PRIMARY_DATE = PRESIDENTIAL_PRIMARY_EVENT
DEBATE_DATE = PRESIDENTIAL_DEBATE_EVENT
BALLOT_DEADLINE = re.compile(
    r"\b((?:ballot\s+(?:access|filing)|filing\s+deadline|petition\s+deadline|"
    r"candidate\s+filing)\b.{0,40}\b(?:primary|presidential|president))\b",
    re.I,
)
FEC_DEADLINE = re.compile(
    r"\b(FEC|Federal Election Commission).{0,60}\b(deadline|due|report(?:ing)?)\b",
    re.I,
)
PARTY_CALENDAR = re.compile(
    r"\b((?:DNC|RNC|Democratic National Committee|Republican National Committee).{0,60}"
    r"(?:primary|caucus|debate|convention|calendar|schedule))\b",
    re.I,
)
PROPOSED_STATUS = re.compile(r"\b(proposed|tentative|considering|may (?:hold|schedule))\b", re.I)
CONFIRMED_STATUS = re.compile(r"\b(officially scheduled|confirmed|set for|will be held)\b", re.I)
CANCELLED_STATUS = re.compile(r"\b(cancelled|canceled|called off|postponed indefinitely)\b", re.I)
RESCHEDULED_STATUS = re.compile(r"\b(rescheduled|moved (?:to|from)|changed (?:to|from))\b", re.I)
FOREIGN_POLITICS = re.compile(
    r"\b(NATO|Germany|German|Hungary|Hungarian|Brussels|European Union|EU\b|Merz|"
    r"Chancellor|Bundestag|Westminster|Parliament|Kremlin|Beijing|Ukraine war|"
    r"spousal splitting|tech decoupling|Reddit)\b",
    re.I,
)
POLICY_DEBATE = re.compile(
    r"\b(policy debate|public debate|congressional debate|floor debate|"
    r"intervention debate|automotive debate|online debate|debate with|"
    r"engage(?:s|d|ing)? in debates|worth watching)\b",
    re.I,
)
US_NOMINATION_CONTEXT = re.compile(
    r"\b(U\.?S\.?|United States|American|Democratic|Republican|GOP|DNC|RNC|"
    r"presidential|White House|2028|2024 primary|nomination|Iowa|New Hampshire|"
    r"South Carolina|Nevada|Super Tuesday)\b",
    re.I,
)
PRIMARY_SCHOOL_OR_OTHER = re.compile(
    r"\b(primary school|primary objective|primary care|primary reason|"
    r"primary source|primary concern)\b",
    re.I,
)

MONTHS = {
    "january": 1,
    "february": 2,
    "march": 3,
    "april": 4,
    "may": 5,
    "june": 6,
    "july": 7,
    "august": 8,
    "september": 9,
    "october": 10,
    "november": 11,
    "december": 12,
}


@dataclass
class ExtractedEvent:
    event_id: str
    candidate_id: str | None
    candidate_name: str | None
    event_type: str
    event_date: str | None
    event_date_range: list[str] | None
    publication_date: str | None
    source_url: str | None
    excerpt: str
    rule_id: str
    verification_status: str
    reliability: str
    confidence_category: str
    speculative: bool
    supersedes: bool = False
    nlp_rule_version: str = NLP_RULE_VERSION
    extras: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


_NLP = None


def _load_spacy():
    global _NLP
    if _NLP is not None:
        return _NLP
    if not _SPACY_AVAILABLE:
        _NLP = False
        return False
    try:
        _NLP = spacy.load("en_core_web_sm")
    except Exception:
        try:
            _NLP = spacy.blank("en")
        except Exception:
            _NLP = False
    return _NLP


def _event_id(*parts: str) -> str:
    digest = hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()[:16]
    return f"evt_{digest}"


def _match_candidate(text: str, candidates: list[dict]) -> tuple[str | None, str | None]:
    lower = text.lower()
    hits = []
    for candidate in candidates:
        names = [candidate.get("name", "")] + list(candidate.get("aliases") or [])
        for name in names:
            if name and name.lower() in lower:
                hits.append((len(name), candidate.get("id"), candidate.get("name")))
    if not hits:
        return None, None
    hits.sort(reverse=True)
    return hits[0][1], hits[0][2]


def _parse_relative(phrase: str, publication: date | None) -> list[str] | None:
    if not publication:
        return None
    phrase = phrase.lower()
    if phrase == "next week":
        start = publication + timedelta(days=7 - publication.weekday())
        return [start.isoformat(), (start + timedelta(days=6)).isoformat()]
    if phrase == "next month":
        month = publication.month + 1
        year = publication.year + (1 if month > 12 else 0)
        month = 1 if month > 12 else month
        start = date(year, month, 1)
        end_month = month + 1
        end_year = year + (1 if end_month > 12 else 0)
        end_month = 1 if end_month > 12 else end_month
        end = date(end_year, end_month, 1) - timedelta(days=1)
        return [start.isoformat(), end.isoformat()]
    if phrase == "early next year":
        return [f"{publication.year + 1}-01-01", f"{publication.year + 1}-03-31"]
    if phrase == "later this year":
        return [publication.isoformat(), f"{publication.year}-12-31"]
    return None


def _parse_absolute(text: str) -> str | None:
    match = ABSOLUTE_DATE.search(text)
    if not match:
        return None
    raw = match.group(1)
    if re.match(r"\d{4}-\d{2}-\d{2}", raw):
        return raw
    try:
        return datetime.strptime(raw.replace(",", ""), "%B %d %Y").date().isoformat()
    except ValueError:
        return None


def extract_events(
    article: dict,
    candidates: list[dict] | None = None,
    *,
    as_of: str | None = None,
) -> list[ExtractedEvent]:
    """Extract structured political events from one article dict.

    article keys: text, title, url, published_at, source
    """
    candidates = candidates or []
    text = " ".join(
        part for part in [article.get("title") or "", article.get("text") or ""] if part
    ).strip()
    if not text:
        return []

    published = None
    if article.get("published_at"):
        try:
            published = date.fromisoformat(str(article["published_at"])[:10])
        except ValueError:
            published = None

    # Optional spaCy NER: attach PERSON spans as temporary aliases for matching.
    enriched_candidates = [dict(c) for c in candidates]
    nlp = _load_spacy()
    if nlp and nlp is not False:
        try:
            doc = nlp(text[:100000])
            person_spans = [ent.text for ent in getattr(doc, "ents", []) if ent.label_ == "PERSON"]
            for candidate in enriched_candidates:
                aliases = list(candidate.get("aliases") or [])
                name = candidate.get("name") or ""
                for span in person_spans:
                    if name and name.split()[0].lower() in span.lower() and span not in aliases:
                        aliases.append(span)
                candidate["aliases"] = aliases
        except Exception:
            pass

    events: list[ExtractedEvent] = []
    sentences = re.split(r"(?<=[.!?])\s+", text)
    for sentence in sentences:
        if len(sentence) < 20:
            continue
        cand_id, cand_name = _match_candidate(sentence, enriched_candidates)
        negated = bool(NEGATION.search(sentence))
        speculative = bool(SPECULATION.search(sentence))
        historical = bool(HISTORICAL_REF.search(sentence))

        event_type = None
        rule_id = None
        reliability = "rule"
        verification = "unverified"
        confidence = "low"

        calendar_status = "unknown"
        if CANCELLED_STATUS.search(sentence):
            calendar_status = "cancelled"
        elif RESCHEDULED_STATUS.search(sentence):
            calendar_status = "rescheduled"
        elif CONFIRMED_STATUS.search(sentence):
            calendar_status = "confirmed"
        elif PROPOSED_STATUS.search(sentence):
            calendar_status = "proposed"

        party_hint = None
        if re.search(r"\b(Democratic|Democrat|DNC)\b", sentence, re.I):
            party_hint = "D"
        elif re.search(r"\b(Republican|GOP|RNC)\b", sentence, re.I):
            party_hint = "R"

        if ENDORSE.search(sentence):
            # Only retain presidential-campaign endorsements as forecasting inputs.
            if CONGRESSIONAL_OR_DOWNBALLOT_ENDORSE.search(sentence) and not PRESIDENTIAL_ENDORSE_CUE.search(sentence):
                continue
            if not PRESIDENTIAL_ENDORSE_CUE.search(sentence) and not PRESIDENTIAL_CONTEXT.search(sentence):
                continue
            event_type, rule_id = "endorsement", "endorse-presidential-v2"
            confidence = "medium"
        elif HISTORICAL_REF.search(sentence) and not ANNOUNCE.search(sentence):
            event_type, rule_id = "historical_campaign_reference", "historical-ref-v1"
            confidence = "medium"
            historical = True
        elif DECLINE.search(sentence) and not speculative:
            event_type, rule_id = "decision_not_to_run", "decline-v1"
            # Decline statements contain "not"/"won't" by design — do not treat as claim negation.
            negated = False
            confidence = "high"
            verification = "needs_review"
        elif ANNOUNCE.search(sentence) or (
            re.search(r"\bannounc(?:e|ed|es|ing)\s+(?:(?:his|her|their|a|an)\s+)?candidacy\b", sentence, re.I)
            and PRESIDENTIAL_CONTEXT.search(sentence)
        ):
            if DOWNBALLOT_CANDIDACY.search(sentence):
                continue
            if NONPRES_OFFICE_CONTEXT.search(sentence) and not PRESIDENTIAL_CONTEXT.search(sentence):
                continue
            if not PRESIDENTIAL_CONTEXT.search(sentence) and not re.search(
                r"\bfor president|presidential\b", sentence, re.I
            ):
                continue
            if negated or speculative or historical:
                event_type = (
                    "unverified_speculation"
                    if speculative or negated
                    else "historical_campaign_reference"
                )
                rule_id = "announce-guarded-v1"
                confidence = "low"
            else:
                event_type, rule_id = "formal_presidential_announcement", "announce-v1"
                confidence = "high"
                verification = "needs_corroboration"
                reliability = "direct_or_reported"
        elif DEBATE_DATE.search(sentence) and not ANNOUNCE.search(sentence):
            # Reject foreign/policy/generic debates; require US nomination + schedule cue.
            if (
                FOREIGN_POLITICS.search(sentence)
                or POLICY_DEBATE.search(sentence)
                or not US_NOMINATION_CONTEXT.search(sentence)
                or not DEBATE_SCHEDULE_CUE.search(sentence)
            ):
                continue
            if re.search(r"qualification|qualifying|threshold", sentence, re.I):
                event_type, rule_id = "debate_qualification_rule", "debate-qual-v2"
            else:
                event_type, rule_id = "primary_debate_schedule", "debate-date-v2"
            confidence = "medium" if calendar_status in {"confirmed", "officially_scheduled"} else "low"
            verification = "calendar_extracted"
        elif PRIMARY_DATE.search(sentence) and not ANNOUNCE.search(sentence):
            if PRIMARY_SCHOOL_OR_OTHER.search(sentence) or FOREIGN_POLITICS.search(sentence):
                continue
            if PRIMARY_POLLING_NOT_DATE.search(sentence) and not PRIMARY_SCHEDULE_CUE.search(sentence):
                continue
            if not US_NOMINATION_CONTEXT.search(sentence):
                continue
            if not PRIMARY_SCHEDULE_CUE.search(sentence) and calendar_status not in {"confirmed", "rescheduled"}:
                # Mentions of primaries without a scheduling statement are not date events.
                continue
            if re.search(r"\bcaucus\b", sentence, re.I):
                event_type, rule_id = "presidential_caucus_date", "caucus-date-v3"
            else:
                event_type, rule_id = "presidential_primary_date", "primary-date-v3"
            confidence = "medium" if calendar_status in {"confirmed", "officially_scheduled"} else "low"
            verification = "calendar_extracted"
        elif BALLOT_DEADLINE.search(sentence):
            if not US_NOMINATION_CONTEXT.search(sentence):
                continue
            event_type, rule_id = "ballot_access_deadline", "ballot-deadline-v1"
            confidence = "medium"
            verification = "calendar_extracted"
        elif FEC_DEADLINE.search(sentence):
            event_type, rule_id = "fec_reporting_deadline", "fec-deadline-v1"
            confidence = "medium"
            verification = "calendar_extracted"
        elif PARTY_CALENDAR.search(sentence):
            if FOREIGN_POLITICS.search(sentence):
                continue
            event_type, rule_id = "party_calendar_development", "party-calendar-v1"
            confidence = "low"
            verification = "calendar_extracted"
        elif EXPLORATORY.search(sentence) and not negated:
            event_type, rule_id = "exploratory_committee", "exploratory-v1"
            confidence = "medium"
        elif FEC.search(sentence) and not negated:
            event_type, rule_id = "fec_registration", "fec-v1"
            confidence = "medium"
        elif STAFF.search(sentence) and not negated:
            # Hiring for a gubernatorial/Senate reelection is not presidential prep.
            if NONPRES_OFFICE_CONTEXT.search(sentence) and not PRESIDENTIAL_CONTEXT.search(sentence):
                continue
            if not PRESIDENTIAL_CONTEXT.search(sentence) and not PRESIDENTIAL_CONTEXT.search(text[:500]):
                # Require presidential context somewhere nearby; otherwise skip.
                continue
            event_type, rule_id = "campaign_staff_hire", "staff-v2"
            confidence = "medium"
        elif DEADLINE.search(sentence):
            # Court / admin decisions and unrelated deadlines are false positives.
            if COURT_OR_ADMIN_DECISION.search(sentence):
                continue
            if not RUN_FOR_PRESIDENT_CUE.search(sentence) and not PRESIDENTIAL_CONTEXT.search(sentence):
                continue
            if not cand_id and not RUN_FOR_PRESIDENT_CUE.search(sentence):
                continue
            event_type, rule_id = "decision_deadline", "deadline-v2"
            confidence = "medium"
        elif INTEREST.search(sentence) and not negated:
            event_type, rule_id = "expression_of_interest", "interest-v1"
            confidence = "medium"
        else:
            continue

        # Prefer withholding formal announcements without a resolvable candidate.
        if event_type == "formal_presidential_announcement" and not cand_id:
            event_type = "unverified_speculation"
            rule_id = "announce-unresolved-candidate-v1"
            confidence = "low"
            verification = "unresolved"

        abs_date = _parse_absolute(sentence)
        rel = RELATIVE_DATE.search(sentence)
        date_range = _parse_relative(rel.group(1), published) if rel else None

        events.append(
            ExtractedEvent(
                event_id=_event_id(article.get("url") or "", sentence[:120], rule_id or ""),
                candidate_id=cand_id,
                candidate_name=cand_name,
                event_type=event_type,
                event_date=abs_date,
                event_date_range=date_range,
                publication_date=published.isoformat() if published else as_of,
                source_url=article.get("url"),
                excerpt=sentence.strip()[:500],
                rule_id=rule_id or "unknown",
                verification_status=verification,
                reliability=reliability,
                confidence_category=confidence,
                speculative=speculative or event_type == "unverified_speculation",
                extras={
                    "source": article.get("source"),
                    "negated": negated,
                    "historical": historical,
                    "calendar_status": calendar_status,
                    "party_hint": party_hint,
                    "layer": (
                        "calendar"
                        if event_type
                        in {
                            "presidential_primary_date",
                            "presidential_caucus_date",
                            "primary_debate_schedule",
                            "debate_qualification_rule",
                            "ballot_access_deadline",
                            "fec_reporting_deadline",
                            "party_calendar_development",
                        }
                        else "candidate"
                    ),
                },
            )
        )
    return events


def evaluate_labeled_examples(examples: list[dict]) -> dict[str, Any]:
    """Score NLP rules against a labeled fixture set."""
    tp = fp = fn = 0
    by_type: dict[str, dict[str, int]] = {}
    for example in examples:
        predicted = extract_events(
            {
                "title": example.get("title", ""),
                "text": example["text"],
                "url": example.get("url", "fixture://example"),
                "published_at": example.get("published_at"),
                "source": "fixture",
            },
            example.get("candidates") or [],
        )
        expected_types = set(example.get("expected_types") or [])
        predicted_types = {event.event_type for event in predicted}
        for event_type in expected_types | predicted_types:
            bucket = by_type.setdefault(event_type, {"tp": 0, "fp": 0, "fn": 0})
            if event_type in expected_types and event_type in predicted_types:
                bucket["tp"] += 1
                tp += 1
            elif event_type in predicted_types:
                bucket["fp"] += 1
                fp += 1
            else:
                bucket["fn"] += 1
                fn += 1
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "tp": tp,
        "fp": fp,
        "fn": fn,
        "byType": by_type,
        "nlpRuleVersion": NLP_RULE_VERSION,
        "spacyAvailable": bool(_SPACY_AVAILABLE and _load_spacy()),
    }
