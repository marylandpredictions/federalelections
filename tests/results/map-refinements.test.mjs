import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ui = require("../../assets/results-ui.js");
const seatControl = JSON.parse(readFileSync("data/results/seat-control-2026.json", "utf8"));
const electionNight = readFileSync("assets/election-night.js", "utf8");
const deskExperience = readFileSync("assets/desk-experience.js", "utf8");
const raceResults = readFileSync("assets/race-results.js", "utf8");
const nightLabels = readFileSync("assets/night-awareness-board.js", "utf8");
const resultsHtml = readFileSync("results.html", "utf8");
const raceHtml = readFileSync("race-results.html", "utf8");
const resultsUi = readFileSync("assets/results-ui.js", "utf8");

function loadColorHelpers() {
  const start = electionNight.indexOf("// YAPms-inspired margin bands");
  const end = electionNight.indexOf("function partyPopularVote(");
  const context = {
    window: {
      FEADeskTheme: {
        mix: (a, b, t) => {
          const parse = (hex) => {
            const n = String(hex).replace("#", "");
            return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)];
          };
          const A = parse(a);
          const B = parse(b);
          const mix = A.map((v, i) => Math.round(v + (B[i] - v) * t));
          return `#${mix.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
        },
        resolved: {
          tokens: { "map-neutral": "#8a93a5" },
          partyColors: { D: "#1687e8", R: "#df2e38", I: "#8b5cf6", O: "#6f7d95" },
        },
        candidateColor: (c) =>
          ({ D: "#1687e8", R: "#df2e38", I: "#8b5cf6" }[String(c.party || "").toUpperCase()] || "#6f7d95"),
      },
      FEA_ATLAS: false,
    },
    d3: null,
    console,
  };
  // Provide helpers referenced by the color slice.
  vm.runInNewContext(
    `
      const FEADeskTheme = window.FEADeskTheme;
      function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
      function formatPercent(value, digits = 1){return Number.isFinite(value)?value.toFixed(digits)+'%':'--';}
      function formatReportingPercent(value, digits = 1){return formatPercent(value, digits);}
      function normalizedPartyCode(c){return String(c?.partyCode||c?.party||'').toUpperCase();}
      function partyColor(party){return window.FEADeskTheme.resolved.partyColors[String(party||'O').toUpperCase()]||'#6f7d95';}
      function candidateColor(c){return window.FEADeskTheme.candidateColor(c);}
      function isActuallyCalled(race){return race?.status==='called'||!!race?.calls?.length;}
      function hasActiveResults(race){return (race?.candidates||[]).some(c=>Number(c.votes)>0);}
      function topCandidates(race,n){return [...(race?.candidates||[])].sort((a,b)=>(b.votes||0)-(a.votes||0)).slice(0,n);}
      function raceWinnerParty(race){
        const call=race?.calls?.[0];
        const winner=call?race.candidates.find(c=>c.name===call.candidate):topCandidates(race,1)[0];
        return normalizedPartyCode(winner||{});
      }
      function countyTopCandidatesForElectionNight(county,n){return topCandidates(county,n);}
      function marginShadeEnabled(){return true;}
      ${electionNight.slice(start, end)}
      this.api={
        marginBand,marginBandStrength,mixMapColor,marginColor,countyLiveColor,raceColor,raceMapFill,
        isPartisanFlip,previousControlParty,reportingMeterMarkup,shiftNoteMarkup,MARGIN_BAND_STRENGTH
      };
    `,
    context,
  );
  return context.api;
}

test("Seat control file covers House, Senate, and governor races", () => {
  const ids = Object.keys(seatControl.byId || {});
  assert.ok(ids.some((id) => id.startsWith("house-")));
  assert.ok(ids.some((id) => id.startsWith("senate-")));
  assert.ok(ids.some((id) => id.startsWith("governor-")));
  assert.equal(seatControl.byId["senate-GA"], "D");
  assert.equal(seatControl.byId["house-FL-1"], "R");
});

test("County margin colors lighten narrow leads and saturate large leads", () => {
  const api = loadColorHelpers();
  const narrow = api.countyLiveColor({
    candidates: [
      { name: "A", party: "D", votes: 51, percent: 51 },
      { name: "B", party: "R", votes: 49, percent: 49 },
    ],
  });
  const wide = api.countyLiveColor({
    candidates: [
      { name: "A", party: "D", votes: 75, percent: 75 },
      { name: "B", party: "R", votes: 25, percent: 25 },
    ],
  });
  const unreported = api.countyLiveColor({ candidates: [] });
  assert.notEqual(narrow, wide);
  assert.match(narrow, /^#[0-9a-f]{6}$/i);
  assert.match(wide, /^#[0-9a-f]{6}$/i);
  assert.equal(unreported, "#8a93a5");
  assert.ok(api.MARGIN_BAND_STRENGTH.tossup < api.MARGIN_BAND_STRENGTH.safe);
  assert.ok(api.marginBandStrength(0.4) < api.marginBandStrength(20));
});

test("National flips use striped fills while holds stay solid", () => {
  const api = loadColorHelpers();
  const seat = new Map(Object.entries(seatControl.byId));
  const hold = {
    id: "house-FL-1",
    candidates: [{ name: "Inc", party: "R", votes: 10, percent: 60, incumbent: true }],
    calls: [{ candidate: "Inc" }],
    status: "called",
  };
  const flip = {
    id: "house-FL-1",
    candidates: [{ name: "Challenger", party: "D", votes: 10, percent: 60 }],
    calls: [{ candidate: "Challenger" }],
    status: "called",
  };
  assert.equal(api.isPartisanFlip(hold, seat), false);
  assert.equal(api.isPartisanFlip(flip, seat), true);
  assert.equal(api.raceMapFill(hold, seat), "#df2e38");
  assert.equal(api.raceMapFill(flip, seat), "url(#fea-flip-dem)");
});

test("Reporting meters and shift sections encode expected vote and party direction", () => {
  const api = loadColorHelpers();
  const meter = api.reportingMeterMarkup(50, "50.0% expected vote in");
  assert.match(meter, /election-map-tooltip-reporting-track/);
  assert.match(meter, /width:50%/);
  assert.match(meter, /50\.0% expected vote in/);
  assert.match(api.shiftNoteMarkup("D shift +14.8 pts"), /is-shift-d/);
  assert.match(api.shiftNoteMarkup("R shift +8.2 pts"), /is-shift-r/);
  assert.match(electionNight, /reportingMeterMarkup\(reporting/);
  assert.match(electionNight, /shiftNoteMarkup\(comparisonNote\)/);
});

test("Swing arrows use a modest scale bump for visibility", () => {
  assert.match(resultsUi, /const scale = options\.scale \?\? 2\.2/);
  assert.match(resultsUi, /\* scale/);
  assert.equal(typeof ui.drawSwingArrows, "function");
});

test("Public results pages drop yellow outlines, NBC menu links, and force FEA presentation", () => {
  assert.doesNotMatch(resultsHtml, /desk-outline-mode|Yellow outlines/);
  assert.doesNotMatch(raceHtml, /desk-outline-mode|Yellow outlines/);
  assert.match(deskExperience, /localStorage\.removeItem\('feaDeskOutlines\.v1'\)/);
  assert.match(deskExperience, /presentation: "standard"/);
  assert.match(deskExperience, /classed\('is-competitive-race', false\)/);
  assert.match(deskExperience, /desk-nbc-results'\)\?\.remove\(\)/);
  assert.doesNotMatch(deskExperience, /NBC \$\{this\.selectedMode/);
});

test("Race pages swap the primary results panel for a selected county", () => {
  assert.match(raceResults, /is-county-scope/);
  assert.match(raceResults, /Full race results/);
  assert.match(raceResults, /this\.countyMarkup\(data, county\)/);
  assert.match(raceResults, /renderRaceResults\(race\)/);
});

test("Permanent county labels are skipped in night geo labeling", () => {
  assert.match(nightLabels, /if \(county\) return;/);
  assert.match(nightLabels, /is-state-abbr/);
});
