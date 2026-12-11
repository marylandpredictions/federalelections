# PEF Rehabilitation — Implementation Report

Date: 2026-12-10  
Model version: `pef-hazard-v2.0`  
NLP rules: `pef-nlp-rules-v5`  
Backtest schema: `pef-backtest-v2`

This report answers the rehabilitation questions with **measured artifacts** under `data/pef/` and tested code paths. It distinguishes implemented code from production-network execution.

**First network Actions run** (cancelled at ~45m): see `docs/pef/PRODUCTION_RUN_RECOVERY.md` for recovery, resumable queues, debate FP quarantine (**110** rejected / **64** kept), and budgeted research.

---

## Direct answers (section 47)

### 1. What caused the original 504-day median prediction error?

**A configuration bug in historical backtesting**, not irreducible forecasting difficulty.

`cmd_backtest()` previously called `generate_forecast()` with the ordinary `PefConfig` pinned to **election date 2028-11-07**. Historical forecasts for 1972–2024 therefore computed days-to-election relative to 2028.

Measured diagnostic (`data/pef/performance/historical-backtest.json` → `electionDateBugDiagnostic`):

| Cycle | Wrong days-to-election (vs 2028) | Correct days-to-election | Delta |
| --- | ---: | ---: | ---: |
| 1972 | 20,854 | 400 | +20,454 |
| 2016 | 4,782 | 400 | +4,382 |
| 2020 | 3,326 | 400 | +2,926 |
| 2024 | 1,863 | 400 | +1,463 |

Under the wrong horizon the timing kernel (centered near ~523 days before election) was evaluated at absurd distances, producing systematically biased medians. The published **504-day MAE is invalid** and must not be cited as model skill. A large share of that error is explained by this defect alone; residual error after correction remains (see Q4).

### 2. Has historical election-date alignment been corrected?

**Yes.** `config_for_cycle()` + `ELECTION_DATES` pin each evaluation cycle. Regression tests in `tests/pef/test_historical_election_dates.py` cover 1972, 2008, 2016, 2020, and 2024. All 6 election-date tests pass.

### 3. Has historical information leakage been eliminated?

**Controls implemented; not claimed perfect.**

Corrected methodology (`scripts/pef/pef/evaluate/backtest.py`):

- Predetermined checkpoints by days-before-election (`CHECKPOINT_DBE = 700,550,400,250,120`), not relative to known future announcement dates.
- Leave-one-cycle-out and chronological fits with `use_published_mean_prior=False`.
- Prospective pools without synthetic interest/polling/staff features.
- Future announcement dates stripped from feature construction.

Remaining limitation: prospective pools remain **announcer-heavy** (120 pool members, only **6** explicit non-runners), so participation evaluation is still weak even though leakage controls are in place.

### 4. What are the corrected historical performance results?

From recomputed `pef-backtest-v2` (offline, simulation_count=1500 in CLI run):

| Mode | Cycles | Median abs date error | Brier (30-day) | Brier (90-day) |
| --- | ---: | ---: | ---: | ---: |
| Leave-one-cycle-out | 14 | **106 days** | 0.214 | 0.223 |
| Chronological | 13 | **42 days** | 0.243 | (see artifact) |

These replace the invalid 504-day figure. They are **not** yet sufficient to call the dynamic model validated production skill: pools are thin, dynamic features were zeroed for leakage control, and calendar-layer predictors were not in the ablation set for this run.

### 5. How many historical announcements are verified?

**128** in `data/pef/historical/announcements-verified.json`.

### 6. How many historical non-running prospective candidates are included?

**6** with `eventuallyAnnounced: false` across reconstructed pools (120 total pool rows; 114 announcers). Non-runner coverage is inadequate for strong participation claims.

### 7. Which historical political calendars were reconstructed?

**Partial basics only** in `data/pef/calendar/historical-basics.json` (retrospective anchors for selected Iowa/NH events in 1972, 2008, 2016, 2020, 2024). Not a full debate/filing reconstruction. Current-cycle store `data/pef/calendar/events.json` currently has **2** stub/FEC-derived rows from offline ingest.

