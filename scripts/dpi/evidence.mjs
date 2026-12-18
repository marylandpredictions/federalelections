/**
 * Evidence ledger for potential dynamic DPI updates.
 * Catalogues down-ballot / live observations with provenance and exclusion reasons.
 * Does NOT apply structural adjustments — see dynamic.mjs release gate.
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { canonicalizeDistrictId, validateVoteRow } from "./geography.mjs";

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function safeReadJson(abs) {
  try {
    const text = readFileSync(abs, "utf8");
    return {
      data: JSON.parse(text),
      sha256: sha256(Buffer.from(text.replace(/\r\n/g, "\n"), "utf8")),
      missing: false,
    };
  } catch (err) {
    return { data: null, sha256: null, missing: true, error: String(err.message || err) };
  }
}

function pushEvidence(list, record) {
  list.push({
    electionId: record.electionId,
    date: record.date || null,
    office: record.office,
    scope: record.scope,
    jurisdictionId: record.jurisdictionId,
    boundaryVersion: record.boundaryVersion || null,
    sourceUrl: record.sourceUrl || null,
    sourcePath: record.sourcePath || null,
    sourceHash: record.sourceHash || null,
    demVotes: record.demVotes ?? null,
    repVotes: record.repVotes ?? null,
    totalVotes: record.totalVotes ?? null,
    certifiedStatus: record.certifiedStatus || "unknown",
    comparabilityStatus: record.comparabilityStatus || "unknown",
    candidateControlMetadata: record.candidateControlMetadata || null,
    included: record.included === true,
    exclusionReasons: record.exclusionReasons || [],
  });
}

/**
 * Build an audited evidence inventory. All rows start excluded from structural
 * revision unless a future validated model explicitly includes them.
 */
