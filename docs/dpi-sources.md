# FEA DPI sources and provenance

## Presidential baselines (structural inputs)

| Input | Path | Role |
| --- | --- | --- |
| 2024 presidential by district (2026 lines) | `data/baselines/pres-2024-districts.json` | 435 current-boundary district rows; geography verified |
| 2020 presidential by district (compatible subset) | `data/baselines/pres-2020-districts.json` | 262 districts with matching `geometryId` |
| 2016 presidential by district | `data/baselines/pres-2016-districts.json` | Limited comparable coverage (mostly at-large) |
| 2024 / 2020 / 2016 presidential by state | `data/baselines/pres-20XX-states.json` | 50 states + DC |

Embedded source labels and SHA-256 digests (where present) are copied into `data/dpi/index-v2.json` → `sources` and into each national comparator object. File-level SHA-256 of the repository JSON is also recorded at build time.

Primary publisher references (as stored in baseline files):

- **2024 states:** Federal Election Commission official 2024 presidential general election results PDF.
- **2020 / 2016 states:** FEC Federal Elections workbooks / tables.
- **District presidential retabulations:** The Downballot published presidential results on 2026 district lines (see baseline `sourceUrl`).

## Geography

| Input | Path | Role |
| --- | --- | --- |
| District geography ledger | `data/results/district-geography.json` | Canonical geometry IDs, hashes, 2026 verification |
| Map asset manifest | `data/results/map-assets.json` | Browser display geometry (states + House) |
| Boundary documentation | `docs/election-day-boundaries-and-sources.md` | Redistricting / Census file notes |

## Living evidence and national climate

| Input | Path | Role |
| --- | --- | --- |
| 2026 House popular vote by state | Aggregated from `data/live-results.json` House races | Primary statewide living signal (Atlas PV aggregation) |
| 2026 House district results | Same live-results House races | District living signal when votes are in |
| FEA generic ballot average | `data/polling/generic-ballot.json` | National climate margin for hierarchical living blend |
| Kalshi race markets | `data/results/` Kalshi JSON via `scripts/results/kalshi-race-markets.mjs` | Local implied margins when mapped |
| Race polling reference | existing poll ingest / comparisons | Local implied margins when available |

Party favorability / party-approval aggregates are **not** used: VoteHub and Pollfinity do not expose multi-pollster Dem/GOP party favorability subjects.

## Evidence inventory (structural exclusions)

| Input | Path | Role |
| --- | --- | --- |
| 2024 House comparisons | `data/results/comparisons/house-2024-districts.json` | May inform living local evidence; not structural baselines |
| Senate / governor last | `data/results/comparisons/*` | Catalogued |
| Live 2026 race files | `data/live-results-races/*.json` | Catalogued as provisional; not certified structural evidence |

## Licenses and reuse

Reproduce only data FEA already stores with attribution. Do not scrape proprietary Partisan Voting Index tables. Retain baseline `sourceUrl` / `source` fields in published DPI artifacts.

## Coverage snapshot (as of methodology 1.0.0 build)

- **51** state/DC two-election structural scores
- **435** district 2024-capable structural scores (262 two-election; 173 2024-only as of methodology 1.1.0)
- **262** district two-election scores (matching geometry)  
- **173** district 2024-only scores (no verified current-map 2020)  

Exact counts are always taken from the current `data/dpi/manifest.json` / audit artifact after `npm run build:dpi`.
