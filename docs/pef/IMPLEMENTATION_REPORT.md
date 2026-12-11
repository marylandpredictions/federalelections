# PEF End-to-End Research Validation — Implementation Report

Date: 2026-12-10 (America/New_York)  
NLP rules: `pef-nlp-rules-v7`  
Model: `pef-hazard-v2.0` (unchanged)  
Media Cloud: disabled  

This report prioritizes demonstrated retrieval → extraction → verification outcomes over infrastructure breadth.

---

## 1. Exact causes of the latest production retrieval failures

Production run `48700268707` (~78s wall; **2.5s research**) failed to retrieve new articles for these concrete reasons:

1. **Poisoned feed checkpoints committed from local probing**  
   Local Cursor probes wrote `seenUrls` / ETags / content hashes for NPR, PBS, Hill, Politico, ABC, CBS, then those checkpoints were pushed. Actions runners therefore saw feeds as already consumed. Whitmer and Politico URLs were already in `seenUrls` (e.g. ABC `…138808198`, Politico `…01202405`) **without ever being NLP-processed**.

2. **Seen-URL advancement before durable processing**  
   `rss_fetch` previously appended all feed links to `seenUrls` immediately on fetch. An interruption after discovery but before processing permanently skipped articles. (Fixed: pending queue first; `processedUrls` advance only after processing.)

3. **Daily live tasks marked complete with 0 articles**  
   Same-day task IDs stayed `complete`, so subsequent Actions runs had no eligible RSS/official work. Remaining queue was almost entirely GDELT → cooldown → stop. (Fixed: live refresh intervals.)

4. **Misleading stop reason**  
   Status said sources were rate-limited/disabled when the truthful condition was: live checks done/empty + archive providers unavailable. (Fixed: `live_monitoring_complete_archive_sources_unavailable`.)

5. **Family-level cooldowns**  
   Official 403s could cool the entire `official` family. (Fixed: per-publisher `pub:{id}` cooldowns.)

6. **Registry merge bug**  
   Catalog `enabledDefault: false` for White House / Ballotpedia was overwritten by persisted `enabled: true`, so WH RSS kept returning 404. (Fixed: catalog defaults win unless `operatorOverride`.)

7. **Verification only re-read unchanged excerpts**  
   50 claims examined, 0 verified — no additional evidence retrieval and decline/"not" handling treated declines as negated.

**Not the primary cause:** wholesale publisher inaccessibility. Several feeds remain reachable; production mainly re-checked already-checkpointed state.

---

## 2. ABC News and Politico headlines

