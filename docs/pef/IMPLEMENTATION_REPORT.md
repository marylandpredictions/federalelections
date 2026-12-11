# PEF Autonomous Research Source Expansion — Implementation Report

Date: 2026-12-10 (America/New_York)  
Model version: `pef-hazard-v2.0` (unchanged)  
NLP rules: `pef-nlp-rules-v6`  
Source registry: `pef-source-registry-v1`  
Quota ledger: `pef-quota-ledger-v1`

This report answers the §34 checklist for the free-source expansion. Claims distinguish **implemented code**, **offline regression tests**, and **bounded live network probes**. No Media Cloud requests were made during this work.

---

## 1. Why did the previous research pass terminate after 11.5 seconds?

The production run (`48697246583`) attempted one GDELT task, received HTTP 429, entered GDELT cooldown, and then had **no eligible non-GDELT tasks**. Media Cloud was disabled. The scheduler only queued GDELT/Media Cloud work. The status text incorrectly said “Research budget exhausted” because pending tasks remained while the stop path reused that message.

**Root cause:** source monoculture + inaccurate stop-reason mapping — not an actual 28-minute budget exhaustion.

**Fix:** RSS and official page-monitor tasks are created every run; GDELT quota failures mark provider cooldown and the runner continues with free sources; stop reasons are explicit (`all_available_sources_rate_limited_or_disabled`, `research_budget_exhausted`, `no_eligible_research_tasks`, etc.).

---

## 2. Which free sources are now operational?

| Source | Method | Operational after live probe? |
| --- | --- | --- |
| NPR Politics | RSS | **Yes** (200, parseable items) |
| PBS NewsHour Politics | RSS | **Yes** |
| The Hill | RSS | **Yes** |
| Politico Politics | RSS | **Yes** |
| ABC News Politics | RSS | **Yes** |
| CBS News Politics | RSS | **Yes** |
| DNC site | page_monitor | **Yes** (hash + relevant excerpts) |
| FEC election dates | page_monitor | **Yes** (page retrieved) |
| FEC dates/deadlines | page_monitor | **Yes** |
| The Green Papers | page_monitor | **Yes** |
| FEC press | page_monitor | Converted from dead RSS; not re-probed as page in same batch |
| OpenFEC | API | Existing; unchanged |
| GDELT | API | Optional; frequently 429 on Actions IPs |
| Media Cloud | API | **Disabled** by default |

Catalog-only / not operational after probe: White House briefing RSS (404, disabled), Ballotpedia elections RSS (202 empty, disabled), RNC site (403), Iowa SOS (403), NH SOS (403). Those remain catalogued with health status; not claimed operational.

---

## 3. Which RSS feeds were actually tested?

Bounded live probe (`data/pef/research/bounded-source-probe.json`):

| Feed ID | HTTP | Usable items |
| --- | ---: | ---: |
| npr-politics | 200 | 8 |
| pbs-newshour-politics | 200 | 8 |
| the-hill-news | 200 | 8 |
| politico-politics | 200 | 8 |
| abc-politics | 200 | 8 |
| cbs-politics | 200 | 8 |
| fec-press (old RSS URL) | 404 | 0 → switched to page_monitor |
| whitehouse-briefing | 404 | 0 → disabled |
| ballotpedia-elections | 202 | 0 → disabled |

A subsequent short research pass completed **7 RSS tasks** through the main runner (not only the probe script).

---

## 4. Which official political sources are actively monitored?

Actively retrieved in the live probe / research pass:

- Democrats.org (DNC)
- FEC election-dates page
- FEC dates-and-deadlines page
- The Green Papers

Candidate official monitors (curated, hash-based): CA/PA/MI governor pages and White House VP page (`data/pef/research/candidate-official-sources.json`). These are scheduled as `page_monitor` tasks when enabled in the registry.

Not successfully retrieved this session: RNC (403), Iowa SOS (403), NH SOS (403). Retained for retry/cooldown — not permanently deleted after one failure.

