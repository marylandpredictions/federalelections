# State polling bias feature

Public route: `/features/polling-bias`, under **Features → State polling bias**.

## Source

[State-by-State Polling Biases spreadsheet](https://docs.google.com/spreadsheets/d/146VPIBuC_Q1ym5khQg2C6mVRPd31Nw5RtvS7rO-Qrhw/edit?usp=sharing).
December 12, 2026 research update imported from the user-provided XLSX workbook
via `scripts/import-polling-bias-xlsx.py`. SHA-256 of that workbook is stored in
`data/features/polling-bias.json`.

Workbook status may be provisional internally; public page copy presents FEA
averages confidently as polling-miss history (not election forecasts). Current
published snapshot: 50 states, 168 Senate contests, 1,154 poll observations
spanning 2008–2026.

## Display meaning

- Positive values mean the polling D−R margin exceeded the actual D−R margin:
  Democratic overstatement, shown blue. Negative values mean Republican
  overstatement, shown red.
- The single enlarged map shows FEA's average polling miss, saturated at ±7
  percentage points; near-zero averages stay grey. Hover and keyboard focus show
  state previews. Actual values and historical outliers remain in the tables
  without color clipping. National cycle charts also support year hover/focus.
- The published state average is FEA’s figure for historical polling miss, not
  an election-result forecast. Confidence labels, weights and coherence
  multipliers are reproduced without inventing a new formula. Layout uses
  `fea-538-feature.css` (classic 538 feature layout: headline → byline/filed-under
  meta → narrative sections; takeaway chart titles; light-gray #F0F0F0 wells;
  mono axis labels — separate from the polling-averages `polling-538.css` shell)
  with FEA map colors. National charts use fixed ±8 / 0–8 axes so the largest
  cycle does not own the scale.
- Public-facing labels use **D by 3.00** or **R by 3.00**, rather than signed
  numbers. In the polling-average/result columns that means a party lead; in
  the polling-miss column it means the party polls overstated. A worked example
  explains the distinction. The main history table has five columns; weights,
  caps and polling periods sit in an expandable calculation section.
- Oklahoma has no direct race evidence. Its regional estimate remains on the
  map with its very low confidence and lack of state evidence explained.
- Public source credit is **FEA calculations**, linked to the original sheet.
  Import provenance remains here and in the data, without a PDF-export banner.
- This is a published snapshot, not an automatic sheet sync. Update the JSON
  if a newer set of calculations is supplied; bump the data
  URL versions in `assets/polling-bias.js` after changing cached data.

## Geometry and verification

Geometry comes from the repository's `data/result-us-states.geojson`, projected
with Albers USA and Alaska/Hawaii insets. Exterior rings were normalized to D3's
clockwise spherical convention before projection to prevent world-complement
rectangles. The preprojected geometry loads once for the map; the browser
downloads no chart library. Small-state callouts and Hawaii have leader lines.

Automated tests cover source totals, split-column alignment, sign convention,
source precision/outliers, zero-evidence handling, map coverage/slab bounds,
label contrast, page IDs and the public Features navigation. Browser checks
covered 1366×768, 390×844, 768×1024 and 844×390 layouts, light/dark themes, actual
map selection, Oklahoma's empty-evidence state, dropdown navigation and Escape.
These are browser viewport checks, not physical-device certification.

The subsequent accessibility pass checked the enlarged single map and state
previews at 1920×1080 and the simplified tables at 390×844, including light/dark
colors, keyboard previews that survive focus-induced scrolling, Escape dismissal,
Oklahoma's missing-evidence explanation and the FEA calculations credit.
