# FEA DPI implementation notes

## Dependency map

```
data/baselines/pres-*-states.json ──┐
data/baselines/pres-*-districts.json─┼─► scripts/dpi/inputs.mjs
data/results/district-geography.json─┘         │
                                               ▼
                                    scripts/dpi/structural.mjs
                                               │
                     scripts/dpi/evidence.mjs ─┤
                     scripts/dpi/dynamic.mjs ──┤ (hierarchical living)
 data/polling/generic-ballot.json ─────────────┤
                                               ▼
                                    scripts/dpi/build-dpi.mjs
                                               │
                     ┌─────────────────────────┼─────────────────────────┐
                     ▼                         ▼                         ▼
            data/dpi/index-v2.json   data/dpi/evidence-v2.json   data/dpi/audit-v2.json
                     │
                     ▼
            /features/partisan-index  (+ assets/partisan-index.js/css)
                     │
                     └── state map: data/features/polling-bias-map.json
                         house map: data/maps/house-2026.svg
```

## Commands

```bash
npm run build:generic-ballot
npm run build:dpi
npm run audit:dpi
npm run test:dpi
```

## Module responsibilities

| Module | Responsibility |
| --- | --- |
| `scripts/dpi/structural.mjs` | Absolute two-party margin, 75/25 baselines, D by / R by labels |
| `scripts/dpi/geography.mjs` | Canonical IDs, FIPS, vote-row validation |
| `scripts/dpi/inputs.mjs` | Load/validate baselines; geometry alignment |
| `scripts/dpi/evidence.mjs` | Living evidence: 2026 House PV by state, Senate/governor, specials/runoffs, polls/Kalshi |
| `scripts/dpi/dynamic.mjs` | Hierarchical living blend; forward-Kalshi share cap; evidence confidence |
| `scripts/dpi/build-dpi.mjs` | Deterministic artifact writer (`fea-dpi-v2`) |
| `scripts/dpi/audit-dpi.mjs` | Coverage / check reporter |
| `scripts/polling/build-generic-ballot.mjs` | National climate average for DPI + `/polling/generic-ballot` |

## Routing

Static HTML at `features/partisan-index.html` resolves as `/features/partisan-index` via the existing extensionless rewrite in `server.mjs`. No privileged API is required; the page fetches `/data/dpi/index-v2.json`.

Note: `docs/` is not publicly served by `server.mjs`. Public methodology is mirrored at `/features/partisan-index-methodology`.

## What was deliberately not changed

- Forecast priors, v3/v4 model outputs, and `prior-anchors` are untouched.
- Live results files may be dirty in a working tree; DPI does not rewrite them.
- Party favorability aggregates are not published (no multi-pollster feed).
- The July staging baseline ledger is not used as DPI source of truth.

## Future research (not promised as automatic)

1. Prefer verified 2020 presidential retabulations on current lines wherever a publisher releases them (replaces state-2020 prior).  
2. Add multi-pollster party favorability if VoteHub/Pollfinity (or an equivalent) expose it.  
3. Immutable snapshots land in `data/dpi/history/` on each content-hash change; existing snapshot files and ledger entries are never overwritten, a corrupt ledger is backed up and rebuilt from snapshot directories, and movement falls back to the newest usable v2 snapshot. Integration tests write to an isolated temporary directory.
4. Leave-year-out calibration of living weights before raising the non-structural cap.
