import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const {orderCandidates, compareCandidates, hasReportedVotes} = createRequire(import.meta.url)('../../assets/candidate-order.js');

test('With votes, candidates sort by vote total then percent then name', () => {
  const rows = orderCandidates([
    {name: 'Zoe', party: 'D', votes: 10, percent: 40},
    {name: 'Adam', party: 'R', votes: 20, percent: 50},
    {name: 'Mia', party: 'I', votes: 20, percent: 55},
  ]);
  assert.deepEqual(rows.map((c) => c.name), ['Mia', 'Adam', 'Zoe']);
});

test('Without votes, Dem and GOP lock the top slots alphabetically, then others alphabetically', () => {
  const rows = orderCandidates([
    {name: 'Zed Independent', party: 'I', votes: 0},
    {name: 'Zoe Democrat', partyCode: 'D', votes: 0},
    {name: 'Adam Republican', party: 'Republican', votes: 0},
    {name: 'Bea Green', party: 'G', votes: 0},
  ]);
  assert.deepEqual(rows.map((c) => c.name), [
    'Adam Republican',
    'Zoe Democrat',
    'Bea Green',
    'Zed Independent',
  ]);
  assert.equal(hasReportedVotes(rows), false);
});

test('Compare helper keeps major-party candidates ahead of third parties when quiet', () => {
  assert.ok(compareCandidates({name: 'A', party: 'D'}, {name: 'B', party: 'I'}, {live: false}) < 0);
  assert.ok(compareCandidates({name: 'B', party: 'R'}, {name: 'A', party: 'D'}, {live: false}) > 0);
});

test('Results UI re-exports orderCandidates', () => {
  const require = createRequire(import.meta.url);
  require('../../assets/candidate-order.js');
  const ui = require('../../assets/results-ui.js');
  assert.equal(typeof ui.orderCandidates, 'function');
  assert.deepEqual(
    ui.orderCandidates([{name: 'B', party: 'I', votes: 1}, {name: 'A', party: 'D', votes: 5}]).map((c) => c.name),
    ['A', 'B']
  );
});

test('Party tags read GOP / DEM / IND beside candidate names', () => {
  const require = createRequire(import.meta.url);
  const {partyTag} = require('../../assets/candidate-order.js');
  assert.equal(partyTag({name: 'Paul LePage', partyCode: 'R'}), 'GOP');
  assert.equal(partyTag({name: 'Matthew Dunlap', party: 'Democratic'}), 'DEM');
  assert.equal(partyTag({name: 'Bill Hill', partyCode: 'NP'}), 'IND');
  assert.equal(partyTag({name: 'Jim McDermott', partyCode: 'L'}), 'LIB');
  assert.equal(partyTag({name: 'Total Write-ins', partyCode: 'O'}), '');
  const ui = require('../../assets/results-ui.js');
  assert.equal(ui.partyTagHtml({name: 'A', partyCode: 'R'}), '<span class="candidate-party-tag" data-party-tag="GOP">GOP</span>');
});

test('Third parties get their own tag and are never shown as IND', () => {
  const require = createRequire(import.meta.url);
  const {partyTag, partyName, partyColor, partyKey} = require('../../assets/candidate-order.js');
  assert.equal(partyTag({name: 'David J. Else', partyCode: 'LMN', party: 'Legal Marijuana Now Party'}), 'LMN');
  assert.equal(partyTag({name: 'Macey Budke', partyCode: 'NWK'}), 'NWP');
  assert.equal(partyTag({name: 'A', partyCode: 'C', partyLabels: ['Constitution Party']}), 'CST');
  assert.equal(partyTag({name: 'A', party: 'Green'}), 'GRN');
  assert.equal(partyTag({name: 'A', party: 'Independent American Party'}), 'IAP');
  assert.equal(partyTag({name: 'A', party: 'Independent'}), 'IND');
  assert.equal(partyTag({name: 'A', partyCode: 'UNA'}), 'IND');
  assert.equal(partyTag({name: 'A', party: 'Democratic, Working Families Party'}), 'DEM');
  assert.equal(partyTag({name: 'A', partyCode: 'R', partyLabels: ['Republican', 'Conservative Party']}), 'GOP');
  assert.equal(partyName({partyCode: 'LMN'}), 'Legal Marijuana Now');
  assert.equal(partyColor({partyCode: 'L'}), '#d6a400');
  assert.equal(partyColor({partyCode: 'GRN'}), '#2fa55a');
  assert.equal(partyColor({partyCode: 'R'}), null);
  assert.equal(partyKey({partyCode: 'DFL'}), 'D');
  for (const party of ['Freedom Party of Atlantis', 'Pirate', 'XYZ']) {
    const tag = partyTag({name: 'A', party});
    assert.ok(tag && tag !== 'IND', `${party} -> ${tag}`);
  }
  assert.match(partyColor({party: 'Freedom Party of Atlantis'}), /^#[0-9a-f]{6}$/i);
});

test('Third-party tags carry their name and color in markup', () => {
  const require = createRequire(import.meta.url);
  require('../../assets/candidate-order.js');
  const ui = require('../../assets/results-ui.js');
  const html = ui.partyTagHtml({name: 'David J. Else', partyCode: 'LMN'});
  assert.match(html, /data-party-tag="LMN"/);
  assert.match(html, /title="Legal Marijuana Now"/);
  assert.match(html, /--party-tag-color:#0f9b8e/);
  assert.equal(ui.partyTagHtml({name: 'Total Write-ins', partyCode: 'O'}), '');
});
