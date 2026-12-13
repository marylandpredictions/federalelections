import { ResultsChangeFeed,publishedCallBackup } from "./scripts/results/change-feed.mjs";
import { CountyHistory, resultSignature } from "./scripts/results/history.mjs";
import { brotliCompressSync, gzipSync, gunzipSync, constants as zlibConstants } from "node:zlib";
import { createServer } from "node:http";
import { getResultsControl } from "./scripts/results/control.mjs";
import {resultStorage,assertStorageConfiguration} from './scripts/results/storage.mjs';
import {readiness} from './scripts/results/readiness.mjs';
import {openLiveProbability} from './scripts/results/probability-live.mjs';
import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import tls from "node:tls";
import { createGzip, createBrotliCompress } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { buildLiveResults, buildRaceResultDetailWithHistory, reloadManualResultConfig, writeLiveResultsSnapshot } from "./scripts/generate-live-results.mjs";
import {
  buildPefCalendarBundle,
  buildPefCandidateBundle,
  buildPefEventsBundle,
  buildPefHistoryBundle,
  buildPefOpsBundle,
  buildPefPublicBundle,
  readPefJson,
} from "./scripts/pef/read-public.mjs";

async function loadLocalEnv() {
  try {
    const envText = await readFile(resolve(process.cwd(), ".env"), "utf8");
    for (const line of envText.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
      const index = trimmed.indexOf("=");
      const key = trimmed.slice(0, index).trim();
      const value = trimmed.slice(index + 1).trim().replace(/^["']|["']$/g, "");
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // Local env file is optional.
  }
}

await loadLocalEnv();

const root = resolve(process.cwd());
assertStorageConfiguration(root,process.env.RESULTS_STORAGE_DIR);
const port = Number(process.env.PORT || 8000);
const contactTo = process.env.CONTACT_TO || "federalelectionsanalysis@gmail.com";
const submissionsPath = resolve(root, "data", "contact-submissions.jsonl");
const callsPath = resultStorage(root).calls;
const analysisNotesPath = resolve(root, "data", "result-analysis-notes.json");
const overlayConfigPath = resolve(root, "data", "overlay-config.json");
const predictionsPath = resolve(root, "data", "predictions");
const predictionDraftsPath = resolve(predictionsPath, "drafts");
const predictionHistoryPath = resolve(predictionsPath, "history");
const RACE_RESULT_ID = /^(?:house|senate|governor)-[A-Z]{2}(?:-(?:\d{1,2}|AL))?(?:-runoff)?$/;
const adminPath = `/${String(process.env.ADMIN_PATH || "1234ab").replace(/^\/+/, "")}`;
const adminSecret = process.env.ADMIN_SECRET || process.env.ADMIN_PASSWORD || "";
const maxBodyBytes = 8 * 1024 * 1024;
const rateLimitMs = 60_000;
const rateLimit = new Map();
const resultsFeed = new ResultsChangeFeed();
const countyHistory = new CountyHistory(root);
const liveProbability = await openLiveProbability(resultStorage(root));
let regeneratingProbability = false;
const wireCache = new Map();
let wireCacheBytes = 0;
function compressBody(body, encoding, etag) {
  const key=etag+":"+encoding;
  if(wireCache.has(key))return wireCache.get(key);
  const output=encoding==="br"?brotliCompressSync(body,{params:{[zlibConstants.BROTLI_PARAM_QUALITY]:4}}):gzipSync(body);
  if(output.length<=4*1024*1024){
    wireCache.set(key,output);wireCacheBytes+=output.length;
    while(wireCacheBytes>24*1024*1024 || wireCache.size>80){const oldest=wireCache.keys().next().value;wireCacheBytes-=wireCache.get(oldest).length;wireCache.delete(oldest);}
  }
  return output;
}
let liveResultsCache = null;
let liveResultsCacheAt = 0;
const liveResultsCacheMs = 15_000;

// Bandwidth monitoring
const bandwidthLog = new Map();
let totalBytesSent = 0;
let totalRequests = 0;

function logBandwidth(pathname, bytes) {
  totalBytesSent += bytes;
  totalRequests += 1;
  const key = pathname || "unknown";
  const existing = bandwidthLog.get(key) || { count: 0, bytes: 0 };
  bandwidthLog.set(key, { count: existing.count + 1, bytes: existing.bytes + bytes });
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".geojson": "application/json; charset=utf-8"
};

const compressibleTypes = [
  "text/html",
  "text/css",
  "text/javascript",
  "application/json",
  "application/javascript",
  "image/svg+xml"
];

const cacheableExtensions = [".js", ".css", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff", ".woff2", ".ttf", ".eot", ".geojson"];

function sendJson(response, status, payload, pathname = "") {
  const jsonString = JSON.stringify(payload);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(jsonString);
}

function timingSafeEqualString(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  if (a.length !== b.length) return false;
  return cryptoSafeEqual(a, b);
}

function cryptoSafeEqual(a, b) {
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
}

function adminEnabled() {
  return Boolean(adminSecret);
}

function isAdminRequest(request, url) {
  if (!adminEnabled()) return false;
  const headerSecret = request.headers["x-admin-secret"];
  const querySecret = url.searchParams.get("secret");
  return timingSafeEqualString(headerSecret || querySecret, adminSecret);
}

function isValidRaceId(value) {
  return /^[A-Za-z0-9_-]{2,80}$/.test(String(value || ""));
}

async function readJsonFile(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath, payload) {
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await rename(temporaryPath, filePath);
}

function gitHubAdminConfig() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  const repository = process.env.GITHUB_REPOSITORY || "";
  const branch = process.env.GITHUB_BRANCH || process.env.RENDER_GIT_BRANCH || process.env.BRANCH || "main";
  if (!token || !repository) return null;
  return { token, repository, branch };
}

async function commitJsonFileToGitHub(relativePath, payload, message) {
  const config = gitHubAdminConfig();
  if (!config) return { skipped: true, reason: "GitHub persistence env is not configured." };
  const content = `${JSON.stringify(payload, null, 2)}\n`;
  const encodedPath = relativePath.split(/[\\/]+/).map(encodeURIComponent).join("/");
  const apiUrl = `https://api.github.com/repos/${config.repository}/contents/${encodedPath}`;
  const headers = {
    "Accept": "application/vnd.github+json",
    "Authorization": `Bearer ${config.token}`,
    "Content-Type": "application/json",
    "User-Agent": "Federal-Elections-Analysis-admin"
  };
  let sha = "";
  const current = await fetch(`${apiUrl}?ref=${encodeURIComponent(config.branch)}`, { headers });
  if (current.ok) {
    const data = await current.json();
    sha = data.sha || "";
  } else if (current.status !== 404) {
    throw new Error(`GitHub read for ${relativePath} returned ${current.status}`);
  }
  const update = await fetch(apiUrl, {
    method: "PUT",
    headers,
    body: JSON.stringify({
      message,
      content: Buffer.from(content, "utf8").toString("base64"),
      branch: config.branch,
      ...(sha ? { sha } : {})
    })
  });
  const data = await update.json().catch(() => ({}));
  if (!update.ok) {
    throw new Error(data.message || `GitHub write for ${relativePath} returned ${update.status}`);
  }
  return { committed: true, path: relativePath, branch: config.branch, sha: data.commit?.sha || "" };
}

async function persistControlToGitHub(payload, message) {
  try { return await commitJsonFileToGitHub("data/result-calls.json", publishedCallBackup(payload), message); }
  catch(error) { return { committed:false, warning:`Local save succeeded; GitHub persistence failed: ${error.message}` }; }
}

async function persistAdminJsonFile(filePath, relativePath, payload, message) {
  await writeJsonFile(filePath, payload);
  try {
    return await commitJsonFileToGitHub(relativePath, payload, message);
  } catch (error) {
    console.warn(`Admin GitHub persistence failed for ${relativePath}: ${error.message}`);
    return { committed: false, path: relativePath, error: error.message };
  }
}

function escapeHeader(value) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

function smtpLine(socket) {
  return new Promise((resolveLine, reject) => {
    let buffer = "";
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      if (!lines.length) return;
      const last = lines[lines.length - 1];
      if (/^\d{3} /.test(last)) {
        socket.off("data", onData);
        resolveLine(buffer);
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

async function smtpCommand(socket, command, expectedCodes = ["250"]) {
  if (command) socket.write(`${command}\r\n`);
  const line = await smtpLine(socket);
  if (!expectedCodes.some((code) => line.startsWith(code))) {
    throw new Error(`SMTP command failed: ${line.trim()}`);
  }
  return line;
}

function smtpBody(message) {
  return message.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
}

async function sendContactEmail(submission) {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.CONTACT_FROM || user;
  const smtpPort = Number(process.env.SMTP_PORT || 465);

  if (!host || !user || !pass || !from) {
    return { sent: false, reason: "SMTP is not configured." };
  }

  const socket = tls.connect({ host, port: smtpPort, servername: host });
  try {
    await smtpCommand(socket, null, ["220"]);
    await smtpCommand(socket, `EHLO ${host}`);
    await smtpCommand(socket, "AUTH LOGIN", ["334"]);
    await smtpCommand(socket, Buffer.from(user).toString("base64"), ["334"]);
    await smtpCommand(socket, Buffer.from(pass).toString("base64"), ["235"]);
    await smtpCommand(socket, `MAIL FROM:<${from}>`);
    await smtpCommand(socket, `RCPT TO:<${contactTo}>`, ["250", "251"]);
    await smtpCommand(socket, "DATA", ["354"]);

    const subject = escapeHeader(`Federal Elections Analysis contact: ${submission.subject}`);
    const replyTo = escapeHeader(submission.email);
    const text = [
      `Name: ${submission.name}`,
      `Email: ${submission.email}`,
      `Subject: ${submission.subject}`,
      "",
      submission.message
    ].join("\n");
    const message = [
      `From: Federal Elections Analysis <${from}>`,
      `To: ${contactTo}`,
      `Reply-To: ${replyTo}`,
      `Subject: ${subject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      smtpBody(text),
      "."
    ].join("\r\n");

    socket.write(`${message}\r\n`);
    await smtpCommand(socket, null);
    await smtpCommand(socket, "QUIT", ["221"]);
    return { sent: true };
  } finally {
    socket.end();
  }
}

function validateContact(payload) {
  const name = String(payload.name || "").trim();
  const email = String(payload.email || "").trim();
  const subject = String(payload.subject || "").trim();
  const message = String(payload.message || "").trim();
  const website = String(payload.website || "").trim();

  if (website) return { ok: false, error: "Submission rejected." };
  if (name.length < 2 || name.length > 80) return { ok: false, error: "Enter your name." };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) return { ok: false, error: "Enter a valid email." };
  if (subject.length < 3 || subject.length > 120) return { ok: false, error: "Enter a subject." };
  if (message.length < 10 || message.length > 5000) return { ok: false, error: "Enter a message between 10 and 5000 characters." };

  return { ok: true, value: { name, email, subject, message } };
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new Error("Request body is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function handleContact(request, response) {
  if (request.method !== "POST") {
    sendJson(response, 405, { ok: false, error: "Method not allowed." });
    return;
  }

  const ip = request.socket.remoteAddress || "unknown";
  const now = Date.now();
  const lastRequest = rateLimit.get(ip) || 0;
  if (now - lastRequest < rateLimitMs) {
    sendJson(response, 429, { ok: false, error: "Please wait a minute before sending another message." });
    return;
  }
  rateLimit.set(ip, now);

  let payload;
  try {
    payload = await readJsonBody(request);
  } catch {
    sendJson(response, 400, { ok: false, error: "Invalid message payload." });
    return;
  }

  const validation = validateContact(payload);
  if (!validation.ok) {
    sendJson(response, 400, { ok: false, error: validation.error });
    return;
  }

  const submission = {
    ...validation.value,
    createdAt: new Date().toISOString(),
    userAgent: request.headers["user-agent"] || ""
  };

  await mkdir(resolve(root, "data"), { recursive: true });
  await new Promise((resolveWrite, reject) => {
    const stream = createWriteStream(submissionsPath, { flags: "a" });
    stream.on("error", reject);
    stream.end(`${JSON.stringify(submission)}\n`, resolveWrite);
  });

  try {
    const email = await sendContactEmail(submission);
    sendJson(response, 200, { ok: true, emailed: email.sent });
  } catch (error) {
    console.error(error);
    sendJson(response, 202, { ok: true, emailed: false, warning: "Message saved, but email delivery failed." });
  }
}

function sendLive(request, response, payload, etag) {
  const headers = {"Content-Type":"application/json; charset=utf-8", "Cache-Control":"private, no-cache", "ETag":etag, "Vary":"Accept-Encoding"};
  const modified=payload.updatedAt || payload.generatedAt || payload.lastUpdated;
  if(modified && Number.isFinite(Date.parse(modified)))headers["Last-Modified"]=new Date(modified).toUTCString();
  if (request.headers["if-none-match"] === etag) { response.writeHead(304, headers); response.end(); return; }
  let body = Buffer.from(JSON.stringify(payload));
  const encoding=request.headers["accept-encoding"] || "";
  if(body.length>1024 && /\bbr\b/.test(encoding)) { body=compressBody(body,"br",etag); headers["Content-Encoding"]="br"; }
  else if(body.length>1024 && /\bgzip\b/.test(encoding)) { body=compressBody(body,"gzip",etag); headers["Content-Encoding"]="gzip"; }
  headers["Content-Length"]=body.length;
  logBandwidth(request.url,body.length);response.writeHead(200,headers);response.end(body);
}
async function currentPublicResults() {
  if (!liveResultsCache || Date.now()-liveResultsCacheAt>=liveResultsCacheMs) {
    liveResultsCache=await buildLiveResults();liveResultsCacheAt=Date.now();
  }
  resultsFeed.update(liveResultsCache);return liveResultsCache;
}
async function handleLiveResults(request, response, url) {
  if (request.method!=="GET") { sendJson(response,405,{error:"Method not allowed"});return; }
  const data=await currentPublicResults();
  const version=resultsFeed.current.version;
  if(url.pathname==="/api/results-version") sendLive(request,response,resultsFeed.metadata(), '"'+version+'"');
  else if(url.pathname==="/api/live-results/changes") {
    const since=url.searchParams.get("since") || "";
    sendLive(request,response,resultsFeed.changes(since),'"'+version+':'+createHash("sha256").update(since).digest("hex").slice(0,12)+'"');
  } else sendLive(request,response,resultsFeed.full(data),'"'+version+'"');
}
async function handleLiveResultRace(request, response, url) {
  if(request.method!=="GET"){sendJson(response,405,{error:"Method not allowed"});return;}
  const id=url.searchParams.get("id"),fips=url.searchParams.get("county");
  if(!isValidRaceId(id) || (fips && !/^(?:\d{5}|\d{10}|AK-HD-(?:0[1-9]|[1-3]\d|40)|AK-OA)$/.test(fips))){sendJson(response,400,{error:"Invalid race or county"});return;}
  await currentPublicResults();
  const countyHydratedFromVersion=resultsFeed.current.races.get(id)?.version;
  const countyHydrated=process.env.RESULTS_MODE!=="legacy-primary"&&(await (await getResultsControl()).loadCountyResults(id));
  if(countyHydrated){
    liveResultsCache=null;await currentPublicResults();
  }
  const race=resultsFeed.current.races.get(id);
  // Standalone runoff pages are not on the national board feed.
  if(!race && String(id).endsWith("-runoff") && RACE_RESULT_ID.test(id)){
    const control=await getResultsControl();
    const live=control.visible?.runtime?.races?.[id] || control.runtime?.races?.[id];
    let detail;
    if(live){
      detail=await buildRaceResultDetailWithHistory(id,{persist:true});
      countyHistory.record(detail);
    }else{
      detail=await readPersistedRaceDetail(resolve(root, "data", "live-results-races"), id);
    }
    if(!detail?.id){sendJson(response,404,{error:"Unknown race"});return;}
    const version=String(detail.detailVersion || live?._signature || `${id}:file`);
    if(request.headers["if-none-match"]==='"'+version+'"'){sendLive(request,response,{},'"'+version+'"');return;}
    if(fips){sendLive(request,response,{raceId:id,fips,version,voteHistory:countyHistory.read(id,fips)},'"'+version+':'+fips+'"');return;}
    const publicDetail={...detail};
    delete publicDetail.providerCall; delete publicDetail.callState; delete publicDetail.sourceUrl; delete publicDetail.providerRaceId;
    sendLive(request,response,{...publicDetail,version},'"'+version+'"');
    return;
  }
  if(!race){sendJson(response,404,{error:"Unknown race"});return;}
  if(request.headers["if-none-match"]==='"'+race.version+'"'){sendLive(request,response,{},'"'+race.version+'"');return;}
  if(fips){sendLive(request,response,{raceId:id,fips,version:race.version,voteHistory:countyHistory.read(id,fips)},'"'+race.version+':'+fips+'"');return;}
  const detail=await buildRaceResultDetailWithHistory(id,{persist:true});
  countyHistory.record(detail);
  // Provider/private control details are not part of public detail.
  delete detail.providerCall; delete detail.callState; delete detail.sourceUrl; delete detail.providerRaceId;
  sendLive(request,response,{...detail,version:race.version,...(countyHydratedFromVersion&&countyHydratedFromVersion!==race.version&&detail.counties?.length?{countyHydratedFromVersion}:{})},'"'+race.version+'"');
}

function houseChoroplethFips(fips) {
  const id = String(fips || "");
  if (/^AK-HD-(?:0[1-9]|[1-3]\d|40)$/.test(id) || id === "AK-OA") return id;
  if (/^\d{5}$/.test(id)) return id;
  if (/^\d{10}$/.test(id)) return id.slice(0, 5); // New England town GEOID → county / CT planning region
  return "";
}

function foldHouseCountyDetail(byFips, detail) {
  for (const county of detail?.counties || []) {
    const fips = houseChoroplethFips(county?.fips);
    if (!fips) continue;
    const row = byFips.get(fips) || { fips, name: /^\d{5}$/.test(String(county.fips)) ? (county.name || fips) : fips, D: 0, R: 0, other: 0 };
    if (/^\d{5}$/.test(String(county.fips)) && county.name) row.name = county.name;
    for (const candidate of county.candidates || []) {
      const votes = Number(candidate.votes);
      if (!Number.isSafeInteger(votes) || votes < 0) continue;
      const code = String(candidate.partyCode || candidate.party || "").toUpperCase();
      row[code === "D" || code === "R" ? code : "other"] += votes;
    }
    byFips.set(fips, row);
  }
}

async function readPersistedRaceDetail(detailDir, id) {
  try {
    return JSON.parse(await readFile(join(detailDir, `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

/** Aggregate House county votes; hydrate missing county pages in bounded batches. */
async function handleHouseCountyTotals(request, response, url) {
  if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
  const stateFilter = String(url.searchParams.get("state") || "").trim().toUpperCase();
  if (stateFilter && !/^[A-Z]{2}$/.test(stateFilter)) {
    sendJson(response, 400, { error: "Invalid state" });
    return;
  }
  const hydrateParam = url.searchParams.get("hydrate");
  const hydrateBudget = Math.max(
    0,
    Math.min(
      80,
      hydrateParam === null || hydrateParam === ""
        ? (stateFilter ? 40 : 48)
        : Number(hydrateParam)
    )
  );
  let data = await currentPublicResults();
  const races = (data.groups || [])
    .flatMap((group) => group.races || [])
    .filter((race) => race.type === "house" && (!stateFilter || race.state === stateFilter));
  const detailDir = resolve(root, "data", "live-results-races");
  const missingIds = [];
  for (const race of races) {
    const detail = await readPersistedRaceDetail(detailDir, race.id);
    if (!detail?.counties?.length) missingIds.push(race.id);
  }

  let hydratedThisPass = 0;
  if (hydrateBudget > 0 && missingIds.length && process.env.RESULTS_MODE !== "legacy-primary") {
    try {
      const control = await getResultsControl();
      const batchIds = missingIds.slice(0, hydrateBudget);
      const changed = await control.loadCountyResultsBatch(batchIds);
      if (changed) {
        liveResultsCache = null;
        data = await currentPublicResults();
      }
      for (const id of batchIds) {
        try {
          await buildRaceResultDetailWithHistory(id, { persist: true });
          hydratedThisPass++;
        } catch (error) {
          console.warn(`House county detail persist failed for ${id}: ${error.message}`);
        }
      }
    } catch (error) {
      console.warn(`House county hydrate failed: ${error.message}`);
    }
  }

  const byFips = new Map();
  let racesWithCounties = 0;
  let racesMissingCounties = 0;
  for (const race of races) {
    const detail = await readPersistedRaceDetail(detailDir, race.id);
    if (!detail?.counties?.length) {
      racesMissingCounties++;
      continue;
    }
    racesWithCounties++;
    foldHouseCountyDetail(byFips, detail);
  }

  const version = resultsFeed.current.version || data.version || "house-counties";
  const etag = `"${version}:hc:${stateFilter || "US"}:${byFips.size}:${racesWithCounties}:${racesMissingCounties}"`;
  sendLive(request, response, {
    state: stateFilter || null,
    counties: [...byFips.values()],
    racesWithCounties,
    racesMissingCounties,
    hydratedThisPass,
    updatedAt: data.updatedAt || data.generatedAt || null,
    version
  }, etag);
}

async function refreshPersistedLiveResults(raceId = "") {
  try {
    const data = await buildLiveResults();
    liveResultsCache = data;
    liveResultsCacheAt = Date.now();
    await writeLiveResultsSnapshot(data, { details: false });
    if (isValidRaceId(raceId)) {
      await buildRaceResultDetailWithHistory(String(raceId), { persist: true });
    }
  } catch (error) {
    console.warn(`Could not refresh persisted live results after admin save: ${error.message}`);
    // Keep the last valid response available on regeneration failure.
  }
}

function raceListFromLiveResults(data) {
  return (data.groups || []).flatMap((group) => (group.races || []).map((race) => ({
    ...race,
    id: String(race.id),
    label: race.electionName || race.name || `Race ${race.id}`,
    state: race.state || group.state || "",
    candidates: (race.candidates || []).map((candidate) => ({
      ...candidate,
      name: candidate.name,
      party: candidate.party || "",
      partyCode: candidate.partyCode || ""
    }))
  }))).sort((a, b) => a.state.localeCompare(b.state) || a.label.localeCompare(b.label));
}

async function raceListFromDetailFiles(latestRaceIds = new Set()) {
  const detailDir = resolve(root, "data", "live-results-races");
  let files = [];
  try {
    files = await readdir(detailDir);
  } catch {
    return [];
  }
  const races = [];
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    const race = await readJsonFile(resolve(detailDir, file), null);
    if (!race?.id || latestRaceIds.has(String(race.id))) continue;
    races.push({
      id: String(race.id),
      label: race.electionName || race.name || `Race ${race.id}`,
      state: race.state || "",
      candidates: (race.candidates || []).map((candidate) => ({
        name: candidate.name,
        party: candidate.party || "",
        partyCode: candidate.partyCode || "",
        color: candidate.color || "",
        headshotUrl: candidate.headshotUrl || ""
      }))
    });
  }
  return races.sort((a, b) => a.state.localeCompare(b.state) || a.label.localeCompare(b.label));
}

function jsonHash(payload) {
  return createHash("sha256").update(`${JSON.stringify(payload) || ""}\n`).digest("hex");
}

const allowedPredictionFiles = new Set([
  "2026-senate-predictions.json",
  "2026-house-predictions.json",
  "2026-governor-predictions.json"
]);

const allowedFeaRatings = new Set([
  "Safe Democratic",
  "Likely Democratic",
  "Lean Democratic",
  "Tilt Democratic",
  "Tossup",
  "Tilt Independent",
  "Lean Independent",
  "Likely Independent",
  "Safe Independent",
  "Tilt Republican",
  "Lean Republican",
  "Likely Republican",
  "Safe Republican"
]);

const removedPredictionKeys = new Set([
  "mapValue",
  "displayPercentages",
  "projectedMargin",
  "countyPredictions",
  "countyPrediction",
  "countyRatings",
  "winner",
  "projectedWinner",
  "probability",
  "probabilities",
  "projectedVotes",
  "projectedVoteShare",
  "voteShare",
  "percentage",
  "modelReference",
  "modelSignal"
]);

function findRemovedPredictionKey(value, pathLabel = "payload") {
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const issue = findRemovedPredictionKey(value[index], `${pathLabel}[${index}]`);
      if (issue) return issue;
    }
    return "";
  }
  for (const [key, child] of Object.entries(value)) {
    if (removedPredictionKeys.has(key)) return `${pathLabel}.${key}`;
    const issue = findRemovedPredictionKey(child, `${pathLabel}.${key}`);
    if (issue) return issue;
  }
  return "";
}

function predictionFileInfo(value, mode = "publish") {
  const file = String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!allowedPredictionFiles.has(file)) return null;
  if (mode === "draft") {
    return {
      file,
      absolutePath: resolve(predictionDraftsPath, file),
      relativePath: `data/predictions/drafts/${file}`,
      publicPath: resolve(predictionsPath, file)
    };
  }
  return {
    file,
    absolutePath: resolve(predictionsPath, file),
    relativePath: `data/predictions/${file}`,
    publicPath: resolve(predictionsPath, file)
  };
}

async function listJsonFiles(dirPath, prefix = "") {
  let files = [];
  try {
    files = await readdir(dirPath);
  } catch {
    return [];
  }
  return files.filter((file) => file.endsWith(".json")).map((file) => `${prefix}${file}`).sort();
}

async function readPredictionPayload(file) {
  const info = predictionFileInfo(file, "publish");
  if (!info) return null;
  const published = await readJsonFile(info.publicPath, null);
  const draftInfo = predictionFileInfo(file, "draft");
  const draft = draftInfo ? await readJsonFile(draftInfo.absolutePath, null) : null;
  return {
    file,
    published,
    draft,
    publishedHash: published ? jsonHash(published) : "",
    draftHash: draft ? jsonHash(draft) : ""
  };
}

function validatePredictionPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "Ratings payload must be an object.";
  if (payload.schemaVersion && payload.schemaVersion !== "fea-ratings-v1") return "Ratings payload must use schemaVersion fea-ratings-v1.";
  const removedKey = findRemovedPredictionKey(payload);
  if (removedKey) return `Removed numerical prediction field is not allowed: ${removedKey}.`;
  if (!Array.isArray(payload.races)) return "Ratings payload must include a races array.";
  for (const race of payload.races) {
    if (!race?.raceId) return "Every race needs a raceId.";
    if (!race.prediction || typeof race.prediction !== "object" || Array.isArray(race.prediction)) {
      return `Every race needs a prediction object for ${race.raceId}.`;
    }
    const rating = race.prediction.rating;
    if (!allowedFeaRatings.has(rating)) return `Invalid FEA Rating for ${race.raceId}: ${rating || "missing"}.`;
    if (race.candidates !== undefined && (!race.candidates || typeof race.candidates !== "object" || Array.isArray(race.candidates))) {
      return `Candidates must be an object for ${race.raceId}.`;
    }
    for (const [key, candidate] of Object.entries(race.candidates || {})) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        return `Candidate ${key} must be an object for ${race.raceId}.`;
      }
      if (typeof candidate.name !== "string" || !candidate.name.trim()) {
        return `Candidate ${key} needs a name for ${race.raceId}.`;
      }
      if (typeof candidate.party !== "string" || !candidate.party.trim()) {
        return `Candidate ${key} needs a party for ${race.raceId}.`;
      }
      if (candidate.order !== undefined && !Number.isFinite(Number(candidate.order))) {
        return `Candidate ${key} has an invalid custom order for ${race.raceId}.`;
      }
    }
  }
  return "";
}

function probabilityUsesRaceTotals(prior) {
  return ['race-total', 'race-total-multi', 'unopposed', 'majority-lock'].includes(prior.inputMode);
}

function probabilityDetail(control, id, prior) {
  const aggregate = probabilityUsesRaceTotals(prior);
  if (!aggregate) {
    const health = control.health();
    if (health.connection !== 'connected' || !health.lastHealthyRaceIds?.includes(id)) return undefined;
  }
  const detail = control.probabilityResult(id, prior.units.map(unit => unit.id));
  if (!aggregate && !detail?.counties?.length) return undefined;
  return detail;
}

async function handleAdmin(request, response, url) {
  if (!adminEnabled()) {
    sendJson(response, 503, { ok: false, error: "Admin is disabled. Set ADMIN_SECRET in the server environment." });
    return;
  }
  if (!isAdminRequest(request, url)) {
    sendJson(response, 401, { ok: false, error: "Admin secret required." });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/admin/predictions/bootstrap") {
    const publishedFiles = await listJsonFiles(predictionsPath);
    const predictionFiles = publishedFiles.filter((file) => allowedPredictionFiles.has(file));
    const files = await Promise.all(predictionFiles.map(readPredictionPayload));
    sendJson(response, 200, {
      ok: true,
      files: files.filter(Boolean)
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/admin/predictions/save") {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { ok: false, error: "Invalid prediction payload." });
      return;
    }
    const mode = payload.mode === "publish" ? "publish" : "draft";
    const info = predictionFileInfo(payload.file, mode);
    if (!info) {
      sendJson(response, 400, { ok: false, error: "Prediction file is not allowed." });
      return;
    }
    const data = payload.data;
    const validationError = validatePredictionPayload(data);
    if (validationError) {
      sendJson(response, 400, { ok: false, error: validationError });
      return;
    }
    const now = new Date().toISOString();
    const editedBy = String(payload.editedBy || "FEA admin").trim().slice(0, 80) || "FEA admin";
    const changeSummary = String(payload.changeSummary || (mode === "publish" ? "Publish FEA Ratings edits" : "Save FEA Ratings draft")).trim().slice(0, 500);
    data.lastEdited = now;
    data.lastEditedBy = editedBy;
    if (mode === "publish") data.lastPublishedAt = now;

    await mkdir(dirname(info.absolutePath), { recursive: true });
    const previous = await readJsonFile(info.publicPath, null);
    const previousHash = previous ? jsonHash(previous) : "";
    const newHash = jsonHash(data);
    const persistence = await persistAdminJsonFile(
      info.absolutePath,
      info.relativePath,
      data,
      mode === "publish" ? `Publish FEA Ratings for ${info.file}` : `Save FEA Ratings draft for ${info.file}`
    );
    let history = null;
    let historyPersistence = null;
    if (mode === "publish") {
      await mkdir(predictionHistoryPath, { recursive: true });
      const historyFile = `${info.file.replace(/[\/\\]/g, "__").replace(/\.json$/i, "")}-${now.replace(/[:.]/g, "-")}.json`;
      history = {
        versionId: historyFile.replace(/\.json$/i, ""),
        timestamp: now,
        editedBy,
        changeSummary,
        file: info.file,
        previousHash,
        newHash,
        snapshot: data
      };
      historyPersistence = await persistAdminJsonFile(
        resolve(predictionHistoryPath, historyFile),
        `data/predictions/history/${historyFile}`,
        history,
        `Add prediction history for ${info.file}`
      );
    }
    sendJson(response, 200, {
      ok: true,
      mode,
      file: info.file,
      data,
      previousHash,
      newHash,
      history,
      persistence,
      historyPersistence,
      persistedFiles: [info.relativePath, ...(history ? [`data/predictions/history/${history.versionId}.json`] : [])]
    });
    return;
  }

  if(url.pathname==='/api/admin/results-self-test'&&request.method==='GET'){
    sendJson(response,200,await readiness(await getResultsControl(),root));return;
  }
  if (url.pathname === "/api/admin/results-probability/regenerate") {
    if (request.method !== "POST") {
      sendJson(response, 405, {ok:false, error:"Method not allowed."});
      return;
    }
    let raceId;
    try {
      ({raceId} = await readJsonBody(request));
    } catch {
      sendJson(response, 400, {ok:false, error:"Invalid regeneration request."});
      return;
    }
    if (typeof raceId !== "string" || !isValidRaceId(raceId)) {
      sendJson(response, 400, {ok:false, error:"Choose a results race first."});
      return;
    }
    const prior = liveProbability.races.get(raceId)?.config.prior;
    if (!prior) {
      sendJson(response, 404, {ok:false, error:"This race has no approved win probability model."});
      return;
    }
    if (regeneratingProbability) {
      sendJson(response, 409, {ok:false, error:"A manual regeneration is already running. Try again shortly."});
      return;
    }
    regeneratingProbability = true;
    try {
      const control = await getResultsControl();
      await control.poll();
      if (!probabilityUsesRaceTotals(prior)) await control.loadCountyResults(raceId, {watch:false});
      const result = await liveProbability.update(raceId, probabilityDetail(control, raceId, prior),
        undefined, {regenerate:true});
      if (!result?.regenerated) {
        sendJson(response, 409, {ok:false, error:result?.reason || "No estimate was generated."});
        return;
      }
      sendJson(response, 200, {ok:true, raceId, ...result});
    } catch (error) {
      console.error(`Win probability regeneration failed for ${raceId}: ${error.message}`);
      sendJson(response, 500, {ok:false, error:"Unable to calculate or save the estimate. Check server logs."});
    } finally {
      regeneratingProbability = false;
    }
    return;
  }
  if (url.pathname === "/api/admin/results-control") {
    const control = await getResultsControl();
    try {
      if (request.method === "GET") { sendJson(response, 200, { ok: true, ...control.adminSnapshot(),versionInfo:{publicVersion:resultsFeed.current?.version || "Not generated",retainedSnapshots:resultsFeed.snapshots.size,wireCacheBytes} }); return; }
      if (request.method !== "POST") { sendJson(response, 405, { ok: false, error: "Method not allowed" }); return; }
      const payload = await readJsonBody(request);
      const snapshot = await control.action(payload);
      reloadManualResultConfig();
      await refreshPersistedLiveResults(payload.raceId || "");
      const persisted = await readJsonFile(callsPath, { races: {} });
      const persistence = await persistControlToGitHub(persisted, `Election control: ${payload.action}`);
      sendJson(response, 200, { ok: true, ...snapshot, persistence });
    } catch (error) { sendJson(response, 400, { ok: false, error: error.code ? "Save failed. Your previous result state is retained. Check server storage and retry." : error.message }); }
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/admin/bootstrap") {
    const [liveResults, calls, notes, overlay] = await Promise.all([
      buildLiveResults(),
      readJsonFile(callsPath, { races: {}, raceIdGuide: {} }),
      readJsonFile(analysisNotesPath, { races: {}, raceKey: {} }),
      readJsonFile(overlayConfigPath, { tickerItems: [], producerNote: "" })
    ]);
    const latestRaces = raceListFromLiveResults(liveResults);
    const latestRaceIds = new Set(latestRaces.map((race) => String(race.id)));
    // Broadcast admin should stay focused on the current live slate. Historical
    // detail files remain available to the public pages, but are intentionally
    // not offered as call targets here so old election-night options do not
    // clutter the producer workflow.
    const allRaces = latestRaces;
    sendJson(response, 200, {
      ok: true,
      races: latestRaces,
      latestRaces,
      allRaces,
      latestRaceIds: [...latestRaceIds],
      calls,
      notes,
      overlay
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/admin/overlay") {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { ok: false, error: "Invalid overlay payload." });
      return;
    }
    const tickerItems = String(payload.tickerText || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 30)
      .map((line) => {
        const match = line.match(/^([A-Za-z0-9][A-Za-z0-9 _-]{1,18}):\s+(.+)$/);
        if (!match) return { tag: "FEA", text: line };
        return {
          tag: match[1].trim().toUpperCase(),
          text: match[2].trim()
        };
      });
    const overlay = {
      updatedAt: new Date().toISOString(),
      producerNote: String(payload.producerNote || "").trim().slice(0, 500),
      tickerItems
    };
    const persistence = await persistAdminJsonFile(
      overlayConfigPath,
      "data/overlay-config.json",
      overlay,
      "Update OBS overlay ticker"
    );
    sendJson(response, 200, {
      ok: true,
      overlay,
      persistence,
      persistedFiles: ["data/overlay-config.json"]
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/admin/calls") {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { ok: false, error: "Invalid call payload." });
      return;
    }
    const raceId = String(payload.raceId || "").trim();
    if (!isValidRaceId(raceId)) {
      sendJson(response, 400, { ok: false, error: "Choose a valid race." });
      return;
    }
    if (process.env.RESULTS_MODE !== "legacy-primary") {
      try {
        const control = await getResultsControl();
        await control.action({ action: "manual", raceId, calls: payload.calls });
        await refreshPersistedLiveResults(raceId);
        const persisted = await readJsonFile(callsPath, { races: {} });
        const persistence = await persistControlToGitHub(persisted, `Manual call for ${raceId}`);
        sendJson(response, 200, { ok: true, calls: control.calls.races[raceId]?.calls || [], persistence, persistedFiles: ["data/result-calls.json", "data/live-results.json", `data/live-results-races/${raceId}.json`] });
      } catch (error) { sendJson(response, 400, { ok: false, error: error.code ? "Save failed. Your previous result state is retained. Check server storage and retry." : error.message }); }
      return;
    }
    const calls = Array.isArray(payload.calls) ? payload.calls : [];
    const cleanedCalls = calls
      .map((call) => ({
        candidate: String(call.candidate || "").trim(),
        status: String(call.status || "projected").trim(),
        label: String(call.label || "").trim(),
        calledAt: String(call.calledAt || "").trim()
      }))
      .filter((call) => call.candidate)
      .map((call) => {
        const next = {
          candidate: call.candidate,
          status: ["winner", "projected", "advances", "advanced"].includes(call.status) ? call.status : "projected"
        };
        if (call.label) next.label = call.label;
        next.calledAt = call.calledAt || new Date().toISOString();
        return next;
      });

    const current = await readJsonFile(callsPath, { races: {}, raceIdGuide: {} });
    current.races = current.races || {};
    if (cleanedCalls.length) current.races[raceId] = { calls: cleanedCalls };
    else delete current.races[raceId];
    const persistence = await persistAdminJsonFile(
      callsPath,
      "data/result-calls.json",
      current,
      `Update live result calls for race ${raceId}`
    );
    reloadManualResultConfig();
    liveResultsCache = null;
    await refreshPersistedLiveResults(raceId);
    sendJson(response, 200, {
      ok: true,
      calls: current.races[raceId]?.calls || [],
      persistence,
      persistedFiles: [
        "data/result-calls.json",
        "data/live-results.json",
        `data/live-results-races/${raceId}.json`
      ]
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/admin/notes") {
    let payload;
    try {
      payload = await readJsonBody(request);
    } catch {
      sendJson(response, 400, { ok: false, error: "Invalid note payload." });
      return;
    }
    const raceId = String(payload.raceId || "").trim();
    const text = String(payload.text || "").trim();
    if (!isValidRaceId(raceId)) {
      sendJson(response, 400, { ok: false, error: "Choose a valid race." });
      return;
    }
    if (text.length < 3 || text.length > 8000) {
      sendJson(response, 400, { ok: false, error: "Enter an analyst note between 3 and 8000 characters." });
      return;
    }
    const parseOptionalJson = (value) => {
      const trimmed = String(value || "").trim();
      if (!trimmed) return "";
      if (!/^[\[{]/.test(trimmed)) return trimmed;
      return JSON.parse(trimmed);
    };
    let image = "";
    let embed = "";
    try {
      image = parseOptionalJson(payload.image);
      embed = parseOptionalJson(payload.embed);
    } catch {
      sendJson(response, 400, { ok: false, error: "Image/embed JSON is malformed." });
      return;
    }
    const note = {
      date: String(payload.date || new Date().toISOString()).trim(),
      author: String(payload.author || "FEA Analysis Desk").trim(),
      role: String(payload.role || "Analysis desk").trim(),
      text,
      image,
      embed
    };
    const current = await readJsonFile(analysisNotesPath, { races: {}, raceKey: {} });
    current.races = current.races || {};
    const existingNotes = Array.isArray(current.races[raceId]) ? current.races[raceId] : [];
    const hasNoteIndex = payload.noteIndex !== null && payload.noteIndex !== undefined && payload.noteIndex !== "";
    const noteIndex = hasNoteIndex ? Number(payload.noteIndex) : -1;
    if (hasNoteIndex && Number.isInteger(noteIndex) && noteIndex >= 0 && noteIndex < existingNotes.length) {
      existingNotes[noteIndex] = note;
      current.races[raceId] = existingNotes;
    } else {
      current.races[raceId] = [note, ...existingNotes];
    }
    const persistence = await persistAdminJsonFile(
      analysisNotesPath,
      "data/result-analysis-notes.json",
      current,
      `Update analyst notes for race ${raceId}`
    );
    reloadManualResultConfig();
    liveResultsCache = null;
    await refreshPersistedLiveResults(raceId);
    sendJson(response, 200, {
      ok: true,
      note,
      notes: current.races[raceId],
      persistence,
      persistedFiles: [
        "data/result-analysis-notes.json",
        "data/live-results.json",
        `data/live-results-races/${raceId}.json`
      ]
    });
    return;
  }

  sendJson(response, 404, { ok: false, error: "Admin endpoint not found." });
}

async function serveStatic(request, response) {
  const url = new URL(request.url || "/", `http://localhost:${port}`);
  let requestedPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const predictionRedirects = new Map([
    ["/senate", "/2026-results?office=senate"],
    ["/senate.html", "/2026-results?office=senate"],
    ["/house", "/2026-results?office=house"],
    ["/house.html", "/2026-results?office=house"],
    ["/governor", "/2026-results?office=governor"],
    ["/governor.html", "/2026-results?office=governor"],
    ["/predictions/2026/senate", "/predictions"],
    ["/predictions/2026/senate.html", "/predictions"],
    ["/predictions/2026/house", "/predictions"],
    ["/predictions/2026/house.html", "/predictions"],
    ["/predictions/2026/governor", "/predictions"],
    ["/predictions/2026/governor.html", "/predictions"],
    ["/president", "/predictions"],
    ["/president.html", "/predictions"],
    ["/predictions/2028/president", "/predictions"],
    ["/predictions/2028/president.html", "/predictions"],
    ["/methodology", "/predictions"],
    ["/methodology.html", "/predictions"],
    ["/predictions/methodology", "/predictions"],
    ["/predictions-methodology", "/predictions"],
    ["/predictions-methodology.html", "/predictions"]
  ]);
  if (predictionRedirects.has(url.pathname)) {
    response.writeHead(302, {
      "Location": predictionRedirects.get(url.pathname),
      "Cache-Control": "no-store"
    });
    response.end();
    return;
  }
  const decodedPath = decodeURIComponent(url.pathname);
  if (decodedPath.split(/[\\/]/).some(part => part.startsWith(".")) || /^\/(?:scripts|tests|docs|node_modules|work)(?:\/|$)/.test(decodedPath) || /\.(?:mjs|jsonl|toml)$/i.test(decodedPath)) {
    response.writeHead(404, { "Content-Type": "text/plain" }); response.end("Not found"); return;
  }
  const legacyRaceLink = (url.pathname === "/2026-results" || url.pathname === "/2026-results.html") && RACE_RESULT_ID.test(url.searchParams.get("race") || "");
  if (legacyRaceLink || url.pathname === "/result" || url.pathname === "/result.html" || url.pathname === "/race-results" || url.pathname === "/race-results.html") {
    const raceId = String(url.searchParams.get("race") || url.searchParams.get("id") || "").trim();
    const view = new URLSearchParams();
    for (const key of ["tab", "county", "lens"]) if (url.searchParams.has(key)) view.set(key, url.searchParams.get(key));
    response.writeHead(302, {
      Location: RACE_RESULT_ID.test(raceId) ? `/2026-results/${raceId}${view.size ? `?${view}` : ""}` : "/2026-results",
      "Cache-Control": "no-store"
    });
    response.end();
    return;
  }

  const racePage = url.pathname.match(/^\/2026-results\/([^/]+)\/?$/);
  if (racePage) {
    if (!RACE_RESULT_ID.test(racePage[1])) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Race not found");
      return;
    }
    requestedPath = "/race-results.html";
  }

  if (url.pathname === "/results" || url.pathname === "/results.html") {
    response.writeHead(302, {
      Location: `/2026-results${url.search || ""}`,
      "Cache-Control": "no-store"
    });
    response.end();
    return;
  }

  if (requestedPath === adminPath) {
    requestedPath = "/admin.html";
  } else if (requestedPath === "/fea-results-lab-26") {
    requestedPath = "/election-night.html";
  } else if (requestedPath === "/2026-results" || requestedPath === "/2026-results.html") {
    requestedPath = "/results.html";
  } else if (
    requestedPath === "/presidential-entry-forecast" ||
    requestedPath === "/presidential-entry-forecast/" ||
    requestedPath === "/features/presidential-entry-forecast"
  ) {
    requestedPath = "/features/presidential-entry-forecast.html";
  } else if (
    requestedPath === "/features/presidential-entry-forecast-methodology" ||
    requestedPath === "/presidential-entry-forecast/methodology"
  ) {
    requestedPath = "/features/presidential-entry-forecast-methodology.html";
  } else if (/^\/presidential-entry-forecast\/candidate\/[^/]+\/?$/.test(requestedPath)) {
    requestedPath = "/features/presidential-entry-forecast-candidate.html";
  } else if (requestedPath === "/admin.html") {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  if (requestedPath.endsWith("/")) {
    requestedPath += "index.html";
  }
  
  // If the path doesn't have an extension, try adding .html
  if (!extname(requestedPath)) {
    requestedPath += ".html";
  }
  
  const filePath = resolve(join(root, requestedPath));
  // Windows accepts case aliases and trailing dots/spaces for the same file.
  const privatePath = value => value.replace(/\\/g, '/').replace(/[. ]+(?=\/|$)/g, '').toLowerCase();
  const storageDirectory=privatePath(resultStorage(root).directory);
  const normalizedFile=privatePath(filePath);
  if(privatePath(decodedPath)==='/data/result-calls.json'||normalizedFile===privatePath(callsPath)||normalizedFile.startsWith(storageDirectory+'/')){
    response.writeHead(404,{'Content-Type':'text/plain','Cache-Control':'no-store'});response.end('Not found');return;
  }

  if (!filePath.startsWith(`${root}\\`) && !filePath.startsWith(`${root}/`)) {
    response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Forbidden");
    return;
  }

  try {
    const body = await readFile(filePath);
    const fileExt = extname(filePath).toLowerCase();
    const precompressed=filePath.endsWith(".json.gz");
    const contentType = precompressed ? "application/json; charset=utf-8" : contentTypes[fileExt] || "application/octet-stream";
    const isCacheable = cacheableExtensions.includes(fileExt);
    
    const headers = {
      "Content-Type": contentType
    };
    
    // Add cache headers for static assets
    if ((isCacheable || fileExt === ".json" || precompressed) && (new URL(request.url, "http://localhost").searchParams.has("v") || /\.[a-f0-9]{12}\.json(?:\.gz)?$/.test(filePath))) {
      headers["Cache-Control"] = "public, max-age=31536000, immutable"; // 1 year
    } else if (fileExt === ".html") {
      headers["Cache-Control"] = "public, max-age=60"; // 1 minute for HTML
    } else if (fileExt === ".json") {
      // For JSON files in /data, use a shorter cache to allow updates
      headers["Cache-Control"] = "public, max-age=60, must-revalidate";
    }
    
    headers["ETag"]='"'+createHash("sha256").update(body).digest("hex").slice(0,20)+'"';
    headers["Vary"]="Accept-Encoding";
    if(request.headers["if-none-match"]===headers["ETag"]){response.writeHead(304,headers);response.end();return;}
    let output=body;
    if(precompressed){if(/\bgzip\b/.test(request.headers["accept-encoding"] || ""))headers["Content-Encoding"]="gzip";else output=gunzipSync(body);}
    else if(compressibleTypes.some(type=>contentType.startsWith(type)) && body.length>1024){
      const accepted=request.headers["accept-encoding"] || "";
      if(/\bbr\b/.test(accepted)){output=compressBody(body,"br",headers["ETag"]);headers["Content-Encoding"]="br";}
      else if(/\bgzip\b/.test(accepted)){output=compressBody(body,"gzip",headers["ETag"]);headers["Content-Encoding"]="gzip";}
    }
    headers["Content-Length"]=output.length;
    response.writeHead(200, headers);
    response.end(output);
  } catch (error) {
    console.error(`Error serving ${requestedPath}:`, error);
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

if (process.env.RESULTS_MODE !== "legacy-primary") {
  const control = await getResultsControl();
  let publishedSignature = "";
  const publishedCalls = new Map();
  let refreshRunning = false;
  const refresh = async () => {
    if (refreshRunning) return; refreshRunning = true;
    try {
      await control.poll(); await control.tick();
      const data = control.results();
      const signature = JSON.stringify([data.groups, data.provider]);
      if (signature !== publishedSignature) {
        liveResultsCache = data; liveResultsCacheAt = Date.now();
        await writeLiveResultsSnapshot(data, { details: false });
        for (const race of data.groups.flatMap(g => g.races)) {
          const callsSignature = JSON.stringify([race.calls || [], race.detailVersion]);
          if (callsSignature !== publishedCalls.get(race.id) && (race.detailVersion || race.calls?.length || publishedCalls.has(race.id))) {
            const detail = await buildRaceResultDetailWithHistory(race.id, {persist:true});
            countyHistory.record(detail);
          }
          publishedCalls.set(race.id,callsSignature);
        }
        publishedSignature = signature;
      }
      // Runoffs stay off the national board but still need live detail files after every poll.
      for (const id of control.catalogue.map((r) => r.id).filter((id) => String(id).endsWith("-runoff"))) {
        try {
          const raw = control.visible?.runtime?.races?.[id] || control.runtime?.races?.[id];
          if (!raw) continue;
          const callsSignature = JSON.stringify([(control.visible?.calls?.races?.[id] || control.calls?.races?.[id])?.calls || [], raw._signature || ""]);
          if (callsSignature !== publishedCalls.get(id) && (raw._signature || publishedCalls.has(id))) {
            const detail = await buildRaceResultDetailWithHistory(id, {persist:true});
            countyHistory.record(detail);
          }
          publishedCalls.set(id, callsSignature);
        } catch (error) {
          console.error(`Runoff detail refresh failed for ${id}: ${error.message}`);
        }
      }
    } catch (error) { console.error(`Result refresh failed: ${error.message}`); }
    finally { refreshRunning = false; }
  };
  await refresh();
  setInterval(refresh, 1000).unref();
  if (liveProbability.races.size) {
    let probabilityRunning = false;
    const probabilityErrors = new Map();
    const detailFor = (id, prior) => probabilityDetail(control, id, prior);
    const onProbabilityError = (id, error) => {
      if (!error) probabilityErrors.delete(id);
      else if (probabilityErrors.get(id) !== error.message) {
        console.warn(`Win probability update failed for ${id}: ${error.message}`);
        probabilityErrors.set(id, error.message);
      }
    };
    const runProbabilityPass = async (mode) => {
      if (probabilityRunning) return;
      probabilityRunning = true;
      try {
        // Queue any races whose NBC votes/counties changed since the last pass.
        liveProbability.prioritize(control.drainProbabilityInputChanges());
        if (mode === "all") {
          // Prefer pending vote drops over a long full sweep that would starve them.
          if (liveProbability.priorityQueue.size) {
            await liveProbability.updateBatch(detailFor, onProbabilityError, {
              limit: 24,
              concurrency: 2,
            });
          } else {
            await liveProbability.updateAll(detailFor, onProbabilityError, {concurrency: 2});
          }
        } else {
          // Shorter cadence: vote-drop races first, then a round-robin slice.
          await liveProbability.updateBatch(detailFor, onProbabilityError, {
            limit: 16,
            concurrency: 2,
          });
        }
      } finally { probabilityRunning = false; }
    };
    // Fast pass — vote drops are prioritized inside updateBatch.
    setInterval(() => { void runProbabilityPass("batch"); }, 500).unref();
    // Full sweep of every authorized model for good measure.
    setInterval(() => { void runProbabilityPass("all"); }, 45000).unref();
    // Leave one request slot available for public race details.
    control.countyProvider.cacheLimit = Math.max(control.countyProvider.cacheLimit, control.catalogue.length);
    let hydrationRunning = false;
    setInterval(async () => {
      if (hydrationRunning) return;
      const health = control.health();
      // Keep hydrating from memory even if durable writes are failing.
      if (health.connection !== 'connected') return;
      const slots = control.countyProvider.availableRequests()-1;
      if (slots<=0) return;
      const healthy = new Set(health.lastHealthyRaceIds || []);
      const ids = liveProbability.nextCountyRaces(id => healthy.has(id) && control.countyPageFor(id), slots);
      if (!ids.length) return;
      hydrationRunning = true;
      try {
        await control.loadCountyResultsBatch(ids);
        // County vote drops should re-run that race's model on the next pass.
        liveProbability.prioritize(control.drainProbabilityInputChanges());
      }
      catch (error) { console.warn(`Win probability county refresh failed: ${error.message}`); }
      finally { hydrationRunning = false; }
    }, 1000).unref();
  }
}

let shuttingDown = false;
const server = createServer(async (request, response) => {
  try {
  const url = new URL(request.url || "/", `http://localhost:${port}`);

  if (url.pathname === "/healthz" || url.pathname === "/api/health") {
    if (shuttingDown) {
      sendJson(response, 503, { ok: false, status: "shutting-down" });
      return;
    }
    sendJson(response, 200, { ok: true });
    return;
  }
  
  if (url.pathname === "/api/contact") {
    await handleContact(request, response);
    return;
  }
  if (["/api/live-results", "/api/results-version", "/api/live-results/changes"].includes(url.pathname)) {
    await handleLiveResults(request, response, url);
    return;
  }
  if (url.pathname === "/api/pef/forecast") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    const forecast = await readPefJson(root, "forecasts/latest.json");
    if (!forecast) { sendJson(response, 404, { ok: false, error: "No PEF forecast published yet." }); return; }
    sendJson(response, 200, { ok: true, forecast });
    return;
  }
  if (url.pathname === "/api/pef/status") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, await buildPefPublicBundle(root));
    return;
  }
  if (url.pathname === "/api/pef/candidates") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    const bundle = await buildPefPublicBundle(root);
    sendJson(response, 200, { ok: true, candidates: bundle.candidates, forecastCandidates: bundle.forecast?.candidates || [] });
    return;
  }
  if (url.pathname === "/api/pef/performance") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    const performance = await readPefJson(root, "performance/latest.json", null);
    const backtest = await readPefJson(root, "performance/historical-backtest.json", null);
    const nlp = await readPefJson(root, "performance/nlp-evaluation.json", null);
    sendJson(response, 200, { ok: true, performance, historicalBacktest: backtest, nlpEvaluation: nlp });
    return;
  }
  if (url.pathname === "/api/pef/methodology") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, {
      ok: true,
      document: "/docs/pef/methodology.md",
      definitions: (await readPefJson(root, "forecasts/latest.json", {}))?.definitions || {},
      config: await readPefJson(root, "config.json", {}),
    });
    return;
  }
  if (url.pathname === "/api/pef/distribution") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    const forecast = await readPefJson(root, "forecasts/latest.json");
    if (!forecast) { sendJson(response, 404, { ok: false, error: "No PEF forecast published yet." }); return; }
    sendJson(response, 200, {
      ok: true,
      daily: forecast.daily || [],
      weekly: forecast.weekly || [],
      monthly: forecast.monthly || [],
      cumulative: forecast.cumulative || [],
      horizons: forecast.horizons || {},
      predictionIntervals: forecast.predictionIntervals || {},
    });
    return;
  }
  if (url.pathname === "/api/pef/history") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, await buildPefHistoryBundle(root, { detail: url.searchParams.get("detail") === "1" }));
    return;
  }
  if (url.pathname === "/api/pef/events") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, await buildPefEventsBundle(root));
    return;
  }
  if (url.pathname === "/api/pef/calendar") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, await buildPefCalendarBundle(root));
    return;
  }
  if (url.pathname === "/api/pef/ops") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, await buildPefOpsBundle(root));
    return;
  }
  if (url.pathname.startsWith("/api/pef/candidate/")) {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    const candidateId = decodeURIComponent(url.pathname.slice("/api/pef/candidate/".length)).replace(/\/$/, "");
    if (!candidateId) { sendJson(response, 400, { ok: false, error: "Missing candidate id" }); return; }
    sendJson(response, 200, await buildPefCandidateBundle(root, candidateId));
    return;
  }
  if (url.pathname === "/api/pef/announcements") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    const verified = await readPefJson(root, "announcements/verified.json", { announcements: [] });
    sendJson(response, 200, { ok: true, announcements: verified.announcements || [] });
    return;
  }
  if (url.pathname === "/api/pef/backfill/status") {
    if (request.method !== "GET") { sendJson(response, 405, { error: "Method not allowed" }); return; }
    sendJson(response, 200, {
      ok: true,
      backfill: await readPefJson(root, "backfill/status.json", { status: "not_started" }),
    });
    return;
  }
  if (url.pathname === "/api/live-results/race") {
    await handleLiveResultRace(request, response, url);
    return;
  }
  if (url.pathname === "/api/live-results/house-counties") {
    await handleHouseCountyTotals(request, response, url);
    return;
  }
  if (url.pathname === "/api/live-results/probability") {
    const id = url.searchParams.get("id");
    if (request.method !== "GET") sendJson(response, 405, {error: "Method not allowed"});
    else if (url.searchParams.get("coverage") === "1" && !id) {
      const control = await getResultsControl();
      sendJson(response, 200, liveProbability.coverage(control.catalogue));
    }
    else if (!isValidRaceId(id)) sendJson(response, 400, {error: "Invalid race"});
    else sendJson(response, 200, liveProbability.view(id));
    return;
  }
  if (url.pathname.startsWith("/api/admin/")) {
    await handleAdmin(request, response, url);
    return;
  }
  await serveStatic(request, response);
  } catch (error) {
    console.error(`Request failed: ${error.message}`);
    if (!response.headersSent) sendJson(response, 500, {ok:false,error:"Request failed. Please retry."});
    else response.end();
  }
});
server.listen(port, () => {
  console.log(`Federal Elections Analysis server running on port ${port}`);
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Federal Elections Analysis shutting down (${signal})`);
  server.close((error) => {
    if (error) {
      console.error(`Shutdown error: ${error.message}`);
      process.exit(1);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 25000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
