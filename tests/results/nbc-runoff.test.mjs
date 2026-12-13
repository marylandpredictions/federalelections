import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseNbcRunoff, NbcProvider} from '../../scripts/results/nbc-provider.mjs';

const catalogue = JSON.parse(readFileSync('data/election-night-races.json', 'utf8')).races
  .filter((r) => r.id.endsWith('-runoff'));
const sources = JSON.parse(readFileSync('data/results-provider.json', 'utf8')).sources
  .filter((s) => s.format === 'nbc-state-runoff-v1');

function fixture(district) {
  const raceId = `2026-12-12W~LA00${district}~H`;
  const candidates = district === 5
    ? [
        {code: 1, name: 'Gabe Firment', party: 'gop', votes: 5857, percentVote: 53.1, isIncumbent: false},
        {code: 2, name: 'Patricia Moore', party: 'dem', votes: 5172, percentVote: 46.9, isIncumbent: false},
      ]
    : [
        {code: 3, name: 'Blake Miguez', party: 'gop', votes: 26455, percentVote: 53.8, isIncumbent: false},
        {code: 4, name: 'Chauna Banks', party: 'dem', votes: 22757, percentVote: 46.2, isIncumbent: false},
      ];
  const local = catalogue.find((r) => r.id === `house-LA-${district}-runoff`);
  const areas = (local.counties || []).map((county, i) => ({
    name: county.name,
    percentIn: i ? 10 : 26.2,
    votes: i ? 0 : candidates.reduce((n, c) => n + c.votes, 0),
    candidates: candidates.map((c) => ({...c, votes: i ? 0 : c.votes, percentVote: i ? 0 : c.percentVote})),
  }));
  return {
    brand: 'news',
    currentTime: '2026-12-13T02:00:00.000Z',
    isRunoff: true,
    enableLivePreview: false,
    electionSeason: '2026',
    electionType: 'general',
    electionDate: '2026-12-12',
    stateAbbr: 'LA',
    clientUrl: `https://www.nbcnews.com/politics/2026-elections/louisiana-us-house-district-${district}-runoff-results`,
    races: [{
      electionDate: '2026-12-12',
      summary: {
        raceId,
        officeName: 'U.S. House',
        district,
        electionTypeCode: 'W',
        percentIn: district === 5 ? 6.2 : 27.3,
        votes: candidates.reduce((n, c) => n + c.votes, 0),
        candidates,
      },
      areas,
    }],
  };
}

test('LA runoff Firecracker feeds parse into standalone race files with county FIPS', () => {
  for (const district of [5, 6]) {
    const source = sources.find((s) => s.races[0].feaRaceId === `house-LA-${district}-runoff`);
    const [row] = parseNbcRunoff(fixture(district), source, catalogue);
    assert.equal(row.id, `house-LA-${district}-runoff`);
    assert.equal(row.electionDate, '2026-12-12');
    assert.equal(row.providerScope, 'state-runoff');
    assert.ok(row.candidates.every((c) => Number(c.votes) > 0));
    assert.equal(row.counties.length, catalogue.find((r) => r.id === row.id).counties.length);
    assert.ok(row.counties.every((c) => /^\d{5}$/.test(c.fips)));
    assert.equal(row.counties[0].candidates.reduce((n, c) => n + c.votes, 0), row.candidates.reduce((n, c) => n + c.votes, 0));
    assert.equal(row.providerCall, null);
    assert.equal(row.providerCallVerified, false);
  }
});

test('LA runoff feeds accept verified NBC Decision Desk P/W projections', () => {
  for (const district of [5, 6]) {
    const source = sources.find((s) => s.races[0].feaRaceId === `house-LA-${district}-runoff`);
    const data = fixture(district);
    data.races[0].summary.callStatusCode = 'P';
    data.races[0].summary.candidates = data.races[0].summary.candidates.map((c, i) => ({
      ...c,
      isWinner: i === 0,
    }));
    const [row] = parseNbcRunoff(data, source, catalogue);
    assert.equal(row.providerCallVerified, true);
    assert.equal(row.providerCall?.provider, 'NBC');
    assert.equal(row.providerCall?.status, 'projected');
    assert.equal(row.providerCall?.candidate, row.candidates[0].name);
    assert.ok(row.candidates.every((c) => c.isWinner === false && c.winner === false));
  }
});

test('Runoff parser rejects general-election dates and missing runoff flag', () => {
  const source = sources[0];
  const badDate = fixture(5);
  badDate.electionDate = '2026-11-03';
  badDate.races[0].electionDate = '2026-11-03';
  assert.throws(() => parseNbcRunoff(badDate, source, catalogue));
  const notRunoff = fixture(5);
  notRunoff.isRunoff = false;
  assert.throws(() => parseNbcRunoff(notRunoff, source, catalogue));
});

test('NbcProvider accepts confirmed runoff state endpoints', async () => {
  const payloads = Object.fromEntries(sources.map((s) => {
    const district = s.races[0].feaRaceId.includes('LA-5') ? 5 : 6;
    return [s.url, fixture(district)];
  }));
  const provider = new NbcProvider({
    sources,
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      headers: {get: () => null},
      text: async () => JSON.stringify(payloads[String(url)]),
    }),
  });
  const rows = await provider.fetchResults(catalogue);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.id).sort(), ['house-LA-5-runoff', 'house-LA-6-runoff']);
});
