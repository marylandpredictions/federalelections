import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  canonicalizeDistrictId,
  loadDistrictGeography,
  validateVoteRow,
  assertUniqueGeometryIds,
} from "./geography.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

export const INPUT_PATHS = {
  pres2024Districts: "data/baselines/pres-2024-districts.json",
  pres2020Districts: "data/baselines/pres-2020-districts.json",
  pres2016Districts: "data/baselines/pres-2016-districts.json",
  pres2024States: "data/baselines/pres-2024-states.json",
  pres2020States: "data/baselines/pres-2020-states.json",
  pres2016States: "data/baselines/pres-2016-states.json",
  districtGeography: "data/results/district-geography.json",
  mapAssets: "data/results/map-assets.json",
  house2024: "data/results/comparisons/house-2024-districts.json",
  senateLast: "data/results/comparisons/senate-last-states.json",
  governorLast: "data/results/comparisons/governor-last-states.json",
};

export function repoPath(rel) {
  return resolve(ROOT, rel);
}

export function fileSha256(absPath) {
  // Normalize CRLF so source provenance hashes are identical on Windows and CI.
  const text = readFileSync(absPath, "utf8").replace(/\r\n/g, "\n");
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function readJson(rel) {
  const abs = repoPath(rel);
  return {
    path: rel,
    abs,
    sha256: fileSha256(abs),
    data: JSON.parse(readFileSync(abs, "utf8")),
  };
}

function indexDistricts(payload, year) {
  const byId = new Map();
  const issues = [];
  for (const row of payload.districts || []) {
    const id = canonicalizeDistrictId(row.id);
    if (!id) {
      issues.push({ year, id: row.id, issues: ["non-canonical-id"] });
      continue;
    }
    const rowIssues = validateVoteRow(row, { requireGeometry: true });
    if (rowIssues.length) {
      issues.push({ year, id, issues: rowIssues });
      continue;
    }
    if (byId.has(id)) {
      issues.push({ year, id, issues: ["duplicate-id"] });
      continue;
    }
    byId.set(id, { ...row, id, year: row.year ?? year });
  }
  return { byId, issues, meta: {
    source: payload.source || null,
    sourceUrl: payload.sourceUrl || null,
    sourceSha256: payload.sourceSha256 || null,
    year: payload.year ?? year,
    marginBasis: payload.marginBasis || null,
  }};
}

function indexStates(payload, year) {
  const byId = new Map();
  const issues = [];
  for (const row of payload.states || []) {
    const id = String(row.state || "").toUpperCase();
    const rowIssues = validateVoteRow(row, { requireGeometry: false });
    if (rowIssues.length) {
      issues.push({ year, id, issues: rowIssues });
      continue;
    }
    if (byId.has(id)) {
      issues.push({ year, id, issues: ["duplicate-id"] });
      continue;
    }
    byId.set(id, { ...row, state: id, year });
  }
  return { byId, issues, meta: {
    source: payload.source || null,
    sourceUrl: payload.sourceUrl || null,
    sourceSha256: payload.sourceSha256 || null,
    retrievedAt: payload.retrievedAt || null,
    controls: payload.controls || null,
    verification: payload.verification || null,
    year,
    marginBasis: payload.marginBasis || null,
  }};
}

/**
 * Load and validate all DPI presidential inputs against current district geography.
 */
export function loadDpiInputs() {
  const files = {};
  for (const [key, rel] of Object.entries(INPUT_PATHS)) {
    try {
      files[key] = readJson(rel);
    } catch (err) {
      if (["house2024", "senateLast", "governorLast"].includes(key)) {
        files[key] = { path: rel, abs: repoPath(rel), sha256: null, data: null, missing: true, error: String(err.message || err) };
        continue;
      }
      throw err;
    }
  }

  const geo = loadDistrictGeography(files.districtGeography.data);
  const geoAudit = assertUniqueGeometryIds(geo);

  const d2024 = indexDistricts(files.pres2024Districts.data, 2024);
  const d2020 = indexDistricts(files.pres2020Districts.data, 2020);
  const d2016 = indexDistricts(files.pres2016Districts.data, 2016);
  const s2024 = indexStates(files.pres2024States.data, 2024);
  const s2020 = indexStates(files.pres2020States.data, 2020);
  const s2016 = indexStates(files.pres2016States.data, 2016);

  // Align 2024 districts to current geography geometry IDs.
  const aligned2024 = new Map();
  const geographyMismatches = [];
  for (const [id, row] of d2024.byId) {
    const meta = geo[id];
    if (!meta) {
      geographyMismatches.push({ id, reason: "missing-from-district-geography" });
      continue;
    }
    if (row.geometryId !== meta.geometryId) {
      geographyMismatches.push({
        id,
        reason: "geometryId-mismatch",
        baselineGeometryId: row.geometryId,
        geographyGeometryId: meta.geometryId,
      });
      continue;
    }
    aligned2024.set(id, row);
  }

  // 2020 comparable only when same district id AND same geometryId as current 2024 row.
  const comparable2020 = new Map();
  const missing2020 = [];
  for (const [id, row24] of aligned2024) {
    const row20 = d2020.byId.get(id);
    if (!row20) {
      missing2020.push({ id, reason: "no-2020-row" });
      continue;
    }
    if (row20.geometryId !== row24.geometryId) {
      missing2020.push({
        id,
        reason: "geometryId-changed",
        geometryId2024: row24.geometryId,
        geometryId2020: row20.geometryId,
      });
      continue;
    }
    comparable2020.set(id, row20);
  }

  const sources = Object.entries(files)
    .filter(([, f]) => f && !f.missing)
    .map(([id, f]) => ({
      id,
      path: f.path,
      sha256: f.sha256,
      url: f.data?.sourceUrl || f.data?.sources?.[0]?.url || null,
      sourceLabel: f.data?.source || null,
      embeddedSourceSha256: f.data?.sourceSha256 || null,
    }));

  return {
    root: ROOT,
    files,
    sources,
    geography: geo,
    geoAudit,
    districts: {
      y2024: aligned2024,
      y2020: comparable2020,
      y2020All: d2020.byId,
      y2016: d2016.byId,
      missing2020,
      geographyMismatches,
      issues: [...d2024.issues, ...d2020.issues, ...d2016.issues],
      meta: { y2024: d2024.meta, y2020: d2020.meta, y2016: d2016.meta },
    },
    states: {
      y2024: s2024.byId,
      y2020: s2020.byId,
      y2016: s2016.byId,
      issues: [...s2024.issues, ...s2020.issues, ...s2016.issues],
      meta: { y2024: s2024.meta, y2020: s2020.meta, y2016: s2016.meta },
    },
  };
}
