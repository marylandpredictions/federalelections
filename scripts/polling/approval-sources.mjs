// Multi-source Trump approval poll ingest + cross-source dedupe.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const normalize = s => String(s || '')
  .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

// Collapse common house-name variants so the same survey is not double-counted
// when VoteHub and Pollfinity label it differently.
const POLLSTER_ALIASES = new Map(Object.entries({
  yougovtheeconomist: 'yougov',
  economistyougov: 'yougov',
  yougoveconomist: 'yougov',
  theeconomistyougov: 'yougov',
  yougov: 'yougov',
  harvardcapsharrispoll: 'harvardcaps',
  harvardcapsharris: 'harvardcaps',
  harvardcaps: 'harvardcaps',
  harrispoll: 'harvardcaps',
  emersoncollegepolling: 'emerson',
  emersoncollege: 'emerson',
  emerson: 'emerson',
  rmgresearch: 'rmgresearch',
  tippinsights: 'tipp',
  tipp: 'tipp',
  pewresearchcenter: 'pew',
  pewresearch: 'pew',
  pew: 'pew',
  morningconsult: 'morningconsult',
  quinnipiacuniversity: 'quinnipiac',
  quinnipiac: 'quinnipiac',
}));

export function canonicalPollster(name) {
  const key = normalize(name);
  return POLLSTER_ALIASES.get(key) || key;
}

