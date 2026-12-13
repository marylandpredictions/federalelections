/**
 * FEA Dynamic Partisan Index — pure structural math (v2).
 * Absolute two-party presidential margin (not relative to the nation).
 * Internal sign: Democratic-positive margin. Display: D by X.X / R by X.X / EVEN.
 */

export const METHODOLOGY_VERSION = "2.0.0";
export const SCHEMA_VERSION = "fea-dpi-v2";
export const WEIGHT_2024 = 0.75;
export const WEIGHT_2020 = 0.25;
export const DISPLAY_DECIMALS = 1;
export const EVEN_THRESHOLD = 0.05; // rounds to 0.0 at one decimal

/**
 * Two-party Democratic share in percentage points (0–100).
 * Uses D/(D+R) only; third-party votes are excluded from the denominator.
 */
export function twoPartyDemShare(demVotes, repVotes) {
  const d = Number(demVotes);
  const r = Number(repVotes);
  if (!Number.isFinite(d) || !Number.isFinite(r) || d < 0 || r < 0) {
    throw new Error("Invalid vote counts for two-party share");
  }
  const denom = d + r;
  if (denom <= 0) throw new Error("Zero two-party denominator");
  return (100 * d) / denom;
}

/**
 * Absolute two-party margin in percentage points: 100 × (D − R) / (D + R).
 * Positive = Democratic lead on the two-party vote (e.g. 55–45 → +10).
 */
export function twoPartyMargin(demVotes, repVotes) {
  const d = Number(demVotes);
  const r = Number(repVotes);
  if (!Number.isFinite(d) || !Number.isFinite(r) || d < 0 || r < 0) {
    throw new Error("Invalid vote counts for two-party margin");
  }
  const denom = d + r;
  if (denom <= 0) throw new Error("Zero two-party denominator");
  return (100 * (d - r)) / denom;
}

/**
 * Relative lean (diagnostic / legacy): local_D_two_party_share − national share.
 * Not used for published v2 structural scores.
 */
export function relativeLean(localShare, nationalShare) {
  if (!Number.isFinite(localShare) || !Number.isFinite(nationalShare)) {
    throw new Error("Invalid shares for relative lean");
  }
  return localShare - nationalShare;
}

export function nationalTwoPartyFromRows(rows) {
  let dem = 0;
  let rep = 0;
  for (const row of rows) {
    dem += Number(row.demVotes);
    rep += Number(row.repVotes);
  }
  if (dem + rep <= 0) throw new Error("National two-party denominator is zero");
  return {
    demVotes: dem,
    repVotes: rep,
    demTwoPartyShare: (100 * dem) / (dem + rep),
    demTwoPartyMargin: (100 * (dem - rep)) / (dem + rep),
  };
}

/** 75% 2024 / 25% 2020 two-election structural baseline. */
export function baselineTwoElection(lean2024, lean2020, w24 = WEIGHT_2024, w20 = WEIGHT_2020) {
  if (!Number.isFinite(lean2024) || !Number.isFinite(lean2020)) {
    throw new Error("Invalid leans for two-election baseline");
  }
  if (Math.abs(w24 + w20 - 1) > 1e-12) throw new Error("Weights must sum to 1");
  return w24 * lean2024 + w20 * lean2020;
}

export function roundToTenths(value) {
  return Math.round(value * 10) / 10;
}

/**
 * Display label from signed Democratic-positive absolute margin.
 * EVEN when the value rounds to 0.0 at one decimal place.
 */
export function formatDpiLabel(margin) {
  if (!Number.isFinite(margin)) return "Unavailable";
  const rounded = roundToTenths(margin);
  if (Math.abs(rounded) < EVEN_THRESHOLD || Object.is(rounded, 0) || rounded === 0) {
    return "EVEN";
  }
  const abs = Math.abs(rounded).toFixed(DISPLAY_DECIMALS);
  return rounded > 0 ? `D by ${abs}` : `R by ${abs}`;
}

export function presentationLean(lean) {
  if (!Number.isFinite(lean)) return null;
  return roundToTenths(lean);
}

/**
 * Year observation using absolute two-party margin as the published lean.
 * National share/margin are retained for diagnostics only.
 */