### 8. How many historical primary dates were collected?

**5** basic historical primary/caucus anchors in `historical-basics.json` (not a comprehensive state-by-state corpus).

### 9. How many historical debate dates and qualification deadlines were collected?

**0** verified historical debate schedules / qualification deadlines in persisted artifacts. NLP rules for debate/qualification extraction exist (`pef-nlp-rules-v4`) but have not been populated from network research.

### 10. Which political calendar sources are operational?

| Source | Code | Live success in this pass |
| --- | --- | --- |
| FEC election-dates adapter | `pef/calendar/adapters.py` | Offline stub path used (`ok: false` under `PEF_OFFLINE`); writes 2 events |
| FEC reporting deadlines URL | referenced | not retrieved offline |
| DNC / RNC / Ballotpedia / Green Papers adapters | not fully implemented | — |
| Versioned schema + `calendar_as_of()` leakage guard | tested | yes |

### 11–14. Current-cycle national / Democratic / Republican / third-party information collected?

**0 verified developments** in committed artifacts. Query families and layered research state exist (`pef/ingest/queries.py`, `pef/research/checkpoints.py`). No production network backfill was executed in this pass by design.

### 15. How many candidate-specific developments were verified?

**0** in `verified-developments.json`. Backfill completion semantics no longer mark offline/partial runs as complete.

### 16. Which model coefficients are statistically fitted?

- Timing baseline mean/std from historical announcements (with optional published-mean shrink for production; disabled in LOCO).
- Next-announcement gap baseline: mean gap ≈ **40.4 days**, first-announcement mean DBE ≈ **675 days** (n_gaps=114, n_first=14).
- Office-class priors: **not treated as fitted** while pools are announcer-heavy; defaults retained with heavy shrink (`officePriorsFitted: false`).

### 17. Which coefficients remain unsupported or experimental?

All dynamic feature logistic/urgency weights (`interest_signal`, `staff_signal`, `exploratory_signal`, `polling_signal`, `decline_signal`, deadline multipliers). Marked `featureCoefficientsFitted: false` in forecast methodology flags. National/party calendar effect coefficients are **not** in the production hazard yet.

### 18–20. Which national / party / candidate predictors improve OOS forecasting?

**Not yet established.** Corrected backtest currently evaluates the historical timing baseline with office priors and leakage-safe pools. Feature ablation across national/party/candidate layers is scaffolded as a priority but not completed with network-filled features. Do not claim improvement from expanded intake until ablation artifacts exist.

### 21. Does the combined model outperform the historical baseline?

**Not demonstrated** on corrected OOS evaluation with validated dynamic features. Production status remains limited-data / historical-baseline-with-priors when features are sparse.

### 22. What is the measured NLP precision and recall?

On the **labeled fixture set** (`data/pef/nlp/labeled-fixtures.json`), current eval reports precision=1.0, recall=1.0, F1=1.0 (tp=11, fp=0, fn=0).

**This is fixture accuracy, not production extraction accuracy.** Fixture coverage was expanded for calendar/staff guards in unit tests; a larger historical labeled set is still required before quoting production NLP performance.

### 23. Does automatic candidate discovery work?

**Partially implemented, not production-verified.** Seed discovery + review queue exist; objective auto-promotion rules and polling/FEC-driven promotion are not yet proven on live data. Ordinary promotion is intended to be automatic; ambiguous cases stay in the review queue.

### 24. Does automatic announcement progression work?

**Yes in unit tests.** `pef/events/announcements.py` records verified announcements, increments unified and party sequences, marks pool status `officially_announced`, and CLI `forecast` auto-loads sequence (`--sequence 0`). Workflow runs `process-announcements` before forecast. Not yet exercised by a real 2028 qualifying announcement in production.

### 25. Do historical research checkpoints persist across workflow runs?

**Yes (implemented).** Durable path: `data/pef/research/checkpoints.json` (committed by Actions) mirrored to `.runtime/pef/checkpoints/`. Workflow restores durable state at job start. Unit test covers round-trip.

### 26. Has actual autonomous production execution been verified?