export function buildEvidenceLedger(inputs, { root = inputs.root } = {}) {
  const evidence = [];
  const summary = {
    house2024Rows: 0,
    house2024IncludedComparable: 0,
    senateLastRows: 0,
    governorLastRows: 0,
    live2026RaceFiles: 0,
    live2026WithVotes: 0,
    certifiedLive2026: 0,
    includedForStructuralRevision: 0,
  };

  const houseFile = inputs.files.house2024;
  if (houseFile && !houseFile.missing && houseFile.data) {
    const rows = houseFile.data.districts || houseFile.data.races || houseFile.data.rows || [];
    for (const row of rows) {
      summary.house2024Rows += 1;
      const id = canonicalizeDistrictId(row.id || row.districtId || row.district);
      const issues = id ? validateVoteRow({
        demVotes: row.demVotes ?? row.dVotes ?? row.dem,
        repVotes: row.repVotes ?? row.rVotes ?? row.rep,
        totalVotes: row.totalVotes,
        valid: row.valid !== false,
      }) : ["non-canonical-id"];
      const comparable = row.currentComparable === true || row.geographyVerified === true;
      const included = false; // never auto-include for structural revision
      if (comparable && issues.length === 0) summary.house2024IncludedComparable += 1;
      pushEvidence(evidence, {
        electionId: `house-2024-${id || "unknown"}`,
        date: "2024-11-05",
        office: "house",
        scope: "district",
        jurisdictionId: id,
        boundaryVersion: row.geometryId || null,
        sourceUrl: houseFile.data.sourceUrl || null,
        sourcePath: houseFile.path,
        sourceHash: houseFile.sha256,
        demVotes: row.demVotes ?? row.dVotes ?? null,
        repVotes: row.repVotes ?? row.rVotes ?? null,
        totalVotes: row.totalVotes ?? null,
        certifiedStatus: "historical-published",
        comparabilityStatus: comparable ? "current-geography-flagged" : "unverified-or-redrawn",
        included,
        exclusionReasons: [
          "down-ballot-not-validated-for-structural-dpi",
          ...(issues.length ? issues : []),
          ...(comparable ? [] : ["not-current-geography-comparable"]),
        ],
      });
    }
  }

  for (const [key, office] of [["senateLast", "senate"], ["governorLast", "governor"]]) {
    const file = inputs.files[key];
    if (!file || file.missing || !file.data) continue;
    const rows = file.data.states || file.data.races || file.data.rows || [];
    for (const row of rows) {
      if (office === "senate") summary.senateLastRows += 1;
      else summary.governorLastRows += 1;
      const id = String(row.state || row.id || "").toUpperCase();
      pushEvidence(evidence, {
        electionId: `${office}-last-${id || "unknown"}`,
        date: row.date || row.electionDate || null,
        office,
        scope: "state",
        jurisdictionId: id,
        sourceUrl: file.data.sourceUrl || null,
        sourcePath: file.path,
        sourceHash: file.sha256,
        demVotes: row.demVotes ?? null,
        repVotes: row.repVotes ?? null,
        totalVotes: row.totalVotes ?? null,
        certifiedStatus: "historical-published",
        comparabilityStatus: row.sameSeatComparable === false ? "not-same-seat" : "historical",
        included: false,
        exclusionReasons: ["down-ballot-not-validated-for-structural-dpi"],
      });
    }
  }

  // Live 2026 race snapshots — inventory only; never treat as certified structural evidence.
  const liveDir = resolve(root, "data/live-results-races");
  if (existsSync(liveDir)) {
    const files = readdirSync(liveDir).filter((f) => f.endsWith(".json"));
    summary.live2026RaceFiles = files.length;
    for (const name of files.slice(0, 5000)) {
      const abs = join(liveDir, name);
      const loaded = safeReadJson(abs);
      if (loaded.missing || !loaded.data) continue;
      const race = loaded.data;
      const dem = race.demVotes ?? race.totals?.dem ?? race.candidates?.find?.((c) => /dem/i.test(c.party))?.votes;
      const rep = race.repVotes ?? race.totals?.rep ?? race.candidates?.find?.((c) => /rep/i.test(c.party))?.votes;
      const hasVotes = Number.isFinite(Number(dem)) && Number.isFinite(Number(rep)) && Number(dem) + Number(rep) > 0;
      if (hasVotes) summary.live2026WithVotes += 1;
      const certified = race.certified === true || race.certificationStatus === "certified";
      if (certified) summary.certifiedLive2026 += 1;
      const office = race.office || (name.startsWith("house") ? "house" : name.startsWith("senate") ? "senate" : name.startsWith("governor") ? "governor" : "unknown");
      let jurisdictionId = race.districtId || race.state || null;
      if (office === "house") jurisdictionId = canonicalizeDistrictId(race.districtId || race.id || name.replace(/^house-|\.json$/g, ""));
      pushEvidence(evidence, {
        electionId: race.id || name.replace(/\.json$/, ""),
        date: race.electionDate || "2026-11-03",
        office,
        scope: office === "house" ? "district" : "state",
        jurisdictionId,
        sourceUrl: race.sourceUrl || race.providerUrl || null,
        sourcePath: `data/live-results-races/${name}`,
        sourceHash: loaded.sha256,
        demVotes: hasVotes ? Number(dem) : null,
        repVotes: hasVotes ? Number(rep) : null,
        totalVotes: race.totalVotes ?? null,
        certifiedStatus: certified ? "provider-marked-certified" : "provisional-or-uncertified",
        comparabilityStatus: "live-2026-not-used-for-structural",
        included: false,
        exclusionReasons: [
          "live-2026-not-structural-evidence",
          ...(certified ? [] : ["not-certified"]),
          ...(hasVotes ? [] : ["missing-or-incomplete-two-party-votes"]),
          "dynamic-model-not-published",
        ],
      });
    }
  }

  summary.includedForStructuralRevision = evidence.filter((e) => e.included).length;

  const livingEvidence = buildLivingEvidence(root);
  summary.livingEvidenceRows = livingEvidence.length;
  summary.livingEvidenceIncluded = livingEvidence.filter((e) => e.included).length;

  return {
    schemaVersion: "fea-dpi-evidence-v2",
    methodologyVersion: "2.0.0",
    policy: {
      structuralRevisions: "absolute-margin-from-presidential",
      livingBlend: "hierarchical-local-plus-national-climate",
      note: "Structural scores are absolute two-party margins. Living evidence revises them with 2026 House/Senate/governor results, specials/runoffs, light forward Kalshi, polls, and national generic-ballot climate. Party favorability aggregates are not included.",
    },
    summary,
    evidence,
    livingEvidence,
  };
}

