import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import {
  normalizeApprovalPoll,
  collapseSamePollsterDay,
  weightApprovalPolls,
  buildTrumpApproval,
} from '../../scripts/polling/build-trump-approval.mjs';
import { validateApprovalDataset } from '../../scripts/polling/publication-gate.mjs';
import {
  canonicalPollster,
  collectApprovalPolls,
  dedupeApprovalPolls,
  fetchVoteHubApprovalPolls,
  fromPollfinity,
  fromVoteHub,
} from '../../scripts/polling/approval-sources.mjs';

function makePoll({id, pollster, end, approve, disapprove, population = 'rv', n = 1000}) {
  return {
    id,
    poll_type: 'approval',
    sample_size: n,
    population,
    start_date: end,
    end_date: end,
    pollster,
    answers: [{choice: 'Approve', pct: approve}, {choice: 'Disapprove', pct: disapprove}],
    internal: false,
    partisan: null,
  };
}

const sample = [
  makePoll({id: 'a1', pollster: 'Alpha', end: '2026-09-01', approve: 42, disapprove: 55}),
  makePoll({id: 'a2', pollster: 'Beta', end: '2026-09-05', approve: 40, disapprove: 57}),
  makePoll({id: 'a3', pollster: 'Gamma', end: '2026-09-10', approve: 41, disapprove: 56}),
  makePoll({id: 'a4', pollster: 'Delta', end: '2026-09-15', approve: 39, disapprove: 58}),
  makePoll({id: 'a5', pollster: 'Epsilon', end: '2026-09-20', approve: 40, disapprove: 57}),
  makePoll({id: 'a6', pollster: 'Zeta', end: '2026-09-25', approve: 38, disapprove: 59}),
  makePoll({id: 'a7', pollster: 'Eta', end: '2026-09-28', approve: 39, disapprove: 58}),
  makePoll({id: 'a8', pollster: 'Theta', end: '2026-09-30', approve: 40, disapprove: 57}),
  makePoll({id: 'a9', pollster: 'Iota', end: '2026-08-01', approve: 43, disapprove: 54}),
  makePoll({id: 'a10', pollster: 'Kappa', end: '2026-07-15', approve: 44, disapprove: 53}),
];

test('normalizes and collapses Trump approval polls', () => {
  const rows = sample.map(normalizeApprovalPoll);
  assert.equal(rows.filter(Boolean).length, 10);
  assert.equal(rows[0].net, -13);
  assert.equal(collapseSamePollsterDay(rows).length, 10);
});

test('soft decay keeps more than a short hard window', () => {
  const rows = sample.map(normalizeApprovalPoll);
  const hardish = weightApprovalPolls(rows, {asOf: '2026-09-30', maxAgeDays: 45, halfLife: 14});
  const soft = weightApprovalPolls(rows, {asOf: '2026-09-30'});
  assert.ok(soft.pollCount >= hardish.pollCount);
  assert.ok(soft.enop > 3);
  assert.ok(soft.approve > 35 && soft.approve < 45);
});

test('builds packaged release JSON shape without thin-end spikes', () => {
  const release = buildTrumpApproval(sample, {asOf: '2026-09-30'});
  assert.equal(release.schemaVersion, 4);
  assert.ok(release.pollHistory.length > 0);
  assert.equal(release.pollHistory[0].length, 4);
  assert.equal(release.subject, 'Donald Trump');
  assert.equal(release.asOf, '2026-09-30');
  assert.ok(release.current.pollCount >= 8);
  assert.ok(release.current.enop > 3);
  assert.ok(release.series.length >= 1);
  assert.ok(release.recentPolls.length >= 5);
  const last = release.series.at(-1);
  const prev = release.series.at(-2) || last;
  assert.ok(Math.abs(last.approve - prev.approve) < 8);
});

test('dedupes identical surveys across VoteHub and Pollfinity labels', () => {
  assert.equal(canonicalPollster('YouGov / The Economist'), 'yougov');
  assert.equal(canonicalPollster('Economist/YouGov'), 'yougov');
  const votehub = fromVoteHub({
    id: 'vh1',
    poll_type: 'approval',
    sample_size: 1400,
    population: 'rv',
    start_date: '2026-10-26',
    end_date: '2026-10-26',
    pollster: 'YouGov',
    answers: [{choice: 'Approve', pct: 39}, {choice: 'Disapprove', pct: 58}],
    internal: false,
    url: 'https://example.test/vh',
  });
  const pollfinity = fromPollfinity({
    pollster: 'YouGov / The Economist',
    end_date: '2026-10-26',
    sample_size: 1440,
    approve: 39,
    disapprove: 58,
  });
  const {polls, collapsed} = dedupeApprovalPolls([votehub, pollfinity]);
  assert.equal(collapsed, 1);
  assert.equal(polls.length, 1);
  assert.deepEqual(polls[0].sources.sort(), ['pollfinity', 'votehub']);
  assert.ok(polls[0].url);
});

