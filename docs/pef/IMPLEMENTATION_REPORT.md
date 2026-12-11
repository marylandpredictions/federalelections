# PEF Research Optimization — Implementation Report

Date: 2026-12-10 (America/New_York)  
Model version: `pef-hazard-v2.0`  
NLP rules: `pef-nlp-rules-v6`  
Quota ledger: `pef-quota-ledger-v1`  
Prior research checkpoint: `186f00cd` · Forecast update: `d58992ac`

This report covers the post–first-network-run optimization. Claims below are from **offline local execution and tests**. Distinguishes implemented code from independently demonstrated network production behavior.

---

## Final checklist answers (brief §51)

### 1. Why Media Cloud account-level usage may differ from the internal counter

**Likely causes (investigation without live diagnostic requests):**

- Each `SearchApi.story_list()` **page** is one provider hit; pagination multiplies quota.
- Failed requests and client/network retries can consume quota while older PEF code only recorded **successful** pages after completion (`mediacloud-budget.json` showed `used: 4` while `source-quotas` recorded **11** MC successes across mechanisms).
- Prior executions and non-PEF tools sharing the same API key are invisible to local counters.
- Response caching avoids repeats only when the local cache key hits; cache misses still bill.
- Provider dashboard weekly windows may not match PEF’s Monday-keyed local week exactly.

**Conclusion:** one application `story_list()` call ≠ reliably one dashboard unit without HTTP-layer observation. Local accounting is now **conservative and marked uncertain**.

### 2. Whether underlying HTTP requests are now accounted for

**Partially.** Unified `quota_ledger` reserves **before** each Media Cloud page attempt and commits attempted/succeeded/failed/cached/retried counters. The Python client’s internal HTTP is not instrumented packet-by-packet (no live probing). Accounting assumes **≥1 unit per page attempt**, including failures.

### 3. Whether per-run and weekly limits are genuinely enforced

**Yes, locally.** Defaults after reenable: **50/week**, **5/run**, **1 page** per ordinary query. `reserve()` blocks when either cap is exhausted. Cumulative across the whole execution (`runAttempted`), not per-call resets. Env overrides: `PEF_MEDIACLOUD_WEEKLY_BUDGET`, `PEF_MEDIACLOUD_PER_RUN_BUDGET`. Regression: `test_quota_ledger_cumulative_per_run`.

### 4. Whether Media Cloud is disabled by default pending review

**Yes.** `PEF_MEDIACLOUD_ENABLED` unset/false → ingestion skipped; forecast and other sources continue. Workflow does **not** set the enable flag. Reenable: `PEF_MEDIACLOUD_ENABLED=1`.

### 5. Which alternative data sources were implemented

| Source | Status |
| --- | --- |
| GDELT | Existing; remains primary live search |
| OpenFEC | Existing |
| Public politics RSS (FEC, White House, Ballotpedia) | Implemented in `ingest/free_sources.py` (metadata harvest) |
| Official page bookmarks (DNC, RNC, FEC, Green Papers) | Catalogued for verification/calendar; not auto-scraped past robots/terms |
| FEA polling reuse | Inspected; avoid duplicate downloads — reuse when present |

Media Cloud is **supplementary** and paused.

### 6. How interrupted search and article processing now resume

Durable **search manifests** (`data/pef/research/manifests/`) store query, window, article URLs/titles/dates, pagination token, and per-article terminal status. Resume loads the manifest and processes pending articles **without repeating the provider search**.

### 7. Whether historical search windows remain stable

**Yes.** `stable_month_windows()` anchors to calendar month starts (default 3-month partitions). Task ids stay stable as `as_of` advances; only new trailing months append.

### 8. How cumulative political events are preserved

Canonical JSONL store: `data/pef/events/canonical-events.jsonl` via `events/store.py`. `upsert_events` merges by stable `event_id`. Public `verified-developments.json` is rebuilt from the store (verified bucket only). Candidate timelines are **derived views**.

### 9. How previously committed article bodies are being addressed

- Ran `python -m pef redact-articles`: **1003** scanned, **807** redacted to ≤480-char excerpts + content hash, **196** already safe.
- Future `save_article()` redacts full text by default (`allow_full_text=False`).
- **No git history rewrite / force-push.** Cleanup is forward-looking file edits; prior commits may still contain full text until a deliberate authorized history cleanup.

### 10. How many existing extracted events were reprocessed

Vance timeline reprocess with NLP v6: examined legacy events → **kept 2**, **rejected 171**, **unresolved 1**. Canonical bootstrap currently holds **345** records (merge of prior developments + timelines).

### 11. How many false positives were rejected

**171** quarantined on Vance reprocess (v6). Additional NLP guards reject court/admin “decisions,” primary polling-as-date, and congressional/policy endorsements (regression-tested).

### 12. How many developments were genuinely verified

**0.** Empty verified feed is intentional and valid. No manufactured verifications.

### 13. Whether the public verified-events fallback was removed

**Yes.** `buildPefEventsBundle()` returns verified-only; empty file → empty state. No timeline substitution.

### 14. Whether candidate timelines correctly reflect new evidence

