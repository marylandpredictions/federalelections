import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'module';
import {readFileSync} from 'fs';

const require = createRequire(import.meta.url);
const {
  numericEqual,
  primaryEqual,
  prepareSeries,
  asofLabel,
  signedDelta,
} = require('../../assets/polling-freshness.js');

test('extends a flat series through today and labels it unchanged', () => {
  const series = [
    {date: '2026-12-09', dem: 49.0, rep: 41.2, margin: 7.8},
    {date: '2026-12-10', dem: 49.1, rep: 41.0, margin: 8.1},
  ];
  const {series: out, freshness} = prepareSeries(
    series,
    (a, b) => numericEqual(a, b, ['dem', 'rep', 'margin']),
    '2026-12-13',
  );
  assert.equal(out.at(-1).date, '2026-12-13');
  assert.equal(out.filter((row) => row.date > '2026-12-10').every((row) => row.unchanged), true);
  assert.equal(freshness.unchanged, true);
  assert.equal(freshness.movedDate, '2026-12-10');
  const delta = signedDelta(freshness.current.margin, freshness.prev.margin);
  assert.equal(delta, '+0.3');
  const label = asofLabel(freshness, delta, '2026-12-13T16:12:19.115Z');
  assert.match(label, /As of Dec 13/);
  assert.doesNotMatch(label, /today/i);
  assert.match(label, /last movement Dec 10, \+0\.3/);
});

test('a real move today is still stamped as of today', () => {
  const series = [
    {date: '2026-12-12', net: -23.5},
    {date: '2026-12-13', net: -23.3},
  ];
  const {freshness} = prepareSeries(
    series,
    (a, b) => numericEqual(a, b, ['net']),
    '2026-12-13',
  );
  assert.equal(freshness.unchanged, false);
  assert.equal(freshness.movedDate, '2026-12-13');
  const label = asofLabel(freshness, '+0.2', '2026-12-13T18:00:00Z');
  assert.match(label, /As of Dec 13/);
  assert.match(label, /last movement Dec 13, \+0\.2/);
  assert.doesNotMatch(label, /today/i);
});

test('primary equality ignores sub-tenth noise', () => {
  const a = {candidates: [{id: 'x', pct: 32.14}, {id: 'y', pct: 18.02}]};
  const b = {candidates: [{id: 'x', pct: 32.11}, {id: 'y', pct: 18.04}]};
  assert.equal(primaryEqual(a, b), true);
  assert.equal(primaryEqual(a, {candidates: [{id: 'x', pct: 32.2}, {id: 'y', pct: 18.0}]}), false);
});

test('aggregate pages load the shared freshness helper', () => {
  for (const path of [
    'polling/generic-ballot.html',
    'polling/trump-approval.html',
    'polling/2028-primary.html',
  ]) {
    const html = readFileSync(path, 'utf8');
    assert.match(html, /polling-freshness\.js/, path);
  }
});
