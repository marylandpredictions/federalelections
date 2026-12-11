# PEF — First Production Run Recovery Report

Date: 2026-12-10  
Failed run: https://github.com/marylandpredictions/federalelections/actions/runs/48680542959/job/149629939372  
Partial commit: `93a0a960`  
Model/NLP: `pef-hazard-v2.0` / `pef-nlp-rules-v5`

## 1. Why the first production workflow was cancelled

The GitHub Actions job hit the **45-minute timeout** while still inside historical research. Nearly all runtime was spent on candidate backfill (primarily J.D. Vance article retrieval/NLP). The job never reached forecast regeneration. Cancellation prevented the final commit step from being the only durability mechanism we could rely on.

## 2. How much previously collected research was recovered

Preserved from `93a0a960` / Vance timeline:

| Artifact | Recovered |
| --- | ---: |
| Political calendar events | 7 |
| Full-text articles (Vance run) | 245 |
| Headline-only records | 25 |
| Legacy extracted event records | 174 |
| Media Cloud windows completed | 1 |

Import into the new architecture:

- Original 174-event timeline preserved at `data/pef/backfill/jd-vance/timeline.pre-reprocess.json`.
- **39** unique article fingerprints imported (metadata only when full text was not persisted separately).
- **1** completed Media Cloud window recorded in the fine-grained task queue.
- Hollow “completed” flags for the other 15 candidates (no real research) were reset to pending/not_started.
- Current `timeline.json` holds the reprocessed set; production features use **verified-only** evidence (currently none from the Vance legacy extract → seed/polling priors only).

## 3. New checkpoint granularity

Tasks are keyed by:

`layer + candidate/party + source + query + date window + page`

Persisted state also tracks:

- Article fingerprints and NLP rule version
- Per-article processing status
- Source quotas / cooldowns (`data/pef/research/source-quotas.json`)
- Media Cloud weekly budget (`data/pef/research/mediacloud-budget.json`)
- Research task queue (`data/pef/research/task-queue.json`)
- Cross-candidate article store (`data/pef/articles/store/`)

## 4. Maximum expected work lost on unexpected termination

- Queue/article writes use atomic `.tmp` replace.
- Mid-run commits enabled via `PEF_MIDRUN_COMMITS=1` about every 5 completed tasks.
- Worst case loss ≈ **one research task / one article batch** (on the order of tens of articles), not an entire 45-minute run.

## 5. How research execution budgets are enforced

`ExecutionBudget` uses `time.monotonic()`:

- Actions timeout: 45 minutes
- Job budget env: `PEF_JOB_BUDGET_MINUTES=42`
- Research budget env: `PEF_RESEARCH_BUDGET_MINUTES=28`

When research budget is exhausted the runner stops accepting new tasks, persists progress, marks coverage partial, and the workflow **continues to forecast publication**. Budget exhaustion is success, not failure.

## 6. How historical research continues across scheduled runs

Daily cron resumes the durable queue. Completed tasks are not reopened. Interrupted/rate-limited/failed tasks retry with bounded attempts. Live monitoring tasks are always present even when historical windows remain pending.

## 7. Fair candidate scheduling

`select_next_tasks` priority order:

1. Formal announcement / discovery
2. Calendar
3. National / party recent
4. Candidate recent (round-robin)
5. Candidate historical windows

At most one task per candidate/party owner per selection pass so one high-coverage candidate cannot monopolize the budget.

## 8. GDELT rate-limit handling

- Source throttle + exponential backoff with jitter
- Durable cooldown records
- Circuit open after repeated failures
- Rate-limited sources skipped while other sources continue
- Empty results are not cached for 429s

## 9. Previously extracted events rejected as false positives

Reprocess with `pef-nlp-rules-v5`:

| Metric | Count |
| --- | ---: |
| Legacy extracted | 174 |
| Rejected / quarantined | **110** |
| Kept after reprocess | **64** |
| Remaining `primary_debate_schedule` | **0** |

Quarantine file: `data/pef/backfill/jd-vance/quarantined-events.json`  
Production features now recompute from verified/provisional non-calendar evidence only.

## 10. Other defects corrected

- Durable Media Cloud quota paths under `data/pef/research/`
- OpenFEC candidate search no longer treated as filings; filings require F1/F2 from filings endpoint
- Negative live outcomes deferred without monitoring coverage
- Horizon-separated scoring retained
- Safer article URL / redirect / credential blocking
- Progress logging with `PYTHONUNBUFFERED=1` and `[PEF]` lines
- Workflow stages: calendar → budgeted research → checkpoint commit → announcements → forecast → eval

## 11. Regression test results

```
Ran 26 tests (resumable + rehab + election-date suites) — OK
```

Covered: budget stop, article-batch resume, durable rate limits, cross-candidate article reuse, debate FP rejection, party attribution, unverified events excluded from features, partial forecast publish, Vance import without inventing full text, live updates after historical completion.

## 12. What remains before reliable autonomous operation

- Multiple successful bounded network Actions runs that advance the queue across the full candidate set
- Persisting full article text into the article store during live retrieval (legacy Vance full text was not separately archived beyond timeline excerpts)
- Broader national/party research fill
- Fitted dynamic coefficients after cleaner verified features exist
- Optional split workflow only if mid-run commits + budgets prove insufficient

**AI cost: $0.** Local rule NLP only.
