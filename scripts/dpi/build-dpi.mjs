#!/usr/bin/env node
/**
 * Deterministic FEA DPI build v2: absolute structural margins + hierarchical living blend.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDpiInputs } from "./inputs.mjs";
import {
  SCHEMA_VERSION,
  METHODOLOGY_VERSION,
  WEIGHT_2024,
  WEIGHT_2020,
  nationalTwoPartyFromRows,
  buildYearObservation,
  buildStructuralScore,
  evaluateStatePriorLeaveOut,
  formatDpiLabel,
  roundToTenths,
} from "./structural.mjs";
import { STATE_NAMES, STATE_FIPS, districtDisplayName } from "./geography.mjs";
import { buildEvidenceLedger } from "./evidence.mjs";
import { evaluateDynamicReleaseGate, estimateDynamicAdjustments, DYNAMIC_STATUS } from "./dynamic.mjs";
import { validateGenericBallotDataset } from "../polling/publication-gate.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT_DIR = resolve(ROOT, "data/dpi");
const HISTORY_DIR = resolve(OUT_DIR, "history");

function canonicalNumber(value) {
  if (!Number.isFinite(value)) return JSON.stringify(value);
  // Hashing should not change when V8 math routines differ in the last ULP
  // between Node releases. Twelve decimal places is far below display precision.
  const rounded = Number(value.toFixed(12));
  return JSON.stringify(Object.is(rounded, -0) ? 0 : rounded);
}

function stableStringify(value) {
  if (typeof value === "number") return canonicalNumber(value);
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

export function contentHash(obj) {
  return createHash("sha256").update(stableStringify(obj)).digest("hex");
}

function loadNationalClimate() {
  const path = resolve(ROOT, "data/polling/generic-ballot.json");
  if (!existsSync(path)) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`Unable to parse generic-ballot climate data: ${error.message}`);
  }
  const validation = validateGenericBallotDataset(data);
  if (!validation.ok) {
    throw new Error(
      `Refusing to build DPI from invalid generic-ballot climate: ${validation.errors.join("; ")}`,
    );
  }
  const margin = Number(data?.current?.margin);
  if (!Number.isFinite(margin)) {
    throw new Error("Refusing to build DPI: generic-ballot climate margin is not finite");
  }
  return {
    margin,
    asOf: data.asOf || null,
    sourcePath: "data/polling/generic-ballot.json",
    dem: data.current?.dem ?? null,
    rep: data.current?.rep ?? null,
  };
}

function nationalComparator(year, rowsMap, meta) {
  const rows = [...rowsMap.values()];
  const nat = nationalTwoPartyFromRows(rows);
  return {
    year,
    demVotes: nat.demVotes,
    repVotes: nat.repVotes,
    demTwoPartyShare: nat.demTwoPartyShare,
    demTwoPartyMargin: nat.demTwoPartyMargin,
    universe: "50-states-plus-DC",
    jurisdictionCount: rows.length,
    source: meta?.source || null,
    sourceUrl: meta?.sourceUrl || null,
    sourcePath: `data/baselines/pres-${year}-states.json`,
    embeddedSourceSha256: meta?.sourceSha256 || null,
    officialControls: meta?.controls || null,
  };
}

function stateMap(inputs, year) {
  return inputs.states[`y${year}`];
}

function districtMap(inputs, year) {
  return inputs.districts[`y${year}`];
}

function buildStateScores(inputs, nationalByYear) {
  const ids = [...stateMap(inputs, 2024).keys()].sort();
  const scores = [];
  for (const id of ids) {
    const observations = [];
    for (const year of [2016, 2020, 2024]) {
      const row = stateMap(inputs, year).get(id);
      if (!row) continue;
      observations.push(buildYearObservation({
        year,
        demVotes: row.demVotes,
        repVotes: row.repVotes,
        totalVotes: row.totalVotes,
        nationalShare: nationalByYear[year].demTwoPartyShare,
        nationalMargin: nationalByYear[year].demTwoPartyMargin,
        sourcePath: `data/baselines/pres-${year}-states.json`,
      }));
    }
    scores.push(buildStructuralScore({
      id,
      scope: "state",
      name: STATE_NAMES[id] || id,
      observations,
      boundaryStatus: "statewide",
      sources: observations.map((o) => o.sourcePath),
    }));
  }
  for (const s of scores) {
    s.fips = STATE_FIPS[s.id] || null;
    s.abbr = s.id;
  }
  return scores;
}

function buildDistrictScores(inputs, nationalByYear, { stateLean2020ById, applyStatePrior }) {
  const ids = [...districtMap(inputs, 2024).keys()].sort();
  const scores = [];
  for (const id of ids) {
    const row24 = districtMap(inputs, 2024).get(id);
    const geo = inputs.geography[id] || {};
    const observations = [];
    observations.push(buildYearObservation({
      year: 2024,
      demVotes: row24.demVotes,
      repVotes: row24.repVotes,
      totalVotes: row24.totalVotes,
      nationalShare: nationalByYear[2024].demTwoPartyShare,
      nationalMargin: nationalByYear[2024].demTwoPartyMargin,
      sourcePath: "data/baselines/pres-2024-districts.json",
      geometryId: row24.geometryId,
    }));
    const row20 = districtMap(inputs, 2020).get(id);
    if (row20) {
      observations.push(buildYearObservation({
        year: 2020,
        demVotes: row20.demVotes,
        repVotes: row20.repVotes,
        totalVotes: row20.totalVotes,
        nationalShare: nationalByYear[2020].demTwoPartyShare,
        nationalMargin: nationalByYear[2020].demTwoPartyMargin,
        sourcePath: "data/baselines/pres-2020-districts.json",
        geometryId: row20.geometryId,
      }));
    }
    const row16 = districtMap(inputs, 2016).get(id);
    if (row16 && row16.geometryId === row24.geometryId) {
      observations.push(buildYearObservation({
        year: 2016,
        demVotes: row16.demVotes,
        repVotes: row16.repVotes,
        totalVotes: row16.totalVotes,
        nationalShare: nationalByYear[2016].demTwoPartyShare,
        nationalMargin: nationalByYear[2016].demTwoPartyMargin,
        sourcePath: "data/baselines/pres-2016-districts.json",
        geometryId: row16.geometryId,
      }));
    }
    const state = id.slice(0, 2);
    const score = buildStructuralScore({
      id,
      scope: "district",
      name: districtDisplayName(id),
      observations,
      geometryId: row24.geometryId,
      geometryHash: geo.geometryHash || null,
      boundaryStatus: geo.status || null,
      sources: observations.map((o) => o.sourcePath),
      stateLean2020: applyStatePrior ? stateLean2020ById.get(state) : null,
    });
    score.state = state;
    score.fips = STATE_FIPS[score.state] || null;
    if (score.tier === "2024-plus-state-2020") {
      score.coverageNote = "2024 district result blended with that state's 2020 presidential margin (no district-level 2020 on these lines).";
    } else if (score.tier === "2024-only") {
      score.coverageNote = "2024 only: no matching 2020 result on this district's current lines.";
    }
    scores.push(score);
  }
  return scores;
}

function resolveRecordedPath(pathValue) {
  return isAbsolute(pathValue) ? pathValue : resolve(ROOT, pathValue);
}

function recordedSnapshotPath(dest) {
  const rel = relative(ROOT, dest);
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
    return rel.split(sep).join("/");
  }
  return dest;
}

function atomicWriteFile(path, text) {
  const temp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

function parseJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function scanHistorySnapshots(historyDir) {
  if (!existsSync(historyDir)) return [];
  let entries;
  try {
    entries = readdirSync(historyDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(historyDir, entry.name);
    const index = parseJsonFile(join(dir, "index-v2.json"));
    if (!index || typeof index.contentHash !== "string" || !index.contentHash) continue;
    snapshots.push({
      contentHash: index.contentHash,
      methodologyVersion: index.methodologyVersion || null,
      builtAt: index.builtAt || null,
      path: recordedSnapshotPath(dir),
    });
  }
  return snapshots;
}

function readHistoryLedger(historyDir) {
  const ledgerPath = join(historyDir, "index.json");
  if (!existsSync(ledgerPath)) {
    return {
      ledger: { schemaVersion: "fea-dpi-history-v1", snapshots: [] },
      ledgerPath,
      corruptRaw: null,
    };
  }
  let raw = null;
  try {
    raw = readFileSync(ledgerPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.snapshots)) {
      return { ledger: parsed, ledgerPath, corruptRaw: null };
    }
  } catch {
    /* fall through to recovery below */
  }
  const recovered = scanHistorySnapshots(historyDir);
  if (recovered.length) {
    return {
      ledger: { schemaVersion: "fea-dpi-history-v1", snapshots: recovered },
      ledgerPath,
      corruptRaw: raw,
    };
  }
  return { ledger: null, ledgerPath, corruptRaw: raw };
}

