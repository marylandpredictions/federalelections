// Multi-source generic congressional ballot ingest + cross-source dedupe.
import { resolve } from "node:path";
import {
  canonicalPollster,
  answerPct,
  isValidPercentage,
  normalizeDateRange,
} from "./approval-sources.mjs";
import { loadPublishedSourceReport } from "./source-fallback.mjs";

const normalize = (s) => String(s || "")
  .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .toLowerCase().replace(/[^a-z0-9]/g, "");

function sampleSize(value) {
  const n = Number(String(value ?? "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function populationCode(value, fallback = "a") {
  const p = String(value || "").toLowerCase();
  if (p === "lv" || p === "likely" || p === "likely voters") return "lv";
  if (p === "rv" || p === "registered" || p === "registered voters") return "rv";
  if (p === "v" || p === "voters") return "v";
  if (p === "a" || p === "adults" || p === "all") return "a";
  return fallback;
}

function demRepFromAnswers(answers) {
  const dem = answerPct(answers, "dem")
    ?? answerPct(answers, "democrat")
    ?? answerPct(answers, "democrats")
    ?? answerPct(answers, "d");
  const rep = answerPct(answers, "rep")
    ?? answerPct(answers, "republican")
    ?? answerPct(answers, "republicans")
    ?? answerPct(answers, "gop")
    ?? answerPct(answers, "r");
  if (dem == null || rep == null) return null;
  return { dem, rep };
}

async function fetchJson(url, { timeoutMs = 30000, maxBytes = 8_000_000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`Response too large (${buf.length})`);
    return JSON.parse(buf.toString("utf8"));
  } finally {
    clearTimeout(timer);
  }
}

export function fromVoteHubGeneric(raw) {
  if (!raw || raw.poll_type !== "generic-ballot" || raw.internal) return null;
  const range = normalizeDateRange(raw.start_date, raw.end_date);
  if (!range) return null;
  const parties = demRepFromAnswers(raw.answers);
  if (!parties) return null;
  const population = populationCode(raw.population, "a");
  const id = `votehub:${raw.id || `${normalize(raw.pollster)}-${range.endDate}`}`;
  return {
    id,
    pollster: String(raw.pollster || "Unknown"),
    endDate: range.endDate,
    startDate: range.startDate,
    population,
    sampleSize: sampleSize(raw.sample_size),
    partisan: Boolean(raw.partisan),
    dem: parties.dem,
    rep: parties.rep,
    margin: parties.dem - parties.rep,
    url: raw.url || null,
    sources: ["votehub"],
    sourceIds: [id],
  };
}

export function fromPollfinityGeneric(raw) {
  if (!raw) return null;
  const range = normalizeDateRange(
    raw.start_date || raw.startDate,
    raw.end_date || raw.endDate,
  );
  if (!range) return null;
  const dem = Number(raw.dem ?? raw.democrat ?? raw.Dem);
  const rep = Number(raw.rep ?? raw.republican ?? raw.Rep);
  if (!isValidPercentage(dem) || !isValidPercentage(rep)) return null;
  const pollster = String(raw.pollster || raw.firm || "Unknown");
  return {
    id: `pollfinity:${normalize(pollster)}-${range.endDate}-${Math.round(dem)}-${Math.round(rep)}`,
    pollster,
    endDate: range.endDate,
    startDate: range.startDate,
    population: populationCode(raw.population, "a"),
    sampleSize: sampleSize(raw.sample_size || raw.sampleSize),
    partisan: Boolean(raw.partisan),
    dem,
    rep,
    margin: dem - rep,
    url: raw.url || null,
    sources: ["pollfinity"],
    sourceIds: [`pollfinity:${normalize(pollster)}-${range.endDate}`],
  };
}

function reusablePublishedGenericPoll(raw, source) {
  if (!raw) return null;
  const range = normalizeDateRange(raw.startDate, raw.endDate);
  if (!range) return null;
  const dem = Number(raw.dem);
  const rep = Number(raw.rep);
  if (!isValidPercentage(dem) || !isValidPercentage(rep)) return null;
  const pollster = String(raw.pollster || "Unknown");
  const population = populationCode(raw.population, "a");
  const id = String(raw.id || `${source}:${normalize(pollster)}-${range.endDate}-${Math.round(dem)}-${Math.round(rep)}`);
  return {
    id,
    pollster,
    endDate: range.endDate,
    startDate: range.startDate,
    population,
    sampleSize: sampleSize(raw.sampleSize),
    partisan: Boolean(raw.partisan),
    dem,
    rep,
    margin: dem - rep,
    url: raw.url || null,
    sources: Array.isArray(raw.sources) && raw.sources.length ? [...raw.sources] : [source],
    sourceIds: Array.isArray(raw.sourceIds) && raw.sourceIds.length ? [...raw.sourceIds] : [id],
  };
}

export function dedupeGenericBallotPolls(polls) {
  const byKey = new Map();
  let collapsed = 0;
  for (const poll of polls) {
    const key = [
      canonicalPollster(poll.pollster),
      poll.endDate,
      Math.round(poll.dem * 10) / 10,
      Math.round(poll.rep * 10) / 10,
    ].join("|");
    const old = byKey.get(key);
    if (!old) {
      byKey.set(key, { ...poll, sources: [...(poll.sources || [])], sourceIds: [...(poll.sourceIds || [])] });
      continue;
    }
    collapsed += 1;
    const sources = new Set([...(old.sources || []), ...(poll.sources || [])]);
    const sourceIds = new Set([...(old.sourceIds || []), ...(poll.sourceIds || [])]);
    const preferVoteHub = (poll.id?.startsWith("votehub:") ? 1 : 0) - (old.id?.startsWith("votehub:") ? 1 : 0);
    const keep = preferVoteHub > 0 ? poll : preferVoteHub < 0 ? old
      : (poll.sampleSize || 0) > (old.sampleSize || 0) ? poll : old;
    byKey.set(key, {
      ...keep,
      sources: [...sources],
      sourceIds: [...sourceIds],
    });
  }
  return { polls: [...byKey.values()], collapsed };
}

export async function fetchVoteHubGenericBallotPolls() {
  const data = await fetchJson("https://api.votehub.com/polls?poll_type=generic-ballot", {
    timeoutMs: 45000,
    maxBytes: 12_000_000,
  });
  const rows = data?.polls || data;
  if (!Array.isArray(rows)) throw new Error("Unexpected VoteHub schema");
  const byId = new Map();
  for (const row of rows) {
    const poll = fromVoteHubGeneric(row);
    if (poll) byId.set(poll.id, poll);
  }
  if (!byId.size) throw new Error("Unexpected VoteHub schema");
  return {
    source: "votehub",
    sourceUrl: "https://votehub.com/polls/api/",
    license: "CC BY 4.0",
    fetched: rows.length,
    usable: byId.size,
    polls: [...byId.values()],
  };
}

export async function fetchPollfinityGenericBallotPolls() {
  const data = await fetchJson("https://pollfinity.com/averages.json", { timeoutMs: 20000, maxBytes: 2_000_000 });
  const used = data?.tracks?.generic_ballot?.polls_used;
  if (!Array.isArray(used)) throw new Error("Unexpected Pollfinity schema");
  const polls = used.map(fromPollfinityGeneric).filter(Boolean);
  return {
    source: "pollfinity",
    sourceUrl: "https://pollfinity.com/averages.json",
    fetched: used.length,
    usable: polls.length,
    polls,
    current: data.tracks.generic_ballot.current || null,
    lastUpdated: data.tracks.generic_ballot.last_updated || null,
  };
}

export async function collectGenericBallotPolls({ publishedPath = resolve(import.meta.dirname, "../../data/polling/generic-ballot.json") } = {}) {
  const reports = [];
  const errors = [];
  const all = [];
  for (const [name, fn] of [
    ["votehub", fetchVoteHubGenericBallotPolls],
    ["pollfinity", fetchPollfinityGenericBallotPolls],
  ]) {
    try {
      const report = await fn();
      reports.push({ ...report, polls: report.polls.map((poll) => ({ ...poll })) });
      all.push(...report.polls);
    } catch (err) {
      const message = String(err.message || err);
      const fallback = loadPublishedSourceReport(publishedPath, name);
      const fallbackPolls = fallback
        ? (fallback.polls || []).map((row) => reusablePublishedGenericPoll(row, name)).filter(Boolean)
        : [];
      if (fallbackPolls.length) {
        errors.push({ source: name, error: message, fallback: true });
        reports.push({
          source: name,
          sourceUrl: fallback.sourceUrl || null,
          license: fallback.license || null,
          fetched: fallback.fetched ?? fallback.polls.length,
          usable: fallbackPolls.length,
          polls: fallbackPolls,
          current: fallback.current || null,
          lastUpdated: fallback.lastUpdated || null,
          fallback: true,
          error: message,
        });
        all.push(...fallbackPolls);
      } else {
        errors.push({ source: name, error: message });
      }
    }
  }
  if (!all.length) throw new Error(`No generic-ballot polls collected (${errors.map((e) => e.error).join("; ")})`);
  const { polls, collapsed } = dedupeGenericBallotPolls(all);
  return {
    polls,
    collapsed,
    reports,
    errors,
    sources: reports.map((r) => r.source),
  };
}
