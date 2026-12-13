/** Canonical jurisdiction IDs and current-boundary helpers for FEA DPI. */

export const STATE_FIPS = {
  AL: "01", AK: "02", AZ: "04", AR: "05", CA: "06", CO: "08", CT: "09", DE: "10",
  DC: "11", FL: "12", GA: "13", HI: "15", ID: "16", IL: "17", IN: "18", IA: "19",
  KS: "20", KY: "21", LA: "22", ME: "23", MD: "24", MA: "25", MI: "26", MN: "27",
  MS: "28", MO: "29", MT: "30", NE: "31", NV: "32", NH: "33", NJ: "34", NM: "35",
  NY: "36", NC: "37", ND: "38", OH: "39", OK: "40", OR: "41", PA: "42", RI: "44",
  SC: "45", SD: "46", TN: "47", TX: "48", UT: "49", VT: "50", VA: "51", WA: "53",
  WV: "54", WI: "55", WY: "56",
};

export const FIPS_TO_STATE = Object.fromEntries(
  Object.entries(STATE_FIPS).map(([abbr, fips]) => [fips, abbr])
);

export const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia",
  FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana",
  ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada",
  NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota",
  TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia",
  WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};

/** Canonical House district id: ST-AL or ST-01. */
export function canonicalizeDistrictId(raw) {
  if (raw == null) return null;
  let s = String(raw).trim().toUpperCase().replace(/\s+/g, "");
  s = s.replace(/^HOUSE-/, "");
  if (/^[A-Z]{2}AL$/.test(s)) return `${s.slice(0, 2)}-AL`;
  if (/^[A-Z]{2}-\d{1,2}$/.test(s)) {
    const [st, num] = s.split("-");
    return `${st}-${String(Number(num)).padStart(2, "0")}`;
  }
  if (/^[A-Z]{2}\d{1,2}$/.test(s)) {
    return `${s.slice(0, 2)}-${String(Number(s.slice(2))).padStart(2, "0")}`;
  }
  if (/^[A-Z]{2}-AL$/.test(s)) return s;
  return null;
}

export function canonicalizeStateId(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toUpperCase();
  if (STATE_FIPS[s]) return s;
  if (/^\d{1,2}$/.test(s)) {
    const fips = s.padStart(2, "0");
    return FIPS_TO_STATE[fips] || null;
  }
  const byName = Object.entries(STATE_NAMES).find(([, name]) => name.toUpperCase() === s);
  return byName ? byName[0] : null;
}

export function districtDisplayName(id) {
  const canon = canonicalizeDistrictId(id);
  if (!canon) return String(id);
  const [st, dist] = canon.split("-");
  const state = STATE_NAMES[st] || st;
  if (dist === "AL") return `${state} at-large`;
  return `${state}’s ${Number(dist)}${ordinal(Number(dist))} District`;
}

function ordinal(n) {
  const v = n % 100;
  if (v >= 11 && v <= 13) return "th";
  switch (n % 10) {
    case 1: return "st";
    case 2: return "nd";
    case 3: return "rd";
    default: return "th";
  }
}

export function validateVoteRow(row, { requireGeometry = false } = {}) {
  const issues = [];
  const d = Number(row.demVotes);
  const r = Number(row.repVotes);
  const t = row.totalVotes == null ? null : Number(row.totalVotes);
  if (!Number.isInteger(d) || d < 0) issues.push("demVotes-not-nonnegative-integer");
  if (!Number.isInteger(r) || r < 0) issues.push("repVotes-not-nonnegative-integer");
  if (Number.isFinite(d) && Number.isFinite(r) && d + r <= 0) issues.push("zero-two-party-denominator");
  if (t != null && (!Number.isInteger(t) || t < 0)) issues.push("totalVotes-invalid");
  if (t != null && Number.isFinite(d) && Number.isFinite(r) && t < d + r) issues.push("totalVotes-lt-D-plus-R");
  if (row.valid === false) issues.push("marked-invalid");
  if (requireGeometry) {
    if (row.geographyVerified !== true) issues.push("geography-not-verified");
    if (!row.geometryId) issues.push("missing-geometryId");
  }
  return issues;
}

export function loadDistrictGeography(geoJson) {
  const districts = geoJson.districts || {};
  const byId = {};
  for (const [id, meta] of Object.entries(districts)) {
    const canon = canonicalizeDistrictId(id);
    if (!canon) continue;
    byId[canon] = {
      id: canon,
      geometryId: meta.geometryId || null,
      geometryHash: meta.sha256 || null,
      congress: meta.congress ?? null,
      currentComparable: meta.currentComparable === true,
      status: meta.status || null,
      sourceUrl: meta.sourceUrl || null,
      verifiedAt: meta.verifiedAt || null,
      geometryFile: meta.geometryFile || null,
    };
  }
  return byId;
}

export function assertUniqueGeometryIds(districtMetaById) {
  const seen = new Map();
  const duplicates = [];
  for (const [id, meta] of Object.entries(districtMetaById)) {
    if (!meta.geometryId) continue;
    if (seen.has(meta.geometryId)) {
      duplicates.push({ geometryId: meta.geometryId, ids: [seen.get(meta.geometryId), id] });
    } else {
      seen.set(meta.geometryId, id);
    }
  }
  return { uniqueCount: seen.size, duplicates };
}
