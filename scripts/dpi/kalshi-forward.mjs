/**
 * Forward Kalshi markets for DPI living evidence (2027/2028 races).
 *
 * Prefer margin-of-victory ladder expected value when available.
 * Fall back to logit(win-prob) → implied D−R margin for winner markets.
 *
 * These are light signals: candidate/office-specific and far from Election Day.
 * Prefer actual 2026 House results for the backbone; keep forward Kalshi downweighted.
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const BASE = "https://api.elections.kalshi.com/trade-api/v2";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));

async function getJson(path, { retries = 5 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = await fetch(`${BASE}/${path}`, {
        signal: AbortSignal.timeout(30000),
        headers: { accept: "application/json" },
      });
      if (r.status === 429 || r.status >= 500) {
        await sleep(Math.min(20000, 800 * 2 ** attempt));
        lastError = Error(`Kalshi HTTP ${r.status} for ${path}`);
        continue;
      }
      if (!r.ok) throw Error(`Kalshi HTTP ${r.status} for ${path}`);
      return r.json();
    } catch (error) {
      lastError = error;
      if (attempt === retries) break;
      await sleep(Math.min(20000, 800 * 2 ** attempt));
    }
  }
  throw lastError || Error(`Kalshi request failed for ${path}`);
}

/** Logit map from Dem win probability → D−R margin (fallback only). */
export function impliedMarginFromProb(demProb, sigma = 12) {
  const p = clamp(0.02, 0.98, demProb);
  return clamp(-28, 28, Math.log(p / (1 - p)) * (sigma / 1.55));
}

/**
 * Expected margin from Kalshi "wins by X+" ladder (greater_or_equal strikes).
 * sign = +1 for Dem ladders, −1 for Rep ladders (Rep margin → Dem-positive scale).
 */
export function expectedMarginFromMovLadder(markets = [], { sign = 1 } = {}) {
  const rows = markets
    .map((m) => ({
      k: Number(m.floor_strike),
      p: Number(m.last_price_dollars ?? m.yes_bid_dollars),
      status: m.status,
    }))
    .filter((r) => Number.isFinite(r.k) && Number.isFinite(r.p) && r.status !== "finalized")
    .sort((a, b) => a.k - b.k);
  if (rows.length < 2) return null;

  // Survival integral: E[|M|] ≈ Σ P(M≥k_i)·Δk
  let expAbs = 0;
  let prev = 0;
  for (const row of rows) {
    expAbs += clamp(0, 1, row.p) * (row.k - prev);
    prev = row.k;
  }
  const step = Math.max(1, rows.at(-1).k - rows.at(-2).k);
  expAbs += clamp(0, 1, rows.at(-1).p) * step;
  if (!Number.isFinite(expAbs) || expAbs <= 0) return null;
  return sign * expAbs;
}

function demProbFromWinnerMarkets(markets = []) {
  const dem = markets.find((m) => /-D$/i.test(m.ticker));
  const rep = markets.find((m) => /-R$/i.test(m.ticker));
  const demP = Number(dem?.last_price_dollars);
  const repP = Number(rep?.last_price_dollars);
  if (Number.isFinite(demP) && Number.isFinite(repP) && demP + repP > 0.05) {
    return demP / (demP + repP);
  }
  if (Number.isFinite(demP)) return demP;
  if (Number.isFinite(repP)) return 1 - repP;
  return null;
}

const OFFYEAR_GOVS = [
  // 2027 odd-year governors
  "KY", "LA", "MS",
];
const SENATE_2028_STATES = [
  "AZ", "CA", "CT", "DE", "FL", "HI", "IN", "MA", "MD", "ME", "MI", "MN", "MO",
  "MS", "MT", "ND", "NE", "NJ", "NM", "NV", "NY", "OH", "PA", "RI", "TN", "TX",
  "UT", "VA", "VT", "WA", "WI", "WV", "WY",
];

async function fetchWinnerEvent(series, yearSuffix) {
  const j = await getJson(
    `events?limit=8&with_nested_markets=true&series_ticker=${encodeURIComponent(series)}`,
  );
  const want = `${series}-${yearSuffix}`;
  return (j.events || []).find((e) => e.event_ticker === want)
    || (j.events || []).find((e) => String(e.event_ticker || "").endsWith(`-${yearSuffix}`))
    || null;
}

export async function fetchForwardKalshiMarkets({ pauseMs = 120 } = {}) {
  const races = {};
  const issues = [];

  for (const st of OFFYEAR_GOVS) {
    for (const year of ["27", "28"]) {
      const series = `GOVPARTY${st}`;
      try {
        const event = await fetchWinnerEvent(series, year);
        await sleep(pauseMs);
        if (!event?.markets?.length) continue;
        const demProb = demProbFromWinnerMarkets(event.markets);
        if (!Number.isFinite(demProb)) continue;
        const raceId = `governor-${st}-${year}`;
        races[raceId] = {
          raceId,
          jurisdictionId: st,
          scope: "state",
          office: "governor",
          cycle: `20${year}`,
          demProb: Number(demProb.toFixed(4)),
          projectedMargin: Number(impliedMarginFromProb(demProb, 13).toFixed(3)),
          marginMethod: "logit-winprob",
          weightBoost: 0.35,
          eventTicker: event.event_ticker,
          volume: (event.markets || []).reduce((n, m) => n + Number(m.volume_fp || 0), 0),
        };
      } catch (error) {
        issues.push({ series, year, reason: String(error.message || error) });
      }
    }
  }

  for (const st of SENATE_2028_STATES) {
    const series = `SENATE${st}`;
    try {
      const event = await fetchWinnerEvent(series, "28");
      await sleep(pauseMs);
      if (!event?.markets?.length) continue;
      const demProb = demProbFromWinnerMarkets(event.markets);
      if (!Number.isFinite(demProb)) continue;
      const raceId = `senate-${st}-28`;
      races[raceId] = {
        raceId,
        jurisdictionId: st,
        scope: "state",
        office: "senate",
        cycle: "2028",
        demProb: Number(demProb.toFixed(4)),
        projectedMargin: Number(impliedMarginFromProb(demProb, 13).toFixed(3)),
        marginMethod: "logit-winprob",
        weightBoost: 0.4,
        eventTicker: event.event_ticker,
        volume: (event.markets || []).reduce((n, m) => n + Number(m.volume_fp || 0), 0),
      };
    } catch (error) {
      issues.push({ series, year: "28", reason: String(error.message || error) });
    }
  }

  return {
    asOf: new Date().toISOString().slice(0, 10),
    source: "Kalshi public Trade API",
    sourceUrl: "https://docs.kalshi.com/getting_started/quick_start_market_data",
    method:
      "Forward 2027/2028 winner markets → logit implied D−R margin. "
      + "Light DPI signals only; not Kalshi forecast products. "
      + "Prefer MOV ladder expected margins when those markets exist.",
    note:
      "Win-probability markets for far-horizon races are noisy for a presidential partisan index. "
      + "Keep weight low versus 2026 House PV / presidential baselines.",
    counts: { races: Object.keys(races).length, issues: issues.length },
    races,
    issues: issues.slice(0, 40),
  };
}

export function loadForwardKalshiFile(root = process.cwd()) {
  const path = `${root}/data/results/kalshi-forward-markets.json`;
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = await fetchForwardKalshiMarkets();
  const path = "data/results/kalshi-forward-markets.json";
  writeFileSync(path, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify({
    path,
    ...out.counts,
    ky27: out.races["governor-KY-27"],
    ga28: out.races["senate-GA-28"],
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16),
  }, null, 2));
}