export function buildYearObservation({
  year,
  demVotes,
  repVotes,
  totalVotes,
  nationalShare = null,
  nationalMargin = null,
  sourcePath,
  geometryId = null,
}) {
  const localShare = twoPartyDemShare(demVotes, repVotes);
  const margin = twoPartyMargin(demVotes, repVotes);
  const relative = Number.isFinite(nationalShare) ? relativeLean(localShare, nationalShare) : null;
  return {
    year,
    demVotes,
    repVotes,
    totalVotes: totalVotes ?? demVotes + repVotes,
    localDemTwoPartyShare: localShare,
    localDemTwoPartyMargin: margin,
    nationalDemTwoPartyShare: nationalShare,
    nationalDemTwoPartyMargin: nationalMargin,
    relativeLean: relative,
    lean: margin,
    leanRounded: roundToTenths(margin),
    geometryId,
    sourcePath,
  };
}

/**
 * When a district lacks verified 2020 votes on current lines, optionally blend
 * district 2024 with the parent state's 2020 absolute margin (same 75/25 weights).
 */
export function buildStructuralScore({
  id,
  scope,
  name,
  observations,
  geometryId = null,
  geometryHash = null,
  boundaryStatus = null,
  sources = [],
  stateLean2020 = null,
}) {
  const byYear = Object.fromEntries(observations.map((o) => [o.year, o]));
  const o2024 = byYear[2024] || null;
  const o2020 = byYear[2020] || null;
  const o2016 = byYear[2016] || null;

  if (!o2024) {
    return {
      id,
      scope,
      name,
      available: false,
      reason: "missing-2024-presidential",
      lean: null,
      leanRounded: null,
      structuralMargin: null,
      display: "Unavailable",
      tier: "unavailable",
      weights: null,
      years: observations.map((o) => o.year),
      observations,
      geometryId,
      geometryHash,
      boundaryStatus,
      sources,
      dynamicAdjustment: null,
    };
  }

  let lean;
  let tier;
  let weights;
  if (o2020) {
    lean = baselineTwoElection(o2024.lean, o2020.lean);
    tier = "two-election-verified";
    weights = { "2024": WEIGHT_2024, "2020": WEIGHT_2020 };
  } else if (Number.isFinite(stateLean2020)) {
    lean = baselineTwoElection(o2024.lean, stateLean2020);
    tier = "2024-plus-state-2020";
    weights = { "2024": WEIGHT_2024, "state-2020": WEIGHT_2020 };
  } else {
    lean = o2024.lean;
    tier = "2024-only";
    weights = { "2024": 1, "2020": 0 };
  }

  return {
    id,
    scope,
    name,
    available: true,
    reason: null,
    lean,
    leanRounded: roundToTenths(lean),
    structuralMargin: lean,
    display: formatDpiLabel(lean),
    tier,
    weights,
    years: observations.map((o) => o.year).sort((a, b) => a - b),
    observations,
    lean2016: o2016 ? o2016.lean : null,
    lean2020: o2020 ? o2020.lean : null,
    lean2024: o2024.lean,
    stateLean2020Used: tier === "2024-plus-state-2020" ? stateLean2020 : null,
    geometryId,
    geometryHash,
    boundaryStatus,
    sources,
    dynamicAdjustment: null,
  };
}

/** Leave-out check: on districts with real 2020, does the state-2020 prior beat 2024-only? */
export function evaluateStatePriorLeaveOut(districts, stateLean2020ById) {
  const rows = [];
  for (const d of districts) {
    if (!Number.isFinite(d.lean2024) || !Number.isFinite(d.lean2020)) continue;
    const stateLean = stateLean2020ById.get(d.state);
    if (!Number.isFinite(stateLean)) continue;
    const truth = baselineTwoElection(d.lean2024, d.lean2020);
    const prior = baselineTwoElection(d.lean2024, stateLean);
    const only2024 = d.lean2024;
    rows.push({
      id: d.id,
      errorPrior: Math.abs(prior - truth),
      error2024Only: Math.abs(only2024 - truth),
    });
  }
  if (!rows.length) {
    return { sampleSize: 0, passed: false, reason: "no-leave-out-sample" };
  }
  const maePrior = rows.reduce((s, r) => s + r.errorPrior, 0) / rows.length;
  const mae2024Only = rows.reduce((s, r) => s + r.error2024Only, 0) / rows.length;
  const improvedShare = rows.filter((r) => r.errorPrior <= r.error2024Only).length / rows.length;
  const passed = maePrior < mae2024Only && improvedShare >= 0.55;
  return {
    sampleSize: rows.length,
    maePrior: Math.round(maePrior * 1000) / 1000,
    mae2024Only: Math.round(mae2024Only * 1000) / 1000,
    improvedShare: Math.round(improvedShare * 1000) / 1000,
    passed,
    reason: passed
      ? "state-2020-prior-beats-2024-only-on-leave-out"
      : "state-2020-prior-not-better-than-2024-only",
  };
}
