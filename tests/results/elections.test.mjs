import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const repository = resolve(import.meta.dirname, "../..");
const library = require("../../assets/elections/library.js");
const chicago = require("../../assets/elections/chicago-2027.js");

const readJson = async (path) => JSON.parse(await readFile(join(repository, path), "utf8"));
const readText = (path) => readFile(join(repository, path), "utf8");

test("Election Library filters elections and exposes ready previews", async () => {
  const registry = await readJson("data/elections/registry.json");
  const live = await readJson("data/live-results.json");
  const ids = registry.elections.map((election) => election.id);
  assert.deepEqual(ids, [
    "chicago-mayor-2027",
    "us-house-2026",
    "us-senate-2026",
    "us-governor-2026",
    "louisiana-5-runoff-2026",
    "louisiana-6-runoff-2026",
  ]);
  assert.equal(library.filterElections(registry, {}, "").length, 6);
  assert.equal(library.filterElections(registry, { year: "2027" }).length, 1);
  assert.equal(library.filterElections(registry, { type: "runoff" }).length, 2);
  assert.equal(library.filterElections(registry, { geography: "city" }).length, 1);
  assert.equal(library.filterElections(registry, {}, "Firment").length, 1);

  const house = registry.elections.find((election) => election.id === "us-house-2026");
  const preview = library.electionPreview(house, live);
  assert.equal(preview.kind, "results");
  assert.equal(preview.total, 435);
  assert.equal(preview.counts.D + preview.counts.R + preview.counts.O, preview.called);
  assert.ok(preview.closest && preview.closest.margin >= 0);

  const runoff = registry.elections.find((election) => election.id === "louisiana-5-runoff-2026");
  const runoffPreview = library.electionPreview(runoff, live);
  assert.equal(runoffPreview.kind, "runoff");
  assert.equal(runoffPreview.party, "R");
  assert.equal(runoffPreview.margin, 15.8);
  assert.equal(library.electionPreview(registry.elections[0], live).kind, "upcoming");
});

test("Library race search includes board races and independent runoffs", async () => {
  const registry = await readJson("data/elections/registry.json");
  const live = await readJson("data/live-results.json");
  const index = library.buildRaceIndex(registry, live);
  const firment = library.filterRaces(index, "Firment");
  assert.ok(firment.some((race) => race.route === "/2026-results/house-LA-5-runoff" && race.margin === "15.8"));
  assert.ok(firment.some((race) => race.route.startsWith("/2026-results/house-LA-5")));
  const runoff6 = index.find((race) => race.route === "/2026-results/house-LA-6-runoff");
  assert.equal(runoff6.party, "R");
  assert.equal(runoff6.margin, "12.7");
  const chicagoRace = library.filterRaces(index, "Chicago")[0];
  assert.equal(chicagoRace.route, "/elections/2027/chicago-mayor");
});

test("Registry keeps Louisiana runoffs independent and Chicago nonpartisan", async () => {
  const registry = await readJson("data/elections/registry.json");
  for (const id of ["louisiana-5-runoff-2026", "louisiana-6-runoff-2026"]) {
    const runoff = registry.elections.find((election) => election.id === id);
    assert.equal(runoff.type, "runoff");
    assert.equal(runoff.seatCount, 0);
    assert.equal(runoff.resultsRoute, `/2026-results/${runoff.races[0].id}`);
  }
  const data = await readJson("data/elections/chicago-mayor-2027.json");
  assert.match(data.election.system, /^Nonpartisan/);
  assert.equal(data.candidates.length, 14);
  assert.equal(data.candidates.filter((candidate) => candidate.status === "challenged").length, 6);
  for (const candidate of data.candidates) {
    assert.equal(candidate.party, undefined, candidate.name);
    assert.equal(candidate.partyCode, undefined, candidate.name);
  }
  assert.match(data.election.dates[0].date, /^2027-02-23/);
  assert.match(data.election.dates[1].date, /^2027-04-06/);
});

