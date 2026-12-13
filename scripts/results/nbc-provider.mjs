/** NBC Firecracker schema adapter. Only explicitly verified source mappings are fetched.
 * Provider contract: fetchResults(catalogue) -> normalized race[]. Throws on invalid data.
 * A projection flag has NO authority unless its exact meaning has been verified in the source manifest.
 */
import { genericName, matchBallotCandidate } from './candidate-roster.mjs';
export function percent(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100)
    throw new Error("Invalid percentage");
  return n;
}
function timestamp(value) {
  if (!value) return null;
  if (!Number.isFinite(Date.parse(value)))
    throw new Error("Invalid provider timestamp");
  return new Date(value).toISOString();
}
function candidate(raw) {
  const name =
    raw.name?.trim() || [raw.firstName, raw.lastName].filter(Boolean).join(" ");
  const votes = Number(raw.votes ?? 0);
  if (genericName(name) || !Number.isSafeInteger(votes) || votes < 0)
    throw new Error("Invalid NBC candidate");
  const party = String(raw.party || "").toUpperCase();
  const partyCode =
    {
      DEM: "D",
      GOP: "R",
      REP: "R",
      IND: "I",
      OTH: "O", OTHER: "O", UDC: "NP",
      LIB: "L",
      GRN: "G",
      DEMOCRATIC: "D",
      REPUBLICAN: "R",
      NPA: "NP",
      NOP: "NP",
      'NO PARTY': 'NP',
    }[party] || party;
  return {
    id: String(raw.candidateId ?? raw.id ?? raw.code ?? name),
    name,
    ...(Array.isArray(raw.partyLabels)?{partyLabels:raw.partyLabels.filter(p=>typeof p==='string').slice(0,8)}:{}),
    party: partyCode,
    partyCode,
    votes,
    percent: percent(raw.percentVote),
    incumbent: raw.isIncumbent === true,
    isWinner: false,
    winner: false,
  };
}
// National Firecracker payload observed publicly on 2026-11-03. The mapData
// values carry race candidates; tableData and the US entry are party rollups.
export function nationalProjection(tooltip,source,candidates,updated) {
  if(source.projection?.verified!==true||source.projection?.contract!=='nbc-firecracker-call-status-v1')return {providerCallVerified:false,providerCall:null};
  // NBC's public production application defines P="Projected winner", W="Winner".
  // isWinner alone is insufficient: require the race's explicit call code too.
  const code=tooltip.callStatusCode;
  if(typeof code!=='string'||!['','C','E','P','W','A','Z'].includes(code)||!tooltip.candidates.every(c=>typeof c.isWinner==='boolean'))return {providerCallVerified:false,providerCall:null};
  const winners=tooltip.candidates.map((c,i)=>c.isWinner?i:-1).filter(i=>i>=0);
  if(code==='A'||code==='Z')return {providerCallVerified:false,providerCall:null};
  if(['P','W'].includes(code)){
    if(winners.length!==1)throw Error('NBC explicit projection requires exactly one winner');
    return {providerCallVerified:true,providerCall:{candidate:candidates[winners[0]].name,provider:'NBC',status:'projected',providerTimestamp:null}};
  }
  if(winners.length)throw Error('NBC winner flag conflicts with uncalled status');
  return {providerCallVerified:true,providerCall:null};
}
export function nbcRankedBallotAccounting(race,rule,totalBallots,candidates) {
  if(!rule?.ballotAccounting)return undefined;
  const authority='https://mobile.maine.gov/sos/news/maine-secretary-states-office-announces-congressional-district-2-race-will-proceed-ranked';
  // A verified jurisdiction-specific ballot definition, not permission to
  // forgive arbitrary result mismatches. Do not infer how unassigned ballots
  // will transfer or treat their difference as a candidate's votes.
  if(rule.ballotAccounting!=='maine-2026-cd2-rcv'||rule.ballotAccountingSource!==authority||
      race.id!=='house-ME-2'||race.state!=='ME'||race.type!=='house'||Number(race.district)!==2)
    throw Error('Unverified NBC ballot-accounting rule');
  const assigned=candidates.reduce((sum,c)=>sum+c.votes,0);
  if(!Number.isSafeInteger(assigned)||assigned<0||!Number.isSafeInteger(totalBallots)||totalBallots<assigned)
    throw Error('NBC ballot total is smaller than candidate votes or malformed');
  return {scheme:'ranked-choice-ballots',reportedBallots:totalBallots,candidateVotes:assigned,
    ballotsOutsideCandidateTotals:totalBallots-assigned,verificationSource:authority};
}