Timelines are rebuilt from the canonical store; **stale `reprocessedAt` feature override removed**. Features recompute from verified events only.

### 15. What political calendar integrations are operational

- FEC election-dates ingest (best-effort)
- Stub production calendar reduced to **confirmed election day only** (placeholder FEC “example” deadline removed)
- Public API filters historical training + past + placeholder rows
- Upcoming primary/debate dates: **none confirmed** (honest empty state)

### 16. Whether forecast timezone handling was corrected

**Yes.** Default `asOf` uses `America/New_York` via `public_as_of_date()`. Forecast also emits `asOfTimezone`, `generatedAt` (UTC), `publishedAtLocal`.

### 17. What the historical weekday distribution shows

From 128 verified announcements (`data/pef/performance/weekday-effects.json`):

| Weekday | Count | Share |
| --- | ---: | ---: |
| Monday | 29 | 22.7% |
| Tuesday | 21 | 16.4% |
| Wednesday | 17 | 13.3% |
| Thursday | 29 | 22.7% |
| Friday | 10 | 7.8% |
| Saturday | 9 | 7.0% |
| Sunday | 13 | 10.2% |

Weekend share ≈ **17.2%**. χ² vs uniform ≈ 23.0 → worth experimental evaluation; **not** applied in production.

### 18. Whether weekday adjustments improve out-of-sample performance

**Not yet evaluated in a production challenger bake-off.** Recommendation: `evaluate_as_experimental_challenger`. `weekdayEffectsInProduction: false`.

### 19. Which statistical coefficients remain unfitted

- Feature logistic coefficients: **unfitted** (fixed priors)
- Office-class participation priors: **not genuinely fitted** (announcer-heavy pools; heavily shrunk defaults)
- Weekday multipliers: **not in production**

Fitted: historical timing baseline; next-announcement gaps.

### 20. What forecasting configuration is currently selected

Unified cross-party discrete-time hazard (`pef-hazard-v2.0`) with mixture-cure participation weights. Latest offline status: **`historical_baseline_with_priors`** / public label **“Preliminary forecast”** (seed features no longer trigger `model_forecast`).

### 21. Which public-facing design improvements were implemented

Compact FiveThirtyEight-inspired editorial layout (not a copy): sections A–I, compact typography, synced chart timeframes (3mo/6mo/1y/full), weekly interval labels, candidate axis/residual fixes, verified-only news empty state, ops behind expandable “Data and research status,” plain-language maturity labels.

### 22. Which desktop and mobile screenshots were inspected

Inspected local Node server (`http://127.0.0.1:8000/presidential-entry-forecast`) with real PEF JSON:

- Desktop dark theme: preliminary badge, plain-language 50% headline, At a glance, weekly chart with `Dec. 14–20` style intervals, candidate odds axis, verified-empty and calendar-empty states.
- Mobile emulation (390×844): same hierarchy loads; chart/timeframe controls remain usable.

Production CDN visual sign-off still pending after deploy.

### 23. Actual regression test results

Offline suite (research optimization + prior PEF suites): **pass** after updating two tests for MC-off defaults and public text redaction. Frontend PEF tests: **5/5 pass**.

### 24. Whether the system can successfully forecast with Media Cloud disabled

**Yes (demonstrated offline).** `python -m pef forecast --as-of 2026-12-10` with MC disabled produced a publishable forecast (`historical_baseline_with_priors`).

### 25. Remaining production-readiness limitations

- Media Cloud quota vs dashboard still **uncertain** until a careful reenable + reconciliation
- **0** verified contemporary developments
- Feature coefficients / true participation priors unfitted
- Weekday effects experimental only
- Prospective pools still announcer-heavy
- Full-text may remain in **older git commits** (no history rewrite)
- Official calendar coverage for 2028 primaries/debates still empty
- UI visual QA on production CDN pending
- Do **not** launch unrestricted Media Cloud backfill

---

## Priority completion summary

| Priority | Focus | Status |
| --- | --- | --- |
| P1 | Pause MC + quota ledger + budgets | Done |
| P2 | Manifests, stable windows, event store, redact full text | Done |
| P3 | NLP v6 FPs, verification buckets, verified API | Done (0 verified) |
| P4 | Free RSS / official source catalog | Done (partial harvest) |
| P5 | Timezone, weekday study, maturity labels | Done |
| P6 | Editorial UI redesign | Done (code + unit tests) |
| P7 | Regression tests + this report | Done |

---

## Operator notes before next network run

1. Leave `PEF_MEDIACLOUD_ENABLED` unset until quota reconciliation.
2. If reenabling: start at 50/week, 5/run, 1 page; watch provider dashboard vs `data/pef/research/quota-ledger.json`.
3. Prefer GDELT + RSS + official pages for live monitoring.
4. Expect empty verified developments until evidence clears verification gates.
5. Public label should remain **Preliminary forecast** until verified dynamics and fitted coefficients exist.

---

## Appendix — prior rehabilitation findings

See git history of this file and `docs/pef/PRODUCTION_RUN_RECOVERY.md` for the election-date backtest bug (invalid 504-day MAE), corrected LOCO/chronological errors (~106 / ~42 days), Vance recovery, and first Actions run notes.