test("Chicago results stay missing until results exist", async () => {
  const results = await readJson("data/elections/chicago-mayor-2027-results.json");
  assert.equal(chicago.derivePhase(results), "scheduled");
  assert.equal(chicago.formatVotes(null), "—");
  assert.equal(chicago.formatPercent(null), "—");
  assert.equal(chicago.formatPercent(undefined), "—");
  assert.equal(chicago.formatVotes(0), "0");
  assert.equal(chicago.leaderOf([{ name: "A", votes: null }, { name: "B", votes: null }]), null);
  assert.equal(chicago.wardName(1), "Ward 1");
  assert.equal(chicago.wardName(2), "Ward 2");
  assert.equal(chicago.wardName(3), "Ward 3");
  assert.equal(chicago.wardName(11), "Ward 11");
  assert.equal(chicago.wardName(50), "Ward 50");
  assert.equal(results.citywide.candidates.length, 0);
  assert.equal(results.wards.length, 50);
  assert.ok(results.wards.every((ward) => ward.reportingPercent === null && ward.totalVotes === null && ward.candidates === null && ward.leader === null && ward.call === null));
  assert.equal(results.reporting.wardsTotal, 50);
  assert.equal(results.reporting.progressPercent, null);
  assert.equal(results.provider, "NBC");
  assert.equal(results.source, "NBC News");
  for (const key of ["sourceUrl", "providerPageUrl", "providerRaceId", "lastUpdated", "updatedAt", "expectedVotePercent", "estimatedVoteReporting", "percentReporting"])
    assert.equal(results[key], null, key);
  assert.equal(results.providerScope, "municipal");
  assert.equal(results.providerCallVerified, false);
  assert.equal(results.countyCount, 50);
  assert.deepEqual(results.counties, []);
  const nbcLink = chicago.resultsSource({ provider: "NBC", source: "NBC News", providerPageUrl: "https://www.nbcnews.com/politics/2027-elections/chicago-mayor-results" });
  assert.equal(nbcLink.url, "https://www.nbcnews.com/politics/2027-elections/chicago-mayor-results");
  assert.equal(nbcLink.name, "NBC News");
  assert.equal(chicago.resultsSource({ source: "NBC News", providerPageUrl: "javascript:alert(1)" }).url, null);
  const live = {
    phase: "live",
    citywide: {
      totalVotes: 100,
      candidates: [
        { name: "A", votes: 40, percent: 40 },
        { name: "B", votes: 35, percent: 35 },
        { name: "C", votes: 25, percent: 25 },
      ],
    },
  };
  assert.equal(chicago.derivePhase(live), "live");
  assert.equal(chicago.marginPoints(live.citywide.candidates), 5);
  assert.deepEqual(chicago.runoffQualifiers(live), ["A", "B"]);
});

test("Pages keep the Election Library route and the collection layout stays centered", async () => {
  const pages = [
    "elections.html",
    "elections/2026/house.html",
    "elections/2026/senate.html",
    "elections/2026/governor.html",
    "elections/2027/chicago-mayor.html",
  ];
  for (const page of pages) {
    const html = await readText(page);
    assert.match(html, /href="\/elections"[^>]*>Results<\/a>/, page);
    assert.doesNotMatch(html, /body class="[^"]*collection-page/, page);
    assert.doesNotMatch(html, /body class="[^"]*chicago-page/, page);
  }
  const libraryHtml = await readText("elections.html");
  assert.match(libraryHtml, /id="library-search"/);
  assert.match(libraryHtml, /id="library-race-section"/);
  assert.doesNotMatch(libraryHtml, /library-hero-stats|library-chip/);
  const houseHtml = await readText("elections/2026/house.html");
  assert.match(houseHtml, /<body class="elections-page" data-page="elections" data-office="house">/);
  const css = await readText("assets/elections/elections.css");
  assert.doesNotMatch(css, /\.chicago-page\s*,?\s*\{/);
  assert.match(css, /body\.elections-page\s*\{[^}]*width:\s*auto|body\.elections-page\s*\{[^}]*margin:\s*0/s);
  assert.match(css, /\.race-row\[data-party="D"\]/);
  assert.match(css, /\.preview-bar i\[data-party="R"\]/);
});

test("Chicago page uses the same results-page shell as 2026 race pages", async () => {
  const html = await readText("elections/2027/chicago-mayor.html");
  const raceHtml = await readText("race-results.html");
  assert.match(html, /<body class="results-board has-site-header race-page chicago-election-page has-status-rail"/);
  for (const href of ["assets/results-board.css", "assets/desk-experience.css", "assets/race-results.css"])
    assert.ok(html.includes(href), href);
  assert.match(html, /<main class="election-night-page race-results has-focused-race"/);
  assert.match(html, /id="race-page-head" class="race-page-head"/);
  assert.match(html, /id="race-page-title"/);
  assert.match(html, /id="race-share"/);
  assert.match(html, /id="race-map-toolbar" class="race-map-toolbar"/);
  assert.match(html, /class="map-lens-toggle"/);
  assert.match(html, /id="race-results-card" class="race-card race-results-card"/);
  assert.match(html, /class="election-map-panel race-card race-map-card"/);
  assert.match(html, /id="race-county-section" class="race-card race-county-section"/);
  assert.match(html, /id="focused-race-panel" class="election-focus-panel race-card race-analysis-card"/);
  assert.match(html, /id="focused-race-content"/);
  assert.match(html, /class="focused-card-head"/);
  assert.match(html, /id="night-race-update"/);
  assert.match(html, /class="focus-resize-handle"/);
  assert.match(html, /id="race-county-search"/);
  assert.match(html, /id="race-county-count"/);
  assert.match(html, /class="race-county-pager"/);
  assert.match(html, /id="desk-status-rail"/);
  assert.match(html, /id="results-provider-status" class="feed-notice"/);
  assert.match(html, /data-past-margin/);
  assert.doesNotMatch(html, /class="chicago-hero"/, "Chicago is a results page, not an explainer page");
  assert.doesNotMatch(html, /ward-legend|chicago-map-shell|chicago-results-state|chicago-results-detail/);
  assert.ok(html.indexOf('id="race-results-card"') < html.indexOf('id="election-map"'));
  assert.ok(html.indexOf('id="election-map"') < html.indexOf('id="race-county-section"'));
  assert.ok(html.indexOf('id="race-county-section"') < html.indexOf('id="focused-race-panel"'));
  assert.ok(html.includes("Breadcrumb"));
  assert.match(html, /data-analyst-notes="chicago-mayor-2027"/);
  assert.match(html, /election-analyst-notes\.js/);
  assert.match(raceHtml, /data-analyst-notes="auto"/);
  assert.match(raceHtml, /election-analyst-notes\.js/);
  assert.ok(raceHtml.includes('id="race-map-toolbar"'));
});

