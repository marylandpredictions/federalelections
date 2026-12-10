# PEF Statistical Audit — Implementation Report

Date: 2026-12-10  
Scope: audit of the existing Presidential Entry Forecast, Priority 1–6 improvements, and remaining gaps.

This report uses **actual persisted artifacts** under `data/pef/`. It does not invent events, live grades, or deployment success.

---

## 1. Was the original forecasting model genuinely statistically fitted?

**Partially.**

- **Fitted:** timing baseline mean/std from 128 verified historical announcements with empirical-Bayes shrinkage toward the Smart Politics published mean of 523 days (`scripts/pef/pef/model/hazard.py` → `fit_baseline`).
- **Not fitted:** office-class participation priors and all feature logistic / urgency coefficients (hardcoded).
- Forecast `methodologyFlags` now publish this distinction.

## 2. Was the original historical backfill actually completed?

**No.** All 16 candidate timelines exist, but each has `eventCount: 0` and failed with `PEF_OFFLINE=1; skipped OpenFEC/GDELT` (or equivalent offline/network skip). Coverage note in `data/pef/backfill/status.json`: **Network research incomplete**.

GDELT, OpenFEC, and Media Cloud integrations are real code paths, not stubs. They have not successfully populated events in the committed artifacts.

## 3. What explains the unusually smooth daily probability distribution?

The historical timing kernel uses std ≈ **161 days**. Early in the cycle, daily next-announcement density changes slowly (mode ≈ 0.37% on 2027-01-22 in the current snapshot). Candidate features are largely zero/seed-like, so redistribution barely reshapes the calendar curve. Smoothness is expected under the current evidence; it was not artificially flattened for display.

## 4. What explains the remaining candidate probability not displayed in the original table?

From `forecasts/latest.json` probability accounting:

| Category | Mass |
| --- | --- |
| Top 12 displayed named candidates | ≈ 70.6% |
| Other tracked candidates (4) | ≈ 11.9% |
| Emerging / unknown | ≈ 2.0% |
| No announcement in horizon | ≈ 15.5% |
| **Sum** | **100%** |

The UI previously showed only the top 12 `pNext` values (~70.6%) without residual categories.

## 5. Was the original headline confusing the median with the mode?

**Yes (copy only).** Backend already stored both:

- `medianDate` = 2027-05-06 (first date with cumulative ≥ 50%)
- `mostProbableDate` = 2027-01-22
- `mostProbableWeek` = 2027-01-18

The page said “most likely around May 6,” which describes the mode, not the median. Headline copy now uses the 50%-by formulation when the unconditional median is defined, and includes the year.

## 6. How many candidates are now tracked?

**16** seeded/pool candidates, plus **1** emerging/unknown residual row in the forecast (17 probability rows). No automatic promotion from news discovery yet; `discovery-review-queue.json` is reserved for manual review.

## 7. How much historical research has actually been completed?

- Historical corpus: **128** cited announcement rows (~57% of unpublished Smart Politics 223).
- Current-cycle timelines: **16/16** files present.
- Verified political developments stored: **0**.
- Article-like records stored: **0**.

## 8. How many genuine verified political developments are stored?

**0** in `data/pef/events/verified-developments.json` and all timelines.

## 9. Which NLP event categories are functioning?

Rule categories with fixture coverage under `pef-nlp-rules-v3`:

- formal_presidential_announcement
- unverified_speculation (negation/speculation guards)
- endorsement
- historical_campaign_reference
- decision_not_to_run
- expression_of_interest
- exploratory_committee
- fec_registration
- campaign_staff_hire (**staff-v2** requires presidential context; gov reelection alone is rejected)
- decision_deadline

spaCy NER assist is wired for PERSON alias enrichment when the model is installed; current local eval reported `spacyAvailable: false`. Fixture F1 remains high on a small labeled set and is **not** a production accuracy claim.

## 10. Which scheduled production processes have been verified?

| Process | Verified how |
| --- | --- |
| GitHub Actions workflow definition | Present: daily cron + `workflow_dispatch` in `.github/workflows/pef-forecast.yml` |
| Soft-fail around non-forecast steps | Implemented in workflow |
| Attempted vs successful timestamps | Written into `data/pef/status.json` on forecast |
| Render PEF compute | **Not used** — Render serves Node + committed JSON only |
| Successful Actions network backfill in production | **Not verified in this pass** (local artifacts still offline/empty; `gh` not authenticated here to dispatch) |