| Headline | URL | Accessible? | 2028 relevance | Attributable? | Verification outcome |
| --- | --- | --- | --- | --- | --- |
| Whitmer shuts the door on presidential bid… | [ABC/AP](https://abcnews.com/US/wireStory/gretchen-whitmer-shuts-door-presidential-bid-explains-started-138808197) | Yes | Yes | Yes — “I am not running for president in 2028.” | **Verified `decision_not_to_run`** |
| Democratic advisers to 2028 hopefuls meet Labour… | [Politico](https://www.politico.com/news/2026/12/10/democrats-labour-presidential-2028-01202405) | Yes | Contextual | Meeting reported; not a candidate launch | **Not verified as campaign announcement** (provisional/low relevance) |

Headline accuracy: Whitmer headline matches an explicit first-person decline. Politico headline accurately describes adviser meetings, not formal candidacies.

---

## 3. Real-world validation examples collected

5 curated cases in `data/pef/research/validation/real-world-cases.json` (positive + negative). Broader 10–20 sample limited by time; these are the high-value anchors.

---

## 4–8. Screening, NLP, evidence retrieval (measured)

**Bounded live research after fixes (local, Media Cloud off, GDELT disabled):**

- HTTP requests: 3 (1× 304 not-modified counted as success)
- New articles discovered: 12  
- Articles retrieved/processed: 19  
- Irrelevant rejected: 9  
- Events extracted: 6  
- Verification: examined 50, **promoted 1**, rejected 0 in that pass  
- Disabled sources correctly skipped (Ballotpedia) without family cooldown

**NLP on real/held-out style examples (unit suite):**

| Check | Result |
| --- | --- |
| Van Hollen “candidacy to challenge Schumer” → presidential announcement | **Rejected** (no false formal announcement) |
| Primary poll → primary date | **Rejected** |
| Whitmer first-person decline | **Extracted + verified** |
| Politico advisers meeting → forced campaign verification | **Not verified** |

Full precision/recall table on a large labeled corpus was not completed this pass; synthetic+real regression coverage is reported via tests (25 e2e/source tests OK in focused suite; 37 with optimization suite).

---

## 9–11. Verified developments

**Genuinely verified contemporary development: Whitmer 2028 decline (integrity-merged).**

Canonical store after integrity cleanup (353 JSONL records): **1 public verified** production claim, **269 rejected** (includes 2 superseded Whitmer duplicates), **63 provisional**, **20 speculative**.

| Claim | Candidate | Path |
| --- | --- | --- |
| “I am not running for president in 2028,” said Whitmer. | Gretchen Whitmer (`evt_8ee29f4a8b460a68`) | Autonomous RSS discovery kept; diagnostic harness rows superseded |

**Autonomous vs diagnostic (honest split):**

- **Diagnostic harness** (`pef process-article`) produced two decline rows (one with the attributable quote, one headline-only). These remain in the archive as `rejected` / `supersededBy` the production claim and are excluded from public verified feeds and feature stacking.  
- **Autonomous path:** RSS ingestion independently recovered the same ABC/AP URL; that row is the kept production claim (`productionDiscovery=true`, `diagnosticHarness=false`).  
- Politico advisers article: retained as non-launch evidence (not verified as announcement).

False exploratory HotAir row briefly verified then **force-corrected to rejected** after tightening exploratory rules.

**Integrity controls added:** conflict-marker scan, PEF JSON/JSONL validation, `verification_status`↔`verification_bucket` alignment, claim-fingerprint feature dedupe, claim-gated `classify_extraction` (high-confidence NLP alone cannot auto-verify declines/interest/staff/etc.), `pef prepublish-check` in the forecast workflow.

---

## 12–15. Cooldowns, registry, checkpoints, live monitoring

| Fix | Status |
| --- | --- |
| Per-publisher cooldowns (`pub:{id}`) | Implemented + tested |
| Catalog disable wins over stale enabled | Implemented + tested |
| Pending metadata before processed/seen advance | Implemented + tested |
| Live task refresh intervals (RSS 3h / official 6h) | Implemented + tested |
| 304 = successful unchanged | Implemented + tested |

---

## 16. Historical research alternatives

Still blocked at scale: Media Cloud off; GDELT optional/cooldown; RSS recent-only.  
Bounded note: FEA local announcement/polling corpora remain the durable historical baseline. No new untested archive adapters added. **Do not claim Nov 2024→present backfill is progressing via RSS.**

---

## 17. Regression tests

`tests/pef/test_e2e_validation.py` + existing suites:

- 304 handling, registry migration, publisher isolation, live refresh, checkpoint safety  
- Senate≠presidential, poll≠primary date, Whitmer verifies, Media Cloud off, verified sticky  

Full `tests/pef` suite after integrity cleanup: **85 OK**. Offline forecast regenerated with Whitmer `decline_signal=0.8` (`pNext` ≈ 0.014 vs baseline ≈ 0.051).

---

## 18. Remaining production blockers

1. GitHub Actions will only benefit after these code+data fixes are deployed (especially pending recovery + live refresh + prepublish-check).  
2. Some official hosts return 403 to automation (RNC, some SOS/gov pages) — respected, not bypassed.  
3. Historical backfill still lacks a reliable free archive index.  
4. Public probabilities remain limited-coverage / experimental until broader verified contemporary evidence accumulates.

---

## Trace — Whitmer verified decline

1. **Discovery:** ABC Politics RSS item URL present in feed (and recovered from legacy `seenUrls` into `feed-pending`).  
2. **Retrieval:** Article text fetched (diagnostic and/or research article_text).  
3. **Screening:** Presidential-bid headline retained.  
4. **Extraction (v7):** `decision_not_to_run` / `decline-v1`; negation flag cleared for declines.  
5. **Verification:** First-person “I am not running for president in 2028” → verified.  
6. **Persistence:** Canonical JSONL + `verified-developments.json`.  
7. **Timeline/features:** Candidate timeline rebuild from store (verified-only production features).

---

## Operator notes

1. Keep Media Cloud disabled.  
2. Prefer interpreting `live_monitoring_complete_archive_sources_unavailable` as a healthy live pass when RSS/official succeed with no new items.  
3. Run `python -m pef recover-feed-pending` after upgrading if old checkpoints still lack `processedUrls`.  
4. Do not treat diagnostic `process-article` success alone as autonomous production readiness — both paths are documented above.