/**
 * Living (non-structural) evidence used by the hierarchical blend.
 * Statewide signals prefer 2026 House popular vote by state (same aggregation as the Atlas PV lens).
 * District signals use that seat’s 2026 House two-party margin when available.
 * Forward Kalshi (2027/2028) and polling-reference fill remaining gaps at lower weight.
 * Frozen pre–Election Day 2026 Kalshi is skipped when actual 2026 House results exist for that place.
 */
function buildLivingEvidence(root) {
  const rows = [];

  // 2026 results → House PV/districts + Senate/governor statewide + specials/runoffs.
  const houseRows = houseResultsLivingEvidence(root);
  rows.push(...houseRows);
  rows.push(...statewideOfficeLivingEvidence(root, "senate"));
  rows.push(...statewideOfficeLivingEvidence(root, "governor"));
  rows.push(...specialRunoffLivingEvidence(root));
  const coveredByHouse = new Set(houseRows.map((r) => r.jurisdictionId));

  // Frozen 2026 Kalshi win markets (logit → projectedMargin). Skip places with actual House results.
  const kalshiPath = resolve(root, "data/results/kalshi-race-markets-2026-11-02.json");
  const kalshi = safeReadJson(kalshiPath);
  if (!kalshi.missing && kalshi.data?.races) {
    for (const [raceId, market] of Object.entries(kalshi.data.races)) {
      const mapped = mapRaceIdToJurisdiction(raceId);
      if (!mapped) continue;
      if (coveredByHouse.has(mapped.id)) continue;
      // Prefer Kalshi's projectedMargin (logit of Dem win price → D−R), not raw price×100.
      const implied = Number(market.projectedMargin);
      if (!Number.isFinite(implied)) continue;
      const volume = Number(market.volume) || 0;
      const coverageScore = Math.min(1, 0.25 + Math.log10(Math.max(10, volume)) / 6);
      rows.push({
        electionId: raceId,
        date: kalshi.data.asOf || null,
        office: mapped.office,
        scope: mapped.scope,
        jurisdictionId: mapped.id,
        sourcePath: "data/results/kalshi-race-markets-2026-11-02.json",
        sourceHash: kalshi.sha256,
        impliedMargin: implied,
        coverageScore,
        weightBoost: 0.55,
        included: true,
        kind: "kalshi-market",
        marginMethod: "logit-winprob-projectedMargin",
      });
    }
  }

  // Forward 2027/2028 Kalshi — light weight (noisy for a presidential index).
  const forwardPath = resolve(root, "data/results/kalshi-forward-markets.json");
  const forward = safeReadJson(forwardPath);
  if (!forward.missing && forward.data?.races) {
    for (const market of Object.values(forward.data.races)) {
      const id = String(market.jurisdictionId || "").toUpperCase();
      if (!/^[A-Z]{2}$/.test(id)) continue;
      const implied = Number(market.projectedMargin);
      if (!Number.isFinite(implied)) continue;
      const volume = Number(market.volume) || 0;
      const coverageScore = Math.min(0.7, 0.15 + Math.log10(Math.max(10, volume)) / 8);
      rows.push({
        electionId: market.raceId,
        date: forward.data.asOf || null,
        office: market.office || "forward",
        scope: "state",
        jurisdictionId: id,
        sourcePath: "data/results/kalshi-forward-markets.json",
        sourceHash: forward.sha256,
        impliedMargin: implied,
        coverageScore,
        // Cap forward-market influence: long-horizon winner prices are noisy for a presidential index.
        weightBoost: Math.min(0.28, Number(market.weightBoost) || 0.25),
        included: true,
        kind: "kalshi-forward",
        marginMethod: market.marginMethod || "logit-winprob",
        cycle: market.cycle || null,
      });
    }
  }

  const pollPath = resolve(root, "data/results/polling-reference.json");
  const pollRef = safeReadJson(pollPath);
  if (!pollRef.missing && pollRef.data?.races) {
    for (const [raceId, race] of Object.entries(pollRef.data.races)) {
      const mapped = mapRaceIdToJurisdiction(raceId);
      if (!mapped) continue;
      const implied = Number(race.projectedMargin);
      if (!Number.isFinite(implied)) continue;
      const pollCount = Number(race.pollCount) || 0;
      const coverageScore = Math.min(1, 0.2 + pollCount / 10);
      rows.push({
        electionId: raceId,
        date: race.latestPoll || pollRef.data.asOf || null,
        office: mapped.office,
        scope: mapped.scope,
        jurisdictionId: mapped.id,
        sourcePath: "data/results/polling-reference.json",
        sourceHash: pollRef.sha256,
        impliedMargin: implied,
        coverageScore,
        weightBoost: 1.15,
        included: true,
        kind: "polling-reference",
        pollCount,
      });
    }
  }

  return rows;
}