---

## 5. Which sources support historical research?

| Source | Historical capability |
| --- | --- |
| GDELT | Windowed Doc API (optional; rate-limited) |
| Media Cloud | Windowed API (**disabled**) |
| OpenFEC | Filings / bulk |
| Official pages | Limited; content-hash change detection only |
| RSS feeds | **Recent only** — insufficient alone for Nov 2024→present backfill |
| FEA / local datasets | Reuse existing polling and announcement corpora |

Historical tasks remain GDELT-window based with durable manifests; free sources cover live/contemporary monitoring.

---

## 6. Can research continue when GDELT is unavailable?

**Yes.** Demonstrated:

1. Offline: `test_rss_runs_when_gdelt_fails` — RSS/official complete after mocked GDELT 429; stopReason ≠ budget exhausted; cooling includes `gdelt`.
2. Live short pass: 7 RSS + 13 official tasks completed; one GDELT cooldown skip; `stopReason=all_available_sources_rate_limited_or_disabled` with research budget remaining.

---

## 7. Are source quotas accurately accounted for?

Unified `data/pef/research/quota-ledger.json` now records RSS, official, GDELT, and Media Cloud attempts. Failed GDELT attempts are committed (not refunded). Regression: `test_failed_gdelt_attempt_counted`.

`source-quotas.json` remains the **cooldown/throttle state** file used by `rate_limit.py`. Attempt totals belong in the quota ledger. Media Cloud stays disabled; conservative MC budgets preserved for future reenablement.

---

## 8. How many unnecessary legacy tasks were retired?

Queue migration on production `task-queue.json`:

- Before: **104** tasks (33 Media Cloud / 71 GDELT)
- Retired superseded / disabled-source: **22**
- After: **82** tasks (11 completed Media Cloud retained for audit; pending MC removed)
- Retired tasks archived under `retiredTasks` (audit preserved)

Further RSS/official tasks are added idempotently on each research run.

---

## 9. How much genuine research was preserved?

- Canonical event store: **345→346** records retained
- Vance quarantine / rejected decisions sticky via `verificationLocked`
- Search manifests, article fingerprints, feed checkpoints, official page hashes preserved
- 11 completed historical Media Cloud windows kept; pending MC not re-run

---

## 10. How are provisional events independently verified?

`events/verify_queue.py` + `promote_with_evidence()`:

- Enqueues provisional/unresolved claims
- Requires presidential-cycle context
- Rejects speculative language (`reportedly`, etc.) and historical-cycle false positives
- Promotes only with official host and/or direct quote for interest/decline/exploratory claims
- Formal announcements require stronger official confirmation
- Does **not** use Media Cloud for routine verification

---

## 11. How many previously collected events were reassessed?

`python -m pef reassess-events --limit 400`:

- Examined **235** provisional/speculative on first pass; later passes examined remaining needs-evidence set
- After tightening verification rules and correcting two premature promotions: store buckets ≈ **verified 0 / provisional 61 / speculative 20 / rejected 264**

---

## 12. How many false positives were rejected?

- Prior Vance reprocess quarantine: **171** (now represented in rejected bucket after bootstrap)
- Additional reassess rejects from retained archive: on the order of **~90+** beyond the original quarantine (total rejected **264**)
- Temporary mistaken promotions (2) from overly loose rules were **force-corrected** after speculation/history guards were added

---

## 13. How many contemporary developments were genuinely verified?

**0.**

Empty verified feed is intentional. Two premature “verified” rows from loose rules were corrected back to speculative/rejected. Standards were not weakened to force a milestone.

---

## 14. Were previously quarantined events correctly preserved?

**Yes.** Bootstrap imports `quarantined-events.json` / `quarantinedEvents` as `rejected` + `verificationLocked`. `merge_event` refuses restoration to provisional without `forceVerificationUpdate`. Regression: `test_rejected_not_restored_by_legacy_provisional`.

