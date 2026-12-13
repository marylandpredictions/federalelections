import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url), ui = require('../../assets/polling-bias.js');
const data = JSON.parse(readFileSync('data/features/polling-bias.json', 'utf8'));
const geometry = JSON.parse(readFileSync('data/features/polling-bias-map.json', 'utf8'));
const html = readFileSync('features/polling-bias.html', 'utf8');

test('workbook import covers 50 states with matching race and poll totals', () => {
  assert.equal(data.states.length, 50);
  assert.equal(new Set(data.states.map(s => s.abbr)).size, 50);
  assert.equal(data.meta.raceCount, data.states.reduce((n, s) => n + s.raceCount, 0));
  assert.equal(data.meta.pollCount, data.states.reduce((n, s) => n + s.pollCount, 0));
  assert.equal(data.meta.raceCount, 168);
  assert.equal(data.meta.pollCount, 1154);
  for (const state of data.states) {
    assert.equal(state.races.length, state.raceCount, state.abbr);
    assert.equal(state.races.reduce((n, r) => n + r.polls, 0), state.pollCount, state.abbr);
    for (const race of state.races) {
      if (race.pollMargin != null && race.actualMargin != null) {
        assert.ok(Math.abs(race.pollMargin - race.actualMargin - race.bias) < 0.05, state.abbr + ' ' + race.year);
      }
      assert.ok(race.year >= 2008 && race.year <= 2026, state.abbr + ' ' + race.year);
      assert.ok(Math.abs(race.cappedBias) <= 12.0001);
    }
  }
});

test('updated priors, source metadata and Oklahoma thin-evidence handling', () => {
  const state = abbr => data.states.find(s => s.abbr === abbr);
  assert.equal(state('WA').prior, -1.5467);
  assert.equal(state('KY').prior, 1.9124);
  assert.equal(state('AL').prior, 4.3049);
  assert.ok(state('OK').raceCount >= 0);
  assert.match(data.source.sha256, /^[a-f0-9]{64}$/);
  assert.equal(data.source.format, 'User-provided XLSX research workbook');
  assert.equal(data.source.targetCycle, 2028);
  assert.equal(data.source.status, 'provisional');
  assert.equal(data.source.url, 'https://docs.google.com/spreadsheets/d/146VPIBuC_Q1ym5khQg2C6mVRPd31Nw5RtvS7rO-Qrhw/edit?usp=sharing');
});

test('cycle comparison national series covers 1998–2026', () => {
  assert.ok(Array.isArray(data.cycles));
  assert.equal(data.cycles.length, 15);
  assert.equal(data.cycles[0].year, 1998);
  assert.equal(data.cycles.at(-1).year, 2026);
  assert.equal(data.meta.nationalSpan, '1998–2026');
  const y2020 = data.cycles.find(c => c.year === 2020);
  assert.equal(y2020.externalSigned, 4.9);
  assert.equal(y2020.workbookSigned, 6.2953);
  const y2026 = data.cycles.find(c => c.year === 2026);
  assert.equal(y2026.workbookRaces, 18);
  assert.equal(y2026.externalSigned, null);
});

test('the map has exactly the source state coverage and finite geographic paths and labels', () => {
  assert.deepEqual(geometry.states.map(s => s.abbr).sort(), data.states.map(s => s.abbr).sort());
  for (const state of geometry.states) {
    assert.match(state.d, /^M/);
    assert.doesNotMatch(state.d, /NaN|Infinity/);
    assert.ok(state.label.every(Number.isFinite));
    assert.ok(state.label[0] >= 0 && state.label[0] <= 960);
    assert.ok(state.label[1] >= 0 && state.label[1] <= 600);
    assert.ok(state.bounds[1][0] - state.bounds[0][0] < 600, state.abbr + ': world-complement slab');
    assert.ok(state.bounds[1][1] - state.bounds[0][1] < 450, state.abbr + ': world-complement slab');
  }
});