function twoPartyVotes(candidates = []) {
  let dem = 0;
  let rep = 0;
  for (const candidate of candidates) {
    const votes = Number(candidate.votes);
    if (!Number.isFinite(votes) || votes < 0) continue;
    const code = String(candidate.partyCode || candidate.party || "").toUpperCase();
    if (code === "D" || code.startsWith("DEM")) dem += votes;
    else if (code === "R" || code.startsWith("REP")) rep += votes;
  }
  return { dem, rep };
}

function liveResultsGroup(file, type) {
  return (file.data?.groups || []).find((g) => (g.races || [])[0]?.type === type);
}

/**
 * Aggregate 2026 House races into statewide popular-vote margins and per-district margins.
 * Two-party margin matches DPI: 100 × (D − R) / (D + R).
 */
function houseResultsLivingEvidence(root) {
  const path = "data/live-results.json";
  const file = safeReadJson(resolve(root, path));
  if (file.missing || !file.data) return [];

  const races = liveResultsGroup(file, "house")?.races || [];
  if (!races.length) return [];

  const byState = new Map();
  const rows = [];
  const asOf = file.data.generatedAt?.slice?.(0, 10)
    || races[0]?.electionDate
    || races[0]?.date
    || "2026-11-03";

  for (const race of races) {
    const st = String(race.state || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(st)) continue;
    const { dem, rep } = twoPartyVotes(race.candidates);
    if (dem + rep <= 0) continue;

    const stateRow = byState.get(st) || { dem: 0, rep: 0, districts: 0 };
    stateRow.dem += dem;
    stateRow.rep += rep;
    stateRow.districts += 1;
    byState.set(st, stateRow);

    const distId = canonicalizeDistrictId(
      `${st}-${race.district == null ? "AL" : race.district}`,
    );
    if (distId) {
      rows.push({
        electionId: race.id || `house-2026-${distId}`,
        date: race.electionDate || race.date || asOf,
        office: "house",
        scope: "district",
        jurisdictionId: distId,
        sourcePath: path,
        sourceHash: file.sha256,
        demVotes: dem,
        repVotes: rep,
        impliedMargin: (100 * (dem - rep)) / (dem + rep),
        coverageScore: 1,
        weightBoost: 1.35,
        included: true,
        kind: "house-2026-district",
      });
    }
  }

  for (const [st, votes] of [...byState.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (votes.dem + votes.rep <= 0) continue;
    rows.push({
      electionId: `house-2026-pv-${st}`,
      date: asOf,
      office: "house",
      scope: "state",
      jurisdictionId: st,
      sourcePath: path,
      sourceHash: file.sha256,
      demVotes: votes.dem,
      repVotes: votes.rep,
      impliedMargin: (100 * (votes.dem - votes.rep)) / (votes.dem + votes.rep),
      coverageScore: 1,
      weightBoost: 1.5,
      included: true,
      kind: "house-2026-pv-state",
      districtCount: votes.districts,
    });
  }

  return rows;
}

/** Statewide Senate or governor two-party margin from live results (one race per state). */
function statewideOfficeLivingEvidence(root, office) {
  if (office !== "senate" && office !== "governor") return [];
  const path = "data/live-results.json";
  const file = safeReadJson(resolve(root, path));
  if (file.missing || !file.data) return [];
  const races = liveResultsGroup(file, office)?.races || [];
  const asOf = file.data.generatedAt?.slice?.(0, 10) || "2026-11-03";
  const rows = [];
  for (const race of races) {
    const st = String(race.state || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(st)) continue;
    const { dem, rep } = twoPartyVotes(race.candidates);
    if (dem + rep <= 0) continue;
    rows.push({
      electionId: race.id || `${office}-2026-${st}`,
      date: race.electionDate || race.date || asOf,
      office,
      scope: "state",
      jurisdictionId: st,
      sourcePath: path,
      sourceHash: file.sha256,
      demVotes: dem,
      repVotes: rep,
      impliedMargin: (100 * (dem - rep)) / (dem + rep),
      coverageScore: 1,
      weightBoost: office === "senate" ? 1.25 : 1.15,
      included: true,
      kind: `${office}-2026-state`,
    });
  }
  return rows;
}

/** House specials / runoffs from live-results-races (e.g. LA-5 / LA-6). */
function specialRunoffLivingEvidence(root) {
  const dir = resolve(root, "data/live-results-races");
  if (!existsSync(dir)) return [];
  const rows = [];
  for (const name of readdirSync(dir)) {
    if (!/\.json$/i.test(name)) continue;
    if (!/(runoff|special)/i.test(name)) continue;
    const rel = `data/live-results-races/${name}`;
    const file = safeReadJson(resolve(root, rel));
    if (file.missing || !file.data) continue;
    const race = file.data;
    if (String(race.type || "").toLowerCase() !== "house") continue;
    const st = String(race.state || "").toUpperCase();
    const distId = canonicalizeDistrictId(
      `${st}-${race.district == null ? "AL" : race.district}`,
    );
    if (!distId) continue;
    const { dem, rep } = twoPartyVotes(race.candidates);
    if (dem + rep <= 0) continue;
    rows.push({
      electionId: race.id || name.replace(/\.json$/i, ""),
      date: race.electionDate || race.date || null,
      office: "house",
      scope: "district",
      jurisdictionId: distId,
      sourcePath: rel,
      sourceHash: file.sha256,
      demVotes: dem,
      repVotes: rep,
      impliedMargin: (100 * (dem - rep)) / (dem + rep),
      coverageScore: 1,
      weightBoost: 1.45,
      included: true,
      kind: "special-runoff",
    });
  }
  return rows;
}

function mapRaceIdToJurisdiction(raceId) {
  const id = String(raceId || "");
  const house = id.match(/^house-([A-Z]{2})-(\d+|AL)$/i);
  if (house) {
    const dist = canonicalizeDistrictId(`${house[1]}-${house[2]}`);
    return dist ? { id: dist, scope: "district", office: "house" } : null;
  }
  const senate = id.match(/^senate-([A-Z]{2})(?:-|$)/i);
  if (senate) return { id: senate[1].toUpperCase(), scope: "state", office: "senate" };
  const gov = id.match(/^governor-([A-Z]{2})$/i);
  if (gov) return { id: gov[1].toUpperCase(), scope: "state", office: "governor" };
  return null;
}
