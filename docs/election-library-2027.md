# Election Library and 2027 Chicago mayoral page — progress

Branch: `feat/election-library` (uncommitted work).

## Routes

- `/elections` — Election Library. Search, year/type/geography filters, race search, and short result/margin previews with party colors.
- `/elections/2026/house`
- `/elections/2026/senate`
- `/elections/2026/governor`
- `/elections/2027/chicago-mayor` — pre-election results page using the same shell/cards as `/2026-results/{race}`.
- `/2026-results` and race URLs still work. Top-nav Results link points to `/elections` everywhere (56 links in 39 HTML files).

## Data

- `data/elections/registry.json` — six entries: `chicago-mayor-2027`, `us-house-2026` (435), `us-senate-2026` (35), `us-governor-2026` (36), `louisiana-5-runoff-2026` and `louisiana-6-runoff-2026` (seatCount 0, independent events, not House seats). Includes compact `preview` records for runoffs and Chicago.
- `data/elections/chicago-mayor-2027.json` — verified dates (Feb 23 / Apr 6, 2027), filing window, 14 filed candidates (6 challenged, 2 removed), polling (NORC/ChicagoSpeaks Nov 18–30, 2026), 2019/2023 certified history, 12 sources.
- `data/elections/chicago-mayor-2027-results.json` — scheduled-phase skeleton with null values for all 50 wards. Missing results never render as zero.
- `data/elections/candidate-portraits.json` — generated portrait index (absolute `/assets/...` paths).
- Reused Seattle-free Chicago geodata: `data/features/chicago-wards-2023.geojson`, `data/features/map-maker/cities/chicago-outline.geojson`.

## Scripts and assets

- `assets/elections/elections.css` — dark results-board tokens, Library preview/color styles, Chicago race-results card styles.
- `assets/elections/library.js` — filters, race index, cold-start previews, colored margin/result rows.
- `assets/elections/collection.js` — collection directory with colored winner-party edge and search/filter.
- `assets/elections/chicago-2027.js` — renders status, candidate field, polling, history, sources, interactive 50-ward map, ward table, and results state.
- `scripts/elections/update-navigation.mjs`, `build-portrait-index.mjs`, `fetch-chicago-portraits.mjs`.
- `assets/wiki.css` — Results nav icon matches `/elections` and `/2026-results`; cache query `20261219-nav2`.
- `assets/race-results.js` — race breadcrumb links to Election Library / 2026 collection.

## Latest correction pass (second pass)

- Chicago page rebuilt on the exact `results-board has-site-header race-page` shell: `race-page-head`, `.race-layout` with Results card, map card (toolbar + shell + legend), Ward results table, Analysis card. No explanatory hero/panels.
- Fixed analysis card overlap by using `focused-race-panel` (same id and rules as race pages) and removing `election-focus-panel` positioning; all four cards sit in the 12-column grid.
- Second visual match pass (compared against live `/2026-results/house-LA-5-runoff`): results card now uses `.projection-banner`, `.selected-race-table`, `.race-facts`, `.race-last-updated`, `.desk-advanced`; map toolbar uses `.map-lens-toggle` with Results/Margin/Shift and zoom controls; Analysis card uses `.focused-card-head`, `.desk-tabs` (Polling / Past elections / About), and the `.comparison-matrix` history layout; ward table header/rows use the same race-county-table styles; ward legend overlays the map so map card height matches the race page (607px vs 607px at 1440px).
- Third pass: fixed ward map winding (ArcGIS rings were clockwise, so d3 rendered each ward as the whole viewport); `fixWinding` reverses complement polygons before projection. Map now draws Chicago and its 50 wards, with each ward bbox local to its area. Ward names render as 1st Ward … 50th Ward in table, tooltip, and map aria labels. Candidate rows now match standard results rows (name, small line, neutral rail, empty vote track, — votes/share): small line reads “Nonpartisan · Filed candidate” or “Nonpartisan · Challenge pending”; bios removed from the results table and all 14 candidates show without an inner scroll. Analysis button reads “Compare years ›” and opens the Past elections tab.
- Fixed left-pushed 2026 directories: removed the conflicting `collection-page` class from `<body>` (CSS width/margin rule stays for main only).
- Library page trimmed to title, one line, filters, year rows. Each election row shows counts or runoff/winner margin with party color bars and a closest-race note. Race search rows show winner, party and margin with color edge.
- Cache queries bumped to `20261219-results3` for elections CSS/JS.

