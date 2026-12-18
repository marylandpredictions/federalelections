import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  publishPollingDataset,
  validatePollingDataset,
} from '../../scripts/polling/publication-gate.mjs';
import { collectPrimaryPolls, fromPollfinityPrimary, fromVoteHubPrimary } from '../../scripts/polling/primary-sources.mjs';

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('published polling datasets pass validation and DPI matches the generic ballot climate', () => {
  const approval = readJson('data/polling/trump-approval.json');
  const generic = readJson('data/polling/generic-ballot.json');
  const primary = readJson('data/polling/2028-primary.json');
  const dpi = readJson('data/dpi/index-v2.json');

  for (const [kind, data] of [['approval', approval], ['generic', generic], ['primary', primary]]) {
    const result = validatePollingDataset(kind, data);
    assert.equal(result.ok, true, `${kind}: ${result.errors.join('; ')}`);
  }
  assert.ok(approval.current.pollCount >= 8);
  assert.ok(generic.current.pollCount >= 8);
  assert.equal(dpi.nationalClimate.margin, generic.current.margin);
  assert.equal(dpi.nationalClimate.asOf, generic.asOf);
});

test('degraded Pollfinity-only outage builds are rejected by the publication gate', () => {
  const approvalPrevious = readJson('data/polling/trump-approval.json');
  const genericPrevious = readJson('data/polling/generic-ballot.json');
  const primaryPrevious = readJson('data/polling/2028-primary.json');
  const approval = clone(approvalPrevious);
  const generic = clone(genericPrevious);
  const primary = clone(primaryPrevious);

  approval.current.pollCount = 16;
  approval.current.effectivePollsters = 10;
  approval.current.enop = 5.46;
  approval.coverage.usablePolls = 16;
  approval.series = approval.series.slice(0, 17);
  approval.pollHistory = approval.pollHistory.slice(0, 16);
  approval.recentPolls = approval.recentPolls.slice(0, 10);
  approval.sources = approval.sources.filter((source) => source.source === 'pollfinity');
  const approvalCheck = validatePollingDataset('approval', approval, { previous: approvalPrevious });
  assert.equal(approvalCheck.ok, false);
  assert.ok(approvalCheck.errors.some((error) => /votehub/.test(error)));

  generic.current = {
    dem: 49,
    rep: 37,
    margin: 12,
    pollCount: 1,
    effectivePollsters: 1,
    enop: 1.05,
    halfLife: 45,
    maxAgeDays: 180,
    latestPoll: '2026-12-10',
  };
  generic.coverage.usablePolls = 1;
  generic.series = [];
  generic.pollHistory = [];
  generic.recentPolls = generic.recentPolls.slice(0, 1);
  generic.sources = generic.sources.filter((source) => source.source === 'pollfinity');
  const genericCheck = validatePollingDataset('generic', generic, { previous: genericPrevious });
  assert.equal(genericCheck.ok, false);
  assert.ok(genericCheck.errors.some((error) => /series/.test(error)));
  assert.ok(genericCheck.errors.some((error) => /votehub/.test(error)));

  primary.sources = primary.sources.filter((source) => source.source !== 'votehub');
  primary.coverage.sourceErrors = [{ source: 'votehub', error: 'HTTP 500' }];
  const primaryCheck = validatePollingDataset('primary', primary, { previous: primaryPrevious });
  assert.equal(primaryCheck.ok, false);
  assert.ok(primaryCheck.errors.some((error) => /votehub/.test(error)));
});

test('publication gate preserves the existing published file when a candidate is degraded', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fea-publication-gate-'));
  const outPath = join(dir, 'generic-ballot.json');
  const good = readJson('data/polling/generic-ballot.json');
  writeFileSync(outPath, JSON.stringify(good, null, 2) + '\n');
  const before = readFileSync(outPath, 'utf8');

  const bad = clone(good);
  bad.current.pollCount = 1;
  bad.series = [];
  bad.sources = bad.sources.filter((source) => source.source === 'pollfinity');
  const blocked = publishPollingDataset('generic', bad, outPath);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.written, false);
  assert.equal(blocked.previousPreserved, true);
  assert.equal(readFileSync(outPath, 'utf8'), before);

  const updated = clone(good);
  updated.builtAt = new Date().toISOString();
  const published = publishPollingDataset('generic', updated, outPath);
  assert.equal(published.ok, true);
  assert.equal(published.written, true);
  assert.equal(JSON.parse(readFileSync(outPath, 'utf8')).builtAt, updated.builtAt);
  rmSync(dir, { recursive: true, force: true });
});

