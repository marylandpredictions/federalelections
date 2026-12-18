// Build FEA 2026 generic congressional ballot average from public poll feeds.
import { pathToFileURL } from "url";
import {
  canonicalPollster,
  isValidIsoDate,
  isValidPercentage,
} from "./approval-sources.mjs";
import { collectGenericBallotPolls } from "./generic-ballot-sources.mjs";
import { publishPollingDataset } from "./publication-gate.mjs";
import {
  POPULATION_WEIGHT,
  POPULATION_RANK,
  ageDays,
  eachDay,
  chooseHalfLife,
  chooseMaxAgeDays,
  sampleSizeWeight,
  pollsterQuality,
} from "./weighting.mjs";

export const GENERIC_BALLOT_METHOD =
  "FEA builds this average from public generic-ballot polls (VoteHub, CC BY 4.0, plus Pollfinity’s "
  + "list when available). Duplicate surveys are collapsed once. Newer polls weigh more; a firm that "
  + "polls often cannot dominate through volume alone. Likely-voter samples beat registered voters "
  + "and adults when the same release reports more than one. Internals are out. ENOP is how many "
  + "pollsters effectively drive the number. This is FEA’s average, not VoteHub’s or Pollfinity’s "
  + "headline. Party favorability is not published here — those feeds are not multi-pollster.";

function pollDotWeight(poll) {
  return sampleSizeWeight(poll.sampleSize)
    * (POPULATION_WEIGHT[poll.population] || 1)
    * pollsterQuality(canonicalPollster(poll.pollster));
}

export function collapseSamePollsterDay(rows) {
  const byKey = new Map();
  for (const row of rows) {
    const key = `${canonicalPollster(row.pollster)}|${row.endDate}`;
    const old = byKey.get(key);
    if (!old
      || (POPULATION_RANK[row.population] || 0) > (POPULATION_RANK[old.population] || 0)
      || ((POPULATION_RANK[row.population] || 0) === (POPULATION_RANK[old.population] || 0)
        && (row.sampleSize || 0) > (old.sampleSize || 0))) {
      byKey.set(key, row);
    }
  }
  return [...byKey.values()];
}