## Fourth pass

- Wards use the official City of Chicago proper designation `Ward 1` … `Ward 50` in the map tooltip, aria labels, search and ward table. Removed numeric map labels and the `city-outline` path (the stray outline around the map) and now fit the map to the ward geography alone.
- Candidate rows show only `Nonpartisan` under each name. All 14 candidates have unique rail/track colors from a 32-color categorical palette; the same palette map colors historical compare-year candidates, including shared colors for the same person across years (`Lori E. Lightfoot` aliases `Lori Lightfoot`).
- Chicago results JSON now carries the same NBC provider fields as normal race files (`provider`, `source`, `sourceUrl`, `providerPageUrl`, `providerRaceId`, `providerScope`, `providerCallVerified`, expected-vote/reporting fields, timestamps, `countyCount`, `counties`). `chicago-mayor-2027.json` documents the NBC plug-in in `resultsInfrastructure.nbc`. Setting `providerPageUrl`/`sourceUrl` in the results JSON makes the page show the linked source automatically; live totals can also be read from top-level provider fields.
- Results card uses the standard `Last Updated` / `Awaiting results` row and `More metrics` details. Removed the custom `More election details` block with filing/challenge/removed-candidate data.
- Analysis card now uses the standard race layout: `PAST & PRESENT` compare matrix with 2027, 2023 and 2019 columns (colored candidates), compare rail toggles, and standard `results` / `wards` tabs. Removed the custom polling/past elections/about tabs, rules, sources list and full-history details.
- Cache query bumped to `20261219-results7`.

## Fifth pass (template copy)

- `elections/2027/chicago-mayor.html` now uses the race-results template markup directly: `main.election-night-page.race-results.has-focused-race`, `results-provider-status`, `race-results-card`, `race-map-toolbar` + `election-map-shell` + `election-map` canvas, `race-county-section` with `race-county-head`/`race-county-search`/`race-county-count`/`race-county-table-wrap`/`race-county-pager`, and `election-focus-panel race-card race-analysis-card` with `focused-card-head`, `data-past-margin`, `night-race-update`, and `focus-resize-handle`. Removed the visible ward legend overlay.
- Removed Chicago CSS overrides for race cards, candidate tables and ward table headers. Chicago now inherits the normal race-page styles: `.selected-race-table` margin 10px 0 16px and padding 13px 6px 12px, normal table small text, normal `race-county-table` header/cell typography, and normal `#focused-race-content` block layout.
- `renderResults()` now renders the full standard results-card child order: `race-section-title`, `projection-banner`, `desk-result-status`, `selected-race-table`, `race-facts`, `race-last-updated`, `desk-advanced`.
- Compare years now shows the current 2027 column plus one historical runoff column at a time (default 2023, rail switches to 2019), matching the normal 2-column matrix geometry. `data-past-margin` toggles the comparison section.
- Analysis panel geometry now matches the race page: panel width 558, content width 524, matrix width 460, comparison cards 229×137. Fixed the inherited `max-width: calc(100% - 32px)` on `.election-focus-panel` for Chicago.
- Cache query bumped to `20261219-results9` for CSS (JS structure update shipped under results8).

## Sixth pass (review of 2026 race-results code path)

Reviewed `race-results.js`, `results-desk-board.js`, `desk-experience.js`, `results-ui.js`, `desk-styles.css`, `race-results.css` and `nbc-broadcast.css` and replaced the remaining Chicago-specific UI with the normal scheduled-race behavior:

- Header status now uses the normal `renderRaceHeader` markup: Live badge, ticking `Checking` clock, status pill `Awaiting results` (or counting/called when data exists), and reporting bar only when results exist. Sibling links now use the normal two-link pattern.
- Results card follows `resultsMarkup` without a projection banner unless there is a call. Scheduled candidates render in the standard table with no vote tracks (missing values stay `—`, never zero), standard facts rows (`Expected vote in`, `Precincts reporting`, `Lead margin`, `Est. votes remaining`), standard awaiting last-updated row, and standard `More metrics` rows. Removed the Chicago footnote/source paragraph from the card.
- Added the normal footer `#desk-status-rail` (`Reported results` + `results-provider-status` notice and optional source link), moved out of the main content like `desk-experience.js` does.
- Ward table matches `renderRaceCounties`: sortable header buttons (`Ward`, `Leader`, two featured candidate share columns, `Votes`, `Expected in`), `50 reporting units` count, standard row structure with `Awaiting` leader cells and dashes, normal search, sorting and pager logic.
- Analysis card now matches `renderFocusedRace` + `renderPastMargins`: standard `.desk-tabs` with `results`/`counties` hidden by race CSS leaving `trends` and `demographics`; default `trends` panel with chart selector and `Waiting for more results.`; standard `#desk-panel-view`; normal comparison matrix with all current candidates (14) and the selected historical runoff column plus placeholders, body `has-history-comparison` state, and the standard `Compare years` toggle.
- Cache query bumped to `20261219-results10`.

## Seventh pass (UI additions and shared analyst comments)

- Compare years is off by default (`pastOpen: false`, button `aria-expanded="false"`, `has-history-comparison` removed until opened).
- Added the normal Probability tab (between trends and demographics). While the race is scheduled it shows `Waiting for inputs`; once results exist it calls `/api/live-results/probability?id=chicago-mayor-2027` and matches the normal waiting/unavailable/latest-estimate states.
- Replaced the disabled map Shift lens with a working Results/Margin toggle; the unavailable Shift lens and unverified 2024 shift rows were removed from the More metrics details.
- Added candidate icons in the results table and compare-year cards: colored rounded tile using the candidate color, photo when available, initials fallback otherwise. Historical candidates use the shared current-candidate photo/color lookup.
- Added the `NP` party tag style for nonpartisan candidates in the candidate table, compare cards, and featured ward-table column headers.
- Candidate table now shows 5 rows first with a `Show all 14 candidates` toggle (and `Show fewer candidates` after expansion).
- Added shared `assets/election-analyst-notes.js`, which reuses `data/result-analysis-notes.json` and the existing admin analyst-note API. A comment panel now sits under the map on Chicago and in the shared `race-results.html` template (race id auto-detected from `/2026-results/<raceId>`). The admin Analyst notes race list now includes `Chicago Mayor 2027`.
- Added shared under-map note styles in `assets/race-results.css` (query `20261219-live3`); Chicago cache queries bumped to `20261219-results11`.

## Eighth pass

- Ward detail: clicking a ward row or map ward selects it, switches the Results card to `Ward N` with `Full race results`, candidate table and ward facts when results exist, and `Awaiting ward results.` otherwise. Clicking the same ward again, the clear button, or Escape returns to full results.
- Live sorting: when results exist, citywide, comparison-current, and ward-detail candidate lists sort by votes descending.
- Margin map view: Margin lens now shades each ward by the leader's color and lead strength (color mix 34–90%); Results lens uses full leader color.
- Surrounding outlines: added `data/features/chicago-area-counties.geojson` (11 Chicago-area counties); map fits wards with 26% context margin and draws county outlines behind wards. The city outline masks the context layer inside Chicago so the low-detail county line is hidden along Chicago's Lake Michigan coastline.
- `assets/election-analyst-notes.js` unchanged. Cache queries bumped to `20261219-results18`; tests updated to cover context counties, mask, ward clear button, and margin lens.