test('canonical pollster aliases share grouping, quality, and dot weights', () => {
  const rows = [
    makePoll({id: 'p1', pollster: 'Alpha', end: '2026-09-02', approve: 41, disapprove: 56}),
    makePoll({id: 'p2', pollster: 'Beta', end: '2026-09-04', approve: 40, disapprove: 57}),
    makePoll({id: 'p3', pollster: 'Gamma', end: '2026-09-06', approve: 41, disapprove: 56}),
    makePoll({id: 'p4', pollster: 'Delta', end: '2026-09-08', approve: 39, disapprove: 58}),
    makePoll({id: 'p5', pollster: 'Epsilon', end: '2026-09-10', approve: 40, disapprove: 57}),
    makePoll({id: 'p6', pollster: 'Zeta', end: '2026-09-12', approve: 38, disapprove: 59}),
    makePoll({id: 'p7', pollster: 'Eta', end: '2026-09-14', approve: 39, disapprove: 58}),
    makePoll({id: 'p8', pollster: 'Emerson College Polling', end: '2026-09-18', approve: 40, disapprove: 57}),
    makePoll({id: 'p9', pollster: 'Emerson', end: '2026-09-20', approve: 41, disapprove: 56}),
  ].map(normalizeApprovalPoll);
  const weighted = weightApprovalPolls(rows, {asOf: '2026-09-30', halfLife: 14, maxAgeDays: 45});
  assert.equal(weighted.effectivePollsters, 8);

  const collapsed = collapseSamePollsterDay([
    normalizeApprovalPoll(makePoll({id: 'e1', pollster: 'Emerson College Polling', end: '2026-09-20', approve: 40, disapprove: 57, population: 'rv', n: 1000})),
    normalizeApprovalPoll(makePoll({id: 'e2', pollster: 'Emerson', end: '2026-09-20', approve: 40, disapprove: 57, population: 'lv', n: 900})),
  ]);
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].population, 'lv');

  const baseline = normalizeApprovalPoll(makePoll({id: 'base', pollster: 'Alpha', end: '2026-09-20', approve: 39, disapprove: 58}));
  const alias = normalizeApprovalPoll(makePoll({id: 'alias', pollster: 'Emerson College Polling', end: '2026-09-20', approve: 40, disapprove: 57}));
  const canonical = normalizeApprovalPoll(makePoll({id: 'canon', pollster: 'Emerson', end: '2026-09-20', approve: 40, disapprove: 57}));
  const withAlias = buildTrumpApproval([baseline, alias], {asOf: '2026-09-30'});
  const withCanonical = buildTrumpApproval([baseline, canonical], {asOf: '2026-09-30'});
  const aliasDot = withAlias.pollHistory.find(row => row[1] === 40)[3];
  const canonicalDot = withCanonical.pollHistory.find(row => row[1] === 40)[3];
  assert.equal(aliasDot, canonicalDot);
});

test('Pollfinity validation rejects invalid ranges and preserves start dates', () => {
  const valid = fromPollfinity({
    pollster: 'Emerson', start_date: '2026-12-08', end_date: '2026-12-10', approve: 40, disapprove: 57,
  });
  assert.equal(valid.startDate, '2026-12-08');
  assert.equal(valid.endDate, '2026-12-10');
  assert.equal(fromPollfinity({pollster: 'Bad', end_date: '2026-12-10', approve: 120, disapprove: 20}), null);
  assert.equal(fromPollfinity({pollster: 'Bad', end_date: '2026-12-10', approve: 40, disapprove: -1}), null);
  assert.equal(fromPollfinity({
    pollster: 'Bad', start_date: '2026-12-11', end_date: '2026-12-10', approve: 40, disapprove: 57,
  }), null);
  assert.equal(fromPollfinity({pollster: 'Bad', end_date: '2999-01-01', approve: 40, disapprove: 57}), null);
});

