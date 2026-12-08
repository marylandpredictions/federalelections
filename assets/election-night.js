function boardMotionDuration(ms) { return document.body.dataset.motion==='reduced'||window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms; }
const FIPS_TO_STATE = {
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC",
  "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS",
  "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO",
  "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM", "36": "NY", "37": "NC",
  "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI", "45": "SC", "46": "SD",
  "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV", "55": "WI", "56": "WY"
};

const STATE_NAMES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
  DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois",
  IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana",
  NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming"
};

const STATE_CENTER_LONS = {
  AL: -86.8, AK: -152.4, AZ: -111.7, AR: -92.4, CA: -119.7, CO: -105.5, CT: -72.7, DE: -75.5,
  FL: -82.4, GA: -83.4, HI: -157.5, IA: -93.5, ID: -114.6, IL: -89.2, IN: -86.3, KS: -98.5,
  KY: -85.3, LA: -91.9, MA: -71.8, MD: -76.7, ME: -69.0, MI: -85.5, MN: -94.6, MO: -92.5,
  MS: -89.7, MT: -110.4, NC: -79.0, ND: -100.5, NE: -99.8, NH: -71.6, NJ: -74.5, NM: -106.1,
  NV: -116.6, NY: -75.4, OH: -82.8, OK: -97.5, OR: -120.6, PA: -77.7, RI: -71.6, SC: -80.9,
  SD: -100.2, TN: -86.4, TX: -99.3, UT: -111.7, VA: -78.7, VT: -72.7, WA: -120.8, WI: -89.6,
  WV: -80.6, WY: -107.6
};

const PARTY_COLORS = {
  D: "#1687e8",
  R: "#df2e38",
  I: "#8b5cf6",
  L: "#d6a400",
  G: "#39b86b",
  U: "#6f7d95"
};

const MODE_LABELS = {
  house: "House",
  senate: "Senate",
  governor: "Governor"
};

const CHAMBER_CONFIG = {
  house: { total: 435, majority: 218, unit: "seats" },
  senate: { total: 100, majority: 51, unit: "seats" }
};

const SENATE_NOT_UP_BY_PARTY = { D: 34, R: 31 };
const GOVERNOR_NOT_UP_BY_PARTY = { D: 6, R: 8 };

const MAP_CITY_LABELS = [
  { name: "Los Angeles", state: "CA", lon: -118.2437, lat: 34.0522 },
  { name: "San Diego", state: "CA", lon: -117.1611, lat: 32.7157 },
  { name: "San Francisco", state: "CA", lon: -122.4194, lat: 37.7749 },
  { name: "Sacramento", state: "CA", lon: -121.4944, lat: 38.5816 },
  { name: "Fresno", state: "CA", lon: -119.7871, lat: 36.7378 },
  { name: "Reno", state: "NV", lon: -119.8138, lat: 39.5296 },
  { name: "Las Vegas", state: "NV", lon: -115.1398, lat: 36.1699 },
  { name: "Phoenix", state: "AZ", lon: -112.0740, lat: 33.4484 },
  { name: "Salt Lake City", state: "UT", lon: -111.8910, lat: 40.7608 },
  { name: "Dallas", state: "TX", lon: -96.7970, lat: 32.7767 },
  { name: "Houston", state: "TX", lon: -95.3698, lat: 29.7604 },
  { name: "Austin", state: "TX", lon: -97.7431, lat: 30.2672 },
  { name: "San Antonio", state: "TX", lon: -98.4936, lat: 29.4241 },
  { name: "Des Moines", state: "IA", lon: -93.6091, lat: 41.5868 },
  { name: "Billings", state: "MT", lon: -108.5007, lat: 45.7833 },
  { name: "Missoula", state: "MT", lon: -113.9966, lat: 46.8721 },
  { name: "Sioux Falls", state: "SD", lon: -96.7311, lat: 43.5460 },
  { name: "Bismarck", state: "ND", lon: -100.7837, lat: 46.8083 },
  { name: "Newark", state: "NJ", lon: -74.1724, lat: 40.7357 },
  { name: "Trenton", state: "NJ", lon: -74.7429, lat: 40.2171 },
  { name: "Portland", state: "ME", lon: -70.2553, lat: 43.6591 },
  { name: "Columbia", state: "SC", lon: -81.0348, lat: 34.0007 },
  { name: "Charleston", state: "SC", lon: -79.9311, lat: 32.7765 },
  { name: "Atlanta", state: "GA", lon: -84.3880, lat: 33.7490 },
  { name: "Chicago", state: "IL", lon: -87.6298, lat: 41.8781 },
  { name: "New York", state: "NY", lon: -74.0060, lat: 40.7128 },
  { name: "Philadelphia", state: "PA", lon: -75.1652, lat: 39.9526 },
  { name: "Washington", state: "DC", lon: -77.0369, lat: 38.9072 },
  { name: "Seattle", state: "WA", lon: -122.3321, lat: 47.6062 },
  { name: "Portland", state: "OR", lon: -122.6765, lat: 45.5152 },
  { name: "Boise", state: "ID", lon: -116.2023, lat: 43.6150 },
  { name: "Spokane", state: "WA", lon: -117.4260, lat: 47.6588 },
  { name: "Denver", state: "CO", lon: -104.9903, lat: 39.7392 },
  { name: "Albuquerque", state: "NM", lon: -106.6504, lat: 35.0844 },
  { name: "Tucson", state: "AZ", lon: -110.9747, lat: 32.2226 },
  { name: "Oklahoma City", state: "OK", lon: -97.5164, lat: 35.4676 },
  { name: "Tulsa", state: "OK", lon: -95.9928, lat: 36.1540 },
  { name: "Kansas City", state: "MO", lon: -94.5786, lat: 39.0997 },
  { name: "Omaha", state: "NE", lon: -95.9345, lat: 41.2565 },
  { name: "St. Louis", state: "MO", lon: -90.1994, lat: 38.6270 },
  { name: "Minneapolis", state: "MN", lon: -93.2650, lat: 44.9778 },
  { name: "Milwaukee", state: "WI", lon: -87.9065, lat: 43.0389 },
  { name: "Detroit", state: "MI", lon: -83.0458, lat: 42.3314 },
  { name: "Cleveland", state: "OH", lon: -81.6944, lat: 41.4993 },
  { name: "Columbus", state: "OH", lon: -82.9988, lat: 39.9612 },
  { name: "Cincinnati", state: "OH", lon: -84.5120, lat: 39.1031 },
  { name: "Indianapolis", state: "IN", lon: -86.1581, lat: 39.7684 },
  { name: "Louisville", state: "KY", lon: -85.7585, lat: 38.2527 },
  { name: "Nashville", state: "TN", lon: -86.7816, lat: 36.1627 },
  { name: "Memphis", state: "TN", lon: -90.0490, lat: 35.1495 },
  { name: "New Orleans", state: "LA", lon: -90.0715, lat: 29.9511 },
  { name: "Jackson", state: "MS", lon: -90.1848, lat: 32.2988 },
  { name: "Birmingham", state: "AL", lon: -86.8025, lat: 33.5186 },
  { name: "Charlotte", state: "NC", lon: -80.8431, lat: 35.2271 },
  { name: "Raleigh", state: "NC", lon: -78.6382, lat: 35.7796 },
  { name: "Richmond", state: "VA", lon: -77.4360, lat: 37.5407 },
  { name: "Norfolk", state: "VA", lon: -76.2859, lat: 36.8508 },
  { name: "Baltimore", state: "MD", lon: -76.6122, lat: 39.2904 },
  { name: "Boston", state: "MA", lon: -71.0589, lat: 42.3601 },
  { name: "Providence", state: "RI", lon: -71.4128, lat: 41.8240 },
  { name: "Hartford", state: "CT", lon: -72.6851, lat: 41.7658 },
  { name: "Manchester", state: "NH", lon: -71.4548, lat: 42.9956 },
  { name: "Burlington", state: "VT", lon: -73.2121, lat: 44.4759 },
  { name: "Miami", state: "FL", lon: -80.1918, lat: 25.7617 },
  { name: "Tampa", state: "FL", lon: -82.4572, lat: 27.9506 },
  { name: "Orlando", state: "FL", lon: -81.3792, lat: 28.5383 },
  { name: "Jacksonville", state: "FL", lon: -81.6557, lat: 30.3322 },
  { name: "Fargo", state: "ND", lon: -96.7898, lat: 46.8772 },
  { name: "Rapid City", state: "SD", lon: -103.2310, lat: 44.0805 },
  { name: "Cheyenne", state: "WY", lon: -104.8202, lat: 41.1400 },
  { name: "Little Rock", state: "AR", lon: -92.2896, lat: 34.7465 }
];

function partyColor(party) {
  return window.FEADeskTheme?.resolved.partyColors[String(party || "O").toUpperCase()] || window.FEADeskTheme?.candidateColor({party}) || PARTY_COLORS[String(party || "U").toUpperCase()] || PARTY_COLORS.U;
}

function partyLabel(party) {
  const value = String(party || "U").toUpperCase();
  if (value === "D") return "Democratic";
  if (value === "R") return "Republican";
  if (value === "I") return "Independent";
  if (value === "L") return "Libertarian";
  if (value === "G") return "Green";
  if (value === "NP") return "No party";
  if (value === "U" || value === "O") return "Other";
  return window.FEACandidateOrder?.partyName({ partyCode: party }) || String(party);
}

function partyGroupLabel(party) {
  const value = String(party || "U").toUpperCase();
  if (value === "D") return "Democrats";
  if (value === "R") return "Republicans";
  if (value === "I") return "Independents";
  if (value === "L") return "Libertarians";
  if (value === "G") return "Greens";
  return "Others";
}

function formatPercent(value, digits = 1) {
  if (!Number.isFinite(value)) return "--";
  return `${value.toFixed(digits)}%`;
}

function formatReportingPercent(value, digits = 1) {
  if (!Number.isFinite(value)) return "--";
  return formatPercent(value, digits);
}

function formatVotes(value) {
  return Number.isFinite(value) && value > 0 ? value.toLocaleString() : "0";
}

function formatEasternTime(value = Date.now()) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short"
  }).format(date);
}

function compactVotes(value) {
  const number = Number(value) || 0;
  if (number >= 1000000) return `${(number / 1000000).toFixed(1)}m`;
  if (number >= 1000) return `${(number / 1000).toFixed(0)}k`;
  return formatVotes(number);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

function stringToNumber(value) {
  let hash = 0;
  for (const character of String(value || "")) hash = ((hash << 5) - hash) + character.charCodeAt(0);
  return Math.abs(hash);
}

function safePercent(candidate, raceTotal) {
  if (Number.isFinite(candidate.percent) && candidate.percent > 0) return candidate.percent;
  if (raceTotal > 0 && Number.isFinite(candidate.votes)) return (candidate.votes / raceTotal) * 100;
  return Number.isFinite(candidate.percent) ? candidate.percent : 0;
}

function hasVotes(race) {
  return (race?.candidates || []).some((candidate) => Number.isFinite(candidate.votes) && candidate.votes > 0);
}

function hasActiveResults(race) {
  return hasVotes(race) || Number(race?.reportingPercent || 0) > 0;
}

function callProvenance(race) {
  if (window.FEA_ATLAS) return isActuallyCalled(race) ? "Winner" : "";
  return "FEA projects";
}
function reportingLabel(race) {
  const expected = race.expectedVotePercent ?? race.estimatedVoteReporting;
  if (window.FEA_ATLAS) {
    if (expected != null && expected >= 99.95) return "Final";
    if (expected != null) return `${formatReportingPercent(expected)} counted`;
    if (hasVotes(race)) return "Votes reported";
    return "No votes yet";
  }
  if (expected != null) return `${formatReportingPercent(expected)} expected vote in`;
  if (race.reportingPercent != null) return `${formatReportingPercent(race.reportingPercent)} precincts reporting`;
  return "Reporting estimate unavailable";
}

function isActuallyCalled(race) {
  return race?.status === "called" || !!race?.calls?.length;
}

function totalVotes(race) {
  return (race?.candidates || []).reduce((sum, candidate) => sum + (Number(candidate.votes) || 0), 0);
}

function raceSnapshotKey(race) {
  return `fea-election-night-${/fea-results-lab-26|election-night.html/.test(window.location.pathname) ? "lab" : "public"}-snapshot:${race?.id || race?.title || "race"}`;
}

function currentRaceSnapshot(race) {
  const next = {};
  const total = totalVotes(race);
  for (const candidate of race?.candidates || []) next[candidate.name] = safePercent(candidate, total);
  return next;
}

function storedRaceSnapshot(race) {
  try {
    const saved = JSON.parse(localStorage.getItem(raceSnapshotKey(race)) || "{}");
    return saved && typeof saved === "object" ? saved : {};
  } catch {
    return {};
  }
}

function candidatePreviousPercent(race, candidate) {
  const saved = race?.__viewBaseline || storedRaceSnapshot(race);
  return Number(saved?.[candidate.name]);
}

function saveRaceSnapshot(race) {
  if (!race || !hasActiveResults(race)) return;
  try {
    localStorage.setItem(raceSnapshotKey(race), JSON.stringify(currentRaceSnapshot(race)));
  } catch {
    // Ignore private-browsing storage failures.
  }
}

function ensureRaceSnapshot(race) {
  if (!race || !hasActiveResults(race)) return;
  if (race.__viewBaseline) return;
  const stored = storedRaceSnapshot(race);
  if (Object.keys(stored).length) {
    race.__viewBaseline = stored;
    return;
  }
  race.__viewBaseline = currentRaceSnapshot(race);
  saveRaceSnapshot(race);
}

function refreshRaceSnapshotBaseline(race) {
  if (!race || !hasActiveResults(race)) return;
  const stored = storedRaceSnapshot(race);
  race.__viewBaseline = Object.keys(stored).length ? stored : currentRaceSnapshot(race);
}

function topCandidates(race, limit = 3) {
  const total = totalVotes(race);
  const live = hasActiveResults(race);
  const order = globalThis.FEACandidateOrder?.orderCandidates || globalThis.FEAResultsUI?.orderCandidates;
  const rows = (race?.candidates || []).map((candidate) => ({ ...candidate, percent: safePercent(candidate, total) }));
  return (order ? order(rows, { live }) : rows.sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0))).slice(0, limit);
}

function countyTopCandidatesForElectionNight(county, limit = 3) {
  return [...(county?.candidates || [])]
    .map((candidate) => ({
      ...candidate,
      votes: Number(candidate.votes) || 0,
      percent: Number.isFinite(Number(candidate.percent)) ? Number(candidate.percent) : 0
    }))
    .sort((a, b) => (b.votes || b.percent || 0) - (a.votes || a.percent || 0))
    .slice(0, limit);
}

function countyPartyRows(county, limit = 3) {
  const groups = new Map();
  for (const candidate of county?.candidates || []) {
    const party = normalizedPartyCode(candidate);
    const current = groups.get(party) || { party, votes: 0 };
    current.votes += Number(candidate.votes) || 0;
    groups.set(party, current);
  }
  const total = [...groups.values()].reduce((sum, row) => sum + row.votes, 0);
  return [...groups.values()]
    .map((row) => ({ ...row, percent: total ? (row.votes / total) * 100 : 0 }))
    .sort((a, b) => b.votes - a.votes)
    .slice(0, limit);
}

function cleanCountyName(value) {
  return String(value || "")
    .replace(/\s+(County|Parish|Borough|Census Area|Municipality)$/i, "")
    .trim();
}

function regionLookupKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "");
}

