# Presidential Entry Forecast (PEF) methodology

Public page: `/presidential-entry-forecast` · methodology HTML: `/presidential-entry-forecast/methodology`

## Objective

Estimate **when the next qualifying 2028 U.S. presidential campaign announcement** will occur, using a reproducible statistical survival/hazard model fed by verified historical timing and locally extracted political developments.

PEF does **not** produce LLM-generated odds, hand-tuned subjective probabilities presented as fitted coefficients, or AI API calls.

## Non-negotiables

- Recurring AI API spend: **$0**
- Local Python NLP only (spaCy optional; regex/rules always available)
- Append-only forecast ledger before outcomes are known
- Separate historical backtests from prospective live scores
- Missing data → wider uncertainty / priors — never silent zeros or fabricated events
- Incorrect forecasts remain visible

## Qualifying announcement

A qualifying announcement requires:

1. Explicit public declaration of a 2028 presidential campaign
2. Verifiable candidate/campaign statement or credible reporting of that declaration
3. Eligibility under predetermined criteria (elected office, prior major candidacy, national polling inclusion, national organization, cabinet/VP/president, etc.)

FEC registration or exploratory committees alone do **not** resolve the next-announcement forecast.

See `scripts/pef/pef/definitions.py` (versioned). Methodological changes require a new version id — do not rewrite history to improve reported accuracy.

## Probability definitions

| Quantity | Meaning |
| --- | --- |
| P(on date) | Next qualifying announcement occurs **on** that date |
| P(by date) | Next qualifying announcement occurs **on or before** that date |
| Median date | First date where unconditional P(by date) reaches 50% |
| Most probable date | Argmax of P(on date); not the same as the median |
| P(next) | This candidate produces the **next** qualifying announcement (unconditional) |
| P(eventually runs) | Candidate eventually mounts a qualifying 2028 candidacy |
| P(within H days) | Next announcement occurs within horizon H |
| P(no announcement in horizon) | Residual survival mass with no next announcement in the modeled window |

If cumulative mass within the modeled horizon is below 50%, median and some **unconditional** intervals are **undefined** rather than forced. Conditional-on-announcement intervals are labeled separately.

Candidate `pNext` values plus emerging/unknown mass sum to `pAnnouncementInHorizon`. Adding `pNoAnnouncementInHorizon` yields 1.

## Statistical model

1. **Historical baseline (fitted)** — announcement timing as days-before-election, fitted on the verified PEF subset with shrinkage toward Smart Politics published mean (~523 days).
2. **Participation (cure) component (fixed priors)** — office-class priors adjusted by evidence features (interest, staff, exploratory, decline, polling, coverage). Coefficients are not MLE-fitted.
3. **Discrete-time hazards** — cycle-level timing hazard redistributed across candidates by participation × urgency shares; next-announcement density \(P(T=t)=S(t-1)H(t)\).
4. **Monte Carlo** — candidate-of-next identity; calendar distributions prefer the analytical density.

Model version: see `scripts/pef/pef/__init__.py` (`MODEL_VERSION`).

Experimental / incomplete components are flagged in forecast `methodologyFlags` and the implementation report.

## NLP

Rule-driven pipeline: cleaning → relevance → candidate ID (string match + optional spaCy PERSON assist) → grammar/negation/speculation guards → presidential-context staff guard → date parse → event class → evidence fields → storage.

External LLM APIs are prohibited. Evaluation fixtures live in `data/pef/nlp/labeled-fixtures.json` and include synthetic plus real-style excerpts. Fixture scores are regression checks, not production accuracy claims.

## Historical data & 2028 backfill

- Partial source-cited announcement dataset: `data/pef/historical/announcements-verified.json` (128 rows; full Smart Politics corpus not redistributed)
- Default current-cycle backfill start: **2024-11-06**
- Sources: OpenFEC, segmented GDELT, optional Media Cloud (`MEDIACLOUD_API_KEY` GitHub secret)
- Resumable checkpoints under runtime `checkpoints/backfill.json`
- Empty timelines with `offline=true` or zero events mean research did **not** complete; that is not treated as inactivity
- Discovery review queue: `data/pef/candidates/discovery-review-queue.json` (no auto-promotion)

## Archival, resolution, performance

- Every published forecast + same-time baseline is appended to `data/pef/ledger/forecasts.jsonl`
- Fixed horizons resolve only when the window expires (negative) or a verified announcement falls inside (positive)
- Overlapping snapshots are not treated as independent evaluation units for publication thresholds
- Maturity stages: collecting → preliminary → established (`publication_thresholds` in config)
- Live aggregate stats stay withheld while `collecting`
- Historical backtests and live scores remain separate artifacts

## Autonomous schedule

GitHub Action **daily** at 12:20 UTC (`.github/workflows/pef-forecast.yml`): build-corpus → backfill → fit-baseline → forecast → resolve → nlp-eval → backtest → sensitivity → assess-challengers → commit `data/pef`.

Render serves committed JSON only. It does not run the Python PEF pipeline.

Status distinguishes `lastForecastAttemptedAt` from `lastForecastSuccessfulAt`.

## Repository layout

- `scripts/pef/pef/` — model, NLP, ingest, evaluate, CLI
- `data/pef/` — published artifacts
- `features/presidential-entry-forecast*.html` + `assets/pef.js` / `assets/pef.css` — public UI
- `docs/pef/` — methodology and implementation report

## Where to put `MEDIACLOUD_API_KEY`

1. Preferred: GitHub repo → **Settings → Secrets and variables → Actions** → `MEDIACLOUD_API_KEY`
2. Optional: `OPENFEC_API_KEY` for higher OpenFEC limits
3. Do **not** rely on Render env vars for PEF compute
