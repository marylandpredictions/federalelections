import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function readPefJson(root, relative, fallback = null) {
  try {
    return JSON.parse(await readFile(join(root, "data", "pef", relative), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

function flattenTimelineEvents(timelines = []) {
  const events = [];
  for (const timeline of timelines) {
    for (const event of timeline.events || []) {
      events.push({
        ...event,
        candidateId: event.candidateId || timeline.candidateId,
        candidateName: event.candidateName || timeline.name,
        party: event.party || timeline.party,
        eventType: event.event_type || event.eventType,
        eventDate: event.event_date || event.eventDate,
        sourceUrl: event.source_url || event.sourceUrl,
        verificationStatus: event.verification_status || event.verificationStatus,
        retrievedAt: event.retrievedAt || timeline.completedAt,
        summary: event.excerpt || event.summary || "",
      });
    }
  }
  return events;
}

export async function buildPefPublicBundle(root) {
  const [forecast, status, performance, backfill, methodologyMeta, pool, seed, nlpEval, backtest, eventsFile, sensitivity] =
    await Promise.all([
      readPefJson(root, "forecasts/latest.json"),
      readPefJson(root, "status.json", {}),
      readPefJson(root, "performance/latest.json", null),
      readPefJson(root, "backfill/status.json", null),
      readPefJson(root, "config.json", {}),
      readPefJson(root, "candidates/2028-pool.json", null),
      readPefJson(root, "candidates/2028-seed.json", { candidates: [] }),
      readPefJson(root, "performance/nlp-evaluation.json", null),
      readPefJson(root, "performance/historical-backtest.json", null),
      readPefJson(root, "events/verified-developments.json", null),
      readPefJson(root, "performance/sensitivity.json", null),
    ]);
  const candidates = pool?.candidates || seed?.candidates || [];
  return {
    ok: true,
    forecast,
    status,
    performance,
    backfill,
    config: methodologyMeta,
    candidates,
    nlpEvaluation: nlpEval,
    historicalBacktest: backtest,
    sensitivity,
    events: eventsFile,
    available: Boolean(forecast),
  };
}

export async function buildPefCandidateBundle(root, candidateId) {
  const bundle = await buildPefPublicBundle(root);
  const poolRow =
    (bundle.candidates || []).find((row) => row.id === candidateId) ||
    null;
  const forecastRow = (bundle.forecast?.candidates || []).find((row) => row.id === candidateId) || null;
  const timeline = await readPefJson(root, `backfill/${candidateId}/timeline.json`, null);
  const features = forecastRow?.features || poolRow?.features || timeline?.features || {};
  const attribution = [];
  const directions = {
    interest_signal: "raises participation and near-term urgency",
    staff_signal: "raises participation and near-term urgency",
    exploratory_signal: "raises participation",
    polling_signal: "raises participation and near-term urgency",
    decline_signal: "lowers participation and urgency",
    deadline_proximity: "raises near-term urgency",
  };
  for (const [key, direction] of Object.entries(directions)) {
    const value = Number(features[key] || 0);
    if (value > 0.05) {
      attribution.push({ feature: key, value, direction });
    }
  }
  return {
    ok: true,
    candidateId,
    pool: poolRow,
    forecast: forecastRow,
    timeline,
    attribution,
    attributionNote:
      attribution.length > 0
        ? "Listed features are non-default inputs with known coefficient direction. Magnitudes are not MLE-fitted."
        : "Insufficient attributed evidence beyond office-class prior and baseline timing.",
    methodologyFlags: bundle.forecast?.methodologyFlags || {},
  };
}

export async function buildPefEventsBundle(root) {
  // Verified events only. An empty file is a valid result — never fall back to
  // unverified timeline extractions under a "verified developments" label.
  const eventsFile = await readPefJson(root, "events/verified-developments.json", null);
  const events = Array.isArray(eventsFile?.events) ? eventsFile.events : [];
  const verified = events.filter((event) => {
    const bucket = event.verification_bucket || event.verificationBucket || event.verification_status;
    if (bucket && !["verified", "confirmed"].includes(String(bucket))) return false;
    return true;
  });
  return {
    ok: true,
    count: verified.length,
    events: verified,
    empty: verified.length === 0,
    note:
      verified.length === 0
        ? "No verified developments yet. Empty is a valid result; unverified timeline events are not substituted."
        : undefined,
  };
}

export async function buildPefHistoryBundle(root, { detail = false } = {}) {
  const index = await readPefJson(root, "ledger/index.json", { count: 0, ids: [] });
  const payload = {
    ok: true,
    count: index.count || 0,
    latestForecastId: index.latestForecastId || null,
    ids: (index.ids || []).slice(-100),
  };
  if (!detail) {
    payload.note = "Full snapshots live in data/pef/ledger/forecasts.jsonl (append-only).";
    return payload;
  }
  try {
    const raw = await readFile(join(root, "data", "pef", "ledger", "forecasts.jsonl"), "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean).slice(-24);
    payload.snapshots = lines.map((line) => {
      const row = JSON.parse(line);
      const forecast = row.forecast || {};
      return {
        forecastId: row.forecastId,
        archivedAt: row.archivedAt,
        asOf: forecast.asOf,
        h30: forecast.horizons?.h30 ?? null,
        h90: forecast.horizons?.h90 ?? null,
        medianDate: forecast.medianDate ?? null,
        mostProbableWeek: forecast.mostProbableWeek ?? null,
        modelVersion: forecast.modelVersion ?? null,
        status: forecast.status ?? null,
      };
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    payload.snapshots = [];
  }
  return payload;
}

export async function buildPefCalendarBundle(root) {
  const calendar = await readPefJson(root, "calendar/events.json", { events: [], count: 0 });
  const today = new Date().toISOString().slice(0, 10);
  const events = (calendar.events || []).filter((event) => {
    if (event.estimated && (event.status === "unknown" || !event.scheduledDate)) return false;
    if (event.dataset === "historical_training") return false;
    const name = String(event.name || "");
    if (/example window/i.test(name)) return false;
    const scheduled = event.scheduledDate ? String(event.scheduledDate).slice(0, 10) : null;
    if (scheduled && scheduled < today) return false;
    return true;
  });
  return {
    ok: true,
    updatedAt: calendar.updatedAt || null,
    count: events.length,
    events,
    empty: events.length === 0,
    note:
      events.length === 0
        ? "No confirmed upcoming primary or debate dates have been announced yet."
        : "Upcoming current-cycle events only; historical training dates are excluded.",
  };
}

export async function buildPefOpsBundle(root) {
  const [status, backfill, events, allDev, nlp, performance, index, calendar, research, announcements, historical, latestForecast, sourceRegistry, quotaLedger] =
    await Promise.all([
      readPefJson(root, "status.json", {}),
      readPefJson(root, "backfill/status.json", {}),
      readPefJson(root, "events/verified-developments.json", { count: 0, items: [] }),
      readPefJson(root, "events/developments-all.json", null),
      readPefJson(root, "performance/nlp-evaluation.json", null),
      readPefJson(root, "performance/latest.json", null),
      readPefJson(root, "ledger/index.json", { count: 0 }),
      readPefJson(root, "calendar/events.json", { events: [], count: 0 }),
      readPefJson(root, "research/checkpoints.json", null),
      readPefJson(root, "historical/announcements-verified.json", { announcements: [] }),
      readPefJson(root, "historical/prospective-pools.json", { pools: {} }),
      readPefJson(root, "forecasts/latest.json", {}),
      readPefJson(root, "research/source-registry.json", null),
      readPefJson(root, "research/quota-ledger.json", null),
    ]);
  const researchSummary = research?.summary || {};
  const summary = backfill?.summary || {};
  const buckets = allDev?.buckets || summary.bucketCounts || {};
  const eventCount = events?.count ?? (events?.events || []).length;
  const latestEvent = (events?.events || [])[0] || null;
  const calEvents = calendar.events || [];
  const confirmedCal = calEvents.filter((e) => ["confirmed", "officially_scheduled"].includes(e.status)).length;
  const tentativeCal = calEvents.filter((e) => ["proposed", "tentative", "unknown"].includes(e.status)).length;
  const nonRunners = Object.values(historical.pools || {}).reduce((n, pool) => {
    const cands = pool.candidates || [];
    return n + cands.filter((c) => !c.eventuallyAnnounced && !c.actualAnnouncementDate).length;
  }, 0);
  const flags = latestForecast?.methodologyFlags || {};
  const registrySources = Object.values(sourceRegistry?.sources || {});
  const enabledSources = registrySources.filter((s) => s.enabled !== false).map((s) => s.id);
  const okSources = registrySources.filter((s) => s.status === "ok").map((s) => s.id);
  const coolingSources = registrySources.filter((s) => s.status === "cooling" || s.status === "error").map((s) => s.id);
  return {
    ok: true,
    ops: {
      candidateCount: status.candidateCount ?? summary.candidateCount ?? null,
      historicalAnnouncements: (announcements.announcements || []).length,
      historicalNonRunningProspects: nonRunners,
      historicalArticlesRetrieved: summary.articleLikeRecords ?? 0,
      contemporaryArticlesRetrieved: researchSummary.articlesRetrieved ?? summary.articleLikeRecords ?? 0,
      articlesProcessed: researchSummary.articlesRetrieved ?? summary.articleLikeRecords ?? 0,
      fullTextArticles: summary.fullTextArticles ?? 0,
      headlineOnlyRecords: summary.headlineOnlyRecords ?? 0,
      verifiedEvents: buckets.verified ?? eventCount,
      rejectedEvents: buckets.rejected ?? 0,
      unresolvedEvents: buckets.unresolved ?? 0,
      provisionalEvents: buckets.provisional ?? 0,
      speculativeEvents: buckets.speculative ?? 0,
      duplicatesRemoved: researchSummary.duplicateArticles ?? summary.duplicatesRemoved ?? 0,
      irrelevantArticles: researchSummary.irrelevantArticles ?? 0,
      politicalCalendarEvents: calendar.count ?? calEvents.length,
      confirmedCalendarEvents: confirmedCal,
      tentativeCalendarEvents: tentativeCal,
      calendarRevisions: calEvents.reduce((n, e) => n + ((e.revisionHistory || []).length), 0),
      historicalWindowsCompleted: summary.completeTimelines ?? (research?.completedCandidateBackfills || []).length,
      historicalWindowsPending: summary.partialTimelines ?? (research?.partialCandidateBackfills || []).length,
      activeSources: enabledSources.length
        ? enabledSources
        : ["rss", "official", "openfec", "gdelt_optional", "mediacloud_disabled"],
      sourcesOk: okSources,
      sourcesUnavailable: coolingSources,
      researchStopReason: researchSummary.stopReason || null,
      researchCoverageNote: researchSummary.coverageNote || null,
      quotaLedger: quotaLedger?.sources || null,
      backfillCoverage: researchSummary.coverageNote || summary.coverageNote || backfill?.status || research?.status || "unknown",
      researchStatus: research?.status || backfill?.status || "unknown",
      forecastHealth: status.health || (status.lastForecastSuccessfulAt ? "ok" : "unknown"),
      componentHealth: status.componentHealth || null,
      lastVerifiedDevelopment: latestEvent?.event_date || latestEvent?.eventDate || null,
      lastNewsIngestion: research?.updatedAt || backfill?.updatedAt || backfill?.completedAt || null,
      lastFecIngestion: backfill?.updatedAt || backfill?.completedAt || null,
      lastNlpProcessing: nlp?.nlpRuleVersion ? status.updatedAt || null : null,
      lastForecastAttemptedAt: status.lastForecastAttemptedAt || status.updatedAt || null,
      lastForecastSuccessfulAt: status.lastForecastSuccessfulAt || null,
      lastEvaluation: performance?.updatedAt || null,
      modelVersion: status.modelVersion || null,
      nlpRuleVersion: status.nlpRuleVersion || nlp?.nlpRuleVersion || null,
      fittedFeatures: {
        timingBaseline: true,
        officePriors: Boolean(flags.officePriorsFitted),
        nextAnnouncementBaseline: Boolean(flags.nextAnnouncementBaselineFitted),
        featureCoefficients: Boolean(flags.featureCoefficientsFitted),
      },
      archivedForecasts: index.count || 0,
      announcementSequence: status.announcementSequence || null,
      health: status.health || (status.lastForecastSuccessfulAt ? "ok" : "unknown"),
      computeHost: status.computeHost || "unknown",
    },
  };
}
