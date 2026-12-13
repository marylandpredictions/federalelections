/**
 * Living hierarchical blend for FEA DPI v2.
 *
 * living = (1 − w_L − w_N) × structural + w_L × localImplied + w_N × M_nat
 * where w_N = w_N0 × (1 − w_L) so national climate only fills gaps.
 * Total non-structural weight is capped so elections remain the backbone.
 */

import { formatDpiLabel, roundToTenths } from "./structural.mjs";

export const DYNAMIC_STATUS = "published-hierarchical-v2";
export const MAX_NON_STRUCTURAL = 0.35;
export const NATIONAL_BASE_WEIGHT = 0.18;
export const LOCAL_WEIGHT_CAP = 0.35;
/** Max share of local evidence mass that may come from forward Kalshi (2027/2028). */
export const FORWARD_LOCAL_SHARE_CAP = 0.25;

const FORWARD_KINDS = new Set(["kalshi-forward"]);
const HARD_LOCAL_KINDS = new Set([
  "house-2026-pv-state",
  "house-2026-district",
  "senate-2026-state",
  "governor-2026-state",
  "special-runoff",
  "polling-reference",
  "kalshi-market",
]);

/**
 * Release gate for living adjustments. v2 publishes a simple hierarchical blend
 * whenever climate and/or local evidence modules are available (no leave-out gate).
 */