function writeHistorySnapshot({
  contentHash: hash,
  builtAt,
  methodologyVersion,
  outDir = OUT_DIR,
  historyDir = join(outDir, "history"),
}) {
  mkdirSync(historyDir, { recursive: true });
  const { ledger, ledgerPath, corruptRaw } = readHistoryLedger(historyDir);
  if (!ledger) {
    throw new Error(
      `DPI history ledger at ${ledgerPath} is unreadable and no snapshots could be recovered; refusing to overwrite history`,
    );
  }
  if (corruptRaw != null) {
    writeFileSync(`${ledgerPath}.corrupt-${Date.now()}`, corruptRaw);
  }
  const existing = ledger.snapshots.find((s) => s && s.contentHash === hash);
  const dest = existing?.path
    ? resolveRecordedPath(existing.path)
    : join(historyDir, hash.slice(0, 16));
  mkdirSync(dest, { recursive: true });
  // Snapshots are immutable records keyed by content hash: fill in missing
  // companion files if a prior write was interrupted, but never overwrite one.
  for (const name of ["index-v2.json", "evidence-v2.json", "audit-v2.json", "manifest.json", "validation-v2.json"]) {
    const src = resolve(outDir, name);
    const target = join(dest, name);
    if (existsSync(src) && !existsSync(target)) copyFileSync(src, target);
  }
  if (!existing) {
    ledger.snapshots.push({
      contentHash: hash,
      methodologyVersion,
      builtAt,
      path: recordedSnapshotPath(dest),
    });
    ledger.snapshots.sort((a, b) =>
      String(a.builtAt || "").localeCompare(String(b.builtAt || ""))
      || String(a.contentHash || "").localeCompare(String(b.contentHash || "")));
  }
  atomicWriteFile(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
}

function weightedMeanMargin(scores) {
  let num = 0;
  let den = 0;
  for (const s of scores) {
    const o = (s.observations || []).find((x) => x.year === 2024);
    if (!o || !Number.isFinite(s.lean)) continue;
    const w = o.demVotes + o.repVotes;
    num += s.lean * w;
    den += w;
  }
  return den ? num / den : null;
}

function applyLiving(scores, adjustmentsById) {
  for (const row of scores) {
    const adj = adjustmentsById.get(row.id);
    if (!adj) {
      row.structuralMargin = row.lean;
      row.livingMargin = row.lean;
      row.livingRounded = row.leanRounded;
      row.display = formatDpiLabel(row.lean);
      row.dynamicAdjustment = null;
      continue;
    }
    row.structuralMargin = adj.structuralMargin;
    row.livingMargin = adj.livingMargin;
    row.livingRounded = adj.livingRounded;
    row.lean = adj.livingMargin;
    row.leanRounded = adj.livingRounded;
    row.display = adj.display;
    row.dynamicAdjustment = {
      adjustment: adj.adjustment,
      weights: adj.weights,
      localSources: adj.localSources,
      structuralDisplay: formatDpiLabel(adj.structuralMargin),
      localImplied: adj.localImplied ?? null,
      localImpliedDisplay: adj.localImpliedDisplay ?? null,
      nationalMargin: adj.nationalMargin ?? null,
      nationalDisplay: adj.nationalDisplay ?? null,
      localSignals: adj.localSignals ?? [],
      confidence: adj.confidence ?? null,
      forwardShare: adj.forwardShare ?? 0,
    };
  }
}

/**
 * Load prior snapshot living margins for movement chips. Walk newest-first and
 * skip dangling/corrupt/non-v2 entries so one bad historical record cannot
 * silently blank every movement chip.
 */
function loadPriorLivingById(currentHash, historyDir = HISTORY_DIR) {
  const loaded = readHistoryLedger(historyDir);
  const ledger = loaded.ledger || {
    snapshots: scanHistorySnapshots(historyDir),
  };
  const snaps = [...(ledger.snapshots || [])]
    .filter((s) => s?.path && s.contentHash && s.contentHash !== currentHash)
    .sort((a, b) =>
      String(b.builtAt || "").localeCompare(String(a.builtAt || ""))
      || String(b.contentHash || "").localeCompare(String(a.contentHash || "")));
  for (const prior of snaps) {
    const dir = resolveRecordedPath(prior.path);
    const prev = parseJsonFile(join(dir, "index-v2.json"));
    if (!prev || prev.schemaVersion !== "fea-dpi-v2"
      || !Array.isArray(prev.states) || !Array.isArray(prev.districts)) {
      continue;
    }
    if (typeof prev.contentHash === "string" && prev.contentHash !== prior.contentHash) {
      continue;
    }
    const byId = new Map();
    for (const row of [...prev.states, ...prev.districts]) {
      if (row?.id != null && Number.isFinite(row.livingMargin ?? row.lean)) {
        byId.set(row.id, row.livingMargin ?? row.lean);
      }
    }
    if (byId.size) return { prior, byId };
  }
  return { prior: null, byId: new Map() };
}

function applyPriorMovement(scores, priorById) {
  for (const row of scores) {
    const prior = priorById.get(row.id);
    if (!Number.isFinite(prior) || !Number.isFinite(row.livingMargin)) {
      row.priorLivingMargin = null;
      row.shiftSincePrior = null;
      continue;
    }
    row.priorLivingMargin = prior;
    const shift = roundToTenths((row.livingMargin ?? row.lean) - prior);
    row.shiftSincePrior = Object.is(shift, -0) ? 0 : shift;
  }
}

export function buildDpi({
  write = true,
  outDir = OUT_DIR,
  historyDir = join(outDir, "history"),
} = {}) {
  const resolvedOutDir = resolve(outDir);
  const resolvedHistoryDir = resolve(historyDir);
  const inputs = loadDpiInputs();
  const nationalByYear = {
    2016: nationalComparator(2016, stateMap(inputs, 2016), inputs.states.meta.y2016),
    2020: nationalComparator(2020, stateMap(inputs, 2020), inputs.states.meta.y2020),
    2024: nationalComparator(2024, stateMap(inputs, 2024), inputs.states.meta.y2024),
  };

  for (const year of [2020, 2016]) {
    const controls = inputs.states.meta[`y${year}`]?.controls;
    if (controls?.demVotes && controls?.repVotes) {
      const fromControls = (100 * controls.demVotes) / (controls.demVotes + controls.repVotes);
      const fromStates = nationalByYear[year].demTwoPartyShare;
      nationalByYear[year].demTwoPartyShareFromStates = fromStates;
      nationalByYear[year].demTwoPartyShareFromOfficialControls = fromControls;
      nationalByYear[year].controlDiscrepancyPp = fromControls - fromStates;
      nationalByYear[year].officialControlsUsedForDpi = false;
    }
  }

  const states = buildStateScores(inputs, nationalByYear);
  const stateLean2020ById = new Map(states.map((s) => [s.id, s.lean2020]));

  const provisional = buildDistrictScores(inputs, nationalByYear, {
    stateLean2020ById,
    applyStatePrior: false,
  });
  const statePriorValidation = evaluateStatePriorLeaveOut(provisional, stateLean2020ById);
  const districts = buildDistrictScores(inputs, nationalByYear, {
    stateLean2020ById,
    applyStatePrior: statePriorValidation.passed === true,
  });

  const evidenceLedger = buildEvidenceLedger(inputs);
  const nationalClimate = loadNationalClimate();
  const gate = evaluateDynamicReleaseGate({
    evidenceLedger,
    structuralRows: [...states, ...districts],
    nationalClimate,
    validationReport: {
      passed: true,
      allowPublish: true,
      statePrior: statePriorValidation,
      note: "v2 publishes hierarchical living blend when climate and/or local evidence exist.",
    },
  });
  const dynamic = estimateDynamicAdjustments({
    structuralRows: [...states, ...districts],
    evidenceLedger,
    gate,
    nationalClimate,
    asOf: nationalClimate?.asOf || null,
  });
  const adjustmentsById = new Map((dynamic.adjustments || []).map((a) => [a.id, a]));
  applyLiving(states, adjustmentsById);
  applyLiving(districts, adjustmentsById);

  const coverage = {
    twoElectionDistricts: districts.filter((d) => d.tier === "two-election-verified").length,
    statePriorDistricts: districts.filter((d) => d.tier === "2024-plus-state-2020").length,
    year2024OnlyDistricts: districts.filter((d) => d.tier === "2024-only").length,
    unavailableDistricts: districts.filter((d) => !d.available).length,
    twoElectionStates: states.filter((s) => s.tier === "two-election-verified").length,
    year2024OnlyStates: states.filter((s) => s.tier === "2024-only").length,
    statesWith2016: states.filter((s) => (s.years || []).includes(2016)).length,
    districtsWith2016Comparable: districts.filter((d) => (d.years || []).includes(2016)).length,
    houseDistrictUniverse: 435,
    statesPlusDC: 51,
    statePriorLeaveOutPassed: statePriorValidation.passed === true,
    livingAdjustments: dynamic.adjustments?.length || 0,
  };

  // Hash core living scores only — prior-movement chips are presentation metadata.
  const numericPayload = {
    schemaVersion: SCHEMA_VERSION,
    methodologyVersion: METHODOLOGY_VERSION,
    scoreKind: "absolute-two-party-margin",
    weights: { "2024": WEIGHT_2024, "2020": WEIGHT_2020 },
    nationalComparators: [nationalByYear[2016], nationalByYear[2020], nationalByYear[2024]],
    nationalClimate: dynamic.nationalClimate,
    coverage,
    modelStatus: { structural: "published", dynamic: DYNAMIC_STATUS },
    states: states.map((row) => compactJurisdiction(row, { includeMovement: false })),
    districts: districts.map((row) => compactJurisdiction(row, { includeMovement: false })),
  };

  const dataContentHash = contentHash(numericPayload);
  const { prior: priorSnap, byId: priorById } = loadPriorLivingById(dataContentHash, resolvedHistoryDir);
  applyPriorMovement(states, priorById);
  applyPriorMovement(districts, priorById);

  const builtAt = new Date().toISOString();
  const liveAsOf = (() => {
    try {
      const live = JSON.parse(readFileSync(resolve(ROOT, "data/live-results.json"), "utf8"));
      return live.generatedAt?.slice?.(0, 10) || null;
    } catch {
      return null;
    }
  })();
  const asOf = liveAsOf || nationalClimate?.asOf || "2024-11-05";

  const index = {
    ...numericPayload,
    states: states.map((row) => compactJurisdiction(row, { includeMovement: true })),
    districts: districts.map((row) => compactJurisdiction(row, { includeMovement: true })),
    asOf,
    liveResultsAsOf: liveAsOf,
    climateAsOf: nationalClimate?.asOf || null,
    priorSnapshot: priorSnap
      ? {
          contentHash: priorSnap.contentHash,
          builtAt: priorSnap.builtAt,
          path: priorSnap.path,
        }
      : null,
    sourceDataThrough:
      "Presidential elections through 2024; living from 2026 House/Senate/governor results, specials/runoffs, light forward Kalshi, polls, and FEA generic-ballot climate",
    builtAt,
    contentHash: dataContentHash,
    universe: { statesPlusDC: 51, houseDistricts: 435 },
    sources: inputs.sources,
    mapAssets: {
      manifest: "data/results/map-assets.json",
      states: inputs.files.mapAssets.data.states,
      house: inputs.files.mapAssets.data.house,
    },
    diagnostics: {
      stateVoteWeightedMeanStructuralMargin2024: weightedMeanMargin(
        states.map((s) => ({ ...s, lean: s.structuralMargin ?? s.lean2024 })),
      ),
      nationalAbsoluteMargin2024: nationalByYear[2024].demTwoPartyMargin,
      geographyUniqueIds: inputs.geoAudit.uniqueCount,
      geographyDuplicates: inputs.geoAudit.duplicates,
      missing2020Districts: inputs.districts.missing2020.length,
      geographyMismatches2024: inputs.districts.geographyMismatches.length,
      districtInputIssues: inputs.districts.issues.length,
      stateInputIssues: inputs.states.issues.length,
    },
    dynamic: {
      status: dynamic.status,
      message: dynamic.message,
      adjustmentsPublished: dynamic.adjustments.length,
      nationalClimate: dynamic.nationalClimate,
    },
    statePriorValidation,
  };

  const validation = {
    schemaVersion: "fea-dpi-validation-v2",
    methodologyVersion: METHODOLOGY_VERSION,
    builtAt,
    contentHash: dataContentHash,
    statePriorLeaveOut: statePriorValidation,
    dynamicGate: gate,
    notes: [
      "Published scores are absolute two-party margins (D by / R by), not relative to the national share.",
      "Living index blends structural baseline with local polls/markets and national generic-ballot climate fill-in.",
      "Party favorability aggregates are not included: VoteHub/Pollfinity expose no multi-pollster Dem/GOP party favorability feed.",
    ],
  };

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    methodologyVersion: METHODOLOGY_VERSION,
    asOf,
    builtAt,
    contentHash: dataContentHash,
    index: "data/dpi/index-v2.json",
    evidence: "data/dpi/evidence-v2.json",
    audit: "data/dpi/audit-v2.json",
    validation: "data/dpi/validation-v2.json",
    modelStatus: index.modelStatus,
    coverage,
    page: "/features/partisan-index",
  };

  const audit = {
    schemaVersion: "fea-dpi-audit-v2",
    builtAt,
    contentHash: dataContentHash,
    coverage,
    checks: runAuditChecks({ states, districts, inputs, nationalByYear, dataContentHash }),
    missing2020DistrictIds: inputs.districts.missing2020.map((m) => m.id).sort(),
    geographyMismatches: inputs.districts.geographyMismatches,
    dynamicGate: gate,
    statePriorValidation,
  };

  if (write) {
    mkdirSync(resolvedOutDir, { recursive: true });
    atomicWriteFile(resolve(resolvedOutDir, "index-v2.json"), JSON.stringify(index, null, 2) + "\n");
    atomicWriteFile(resolve(resolvedOutDir, "evidence-v2.json"), JSON.stringify(evidenceLedger, null, 2) + "\n");
    atomicWriteFile(resolve(resolvedOutDir, "audit-v2.json"), JSON.stringify(audit, null, 2) + "\n");
    atomicWriteFile(resolve(resolvedOutDir, "validation-v2.json"), JSON.stringify(validation, null, 2) + "\n");
    atomicWriteFile(resolve(resolvedOutDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    writeHistorySnapshot({
      contentHash: dataContentHash,
      builtAt,
      methodologyVersion: METHODOLOGY_VERSION,
      outDir: resolvedOutDir,
      historyDir: resolvedHistoryDir,
    });
  }

  return { index, evidenceLedger, audit, manifest, validation };
}

function compactJurisdiction(row, { includeMovement = true } = {}) {
  const out = {
    id: row.id,
    scope: row.scope,
    name: row.name,
    abbr: row.abbr || null,
    state: row.state || (row.scope === "state" ? row.id : null),
    fips: row.fips || null,
    available: row.available,
    lean: row.lean,
    leanRounded: row.leanRounded,
    structuralMargin: row.structuralMargin ?? row.lean,
    livingMargin: row.livingMargin ?? row.lean,
    livingRounded: row.livingRounded ?? row.leanRounded,
    display: row.display,
    tier: row.tier,
    weights: row.weights,
    years: row.years,
    lean2016: row.lean2016 ?? null,
    lean2020: row.lean2020 ?? null,
    lean2024: row.lean2024 ?? null,
    observations: row.observations,
    geometryId: row.geometryId,
    geometryHash: row.geometryHash,
    boundaryStatus: row.boundaryStatus,
    coverageNote: row.coverageNote || null,
    stateLean2020Used: row.stateLean2020Used ?? null,
    sources: row.sources,
    dynamicAdjustment: row.dynamicAdjustment ?? null,
    evidenceConfidence: row.dynamicAdjustment?.confidence ?? null,
  };
  if (includeMovement) {
    out.priorLivingMargin = row.priorLivingMargin ?? null;
    out.shiftSincePrior = row.shiftSincePrior ?? null;
  }
  return out;
}

function runAuditChecks({ states, districts, inputs, nationalByYear, dataContentHash }) {
  const checks = [];
  const pass = (id, ok, detail) => checks.push({ id, ok, detail });

  pass("states-count-51", states.length === 51, `states=${states.length}`);
  pass("districts-count-435", districts.length === 435, `districts=${districts.length}`);
  pass("all-states-two-election", states.every((s) => s.tier === "two-election-verified"), "all states have 2020+2024");
  pass("all-districts-available", districts.every((d) => d.available), "all districts have 2024");
  pass(
    "two-election-districts-match-comparable-2020",
    districts.filter((d) => d.tier === "two-election-verified").length === inputs.districts.y2020.size,
    `tier=${districts.filter((d) => d.tier === "two-election-verified").length} map=${inputs.districts.y2020.size}`,
  );
  pass(
    "district-tiers-partition-435",
    districts.filter((d) => d.tier === "two-election-verified").length
      + districts.filter((d) => d.tier === "2024-plus-state-2020").length
      + districts.filter((d) => d.tier === "2024-only").length
      + districts.filter((d) => !d.available).length === 435,
    "tiers sum to 435",
  );
  pass("geometry-ids-unique", inputs.geoAudit.duplicates.length === 0, `dupes=${inputs.geoAudit.duplicates.length}`);
  pass("no-2024-geo-mismatches", inputs.districts.geographyMismatches.length === 0, `mismatches=${inputs.districts.geographyMismatches.length}`);
  pass(
    "display-agrees-with-sign",
    [...states, ...districts].every((r) => {
      if (!r.available) return r.display === "Unavailable";
      if (r.display === "EVEN") return Math.abs(r.leanRounded) < 0.05;
      if (r.display.startsWith("D by ")) return r.leanRounded > 0;
      if (r.display.startsWith("R by ")) return r.leanRounded < 0;
      return false;
    }),
    "label/sign consistency",
  );
  const meanStructural = (() => {
    let num = 0; let den = 0;
    for (const s of states) {
      const o = s.observations.find((x) => x.year === 2024);
      const w = o.demVotes + o.repVotes;
      num += s.lean2024 * w;
      den += w;
    }
    return num / den;
  })();
  const natMargin = nationalByYear[2024].demTwoPartyMargin;
  pass(
    "state-2024-vote-weighted-mean-margin-matches-national",
    Math.abs(meanStructural - natMargin) < 1e-6,
    `mean=${meanStructural} national=${natMargin}`,
  );
  pass("national-2024-margin-finite", Number.isFinite(natMargin), String(natMargin));
  pass("content-hash-present", typeof dataContentHash === "string" && dataContentHash.length === 64, dataContentHash.slice(0, 12));
  pass(
    "absolute-margin-example-ak",
    (() => {
      const ak = states.find((s) => s.id === "AK");
      return ak && Number.isFinite(ak.lean2024) && Math.abs(ak.lean2024) > 5;
    })(),
    "AK absolute margin is strongly partisan",
  );

  return checks;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const result = buildDpi({ write: true });
  const failed = result.audit.checks.filter((c) => !c.ok);
  console.log(`DPI build complete. contentHash=${result.index.contentHash}`);
  console.log(`Coverage: states two-election=${result.index.coverage.twoElectionStates}; districts two-election=${result.index.coverage.twoElectionDistricts}; state-prior=${result.index.coverage.statePriorDistricts}; 2024-only=${result.index.coverage.year2024OnlyDistricts}`);
  const leaveOut = result.validation.statePriorLeaveOut;
  console.log(
    `State-prior leave-out: ${leaveOut.passed ? "adopted (prior beats 2024-only)" : "not adopted (2024-only beats prior)"} `
    + `maePrior=${leaveOut.maePrior} mae2024Only=${leaveOut.mae2024Only} sample=${leaveOut.sampleSize}`,
  );
  console.log(`Dynamic: ${result.index.dynamic.status}; climate=${result.index.dynamic.nationalClimate?.display || "none"}`);
  console.log(`Audit checks: ${result.audit.checks.length - failed.length}/${result.audit.checks.length} passed`);
  if (failed.length) {
    for (const f of failed) console.error(`FAIL ${f.id}: ${f.detail}`);
    process.exitCode = 1;
  }
}