function countyLookupForElectionNight(race) {
  const lookup = new Map();
  for (const county of race?.counties || []) {
    const cleanName = cleanCountyName(county.name);
    if (county.fips) lookup.set(String(county.fips).padStart(5, "0"), county);
    lookup.set(String(county.name || "").toLowerCase(), county);
    lookup.set(String(cleanName).toLowerCase(), county);
    lookup.set(regionLookupKey(county.name), county);
    lookup.set(regionLookupKey(cleanName), county);
    if (/^(town|city|municipality|township|minor civil division|cousub)$/i.test(county.type || '')) {
      const key = 'local:' + regionLookupKey(String(county.name || '').replace(/\s+(town|city|township)$/i,''));
      // Repeated names require an exact GEOID, never an arbitrary name join.
      lookup.set(key, lookup.has(key) ? null : county);
    }
  }
  return lookup;
}

function featureStateFipsForElectionNight(feature) {
  const props = feature?.properties || {};
  const explicit = props.STATE || props.STATEFP;
  if (explicit) return String(explicit).padStart(2, "0");
  const id = String(feature?.id || "");
  return id.length >= 2 ? id.slice(0, 2).padStart(2, "0") : "";
}

function featureCountyFipsForElectionNight(feature) {
  const props = feature?.properties || {};
  // A county-within-district GEOID is a composite (for example 4801405),
  // not the county FIPS (48405). Municipal GEOIDs remain distinct local IDs.
  if(props.localType==='municipality')return String(feature?.id||props.GEOID||'');
  if(props.localType==='state-house-district')return String(feature?.id||props.reportingUnitId||'');
  const county=props.countyFips || ((props.STATEFP||props.STATE)&&(props.COUNTYFP||props.COUNTY) ? `${props.STATEFP||props.STATE}${props.COUNTYFP||props.COUNTY}` : null);
  return String(county || feature?.id || props.GEOID || '').padStart(5,'0');
}

function countyForFeature(feature, lookup) {
  const props = feature?.properties || {};
  if (props.localType === 'municipality')
    return lookup.get(featureCountyFipsForElectionNight(feature)) || lookup.get('local:' + regionLookupKey(String(props.NAME || '').replace(/\s+(town|city|township)$/i,''))) || null;
  if (props.localType === 'state-house-district')
    return lookup.get(featureCountyFipsForElectionNight(feature)) || null;
  const countyName = props.countyName || props.NAME || "";
  const cleanName = cleanCountyName(countyName);
  return lookup.get(featureCountyFipsForElectionNight(feature))
    || lookup.get(String(countyName).toLowerCase())
    || lookup.get(String(cleanName).toLowerCase())
    || lookup.get(regionLookupKey(countyName))
    || lookup.get(regionLookupKey(cleanName))
    || null;
}

function stateFipsForElectionNight(state) {
  const target = String(state || "").toUpperCase();
  return Object.entries(FIPS_TO_STATE).find(([, abbr]) => abbr === target)?.[0] || "";
}