test('VoteHub approval fetch continues to the second subject URL after a failure', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return new Response('upstream error', {status: 500});
    return new Response(JSON.stringify([{
      id: 'vh-fallback',
      poll_type: 'approval',
      sample_size: 1000,
      population: 'rv',
      start_date: '2026-10-26',
      end_date: '2026-10-26',
      pollster: 'YouGov',
      answers: [{choice: 'Approve', pct: 39}, {choice: 'Disapprove', pct: 58}],
      internal: false,
    }]), {status: 200, headers: {'content-type': 'application/json'}});
  };
  try {
    const report = await fetchVoteHubApprovalPolls();
    assert.equal(calls.length, 2);
    assert.equal(report.fetched, 1);
    assert.equal(report.polls[0].id, 'votehub:vh-fallback');
    assert.equal(report.urlErrors.length, 1);
    assert.match(report.urlErrors[0], /HTTP 500/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('approval collection falls back to last-known-good source polls during an outage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fea-approval-fallback-'));
  const fallbackPath = join(dir, 'trump-approval.json');
  const fallbackPoll = fromVoteHub(makePoll({
    id: 'v1', pollster: 'Alpha', end: '2026-12-01', approve: 40, disapprove: 57,
  }));
  writeFileSync(fallbackPath, JSON.stringify({
    sources: [{
      source: 'votehub',
      sourceUrl: 'https://votehub.com/polls/api/',
      license: 'CC BY 4.0',
      fetched: 1,
      usable: 1,
      polls: [fallbackPoll],
    }],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('upstream down'); };
  try {
    const ingest = await collectApprovalPolls({publishedPath: fallbackPath});
    const report = ingest.reports.find(row => row.source === 'votehub');
    assert.equal(report.fallback, true);
    assert.ok(!report.partial);
    assert.equal(report.usable, 1);
    assert.equal(report.fetched, 1);
    assert.equal(ingest.polls[0].id, 'votehub:v1');
    assert.equal(ingest.errors.find(row => row.source === 'votehub').fallback, true);
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, {recursive: true, force: true});
  }
});

test('published recentPolls fallback is marked partial and rejected by the publication gate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fea-approval-recent-fallback-'));
  const fallbackPath = join(dir, 'trump-approval.json');
  const fallbackPoll = fromVoteHub(makePoll({
    id: 'r1', pollster: 'Beta', end: '2026-12-01', approve: 39, disapprove: 58,
  }));
  writeFileSync(fallbackPath, JSON.stringify({
    sources: [{source: 'votehub', sourceUrl: 'https://votehub.com/polls/api/', license: 'CC BY 4.0', fetched: 900, usable: 900}],
    recentPolls: [{...fallbackPoll, sources: ['votehub']}],
  }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('upstream down'); };
  try {
    const ingest = await collectApprovalPolls({publishedPath: fallbackPath});
    const report = ingest.reports.find(row => row.source === 'votehub');
    assert.equal(report.fallback, true);
    assert.equal(report.partial, true);
    assert.equal(report.fetched, 1);
    assert.equal(report.usable, 1);
    assert.equal(ingest.errors.find(row => row.source === 'votehub').partial, true);
    assert.equal(ingest.polls[0].id, fallbackPoll.id);
    const validation = validateApprovalDataset({sources: ingest.reports});
    assert.equal(validation.ok, false);
    assert.ok(validation.errors.some(error => /partial/.test(error)));
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, {recursive: true, force: true});
  }
});

test('page has net toggle and published data exists', () => {
  const html = readFileSync('polling/trump-approval.html', 'utf8');
  assert.match(html, /Polling averages/);
  assert.match(html, /approval-view-net/);
  assert.match(html, /Net approval/);
  assert.match(html, /polling-freshness\.js/);
  assert.match(html, /Pollfinity/);
  const js = readFileSync('assets/trump-approval.js', 'utf8');
  assert.match(js, /visibility:\s*'hidden'|setAttribute\('visibility', 'hidden'\)/);
  const data = JSON.parse(readFileSync('data/polling/trump-approval.json', 'utf8'));
  assert.ok(data.current.pollCount > 5);
  assert.ok(data.current.enop > 5);
  assert.ok(data.series.length > 10);
  assert.ok((data.sources || []).some(s => s.source === 'votehub'));
  assert.ok((data.sources || []).some(s => s.source === 'pollfinity'));
  assert.ok(data.asOf >= '2026-10-26');
});