---

## 15. Which political calendar integrations are operational?

- FEC election-dates / deadlines page monitors (live retrieval OK; few presidential keyword excerpts yet)
- Green Papers page monitor (relevant excerpts found)
- Existing `ingest-calendar` CLI path
- Confirmed upcoming 2028 primary/debate dates: still **none** (honest empty state)

Iowa/NH SOS pages returned 403 from this environment — not claimed operational.

---

## 16. Does candidate discovery use actual newly retrieved evidence?

Infrastructure: candidate official source registry + polling signal fields on seed candidates. Discovery still requires attributable presidential evidence before pool expansion. No automatic promotion from name mentions. Short live pass extracted 1 provisional-class event; no new seed candidates auto-added.

---

## 17. Does the workflow remain functional with Media Cloud disabled?

**Yes.** Workflow keeps `PEF_MEDIACLOUD_ENABLED` unset. Tests assert MC fetch returns disabled with `callsUsed=0`. Forecast generation succeeds with optional sources unavailable. Workflow now also runs `bootstrap-events`, `reassess-events`, and `source-health` around research.

---

## 18. What were the actual test results?

Offline:

- `tests.pef.test_source_expansion` + `test_research_optimization` + `test_rehab_integrity`: **36 tests OK**

Covered behaviors include: RSS/official task creation, GDELT failure isolation, MC off, quota failed attempts, sticky rejected/verified, feed checkpoints, MC task retirement, stop-reason contract, speculation not verified.

---

## 19. What network integrations were independently demonstrated?

1. Bounded RSS/official probe (no MC, no GDELT flood) — results in `bounded-source-probe.json`
2. Short live `pef research` (~18s elapsed of 2-minute budget): **22 articles retrieved**, **7 RSS tasks**, **13 official tasks**, verification examined 50, stopReason accurate, MC off
3. No Media Cloud HTTP calls during development probes

---

## 20. What remains incomplete?

- Still **0** verified contemporary developments (evidence quality, not plumbing)
- GDELT remains unreliable on shared Actions IPs (optional only)
- Several official sites block automation (403) — need polite alternate endpoints or accept gaps
- Historical Nov 2024→present backfill still limited without a healthy index provider
- Candidate discovery not yet expanding the seed pool from live evidence
- Party coverage imbalance disclosure is tracked in coverage stats but not yet a prominent public callout
- FEC press page monitor needs a dedicated live confirmation after RSS→page switch
- Production CDN UI QA after deploy
- Do **not** reenable Media Cloud until quota reconciliation

---

## Production-readiness criteria (honest)

| Criterion | Status |
| --- | --- |
| Several independent working free sources | **Met** (6 RSS + multiple official pages) |
| RSS executes in main research runner | **Met** |
| Official monitoring in scheduled pipeline | **Met** |
| Research continues after GDELT failure | **Met** |
| No Media Cloud quota consumption | **Met** |
| Persistent cumulative research | **Met** |
| Meaningful candidate/party coverage | **Partial** (sources exist; verified events still empty) |
| Genuine verification process | **Met** (queue + standards; 0 promotions this pass) |
| Accurate operational reporting | **Met** |

**Verdict:** PEF now has a diversified free research foundation that can operate with Media Cloud disabled and GDELT rate-limited. It is **not** yet a fully evidence-rich contemporary research system, because verification correctly refuses to invent verified developments.

---

## Operator notes

1. Leave Media Cloud disabled.
2. Treat GDELT as optional; free sources run first (priority 8–9).
3. Inspect `source-health` / `research/source-registry.json` after each Actions run.
4. Expect `stopReason` values other than budget exhaustion when providers cool.
5. Keep public forecast labeled **Preliminary forecast**.

---

## Appendix — prior reports

Earlier Media Cloud pause / NLP v6 / editorial UI findings remain valid; this document supersedes free-source operational claims from the previous optimization report where they conflict.