function projectedRingPath(ring, projection) {
  const points = ring
    .map((point) => projection(point))
    .filter(Boolean);
  if (points.length < 3) return "";
  return `${points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(2)},${y.toFixed(2)}`).join("")}Z`;
}

function projectedFeaturePath(feature, projection) {
  const geometry = feature?.geometry;
  if (!geometry) return "";
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates || [];
  return polygons
    .flatMap((polygon) => polygon.map((ring) => projectedRingPath(ring, projection)))
    .filter(Boolean)
    .join("");
}

// Planar centroid of the largest projected outer ring, so bubbles sit inside the main landmass.
function projectedFeatureCentroid(feature, projection) {
  const geometry = feature?.geometry;
  if (!geometry || !projection || !window.d3) return null;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates || [];
  let best = null, bestArea = 0;
  for (const polygon of polygons) {
    const ring = (polygon?.[0] || []).map((point) => projection(point)).filter(Boolean);
    if (ring.length < 3) continue;
    const area = Math.abs(d3.polygonArea(ring));
    if (area > bestArea) {
      bestArea = area;
      best = d3.polygonCentroid(ring);
    }
  }
  return best;
}

function raceLeader(race) {
  if (!hasActiveResults(race)) return null;
  return topCandidates(race, 1)[0] || null;
}

function raceWinnerParty(race) {
  const winner = (race?.candidates || []).find((candidate) => candidate.isWinner && isActuallyCalled(race));
  return normalizedPartyCode(winner || raceLeader(race) || {});
}

const SHIFT_BASELINE = "pres-2024";

function marginShadeEnabled() {
  if (typeof window === "undefined" || !window.FEA_ATLAS) return true;
  try {
    const stored = localStorage.getItem("feaResultsMarginShade");
    if (stored === "flat") return false;
    if (stored === "margin") return true;
  } catch {}
  return true;
}

function setMarginShadeEnabled(enabled) {
  try { localStorage.setItem("feaResultsMarginShade", enabled ? "margin" : "flat"); } catch {}
}

// YAPms-inspired margin bands (pts). Light wash → full FEA party color.
const MARGIN_BAND_THRESHOLDS = { tilt: 1, lean: 3, likely: 7, safe: 12 };
const MARGIN_BAND_STRENGTH = { tossup: 0.22, tilt: 0.38, lean: 0.55, likely: 0.74, safe: 0.96 };
const COUNTY_MARGIN_NEUTRAL = "#e8edf6";
const NATIONAL_MARGIN_NEUTRAL = "#d5dbe8";

function marginBand(marginPct) {
  const abs = Math.abs(Number(marginPct));
  if (!Number.isFinite(abs) || abs < MARGIN_BAND_THRESHOLDS.tilt) return "tossup";
  if (abs < MARGIN_BAND_THRESHOLDS.lean) return "tilt";
  if (abs < MARGIN_BAND_THRESHOLDS.likely) return "lean";
  if (abs < MARGIN_BAND_THRESHOLDS.safe) return "likely";
  return "safe";
}

function marginBandStrength(marginPct) {
  return MARGIN_BAND_STRENGTH[marginBand(marginPct)] ?? MARGIN_BAND_STRENGTH.tossup;
}

function mixMapColor(base, strength, neutralFallback = "#cfd6e5") {
  if (window.FEADeskTheme?.mix) {
    return FEADeskTheme.mix(neutralFallback, base, strength);
  }
  if (typeof d3?.interpolateRgb === "function") {
    return d3.interpolateRgb(neutralFallback, base)(strength);
  }
  return base;
}

function leadersMarginPct(leaders = []) {
  const a = Number(leaders[0]?.percent);
  const b = Number(leaders[1]?.percent);
  if (!Number.isFinite(a)) return NaN;
  if (!Number.isFinite(b)) return Math.max(0, a);
  return Math.max(0, a - b);
}

function previousControlParty(race, seatControl) {
  if (!race) return null;
  const direct = String(race.seatParty || race.incumbentParty || race.hold || "").toUpperCase();
  if (direct === "D" || direct === "R" || direct === "I") return direct;
  const incumbents = (race.candidates || []).filter((candidate) => candidate.incumbent);
  const parties = [...new Set(incumbents.map((candidate) => normalizedPartyCode(candidate)).filter((party) => party === "D" || party === "R" || party === "I"))];
  if (parties.length === 1) return parties[0];
  const fromMap = seatControl?.get?.(race.id) || seatControl?.[race.id];
  const mapped = String(fromMap || "").toUpperCase();
  return mapped === "D" || mapped === "R" || mapped === "I" ? mapped : null;
}

function isPartisanFlip(race, seatControl) {
  if (!isActuallyCalled(race)) return false;
  const previous = previousControlParty(race, seatControl);
  const winner = raceWinnerParty(race);
  if (!previous || !winner) return false;
  return previous !== winner;
}

function raceColor(race, options = {}) {
  const neutral = window.FEADeskTheme?.resolved.tokens["map-neutral"] || "#5f6b80";
  if (!race || (!hasActiveResults(race) && !isActuallyCalled(race))) return neutral;
  const leaders = topCandidates(race, 2);
  const called = isActuallyCalled(race);
  const call = race.calls?.[0];
  const leader = call
    ? race.candidates.find((c) => c.name === call.candidate) || leaders[0]
    : leaders[0];
  if (!leader) return neutral;
  const base = window.FEADeskTheme
    ? FEADeskTheme.candidateColor(leader, race.candidates)
    : partyColor(normalizedPartyCode(leader));
  // Called races: solid hold color (flip stripes applied separately via fill pattern).
  if (called) return base;
  if (!marginShadeEnabled()) return mixMapColor(base, 0.62, NATIONAL_MARGIN_NEUTRAL);
  const marginPct = leadersMarginPct(leaders);
  if (!Number.isFinite(marginPct)) return mixMapColor(base, MARGIN_BAND_STRENGTH.tossup, NATIONAL_MARGIN_NEUTRAL);
  return mixMapColor(base, marginBandStrength(marginPct), NATIONAL_MARGIN_NEUTRAL);
}

function raceMapFill(race, seatControl) {
  const color = raceColor(race, { seatControl });
  if (isPartisanFlip(race, seatControl)) {
    const party = raceWinnerParty(race);
    if (party === "D") return "url(#fea-flip-dem)";
    if (party === "R") return "url(#fea-flip-rep)";
    if (party === "I") return "url(#fea-flip-ind)";
  }
  return color;
}

function liveDemMarginFromCandidates(candidates = []) {
  const votes={D:0,R:0};let total=0;let hasD=false,hasR=false;
  for(const candidate of candidates){const n=Number(candidate.votes)||0;total+=n;const party=normalizedPartyCode(candidate);if(party==="D"){votes.D+=n;hasD=true;}if(party==="R"){votes.R+=n;hasR=true;}}
  return total>0&&hasD&&hasR?(votes.D-votes.R)/total*100:NaN;
}
function raceLiveDemMargin(race) { return liveDemMarginFromCandidates(race?.candidates || []); }
function countyLiveDemMargin(county) { return liveDemMarginFromCandidates(county?.candidates || []); }

function marginColor(margin) {
  const value = Number(margin);
  if (!Number.isFinite(value)) return window.FEADeskTheme?.resolved.tokens["map-neutral"] || "#8a93a5";
  const party = value >= 0 ? "D" : "R";
  return mixMapColor(partyColor(party), marginBandStrength(value), COUNTY_MARGIN_NEUTRAL);
}

function countyLiveColor(county) {
  const rawLeaders = countyTopCandidatesForElectionNight(county, 2);
  const total = (county?.candidates || []).reduce((sum, c) => sum + (Number(c.votes) || 0), 0);
  const leaders = rawLeaders.map((candidate) => ({
    ...candidate,
    percent: Number.isFinite(Number(candidate.percent)) && Number(candidate.percent) > 0
      ? Number(candidate.percent)
      : (total > 0 ? (Number(candidate.votes) || 0) / total * 100 : 0),
  }));
  const leader = leaders[0];
  if (!leader || (!(Number(leader.votes) > 0) && !(Number(leader.percent) > 0))) {
    return window.FEADeskTheme?.resolved.tokens["map-neutral"] || "#8a93a5";
  }
  const base = window.FEADeskTheme
    ? FEADeskTheme.candidateColor(leader, county.candidates)
    : candidateColor(leader);
  // County results: margin magnitude only — never hold/flip styling.
  return mixMapColor(base, marginBandStrength(leadersMarginPct(leaders)), COUNTY_MARGIN_NEUTRAL);
}

function reportingMeterMarkup(percent, label) {
  if (!Number.isFinite(percent)) return "";
  const clamped = Math.max(0, Math.min(100, percent));
  return `<span class="election-map-tooltip-reporting"><span class="election-map-tooltip-reporting-label">${escapeHtml(label || `${formatReportingPercent(clamped)} expected vote in`)}</span><span class="election-map-tooltip-reporting-track" aria-hidden="true"><i style="width:${clamped}%"></i></span></span>`;
}

function shiftNoteMarkup(note) {
  if (!note) return "";
  const match = String(note).match(/^\s*([DR])\s+shift\s+\+/i);
  if (match) {
    const party = match[1].toUpperCase();
    return `<div class="election-map-tooltip-shift is-shift-${party.toLowerCase()}"><span>${escapeHtml(note)}</span></div>`;
  }
  if (/no shift|even|tied/i.test(note) && /shift/i.test(note)) {
    return `<div class="election-map-tooltip-shift is-shift-neutral"><span>${escapeHtml(note)}</span></div>`;
  }
  return `<div class="election-map-tooltip-muted comparison-note">${escapeHtml(note)}</div>`;
}

function partyPopularVote(races) {
  const totals = { D: 0, R: 0, I: 0 };
  for (const race of races || []) {
    for (const candidate of race.candidates || []) {
      const party = normalizedPartyCode(candidate);
      if (party === "D" || party === "R" || party === "I") totals[party] += Number(candidate.votes || 0);
    }
  }
  const total = totals.D + totals.R;
  return {
    dem: total ? (totals.D / total) * 100 : 0,
    rep: total ? (totals.R / total) * 100 : 0,
    margin: total ? Math.abs(totals.D - totals.R) / total * 100 : 0,
    leader: totals.D === totals.R ? "EVEN" : totals.D > totals.R ? "D" : "R"
  };
}

function cleanStatus(status) {
  return String(status || "").toLowerCase();
}

function hasRealNominee(status) {
  const value = cleanStatus(status);
  return value === "nominee" || value === "presumptive" || value === "resolved-or-filed";
}

function candidateName(name, party, status) {
  if (!name || !hasRealNominee(status)) {
    if (party === "D") return "Democrat";
    if (party === "R") return "Republican";
    return "Candidate";
  }
  return name;
}

function normalizeCandidate(candidate) {
  const party = normalizedPartyCode(candidate);
  return {
    ...candidate,
    name: candidate.name || candidate.candidateName || partyLabel(party),
    party,
    votes: Number(candidate.votes) || 0,
    percent: Number.isFinite(Number(candidate.percent)) ? Number(candidate.percent) : 0,
    isWinner: Boolean(candidate.isWinner || candidate.winner),
    incumbent: Boolean(candidate.incumbent || candidate.isIncumbent)
  };
}

function normalizedPartyCode(candidate) {
  const partyText = String(candidate.partyCode || candidate.party || "").trim().toLowerCase();
  const nameText = String(candidate.name || "").trim().toLowerCase();
  if (/^independent( candidate)?$/.test(partyText) || partyText === "ind" || partyText === "i" || nameText.includes("dan osborn")) return "I";
  if (partyText.includes("democrat") || partyText === "dem" || partyText === "d") return "D";
  if (partyText.includes("republican") || partyText === "gop" || partyText === "rep" || partyText === "r") return "R";
  if (partyText.includes("libertarian") || partyText === "l") return "L";
  if (partyText.includes("green") || partyText === "g") return "G";
  if (["np","no party","nonpartisan","no-party"].includes(partyText)) return "NP";
  return String(candidate.partyCode || candidate.party || "U").toUpperCase();
}

function buildFallbackCandidate(party, name, status, percent = 0) {
  return {
    name: candidateName(name, party, status),
    party,
    votes: 0,
    percent,
    isWinner: false,
    incumbent: false
  };
}

function candidateColor(candidate) {
  return window.FEADeskTheme?.candidateColor(candidate) || candidate?.color || partyColor(normalizedPartyCode(candidate));
}

function candidateByName(race, name) {
  const target = String(name || "").trim().toLowerCase();
  return (race?.candidates || []).find((candidate) => String(candidate.name || "").trim().toLowerCase() === target) || null;
}

function percentDeltaBadge(race, candidate) {
  if (!hasActiveResults(race)) return "";
  const previous = candidatePreviousPercent(race, candidate);
  const current = safePercent(candidate, totalVotes(race));
  if (!Number.isFinite(previous)) return "";
  const delta = current - previous;
  if (Math.abs(delta) < 0.1) return "";
  const sign = delta > 0 ? "+" : "";
  return `<small class="race-delta-badge ${delta > 0 ? "is-up" : "is-down"}" title="Change since last viewed">${sign}${delta.toFixed(1)}</small>`;
}

function racePathTracker(race) {
  if (!hasVotes(race)) return "";
  const [leader, runnerUp] = topCandidates(race, 2);
  if (!leader || !runnerUp) return "";
  const gap = Math.max(0, leader.votes - runnerUp.votes);
  return `<div class="race-path-card"><strong>Current vote gap</strong><span>${escapeHtml(leader.name)} leads by ${formatVotes(gap)} votes. Counting continues.</span></div>`;
}

function lateVoteWatch(race) {
  const state = String(race?.state || "").toUpperCase();
  const labels = {
    CA: "Late-vote watch: mail ballots and large coastal counties can keep moving totals.",
    NV: "Late-vote watch: mail and Clark County batches can shift totals after election night.",
    AZ: "Late-vote watch: Maricopa and late-arriving ballots often report in large batches.",
    WA: "Late-vote watch: vote-by-mail totals can continue changing for days.",
    OR: "Late-vote watch: vote-by-mail totals can continue changing after polls close.",
    CO: "Late-vote watch: mail-heavy counties may update in batches."
  };
  return labels[state] ? `<div class="race-watch-card">${labels[state]}</div>` : "";
}

function plainLateVoteWatch(race) {
  const notes = [];
  const html = lateVoteWatch(race);
  const match = html.match(/<div class="race-watch-card">([\s\S]*)<\/div>/);
  if (match?.[1]) notes.push(match[1]);
  return notes;
}

function normalizeRaceNoteText(note) {
  return String(note || "")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

function raceNotes(race) {
  const notes = [];
  const statusText = String(race?.status || race?.statusLabel || "").toLowerCase();
  if (!hasActiveResults(race) && statusText.includes("closed")) notes.push("Polls have closed. Results will appear here once reporting begins.");
  if (isCompetitiveRace(race)) notes.push("This race is marked as competitive by FEA.");
  notes.push(...plainLateVoteWatch(race));
  if (Array.isArray(race?.context?.notes)) notes.push(...race.context.notes);
  if (Array.isArray(race?.notes)) notes.push(...race.notes);
  const seen = new Set();
  return notes
    .map(normalizeRaceNoteText)
    .filter(Boolean)
    .filter((note) => {
      const key = note.toLowerCase().replace(/[^\w]+/g, " ");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function awaitingResultsNote(race) {
  const notes = raceNotes(race);
  if (!notes.length) return "";
  return `<div class="race-note-stack">${notes.map((note) => `<div class="race-note-box">${escapeHtml(note)}</div>`).join("")}</div>`;
}

function isCompetitiveRace(race) {
  if (!race) return false;
  if (race.watch?.tossup || race.watch?.watch) return true;
  const candidates = topCandidates(race, 2);
  return hasVotes(race) && candidates.length >= 2 && Math.abs(candidates[0].percent - candidates[1].percent) <= 8;
}

function houseGeometryId(race) {
  const state = race?.state;
  const district = race?.district;
  if (!state) return null;
  if (district === "AL" || district === 0 || district === "0" || district == null) return `${state}-AL`;
  return `${state}-${String(district).padStart(2, "0")}`;
}

function normalizedHouseDistrict(value) {
  const raw = String(value ?? "").trim().toUpperCase();
  if (!raw || raw === "AL" || raw.includes("AT-LARGE")) return "AL";
  const match = raw.match(/(?:^|[-\s])0*(\d{1,2})$/) || raw.match(/0*(\d{1,2})/);
  return match ? String(Number(match[1])) : raw;
}

function raceIdFromHouseGeometryId(id) {
  const [state, district] = String(id || "").split("-");
  if (!state || !district) return "";
  return `house-${state}-${district === "AL" ? "AL" : String(Number(district))}`;
}

function normalizeElectionRace(race, fallbackCandidates) {
  const candidates = (race.candidates || []).map((candidate) => normalizeCandidate(candidate));
  const normalized = {
    ...race,
    id: race.id,
    liveResultId: race.liveResultId || race.resultId || race.nbcId || race.civicId || "",
    type: race.type,
    state: race.state,
    district: race.district,
    date: race.date || race.electionDate || "",
    title: race.electionName || race.title || `${STATE_NAMES[race.state] || race.state} ${MODE_LABELS[race.type] || "Race"}`,
    subtitle: race.subtitle || "",
    status: race.status || "",
    reportingPercent: race.reportingPercent != null && Number.isFinite(Number(race.reportingPercent)) ? Number(race.reportingPercent) : null,
    candidates
  };

  if (!hasActiveResults(normalized) && fallbackCandidates?.length) {
    normalized.candidates = fallbackCandidates.map((candidate) => ({
      ...candidate,
      votes: 0,
      percent: 0,
      isWinner: false
    }));
    normalized.status = "";
    normalized.reportingPercent = null;
  }

  return normalized;
}

function tooltipMarkup(race, title, comparisonNote = "") {
  if (!race) {
    return `<div class="election-map-tooltip-title">${title}</div>`;
  }

  const live = hasActiveResults(race);
  const rows = FEADesk.summaryCandidates(race, topCandidates(race, 99)).map((candidate, index) => {
    const color = candidateColor(candidate);
    const value = live ? formatPercent(candidate.percent || 0) : "Awaiting";
    return `
      <tr class="${index === 0 && live ? "leading" : ""}">
        <td><span class="tooltip-party-bar" style="background:${color}"></span>${escapeHtml(candidate.name)}${candidate.incumbent ? "*" : ""} ${globalThis.FEAResultsUI?.partyTagHtml?.(candidate)||""}</td>
        <td>${value}</td>
        <td>${live ? formatVotes(candidate.votes) : ""}</td>
      </tr>
    `;
  }).join("");

  const expected = race.expectedVotePercent ?? race.estimatedVoteReporting;
  const status = live
    ? Number.isFinite(expected)
      ? reportingMeterMarkup(expected, `${formatReportingPercent(expected)} expected vote in`)
      : escapeHtml(reportingLabel(race))
    : "No results yet";
  return `
    <div class="election-map-tooltip-title">${escapeHtml(race.title || title)}</div>
    <table class="election-map-tooltip-table">
      <tbody>${rows}</tbody>
    </table>
    <div class="election-map-tooltip-foot">
      <span class="election-map-tooltip-foot-main">${status}</span>
      <span>${isActuallyCalled(race) ? callProvenance(race) : "Uncalled"}</span>
    </div>
    ${shiftNoteMarkup(comparisonNote)}
  `;
}

function houseStateTooltipMarkup(races, title) {
  if (!races?.length) {
    return `<div class="election-map-tooltip-title">${title}</div><div class="election-map-tooltip-muted">No House races configured</div>`;
  }
  const rows = races.slice(0, 5).map((race) => {
    const leader = raceLeader(race) || topCandidates(race, 1)[0];
    return `
      <tr>
        <td><span class="tooltip-party-bar" style="background:${partyColor(normalizedPartyCode(leader || {}))}"></span>${race.title}</td>
        <td>${hasActiveResults(race) ? formatPercent(leader?.percent || 0) : "Awaiting"}</td>
        <td>${isActuallyCalled(race) ? callProvenance(race) : ""}</td>
      </tr>
    `;
  }).join("");
  return `
    <div class="election-map-tooltip-title">${title} House races</div>
    <table class="election-map-tooltip-table">
      <tbody>${rows}</tbody>
    </table>
    <div class="election-map-tooltip-foot">
      <span>${races.length} races</span>
      <span>State view</span>
    </div>
  `;
}

function countyTooltipRows(candidates, race) {
  return FEADesk.summaryCandidates(race, candidates).map((candidate) => {
    const raceCandidate = candidateByName(race, candidate.name) || candidate;
    const color = candidateColor(raceCandidate);
    const callMark = raceCandidate?.isWinner ? `<span class="tooltip-call-mark">${race?.winners && race.winners > 1 ? "→" : "✓"}</span>` : "";
    const votes = Number.isFinite(candidate.votes) && candidate.votes > 0 ? formatVotes(candidate.votes) : "--";
    const percent = Number.isFinite(candidate.percent) && candidate.percent > 0 ? formatPercent(candidate.percent || 0) : "--";
    return `
      <tr>
        <td><span class="tooltip-party-bar" style="background:${color}"></span>${escapeHtml(candidate.name || "Candidate")} ${callMark}${tooltipPartyTag(raceCandidate)}</td>
        <td>${votes}</td>
        <td>${percent}</td>
      </tr>
    `;
  }).join("");
}

function tooltipPartyTag(candidate) {
  return globalThis.FEAResultsUI?.partyTagHtml?.(candidate) || "";
}

function countyTooltipMarkup(county, feature, descriptions, race) {
  const props = feature?.properties || {};
  const countyName = county?.name || props.countyName || props.NAME || "County";
  const description = countyDescriptionForFeature(feature, descriptions);
  const fallbackCandidates = topCandidates(race, 3);
  if (!county) {
    return `
      <div class="election-map-tooltip-title">${escapeHtml(countyName)}</div>
      ${description ? `<div class="election-map-tooltip-muted">${escapeHtml(description)}</div>` : ""}
      <table class="election-map-tooltip-table">
        <thead><tr><th>Candidate</th><th>Votes</th><th>Pct</th></tr></thead>
        <tbody>${countyTooltipRows(fallbackCandidates, race)}</tbody>
      </table>
      <div class="election-map-tooltip-foot"><span>Awaiting county results</span></div>
    `;
  }

  const rows = countyTooltipRows(countyTopCandidatesForElectionNight(county, 3).length ? countyTopCandidatesForElectionNight(county, 3) : fallbackCandidates, race);
  const reporting = county.estimatedVoteReporting;
  const reportingFoot = Number.isFinite(reporting)
    ? reportingMeterMarkup(reporting, `${formatReportingPercent(reporting)} expected vote in`)
    : county.percentReporting != null
      ? `<span>${formatReportingPercent(county.percentReporting)} precincts reporting</span>`
      : "<span>Estimate pending</span>";
  return `
    <div class="election-map-tooltip-title">${escapeHtml(countyName)}</div>
    ${description ? `<div class="election-map-tooltip-muted">${escapeHtml(description)}</div>` : ""}
    <table class="election-map-tooltip-table">
      <thead><tr><th>Candidate</th><th>Votes</th><th>Pct</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="election-map-tooltip-foot">
      ${reportingFoot}
    </div>
  `;
}

function countyTooltipRowsClean(candidates, race) {
  return FEADesk.summaryCandidates(race, candidates).map((candidate) => {
    const raceCandidate = candidateByName(race, candidate.name) || candidate;
    const color = candidateColor(raceCandidate);
    // A statewide projection is not a separate county projection.
    const callMark = "";
    const votes = Number.isFinite(candidate.votes) && candidate.votes >= 0 ? formatVotes(candidate.votes) : "--";
    const percent = Number.isFinite(candidate.percent) && candidate.percent >= 0 ? formatPercent(candidate.percent) : "--";
    return `
      <tr>
        <td><span class="tooltip-party-bar" style="background:${color}"></span>${escapeHtml(candidate.name || "Candidate")} ${callMark}${tooltipPartyTag(raceCandidate)}</td>
        <td>${votes}</td>
        <td>${percent}</td>
      </tr>
    `;
  }).join("");
}

function countyTooltipMarkupClean(county, feature, descriptions, race, comparisonNote = "") {
  const props = feature?.properties || {};
  const countyName = county?.name || props.countyName || props.NAME || "County";
  const description = countyDescriptionForFeature(feature, descriptions);
  const countyTotal=FEADesk.voteDenominator(county);
  const countyCandidates = countyTopCandidatesForElectionNight(county, 99).map(c=>({...c,percent:countyTotal>0?c.votes/countyTotal*100:NaN}));
  const fallbackCandidates = topCandidates(race, 99).map(c=>({...c,votes:NaN,percent:NaN}));
  const rows = countyTooltipRowsClean(countyCandidates.length ? countyCandidates : fallbackCandidates, race);
  const reporting = county?.estimatedVoteReporting;
  const hasCountyVotes = countyCandidates.some((candidate) => Number(candidate.votes) > 0 || Number(candidate.percent) > 0);
  const comparisonMarkup = shiftNoteMarkup(comparisonNote);
  const reportingFoot = Number.isFinite(reporting)
    ? reportingMeterMarkup(reporting, `${formatReportingPercent(reporting)} expected vote in`)
    : county?.percentReporting != null
      ? `<span>${formatReportingPercent(county.percentReporting)} precincts reporting</span>`
      : `<span>${hasCountyVotes ? "Estimate pending" : "Awaiting county results"}</span>`;
  if (!county || !hasCountyVotes) {
    return `
      <div class="election-map-tooltip-title">${escapeHtml(countyName)}</div>
      ${description ? `<div class="election-map-tooltip-muted">${escapeHtml(description)}</div>` : ""}
      <table class="election-map-tooltip-table">
        <thead><tr><th>Candidate</th><th>Votes</th><th>Pct</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <div class="election-map-tooltip-foot">${reportingFoot}</div>
      ${comparisonMarkup}
    `;
  }

  return `
    <div class="election-map-tooltip-title">${escapeHtml(countyName)}</div>
    ${description ? `<div class="election-map-tooltip-muted">${escapeHtml(description)}</div>` : ""}
    <table class="election-map-tooltip-table">
      <thead><tr><th>Candidate</th><th>Votes</th><th>Pct</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="election-map-tooltip-foot">${reportingFoot}</div>
    ${comparisonMarkup}
  `;
}

function countyDescriptionForFeature(feature, descriptions) {
  const fips = featureCountyFipsForElectionNight(feature);
  const props = feature?.properties || {};
  return descriptions?.get(fips)
    || descriptions?.get(`${String(props.STATEFP || props.STATE || "").padStart(2, "0")}${String(props.COUNTYFP || props.COUNTY || "").padStart(3, "0")}`)
    || "";
}

class ElectionNightPage {
  constructor() {
    this.selectedMode = 'house';try{this.selectedMode=localStorage.getItem('electionNightMode')||'house';}catch{}
    if(!MODE_LABELS[this.selectedMode])this.selectedMode='house';
    this.query = new URLSearchParams(window.location.search);
    this.isLabPage = window.location.pathname.includes("fea-results-lab-26") || window.location.pathname === "/election-night.html";
    this.dataByMode = { house: [], senate: [], governor: [] };
    this.geo = null;
    this.stateFeatures = null;
    this.houseFeatures = null;
    this.resultStateFeatures = null;
    this.highwayFeatures = null;
    this.districtCountyFeatures = new Map();
    this.districtCountyFeaturePromises = new Map();
    this.liveRaceIndex = [];
    this.liveRaceDetails = new Map();
    this.comparisonManifest = { sources: [] };
    this.comparisonMode = 'live';try{this.comparisonMode=localStorage.getItem('electionNightComparison')||'live';}catch{}
    if (!["live", SHIFT_BASELINE].includes(this.comparisonMode)) this.comparisonMode = "live";
    this.mapLens = this.comparisonMode === SHIFT_BASELINE ? "shift" : "results";
    try { if (this.mapLens === "results" && localStorage.getItem("feaMapLens") === "margin") this.mapLens = "margin"; } catch {}
    this.comparisonData = new Map();
    this.countyFeatures = null;
    this.countyDescriptions = new Map();
    this.houseExpandedFromGeometry = false;
    this.detailMapActive = false;
    this.currentRace = null;
    this.focusedPanelTab = "results";
    this.svg = null;
    this.viewport = null;
    this.zoom = null;
    this.path = null;
    this.simulationTimer = null;
    this.simulationTickRunning = false;
    this.resizeTimer = null;
    this.init();
  }

  async init() {
    this.bindEvents();
    this.updateModeButtons();
    await this.loadData();
    this.renderSummary();
    await this.renderMap();
    this.preloadLikelyDetailAssets();
    this.scheduleDeskPoll?.();
  }

  renderProviderStatus(provider) {
    const node=document.getElementById("results-provider-status");if(!node)return;
    if(this.isLabPage && this.query.get("live")!=="true"){node.hidden=false;node.textContent="Test board • Simulated results";return;}
    node.hidden=!!provider && provider.status==="CONNECTED" && !provider.stale;
    const age=provider?.lastUpstreamUpdate ? Math.max(0,Math.floor((Date.now()-Date.parse(provider.lastUpstreamUpdate))/60000)) : null;
    node.textContent=`Results may be delayed.${age!==null?` Last update ${age<1?"less than a minute":`${age} min`} ago.`:""}`;
  }

  mapDimensions() {
    const rect=document.getElementById("election-map")?.getBoundingClientRect();
    return {width:Math.max(320,Math.round(rect?.width || 1160)),height:Math.max(180,Math.round(rect?.height || 720))};
  }
  mapExtent(width,height) {
    const header=document.querySelector('.board-top-controls')?.getBoundingClientRect();
    const top=Math.min(Math.max(60,(header?.bottom||145)+12),height-100);
    return [[16,top],[width-16,Math.max(top+24,height-76)]];
  }

  async refreshResults() {
    if (this.refreshBusy) return;
    this.refreshBusy = true;
    try {
      const data = await this.loadLiveResultsSummary();
      if (!data?.groups) { this.renderProviderStatus({ status: "Connection failed", stale: true }); return; }
      this.lastCheckedAt = Date.now();
      this.liveRaceIndex = data.groups.flatMap(g => g.races || []);
      this.liveRaceDetails.clear();
      for (const mode of ["house", "senate", "governor"]) {
        this.dataByMode[mode] = this.dataByMode[mode].map(r => ({...normalizeElectionRace(this.liveRaceIndex.find(n => n.id === r.id) || r),watch:this.watchlist?.get(r.id)}));
      }
      const notes = await this.safeJson("data/result-analysis-notes.json");
      if (notes?.races) this.analysisNotes = notes.races;
      this.renderProviderStatus(data.provider);
      this.renderSummary();
      if (this.currentRace) {
        const race = this.dataByMode[this.selectedMode].find(r => r.id === this.currentRace.id);
        if (race) await this.selectRace(race, null, { preserveMapTransform: true });
      } else await this.renderMap();
    } finally { this.refreshBusy = false; }
  }

  bindEvents() {
    document.querySelectorAll("[data-mode]").forEach((button) => {
      button.addEventListener("click", () => this.switchMode(button.dataset.mode));
      button.addEventListener("keydown", event => {
        if(!["ArrowLeft","ArrowRight"].includes(event.key))return;
        event.preventDefault();const modes=["house","senate","governor"],next=modes[(modes.indexOf(this.selectedMode)+(event.key==="ArrowRight"?1:2))%3];
        document.querySelector(`[data-mode="${next}"]`)?.focus();this.switchMode(next);
      });
    });

    document.querySelectorAll("[data-clear-focus]").forEach((button) => {
      button.addEventListener("click", () => this.clearFocus());
    });
    const menuButton = document.getElementById("board-menu-button"), menu = document.getElementById("board-menu");
    const closeMenu = (restore=false) => { if(!menu || menu.hidden)return;menu.hidden=true;menuButton.setAttribute("aria-expanded","false");if(restore)menuButton.focus(); };
    menuButton?.addEventListener("click",()=>{const open=menu.hidden;menu.hidden=!open;menuButton.setAttribute("aria-expanded",String(open));if(open)menu.querySelector("a")?.focus();});
    document.addEventListener("click",event=>{if(!event.target.closest(".board-overflow"))closeMenu();else if(event.target.closest("[data-theme-toggle]"))closeMenu(true);});
    document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!menu?.hidden){event.stopImmediatePropagation();closeMenu(true);}});
    document.querySelector(".sheet-toggle")?.addEventListener("click",event=>{const panel=document.getElementById("focused-race-panel");const expanded=panel.classList.toggle("is-expanded");event.currentTarget.setAttribute("aria-expanded",String(expanded));event.currentTarget.setAttribute("aria-label",expanded?"Collapse race details":"Expand race details");});

    window.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && this.currentRace) saveRaceSnapshot(this.currentRace);
      if (document.visibilityState === "visible" && this.currentRace) {
        refreshRaceSnapshotBaseline(this.currentRace);
        this.renderFocusedRace(this.currentRace);
      }
    });
    window.addEventListener("pagehide", () => {
      if (this.currentRace) saveRaceSnapshot(this.currentRace);
    });
    window.addEventListener("resize", () => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(async () => {
        const size = this.mapDimensions();
        // Ignore mobile browser chrome/keyboard height changes: these are not a
        // request to reset the user's map. Real width changes retain its view.
        if (this.renderedMapSize?.width === size.width && Math.abs(this.renderedMapSize.height - size.height) < 120) return;
        const transform = this.currentTransform();
        if (this.currentRace) await this.selectRace(this.currentRace,null,{preserveMapTransform:true});
        else { await this.renderMap(); this.applyTransform(transform, 0); }
      },180);
    });
    window.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.currentRace) this.clearFocus();
    });

  }

  async loadData() {
    const [results, liveResults, countyDescriptions, comparisonManifest, analysisNotes, watchlist] = await Promise.all([
      this.safeJson("data/election-night-races.json"),
      this.loadLiveResultsSummary(),
      this.safeJson("data/result-county-descriptions.json"),
      this.safeJson("data/result-comparison-baselines.json"),
      this.safeJson("data/result-analysis-notes.json"),
      this.safeJson("data/election-night-watchlist.json")
    ]);
    this.resultsVersion = liveResults?.version || null;
    this.lastCheckedAt = liveResults?.groups ? Date.now() : null;
    this.liveRaceIndex = (liveResults?.groups || []).flatMap(group => group.races || []);
    const races = (results?.races || []).map(race => normalizeElectionRace(this.liveRaceIndex.find(r => r.id === race.id) || race));
    this.analysisNotes = analysisNotes?.races || {};
    this.renderProviderStatus(liveResults?.provider);
    this.watchlist = FEAResultsUI.watchMetadata(watchlist,races);
    for(const race of races)race.watch=this.watchlist.get(race.id);
    this.dataByMode.house = races.filter((race) => race.type === "house");
    this.dataByMode.senate = races.filter((race) => race.type === "senate");
    this.dataByMode.governor = races.filter((race) => race.type === "governor");
    this.countyDescriptions = new Map((countyDescriptions?.rows || []).map((row) => [String(row.fips).padStart(5, "0"), row.description]));
    this.comparisonManifest = comparisonManifest || { sources: [] };
    if (!this.comparisonSource(this.comparisonMode)) this.comparisonMode = "live";
    await Promise.all((this.comparisonManifest.sources || []).filter(source=>source.status==="available").flatMap(source=>["state","district"].map(kind=>this.loadComparisonDataset(kind,source))));
    this.normalizeComparisonModeForCurrentMap();
    this.applyLabMode();
  }

  applyLabMode() {
    if (!this.isLabPage) return;
    if (this.query.get("live") === "true") return;
    const phase = this.query.get("phase") || (this.query.has("mock") ? "reporting" : "pre_election");
    const allRaces = [...this.dataByMode.house, ...this.dataByMode.senate, ...this.dataByMode.governor];
    if (phase === "pre_election" || phase === "polls_open" || phase === "polls_closed_no_votes") {
      for (const race of allRaces) {
        race.reportingPercent = 0; race.expectedVotePercent = null; race.estimatedVoteReporting = null; race.calls = []; race.callState = "UNCALLED";
        race.status = phase === "polls_closed_no_votes" ? "polls_closed" : "";
        race.candidates = (race.candidates || []).map((candidate) => ({ ...candidate, votes: 0, percent: 0, isWinner: false }));
      }
      return;
    }
    const called = ["called", "nbc_accepted", "manual_override", "near_complete", "completed"].includes(phase);
    for (const race of allRaces) {
      this.seedSimulatedRace(race, phase === "completed" ? 100 : called ? 96 : phase === "early_reporting" ? 8 : 35);
      race.calls = called ? [{candidate: race.candidates[0]?.name, provider: phase === "manual_override" ? "FEA" : "NBC", source: phase === "manual_override" ? "fea-manual" : "nbc-auto"}] : [];
      race.callState = phase === "nbc_pending" ? "NBC_PENDING" : phase === "manual_override" ? "MANUAL_OVERRIDE" : called ? "NBC_AUTO_ACCEPTED" : "UNCALLED";
      if (phase === "provider_outage") race.feedError = true;
    }
    if (phase === "nbc_pending") {
      for (const race of allRaces) race.labPublishAt = Date.now() + 30000;
      window.setTimeout(() => {
        for (const race of allRaces) { race.calls = [{candidate: race.candidates[0]?.name,provider:"NBC",source:"nbc-auto"}];race.callState="NBC_AUTO_ACCEPTED";race.status="called";race.candidates[0].isWinner=true; }
        this.renderSummary();if(this.currentRace)this.renderFocusedRace(this.currentRace);
      },30000);
      return;
    }
    if (called) return;
    if (this.query.has("simulation") && this.query.get("speed") === "fast") this.startFastSimulation();
  }

  seedSimulatedRace(race, reportingPercent = 18) {
    const candidates = race.candidates?.length ? race.candidates : [buildFallbackCandidate("D", "Simulated candidate A"), buildFallbackCandidate("R", "Simulated candidate B")];
    const baseTotal = 18000 + (stringToNumber(race.id || race.title) % 90000);
    const simulatedShares = { dem: 48 + (stringToNumber(race.id) % 9), rep: 44 };
    const partyCounts = candidates.reduce((counts, candidate) => {
      const party = normalizedPartyCode(candidate);
      counts[party] = (counts[party] || 0) + 1;
      return counts;
    }, {});
    const weights = candidates.map((candidate, index) => {
      const party = normalizedPartyCode(candidate);
      const existingShare = Number(candidate.percent);
      if (Number.isFinite(existingShare) && existingShare > 0) return existingShare;
      const partyPool = party === "D"
        ? simulatedShares.dem
        : party === "R"
          ? simulatedShares.rep
          : party === "I"
            ? Math.max(5, Math.min(18, 100 - simulatedShares.dem - simulatedShares.rep + 8))
            : 8;
      const samePartyIndex = candidates.slice(0, index + 1).filter((item) => normalizedPartyCode(item) === party).length - 1;
      const divisor = Math.max(1, partyCounts[party] || 1);
      const candidateSkew = 1 + (((stringToNumber(`${race.id}-${candidate.name}`) % 900) - 450) / 3500);
      const rankSkew = Math.max(0.36, 1 - samePartyIndex * 0.18);
      return Math.max(1.5, (partyPool / divisor) * candidateSkew * rankSkew);
    });
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    const votesIn = Math.round(baseTotal * (reportingPercent / 100));
    race.reportingPercent = null;
    race.expectedVotePercent = reportingPercent;
    race.estimatedVoteReporting = reportingPercent;
    race.candidates = candidates.map((candidate, index) => {
      const votes = Math.round(votesIn * (weights[index] / totalWeight));
      return {
        ...candidate,
        votes,
        percent: votesIn ? (votes / votesIn) * 100 : 0,
        isWinner: false
      };
    });
    race.candidates = (globalThis.FEACandidateOrder?.orderCandidates || globalThis.FEAResultsUI?.orderCandidates || ((rows) => [...rows].sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0))))(race.candidates || []);
    race.status = "reporting";
    if (reportingPercent >= 90) {
      race.status = "called";
      race.calls = [{candidate:race.candidates[0]?.name,provider:"NBC",source:"nbc-auto"}];
      race.candidates = race.candidates.map((candidate, index) => ({ ...candidate, isWinner: index === 0 }));
    }
    if (Array.isArray(race.counties)) this.seedSimulatedCounties(race, reportingPercent);
  }

  seedSimulatedCounties(race, reportingPercent = 18) {
    const raceCandidates = race.candidates || [];
    race.counties = (race.counties || []).map((county) => {
      const countyTotal = Math.max(0, Math.round((900 + (stringToNumber(`${race.id}-${county.name}`) % 22000)) * (reportingPercent / 100)));
      const weights = raceCandidates.map((candidate, index) => {
        const base = Number(candidate.percent) > 0 ? Number(candidate.percent) : Math.max(3, 42 - index * 8);
        const swing = ((stringToNumber(`${county.name}-${candidate.name}`) % 1400) - 700) / 100;
        return Math.max(0.5, base + swing);
      });
      const totalWeight = weights.reduce((sum, value) => sum + value, 0) || 1;
      const candidates = raceCandidates.map((candidate, index) => {
        const votes = Math.round(countyTotal * (weights[index] / totalWeight));
        return {
          name: candidate.name,
          party: candidate.party,
          partyCode: normalizedPartyCode(candidate),
          color: candidate.color || "",
          votes,
          percent: countyTotal ? (votes / countyTotal) * 100 : 0,
          winner: false
        };
      });
      return {
        ...county,
        percentReporting: reportingPercent,
        estimatedVoteReporting: reportingPercent,
        candidates
      };
    });
  }

  seedFeatureCounties(race, features, reportingPercent = 18) {
    if (!this.isLabPage || this.query.get("live") === "true" || ["pre_election","polls_open","polls_closed_no_votes"].includes(this.query.get("phase") || (this.query.has("mock") ? "reporting" : "pre_election")) || !race || race.counties?.length || !features?.length) return;
    race.counties = features.map((feature) => {
      const props = feature.properties || {};
      const name = props.countyName || props.NAME || props.NAMELSAD || props.GEOID || "County";
      const fips = featureCountyFipsForElectionNight(feature);
      return {
        name,
        fips,
        type: "County",
        percentReporting: reportingPercent,
        estimatedVoteReporting: reportingPercent,
        candidates: []
      };
    });
    this.seedSimulatedCounties(race, reportingPercent);
  }

  startFastSimulation() {
    window.clearInterval(this.simulationTimer);
    this.simulationTimer = window.setInterval(async () => {
      if (this.simulationTickRunning) return;
      this.simulationTickRunning = true;
      try {
        for (const race of this.modeRaces()) {
          const nextReporting = Math.min(99, Number(race.expectedVotePercent || 0) + 6 + (stringToNumber(race.id || "") % 5));
          this.seedSimulatedRace(race, nextReporting);
        }
        this.renderSummary();
        if (this.currentRace) await this.selectRace(this.currentRace, null, { preserveMapTransform: true });
        else await this.renderMap();
      } finally {
        this.simulationTickRunning = false;
      }
    }, 2400);
  }

  ensureAllHouseRacesFromGeometry() {
    if (this.houseExpandedFromGeometry || !this.geo?.features?.length) return;
    const existing = new Map(this.dataByMode.house.map((race) => [houseGeometryId(race), race]));
    for (const feature of this.geo.features) {
      const geometryId = feature.properties?.id;
      if (!geometryId || existing.has(geometryId)) continue;
      const [state, district] = geometryId.split("-");
      if(state === "DC")continue;
      const fallback = [
        buildFallbackCandidate("D", null, null),
        buildFallbackCandidate("R", null, null)
      ];
      existing.set(geometryId, {
        id: raceIdFromHouseGeometryId(geometryId),
        type: "house",
        state,
        district: district === "AL" ? "AL" : Number(district),
        title: `${STATE_NAMES[state] || state} US House ${district === "AL" ? "At-Large" : Number(district)}`,
        subtitle: "",
        status: "",
        reportingPercent: null,
        candidates: fallback.map((candidate) => ({ ...candidate, votes: 0, percent: 0, isWinner: false }))
      });
    }
    this.dataByMode.house = [...existing.values()].sort((a, b) => {
      if (a.state !== b.state) return String(a.state).localeCompare(String(b.state));
      const ad = a.district === "AL" ? 0 : Number(a.district) || 0;
      const bd = b.district === "AL" ? 0 : Number(b.district) || 0;
      return ad - bd;
    });
    this.houseExpandedFromGeometry = true;
  }

  async safeJson(url) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) return null;
      return await response.json();
    } catch (error) {
      console.error(`Could not load ${url}`, error);
      return null;
    }
  }

  async loadLiveResultsSummary() {
    return (
      (await this.safeJson("/api/live-results")) ||
      (await this.safeJson("/data/live-results.json")) ||
      (await this.safeJson("data/live-results.json"))
    );
  }

  async loadLiveRaceDetail(id) {
    if (!id) return null;
    return (
      (await this.safeJson(`/api/live-results/race?id=${encodeURIComponent(id)}`)) ||
      (await this.safeJson(`/data/live-results-races/${encodeURIComponent(id)}.json`)) ||
      (await this.safeJson(`data/live-results-races/${encodeURIComponent(id)}.json`))
    );
  }

  comparisonSource(id = this.comparisonMode) {
    return (this.comparisonManifest?.sources || []).find((source) => source.id === id) || null;
  }

  comparisonSourcesForCurrentMap() {
    return (this.comparisonManifest?.sources || []).filter(source=> {
      if(source.id==="live")return true;
      if(source.status!=="available" || !source.appliesTo?.includes(this.selectedMode))return false;
      if(this.currentRace) return Number.isFinite(this.baselineRaceMargin(this.currentRace,source));
      return this.modeRaces().some(race=>Number.isFinite(this.baselineRaceMargin(race,source)));
    });
  }

  normalizeComparisonModeForCurrentMap() {
    const sources = this.comparisonSourcesForCurrentMap();
    if (!sources.some((source) => source.id === this.comparisonMode)) {
      this.comparisonMode = "live";
      try {
        localStorage.setItem("electionNightComparison", this.comparisonMode);
      } catch {
        // Ignore private-browsing storage failures.
      }
    }
  }

  isComparisonActive() {
    const active = this.comparisonMode && this.comparisonMode !== "live";
    document.querySelector(".results-board")?.classList.toggle("is-comparison-active", !!active);
    return active;
  }

  async loadComparisonDataset(kind, source = this.comparisonSource()) {
    if (!source || source.id === "live") return null;
    const file = source[`${kind}File`];
    if (!file) return null;
    const key = `${source.id}:${kind}`;
    if (!this.comparisonData.has(key)) this.comparisonData.set(key, await this.safeJson(file));
    return this.comparisonData.get(key);
  }

  comparisonDatasetRows(dataset, key) {
    if (!dataset) return null;
    if (Array.isArray(dataset)) return dataset;
    if (Array.isArray(dataset[key])) return dataset[key];
    if (Array.isArray(dataset.rows)) return dataset.rows;
    return null;
  }

  baselineRaceMargin(race, source=this.comparisonSource()) {
    if(!source)return NaN;
    return FEAResultsUI.baselineMargin(race,source,{state:this.comparisonData.get(`${source.id}:state`),district:this.comparisonData.get(`${source.id}:district`)});
  }

  comparisonRaceShift(race) {
    return FEAResultsUI.shift(raceLiveDemMargin(race),this.baselineRaceMargin(race));
  }

  baselineCountyRow(feature) {
    const source = this.comparisonSource();
    if (!source || source.id === "live" || this.selectedMode === "house") return null;
    const countyRows = this.comparisonDatasetRows(this.comparisonData.get(`${source.id}:county`), "counties") || [];
    const fips = featureCountyFipsForElectionNight(feature);
    return countyRows.find((row) => String(row.fips || row.countyFips || "").padStart(5, "0") === fips) || null;
  }

  comparisonTooltipNote(race, feature) {
    const source = this.comparisonSource();
    if (!race || !source || source.id === "live") return "";
    if (!feature) {
      const shift = this.comparisonRaceShift(race);
      const baseline = this.baselineRaceMargin(race);
      if (Number.isFinite(shift)) return `${shift>=0?"D":"R"} shift +${Math.abs(shift).toFixed(1)} pts`;
      if (Number.isFinite(baseline)) return `${source.label.replace("shift","margin")}: ${baseline>=0?"D":"R"} +${Math.abs(baseline).toFixed(1)}`;
      return "";
    }
    const row = feature ? this.baselineCountyRow(feature) : null;
    if (!row) return "";
    const margin = FEAResultsUI.margin(row);
    const county = countyForFeature(feature, countyLookupForElectionNight(race));
    const liveMargin = countyLiveDemMargin(county);
    const shift = Number.isFinite(liveMargin) && Number.isFinite(margin) ? liveMargin - margin : NaN;
    if (Number.isFinite(shift)) {
      return `${shift>=0?"D":"R"} shift +${Math.abs(shift).toFixed(1)} pts`;
    }
    return Number.isFinite(margin)
      ? `${source.label}: ${margin > 0 ? "D" : "R"} +${Math.abs(margin).toFixed(1)}; awaiting live margin for shift.`
      : `${source.label} baseline loaded.`;
  }

  comparisonColorForRace(race) {
    if (!this.isComparisonActive()) {
      return raceMapFill(race, this.seatControlById);
    }
    // NYT hedgehog map: neutral plate; arrows carry the shift.
    return FEADeskTheme?.resolved?.tokens?.["map-neutral"] || "#c8ced8";
  }

  async ensureSeatControl() {
    if (this.seatControlById instanceof Map) return this.seatControlById;
    const data = await this.safeJson("data/results/seat-control-2026.json");
    this.seatControlById = new Map(Object.entries(data?.byId || {}));
    return this.seatControlById;
  }

  ensureFlipPatterns() {
    if (!this.svg || this.svg.select("defs.fea-map-patterns").size()) return;
    const dem = partyColor("D");
    const rep = partyColor("R");
    const ind = partyColor("I");
    const light = (hex, amount = 0.45) => mixMapColor(hex, amount, "#ffffff");
    const defs = this.svg.insert("defs", ":first-child").attr("class", "fea-map-patterns");
    const addFlip = (id, solid, stripe) => {
      const pattern = defs.append("pattern")
        .attr("id", id)
        .attr("patternUnits", "userSpaceOnUse")
        .attr("width", 8)
        .attr("height", 8)
        .attr("patternTransform", "rotate(45)");
      pattern.append("rect").attr("width", 8).attr("height", 8).attr("fill", solid);
      pattern.append("rect").attr("x", 0).attr("y", 0).attr("width", 3.2).attr("height", 8).attr("fill", stripe);
    };
    addFlip("fea-flip-dem", dem, light(dem, 0.42));
    addFlip("fea-flip-rep", rep, light(rep, 0.42));
    addFlip("fea-flip-ind", ind, light(ind, 0.42));
  }

  drawRaceSwingArrows(features, raceForFeature, projection, { maxLen = 22 } = {}) {
    this.viewport?.selectAll(".fea-swing-layer, .atlas-swing-layer").remove();
    if (!this.isComparisonActive?.() || !this.viewport || !features?.length || !projection) return;
    const arrows = [];
    for (const feature of features) {
      const race = raceForFeature?.(feature);
      if (!race) continue;
      const shift = this.comparisonRaceShift(race);
      if (!Number.isFinite(shift) || Math.abs(shift) < 0.25) continue;
      try {
        const point = projectedFeatureCentroid(feature, projection) || projection(d3.geoCentroid(feature));
        if (!point || !Number.isFinite(point[0])) continue;
        arrows.push({ x: point[0], y: point[1], shift });
      } catch {}
    }
    FEAResultsUI.drawSwingArrows?.(this.viewport, arrows, { maxLen, scale: 2.2 });
  }

  drawComparisonSwingArrows(features, lookup, projection) {
    this.viewport?.selectAll(".fea-swing-layer, .atlas-swing-layer").remove();
    if (!this.isComparisonActive?.() || !this.viewport || !features?.length || !projection) return;
    const arrows = [];
    for (const feature of features) {
      const county = countyForFeature(feature, lookup);
      const liveMargin = countyLiveDemMargin(county);
      const baselineMargin = FEAResultsUI.margin(this.baselineCountyRow(feature));
      const shift = Number.isFinite(liveMargin) && Number.isFinite(baselineMargin) ? liveMargin - baselineMargin : NaN;
      if (!Number.isFinite(shift) || Math.abs(shift) < 0.25) continue;
      try {
        const point = projectedFeatureCentroid(feature, projection) || projection(d3.geoCentroid(feature));
        if (!point || !Number.isFinite(point[0])) continue;
        arrows.push({ x: point[0], y: point[1], shift });
      } catch {}
    }
    FEAResultsUI.drawSwingArrows?.(this.viewport, arrows, { maxLen: 24, scale: 2.1 });
  }
  comparisonColorForCounty(feature, race, lookup) {
    if (!this.isComparisonActive()) {
      return countyLiveColor(countyForFeature(feature, lookup));
    }
    // NYT hedgehog map: neutral county plate; arrows carry the shift.
    return FEADeskTheme?.resolved?.tokens?.["map-neutral"] || "#c8ced8";
  }

  async loadResultStateFeatures() {
    if (!this.resultStateFeatures) {
      const states = await this.safeJson("data/result-us-states.geojson");
      this.resultStateFeatures = states?.features || [];
    }
    return this.resultStateFeatures;
  }

  async loadCountyFeatures() {
    if (!this.countyFeatures) {
      const counties = await this.safeJson("data/result-counties.geojson");
      this.countyFeatures = counties?.features || [];
    }
    return this.countyFeatures;
  }

  async loadHouseFeatures() {
    if (!this.houseFeatures?.length) {
      const districts = await this.safeJson("data/house-districts-2026.geojson");
      const features = districts?.features || [];
      if (features.length) this.houseFeatures = features;
      else this.houseFeatures = null;
      return features;
    }
    return this.houseFeatures;
  }

  async loadHighwayFeatures() {
    if (!this.highwayFeatures) {
      const highways = await this.safeJson("data/result-major-highways.geojson");
      this.highwayFeatures = highways?.features || [];
    }
    return this.highwayFeatures;
  }

  async loadDistrictCountyFeatures(race) {
    const id = houseGeometryId(race);
    if (!id) return [];
    if (this.districtCountyFeatures.has(id)) return this.districtCountyFeatures.get(id) || [];
    if (!this.districtCountyFeaturePromises.has(id)) {
      const request = this.safeJson(this.districtGeography?.districts?.[id]?.geometryFile || `data/maps/congress/119/${id}.json`)
        .then((detail) => {
          const features = detail?.features || [];
          this.districtCountyFeatures.set(id, features);
          while(this.districtCountyFeatures.size>24)this.districtCountyFeatures.delete(this.districtCountyFeatures.keys().next().value);
          this.districtCountyFeaturePromises.delete(id);
          return features;
        })
        .catch((error) => {
          console.warn(`Could not load district county map ${id}`, error);
          this.districtCountyFeatures.set(id, []);
          while(this.districtCountyFeatures.size>24)this.districtCountyFeatures.delete(this.districtCountyFeatures.keys().next().value);
          this.districtCountyFeaturePromises.delete(id);
          return [];
        });
      this.districtCountyFeaturePromises.set(id, request);
    }
    return this.districtCountyFeaturePromises.get(id);
  }

  modeRaces() {
    return this.dataByMode[this.selectedMode] || [];
  }

  async switchMode(mode) {
    if (!MODE_LABELS[mode] || mode === this.selectedMode) return;
    this.selectionRequest=(this.selectionRequest||0)+1;
    this.selectedMode = mode;
    try{localStorage.setItem("electionNightMode", mode);}catch{}
    this.currentRace = null;
    this.detailMapActive = false;
    this.normalizeComparisonModeForCurrentMap();
    this.updateModeButtons();
    this.renderSummary();
    this.hideFocusPanel();
    await this.renderMap();
    this.preloadLikelyDetailAssets();
  }

  preloadLikelyDetailAssets() {
    const run = () => this.preloadDetailAssets().catch((error) => console.warn("Detail preload failed", error));
    if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 1800 });
    else window.setTimeout(run, 350);
  }

  async preloadDetailAssets() {
    this.loadHighwayFeatures();
    const races = this.modeRaces();
    if (this.selectedMode === "house") {
      await this.loadHouseFeatures();
      if (this.isLabPage) return;
      const priority = [
        ...races.filter((race) => Boolean(race.watch?.tossup || race.watch?.watch)),
        ...races.filter((race) => !Boolean(race.watch?.tossup || race.watch?.watch)).slice(0, 20)
      ];
      for (const race of priority.slice(0, 16)) {
        if (this.currentRace) break;
        await this.loadDistrictCountyFeatures(race);
      }
      return;
    }
    if (this.selectedMode === "senate" || this.selectedMode === "governor") {
      this.loadCountyFeatures(this.currentRace?.state);
    }
  }

  updateModeButtons() {
    document.querySelectorAll("[data-mode]").forEach((button) => {
      const active = button.dataset.mode === this.selectedMode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  renderSummary() {
    const races = this.modeRaces();
    const called = races.filter(isActuallyCalled);
    const dem = called.filter((race) => raceWinnerParty(race) === "D").length;
    const rep = called.filter((race) => raceWinnerParty(race) === "R").length;
    this.renderChamberBar(dem, rep, called.length);
  }

  renderChamberBar(dem, rep, called) {
    const board = document.querySelector(".election-chamber-board");
    const chamberBar = document.querySelector(".election-chamber-bar");
    if (board) board.hidden = false;
    if (board) board.classList.toggle("is-governor-board", this.selectedMode === "governor");
    if (chamberBar) chamberBar.classList.toggle("is-senate-cycle", this.selectedMode === "senate");
    const popularVote = partyPopularVote(this.modeRaces());
    const demSafeBar = document.getElementById("chamber-bar-dem-safe");
    const repSafeBar = document.getElementById("chamber-bar-rep-safe");
    if (this.selectedMode === "governor") {
      const subtitle = document.getElementById("chamber-board-subtitle");
      const demLabel = document.getElementById("chamber-dem-count");
      const repLabel = document.getElementById("chamber-rep-count");
      const majorityLabel = document.getElementById("chamber-majority-label");
      const demNote = document.getElementById("chamber-dem-note");
      const repNote = document.getElementById("chamber-rep-note");
      const demBar = document.getElementById("chamber-bar-dem");
      const repBar = document.getElementById("chamber-bar-rep");
      const uncalledBar = document.getElementById("chamber-bar-uncalled");
      const majorityLine = document.getElementById("chamber-majority-line");
      if (demSafeBar) demSafeBar.hidden = true;
      if (repSafeBar) repSafeBar.hidden = true;
      const up = this.modeRaces().length;
      if (subtitle) subtitle.textContent = `${up} governor races up for election.`;
      if (demLabel) demLabel.innerHTML = `${dem} D<small>${formatPercent(popularVote.dem)} PV</small><em>${GOVERNOR_NOT_UP_BY_PARTY.D} D not up</em>`;
      if (repLabel) repLabel.innerHTML = `${rep} R<small>${formatPercent(popularVote.rep)} PV</small><em>${GOVERNOR_NOT_UP_BY_PARTY.R} R not up</em>`;
      if (majorityLabel) majorityLabel.textContent = "Governor calls";
      if (demNote) demNote.textContent = "";
      if (repNote) repNote.textContent = "";
      if (majorityLine) majorityLine.style.left = "0%";
      if (demBar) demBar.style.width = "0%";
      if (uncalledBar) uncalledBar.style.width = "0%";
      if (repBar) repBar.style.width = "0%";
      return;
    }
    const config = CHAMBER_CONFIG[this.selectedMode] || CHAMBER_CONFIG.house;
    const uncalled = Math.max(0, config.total - dem - rep);
    const demPct = (dem / config.total) * 100;
    const repPct = (rep / config.total) * 100;
    const majorityPct = (config.majority / config.total) * 100;

    const subtitle = document.getElementById("chamber-board-subtitle");
    const demLabel = document.getElementById("chamber-dem-count");
    const repLabel = document.getElementById("chamber-rep-count");
    const majorityLabel = document.getElementById("chamber-majority-label");
    const demNote = document.getElementById("chamber-dem-note");
    const repNote = document.getElementById("chamber-rep-note");
    const demBar = document.getElementById("chamber-bar-dem");
    const repBar = document.getElementById("chamber-bar-rep");
    const uncalledBar = document.getElementById("chamber-bar-uncalled");
    const majorityLine = document.getElementById("chamber-majority-line");

    const up = this.modeRaces().length;
    const isSenate = this.selectedMode === "senate";
    let demSafe = isSenate ? SENATE_NOT_UP_BY_PARTY.D : 0;
    let repSafe = isSenate ? SENATE_NOT_UP_BY_PARTY.R : 0;
    if (isSenate) {
      const expectedNotUp = Math.max(0, config.total - up);
      const configuredNotUp = Math.max(1, SENATE_NOT_UP_BY_PARTY.D + SENATE_NOT_UP_BY_PARTY.R);
      if (expectedNotUp !== configuredNotUp) {
        demSafe = Math.round(expectedNotUp * (SENATE_NOT_UP_BY_PARTY.D / configuredNotUp));
        repSafe = expectedNotUp - demSafe;
      }
    }
    const activeUncalled = isSenate ? Math.max(0, up - dem - rep) : uncalled;
    if (demSafeBar) {
      demSafeBar.hidden = !isSenate;
      demSafeBar.style.width = isSenate ? `${(demSafe / config.total) * 100}%` : "0%";
    }
    if (repSafeBar) {
      repSafeBar.hidden = !isSenate;
      repSafeBar.style.width = isSenate ? `${(repSafe / config.total) * 100}%` : "0%";
    }
    if (subtitle) subtitle.textContent = this.selectedMode === "house"
      ? ""
      : `${up} states up for election. Not up: ${demSafe} D / ${repSafe} R.`;
    if (demLabel) demLabel.innerHTML = `${dem + demSafe} D<small>${formatPercent(popularVote.dem)} PV</small>`;
    if (repLabel) repLabel.innerHTML = `${rep + repSafe} R<small>${formatPercent(popularVote.rep)} PV</small>`;
    if (majorityLabel) {
      const majorityText = isSenate ? "50 for majority" : `${config.majority} for majority`;
      const pvText = popularVote.leader === "EVEN" ? "PV even" : `${popularVote.leader}+${popularVote.margin.toFixed(1)} PV`;
      majorityLabel.innerHTML = `<b>${majorityText}</b><small>${isSenate ? `D need 51 - ${pvText}` : pvText}</small>`;
    }
    if (demNote) demNote.textContent = this.selectedMode === "senate" ? `${demSafe} D not up` : "";
    if (repNote) repNote.textContent = this.selectedMode === "senate" ? `${repSafe} R not up` : "";
    if (demBar) demBar.style.width = `${demPct}%`;
    if (uncalledBar) uncalledBar.style.width = `${(activeUncalled / config.total) * 100}%`;
    if (repBar) repBar.style.width = `${repPct}%`;
    if (majorityLine) majorityLine.style.left = `${isSenate ? 50 : majorityPct}%`;
    if (chamberBar) chamberBar.style.setProperty("--senate-majority-line", `${majorityPct}%`);
  }

  async renderMap() {
    const revision=this.mapRevision=(this.mapRevision||0)+1;
    const container = document.getElementById("election-map");
    if (!container) return;
    if (!window.d3) {
      container.innerHTML = `<p class="map-note">Map rendering needs D3 to load.</p>`;
      return;
    }

    container.innerHTML = `<div class="election-map-loading">Loading ${MODE_LABELS[this.selectedMode]} map...</div>`;
    await this.prepareComparisonData();
    if(revision!==this.mapRevision)return;
    if (this.selectedMode === "house") {
      await this.renderHouseMap(container,revision);
    } else {
      await this.renderStateMap(container,revision);
    }
  }

  async prepareComparisonData() {
    const source = this.comparisonSource();
    if (!source || source.id === "live") return;
    await Promise.all([
      this.loadComparisonDataset("state", source),
      this.loadComparisonDataset("district", source),
      this.loadComparisonDataset("county", source)
    ]);
  }

  async renderStateMap(container,revision=this.mapRevision) {
    const office=this.selectedMode;
    this.detailMapActive = false;
    const [stateFeatures, highwayFeatures] = await Promise.all([
      this.loadResultStateFeatures(),
      this.loadHighwayFeatures(),
      this.ensureSeatControl()
    ]);
    if(revision!==this.mapRevision||office!==this.selectedMode)return;
    this.stateFeatures = stateFeatures;

    const {width,height} = this.mapDimensions();
    const projection = FEANight.fitRenderedGeometry(d3.geoAlbersUsa(),this.mapExtent(width,height), {
      type: "FeatureCollection",
      features: this.stateFeatures
    });
    this.path = d3.geoPath(projection);
    const raceByState = new Map(this.modeRaces().map((race) => [race.state, race]));
    const raceStates = new Set(this.modeRaces().map((race) => race.state));

    this.createSvg(container, width, height);
    this.drawMapContext(projection, { highways: highwayFeatures, raceStates, activeOnly: true });
    this.viewport.selectAll(".state-result-shape")
      .data(this.stateFeatures)
      .join("path")
      .attr("class", (feature) => {
        const state = FIPS_TO_STATE[featureStateFipsForElectionNight(feature)];
        const race = raceByState.get(state);
        return race ? "state-result-shape election-map-shape" : "state-result-shape election-map-shape election-map-muted";
      })
      .attr("d", (feature) => projectedFeaturePath(feature, projection))
      .attr("fill", (feature) => {
        const state = FIPS_TO_STATE[featureStateFipsForElectionNight(feature)];
        const race = raceByState.get(state);
        return race ? this.comparisonColorForRace(race) : (FEADeskTheme?.resolved?.tokens?.["map-neutral"] || "#8a93a5");
      })
      .attr("fill-opacity", 1)
      .attr("stroke", "#ffffff")
      .attr("stroke-width", 1.15)
      .attr("tabindex", (feature) => raceByState.has(FIPS_TO_STATE[featureStateFipsForElectionNight(feature)]) ? 0 : -1)
      .on("click keydown", (event, feature) => {
        if (event.type === "keydown" && event.key !== "Enter") return;
        const state = FIPS_TO_STATE[featureStateFipsForElectionNight(feature)];
        const race = raceByState.get(state);
        if (race) this.selectRace(race, feature);
      })
      .on("mousemove", (event, feature) => {
        const state = FIPS_TO_STATE[featureStateFipsForElectionNight(feature)];
        const race = raceByState.get(state);
        this.showTooltip(event, tooltipMarkup(race, STATE_NAMES[state] || state, this.comparisonTooltipNote(race)));
      })
      .on("mouseleave blur", () => this.hideTooltip());

    if (this.isComparisonActive()) {
      this.drawRaceSwingArrows(this.stateFeatures, (feature) => {
        const state = FIPS_TO_STATE[featureStateFipsForElectionNight(feature)];
        return raceByState.get(state);
      }, projection, { maxLen: 28 });
    }

    this.drawVoteBubbles();
    this.addZoomControls();
  }

  async renderHouseMap(container,revision=this.mapRevision) {
    this.detailMapActive = false;
    const [stateFeatures, houseFeatures, highwayFeatures] = await Promise.all([
      this.loadResultStateFeatures(),
      this.loadHouseFeatures(),
      this.loadHighwayFeatures(),
      this.ensureSeatControl()
    ]);
    if(revision!==this.mapRevision||this.selectedMode!=='house')return;
    this.stateFeatures = stateFeatures;
    this.geo = { type: "FeatureCollection", features: houseFeatures };
    this.ensureAllHouseRacesFromGeometry();

    const {width,height} = this.mapDimensions();
    const projection = FEANight.fitRenderedGeometry(d3.geoAlbersUsa(),this.mapExtent(width,height), this.geo);
    this.path = d3.geoPath(projection);
    const raceByDistrict = new Map(this.modeRaces().map((race) => [houseGeometryId(race), race]));

    this.createSvg(container, width, height);
    this.drawMapContext(projection, { highways: highwayFeatures, raceStates: new Set(this.modeRaces().map((race) => race.state)), activeOnly: false });

    this.viewport.selectAll(".house-district-shape")
      .data(this.geo.features || [])
      .join("path")
      .attr("class", (feature) => {
        const race = raceByDistrict.get(feature.properties?.id);
        return race ? "house-district-shape election-map-shape" : "house-district-shape election-map-shape election-map-muted";
      })
      .attr("d", (feature) => projectedFeaturePath(feature, projection))
      .attr("fill-rule", "evenodd")
      .attr("fill", (feature) => this.comparisonColorForRace(raceByDistrict.get(feature.properties?.id)))
      .attr("fill-opacity", 1)
      .attr("stroke", "#ffffff")
      .attr("stroke-width", 0.55)
      .attr("vector-effect", "non-scaling-stroke")
      .attr("tabindex", (feature) => {
        return raceByDistrict.has(feature.properties?.id) ? 0 : -1;
      })
      .on("click keydown", (event, feature) => {
        if (event.type === "keydown" && event.key !== "Enter") return;
        const race = raceByDistrict.get(feature.properties?.id);
        if (race) this.selectRace(race, feature);
      })
      .on("mousemove", (event, feature) => {
        const race = raceByDistrict.get(feature.properties?.id);
        const title = feature.properties?.id || "House district";
        this.showTooltip(event, tooltipMarkup(race, title, this.comparisonTooltipNote(race)));
      })
      .on("mouseleave blur", () => this.hideTooltip());

    if (this.isComparisonActive()) {
      this.drawRaceSwingArrows(this.geo.features || [], (feature) => raceByDistrict.get(feature.properties?.id), projection, { maxLen: 18 });
    }

    this.drawVoteBubbles();
    this.addZoomControls();
  }

  createSvg(container, width, height) {
    this.renderedMapSize = {width, height};
    container.innerHTML = "";
    this.svg = d3.select(container)
      .append("svg")
      .attr("viewBox", `0 0 ${width} ${height}`)
      .attr("role", "img")
      .attr("aria-label", `${MODE_LABELS[this.selectedMode]} election map`);
    this.ensureFlipPatterns();

    this.viewport = this.svg.append("g").attr("class", "election-map-viewport");
    this.zoom = d3.zoom()
      .scaleExtent([0.2, 90])
      .on("start", () => { this.svg.classed("map-moving", true); this.hideTooltip(); })
      .on("zoom", (event) => {
        this.viewport.attr("transform", event.transform);
      })
      .on("end", (event) => {
        this.svg.classed("map-moving", false);
        this.viewport.selectAll(".map-background-city").style("font-size", `${10 * Math.min(2,Math.max(1,width/1920)) / event.transform.k}px`);
        this.queueNightLabels?.();
      });
    this.svg.call(this.zoom);
  }

  addZoomControls() {
    const container = document.getElementById("election-map");
    if (!container) return;
    const controls = document.createElement("div");
    controls.className = "election-map-controls";
    this.normalizeComparisonModeForCurrentMap();
    if (this.mapLens === "shift" && this.comparisonMode !== SHIFT_BASELINE) this.mapLens = "results";
    const shiftAvailable = this.comparisonSourcesForCurrentMap().some((source) => source.id === SHIFT_BASELINE);
    const lenses = [
      ["results", "Results", "Color by the leader's margin"],
      ["margin", "Margin", "Bubbles sized by the raw vote lead"],
      ["shift", "Shift", "Change in margin from the 2024 presidential result"],
    ];
    controls.innerHTML = `
      <div class="map-lens-toggle" role="radiogroup" aria-label="Map view">
        ${lenses.map(([id, label, hint]) => `<button type="button" role="radio" data-map-lens="${id}" aria-checked="${this.mapLens === id}" title="${hint}" ${id === "shift" && !shiftAvailable ? "disabled" : ""}>${label}</button>`).join("")}
      </div>
      <button type="button" data-zoom="in" aria-label="Zoom in">+</button>
      <button type="button" data-zoom="out" aria-label="Zoom out">-</button>
      <button type="button" data-zoom="reset" aria-label="Reset map">Reset</button>
    `;
    container.appendChild(controls);
    controls.addEventListener("click", (event) => {
      const lens = event.target?.closest?.("[data-map-lens]");
      if (lens && !lens.disabled) {
        this.setMapLens(lens.dataset.mapLens);
        return;
      }
      const action = event.target?.dataset?.zoom;
      if (!action || !this.svg || !this.zoom) return;
      if (action === "in") this.svg.transition().duration(boardMotionDuration(220)).call(this.zoom.scaleBy, 1.35);
      if (action === "out") this.svg.transition().duration(boardMotionDuration(220)).call(this.zoom.scaleBy, 0.75);
      if (action === "reset") this.clearFocus();
    });
  }

  async setMapLens(lens) {
    if (!["results", "margin", "shift"].includes(lens) || lens === this.mapLens) return;
    this.mapLens = lens;
    this.comparisonMode = lens === "shift" ? SHIFT_BASELINE : "live";
    try {
      localStorage.setItem("electionNightComparison", this.comparisonMode);
      localStorage.setItem("feaMapLens", lens);
    } catch {}
    const transform = this.currentTransform?.();
    if (this.currentRace && this.detailMapActive) await this.selectRace(this.currentRace, null, { preserveMapTransform: true });
    else await this.renderMap();
    if (transform && this.detailMapActive) this.applyTransform?.(transform, 0);
  }

  // Margin lens: one circle per unit, area proportional to the leader's raw vote lead.
  drawVoteBubbles(detailRace = null) {
    this.viewport?.select(".map-vote-bubbles").remove();
    if (this.mapLens !== "margin" || !this.viewport) return;
    const detail = this.detailMapActive;
    const shapes = this.viewport.selectAll(detail ? ".county-result-shape" : ".state-result-shape,.house-district-shape").nodes();
    const race = !detail ? null : detailRace || (this.currentRace ? this.liveRaceDetails?.get(this.currentRace.id) || this.currentRace : null);
    const lookup = race ? countyLookupForElectionNight(race) : null;
    const byUnit = detail ? null : new Map(this.modeRaces().map((r) => [this.selectedMode === "house" ? houseGeometryId(r) : r.state, r]));
    const bubbles = [];
    for (const node of shapes) {
      const feature = d3.select(node).datum();
      const unit = detail ? countyForFeature(feature, lookup)
        : byUnit.get(this.selectedMode === "house" ? feature?.properties?.id : FIPS_TO_STATE[featureStateFipsForElectionNight(feature)]);
      const ranked = [...(unit?.candidates || [])].filter((c) => !c.writeIn).sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0));
      const lead = (Number(ranked[0]?.votes) || 0) - (Number(ranked[1]?.votes) || 0);
      if (!(lead > 0)) continue;
      let [x, y] = projectedFeatureCentroid(feature, this.path?.projection?.()) || [];
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        let box;
        try { box = node.getBBox(); } catch { continue; }
        if (!box.width) continue;
        x = box.x + box.width / 2;
        y = box.y + box.height / 2;
      }
      const peers = (race || unit)?.candidates || ranked;
      const leader = peers.find((c) => c.name === ranked[0].name) || ranked[0];
      bubbles.push({ x, y, lead, color: window.FEADeskTheme?.candidateColor(leader, peers) || candidateColor(leader) });
    }
    if (!bubbles.length) return;
    const { width = 960, height = 600 } = this.renderedMapSize || {};
    const maxLead = Math.max(...bubbles.map((b) => b.lead));
    const maxRadius = Math.min(width, height) * (detail ? 0.06 : 0.045);
    bubbles.sort((a, b) => b.lead - a.lead);
    this.viewport.append("g")
      .attr("class", "map-vote-bubbles")
      .attr("pointer-events", "none")
      .selectAll("circle")
      .data(bubbles)
      .join("circle")
      .attr("cx", (b) => b.x)
      .attr("cy", (b) => b.y)
      .attr("r", (b) => Math.max(1.5, maxRadius * Math.sqrt(b.lead / maxLead)))
      .attr("fill", (b) => b.color)
      .attr("fill-opacity", 0.78)
      .attr("stroke", (b) => b.color)
      .attr("stroke-width", 1)
      .attr("vector-effect", "non-scaling-stroke");
  }

  async selectRace(race, feature, options = {}) {
    const sameRace = this.currentRace?.id === race.id;
    this.currentRace = race;
    this.normalizeComparisonModeForCurrentMap();
    if (!sameRace) this.focusedPanelTab = "results";
    const previousTransform = options.preserveMapTransform ? this.currentTransform() : null;
    this.renderFocusedRace(race);
    const renderedDetail = await this.renderSelectedRaceMap(race, options);
    if (this.currentRace?.id !== race.id) return;
    if (renderedDetail && previousTransform) this.applyTransform(previousTransform, 0);
    if (renderedDetail) return;
    if (feature && this.path && this.zoom && this.svg) this.zoomToFeature(feature);
  }

  async renderSelectedRaceMap(race, options = {}) {
    const presidential=this.comparisonManifest.sources.find(s=>s.id==="pres-2024" && s.status==="available");
    if(race.type!=="house" && presidential){const baseline=this.loadComparisonDataset('county',presidential);if(this.isComparisonActive())await baseline;else baseline.catch(()=>{});}
    // Hydrate reporting units before choosing map geometry. Alaska NBC pages
    // use state House districts, including the at-large U.S. House race.
    const detail = await this.findLiveDetailForRace(race);
    if (detail && this.isLabPage) this.seedLabDetail(detail, race);
    if (this.currentRace?.id !== race.id) return false;
    const usesAlaskaDistricts = (detail?.counties || []).some(
      (county) => /^AK-HD-/.test(county.fips || "") || county.type === "State House District",
    );
    if (usesAlaskaDistricts) {
      const allFeatures = await this.loadCountyFeatures(detail.state || race.state);
      if (this.currentRace?.id !== race.id) return false;
      const stateFips = stateFipsForElectionNight(String(detail.state || race.state || "").toUpperCase());
      const features = allFeatures.filter((feature) => featureStateFipsForElectionNight(feature) === stateFips);
      if (!features.length) return false;
      this.renderCountyDetailMap(detail || race, features, { preserveMapTransform: options.preserveMapTransform });
      return true;
    }
    if (String(race?.type || "").toLowerCase() === "house") {
      const features = await this.loadDistrictCountyFeatures(race);
      if (this.currentRace?.id !== race.id) return false;
      if (!features.length) return false;
      this.renderCountyDetailMap(detail || race, features, {
        districtMode: true,
        preserveMapTransform: options.preserveMapTransform,
        selectedRaceId: race.id
      });
      return true;
    }

    const allFeatures = await this.loadCountyFeatures(detail?.state || race.state);
    if (this.currentRace?.id !== race.id) return false;

    const state = String(detail?.state || race?.state || "").toUpperCase();
    const statewideSource = detail || race;
    if (!this.isStatewideRace(statewideSource)) return false;
    const localReporting = allFeatures[0]?.properties?.localType === 'municipality';
    const districtReporting = allFeatures[0]?.properties?.localType === 'state-house-district';
    const counties = (detail?.counties || []).filter((county) => {
      const type = String(county.type || "County").toLowerCase();
      return (type === "county" || type === "state house district") && county.candidates?.length;
    });

    const stateFips = stateFipsForElectionNight(state);
    const features = allFeatures.filter((feature) => featureStateFipsForElectionNight(feature) === stateFips);
    if (!features.length) return false;

    this.renderCountyDetailMap((counties.length || localReporting || districtReporting) ? (detail || race) : race, features, { preserveMapTransform: options.preserveMapTransform });
    return true;
  }

  seedLabDetail(detail, race) {
    if (this.query.get("live") === "true") return;
    const phase = this.query.get("phase") || (this.query.has("mock") ? "reporting" : "pre_election");
    Object.assign(detail, structuredClone(race));
    if (["pre_election","polls_open","polls_closed_no_votes"].includes(phase)) {
      detail.counties = []; return;
    }
    this.seedSimulatedCounties(detail, race.expectedVotePercent || 18);
  }

  renderCountyDetailMap(race, features, options = {}) {
    const container = document.getElementById("election-map");
    if (!container) return;
    const {width,height} = this.mapDimensions();
    const selectedCollection = {
      type: "FeatureCollection",
      features
    };
    const selectedState = String(race.state || "").toUpperCase();
    const stateDistrictFeatures = options.districtMode && this.geo?.features?.length
      ? this.geo.features.filter((feature) => String(feature.properties?.id || "").startsWith(`${selectedState}-`))
      : [];
    const baseCollection = selectedCollection;
    const projection = FEANight.fitRenderedGeometry(d3.geoAlbersUsa(),[[34, 34], [width - 34, height - 34]], baseCollection);
    this.path = d3.geoPath(projection);
    if (this.isLabPage) this.seedFeatureCounties(race, features, Number(race.expectedVotePercent || 18) || 18);
    const lookup = countyLookupForElectionNight(race);

    this.createSvg(container, width, height);
    this.detailMapActive = true;
    this.drawMapContext(projection, {
      highways: this.highwayFeatures || [],
      state: selectedState,
      detail: true,
      raceStates: new Set(this.modeRaces().map((item) => item.state))
    });
    const raceByDistrict = options.districtMode
      ? new Map(this.modeRaces().map((item) => [houseGeometryId(item), item]))
      : new Map();
    const statewideContextFeatures = (this.resultStateFeatures || this.stateFeatures || [])
      .filter((feature) => featureStateFipsForElectionNight(feature));
    const contextFeatures = options.districtMode ? stateDistrictFeatures : statewideContextFeatures;
    const contextRaceForFeature = (feature) => {
      if (options.districtMode) return raceByDistrict.get(feature.properties?.id) || null;
      const state = FIPS_TO_STATE[featureStateFipsForElectionNight(feature)];
      if (!state) return null;
      return this.modeRaces().find((item) => item.state === state) || null;
    };
    this.viewport.append("g")
      .attr("class", "election-map-context-layer")
      .selectAll(".map-context-shape")
      .data(contextFeatures)
      .join("path")
      .attr("class", (feature) => {
        const isSelected = options.districtMode
          ? feature.properties?.id === houseGeometryId(race)
          : FIPS_TO_STATE[featureStateFipsForElectionNight(feature)] === String(race.state || "").toUpperCase();
        return `map-context-shape ${isSelected ? "is-selected-context is-focused-geography" : "is-dimmed-context"}`;
      })
      .attr("d", (feature) => projectedFeaturePath(feature, projection))
      .attr("fill", (feature) => {
        if (!options.districtMode) return FEADeskTheme?.resolved?.tokens?.["map-neutral"] || "#8a93a5";
        const nextRace = contextRaceForFeature(feature);
        return raceMapFill(nextRace, this.seatControlById);
      })
      .attr("stroke", "#ffffff")
      .attr("stroke-width", 0.9)
      .attr("pointer-events", "auto")
      .on("click keydown", (event, feature) => {
        if (event.type === "keydown" && event.key !== "Enter") return;
        const nextRace = contextRaceForFeature(feature);
        if (nextRace && nextRace.id !== race.id) this.selectRace(nextRace, feature);
      })
      .on("mousemove", (event, feature) => {
        const nextRace = contextRaceForFeature(feature);
        if (nextRace) {
          const label = options.districtMode ? nextRace.title : (STATE_NAMES[nextRace.state] || nextRace.state);
          this.showTooltip(event, tooltipMarkup(nextRace, label, this.comparisonTooltipNote(nextRace)));
        }
      })
      .on("mouseleave blur", () => this.hideTooltip());

    this.viewport.selectAll(".county-result-shape")
      .data(features)
      .join("path")
      .attr("class", (feature) => {
        const hasCountyResult = countyForFeature(feature, lookup);
        const source = this.comparisonSource();
        const baselineMissing = this.isComparisonActive() && source?.countyCompatible !== false && !this.baselineCountyRow(feature);
        const incompatible = this.isComparisonActive() && (source?.countyCompatible === false);
        return [
          "county-result-shape election-map-shape",
          (!options.districtMode && !hasCountyResult && !this.isComparisonActive()) ? "election-map-muted" : "",
          baselineMissing ? "is-baseline-missing" : "",
          incompatible ? "is-comparison-incompatible" : ""
        ].filter(Boolean).join(" ");
      })
      .attr("d", (feature) => projectedFeaturePath(feature, projection))
      .attr("fill-rule", "evenodd")
      .attr("fill", (feature) => this.comparisonColorForCounty(feature, race, lookup))
      .attr("fill-opacity", 1)
      .attr("stroke", "#ffffff")
      .attr("stroke-width", options.districtMode ? 0.7 : 0.95)
      .attr("vector-effect", "non-scaling-stroke")
      .on("mousemove", (event, feature) => {
        this.showTooltip(event, countyTooltipMarkupClean(
          countyForFeature(feature, lookup),
          feature,
          this.countyDescriptions,
          race,
          this.comparisonTooltipNote(race, feature)
        ));
      })
      .on("mouseleave blur", () => this.hideTooltip());

    if (this.isComparisonActive()) this.drawComparisonSwingArrows(features, lookup, projection);

    this.drawVoteBubbles(race);
    this.addZoomControls();
    if (!options.preserveMapTransform) {
      window.requestAnimationFrame(() => this.focusRenderedSelection(".county-result-shape", {
        maxScale: options.districtMode ? 120 : 58,
        pad: options.districtMode ? 30 : 48
      }));
    }
  }

  drawMapContext(projection, options = {}) {
    if (!this.viewport || !projection) return;
    const highways = Array.isArray(options.highways) ? options.highways : [];
    const raceStates = options.raceStates instanceof Set ? options.raceStates : new Set();
    const activeOnly = options.activeOnly !== false;
    const highwayState = (feature) => {
      const props = feature?.properties || {};
      const raw = props.state || props.STATE || props.STUSPS || props.ST || FIPS_TO_STATE[String(props.STATEFP || props.STATEFP10 || "").padStart(2, "0")];
      return String(raw || "").toUpperCase();
    };
    const visibleHighways = activeOnly && raceStates.size
      ? highways.filter((feature) => {
          const state = highwayState(feature);
          return !state || raceStates.has(state);
        })
      : highways;
    const layer = this.viewport.append("g").attr("class", "map-background-layer");
    const pathForProjection = d3.geoPath(projection);
    if (visibleHighways.length) {
      layer.append("g")
        .attr("class", "map-background-roads")
        .selectAll(".map-background-road")
        .data(visibleHighways)
        .join("path")
        .attr("class", "map-background-road")
        .attr("d", (feature) => pathForProjection(feature));
    }

    layer.append("g")
      .attr("class", "map-background-cities")
      .selectAll(".map-background-city")
      .data(MAP_CITY_LABELS.map((city) => ({ ...city, point: projection([city.lon, city.lat]) })).filter((city) => {
        if (!city.point) return false;
        // Inactive states stay free of city clutter on Senate/governor national maps.
        if (activeOnly && raceStates.size && !raceStates.has(city.state)) return false;
        if (options.detail && options.state && city.state !== options.state) return false;
        const [x, y] = city.point;
        const frame = this.mapDimensions();
        return x > -90 && x < frame.width + 90 && y > -90 && y < frame.height + 90;
      }))
      .join("text")
      .attr("class", "map-background-city")
      .attr("aria-hidden", "true")
      .attr("pointer-events", "none")
      .attr("focusable", "false")
      .style("user-select", "none")
      .style("-webkit-user-select", "none")
      .attr("x", (city) => city.point[0])
      .attr("y", (city) => city.point[1])
      .text((city) => city.name);
  }

  zoomToFeature(feature, options = {}) {
    const [[x0, y0], [x1, y1]] = this.path.bounds(feature);
    const viewBox = this.svg.node().viewBox.baseVal;
    const dx = Math.max(1, x1 - x0);
    const dy = Math.max(1, y1 - y0);
    const fill = Number.isFinite(options.fill) ? options.fill : .72;
    const maxScale = Number.isFinite(options.maxScale) ? options.maxScale : 10;
    const scale = Math.min(maxScale, Math.max(1.6, fill / Math.max(dx / viewBox.width, dy / viewBox.height)));
    const tx = viewBox.width / 2 - scale * (x0 + x1) / 2;
    const ty = viewBox.height / 2 - scale * (y0 + y1) / 2;
    const target = this.transformWithPanelClearance(
      d3.zoomIdentity.translate(tx, ty).scale(scale),
      { x0, y0, x1, y1 },
      { pad: 42 }
    );
    const duration = Number.isFinite(options.duration) ? options.duration : 500;
    if (duration > 0) this.svg.transition().duration(boardMotionDuration(duration)).call(this.zoom.transform, target);
    else this.svg.call(this.zoom.transform, target);
  }

  focusRenderedSelection(selector, options = {}) {
    if (!this.svg?.node() || !this.viewport?.node() || !this.zoom) return;
    const nodes = this.viewport.selectAll(selector).nodes()
      .filter((node) => node?.getBBox && node.getAttribute("d"));
    if (!nodes.length) return;
    const boxes = [];
    for (const node of nodes) {
      try {
        const box = node.getBBox();
        if (box.width > 0 && box.height > 0) boxes.push(box);
      } catch {
        // Some browsers can throw while SVG geometry is still settling.
      }
    }
    if (!boxes.length) return;
    const x0 = Math.min(...boxes.map((box) => box.x));
    const y0 = Math.min(...boxes.map((box) => box.y));
    const x1 = Math.max(...boxes.map((box) => box.x + box.width));
    const y1 = Math.max(...boxes.map((box) => box.y + box.height));
    const viewBox = this.svg.node().viewBox.baseVal;
    const pad = Number.isFinite(options.pad) ? options.pad : 48;
    const maxScale = Number.isFinite(options.maxScale) ? options.maxScale : 60;
    const dx = Math.max(1, x1 - x0);
    const dy = Math.max(1, y1 - y0);
    const scale = Math.min(maxScale, Math.max(1, Math.min((viewBox.width - pad * 2) / dx, (viewBox.height - pad * 2) / dy)));
    const tx = (viewBox.width - scale * (x0 + x1)) / 2;
    const ty = (viewBox.height - scale * (y0 + y1)) / 2;
    const target = this.transformWithPanelClearance(
      d3.zoomIdentity.translate(tx, ty).scale(scale),
      { x0, y0, x1, y1 },
      { pad }
    );
    this.svg.call(this.zoom.transform, target);
  }

  transformWithPanelClearance(transform, bounds, options = {}) {
    const panel = document.getElementById("focused-race-panel");
    const svgNode = this.svg?.node();
    if (!panel || panel.hidden || !svgNode) return transform;
    const panelRect = panel.getBoundingClientRect();
    const svgRect = svgNode.getBoundingClientRect();
    if (!panelRect.width || !panelRect.height || !svgRect.width || !svgRect.height) return transform;

    const viewBox = svgNode.viewBox.baseVal;
    const scaleX = viewBox.width / svgRect.width;
    const scaleY = viewBox.height / svgRect.height;
    const panelBox = {
      left: (panelRect.left - svgRect.left) * scaleX,
      right: (panelRect.right - svgRect.left) * scaleX,
      top: (panelRect.top - svgRect.top) * scaleY,
      bottom: (panelRect.bottom - svgRect.top) * scaleY
    };
    const portraitSheet=viewBox.width<=600 && !(viewBox.width>=480 && viewBox.height<=500);
    if ((portraitSheet && !panel.classList.contains('is-expanded')) || (viewBox.width >= 480 && viewBox.width <= 1100 && viewBox.height <= 500)) {
      const header=document.querySelector('.board-top-controls')?.getBoundingClientRect();
      const controls=document.querySelector('.election-map-controls')?.getBoundingClientRect();
      const left=16, right=portraitSheet?viewBox.width-16:Math.max(left+80,panelBox.left-16);
      const top=Math.max(60,((header?.bottom||68)-svgRect.top)*scaleY+12);
      const bottom=Math.max(top+60,((controls?.top||svgRect.bottom-60)-svgRect.top)*scaleY-12);
      const dx=Math.max(1,bounds.x1-bounds.x0),dy=Math.max(1,bounds.y1-bounds.y0);
      const k=Math.min((right-left)/dx,(bottom-top)/dy);
      return d3.zoomIdentity.translate(left+(right-left-dx*k)/2-bounds.x0*k,top+(bottom-top-dy*k)/2-bounds.y0*k).scale(k);
    }
    const pad = Number.isFinite(options.pad) ? options.pad : 24;
    const header = document.querySelector('.board-top-controls')?.getBoundingClientRect();
    const controls = document.querySelector('.election-map-controls')?.getBoundingClientRect();
    const sideRail=controls&&controls.height>controls.width*1.3&&controls.left>svgRect.left+svgRect.width*.6;
    const frame = {left:pad, right:sideRail?Math.min(viewBox.width-pad,(controls.left-svgRect.left)*scaleX-12):viewBox.width-pad,
      top:Math.max(pad, ((header?.bottom || 68)-svgRect.top)*scaleY+12),
      bottom:sideRail?viewBox.height-pad:Math.min(viewBox.height-pad, ((controls?.top || svgRect.bottom)-svgRect.top)*scaleY-12)};
    const width=Math.max(1,bounds.x1-bounds.x0),height=Math.max(1,bounds.y1-bounds.y0);
    const raceBox={left:bounds.x0*transform.k+transform.x,right:bounds.x1*transform.k+transform.x,top:bounds.y0*transform.k+transform.y,bottom:bounds.y1*transform.k+transform.y};
    const overlaps = raceBox.left<panelBox.right+16 && raceBox.right>panelBox.left-16 && raceBox.top<panelBox.bottom+16 && raceBox.bottom>panelBox.top-16;
    if(!overlaps && raceBox.left>=frame.left && raceBox.right<=frame.right && raceBox.top>=frame.top && raceBox.bottom<=frame.bottom)return transform;
    const spaces=[{...frame,right:Math.min(frame.right,panelBox.left-20)},
      {...frame,left:Math.max(frame.left,panelBox.right+20)},
      {...frame,bottom:Math.min(frame.bottom,panelBox.top-20)},
      {...frame,top:Math.max(frame.top,panelBox.bottom+20)}]
      .filter(r=>r.right-r.left>=80 && r.bottom-r.top>=60)
      .map(r=>({...r,k:Math.min(transform.k,(r.right-r.left)/width,(r.bottom-r.top)/height)}))
      .sort((a,b)=>b.k-a.k);
    const box=spaces[0] || {...frame,k:Math.min((frame.right-frame.left)/width,(frame.bottom-frame.top)/height)};
    return d3.zoomIdentity.translate((box.left+box.right-width*box.k)/2-bounds.x0*box.k,(box.top+box.bottom-height*box.k)/2-bounds.y0*box.k).scale(box.k);
  }

  currentTransform() {
    if (!this.svg?.node()) return null;
    return d3.zoomTransform(this.svg.node());
  }

  applyTransform(transform, duration = 250) {
    if (!this.svg || !this.zoom || !transform) return;
    const target = d3.zoomIdentity.translate(transform.x, transform.y).scale(transform.k);
    if (duration > 0) this.svg.transition().duration(boardMotionDuration(duration)).call(this.zoom.transform, target);
    else this.svg.call(this.zoom.transform, target);
  }

  shortRaceLabel(race) {
    return race.type==="house" ? `${race.state}-${race.district==="AL"?"AL":String(race.district).padStart(2,"0")}` : `${race.state} ${race.type==="senate"?"SEN":"GOV"}`;
  }
  renderFocusedRace(race) {
    const panel=document.getElementById("focused-race-panel"),title=document.getElementById("focused-race-title"),content=document.getElementById("focused-race-content");
    if(!panel||!title||!content)return;
    panel.hidden=false;ensureRaceSnapshot(race);
    panel.style.setProperty("--focus-color",partyColor(raceWinnerParty(race)));
    title.textContent=FEAResultsUI.raceLabel({...race,stateName:STATE_NAMES[race.state]});
    const label=FEAResultsUI.watchLabel(race.watch),kind=document.getElementById("focused-race-kind");
    if(kind){kind.textContent=label;kind.hidden=!label;}
    const pill=document.getElementById("focused-race-rating");if(pill)pill.textContent=isActuallyCalled(race)?"Projected winner":hasVotes(race)?"Counting":"Awaiting results";
    const calls=race.calls||[],calledNames=calls.map(call=>call.candidate).join(" and ");
    const callText=calls.length?`${callProvenance(race)} ${calledNames}`:"";
    const candidates=topCandidates(race,99),live=hasVotes(race),currentMargin=raceLiveDemMargin(race),shift=this.comparisonRaceShift(race);
    const marginText=Number.isFinite(currentMargin)?`${currentMargin>=0?"D":"R"} +${Math.abs(currentMargin).toFixed(1)} pts`:"—";
    const rows=candidates.map(candidate=>`<tr><td><span class="selected-party-rail" style="background:${candidateColor(candidate)}"></span><strong>${escapeHtml(candidate.name)} ${globalThis.FEAResultsUI?.partyTagHtml?.(candidate)||""}</strong><small>${partyLabel(candidate.party)}</small></td><td>${live?formatVotes(candidate.votes):"n/a"}</td><td>${live?formatPercent(candidate.percent||0):"n/a"}</td></tr>`).join("");
    const expected=race.expectedVotePercent??race.estimatedVoteReporting,precincts=race.reportingPercent;
    content.innerHTML=`${callText?`<p class="race-call-banner">${escapeHtml(callText)}</p>`:""}<table class="selected-race-table"><thead><tr><th>Candidate</th><th>Votes</th><th>Vote %</th></tr></thead><tbody>${rows}</tbody></table>
      <dl class="race-facts">${expected!=null?`<div><dt>Expected vote in</dt><dd>${formatPercent(expected)}</dd></div>`:precincts!=null?`<div><dt>Precincts reporting</dt><dd>${formatPercent(precincts)}</dd></div>`:""}${Number.isFinite(currentMargin)?`<div><dt>Current margin</dt><dd>${marginText}</dd></div>`:""}${this.isComparisonActive()&&Number.isFinite(shift)?`<div><dt>Shift</dt><dd>${shift>=0?"D":"R"} +${Math.abs(shift).toFixed(1)} pts</dd></div>`:""}<div><dt>Last update</dt><dd>${race.lastUpdated||race.updatedAt?escapeHtml(formatEasternTime(race.lastUpdated||race.updatedAt)):"Awaiting results"}</dd></div></dl>
      ${race.provider==="NBC"?'<p class="race-attribution">Results via NBC News</p>':""}`;
    this.setFocusedUiState(true);this.positionFocusPanelForRace(race);
  }

  setFocusedUiState(active) {
    document.querySelector(".election-chamber-board")?.classList.toggle("is-focused-compact", Boolean(active));
    document.querySelector(".election-night-page")?.classList.toggle("has-focused-race", Boolean(active));
  }

  positionFocusPanelForRace(race) {
    const panel = document.getElementById("focused-race-panel");
    const shell = document.querySelector(".election-map-shell");
    if (!panel || panel.hidden || !shell) return;

    panel.style.top = "auto";
    panel.style.bottom = "18px";
    const state = String(race?.state || "").toUpperCase();
    const lon = STATE_CENTER_LONS[state] ?? -96;
    if (lon > -86.5) {
      panel.style.left = "18px";
      panel.style.right = "auto";
    } else {
      panel.style.left = "auto";
      panel.style.right = "18px";
    }

    const shellRect = shell.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (!shellRect.width || !panelRect.width) return;
    if (panelRect.width > shellRect.width * 0.48) {
      panel.style.width = `${Math.max(300, Math.floor(shellRect.width * 0.44))}px`;
    }
  }

  isStatewideRace(race) {
    if (race?.district != null || race?.municipality) return false;
    const type = String(race?.type || race?.electionType || "").toLowerCase();
    const name = String(race?.electionName || "").toLowerCase();
    return type.includes("governor") || type.includes("senate") || name.includes("governor") || name.includes("senate");
  }

  async findLiveDetailForRace(race) {
    if (!race) return null;
    const match = this.findLiveRaceIndexMatch(race);
    if (!match?.id) return null;
    if (this.liveRaceDetails.has(match.id)) return this.liveRaceDetails.get(match.id);
    const detail = await this.loadLiveRaceDetail(match.id);
    this.liveRaceDetails.set(match.id, detail || null);
    return detail || null;
  }

  findLiveRaceIndexMatch(race) {
    const directId = String(race.liveResultId || race.resultId || race.id || "").trim();
    if (directId) {
      const direct = this.liveRaceIndex.find((item) => String(item.id) === directId);
      if (direct) return direct;
    }
    const modeType = String(race.type || "").toLowerCase();
    const candidates = this.liveRaceIndex.filter((item) => {
      if (item.state !== race.state) return false;
      const raceDate = String(race.date || race.electionDate || "").slice(0, 10);
      const itemDate = String(item.date || item.electionDate || "").slice(0, 10);
      if (raceDate && itemDate && raceDate !== itemDate) return false;
      if (!raceDate && itemDate) return false;
      const itemType = String(item.type || item.electionType || item.electionName || "").toLowerCase();
      if (modeType === "house") {
        const itemDistrict = normalizedHouseDistrict(item.district);
        const raceDistrict = normalizedHouseDistrict(race.district);
        return itemDistrict === raceDistrict && (itemType.includes("house") || item.officeType === "house");
      }
      if (item.district != null || item.municipality) return false;
      if (modeType === "governor") return itemType.includes("governor");
      if (modeType === "senate") return itemType.includes("senate");
      return false;
    });
    if (!candidates.length) return null;
    const raceNames = new Set((race.candidates || []).map((candidate) => String(candidate.name || "").toLowerCase()));
    const ranked = candidates
      .map((item) => ({
        item,
        score: (item.candidates || []).reduce((score, candidate) => score + (raceNames.has(String(candidate.name || "").toLowerCase()) ? 1 : 0), 0)
      }))
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best || best.score < 2) return null;
    return best.item;
  }

  async clearFocus() {
    this.currentRace = null;
    this.hideFocusPanel();
    if (this.detailMapActive) {
      this.detailMapActive = false;
      await this.renderMap();
      return;
    }
    if (this.svg && this.zoom) {
      this.svg.transition().duration(boardMotionDuration(300)).call(this.zoom.transform, d3.zoomIdentity);
    }
  }

  hideFocusPanel() {
    const panel = document.getElementById("focused-race-panel");
    if (panel) {
      panel.hidden = true;
      this.resetFocusPanelPosition(panel);
    }
    this.setFocusedUiState(false);
  }

  showTooltip(event, html) {
    if (!String(html || "").trim()) {
      this.hideTooltip();
      return;
    }
    const shell = document.querySelector(".election-map-shell");
    let tooltip = document.querySelector(".election-map-tooltip");
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.className = "election-map-tooltip";
      (shell || document.body).appendChild(tooltip);
    } else if (shell && tooltip.parentElement !== shell) {
      shell.appendChild(tooltip);
    }
    tooltip.innerHTML = html;
    tooltip.style.left = "0px";
    tooltip.style.top = "0px";
    const rect = tooltip.getBoundingClientRect();
    if (shell) {
      const shellRect = shell.getBoundingClientRect();
      const pointerX = event.clientX - shellRect.left;
      const pointerY = event.clientY - shellRect.top;
      const maxX = Math.max(10, shellRect.width - rect.width - 10);
      const maxY = Math.max(10, shellRect.height - rect.height - 10);
      let x = pointerX + 14;
      let y = pointerY + 14;
      if (x > maxX) x = pointerX - rect.width - 14;
      tooltip.style.left = `${Math.max(10, Math.min(maxX, x))}px`;
      tooltip.style.top = `${Math.max(10, Math.min(maxY, y))}px`;
      return;
    }
    let x = event.clientX + 14;
    let y = event.clientY + 18;
    if (x + rect.width > window.innerWidth - 12) x = event.clientX - rect.width - 14;
    const bottom=Math.min(window.innerHeight,document.querySelector('.election-night-page')?.getBoundingClientRect().bottom||window.innerHeight);
    if (y + rect.height > bottom - 12) y = Math.max(12, bottom - rect.height - 12);
    tooltip.style.left = `${Math.max(12, x)}px`;
    tooltip.style.top = `${Math.max(12, y)}px`;
  }

  hideTooltip() {
    document.querySelector(".election-map-tooltip")?.remove();
  }

  resetFocusPanelPosition(panel = document.getElementById("focused-race-panel")) {
    if (!panel) return;
    panel.style.left = "";
    panel.style.top = "";
    panel.style.right = "";
    panel.style.bottom = "";
    panel.style.width = "";
    panel.style.height = "";
    panel.style.maxHeight = "";
  }

  bindFocusPanelDrag() {
    const panel = document.getElementById("focused-race-panel");
    const handle = panel?.querySelector(".focused-card-head");
    const shell = document.querySelector(".election-map-shell");
    if (!panel || !handle || !shell) return;
    let drag = null;
    handle.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      const shellRect = shell.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      panel.style.left = `${panelRect.left - shellRect.left}px`;
      panel.style.top = `${panelRect.top - shellRect.top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: panelRect.left - shellRect.left,
        top: panelRect.top - shellRect.top
      };
      panel.classList.add("is-dragging");
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener("pointermove", (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const shellRect = shell.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const nextLeft = Math.max(8, Math.min(shellRect.width - panelRect.width - 8, drag.left + event.clientX - drag.startX));
      const nextTop = Math.max(8, Math.min(shellRect.height - panelRect.height - 8, drag.top + event.clientY - drag.startY));
      panel.style.left = `${nextLeft}px`;
      panel.style.top = `${nextTop}px`;
    });
    handle.addEventListener("pointerup", (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      panel.classList.remove("is-dragging");
      drag = null;
      handle.releasePointerCapture(event.pointerId);
    });
  }

  bindFocusPanelResize() {
    const panel = document.getElementById("focused-race-panel");
    const handle = panel?.querySelector(".focus-resize-handle");
    const shell = document.querySelector(".election-map-shell");
    if (!panel || !handle || !shell || handle.dataset.bound === "true") return;
    handle.dataset.bound = "true";
    let resize = null;
    handle.addEventListener("pointerdown", (event) => {
      const shellRect = shell.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      panel.style.left = `${panelRect.left - shellRect.left}px`;
      panel.style.top = `${panelRect.top - shellRect.top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      resize = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        width: panelRect.width,
        height: panelRect.height
      };
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    handle.addEventListener("pointermove", (event) => {
      if (!resize || resize.pointerId !== event.pointerId) return;
      const shellRect = shell.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const maxWidth = Math.max(280, shellRect.width - (panelRect.left - shellRect.left) - 8);
      const maxHeight = Math.max(220, shellRect.height - (panelRect.top - shellRect.top) - 8);
      const width = Math.max(320, Math.min(maxWidth, resize.width + event.clientX - resize.startX));
      const height = Math.max(220, Math.min(maxHeight, resize.height + event.clientY - resize.startY));
      panel.style.width = `${width}px`;
      panel.style.height = `${height}px`;
      panel.style.maxHeight = "none";
    });
    handle.addEventListener("pointerup", (event) => {
      if (!resize || resize.pointerId !== event.pointerId) return;
      resize = null;
      handle.releasePointerCapture(event.pointerId);
    });
  }
}

function initElectionNight() {
  if (!window.d3 || !window.topojson) {
    setTimeout(initElectionNight, 60);
    return;
  }
  window.FEAEnhanceBoard?.(ElectionNightPage);
  if (!window.FEA_ATLAS) {
    window.FEACompleteBoard?.(ElectionNightPage);
    window.FEANightAwareness?.(ElectionNightPage);
    window.FEAResultsExperience?.(ElectionNightPage);
  } else {
    window.FEAAtlasPrepare?.(ElectionNightPage);
  }
  const page = new ElectionNightPage();
  window.FEAAtlasBoot?.(page);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initElectionNight);
} else {
  initElectionNight();
}