export function weightGenericBallotPolls(rows, { asOf, maxAgeDays, halfLife } = {}) {
  const keyFn = (p) => canonicalPollster(p.pollster);
  const life = halfLife ?? chooseHalfLife(rows, asOf, keyFn);
  const windowDays = maxAgeDays ?? chooseMaxAgeDays(rows, asOf, keyFn);
  const eligible = rows.filter((p) => {
    const age = ageDays(asOf, p.endDate);
    return age >= 0 && age <= windowDays;
  });
  if (!eligible.length) return null;

  const byPollster = new Map();
  for (const poll of eligible) {
    const key = canonicalPollster(poll.pollster);
    if (!byPollster.has(key)) byPollster.set(key, []);
    byPollster.get(key).push(poll);
  }

  let weightSum = 0;
  let weightedDem = 0;
  let weightedRep = 0;
  let weightedMargin = 0;
  let weightedSquare = 0;
  let enop = 0;
  const weighted = [];

  for (const [pollsterKey, group] of [...byPollster.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ordered = [...group].sort((a, b) => b.endDate.localeCompare(a.endDate) || a.id.localeCompare(b.id));
    const latestAge = Math.max(0, ageDays(asOf, ordered[0].endDate));
    const pollsterRecency = Math.pow(0.5, latestAge / life);
    const partisanWeight = ordered.some((p) => p.partisan) ? 0.78 : 1;
    const quality = pollsterQuality(pollsterKey);
    const pollsterRaw = pollsterRecency * partisanWeight * quality;
    if (pollsterRaw <= 0) continue;
    enop += pollsterRaw;

    let innerSum = 0;
    const inner = [];
    for (const poll of ordered) {
      const age = Math.max(0, ageDays(asOf, poll.endDate));
      const w = Math.pow(0.5, age / life)
        * sampleSizeWeight(poll.sampleSize)
        * (POPULATION_WEIGHT[poll.population] || 1);
      innerSum += w;
      inner.push({ poll, w });
    }
    if (!innerSum) continue;

    for (const { poll, w } of inner) {
      const share = w / innerSum;
      const weight = pollsterRaw * share;
      weightSum += weight;
      weightedDem += poll.dem * weight;
      weightedRep += poll.rep * weight;
      weightedMargin += poll.margin * weight;
      weightedSquare += poll.margin * poll.margin * weight;
      weighted.push({
        ...poll,
        weight,
        ageDays: Math.max(0, ageDays(asOf, poll.endDate)),
        pollsterWeight: pollsterRaw,
      });
    }
  }

  if (!weightSum) return null;
  const dem = weightedDem / weightSum;
  const rep = weightedRep / weightSum;
  const margin = weightedMargin / weightSum;
  const disagreement = Math.sqrt(Math.max(0, weightedSquare / weightSum - margin * margin));
  return {
    dem,
    rep,
    margin,
    disagreement,
    pollCount: weighted.length,
    effectivePollsters: byPollster.size,
    enop,
    halfLife: life,
    maxAgeDays: windowDays,
    totalWeight: weightSum,
    latestPoll: weighted.map((p) => p.endDate).sort().at(-1),
    polls: weighted.sort((a, b) => b.endDate.localeCompare(a.endDate) || b.weight - a.weight),
  };
}

function isValidGenericPoll(poll) {
  if (!poll || typeof poll !== "object") return false;
  if (!isValidIsoDate(poll.endDate)) return false;
  if (poll.startDate && (!isValidIsoDate(String(poll.startDate).slice(0, 10)) || String(poll.startDate).slice(0, 10) > poll.endDate)) return false;
  if (!isValidPercentage(poll.dem) || !isValidPercentage(poll.rep)) return false;
  return String(poll.population || "").toLowerCase() in POPULATION_WEIGHT;
}

export function buildGenericBallot(rawPolls, { asOf, ingest = null } = {}) {
  const polls = collapseSamePollsterDay(rawPolls.filter(isValidGenericPoll))
    .sort((a, b) => a.endDate.localeCompare(b.endDate) || a.id.localeCompare(b.id));
  if (!polls.length) throw new Error("No usable generic-ballot polls");
  const latest = polls.at(-1).endDate;
  const first = polls[0].endDate;
  const currentAsOf = asOf && asOf >= first && asOf <= latest ? asOf : latest;
  const current = weightGenericBallotPolls(polls, { asOf: currentAsOf });
  if (!current) throw new Error("Unable to form current generic-ballot average");

  const series = [];
  let lastGood = null;
  for (const day of eachDay(first, currentAsOf)) {
    const point = weightGenericBallotPolls(polls, { asOf: day });
    if (point && point.pollCount >= 8 && point.enop >= 3) {
      lastGood = {
        date: day,
        dem: Number(point.dem.toFixed(2)),
        rep: Number(point.rep.toFixed(2)),
        margin: Number(point.margin.toFixed(2)),
        pollCount: point.pollCount,
        effectivePollsters: point.effectivePollsters,
        enop: Number(point.enop.toFixed(2)),
        halfLife: point.halfLife,
        carriedForward: false,
      };
      series.push(lastGood);
      continue;
    }
    if (!lastGood) continue;
    series.push({
      ...lastGood,
      date: day,
      carriedForward: true,
    });
  }

  const recentPolls = current.polls.slice(0, 50).map((p) => ({
    id: p.id,
    pollster: p.pollster,
    endDate: p.endDate,
    startDate: p.startDate,
    population: p.population,
    sampleSize: p.sampleSize,
    dem: Number(p.dem.toFixed(1)),
    rep: Number(p.rep.toFixed(1)),
    margin: Number(p.margin.toFixed(1)),
    weight: Number(p.weight.toFixed(4)),
    url: p.url,
    sources: p.sources || [],
  }));

  return {
    schemaVersion: 1,
    subject: "2026 Generic Congressional Ballot",
    asOf: currentAsOf,
    builtAt: new Date().toISOString(),
    source: "VoteHub + Pollfinity public polls",
    sourceUrl: "https://votehub.com/polls/api/",
    sources: ingest?.reports || [
      { source: "votehub", sourceUrl: "https://votehub.com/polls/api/", license: "CC BY 4.0" },
      { source: "pollfinity", sourceUrl: "https://pollfinity.com/averages.json" },
    ],
    license: "VoteHub rows CC BY 4.0; Pollfinity rows per Pollfinity terms",
    method: GENERIC_BALLOT_METHOD,
    windowDays: current.maxAgeDays,
    halfLife: current.halfLife,
    coverage: {
      firstPoll: first,
      latestPoll: latest,
      usablePolls: polls.length,
      collapsedDuplicates: ingest?.collapsed ?? null,
      sourceErrors: ingest?.errors || [],
    },
    current: {
      dem: Number(current.dem.toFixed(1)),
      rep: Number(current.rep.toFixed(1)),
      margin: Number(current.margin.toFixed(1)),
      disagreement: Number(current.disagreement.toFixed(2)),
      pollCount: current.pollCount,
      effectivePollsters: current.effectivePollsters,
      enop: Number(current.enop.toFixed(2)),
      halfLife: current.halfLife,
      maxAgeDays: current.maxAgeDays,
      latestPoll: current.latestPoll,
    },
    series,
    recentPolls,
    pollHistory: polls.map((p) => [
      p.endDate,
      Number(p.dem.toFixed(1)),
      Number(p.rep.toFixed(1)),
      Number(pollDotWeight(p).toFixed(3)),
    ]),
  };
}

async function main() {
  const ingest = await collectGenericBallotPolls();
  const result = buildGenericBallot(ingest.polls, { ingest });
  const out = "data/polling/generic-ballot.json";
  const publication = publishPollingDataset("generic", result, out);
  for (const report of ingest.reports) {
    console.log(`  ${report.source}: fetched ${report.fetched}, usable ${report.usable}${report.fallback ? " (last-known-good fallback)" : ""}`);
  }
  for (const error of ingest.errors) console.warn(`  ${error.source} failed: ${error.error}${error.fallback ? " (using last-known-good fallback)" : ""}`);
  if (!publication.ok) {
    console.error(`Generic ballot publication blocked: ${publication.errors.join("; ")}`);
    if (publication.previousPreserved) {
      console.error("Existing published data was preserved (last-known-good).");
      console.log("::warning title=Generic ballot publication blocked::" + publication.errors.join("; "));
      return;
    }
    throw new Error(`Unable to publish valid generic-ballot data: ${publication.errors.join("; ")}`);
  }
  const m = result.current.margin;
  console.log(
    `Generic ballot: Dem ${result.current.dem}% / Rep ${result.current.rep}% `
    + `(margin ${m >= 0 ? "D by " : "R by "}${Math.abs(m).toFixed(1)}) · `
    + `${result.current.pollCount} polls · ENOP ${result.current.enop} · `
    + `half-life ${result.current.halfLife}d · window ${result.current.maxAgeDays}d · as of ${result.asOf} · `
    + `${result.series.length} series points · sources ${ingest.sources.join("+")} · `
    + `deduped ${ingest.collapsed}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