test('positive is Democratic overstatement and every map label meets 4.5:1 contrast', () => {
  const luminance = hex => {
    const h = hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex;
    const c = h.slice(1).match(/../g).map(x => parseInt(x, 16) / 255).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
    return .2126 * c[0] + .7152 * c[1] + .0722 * c[2];
  };
  assert.equal(ui.direction(3), 'Democratic overstatement');
  assert.equal(ui.direction(-3), 'Republican overstatement');
  assert.equal(ui.number(-.0001), '0.00');
  for (let n = -12; n <= 12; n += .1) {
    const fill = ui.color(n), label = ui.labelColor(fill), a = luminance(fill), b = luminance(label);
    assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, fill);
  }
  assert.notEqual(ui.color(null), ui.color(0));
  // Near-even averages stay on the grey wash, not a faint party tint.
  assert.equal(ui.color(0), ui.color(0.1));
  assert.notEqual(ui.color(0), ui.color(3));
  assert.notEqual(ui.color(0), ui.color(-3));
});

test('feature page keeps clear copy, source link, unique IDs and no chart CDN', () => {
  assert.ok(html.includes(data.source.url));
  assert.match(html, /FEA calculations/);
  assert.match(html, /not a forecast of who will win|not who will win/i);
  assert.doesNotMatch(html, /cdn.*d3|C:[\\/]|Data reproduced from|PDF export/);
  assert.doesNotMatch(html, /how polls may overstate/i);
  assert.doesNotMatch(html, /colors match FEA/i);
  assert.doesNotMatch(html, /Estimated polling miss|Estimated miss/i);
  assert.doesNotMatch(html, /Research update|provisional averages|Polling research|bias-cycle-note|External bars prefer/i);
  assert.match(html, /Average polling miss by state/);
  assert.match(html, /Average miss/);
  assert.match(html, /class="fea-538"/);
  assert.match(html, /fea-538-feature\.css/);
  assert.doesNotMatch(html, /polling-538\.css|class="polling-538"/);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(html, /id="bias-all-rows"/);
  assert.match(html, /id="bias-chart-signed"/);
  assert.match(html, /id="bias-chart-mae"/);
  assert.match(html, /id="bias-chart-signed-tip"/);
  assert.match(html, /id="bias-chart-mae-tip"/);
  assert.match(html, /Year-to-year polling misses/);
  assert.match(html, /Hover or focus a year/);
  assert.match(html, /bias-map-shell/);
  assert.match(html, /<summary class="active">Features/);
  assert.match(html, /href="\/features\/polling-bias">State polling bias/);
});

test('plain-language party labels distinguish polling direction without signed-number shorthand', () => {
  assert.equal(ui.partyNumber(3.25), 'D by 3.25');
  assert.equal(ui.partyNumber(-3.25), 'R by 3.25');
  assert.equal(ui.partyNumber(0), 'Even');
  assert.equal(ui.partyNumber(-.0001), 'Even');
  assert.equal(ui.partyNumber(null), 'Not available');
  assert.equal(ui.plainBias(2), 'Polls usually made Democrats look about 2.00 points too strong');
  assert.equal(ui.plainBias(-2), 'Polls usually made Republicans look about 2.00 points too strong');
  assert.equal(ui.partyClass(2), 'bias-positive');
  assert.equal(ui.partyClass(-2), 'bias-negative');
  assert.equal(ui.partyClass(null), '');
});

test('national charts use fixed fair axis domains instead of data max', () => {
  const source = readFileSync('assets/polling-bias.js', 'utf8');
  assert.match(source, /SIGNED_MAX\s*=\s*8/);
  assert.match(source, /MAE_MAX\s*=\s*8/);
  assert.doesNotMatch(source, /Math\.max\(4,\s*\.\.\.rows\.map/);
});

test('one large map and hover previews accompany a simpler five-column history table', () => {
  assert.equal((html.match(/id="bias-map-/g) || []).length, 1);
  assert.doesNotMatch(html, /id="bias-map-rawBias"/);
  assert.match(html, /id="bias-preview"[^>]*role="tooltip"/);
  assert.match(html, /Numbers behind the average/);
  assert.match(html, /Polling average/);
  assert.match(html, /Actual result/);
  assert.match(html, /Polling miss/);
  const table = html.slice(html.indexOf('<caption>Polls compared'), html.indexOf('id="bias-race-rows"'));
  assert.equal((table.match(/scope="col"/g) || []).length, 5);
  const css = readFileSync('assets/polling-bias.css', 'utf8');
  assert.match(css, /\.bias-preview[^}]*pointer-events: none/s);
});