## Ninth pass (poll chart and map/photo follow-ups)

- Added a `Polling` tab to the Chicago Analysis card, between `trends` and `Probability`. It renders the verified NORC/ChicagoSpeaks first-choice poll from `data/elections/chicago-mayor-2027.json`: bars in candidate colors, `NP` tags, 15 candidates plus `Not sure`, poll facts (pollster, field dates, published date, sample, population, margin of error, mode), source links and the multi-candidate/runoff notes.
- Expanded the poll's `results` from the top 5 to the full 16-row chart (WTTW / NORC): Giannoulias 26.9, Johnson 16.3, Wilson 7.4, Mendoza 7.1, Quigley 4.1, Pappas 3.1, Carter-Walters 1.6, Kelly 1.4, Nee 1.4, Cardenas 1.3, Ma 0.4, Quinlan 0.4, Maronto 0.2, Brewer 0.1, Holberg 0.1, Not sure 28.2. Rows use official candidate names for color matching plus chart labels; figures sum to 100.0%.
- Polling styles added to `assets/elections/elections.css`; cache queries bumped to `20261219-results23` and JSON fetch to `?v=3`. Test added: `Chicago polling lists the full first-choice chart and sums to 100` (10 tests pass).
- Earlier in this pass: surrounding county outlines and zoom grouping fixed, city mask built from ward outer rings, aspect-matched map viewBox with ResizeObserver, and 5 more Wikimedia Commons candidate portraits (11 of 14 candidates now have photos; Lisa Nee, William J. Quinlan and Zoe X. Ma keep initials).

## Checks

- `node --test tests/results/elections.test.mjs` — 10 passed after ninth pass; preview shows the Polling tab with 16 rows, no horizontal overflow at 1366px or 390px.
- `node --test tests/results/elections.test.mjs` — 9 passed after eighth pass.
- Preview synthetic live test (results file backed up and restored): citywide rows sorted Brewer/Giannoulias/Quigley; Margin lens changed Ward 1 fill to 90% mix and Ward 3 to 39% mix; Ward 1 detail showed `Ward 1 Full race results`, vote-sorted candidates, and facts `Votes counted 1,000`, `Expected vote in 100.0%`, `Lead margin 50.0 pts`.
- Scheduled preview: 11 context county paths render behind 50 wards; mask path exists; clicking Ward 1 row opens `Ward 1` detail with `Awaiting ward results.` and clear button; clear returns to `Results`.

- `node --test tests/results/elections.test.mjs` — 9 passed after seventh pass.
- Preview: `/elections/2027/chicago-mayor` now has no projection banner while scheduled, normal header status/siblings, standard results facts and metrics rows, footer status rail, sortable/six-column ward table with `50 reporting units`, visible `trends`/`demographics` tabs, and the standard 2-column comparison matrix (14 current cards, 2 historical cards, 12 placeholders). Panel/content/matrix/card widths remain 558/524/460/229 at 1440px with no horizontal overflow.
- Interactions verified after seventh pass: Compare years starts closed; candidate list starts at 5 visible rows and toggles to 14; Probability tab opens with `Waiting for inputs`; Results/Margin lens toggle updates `aria-checked`; analyst note panel renders under the map with the empty-state text and parses existing notes; the same note panel renders under the map on `/2026-results/house-LA-5-runoff`. No horizontal overflow at 1440px.
- Mobile (390px): no horizontal overflow on Library, House collection, or Chicago page.
- Desktop (1366px): collection main 1180px centered; Chicago cards at x=32 (Results), x=575 (map), x=32 (Wards), x=792 (Information).

## Known harmless notes

- Missing font files `assets/fonts/Joyride-Std.woff2/.otf` return 404.
- `data/live-results*` diffs were pre-existing noisy changes from the WIP commit; not touched intentionally.
- No commit or deploy performed.