**No** for a successful network-enabled Actions run in this rehabilitation pass. Workflow YAML was rewritten for the full pipeline order; local offline CLI steps (`ingest-calendar`, `fit-baseline`, `backtest`, tests) were verified. Do not claim production autonomy until a green network Actions run populates events.

### 27. Are live performance evaluation units dependence-aware?

**Yes (code).** `effective_sample_size()` discounts overlapping snapshots; horizon cohorts are scored separately in `summarize_performance(..., by_horizon=...)`. Live performance remains in `collecting` maturity with no publishable grades.

### 28. Which model is currently selected for production?

**Historical timing baseline + mixture-cure participation weights + experimental feature priors** (`pef-hazard-v2.0`). Status labels: `limited_data_baseline` / `historical_baseline_with_priors` when dynamic features are sparse. Not a validated dynamic champion.

### 29. What remains experimental or incomplete?

- Network historical backfill for national/party/candidate layers
- Comprehensive announcement corpus expansion beyond 128
- Non-runner pool reconstruction
- Full calendar adapters (DNC/RNC/Ballotpedia/Green Papers/state SOS)
- Historical debate/filing reconstruction
- Fitted dynamic feature coefficients + hierarchical ablation
- Time-varying calendar effects in production hazard
- Autonomous discovery promotion at scale
- Expanded NLP labeled set beyond fixtures
- Verified production Actions network run

### 30. What initial manual configuration is necessary?

- Optional free API keys as GitHub Actions secrets: `MEDIACLOUD_API_KEY`, `OPENFEC_API_KEY`
- Do **not** set `PEF_OFFLINE` in production Actions
- No paid AI services

### 31. What ongoing manual intervention remains necessary?

Intended: none for routine research, calendar maintenance, probability edits, outcome recording, or publication. Remaining manual only for genuinely ambiguous discovery/verification edge cases until auto-promotion is proven.

### 32. What are expected recurring operating costs?

- **AI / LLM: $0** (local Python NLP only)
- Hosting: existing GitHub Actions + site host (unchanged FEA stack)
- Media Cloud / OpenFEC: free-tier usage within budget caps (`mediacloud_weekly_budget` default 500)
- No paid infrastructure auto-enabled

---

## Priority completion status

| Priority | Status |
| --- | --- |
| P1 Statistical defects (election dates, leakage, participation/cure, next-announcement baseline) | **Done (tested)** |
| P2 Research infra (statuses, durable checkpoints, article text retrieval) | **Done (code + tests); network unproven** |
| P3 Political ecosystem (calendar schema/adapters, query families, layers) | **Partial** |
| P4 NLP + verification gates | **Partial (rules expanded; fixture-only metrics)** |
| P5 Fitted coeffs / hierarchical features | **Partial (gaps + office prior discipline; features still experimental)** |
| P6 Corrected validation | **Partial (v2 backtest recomputed; ablation pending)** |
| P7 Autonomy (sequence progression, workflow, scoring) | **Partial (implemented; production network not verified)** |
| P8 Public transparency (calendar UI, ops metrics, report) | **Partial (UI + APIs updated)** |

---

## Key code entry points

- Forecast engine: `scripts/pef/pef/model/hazard.py`
- Corrected backtest: `scripts/pef/pef/evaluate/backtest.py`
- Durable research state: `scripts/pef/pef/research/checkpoints.py`
- Calendar: `scripts/pef/pef/calendar/`
- Verification + announcements: `scripts/pef/pef/events/`
- Article text: `scripts/pef/pef/ingest/article_text.py`
- Workflow: `.github/workflows/pef-forecast.yml`
- Tests: `tests/pef/test_historical_election_dates.py`, `tests/pef/test_rehab_integrity.py`, `tests/pef/test_forecast_consistency.py`

---

## Non-negotiable compliance notes

- Unified cross-party next-announcement target retained (not separate D/R products averaged).
- No external LLM APIs introduced.
- Unsupported coefficients are labeled experimental, not fitted.
- Prior v1 backtest results are explicitly deprecated (`historical-backtest-v1-invalid.json` note).
- First production network backfill should proceed only after this validated offline rehab; it was **not** executed here.