export function nbcReportingUnitBallotAccounting(race,totalBallots,candidates,rawCandidates) {
  if(!race.providerBallotAccounting)return undefined;
  if(race.providerBallotAccounting.scheme!=='ranked-choice-ballots')throw Error('Unknown reporting-unit ballot accounting');
  const accounting=nbcRankedBallotAccounting(race,{ballotAccounting:'maine-2026-cd2-rcv',
    ballotAccountingSource:race.providerBallotAccounting.verificationSource},totalBallots,candidates);
  if(accounting.ballotsOutsideCandidateTotals>0){
    if(!Array.isArray(rawCandidates)||rawCandidates.length!==candidates.length||rawCandidates.some((raw,i)=>{
      const share=percent(raw.percentVote);
      return share===null||Math.abs(share-100*candidates[i].votes/totalBallots)>.11;
    }))throw Error('NBC local percentages do not confirm its ballot denominator');
  }
  return accounting;
}

export function parseNbcNational(data,source,catalogue,{onInvalid}={}) {
  const codes={house:'H',senate:'S',governor:'G'},office=source.office;
  if(!codes[office]||data?.brand!=='news'||data.electionDate!=='2026-11-03'||String(data.electionSeason)!=='2026'||data.electionType!=='general'||data.office!==office||data.officeCode!==codes[office]||data.enableLivePreview===true)
    throw Error('Not the production NBC 2026 general-election national office feed');
  if(!data.mapData||typeof data.mapData!=='object'||Array.isArray(data.mapData)||!Object.keys(data.mapData).length)throw Error('NBC national mapData missing or empty');
  const updated=timestamp(data.currentTime||data.lastModified);if(!updated)throw Error('NBC national timestamp missing');
  const rows=[],ids=new Set();
  for(const mapping of source.races||[]){try{
    const local=catalogue.find(r=>r.id===mapping.feaRaceId),entry=data.mapData[mapping.providerRaceId],t=entry?.tooltip;
    if(!local||local.type!==office||ids.has(local.id))throw Error('Unknown or duplicate national race mapping');ids.add(local.id);
    const special=office==='senate'&&mapping.specialElection===true&&['FL','OH'].includes(local.state)&&entry?.href===`/politics/2026-special-elections/${local.state==='FL'?'florida':'ohio'}-senate-results`;
    // votingToday is a calendar flag. It clears after midnight ET even while
    // NBC continues reporting this exact election, so it cannot identify a race.
    if(!entry||entry.stateCode!==local.state||entry.stateCode==='US'||!t||t.officeCode!==codes[office]||!(t.electionTypeCode==='G'||special&&t.electionTypeCode==='P')||!Array.isArray(t.candidates)||!t.candidates.length)throw Error('NBC national race missing or geography/office mismatch');
    if(office==='house'){
      if(!/^\d{4}$/.test(String(mapping.providerRaceId)))throw Error('Invalid House district GEOID');
      const number=Number(String(mapping.providerRaceId).slice(-2)),atLarge=/^(AL|0)$/i.test(String(local.district));
      if(number!==(atLarge?1:Number(local.district)))throw Error('NBC national House district mismatch');
    }else if(![local.state,local.state+'~P'].includes(String(mapping.providerRaceId)))throw Error('NBC national state key mismatch');
    const additions=[],partyChanges=[];
    const candidates=t.candidates.map(raw=>{
      if(typeof raw.name!=='string'||raw.name.trim().length>180||typeof raw.party!=='string'||!raw.party.trim())throw Error('NBC candidate identity missing or malformed');
      if(!['number','string'].includes(typeof raw.votes)||raw.votes===null||raw.votes===undefined||typeof raw.votes==='boolean'||(typeof raw.votes==='string'&&!/^\d+$/.test(raw.votes)))throw Error('NBC candidate vote count missing or malformed');
      const incoming=candidate(raw);let normalized;
      try{normalized=matchBallotCandidate(incoming,local.candidates);}
      catch(error){
        // The live provider roster is authoritative for this observed national
        // schema. Do not retain obsolete local primary candidates or fabricate
        // zeros for missing names. Ambiguous aliases still require review.
        if(!error.message.startsWith('Unknown provider candidate:')&&!error.message.startsWith('Provider party mismatch:'))throw error;
        normalized=incoming;if(error.message.startsWith('Provider party mismatch:'))partyChanges.push(incoming.name);else additions.push(incoming.name);
      }
      return {...normalized,providerName:incoming.name,writeIn:normalized.writeIn||/write[ -]?ins?/i.test(incoming.name)};
    });
    if(candidates.length>50||new Set(candidates.map(c=>c.id)).size!==candidates.length||new Set(candidates.map(c=>c.name.toLocaleLowerCase())).size!==candidates.length)throw Error('Duplicate or implausible national candidates');
    const total=candidates.reduce((n,c)=>n+c.votes,0);
    const ballotAccounting=nbcRankedBallotAccounting(local,mapping,t.totalVote,candidates);
    if(!Number.isSafeInteger(total)||!Number.isSafeInteger(t.totalVote)||!ballotAccounting&&total!==t.totalVote)throw Error('NBC race total does not match candidate votes');
    if(ballotAccounting&&ballotAccounting.ballotsOutsideCandidateTotals>0){
      const given=t.candidates.map(c=>percent(c.percentVote));
      if(given.filter((value,i)=>value!==null&&candidates[i].votes>0).length<2||
          given.some((value,i)=>value!==null&&Math.abs(value-100*candidates[i].votes/t.totalVote)>.11))
        throw Error('NBC ranked-choice candidate percentages do not confirm its ballot denominator');
    }
    const missing=(local.candidates||[]).filter(c=>!candidates.some(k=>k.name===c.name)).map(c=>c.name);
    const denominator=ballotAccounting?.reportedBallots??total;
    for(const c of candidates)c.percent=denominator?c.votes/denominator*100:0;
    const page=typeof entry.href==='string'&&/^\/politics\/2026-(?:special-)?elections\/[a-z0-9-]+-results$/.test(entry.href)?'https://www.nbcnews.com'+entry.href:null;
    rows.push({...local,provider:'NBC',source:'NBC News',sourceUrl:source.url,providerPageUrl:page,providerRaceId:String(mapping.providerRaceId),providerScope:'national',providerCallVerified:false,electionDate:'2026-11-03',candidateStatus:'Live candidates and vote totals via NBC News',candidates,
      ...(ballotAccounting?{providerBallotAccounting:ballotAccounting}:{}),
      expectedVotePercent:percent(t.percentIn),estimatedVoteReporting:percent(t.percentIn),reportingPercent:null,percentReporting:null,lastUpdated:updated,updatedAt:updated,status:'uncalled',...nationalProjection(t,source,candidates,updated),counties:[],providerRosterReview:{added:additions,missing,partyChanges}});
  }catch(error){if(!onInvalid)throw error;onInvalid({race:mapping.feaRaceId,reason:error.message});}}
  if(!rows.length)throw Error('No healthy mapped NBC national races');return rows;
}

