import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'fs';
import {
  collapseSamePollsterDay,
  weightGenericBallotPolls,
  buildGenericBallot,
} from '../../scripts/polling/build-generic-ballot.mjs';
import {
  dedupeGenericBallotPolls,
  fromPollfinityGeneric,
  fromVoteHubGeneric,
} from '../../scripts/polling/generic-ballot-sources.mjs';
import { canonicalPollster } from '../../scripts/polling/approval-sources.mjs';

function makePoll({id, pollster, end, dem, rep, population = 'rv', n = 1000}) {
  return {
    id,
    poll_type: 'generic-ballot',
    sample_size: n,
    population,
    start_date: end,
    end_date: end,
    pollster,
    answers: [{choice: 'Democrats', pct: dem}, {choice: 'Republicans', pct: rep}],
    internal: false,
    partisan: null,
  };
}

const sample = [
  makePoll({id: 'a1', pollster: 'Alpha', end: '2026-09-01', dem: 46, rep: 44}),
  makePoll({id: 'a2', pollster: 'Beta', end: '2026-09-05', dem: 47, rep: 43}),
  makePoll({id: 'a3', pollster: 'Gamma', end: '2026-09-10', dem: 45, rep: 45}),
  makePoll({id: 'a4', pollster: 'Delta', end: '2026-09-15', dem: 48, rep: 42}),
  makePoll({id: 'a5', pollster: 'Epsilon', end: '2026-09-20', dem: 46, rep: 44}),
  makePoll({id: 'a6', pollster: 'Zeta', end: '2026-09-25', dem: 49, rep: 41}),
  makePoll({id: 'a7', pollster: 'Eta', end: '2026-09-28', dem: 47, rep: 43}),
  makePoll({id: 'a8', pollster: 'Theta', end: '2026-09-30', dem: 48, rep: 42}),
  makePoll({id: 'a9', pollster: 'Iota', end: '2026-08-01', dem: 44, rep: 46}),
  makePoll({id: 'a10', pollster: 'Kappa', end: '2026-07-15', dem: 43, rep: 47}),
].map(fromVoteHubGeneric);

test('normalizes and collapses generic-ballot polls', () => {
  assert.equal(sample.filter(Boolean).length, 10);
  assert.equal(sample[0].margin, 2);
  assert.equal(collapseSamePollsterDay(sample).length, 10);
});

test('soft decay keeps more than a short hard window', () => {
  const hardish = weightGenericBallotPolls(sample, {asOf: '2026-09-30', maxAgeDays: 45, halfLife: 14});
  const soft = weightGenericBallotPolls(sample, {asOf: '2026-09-30'});
  assert.ok(soft.pollCount >= hardish.pollCount);
  assert.ok(soft.enop > 3);
  assert.ok(soft.dem > 40 && soft.dem < 55);
  assert.ok(Number.isFinite(soft.margin));
});

test('builds packaged release JSON shape without thin-end spikes', () => {
  const release = buildGenericBallot(sample, {asOf: '2026-09-30'});
  assert.equal(release.schemaVersion, 1);
  assert.ok(release.pollHistory.length > 0);
  assert.equal(release.pollHistory[0].length, 4);
  assert.match(release.subject, /Generic/i);
  assert.equal(release.asOf, '2026-09-30');
  assert.ok(release.current.pollCount >= 8);
  assert.ok(release.current.enop > 3);
  assert.ok(release.series.length >= 1);
  assert.ok(release.recentPolls.length >= 5);
  const last = release.series.at(-1);
  const prev = release.series.at(-2) || last;
  assert.ok(Math.abs(last.dem - prev.dem) < 8);
  assert.ok(Number.isFinite(last.margin));
});

test('dedupes identical surveys across VoteHub and Pollfinity labels', () => {
  assert.equal(canonicalPollster('YouGov / The Economist'), 'yougov');
  const votehub = fromVoteHubGeneric({
    id: 'vh1',
    poll_type: 'generic-ballot',
    sample_size: 1400,
    population: 'rv',
    start_date: '2026-10-26',
    end_date: '2026-10-26',
    pollster: 'YouGov',
    answers: [{choice: 'Democrats', pct: 48}, {choice: 'Republicans', pct: 42}],
    internal: false,
    url: 'https://example.test/vh',
  });
  const pollfinity = fromPollfinityGeneric({
    pollster: 'YouGov / The Economist',
    end_date: '2026-10-26',
    sample_size: 1440,
    dem: 48,
    rep: 42,
  });
  const {polls, collapsed} = dedupeGenericBallotPolls([votehub, pollfinity]);
  assert.equal(collapsed, 1);
  assert.equal(polls.length, 1);
  assert.deepEqual(polls[0].sources.sort(), ['pollfinity', 'votehub']);
  assert.ok(polls[0].url);
});

test('page has margin toggle and published data exists', () => {
  const html = readFileSync('polling/generic-ballot.html', 'utf8');
  assert.match(html, /Polling averages/);
  assert.match(html, /approval-view-net/);
  assert.match(html, /generic congressional ballot/i);
  assert.match(html, /Pollfinity/);
  assert.match(html, /href="\/polling\/generic-ballot"/);
  assert.match(html, /class="polling-538 generic-ballot"/);
  assert.match(html, /polling-freshness\.js/);
  assert.match(html, /polling-538\.css[\s\S]*generic-ballot\.css/);
  const js = readFileSync('assets/generic-ballot.js', 'utf8');
  assert.match(js, /generic-ballot\.json/);
  assert.match(js, /2026-11-03/);
  assert.match(js, /election-line/);
  assert.match(js, /NET_SCALE = 10/);
  assert.match(js, /approval-net-gradient/);
  assert.match(js, /resolveColor/);
  assert.match(js, /visibility:\s*'hidden'|setAttribute\('visibility', 'hidden'\)/);
  assert.doesNotMatch(js, /trump-approval\.json/);
  const css = readFileSync('assets/generic-ballot.css', 'utf8');
  assert.match(css, /--approve:\s*#1c6dd0/);
  assert.match(css, /--disapprove:\s*#c01f35/);
  assert.match(css, /election-line/);
  const data = JSON.parse(readFileSync('data/polling/generic-ballot.json', 'utf8'));
  assert.ok(data.current.pollCount > 5);
  assert.ok(data.current.enop > 3);
  assert.ok(data.series.length > 10);
  assert.ok(Number.isFinite(data.current.margin));
  assert.ok((data.sources || []).some(s => s.source === 'votehub'));
  assert.ok(data.asOf >= '2026-10-26');
});
