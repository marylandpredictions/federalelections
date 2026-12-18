// Validation and last-known-good publication gate for polling averages.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const POLLING_PUBLICATION_LIMITS = Object.freeze({
  approval: { minCurrentPolls: 8, minEnop: 3, minSeries: 10, minEffectivePollsters: 3, minUsablePolls: 8 },
  generic: { minCurrentPolls: 8, minEnop: 3, minSeries: 10, minEffectivePollsters: 3, minUsablePolls: 8 },
  primary: { minCurrentPolls: 4, minEnop: 2, minSeries: 10, minPartyUsablePolls: 10 },
});

const DEFAULT_DROP_RATIO = 0.5;

function isIsoDate(value) {
  const text = String(value || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const ms = Date.parse(`${text}T12:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validPercent(value) {
  return finiteNumber(value) && value >= 0 && value <= 100;
}

function contributingSourceNames(data) {
  return new Set((Array.isArray(data?.sources) ? data.sources : [])
    .filter((item) => item && typeof item.source === 'string'
      && Number(item.usable ?? item.fetched ?? 0) > 0)
    .map((item) => item.source));
}

function validateCommon(label, data, { previous = null, today, limits }) {
  const errors = [];
  const warnings = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { errors: [`${label}: dataset is not an object`], warnings };
  }
  if (!Array.isArray(data.sources) || !data.sources.length) {
    errors.push(`${label}: sources report is missing or empty`);
  } else if (data.sources.some((item) => !item || typeof item.source !== 'string')) {
    errors.push(`${label}: sources report contains an invalid entry`);
  } else if (data.sources.some((item) => item.partial === true)) {
    errors.push(`${label}: build used a partial last-known-good fallback (recent polls only)`);
  }
  if (data.coverage && data.coverage.sourceErrors !== undefined && !Array.isArray(data.coverage.sourceErrors)) {
    errors.push(`${label}: coverage.sourceErrors must be an array`);
  }

  const previousSources = contributingSourceNames(previous);
  const currentSources = contributingSourceNames(data);
  for (const source of previousSources) {
    if (!currentSources.has(source)) {
      errors.push(`${label}: published source "${source}" disappeared from the build`);
    }
  }

  if (previous && isIsoDate(previous.asOf) && isIsoDate(data.asOf) && data.asOf < previous.asOf) {
    errors.push(`${label}: asOf moved backwards from ${previous.asOf} to ${data.asOf}`);
  }

  if (previous?.coverage && data.coverage) {
    checkDrop(errors, label, 'usablePolls',
      Number(data.coverage.usablePolls), Number(previous.coverage.usablePolls), DEFAULT_DROP_RATIO);
  }
  if (previous?.current && data.current) {
    checkDrop(errors, label, 'current.pollCount',
      Number(data.current.pollCount), Number(previous.current.pollCount), DEFAULT_DROP_RATIO);
  }
  if (previous?.series && data.series) {
    checkDrop(errors, label, 'series length',
      data.series.length, previous.series.length, DEFAULT_DROP_RATIO);
  }
  return { errors, warnings, limits };
}

function checkDrop(errors, label, name, candidate, previous, ratio) {
  if (!Number.isFinite(candidate) || !Number.isFinite(previous) || previous <= 0) return;
  const minimum = Math.max(1, Math.floor(previous * ratio));
  if (candidate < minimum) {
    errors.push(`${label}: ${name} dropped from ${previous} to ${candidate} (minimum ${minimum})`);
  }
}

function validateDateRangeAndSeries(label, data, fields, { today, minSeries }, errors) {
  if (!isIsoDate(data.asOf)) {
    errors.push(`${label}: asOf is not a valid ISO date`);
  } else if (data.asOf > today) {
    errors.push(`${label}: asOf ${data.asOf} is in the future`);
  }
  if (!Array.isArray(data.series)) {
    errors.push(`${label}: series is missing`);
    return;
  }
  if (data.series.length < minSeries) {
    errors.push(`${label}: series has only ${data.series.length} point(s); minimum is ${minSeries}`);
  }
  if (!data.series.length) return;
  let previousDate = '';
  for (const [index, point] of data.series.entries()) {
    if (!point || !isIsoDate(point.date)) {
      errors.push(`${label}: series[${index}] has an invalid date`);
      return;
    }
    if (point.date > today) {
      errors.push(`${label}: series contains future date ${point.date}`);
      return;
    }
    if (previousDate && point.date < previousDate) {
      errors.push(`${label}: series dates go backwards at ${point.date}`);
      return;
    }
    previousDate = point.date;
  }
  const last = data.series.at(-1);
  if (last.date !== data.asOf) {
    errors.push(`${label}: last series date ${last.date} does not match asOf ${data.asOf}`);
  }
  if (last.carriedForward === true) {
    errors.push(`${label}: last series point is carried forward instead of a fresh average`);
  }
  if (!data.current || typeof data.current !== 'object') return;
  for (const field of fields) {
    const seriesValue = Number(last[field]);
    const currentValue = Number(data.current[field]);
    if (!Number.isFinite(seriesValue) || !Number.isFinite(currentValue)
      || Math.abs(seriesValue - currentValue) > 0.11) {
      errors.push(`${label}: series/current mismatch for ${field} (${last[field]} vs ${data.current[field]})`);
    }
  }
}

function validateCoverage(label, data, { minUsablePolls }, errors) {
  if (!data.coverage || typeof data.coverage !== 'object') {
    errors.push(`${label}: coverage is missing`);
    return;
  }
  const usable = data.coverage.usablePolls;
  if (!finiteNumber(usable) || !Number.isInteger(usable) || usable < minUsablePolls) {
    errors.push(`${label}: coverage.usablePolls must be an integer >= ${minUsablePolls}`);
  }
  if (finiteNumber(data.current?.pollCount) && finiteNumber(usable) && usable < data.current.pollCount) {
    errors.push(`${label}: coverage.usablePolls is less than current.pollCount`);
  }
  if (!Array.isArray(data.pollHistory)) {
    errors.push(`${label}: pollHistory is missing`);
  } else {
    if (!data.pollHistory.length) errors.push(`${label}: pollHistory is empty`);
    if (finiteNumber(usable) && data.pollHistory.length !== usable) {
      errors.push(`${label}: pollHistory has ${data.pollHistory.length} rows but coverage.usablePolls is ${usable}`);
    }
  }
  if (!Array.isArray(data.recentPolls) || !data.recentPolls.length) {
    errors.push(`${label}: recentPolls is missing or empty`);
  }
}

function validateCurrentShape(label, data, fields, limits, errors) {
  const current = data.current;
  if (!current || typeof current !== 'object') {
    errors.push(`${label}: current average is missing`);
    return;
  }
  if (!finiteNumber(current.pollCount) || !Number.isInteger(current.pollCount)
    || current.pollCount < limits.minCurrentPolls) {
    errors.push(`${label}: current.pollCount must be an integer >= ${limits.minCurrentPolls}`);
  }
  if (!finiteNumber(current.effectivePollsters) || current.effectivePollsters < limits.minEffectivePollsters) {
    errors.push(`${label}: current.effectivePollsters must be >= ${limits.minEffectivePollsters}`);
  }
  if (!finiteNumber(current.enop) || current.enop < limits.minEnop) {
    errors.push(`${label}: current.enop must be >= ${limits.minEnop}`);
  }
  if (!finiteNumber(current.halfLife) || current.halfLife <= 0) {
    errors.push(`${label}: current.halfLife must be positive`);
  }
  if (!finiteNumber(current.maxAgeDays) || current.maxAgeDays <= 0) {
    errors.push(`${label}: current.maxAgeDays must be positive`);
  }
  for (const field of fields) {
    if (!finiteNumber(current[field])) errors.push(`${label}: current.${field} must be finite`);
  }
}

export function validateApprovalDataset(data, { previous = null, today = new Date().toISOString().slice(0, 10), limits = POLLING_PUBLICATION_LIMITS.approval } = {}) {
  const common = validateCommon('approval', data, { previous, today, limits });
  const { errors, warnings } = common;
  if (!data || typeof data !== 'object') return { ok: false, errors, warnings };
  validateCurrentShape('approval', data, ['approve', 'disapprove', 'net'], limits, errors);
  if (data.current) {
    if (!validPercent(data.current.approve)) errors.push('approval: current.approve must be between 0 and 100');
    if (!validPercent(data.current.disapprove)) errors.push('approval: current.disapprove must be between 0 and 100');
    if (!finiteNumber(data.current.net) || data.current.net < -100 || data.current.net > 100) {
      errors.push('approval: current.net must be between -100 and 100');
    } else if (finiteNumber(data.current.approve) && finiteNumber(data.current.disapprove)
      && Math.abs(data.current.net - (data.current.approve - data.current.disapprove)) > 0.25) {
      errors.push('approval: current.net does not match approve minus disapprove');
    }
  }
  validateDateRangeAndSeries('approval', data, ['approve', 'disapprove', 'net'], { today, minSeries: limits.minSeries }, errors);
  validateCoverage('approval', data, limits, errors);
  if (previous?.current) {
    checkDrop(errors, 'approval', 'current.effectivePollsters',
      Number(data.current?.effectivePollsters), Number(previous.current.effectivePollsters), DEFAULT_DROP_RATIO);
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function validateGenericBallotDataset(data, { previous = null, today = new Date().toISOString().slice(0, 10), limits = POLLING_PUBLICATION_LIMITS.generic } = {}) {
  const common = validateCommon('generic-ballot', data, { previous, today, limits });
  const { errors, warnings } = common;
  if (!data || typeof data !== 'object') return { ok: false, errors, warnings };
  validateCurrentShape('generic-ballot', data, ['dem', 'rep', 'margin'], limits, errors);
  if (data.current) {
    if (!validPercent(data.current.dem)) errors.push('generic-ballot: current.dem must be between 0 and 100');
    if (!validPercent(data.current.rep)) errors.push('generic-ballot: current.rep must be between 0 and 100');
    if (!finiteNumber(data.current.margin) || data.current.margin < -100 || data.current.margin > 100) {
      errors.push('generic-ballot: current.margin must be between -100 and 100');
    } else if (finiteNumber(data.current.dem) && finiteNumber(data.current.rep)
      && Math.abs(data.current.margin - (data.current.dem - data.current.rep)) > 0.25) {
      errors.push('generic-ballot: current.margin does not match dem minus rep');
    }
  }
  validateDateRangeAndSeries('generic-ballot', data, ['dem', 'rep', 'margin'], { today, minSeries: limits.minSeries }, errors);
  validateCoverage('generic-ballot', data, limits, errors);
  if (previous?.current) {
    checkDrop(errors, 'generic-ballot', 'current.effectivePollsters',
      Number(data.current?.effectivePollsters), Number(previous.current.effectivePollsters), DEFAULT_DROP_RATIO);
  }
  return { ok: errors.length === 0, errors, warnings };
}

function validatePrimaryParty(key, party, { previous = null, today, limits }, errors) {
  const label = `primary ${key}`;
  if (!party || typeof party !== 'object') {
    errors.push(`${label}: party block is missing`);
    return;
  }
  if (!isIsoDate(party.asOf)) {
    errors.push(`${label}: asOf is not a valid ISO date`);
  } else {
    if (party.asOf > today) errors.push(`${label}: asOf ${party.asOf} is in the future`);
    if (previous && isIsoDate(previous.asOf) && party.asOf < previous.asOf) {
      errors.push(`${label}: asOf moved backwards from ${previous.asOf} to ${party.asOf}`);
    }
  }
  if (!party.coverage || !finiteNumber(party.coverage.usablePolls)
    || !Number.isInteger(party.coverage.usablePolls)
    || party.coverage.usablePolls < limits.minPartyUsablePolls) {
    errors.push(`${label}: coverage.usablePolls must be an integer >= ${limits.minPartyUsablePolls}`);
  }
  const current = party.current;
  if (!current || typeof current !== 'object') {
    errors.push(`${label}: current averages are missing`);
  } else {
    if (!finiteNumber(current.pollCount) || current.pollCount < limits.minCurrentPolls) {
      errors.push(`${label}: current.pollCount must be >= ${limits.minCurrentPolls}`);
    }
    if (!finiteNumber(current.enop) || current.enop < limits.minEnop) {
      errors.push(`${label}: current.enop must be >= ${limits.minEnop}`);
    }
    if (!Array.isArray(current.candidates) || !current.candidates.length) {
      errors.push(`${label}: current.candidates is missing or empty`);
    } else {
      for (const candidate of current.candidates) {
        if (!candidate || !validPercent(candidate.pct)) {
          errors.push(`${label}: current.candidates contains an invalid percentage`);
          break;
        }
      }
    }
  }
  if (!Array.isArray(party.series)) {
    errors.push(`${label}: series is missing`);
  } else {
    if (party.series.length < limits.minSeries) {
      errors.push(`${label}: series has only ${party.series.length} point(s); minimum is ${limits.minSeries}`);
    }
    if (party.series.length) {
      const last = party.series.at(-1);
      if (!last || !isIsoDate(last.date)) {
        errors.push(`${label}: last series point has an invalid date`);
      } else if (last.date !== party.asOf) {
        errors.push(`${label}: last series date ${last.date} does not match asOf ${party.asOf}`);
      } else if (last.date > today) {
        errors.push(`${label}: series contains future date ${last.date}`);
      }
      if (last?.carriedForward === true) {
        errors.push(`${label}: last series point is carried forward instead of a fresh average`);
      }
      const leader = (current?.candidates || []).find((candidate) => Number.isFinite(candidate?.pct));
      if (leader && Array.isArray(last?.candidates)) {
        const match = last.candidates.find((candidate) => candidate?.id === leader.id && Number.isFinite(candidate.pct));
        if (!match || Math.abs(match.pct - leader.pct) > 0.11) {
          errors.push(`${label}: series/current mismatch for leading candidate ${leader.id}`);
        }
      }
    }
  }
  if (!Array.isArray(party.recentPolls) || !party.recentPolls.length) {
    errors.push(`${label}: recentPolls is missing or empty`);
  }
  if (previous) {
    checkDrop(errors, label, 'coverage.usablePolls',
      Number(party.coverage?.usablePolls), Number(previous.coverage?.usablePolls), DEFAULT_DROP_RATIO);
    checkDrop(errors, label, 'series length',
      Array.isArray(party.series) ? party.series.length : NaN,
      Array.isArray(previous.series) ? previous.series.length : NaN,
      DEFAULT_DROP_RATIO);
  }
}

export function validatePrimaryDataset(data, { previous = null, today = new Date().toISOString().slice(0, 10), limits = POLLING_PUBLICATION_LIMITS.primary } = {}) {
  const common = validateCommon('primary', data, { previous, today, limits });
  const { errors, warnings } = common;
  if (!data || typeof data !== 'object') return { ok: false, errors, warnings };
  if (!data.parties || typeof data.parties !== 'object' || Array.isArray(data.parties)) {
    errors.push('primary: parties object is missing');
    return { ok: false, errors, warnings };
  }
  const partyKeys = Object.keys(data.parties);
  if (!partyKeys.length) errors.push('primary: parties object is empty');
  if (!Array.isArray(data.availableParties) || !data.availableParties.length) {
    errors.push('primary: availableParties is missing or empty');
  } else {
    for (const key of data.availableParties) {
      if (!data.parties[key]) errors.push(`primary: available party ${key} has no data block`);
    }
  }
  if (previous?.parties) {
    for (const key of Object.keys(previous.parties)) {
      if (!data.parties[key]) errors.push(`primary: previously published party ${key} disappeared`);
      else validatePrimaryParty(key, data.parties[key], { previous: previous.parties[key], today, limits }, errors);
    }
  } else {
    for (const key of partyKeys) {
      validatePrimaryParty(key, data.parties[key], { previous: null, today, limits }, errors);
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function validatePollingDataset(kind, data, options = {}) {
  if (kind === 'approval') return validateApprovalDataset(data, options);
  if (kind === 'generic') return validateGenericBallotDataset(data, options);
  if (kind === 'primary') return validatePrimaryDataset(data, options);
  throw new Error(`Unknown polling dataset kind: ${kind}`);
}

function readJsonIfExists(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

export function publishPollingDataset(kind, candidate, outPath, { previous, today, limits } = {}) {
  const previousData = previous === undefined ? readJsonIfExists(outPath) : previous;
  const validation = validatePollingDataset(kind, candidate, { previous: previousData, today, limits });
  if (!validation.ok) {
    return {
      ok: false,
      written: false,
      previousPreserved: Boolean(previousData),
      errors: validation.errors,
      warnings: validation.warnings,
    };
  }
  mkdirSync(dirname(outPath), { recursive: true });
  const tempPath = `${outPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tempPath, JSON.stringify(candidate, null, 2) + '\n');
  renameSync(tempPath, outPath);
  return {
    ok: true,
    written: true,
    previousPreserved: false,
    errors: validation.errors,
    warnings: validation.warnings,
  };
}