const normalizeCountyName = (value) =>
  String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

function runoffCountyFips(local, areaName) {
  const key = normalizeCountyName(areaName);
  const matches = (local.counties || []).filter(
    (county) =>
      normalizeCountyName(county.name) === key &&
      /^(?:\d{5}|\d{10})$/.test(String(county.fips || "")),
  );
  if (matches.length !== 1)
    throw new Error(`Runoff county geography missing or ambiguous: ${areaName}`);
  return String(matches[0].fips);
}

// Confirmed LA House runoff Firecracker state pages (electionTypeCode W).
export function parseNbcRunoff(data, source, catalogue, {onInvalid} = {}) {
  if (onInvalid) {
    const rows = [];
    for (const mapping of source.races || []) {
      try {
        rows.push(...parseNbcRunoff(data, {...source, races: [mapping]}, catalogue));
      } catch (error) {
        onInvalid({race: mapping.feaRaceId, reason: error.message});
      }
    }
    if (!rows.length) throw Error("No healthy mapped NBC runoff races");
    return rows;
  }
  const electionDate = String(source.electionDate || "").slice(0, 10);
  if (
    source.format !== "nbc-state-runoff-v1" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(electionDate) ||
    data?.brand !== "news" ||
    data.isRunoff !== true ||
    data.enableLivePreview === true ||
    String(data.electionSeason) !== "2026" ||
    data.electionType !== "general" ||
    String(data.electionDate || "").slice(0, 10) !== electionDate ||
    !Array.isArray(data.races) ||
    !data.races.length
  )
    throw Error("Not a confirmed NBC 2026 general-election runoff feed");
  const rows = [];
  for (const mapping of source.races || []) {
    const local = catalogue.find((r) => r.id === mapping.feaRaceId);
    if (!local || !String(local.id).endsWith("-runoff"))
      throw new Error(`Unknown FEA runoff mapping: ${mapping.feaRaceId}`);
    if (String(local.electionDate || "").slice(0, 10) !== electionDate)
      throw new Error("Catalogue runoff date mismatch");
    const raw = data.races.find(
      (r) =>
        String(r.summary?.raceId ?? r.raceId ?? r.id) ===
        String(mapping.providerRaceId),
    );
    if (
      !raw?.summary ||
      !Array.isArray(raw.summary.candidates) ||
      !raw.summary.candidates.length
    )
      throw new Error(`NBC mapped runoff missing: ${mapping.feaRaceId}`);
    const summary = raw.summary;
    if (
      String(raw.electionDate || "").slice(0, 10) !== electionDate ||
      summary.electionTypeCode !== "W" ||
      data.stateAbbr !== local.state
    )
      throw new Error("NBC runoff identity mismatch");
    const office = String(summary.officeName || "").toLowerCase();
    if (
      !(local.type === "house"
        ? office.includes("house")
        : office.includes(local.type))
    )
      throw new Error("NBC office mismatch or missing office");
    if (local.type === "house") {
      const district = (value) =>
        /^(AL|0|AT.LARGE)$/i.test(String(value)) ? "AL" : String(Number(value));
      if (district(summary.district) !== district(local.district))
        throw new Error("NBC district mismatch");
    }
    const normalizeCandidate = (rawCandidate) =>
      matchBallotCandidate(candidate(rawCandidate), local.candidates);
    const candidates = summary.candidates.map(normalizeCandidate);
    if (
      new Set(candidates.map((c) => c.id)).size !== candidates.length ||
      new Set(candidates.map((c) => c.name)).size !== candidates.length
    )
      throw new Error("Duplicate NBC candidates");
    if (
      local.rosterReviewed &&
      local.candidates.some((c) => !candidates.some((k) => k.name === c.name))
    )
      throw Error(
        "Provider roster incomplete; reviewed candidates missing: " +
          local.candidates
            .filter((c) => !candidates.some((k) => k.name === c.name))
            .map((c) => c.name)
            .join(", "),
      );
    const total = candidates.reduce((n, c) => n + c.votes, 0);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(summary.votes) || total !== summary.votes)
      throw Error("NBC runoff total does not match candidate votes");
    for (const c of candidates)
      if (c.percent === null) c.percent = total ? (c.votes / total) * 100 : 0;
    const updatedAt = timestamp(
      raw.lastUpdated || data.lastUpdated || data.updatedAt || data.currentTime,
    );
    const page =
      typeof data.clientUrl === "string" &&
      /^https:\/\/www\.nbcnews\.com\/politics\/2026-elections\/[a-z0-9-]+-runoff-results$/.test(
        data.clientUrl,
      )
        ? data.clientUrl
        : null;
    const counties = (raw.areas || []).map((a) => {
      const fips = runoffCountyFips(local, a.name);
      const countyCandidates = (a.candidates || []).map(normalizeCandidate);
      const countyTotal = countyCandidates.reduce((n, c) => n + c.votes, 0);
      if (
        !Number.isSafeInteger(countyTotal) ||
        (Number.isSafeInteger(a.votes) && countyTotal !== a.votes)
      )
        throw Error(`NBC runoff county total mismatch: ${a.name}`);
      for (const c of countyCandidates)
        if (c.percent === null)
          c.percent = countyTotal ? (c.votes / countyTotal) * 100 : 0;
      return {
        name: String(a.name || ""),
        type: a.areaType || "County",
        fips,
        estimatedVoteReporting: percent(a.percentIn),
        percentReporting: percent(a.precinctsReportingPercent),
        candidates: countyCandidates,
        lastUpdated: updatedAt,
        source: "NBC News",
      };
    });
    if (new Set(counties.map((c) => c.fips)).size !== counties.length)
      throw Error("Duplicate NBC runoff county geography");
    // Same P/W Decision Desk contract as national Firecracker: race code plus
    // exactly one candidate isWinner. Public pages still publish as FEA projects.
    const projection = nationalProjection(
      {
        callStatusCode: summary.callStatusCode,
        candidates: summary.candidates.map((c) => ({
          isWinner: c.isWinner === true,
        })),
      },
      source,
      candidates,
    );
    rows.push({
      ...local,
      provider: "NBC",
      source: "NBC News",
      sourceUrl: source.url,
      providerPageUrl: page,
      providerRaceId: String(mapping.providerRaceId),
      providerScope: "state-runoff",
      electionDate,
      electionScope: "General runoff",
      candidateStatus:
        local.candidateStatus || "Runoff candidates via NBC News runoff page",
      candidates,
      expectedVotePercent: percent(summary.percentIn),
      estimatedVoteReporting: percent(summary.percentIn),
      reportingPercent: percent(summary.precinctsReportingPercent),
      percentReporting: percent(summary.precinctsReportingPercent),
      lastUpdated: updatedAt,
      updatedAt,
      status: "uncalled",
      ...projection,
      counties,
    });
  }
  if (!rows.length) throw new Error("No explicit NBC runoff mappings configured");
  return rows;
}