export function evaluateDynamicReleaseGate({
  evidenceLedger,
  structuralRows,
  validationReport = null,
  nationalClimate = null,
} = {}) {
  void structuralRows;
  void validationReport;
  const localRows = (evidenceLedger?.livingEvidence || []).filter((e) => e.included && Number.isFinite(e.impliedMargin));
  const hasClimate = Number.isFinite(nationalClimate?.margin);
  const publish = hasClimate || localRows.length > 0;
  const reasons = [];
  if (!hasClimate) reasons.push("no-national-climate-margin");
  if (!localRows.length) reasons.push("no-included-local-living-evidence");
  return {
    status: publish ? DYNAMIC_STATUS : "structural-only",
    publish,
    reasons: publish ? [] : reasons,
    includedEvidenceCount: localRows.length,
    hasClimate,
    message: publish
      ? "Hierarchical living blend published (local evidence + national climate fill-in)."
      : "Structural only: no living evidence or national climate available",
  };
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

/**
 * Local evidence weight from recency + coverage proxies on living evidence rows.
 * Forward Kalshi mass is hard-capped inside the local bucket so far-horizon
 * winner markets cannot dominate when hard local signals (House PV, etc.) exist.
 */
export function localEvidenceWeight(
  rowsForPlace,
  { asOf = null, forwardShareCap = FORWARD_LOCAL_SHARE_CAP } = {},
) {
  if (!rowsForPlace?.length) {
    return { weight: 0, impliedMargin: null, sources: [], kinds: [], forwardShare: 0 };
  }
  const asOfMs = asOf ? Date.parse(asOf) : Date.now();
  const weighted = [];
  for (const row of rowsForPlace) {
    if (!Number.isFinite(row.impliedMargin)) continue;
    const ageDays = Number.isFinite(Date.parse(row.date))
      ? Math.max(0, (asOfMs - Date.parse(row.date)) / 86400000)
      : 90;
    const recency = Math.pow(0.5, ageDays / 45);
    const coverage = clamp(Number(row.coverageScore) || 0.35, 0.1, 1);
    let w = recency * coverage * (Number(row.weightBoost) || 1);
    if (w <= 0) continue;
    const forward = FORWARD_KINDS.has(row.kind);
    weighted.push({
      row,
      w,
      forward,
      margin: row.impliedMargin,
      source: row.sourcePath || row.electionId || row.source,
    });
  }
  if (!weighted.length) {
    return { weight: 0, impliedMargin: null, sources: [], kinds: [], forwardShare: 0 };
  }

  let hardMass = weighted.filter((x) => !x.forward).reduce((s, x) => s + x.w, 0);
  let forwardMass = weighted.filter((x) => x.forward).reduce((s, x) => s + x.w, 0);
  let forwardShare = 0;
  if (forwardMass > 0 && hardMass + forwardMass > 0) {
    const rawShare = forwardMass / (hardMass + forwardMass);
    if (rawShare > forwardShareCap && hardMass > 0) {
      const scale = (forwardShareCap * hardMass) / ((1 - forwardShareCap) * forwardMass);
      for (const x of weighted) {
        if (x.forward) x.w *= scale;
      }
      forwardMass *= scale;
    } else if (hardMass <= 0) {
      // No hard local signal: keep forward but it still goes through LOCAL_WEIGHT_CAP.
    }
    forwardShare = forwardMass / (hardMass + forwardMass);
  }

  let wSum = 0;
  let mSum = 0;
  const sources = [];
  for (const x of weighted) {
    wSum += x.w;
    mSum += x.w * x.margin;
    sources.push(x.source);
  }
  const weight = LOCAL_WEIGHT_CAP * (1 - Math.exp(-wSum));
  const kinds = [...new Set(weighted.map((x) => x.row.kind).filter(Boolean))];
  return {
    weight,
    impliedMargin: mSum / wSum,
    sources: [...new Set(sources.filter(Boolean))],
    kinds,
    forwardShare: roundToTenths(forwardShare * 100) / 100,
    hardMass,
    forwardMass,
  };
}

/** Classify how much living evidence is driving a place. */
export function evidenceConfidence({ localWeight = 0, nationalWeight = 0, kinds = [] } = {}) {
  const hard = kinds.some((k) => HARD_LOCAL_KINDS.has(k) && k !== "kalshi-market" && k !== "polling-reference")
    || kinds.some((k) => String(k).startsWith("house-2026") || String(k).startsWith("senate-2026") || String(k).startsWith("governor-2026") || k === "special-runoff");
  if (localWeight >= 0.18 && hard) {
    return { level: "thick-local", label: "Thick local" };
  }
  if (localWeight >= 0.08) {
    return { level: "thin-local", label: "Thin local" };
  }
  if (nationalWeight > 0.02) {
    return { level: "climate-only", label: "Climate fill-in" };
  }
  return { level: "structural-only", label: "Presidential only" };
}

const LOCAL_KIND_LABELS = {
  "house-2026-pv-state": "2026 House PV",
  "house-2026-district": "2026 House seat",
  "senate-2026-state": "2026 Senate",
  "governor-2026-state": "2026 Governor",
  "special-runoff": "Special / runoff",
  "kalshi-market": "Kalshi",
  "kalshi-forward": "Kalshi forward",
  "polling-reference": "Race polls",
};

export function localSignalHints(rowsForPlace = []) {
  const hints = [];
  const seen = new Set();
  for (const row of rowsForPlace) {
    if (!row.included || !Number.isFinite(row.impliedMargin)) continue;
    const kind = row.kind || "other";
    if (seen.has(kind)) continue;
    seen.add(kind);
    hints.push({
      kind,
      label: LOCAL_KIND_LABELS[kind] || kind,
      margin: row.impliedMargin,
      display: formatDpiLabel(row.impliedMargin),
    });
  }
  return hints;
}

/**
 * Hierarchical living blend for one jurisdiction.
 */
export function blendLivingMargin({
  structuralMargin,
  localWeight = 0,
  localImplied = null,
  nationalMargin = null,
  nationalBaseWeight = NATIONAL_BASE_WEIGHT,
  maxNonStructural = MAX_NON_STRUCTURAL,
} = {}) {
  if (!Number.isFinite(structuralMargin)) {
    return {
      livingMargin: null,
      structuralMargin: null,
      weights: { structural: 1, local: 0, national: 0 },
      adjustment: null,
    };
  }

  let wL = Number.isFinite(localImplied) ? clamp(localWeight, 0, LOCAL_WEIGHT_CAP) : 0;
  let wN0 = Number.isFinite(nationalMargin) ? nationalBaseWeight : 0;
  let wN = wN0 * (1 - wL);

  // Cap total non-structural share.
  const nonStruct = wL + wN;
  if (nonStruct > maxNonStructural && nonStruct > 0) {
    const scale = maxNonStructural / nonStruct;
    wL *= scale;
    wN *= scale;
  }

  const wS = 1 - wL - wN;
  const living =
    wS * structuralMargin
    + (wL > 0 ? wL * localImplied : 0)
    + (wN > 0 ? wN * nationalMargin : 0);

  return {
    livingMargin: living,
    structuralMargin,
    weights: {
      structural: roundToTenths(wS * 100) / 100,
      local: roundToTenths(wL * 100) / 100,
      national: roundToTenths(wN * 100) / 100,
    },
    adjustment: roundToTenths(living - structuralMargin),
  };
}

/**
 * Apply living blend across structural rows.
 */
export function estimateDynamicAdjustments({
  structuralRows,
  evidenceLedger,
  gate,
  nationalClimate = null,
  asOf = null,
} = {}) {
  const livingById = new Map();
  for (const row of evidenceLedger?.livingEvidence || []) {
    if (!row.included || !row.jurisdictionId || !Number.isFinite(row.impliedMargin)) continue;
    if (!livingById.has(row.jurisdictionId)) livingById.set(row.jurisdictionId, []);
    livingById.get(row.jurisdictionId).push(row);
  }

  const nationalMargin = Number.isFinite(nationalClimate?.margin) ? nationalClimate.margin : null;
  const adjustments = [];

  if (!gate?.publish && !Number.isFinite(nationalMargin) && livingById.size === 0) {
    return {
      status: gate?.status || "structural-only",
      adjustments: [],
      message: gate?.message || "Not published: insufficient living evidence",
      nationalClimate: nationalClimate || null,
    };
  }

  for (const row of structuralRows || []) {
    if (!row.available || !Number.isFinite(row.lean)) continue;
    const localRows = livingById.get(row.id) || [];
    const local = localEvidenceWeight(localRows, { asOf });
    const blended = blendLivingMargin({
      structuralMargin: row.lean,
      localWeight: local.weight,
      localImplied: local.impliedMargin,
      nationalMargin,
    });
    const livingRounded = roundToTenths(blended.livingMargin);
    const confidence = evidenceConfidence({
      localWeight: blended.weights.local,
      nationalWeight: blended.weights.national,
      kinds: local.kinds,
    });
    adjustments.push({
      id: row.id,
      scope: row.scope,
      structuralMargin: row.lean,
      structuralRounded: roundToTenths(row.lean),
      livingMargin: blended.livingMargin,
      livingRounded,
      display: formatDpiLabel(blended.livingMargin),
      adjustment: blended.adjustment,
      weights: blended.weights,
      localSources: local.sources,
      localImplied: Number.isFinite(local.impliedMargin) ? local.impliedMargin : null,
      localImpliedDisplay: Number.isFinite(local.impliedMargin)
        ? formatDpiLabel(local.impliedMargin)
        : null,
      nationalMargin: Number.isFinite(nationalMargin) ? nationalMargin : null,
      nationalDisplay: Number.isFinite(nationalMargin) ? formatDpiLabel(nationalMargin) : null,
      localSignals: localSignalHints(localRows),
      confidence,
      forwardShare: local.forwardShare ?? 0,
    });
  }

  return {
    status: DYNAMIC_STATUS,
    adjustments,
    message: "Hierarchical living blend applied",
    nationalClimate: nationalClimate
      ? {
          margin: nationalClimate.margin,
          marginRounded: roundToTenths(nationalClimate.margin),
          display: formatDpiLabel(nationalClimate.margin),
          asOf: nationalClimate.asOf || null,
          sourcePath: nationalClimate.sourcePath || "data/polling/generic-ballot.json",
        }
      : null,
  };
}
