# FEA Dynamic Partisan Index (DPI) methodology

**Product:** FEA Dynamic Partisan Index  
**Methodology version:** 2.0.0  
**Schema:** `fea-dpi-v2`  
**Structural status:** published  
**Dynamic status:** published hierarchical living blend

## What DPI measures

DPI measures how Democratic or Republican a **state** or **congressional district** is on the presidential **two-party vote**, as an **absolute margin** (not relative to the nation). The published living score can move between elections when place-specific polls/markets and the national climate revise the structural baseline. It is not a forecast, race rating, or candidate endorsement.

## Two-party share and margin

For jurisdiction \(j\) and election year \(y\):

\[
\text{local\_D\_two\_party\_share}(j,y) = 100 \times \frac{D(j,y)}{D(j,y)+R(j,y)}
\]

\[
M(j,y) = 100 \times \frac{D(j,y)-R(j,y)}{D(j,y)+R(j,y)}
\]

Third-party and write-in votes are excluded from the denominator. \(M = +10\) means Democrats led Republicans 55–45 on the two-party vote (**D by 10.0**). \(M = -10\) displays **R by 10.0**.

## Structural baselines

### Two-election (when both years are geographically compatible)

\[
\text{baseline\_2e}(j) = 0.75 \times M(j,2024) + 0.25 \times M(j,2020)
\]

These weights emphasize the recent election. They are a documented design choice and are **not** claimed to be empirically optimal. FEA’s formula is **not** affiliated with or endorsed by Cook Political Report.

### 2024-only (redrawn districts)

When a current-boundary 2024 presidential retabulation exists but no verified 2020 observation shares the same geometry identity:

\[
\text{baseline\_2024\_only}(j) = M(j,2024)
\]

**Label required:** “2024 only: no matching 2020 result on this district's current lines.”

A candidate substitute (75% district-2024 + 25% parent-state-2020) remains available as tier `2024-plus-state-2020` when a state-2020 margin is supplied.

## Display rules

- Internal representation is Democratic-positive signed margin.
- Presentation rounds to tenths.
- **EVEN** when the rounded value is 0.0 (absolute value &lt; 0.05 before/at tenths rounding).
- Labels use polling-bias language: **D by X.X** / **R by X.X** / **EVEN** (not Cook-style D+/R+ vs nation).
- No “Safe / Likely / Tossup” buckets in the structural product.

## Living hierarchical layer

The published index for each place is a living margin:

\[
\text{living} = (1 - w_L - w_N)\cdot\text{structural} + w_L\cdot M_{\text{local}} + w_N\cdot M_{\text{nat}}
\]

- **Statewide local signal:** 2026 House popular vote by state — sum every House race’s D and R votes in the state, then take the two-party margin (same aggregation as the Atlas House PV lens). Statewide Senate and governor two-party margins from the same live-results feed are included when present. Sourced from `data/live-results.json`.
- **District local signal:** that seat’s 2026 House two-party margin when votes are present; House specials/runoffs (e.g. LA); plus mapped polls and near-term Kalshi. Forward (2027/2028) Kalshi is a light nudge and is hard-capped at 25% of local evidence mass when harder local signals exist.
- Local weight \(w_L\) rises with recency and coverage, capped.
- National climate \(M_{\text{nat}}\) is FEA’s **generic congressional ballot** average (`/polling/generic-ballot`). Its weight is \(w_N = w_{N0}\times(1-w_L)\) so climate **only fills gaps** where local evidence is thin.
- Total non-structural weight is capped (≤ 0.35) so presidential elections remain the backbone.
- Each place carries an **evidence confidence** label (thick local / thin local / climate fill-in / presidential only) and optional **shift since prior** snapshot when the published living score moved.
- Artifacts persist both `structuralMargin` and `livingMargin`; the map/table display the living score. `asOf` prefers the live-results stamp when present.

### Party favorability (not shipped)

VoteHub and Pollfinity currently expose **no** multi-pollster Democratic/Republican party favorability or party-approval subjects suitable for an FEA aggregate. Single-firm trackers (YouGov, Gallup) are not treated as a multi-pollster FEA average. National climate for DPI v2 is therefore the **generic ballot**, not party approval.

## Geography policy

- House scores join on canonical IDs (`ST-##` / `ST-AL`) and verified `geometryId` values from `data/results/district-geography.json`.
- 2020 district observations enter the two-election index only when `geometryId` matches the current 2024/2026 boundary record.
- County votes are never area- or population-split into district fragments for DPI.

## National comparator (diagnostic only)

National two-party shares and relative leans (local share minus national) remain available as diagnostics. They are **not** the published structural or living score in v2.

## Reproducibility

`npm run build:dpi` regenerates `data/dpi/index-v2.json` (and evidence/audit companions). Numeric content is hashed (`contentHash`) after canonicalizing floats to 12 decimal places so last-ULP differences between Node/V8 releases do not change the hash; real changes still produce a new hash. Source provenance hashes normalize CRLF/LF line endings. Rebuilds with identical inputs and methodology yield the same hash; `builtAt` may differ. History snapshots are immutable and keyed by `contentHash`; the prior-movement loader skips dangling, corrupt, or non-v2 snapshots. National climate is read from `data/polling/generic-ballot.json` (`npm run build:generic-ballot`) and fails closed if that dataset is invalid.

## Related documents

- [dpi-sources.md](./dpi-sources.md)
- [dpi-implementation.md](./dpi-implementation.md)