export function parseNbcResults(data, source, catalogue, {onInvalid}={}) {
  if(source.format==='nbc-national-v2')return parseNbcNational(data,source,catalogue,{onInvalid});
  if(source.format==='nbc-state-runoff-v1')return parseNbcRunoff(data,source,catalogue,{onInvalid});
  if (!data || !Array.isArray(data.races) || !data.races.length)
    throw new Error("NBC races array missing or empty");
  if(onInvalid){
    const rows=[];
    for(const mapping of source.races||[]){
      try{rows.push(...parseNbcResults(data,{...source,races:[mapping]},catalogue));}
      catch(error){onInvalid({race:mapping.feaRaceId,reason:error.message});}
    }
    if(!rows.length)throw Error('No healthy mapped NBC races');
    return rows;
  }
  const rows = [];
  for (const mapping of source.races || []) {
    const local = catalogue.find((r) => r.id === mapping.feaRaceId);
    if (!local) throw new Error(`Unknown FEA mapping: ${mapping.feaRaceId}`);
    const raw = data.races.find(
      (r) =>
        String(r.summary?.raceId ?? r.raceId ?? r.id) ===
        String(mapping.providerRaceId),
    );
    if (
      !raw?.summary ||
      !Array.isArray(raw.summary.candidates) ||
      !raw.summary.candidates.length
    )
      throw new Error(`NBC mapped race missing: ${mapping.feaRaceId}`);
    const summary = raw.summary;
    if (
      String(raw.electionDate || data.electionDate || "").slice(0, 10) !==
      "2026-11-03"
    )
      throw new Error("NBC feed is not the 2026 general election");
    if (data.stateAbbr !== local.state)
      throw new Error("NBC state mismatch or missing state");
    const office = String(summary.officeName || "").toLowerCase();
    if (
      !(local.type === "house"
        ? office.includes("house")
        : office.includes(local.type))
    )
      throw new Error("NBC office mismatch or missing office");
    if (local.type === "house") {
      const district = (value) =>
        /^(AL|0|AT.LARGE)$/i.test(String(value)) ? "AL" : String(Number(value));
      if (district(summary.district) !== district(local.district))
        throw new Error("NBC district mismatch");
    }
    const normalizeCandidate=raw=>matchBallotCandidate(candidate(raw),local.candidates);
    const candidates = summary.candidates.map(normalizeCandidate);
    if (
      new Set(candidates.map((c) => c.id)).size !== candidates.length ||
      new Set(candidates.map((c) => c.name)).size !== candidates.length
    )
      throw new Error("Duplicate NBC candidates");
    if(local.rosterReviewed && local.candidates.some(c=>!candidates.some(k=>k.name===c.name)))
      throw Error('Provider roster incomplete; reviewed candidates missing: '+local.candidates.filter(c=>!candidates.some(k=>k.name===c.name)).map(c=>c.name).join(', '));
    const total = candidates.reduce((n, c) => n + c.votes, 0);
    for (const c of candidates)
      if (c.percent === null) c.percent = total ? (c.votes / total) * 100 : 0;
    // isWinner in an AP object is not automatically an NBC Decision Desk projection.
    const field =
      source.projection?.verified === true
        ? source.projection.candidateFlag
        : null;
    if (field && !["isWinner", "winner"].includes(field))
      throw new Error("Unsupported projection field");
    if(field&&!summary.candidates.every(c=>typeof c[field]==='boolean'))
      throw Error('Verified projection state missing; absent flags cannot retract a public call');
    const winners = field
      ? summary.candidates.filter((c) => c[field] === true)
      : [];
    if (winners.length > 1)
      throw new Error("Ambiguous single-winner projection");
    const updatedAt = timestamp(
      raw.lastUpdated || data.lastUpdated || data.updatedAt || data.currentTime,
    );
    rows.push({
      ...local,
      provider: "NBC",
      source: "NBC News",
      sourceUrl: source.url,
      providerRaceId: String(mapping.providerRaceId),
      electionDate: "2026-11-03",
      candidateStatus: "Candidate roster via NBC.",
      candidates,
      expectedVotePercent: percent(summary.percentIn),
      estimatedVoteReporting: percent(summary.percentIn),
      reportingPercent: percent(summary.precinctsReportingPercent),
      percentReporting: percent(summary.precinctsReportingPercent),
      lastUpdated: updatedAt,
      updatedAt,
      status: "uncalled",
      providerCall: winners.length
        ? {
            provider: "NBC",
            raceId: local.id,
            providerRaceId: String(mapping.providerRaceId),
            candidate: normalizeCandidate(winners[0]).name,
            status: "projected",
            providerTimestamp: timestamp(summary.callTimestamp),
          }
        : null,
      counties: (raw.areas || []).map((a) => ({
        name: String(a.name || ""),
        type: a.areaType || "County",
        fips: /^(?:\d{5}|\d{10})$/.test(String(a.fips || a.geoid || "")) ? String(a.fips || a.geoid) : "",
        estimatedVoteReporting: percent(a.percentIn),
        percentReporting: percent(a.precinctsReportingPercent),
        candidates: (a.candidates || []).map(normalizeCandidate),
      })),
    });
  }
  if (!rows.length) throw new Error("No explicit NBC race mappings configured");
  return rows;
}
export class NbcProvider {
  constructor({ sources = [], fetchImpl = fetch, timeoutMs = 12000 } = {}) {
    Object.assign(this, { sources, fetchImpl, timeoutMs });
    this.httpCache = new Map();
    this.httpCacheBytes = 0;
  }
  async fetchResults(catalogue) {
    this.quarantined=[];
    if (!this.sources.length)
      throw new Error(
        "No verified NBC 2026 general-election source configured",
      );
    const rows = [];
    const mappings=this.sources.flatMap(source=>source.races||[]).map(m=>m.feaRaceId);
    if(new Set(mappings).size!==mappings.length)throw Error('Duplicate source mappings');
    // Validate the complete manifest before issuing any request.
    for (const source of this.sources) {
      const url = new URL(source.url);
      let observedApplication=false;
      try{const page=new URL(source.discovery?.pageUrl);observedApplication=source.discovery?.method==='NBC_2026_GENERAL_APP_AND_SCHEMA_V1'&&page.protocol==='https:'&&['www.nbcnews.com','nbcnews.com'].includes(page.hostname)&&!page.username&&!page.password&&!page.port&&/^[a-f0-9]{64}$/.test(source.discovery.mappingFingerprint||'')&&Number.isFinite(Date.parse(source.discovery.verifiedAt));}catch{}
      if (
        source.status !== "CONFIRMED" ||
        source.election !== "2026-general" ||
        url.protocol !== "https:" ||
        url.hostname !== "www.nbcnews.com" ||
        url.port || url.username || url.password ||
        !url.pathname.startsWith("/firecracker/")&&!observedApplication
      )
        throw new Error(
          "Source must be a verified public NBC general-election feed",
        );
    }
    const readSource=async source=>{
      const url=new URL(source.url);
      const cached = this.httpCache.get(url.href);
      try {
      const response = await this.fetchImpl(url, {
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
        headers: { Accept: "application/json",
          'User-Agent':'FEA-Election-Results/1.0 (+https://github.com/marylandpredictions/federalelections)',
          ...(cached?.etag ? {"If-None-Match":cached.etag} : {}),
          ...(cached?.modified ? {"If-Modified-Since":cached.modified} : {}) },
      });
      if (!response.ok && response.status !== 304)
        throw new Error(`NBC connection failed: HTTP ${response.status}`);
      if(response.status === 304 && !cached) throw new Error("NBC 304 without a validated cached response");
      const body = response.status === 304 ? cached.body : await response.text();
      if (body.length > 20000000) throw new Error("NBC payload exceeds limit");
      if(source.format==='nbc-national-v2'&&url.pathname!==`/firecracker/api/v2/national-results/2026-elections/${source.office}-results`)throw Error('National office endpoint mismatch');
      if(source.format==='nbc-state-runoff-v1'){
        if(source.electionDate!=='2026-12-12'||!/^\/firecracker\/api\/v2\/state-results\/2026-elections\/[a-z0-9-]+-runoff-results$/.test(url.pathname))
          throw Error('Runoff state endpoint mismatch');
      }
      rows.push(...parseNbcResults(JSON.parse(body), source, catalogue,{onInvalid:issue=>this.quarantined.push(issue)}));
      if(response.status !== 304 && Buffer.byteLength(body)<=16*1024*1024) {
        if(cached)this.httpCacheBytes-=Buffer.byteLength(cached.body);
        this.httpCache.delete(url.href);
        this.httpCache.set(url.href, {body,etag:response.headers?.get("etag"),modified:response.headers?.get("last-modified")});
        this.httpCacheBytes+=Buffer.byteLength(body);
        while(this.httpCacheBytes>32*1024*1024 || this.httpCache.size>128){const oldest=this.httpCache.keys().next().value;this.httpCacheBytes-=Buffer.byteLength(this.httpCache.get(oldest).body);this.httpCache.delete(oldest);}
      }
      } catch(error) {
        // A failing state endpoint must not stall healthy states or clear their votes.
        for(const mapping of source.races || [])if(!this.quarantined.some(i=>i.race===mapping.feaRaceId))this.quarantined.push({race:mapping.feaRaceId,reason:error.message});
      }
    };
    // A few slow states should not serially delay the entire national poll.
    let cursor=0;
    await Promise.all(Array.from({length:Math.min(8,this.sources.length)},async()=>{
      while(cursor<this.sources.length)await readSource(this.sources[cursor++]);
    }));
    this.quarantined.sort((a,b)=>String(a.race).localeCompare(String(b.race)));
    if(!rows.length)throw Error(this.quarantined[0]?.reason || 'No healthy mapped NBC races');
    if (new Set(rows.map((r) => r.id)).size !== rows.length)
      throw new Error("Duplicate source mappings");
    const order=new Map(catalogue.map((r,i)=>[r.id,i]));
    return rows.sort((a,b)=>order.get(a.id)-order.get(b.id));
  }
}