## 11. What are the actual historical backtesting results?

From `data/pef/performance/historical-backtest.json` after the revised evaluator (~90 days before actual next announcement):

- Cycles evaluated: **12**
- Candidates in subset: **128**
- Median absolute date error: **504 days** (poor absolute timing on this partial setup)
- Dynamic 30-day Brier: **0.5391**
- Timing-baseline 30-day Brier: **0.5395**
- Dynamic outperforms baseline on that narrow metric: **yes (tiny margin)**

This is not evidence of strong predictive skill. Prospective live scores remain unpublished (`collecting`).

## 12. Does the dynamic model outperform the historical baseline?

On the revised partial backtest Brier metric above: **barely yes**. Sensitivity analysis (`performance/sensitivity.json`) shows feature bumps move a target candidate’s `pNext` in the expected directions (e.g. decline down, staff up), but aggregate H30 movement is small when only one candidate is perturbed.

Champion–challenger assessment previously retained `pef-hazard-v1.1`; no promotion was made in this pass.

## 13. What has changed in the statistical methodology?

- Explicit unconditional vs conditional prediction intervals
- Probability accounting object (displayed / other / emerging / no-announce)
- `pWithin60` / `pWithin90`, `expectedAnnouncementDate`, `deltaPNext` from prior snapshot
- Status notes + `methodologyFlags`
- Consistency test suite (`tests/pef/test_forecast_consistency.py`)
- Backtest now compares dynamic vs baseline at a realistic pre-announcement as-of
- Sensitivity command added
- No hand-tuned candidate odds

## 14. What new public transparency features have been implemented?

- Correct median/mode headline language and year
- Exhaustive residual odds text + absolute probability bars with shared axis
- Weekly default chart, dynamic Y scale, median/mode markers
- Expandable horizons + interval explanation
- Candidate profile pages + `/api/pef/candidate/:id`
- Developments section + `/api/pef/events` (empty until backfill succeeds)
- Forecast evolution via ledger detail history
- Historical backtest + live performance progress + ops panel
- Expanded methodology HTML/MD

## 15. Which functions still require manual intervention?

- Confirming GitHub secrets (`MEDIACLOUD_API_KEY`, optional `OPENFEC_API_KEY`) and running a successful Actions backfill
- Promoting names from `discovery-review-queue.json`
- Expanding the historical announcement corpus beyond 128 cited rows
- Any judgment calls on announcement verification

## 16. What are the expected recurring operating costs?

- **AI APIs: $0**
- GitHub Actions: free-tier minutes for one daily Python job
- Render: existing FEA web service only
- Media Cloud: free-tier usage within PEF’s soft weekly budget (500 calls/week cap in config)

No new paid infrastructure was added.

## 17. Which features remain incomplete or experimental?

- Network historical backfill with real events (critical gap)
- Auto candidate discovery / promotion
- spaCy-dependent matching in environments without the model
- Informative absolute date backtesting skill (error still huge)
- Live performance publication (blocked on real 2028 announcements + thresholds)
- Prediction-interval overlays on the chart are textual/markers only (full band fill not drawn)
- Forecast evolution charts beyond snapshot table

## 18. What additional work is required before fully production-ready?

1. Successful non-offline Actions backfill that stores real events and updates features.
2. Re-forecast after that backfill; confirm UI developments populate.
3. Broader historical corpus or clearer uncertainty when cycles are thin.
4. Stronger validation until dynamic model shows material skill vs baseline (or simplify).
5. Continued accumulation of append-only live forecasts until publication thresholds are met.

Until (1) happens, the public product remains a **historically timed baseline with office/seed priors**, not a fully evidence-driven dynamic research system.

---

## Files touched (high level)

- Model: `scripts/pef/pef/model/hazard.py`, `scripts/pef/pef/cli.py`, `scripts/pef/pef/backfill/initialize.py`, `scripts/pef/pef/nlp/pipeline.py`
- APIs: `scripts/pef/read-public.mjs`, `server.mjs`
- UI: `features/presidential-entry-forecast*.html`, `assets/pef.js`, `assets/pef.css`
- Autonomy: `.github/workflows/pef-forecast.yml`
- Tests: `tests/pef/test_forecast_consistency.py`, `tests/pef/pef-public.test.mjs`
- Docs: `docs/pef/methodology.md`, this report