test("Chicago script renders into the race-results cards and keeps the ward map interactive", async () => {
  const script = await readText("assets/elections/chicago-2027.js");
  for (const id of ["race-page-status", "race-results-card", "race-county-count", "race-county-search", "race-county-table", "focused-race-content", "chicago-ward-map", "election-map"])
    assert.ok(script.includes(id), id);
  assert.match(script, /projection-banner/);
  assert.match(script, /selected-race-table/);
  assert.match(script, /comparison-matrix/);
  assert.match(script, /data-panel-tab/);
  assert.match(script, /data-county-sort-key/);
  assert.match(script, /data-panel-tab="probability"/);
  assert.match(script, /candidate-list-toggle/);
  assert.match(script, /candidate-avatar/);
  assert.match(script, /data-party-tag="NP"/);
  assert.match(script, /data-candidate-toggle/);
  assert.match(script, /data-map-lens/);
  assert.match(script, /has-status-rail/);
  assert.match(script, /results-provider-status/);
  assert.match(script, /fixWinding/);
  assert.match(script, /selected-party-rail/);
  assert.match(script, /Nonpartisan/);
  assert.match(script, /<small>Nonpartisan<\/small>/);
  assert.doesNotMatch(script, /Nonpartisan · \$\{esc\(candidate\.statusLabel\)\}/);
  assert.doesNotMatch(script, /Challenge pending|Filed candidate|challenge pending|filed candidate/);
  assert.doesNotMatch(script, /More election details/);
  assert.match(script, /More metrics/);
  assert.match(script, /fetch\("\/data\/elections\/chicago-mayor-2027-results\.json"\)/);
  assert.match(script, /fetch\("\/data\/features\/chicago-wards-2023\.geojson"\)/);
  assert.match(script, /fetch\("\/data\/features\/chicago-area-counties\.geojson\?v=\d+"\)/);
  assert.match(script, /outerRingsOnly/);
  assert.match(script, /chicago-context-mask/);
  assert.match(script, /const cityMaskGeo = outerRingsOnly\(state\.wardsGeo\);/);
  assert.match(script, /data-unlock-ward/);
  assert.match(script, /state\.mapLens !== "margin"/);
  assert.doesNotMatch(script, /city-outline|text\.ward-label|class", "ward-label"/);
  assert.match(script, /data-zoom/);
  assert.match(script, /resultsSource/);
  assert.match(script, /data-history-column/);
  assert.doesNotMatch(script, /chicago-candidate-scroll|chicago-candidate-table|chicago-map-shell|ward-legend|chicago-results-state|chicago-results-detail|data-chicago-tab/);
  const css = await readText("assets/elections/elections.css");
  assert.doesNotMatch(css, /city-outline|text\.ward-label/);
});

test("Chicago gives every candidate a unique color shared across results and comparison columns", async () => {
  const data = await readJson("data/elections/chicago-mayor-2027.json");
  const results = await readJson("data/elections/chicago-mayor-2027-results.json");
  const names = data.candidates.map((candidate) => candidate.name);
  const history = chicago.historyCandidateNames(data);
  const colors = chicago.candidateColorMap(results, names, history);
  const unique = new Set(colors.values());
  assert.equal(unique.size, colors.size, "candidate colors must be unique");
  assert.ok(colors.size >= 30, "colors include current field plus historical candidates");
  assert.equal(chicago.colorFor("Brandon Johnson", colors), colors.get("Brandon Johnson"));
  assert.equal(chicago.colorFor("Lori E. Lightfoot", colors), colors.get("Lori Lightfoot"));
});

test("Chicago results page has no polling tab", async () => {
  const script = await readText("assets/elections/chicago-2027.js");
  const css = await readText("assets/elections/elections.css");
  assert.doesNotMatch(script, /data-panel-tab="polling"/);
  assert.doesNotMatch(script, /function pollingMarkup/);
  assert.doesNotMatch(css, /chicago-poll/);
});

test("Chicago ward geographies exist for all 50 wards", async () => {
  const wards = await readJson("data/features/chicago-wards-2023.geojson");
  const numbers = new Set(wards.features.map((feature) => Number(feature.properties.ward)));
  assert.equal(wards.features.length, 50);
  assert.equal(numbers.size, 50);
  assert.ok(numbers.has(1) && numbers.has(50));
});