export function isValidIsoDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const ms = Date.parse(`${text}T12:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

export function isFutureDate(value, today = new Date().toISOString().slice(0, 10)) {
  return isValidIsoDate(value) && String(value).slice(0, 10) > today;
}

export function normalizeDateRange(startValue, endValue) {
  const endDate = String(endValue || '').slice(0, 10);
  if (!isValidIsoDate(endDate) || isFutureDate(endDate)) return null;
  const rawStart = String(startValue || '').slice(0, 10);
  if (!rawStart) return {startDate: endDate, endDate};
  if (!isValidIsoDate(rawStart) || rawStart > endDate) return null;
  return {startDate: rawStart, endDate};
}

export function isValidPercentage(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

export function answerPct(answers, want) {
  const hits = (answers || []).filter(a => normalize(a.choice) === want);
  if (hits.length !== 1 || typeof hits[0].pct !== 'number' || !Number.isFinite(hits[0].pct))
    return null;
  if (hits[0].pct < 0 || hits[0].pct > 100) return null;
  return hits[0].pct;
}

function sampleSize(value) {
  const n = Number(String(value ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function populationCode(value, fallback = 'a') {
  const code = String(value || fallback).toLowerCase();
  return ['lv', 'rv', 'a', 'v'].includes(code) ? code : fallback;
}

export function duplicateKey(poll) {
  return [
    canonicalPollster(poll.pollster),
    poll.endDate,
    Math.round(Number(poll.approve)),
    Math.round(Number(poll.disapprove)),
  ].join('|');
}

function scorePoll(poll) {
  return (poll.sampleSize ? 2 : 0) +
    (poll.url ? 2 : 0) +
    (poll.population && poll.population !== 'a' ? 1 : 0) +
    (poll.sourceIds?.length || 1) +
    (poll.id?.startsWith('votehub:') ? 1 : 0);
}

export function dedupeApprovalPolls(polls) {
  const byKey = new Map();
  let collapsed = 0;
  for (const poll of polls) {
    if (!poll) continue;
    const key = duplicateKey(poll);
    const old = byKey.get(key);
    if (!old) {
      byKey.set(key, {
        ...poll,
        sources: [...(poll.sources || [])],
        sourceIds: [...(poll.sourceIds || [poll.id])],
      });
      continue;
    }
    collapsed++;
    const winner = scorePoll(poll) > scorePoll(old) ? poll : old;
    const loser = winner === poll ? old : poll;
    byKey.set(key, {
      ...winner,
      sources: [...new Set([...(old.sources || []), ...(poll.sources || [])])],
      sourceIds: [...new Set([
        ...(old.sourceIds || [old.id]),
        ...(poll.sourceIds || [poll.id]),
      ])],
      sampleSize: winner.sampleSize || loser.sampleSize || null,
      url: winner.url || loser.url || null,
      startDate: winner.startDate || loser.startDate,
      population: winner.population === 'a' && loser.population !== 'a'
        ? loser.population
        : winner.population,
    });
  }
  return {
    polls: [...byKey.values()].sort((a, b) =>
      a.endDate.localeCompare(b.endDate) ||
      canonicalPollster(a.pollster).localeCompare(canonicalPollster(b.pollster))),
    collapsed,
  };
}

export function fromVoteHub(raw) {
  if (!raw || raw.poll_type !== 'approval' || raw.internal) return null;
  const approve = answerPct(raw.answers, 'approve');
  const disapprove = answerPct(raw.answers, 'disapprove');
  if (approve == null || disapprove == null) return null;
  const range = normalizeDateRange(raw.start_date, raw.end_date);
  if (!range) return null;
  const population = populationCode(raw.population, null);
  if (!population) return null;
  return {
    id: `votehub:${raw.id || `${normalize(raw.pollster)}-${range.endDate}`}`,
    pollster: String(raw.pollster || 'Unknown'),
    endDate: range.endDate,
    startDate: range.startDate,
    population,
    sampleSize: sampleSize(raw.sample_size),
    partisan: Boolean(raw.partisan),
    approve,
    disapprove,
    net: approve - disapprove,
    url: raw.url || null,
    sources: ['votehub'],
    sourceIds: [`votehub:${raw.id || `${normalize(raw.pollster)}-${range.endDate}`}`],
  };
}

export function fromPollfinity(raw) {
  if (!raw) return null;
  const approve = Number(raw.approve);
  const disapprove = Number(raw.disapprove);
  if (!isValidPercentage(approve) || !isValidPercentage(disapprove)) return null;
  const range = normalizeDateRange(raw.start_date || raw.startDate, raw.end_date || raw.endDate);
  if (!range) return null;
  const pollster = String(raw.pollster || 'Unknown');
  return {
    id: `pollfinity:${normalize(pollster)}-${range.endDate}-${Math.round(approve)}-${Math.round(disapprove)}`,
    pollster,
    endDate: range.endDate,
    startDate: range.startDate,
    population: populationCode(raw.population, 'a'),
    sampleSize: sampleSize(raw.sample_size),
    partisan: Boolean(raw.partisan),
    approve,
    disapprove,
    net: approve - disapprove,
    url: raw.url || null,
    sources: ['pollfinity'],
    sourceIds: [`pollfinity:${normalize(pollster)}-${range.endDate}`],
  };
}

function reusablePublishedApprovalPoll(raw, source) {
  if (!raw) return null;
  const range = normalizeDateRange(raw.startDate, raw.endDate);
  if (!range) return null;
  const approve = Number(raw.approve);
  const disapprove = Number(raw.disapprove);
  if (!isValidPercentage(approve) || !isValidPercentage(disapprove)) return null;
  const population = populationCode(raw.population, null);
  if (!population) return null;
  const pollster = String(raw.pollster || 'Unknown');
  const id = String(raw.id || `${source}:${normalize(pollster)}-${range.endDate}-${Math.round(approve)}-${Math.round(disapprove)}`);
  return {
    id,
    pollster,
    endDate: range.endDate,
    startDate: range.startDate,
    population,
    sampleSize: sampleSize(raw.sampleSize),
    partisan: Boolean(raw.partisan),
    approve,
    disapprove,
    net: approve - disapprove,
    url: raw.url || null,
    sources: Array.isArray(raw.sources) && raw.sources.length ? [...raw.sources] : [source],
    sourceIds: Array.isArray(raw.sourceIds) && raw.sourceIds.length ? [...raw.sourceIds] : [id],
  };
}

function loadPublishedApprovalFallback(publishedPath, source) {
  if (!publishedPath || !existsSync(publishedPath)) return null;
  try {
    const data = JSON.parse(readFileSync(publishedPath, 'utf8'));
    const report = (data?.sources || []).find(item => item?.source === source) || null;
    const sourcePolls = Array.isArray(report?.polls)
      ? report.polls.map(row => reusablePublishedApprovalPoll(row, source)).filter(Boolean)
      : [];
    if (sourcePolls.length) return {report, polls: sourcePolls, partial: false};
    // Older published files only retained weighted recentPolls. They still prove
    // last-known-good values exist, but the publication gate rejects partial
    // rebuilds so a short recent window can never replace the full dataset.
    const recent = Array.isArray(data?.recentPolls)
      ? data.recentPolls
        .filter(row => Array.isArray(row?.sources) && row.sources.includes(source))
        .map(row => reusablePublishedApprovalPoll(row, source))
        .filter(Boolean)
      : [];
    if (recent.length) return {report, polls: recent, partial: true};
    return null;
  } catch {
    return null;
  }
}

async function fetchJson(url, {timeoutMs = 30000, maxBytes = 8_000_000} = {}) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {accept: 'application/json', 'user-agent': 'FederalElectionsAnalysis/1.0'},
  });
  if (!response.ok) throw Error(`HTTP ${response.status} for ${url}`);
  const body = await response.text();
  if (body.length > maxBytes) throw Error(`Oversized response from ${url}`);
  return JSON.parse(body);
}

export async function fetchVoteHubApprovalPolls() {
  const urls = [
    'https://api.votehub.com/polls?poll_type=approval&subject=trump',
    'https://api.votehub.com/polls?poll_type=approval&subject=donald-trump',
  ];
  const byId = new Map();
  const urlErrors = [];
  for (const url of urls) {
    try {
      const data = await fetchJson(url);
      const rows = Array.isArray(data) ? data : Array.isArray(data.polls) ? data.polls : null;
      if (!rows) {
        urlErrors.push(`${url}: unexpected VoteHub schema`);
        continue;
      }
      for (const row of rows) {
        const poll = fromVoteHub(row);
        if (!poll) continue;
        byId.set(poll.id, poll);
      }
    } catch (error) {
      urlErrors.push(`${url}: ${error.message}`);
    }
  }
  if (!byId.size) {
    throw Error(urlErrors.length ? urlErrors.join('; ') : 'Unexpected VoteHub schema');
  }
  return {
    source: 'votehub',
    sourceUrl: 'https://votehub.com/polls/api/',
    license: 'CC BY 4.0',
    fetched: byId.size,
    polls: [...byId.values()],
    urlErrors,
  };
}

export async function fetchPollfinityApprovalPolls() {
  const data = await fetchJson('https://pollfinity.com/averages.json', {timeoutMs: 20000, maxBytes: 2_000_000});
  const used = data?.tracks?.trump_approval?.polls_used;
  if (!Array.isArray(used)) throw Error('Unexpected Pollfinity schema');
  return {
    source: 'pollfinity',
    sourceUrl: 'https://pollfinity.com/averages.json',
    license: null,
    fetched: used.length,
    polls: used.map(fromPollfinity).filter(Boolean),
    current: data.tracks.trump_approval.current || null,
    lastUpdated: data.tracks.trump_approval.last_updated || null,
  };
}

export async function collectApprovalPolls({publishedPath = resolve(import.meta.dirname, '../../data/polling/trump-approval.json')} = {}) {
  const reports = [];
  const errors = [];
  const all = [];

  for (const [name, fetcher] of [
    ['votehub', fetchVoteHubApprovalPolls],
    ['pollfinity', fetchPollfinityApprovalPolls],
  ]) {
    try {
      const report = await fetcher();
      reports.push({
        source: report.source,
        sourceUrl: report.sourceUrl,
        license: report.license,
        fetched: report.fetched,
        usable: report.polls.length,
        lastUpdated: report.lastUpdated || null,
        polls: report.polls,
        ...(report.urlErrors?.length ? {urlErrors: report.urlErrors} : {}),
      });
      for (const warning of report.urlErrors || []) {
        errors.push({source: name, error: warning, partial: true});
      }
      all.push(...report.polls);
    } catch (error) {
      const fallback = loadPublishedApprovalFallback(publishedPath, name);
      if (fallback) {
        errors.push({
          source: name,
          error: error.message,
          fallback: true,
          ...(fallback.partial ? {partial: true} : {}),
        });
        reports.push({
          source: name,
          sourceUrl: fallback.report?.sourceUrl || null,
          license: fallback.report?.license || null,
          fetched: fallback.partial
            ? fallback.polls.length
            : (fallback.report?.fetched ?? fallback.polls.length),
          usable: fallback.polls.length,
          lastUpdated: fallback.report?.lastUpdated || null,
          polls: fallback.polls,
          fallback: true,
          ...(fallback.partial ? {partial: true} : {}),
          error: error.message,
        });
        all.push(...fallback.polls);
      } else {
        errors.push({source: name, error: error.message});
      }
    }
  }

  if (!all.length) throw Error(`No approval polls collected (${errors.map(e => e.error).join('; ')})`);
  const {polls, collapsed} = dedupeApprovalPolls(all);
  return {
    polls,
    collapsed,
    reports,
    errors,
    sources: reports.map(r => r.source),
  };
}