test('primary parsers validate date ranges and do not assume Pollfinity population is likely voters', () => {
  const pollfinity = fromPollfinityPrimary({
    pollster: 'Emerson',
    party: 'D',
    start_date: '2026-12-08',
    end_date: '2026-12-10',
    answers: [{name: 'Kamala Harris', pct: 30}, {name: 'Gavin Newsom', pct: 20}],
  }, 'D');
  assert.equal(pollfinity.startDate, '2026-12-08');
  assert.equal(pollfinity.endDate, '2026-12-10');
  assert.equal(pollfinity.population, 'a');

  assert.equal(fromPollfinityPrimary({
    pollster: 'Bad', party: 'D', start_date: '2026-12-11', end_date: '2026-12-10',
    answers: [{name: 'Kamala Harris', pct: 30}, {name: 'Gavin Newsom', pct: 20}],
  }, 'D'), null);
  assert.equal(fromPollfinityPrimary({
    pollster: 'Bad', party: 'D', end_date: '2999-01-01',
    answers: [{name: 'Kamala Harris', pct: 30}, {name: 'Gavin Newsom', pct: 20}],
  }, 'D'), null);
  assert.equal(fromVoteHubPrimary({
    id: 'vh-bad', poll_type: 'presidential-primary', subject: 'Democratic',
    pollster: 'Bad', end_date: '2999-01-01', population: 'lv',
    answers: [{choice: 'Kamala Harris', pct: 30}, {choice: 'Gavin Newsom', pct: 20}],
  }), null);

  const votehub = fromVoteHubPrimary({
    id: '', poll_type: 'presidential-primary', subject: 'Democratic', pollster: 'YouGov',
    start_date: '2026-12-08', end_date: '2026-12-10', population: 'lv',
    answers: [{choice: 'Kamala Harris', pct: 30}, {choice: 'Gavin Newsom', pct: 20}],
  });
  assert.equal(votehub.startDate, '2026-12-08');
  assert.ok(votehub.id.startsWith('votehub:yougov-2026-12-10-D'));
});

test('primary ingest falls back to published source rows when all live feeds fail', async () => {
  const result = await collectPrimaryPolls({
    fetchers: {
      votehub: async () => { throw new Error('HTTP 500'); },
      pollfinity: async () => { throw new Error('HTTP 500'); },
      wikipedia: async () => { throw new Error('HTTP 500'); },
    },
  });
  assert.ok(result.polls.length >= 200);
  assert.ok(result.polls.some((poll) => (poll.sources || []).includes('votehub')));
  assert.ok(result.polls.some((poll) => (poll.sources || []).includes('wikipedia')));
  const votehub = result.reports.find((report) => report.source === 'votehub');
  const wikipedia = result.reports.find((report) => report.source === 'wikipedia');
  assert.equal(votehub.fallback, true);
  assert.ok(votehub.usable >= 100);
  assert.equal(wikipedia.fallback, true);
  assert.ok(result.errors.filter((error) => error.source !== 'pollfinity')
    .every((error) => error.fallback === true));
  assert.ok(result.errors.some((error) => error.source === 'pollfinity' && !error.fallback));
});

test('publishing workflows do not cancel each other, overlap approval ownership, or skip tests/staging', () => {
  const pollingWorkflow = readFileSync('.github/workflows/daily-polling-averages.yml', 'utf8');
  const approvalWorkflow = readFileSync('.github/workflows/daily-trump-approval.yml', 'utf8');
  const forecastWorkflow = readFileSync('.github/workflows/daily-forecast.yml', 'utf8');
  const pollingGroup = pollingWorkflow.match(/group:\s*(\S+)/)?.[1];
  const approvalGroup = approvalWorkflow.match(/group:\s*(\S+)/)?.[1];
  assert.ok(pollingGroup);
  assert.equal(approvalGroup, pollingGroup, 'manual approval fallback must serialize with scheduled polling');
  assert.match(pollingWorkflow, /cancel-in-progress:\s*false/);
  assert.match(pollingWorkflow, /tests\/results\/polling-reliability\.test\.mjs/);
  assert.match(pollingWorkflow, /data\/polling\/generic-ballot\.json/);
  assert.match(pollingWorkflow, /data\/dpi/);
  assert.doesNotMatch(approvalWorkflow, /\bschedule:/);
  assert.match(approvalWorkflow, /cancel-in-progress:\s*false/);
  assert.match(approvalWorkflow, /tests\/results\/polling-reliability\.test\.mjs/);
  assert.match(approvalWorkflow, /data\/polling\/trump-approval\.json data\/polling\/2028-primary\.json data\/polling\/generic-ballot\.json data\/dpi/);
  assert.doesNotMatch(forecastWorkflow, /build:trump-approval/);
  assert.doesNotMatch(forecastWorkflow, /data\/polling\/trump-approval\.json/);
});
