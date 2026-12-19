/* Chicago 2027 mayoral election results page.
   Follows the 2026 race-results code path: same header status, results card,
   local-unit table, comparison matrix, analysis tabs and status rail. Results stay
   blank until data exists (missing values never render as zero). */
(function (root) {
  const PALETTE = [
    "#4f8cff", "#ff6b6b", "#f4a629", "#49a078", "#8b5cf6", "#25d6d6", "#d97a18", "#e05a9b",
    "#9bc53d", "#3bb0e8", "#c77dff", "#f28482", "#2ec4b6", "#ff9f1c", "#6a8dff", "#e56b6f",
    "#70c1b3", "#b8b8ff", "#d4a373", "#8ac926", "#ff7aa2", "#5e60ce", "#f9c74f", "#43aa8b",
    "#f8961e", "#9d4edd", "#4cc9f0", "#e76f51", "#a7c957", "#cdb4db", "#00b4d8", "#ffb4a2",
  ];
  const NEUTRAL_WARD = "#2f4263";
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function wardName(number) {
    const n = Number(number);
    if (!Number.isFinite(n)) return "";
    return `Ward ${n}`;
  }
  function candidateInitials(name) {
    const parts = String(name || "").replace(/["()]/g, " ").split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    return parts.slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  }
  function lastName(name) {
    return String(name || "").replace(/\s+(jr\.?|sr\.?|ii|iii|iv)$/i, "").trim().split(/\s+/).at(-1) || name;
  }
  function formatDate(iso) {
    const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return "—";
    return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
  }
  function formatEasternTime(iso) {
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) return "";
    return date.toLocaleString("en-US", {
      timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    }) + " ET";
  }
  function formatClock(now = new Date()) {
    return now.toLocaleString("en-US", {
      timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
    }) + " ET";
  }
  // Missing values must stay missing: null/undefined/NaN render as a dash, never zero.
  function formatVotes(value) {
    if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "—";
    return Number(value).toLocaleString("en-US");
  }
  function formatPercent(value, digits = 1) {
    if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value))) return "—";
    return `${Number(value).toFixed(digits)}%`;
  }
  function formatNumberPlain(value) {
    return Number.isFinite(Number(value)) ? Number(value).toLocaleString("en-US") : "—";
  }
  function validNumber(value) {
    return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  }
  function leaderOf(candidates) {
    const rows = (candidates || []).filter((candidate) => !candidate.writeIn && validNumber(candidate.votes));
    if (!rows.length) return null;
    return [...rows].sort((a, b) => Number(b.votes) - Number(a.votes))[0];
  }
  function marginPoints(candidates) {
    const rows = (candidates || []).filter((candidate) => !candidate.writeIn && validNumber(candidate.votes)).sort((a, b) => Number(b.votes) - Number(a.votes));
    if (rows.length < 2) return null;
    const p1 = Number(rows[0].percent);
    const p2 = Number(rows[1].percent);
    if (validNumber(rows[0].percent) && validNumber(rows[1].percent)) return Math.abs(p1 - p2);
    const total = rows.reduce((sum, candidate) => sum + Number(candidate.votes || 0), 0);
    return total > 0 ? (Math.abs(Number(rows[0].votes) - Number(rows[1].votes)) / total) * 100 : null;
  }
  function runoffQualifiers(results) {
    const cw = results?.citywide || {};
    if (Array.isArray(cw.runoffQualifiers) && cw.runoffQualifiers.length) return cw.runoffQualifiers;
    if (cw.runoffRequired === false) return [];
    const rows = (cw.candidates || []).filter((candidate) => !candidate.writeIn && validNumber(candidate.votes) && Number(candidate.votes) > 0).sort((a, b) => Number(b.votes) - Number(a.votes));
    if (rows.length < 2) return [];
    const total = rows.reduce((sum, candidate) => sum + Number(candidate.votes), 0);
    const topShare = total > 0 ? (Number(rows[0].votes) / total) * 100 : 0;
    if (topShare > 50) return [];
    return rows.slice(0, 2).map((candidate) => candidate.name);
  }
  function candidateKey(name) {
    const clean = String(name ?? "").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();
    return clean === "Lori E. Lightfoot" ? "Lori Lightfoot" : clean;
  }
  function candidateColorMap(results, fallbackNames = [], extraNames = []) {
    const names = [];
    const add = (raw) => {
      const key = candidateKey(raw);
      if (!key || /^write[- ]?ins$/i.test(key) || names.includes(key)) return;
      names.push(key);
    };
    for (const candidate of results?.citywide?.candidates || []) add(candidate.name);
    for (const candidate of results?.candidates || []) add(candidate.name);
    for (const name of fallbackNames) add(name);
    for (const name of extraNames) add(name);
    const map = new Map();
    names.forEach((name, index) => map.set(name, PALETTE[index % PALETTE.length]));
    return map;
  }
  function colorFor(name, colors) {
    return colors?.get(candidateKey(name)) || NEUTRAL_WARD;
  }
  function historyCandidateNames(data) {
    const names = [];
    for (const election of data?.history?.elections || []) {
      for (const round of [election.firstRound, election.runoff]) {
        for (const row of round?.results || []) if (row?.name) names.push(row.name);
      }
    }
    return names;
  }
  function resultsSource(results) {
    const raw = results?.providerPageUrl || results?.freshness?.sourceUrl || results?.sourceUrl || "";
    const url = /^https:\/\//i.test(String(raw)) ? String(raw) : null;
    const name = results?.freshness?.source || results?.source || results?.provider || "";
    if (!name && !url) return null;
    return { name: name || "Results source", url };
  }
  function wardLeader(ward) {
    if (!ward) return null;
    if (ward.leader) return ward.leader;
    const leader = leaderOf(ward.candidates);
    return leader ? leader.name : null;
  }
  function wardColor(ward, colors) {
    const leader = wardLeader(ward);
    if (!leader) return null;
    return colors?.get(leader) || null;
  }
  function derivePhase(results) {
    if (!results) return "scheduled";
    if (results.certified) return "certified";
    const cw = results.citywide || {};
    const total = cw.totalVotes ?? cw.votesCounted;
    const reporting = results.reporting?.progressPercent;
    const hasCall = Boolean(cw.call?.candidate || cw.winner);
    const hasVotes = validNumber(total) && Number(total) > 0;
    if (!hasVotes) return results.phase === "live" ? "live" : "scheduled";
    if (results.phase === "completed" || results.phase === "certified") return results.phase === "certified" ? "certified" : "completed";
    if (hasCall && validNumber(reporting) && Number(reporting) >= 100) return "completed";
    return "live";
  }
  function describePhase(phase, results) {
    if (phase === "certified") return { label: "Certified results", note: results?.certification?.certifiedAt ? `Certified ${formatDate(results.certification.certifiedAt)}${results.certification.authority ? ` by ${results.certification.authority}` : ""}.` : "Results are certified." };
    if (phase === "completed") return { label: "Results complete — pending certification", note: "Reporting is complete. Results remain uncertified until the election authority certifies them." };
    if (phase === "live") return { label: "Live results", note: "Votes are reporting. Totals update as new batches are counted." };
    return { label: "Pre-election — results not yet available", note: "Results have not been published. Missing results stay blank and are never shown as zero." };
  }
  function filterCandidates(candidates, status, query) {
    const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (candidates || []).filter((candidate) => {
      if (status && status !== "all" && candidate.status !== status) return false;
      if (!tokens.length) return true;
      const haystack = [candidate.name, candidate.background].join(" ").toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }

  const api = { formatVotes, formatPercent, leaderOf, marginPoints, runoffQualifiers, candidateColorMap, candidateKey, colorFor, resultsSource, historyCandidateNames, wardColor, wardLeader, derivePhase, describePhase, filterCandidates, candidateInitials, wardName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.FEAChicago = api;
  if (typeof document === "undefined") return;

  const state = {
    data: null,
    results: null,
    wardsGeo: null,
    areaCountiesGeo: null,
    colors: new Map(),
    wardResults: new Map(),
    selectedWard: null,
    wardQuery: "",
    wardSort: { key: "votes", dir: -1 },
    wardPage: 0,
    historyYear: null,
    activeTab: "trends",
    pastOpen: false,
    candidatesExpanded: false,
    mapLens: "results",
    map: null,
    mapWidth: 0,
    mapHeight: 0,
    mapResizeObserver: null,
    clockTimer: null,
  };
  const COLLAPSED_CANDIDATES = 5;

  function candidateRecord(candidate) {
    if (candidate && typeof candidate === "object") return candidate;
    const key = candidateKey(candidate);
    return (state.data?.candidates || []).find((row) => candidateKey(row.name) === key) || { name: candidate };
  }
  function candidateAvatarHtml(candidate, extraClass = "") {
    const record = candidateRecord(candidate);
    const name = record?.name || candidate || "";
    const color = colorFor(name, state.colors);
    const ink = root.FEADeskTheme?.foreground?.(color) || "#ffffff";
    const photo = record?.photo ? String(record.photo) : "";
    const fallback = `<span class="candidate-avatar-fallback">${esc(candidateInitials(name))}</span>`;
    return `<span class="candidate-avatar${extraClass ? ` ${extraClass}` : ""}" style="--candidate-color:${esc(color)};--candidate-ink:${esc(ink)}" aria-hidden="true">${fallback}${photo ? `<img src="${esc(photo)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}</span>`;
  }
  function nonpartisanTag() {
    return `<span class="candidate-party-tag" data-party-tag="NP" title="Nonpartisan">NP</span>`;
  }

  function liveCandidates() {
    const cw = state.results?.citywide || {};
    return cw.candidates?.length ? cw.candidates : (state.results?.candidates?.length ? state.results.candidates : null);
  }
  function orderedCandidates(candidates, live = false) {
    const rows = [...(candidates || [])];
    if (!live) return rows;
    return rows.sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0) || (Number(b.percent) || 0) - (Number(a.percent) || 0));
  }
  function hasResults(phase) {
    return phase !== "scheduled";
  }
  function renderStatus() {
    const node = document.getElementById("race-page-status");
    if (!node || !state.data) return;
    const phase = derivePhase(state.results);
    const desc = describePhase(phase, state.results);
    const cw = state.results?.citywide || {};
    const call = cw.call || state.results?.call || null;
    const callName = call?.candidate || cw.winner || null;
    const total = cw.totalVotes ?? cw.votesCounted;
    const reporting = state.results?.reporting?.progressPercent ?? state.results?.expectedVotePercent ?? state.results?.estimatedVoteReporting;
    const naming = hasResults(phase) ? liveCandidates() || [] : state.data.candidates || [];
    const leader = leaderOf(naming);
    const hasVotes = hasResults(phase) && validNumber(total) && Number(total) > 0;
    const statusState = callName ? "called" : hasVotes ? "counting" : "awaiting";
    const label = callName
      ? `FEA projects ${esc(callName)}`
      : hasVotes
        ? `Counting${leader ? ` · ${esc(leader.name)} leads` : ""}`
        : "Awaiting results";
    const liveFresh = phase === "live" ? " is-fresh" : "";
    const now = new Date();
    node.dataset.state = statusState;
    node.innerHTML = `<span class="race-live-cluster"><span class="race-live-badge${liveFresh}" title="Results update automatically"><i class="race-live-dot" aria-hidden="true"></i>Live</span><span class="race-live-clock" title="Page clock · still checking for new batches"><span class="race-live-clock-label">Checking</span><time id="race-page-now" datetime="${esc(now.toISOString())}">${esc(formatClock(now))}</time></span></span><span class="race-status-pill">${callName ? "✓ " : ""}${label}</span>${hasVotes && validNumber(reporting) ? `<span class="race-status-reporting"><b>${formatPercent(reporting)}</b> expected vote in<i style="--reporting:${Math.max(0, Math.min(100, Number(reporting)))}%"></i></span>` : ""}`;
    renderProviderNotice(phase, desc);
    clearInterval(state.clockTimer);
    state.clockTimer = setInterval(() => {
      const time = document.getElementById("race-page-now");
      if (!time) { clearInterval(state.clockTimer); return; }
      const current = new Date();
      time.dateTime = current.toISOString();
      time.textContent = formatClock(current);
    }, 1000);
  }

  function renderProviderNotice(phase, desc) {
    const notice = document.getElementById("results-provider-status");
    if (!notice) return;
    const source = resultsSource(state.results);
    const delayed = `Results may be delayed. ${phase === "scheduled" ? "Awaiting results." : desc.note}`;
    const sourceText = source?.url
      ? ` Source: <a href="${esc(source.url)}" target="_blank" rel="noopener">${esc(source.name)}</a>`
      : source?.name ? ` Source: ${esc(source.name)}` : "";
    notice.innerHTML = `${esc(delayed)}${sourceText}`;
  }

  function candidateTableHtml(candidates, live = false, totalVotes = null, showCall = true) {
    const ordered = orderedCandidates(candidates, live);
    const total = validNumber(totalVotes) && Number(totalVotes) > 0 ? Number(totalVotes) : 0;
    const call = showCall ? state.results?.citywide?.call || state.results?.call || null : null;
    const callName = call?.candidate || (showCall ? state.results?.citywide?.winner : null) || null;
    const max = Math.max(0, ...ordered.map((c) => Number(c.votes) || 0));
    const tied = ordered.filter((c) => (Number(c.votes) || 0) === max).length > 1;
    const overflow = ordered.length > COLLAPSED_CANDIDATES;
    const rows = ordered.map((candidate, index) => {
      const color = colorFor(candidate.name, state.colors);
      const ink = root.FEADeskTheme?.foreground?.(color) || "#ffffff";
      const candidateVotes = live && validNumber(candidate.votes) ? Number(candidate.votes) : null;
      const percent = live && validNumber(candidate.percent)
        ? Number(candidate.percent)
        : total > 0 && candidateVotes !== null ? candidateVotes / total * 100 : null;
      const isCalled = callName === candidate.name;
      const isLeader = live && !callName && total > 0 && candidateVotes !== null && candidateVotes === max;
      const track = total > 0 && candidateVotes !== null
        ? `<span class="desk-candidate-track" aria-hidden="true"><i data-bar-id="${esc(candidate.id || candidate.name)}" style="width:${Math.max(0, Math.min(100, percent || 0))}%;background:${esc(color)}"></i></span>`
        : "";
      const hidden = overflow && !state.candidatesExpanded && index >= COLLAPSED_CANDIDATES ? " hidden" : "";
      return `<tr class="${isCalled ? "is-projected" : ""}"${hidden} style="--candidate-color:${esc(color)};--candidate-ink:${esc(ink)}">
      <td>
        <span class="selected-party-rail" style="background:${esc(color)}"></span>
        <strong class="candidate-name-row">${candidateAvatarHtml(candidate)}<span class="candidate-name-text">${esc(candidate.name)} ${nonpartisanTag()}</span>${isLeader ? `<span class="desk-leader-tag">${tied ? "Tied" : "Leading"}</span>` : ""}${isCalled ? '<span class="winner-check" aria-label="Projected winner">✓</span>' : ""}</strong>
        <small>Nonpartisan</small>
        ${track}
      </td>
      <td data-number="${esc(candidate.name)}-votes">${live ? formatVotes(candidateVotes) : "—"}</td>
      <td data-number="${esc(candidate.name)}-share">${live ? formatPercent(percent, 1) : "—"}</td>
    </tr>`;
    }).join("");
    const toggle = overflow
      ? `<button type="button" class="candidate-list-toggle" data-candidate-toggle aria-expanded="${state.candidatesExpanded}">${state.candidatesExpanded ? "Show fewer candidates" : `Show all ${ordered.length} candidates`}<span aria-hidden="true">${state.candidatesExpanded ? " ▴" : " ▾"}</span></button>`
      : "";
    return `<table class="selected-race-table">
          <thead><tr><th>Candidate</th><th>Votes</th><th>Vote %</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>${toggle}`;
  }

  function resultsMarkup(data, results, phase) {
    const cw = results?.citywide || {};
    const reportingData = results?.reporting || {};
    const call = cw.call || results?.call || null;
    const callName = call?.candidate || cw.winner || null;
    const totalVotes = cw.totalVotes ?? cw.votesCounted ?? results?.totalVotes ?? null;
    const hasVotes = hasResults(phase) && validNumber(totalVotes) && Number(totalVotes) > 0;
    const candidates = hasVotes && liveCandidates()?.length ? liveCandidates() : (data.candidates || []);
    const callCandidate = callName ? candidates.find((c) => c.name === callName) : null;
    const expected = validNumber(results?.expectedVotePercent) ? Number(results.expectedVotePercent)
      : validNumber(reportingData.progressPercent) ? Number(reportingData.progressPercent)
        : validNumber(results?.estimatedVoteReporting) ? Number(results.estimatedVoteReporting) : null;
    const precincts = validNumber(results?.reportingPercent) ? Number(results.reportingPercent)
      : validNumber(results?.percentReporting) ? Number(results.percentReporting) : null;
    const sorted = candidates.filter((c) => validNumber(c.votes)).sort((a, b) => Number(b.votes) - Number(a.votes));
    const leadMargin = hasVotes && validNumber(totalVotes) && sorted.length > 1
      ? `${((Number(sorted[0].votes) - Number(sorted[1].votes)) / Number(totalVotes) * 100).toFixed(1)} pts` : null;
    const remaining = hasVotes && expected != null && expected > 0 && expected < 100
      ? Math.round(Number(totalVotes) * (100 - expected) / expected) : null;
    const banner = callName
      ? `<div class="projection-banner" style="--party-accent:${colorFor(callCandidate?.name, state.colors)}"><small>FEA PROJECTS</small><strong>${esc(callName)}</strong><span>Nonpartisan · ${esc(data.election.name)}</span>${call?.calledAt || results?.statusLabel ? `<time>Called ${esc(formatEasternTime(call?.calledAt) || results?.statusLabel || "")}</time>` : ""}</div>`
      : "";
    const statusLabel = callName ? "FEA PROJECTS" : hasVotes ? "Counting" : "Awaiting results";
    const status = `<div class="desk-result-status${!hasVotes && !callName ? " is-awaiting" : ""}" style="--status-ink:#101828"><span>${statusLabel}</span>${hasVotes && expected != null ? `<strong>${formatPercent(expected)}<small> expected vote in</small></strong>` : ""}</div>`;
    const table = candidateTableHtml(candidates, hasVotes, totalVotes);
    const primaryRows = [
      ["Expected vote in", expected != null ? formatPercent(expected) : "—"],
      ["Precincts reporting", precincts != null ? formatPercent(precincts) : "—"],
      ["Lead margin", leadMargin || "—"],
      ["Est. votes remaining", remaining !== null ? `≈ ${formatVotes(remaining)}` : "—"],
    ];
    const facts = `<dl class="race-facts">${primaryRows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd data-number="${esc(label)}">${esc(value)}</dd></div>`).join("")}</dl>`;
    const stamp = results?.freshness?.lastUpdated || results?.lastUpdated || results?.updatedAt || null;
    const lastUpdated = stamp
      ? `<div class="race-last-updated" data-updated-at="${esc(stamp)}"><span class="race-last-updated-label">Last Updated</span><span class="race-last-updated-pill"><i class="race-live-dot" aria-hidden="true"></i><time datetime="${esc(stamp)}">${esc(formatEasternTime(stamp))}</time></span></div>`
      : `<div class="race-last-updated is-awaiting"><span class="race-last-updated-label">Last Updated</span><span class="race-last-updated-pill"><i class="race-live-dot" aria-hidden="true"></i><span>Awaiting results</span></span></div>`;
    const advancedRows = [
      ["Votes counted", hasVotes ? formatVotes(totalVotes) : "—"],
      ["Raw margin", hasVotes && sorted.length > 1 ? `${formatVotes(Number(sorted[0].votes) - Number(sorted[1].votes))} votes` : "—"],
      ["Latest update", stamp ? formatEasternTime(stamp) : "—"],
      ["Lead margin change", "—"],
    ];
    const advanced = `<details class="desk-advanced"><summary>More metrics</summary><dl class="race-facts">${advancedRows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl></details>`;
    return `${banner}${status}${table}${facts}${lastUpdated}${advanced}`;
  }

  function wardDetailMarkup(wardNumber, data, phase) {
    const number = Number(wardNumber);
    const ward = state.wardResults.get(number);
    const live = hasResults(phase);
    const heading = `<h2 class="race-section-title">${esc(wardName(number))} <button type="button" class="race-clear-county" data-unlock-ward>Full race results</button></h2>`;
    if (!live || !ward) return `${heading}<p class="desk-hint">Awaiting ward results.</p>`;
    const wardCandidates = orderedCandidates(ward.candidates || [], true);
    const total = validNumber(ward.totalVotes) ? Number(ward.totalVotes) : null;
    if (!(total > 0) && !wardCandidates.length) return `${heading}<p class="desk-hint">Awaiting ward results.</p>`;
    const table = wardCandidates.length ? candidateTableHtml(wardCandidates, total > 0, total, false) : "";
    const sorted = wardCandidates.filter((candidate) => validNumber(candidate.votes) && !candidate.writeIn).sort((a, b) => Number(b.votes) - Number(a.votes));
    const lead = total > 0 && sorted.length > 1 ? `${((Number(sorted[0].votes) - Number(sorted[1].votes)) / total * 100).toFixed(1)} pts` : null;
    const reporting = validNumber(ward.reportingPercent) ? Number(ward.reportingPercent) : null;
    const facts = `<dl class="race-facts"><div><dt>Votes counted</dt><dd>${total ? formatVotes(total) : "—"}</dd></div><div><dt>Expected vote in</dt><dd>${reporting !== null ? formatPercent(reporting) : "—"}</dd></div><div><dt>Lead margin</dt><dd>${lead || "—"}</dd></div></dl>`;
    return `${heading}${table}${facts}`;
  }

  function renderResults() {
    const card = document.getElementById("race-results-card");
    if (!card || !state.data) return;
    const data = state.data;
    const results = state.results;
    const phase = derivePhase(results);
    const wardScope = state.selectedWard != null;
    card.classList.toggle("is-county-scope", wardScope);
    card.innerHTML = wardScope
      ? wardDetailMarkup(state.selectedWard, data, phase)
      : `<h2 class="race-section-title">Results</h2>${resultsMarkup(data, results, phase)}`;
  }

  function currentComparisonColumn(data, phase) {
    const cw = state.results?.citywide || {};
    const candidates = orderedCandidates(hasResults(phase) && liveCandidates()?.length ? liveCandidates() : (data.candidates || []), hasResults(phase));
    const total = cw.totalVotes ?? cw.votesCounted ?? null;
    const reporting = state.results?.reporting?.progressPercent ?? state.results?.expectedVotePercent ?? state.results?.estimatedVoteReporting;
    const call = cw.call || state.results?.call || null;
    const callName = call?.candidate || cw.winner || null;
    const meta = validNumber(total) && Number(total) > 0 && validNumber(reporting) ? `${Number(reporting).toFixed(1)}% expected vote in` : "";
    const cards = candidates.map((candidate) => {
      const color = colorFor(candidate.name, state.colors);
      const ink = root.FEADeskTheme?.foreground?.(color) || "#ffffff";
      const callText = callName === candidate.name ? " · PROJECTED WINNER" : "";
      return `<div class="comparison-candidate" style="--candidate-color:${esc(color)};--candidate-ink:${esc(ink)}"><small>${nonpartisanTag()} Nonpartisan${callText}</small><strong class="comparison-candidate-name" title="${esc(candidate.name)}">${candidateAvatarHtml(candidate, "comparison")}<span>${esc(candidate.name)}</span></strong><b>${validNumber(total) && Number(total) > 0 && validNumber(candidate.votes) ? `${(Number(candidate.votes) / Number(total) * 100).toFixed(1)}<em>%</em>` : "—"}</b><span>${validNumber(total) && Number(total) > 0 && validNumber(candidate.votes) ? `${formatVotes(candidate.votes)} votes` : "Awaiting results"}</span></div>`;
    }).join("");
    return `<section class="comparison-column comparison-current" aria-label="2027 Mayor"><header><strong class="comparison-year">2027</strong><span>Mayor</span>${meta ? `<small class="comparison-reporting">${esc(meta)}</small>` : ""}</header><div class="comparison-candidates">${cards}</div><footer><span>Lead margin</span><strong>—</strong></footer></section>`;
  }

  function historyComparisonColumn(year, election, rowCount) {
    const runoff = election.runoff || {};
    const rows = [...(runoff.results || [])].sort((a, b) => Number(b.votes) - Number(a.votes)).slice(0, 2);
    const total = validNumber(runoff.totalVotes) ? Number(runoff.totalVotes) : null;
    const max = Math.max(0, ...rows.map((row) => Number(row.votes) || 0));
    const margin = rows.length > 1 ? (Number(rows[0].votes) - Number(rows[1].votes)) / (total || 1) * 100 : null;
    const cards = rows.map((row) => {
      const color = colorFor(row.name, state.colors);
      const ink = root.FEADeskTheme?.foreground?.(color) || "#ffffff";
      const percent = validNumber(row.percent) ? Number(row.percent) : total ? Number(row.votes) / total * 100 : null;
      const leader = total && (Number(row.votes) || 0) === max;
      return `<div class="comparison-candidate ${leader ? "is-history-leader" : ""}" style="--candidate-color:${esc(color)};--candidate-ink:${esc(ink)}"><small>${nonpartisanTag()} Nonpartisan</small><strong class="comparison-candidate-name" title="${esc(row.name)}">${candidateAvatarHtml(row.name, "comparison")}<span>${esc(row.name)}</span></strong><b>${percent !== null ? `${percent.toFixed(1)}<em>%</em>` : "—"}</b><span>${total ? `${formatVotes(row.votes)} votes` : "—"}</span></div>`;
    }).join("");
    const placeholders = `<div class="comparison-candidate is-placeholder" aria-hidden="true"></div>`.repeat(Math.max(0, rowCount - rows.length));
    return `<section class="comparison-column" data-history-year="${year}" aria-label="${year} Chicago mayoral runoff"><header><strong class="comparison-year">${year}</strong><span>Mayor</span>${total ? `<small class="comparison-reporting">${esc(formatNumberPlain(total))} votes</small>` : ""}</header><div class="comparison-candidates">${cards}${placeholders}</div><footer><span>Lead margin</span><strong>${margin !== null ? `+${margin.toFixed(1)}` : "—"}</strong></footer></section>`;
  }

  function wardRows(phase) {
    const live = hasResults(phase);
    const candidates = state.data?.candidates || [];
    const featured = candidates.slice(0, 2);
    return Array.from({ length: 50 }, (_, index) => {
      const number = index + 1;
      const ward = state.wardResults.get(number);
      const total = live && validNumber(ward?.totalVotes) ? Number(ward.totalVotes) : 0;
      const wardCandidates = live && Array.isArray(ward?.candidates) ? ward.candidates : [];
      const leader = live ? wardLeader(ward) : null;
      const leaderRow = leader ? wardCandidates.find((c) => c.name === leader) : null;
      const sortedWard = wardCandidates.filter((c) => validNumber(c.votes) && !c.writeIn).sort((a, b) => Number(b.votes) - Number(a.votes));
      const lead = total > 0 && sortedWard[0]
        ? (Number(sortedWard[0].votes) - Number(sortedWard[1]?.votes || 0)) / total * 100 : null;
      const shares = featured.map((candidate) => {
        if (!(total > 0)) return null;
        const match = wardCandidates.find((c) => candidateKey(c.name) === candidateKey(candidate.name));
        return match && validNumber(match.votes) ? Number(match.votes) / total * 100 : null;
      });
      return {
        number,
        name: wardName(number),
        fips: String(number),
        total,
        reporting: live && validNumber(ward?.reportingPercent) ? Number(ward.reportingPercent) : null,
        leader: total > 0 ? leaderRow : null,
        lead,
        shares,
      };
    });
  }

  function renderWardTable() {
    const table = document.getElementById("race-county-table");
    const wrap = document.querySelector("#race-county-section .race-county-table-wrap");
    const pager = document.querySelector("#race-county-section .race-county-pager");
    const count = document.getElementById("race-county-count");
    if (!table || !state.data) return;
    const phase = derivePhase(state.results);
    const featured = (state.data.candidates || []).slice(0, 2);
    const rows = wardRows(phase);
    const query = state.wardQuery.trim().toLowerCase();
    const visible = query ? rows.filter((row) => row.name.toLowerCase().includes(query)) : rows;
    const sort = state.wardSort;
    const value = (row) => sort.key === "name" ? row.number
      : sort.key === "lead" ? row.lead
        : sort.key === "reporting" ? row.reporting
          : /^share-\d$/.test(sort.key) ? row.shares[Number(sort.key.slice(6))]
            : row.total;
    visible.sort((a, b) => {
      const x = value(a), y = value(b);
      if (sort.key === "name") return (x - y) * sort.dir;
      const missing = (x === null || !Number.isFinite(x)) - (y === null || !Number.isFinite(y));
      return missing || ((x - y) * sort.dir) || (a.number - b.number);
    });
    const header = (label, sortKey, className = "") => {
      const active = sort.key === sortKey;
      return `<th scope="col" class="${className}" aria-sort="${active ? (sort.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-county-sort-key="${sortKey}">${label}${active ? `<span aria-hidden="true">${sort.dir > 0 ? " ▲" : " ▼"}</span>` : ""}</button></th>`;
    };
    const headRow = `<thead><tr>${header("Ward", "name", "is-name")}${header("Leader", "lead")}${featured.map((c, i) => header(`${esc(lastName(c.name))} ${nonpartisanTag()}`, `share-${i}`, "is-share")).join("")}${header("Votes", "votes")}${header("Expected in", "reporting", "is-reporting")}</tr></thead>`;
    const bodyRows = (list) => list.map((row) => {
      const selected = String(row.fips) === String(state.selectedWard);
      const color = row.leader ? colorFor(row.leader.name, state.colors) : "";
      return `<tr data-county-fips="${esc(row.fips)}" data-ward="${row.number}" tabindex="0" aria-selected="${selected}" class="${selected ? "is-selected" : ""}"><th scope="row" class="is-name">${esc(row.name)}</th><td class="is-leader">${row.leader ? `<span class="race-county-swatch" style="background:${esc(color)}"></span>${esc(lastName(row.leader.name))} <b>+${(row.lead ?? 0).toFixed(1)}</b>` : '<span class="is-muted">Awaiting</span>'}</td>${row.shares.map((share) => `<td class="is-share">${share === null ? "—" : `${share.toFixed(1)}%`}</td>`).join("")}<td>${row.total ? formatVotes(row.total) : "—"}</td><td class="is-reporting">${row.reporting !== null ? `${Math.round(row.reporting)}%` : "—"}</td></tr>`;
    }).join("");
    table.innerHTML = `${headRow}<tbody>${bodyRows(visible) || `<tr><td colspan="6" class="is-muted">No wards match “${esc(query)}”.</td></tr>`}</tbody>`;
    let pageSize = visible.length || 1;
    if (pager) pager.hidden = true;
    if (wrap && pager && wrap.scrollHeight > wrap.clientHeight + 1) {
      pager.hidden = false;
      const headHeight = table.tHead?.offsetHeight || 0;
      const rowHeight = table.tBodies[0]?.rows[0]?.offsetHeight || 34;
      pageSize = Math.max(5, Math.floor((wrap.clientHeight - headHeight) / rowHeight));
    }
    const pages = Math.max(1, Math.ceil(visible.length / pageSize));
    state.wardPage = Math.min(Math.max(0, state.wardPage || 0), pages - 1);
    if (pages > 1) {
      const start = state.wardPage * pageSize;
      const end = Math.min(visible.length, start + pageSize);
      table.tBodies[0].innerHTML = bodyRows(visible.slice(start, end));
      pager.innerHTML = `<button type="button" data-county-page="prev" ${state.wardPage === 0 ? "disabled" : ""} aria-label="Previous page">‹ Prev</button><span>${start + 1}–${end} of ${visible.length}</span><button type="button" data-county-page="next" ${state.wardPage >= pages - 1 ? "disabled" : ""} aria-label="Next page">Next ›</button>`;
    } else if (pager) {
      pager.hidden = true;
      pager.innerHTML = "";
    }
    if (count) count.textContent = query ? `${visible.length} of ${rows.length}` : `${rows.length} reporting units`;
    table.querySelectorAll("tbody tr[data-ward]").forEach((row) => {
      const number = Number(row.dataset.ward);
      row.addEventListener("click", () => selectWard(number));
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectWard(number); }
      });
    });
  }

  function probabilityWaitingHtml(note = "Live probability will appear when results begin reporting.") {
    return `<p class="desk-probability-state"><strong>Waiting for inputs</strong><span>${esc(note)}</span></p>`;
  }
  function probabilityLabel(value) {
    if (!Number.isFinite(value)) return "—";
    if (value === 0) return "0%";
    if (value === 1) return "100%";
    if (value < .001) return "<0.1%";
    if (value > .999) return ">99.9%";
    return `${(value * 100).toFixed(1)}%`;
  }
  async function refreshProbability() {
    const host = document.getElementById("desk-win-probability");
    if (!host) return;
    const phase = derivePhase(state.results);
    if (phase === "scheduled") {
      host.innerHTML = probabilityWaitingHtml();
      return;
    }
    let data = null;
    try {
      const response = await fetch(`/api/live-results/probability?id=${encodeURIComponent("chicago-mayor-2027")}`, { cache: "no-store" });
      data = response.ok ? await response.json() : null;
    } catch {
      data = null;
    }
    if (!document.getElementById("desk-win-probability")) return;
    const candidates = data?.candidates || [];
    const points = (data?.points || []).filter((point) => Number.isFinite(Date.parse(point.at)) && candidates.length && candidates.every((candidate) => point.candidates?.some((row) => row.id === candidate.id && Number.isFinite(row.probability))));
    const latest = points.at(-1);
    if (!latest) {
      const label = data?.status === "waiting" ? "Waiting for inputs" : "Forecast unavailable";
      host.innerHTML = `<p class="desk-probability-state"><strong>${esc(label)}</strong><span>${esc(data?.reason || "The forecast could not be loaded. Reported results are still available above.")}</span></p>`;
      return;
    }
    const rows = candidates.map((candidate) => {
      const row = latest.candidates.find((entry) => entry.id === candidate.id);
      const color = colorFor(candidate.name, state.colors);
      return `<li><span><i aria-hidden="true" style="--probability-ink:${esc(color)}"></i>${esc(candidate.name)}</span><strong>${esc(probabilityLabel(Number(row.probability)))}</strong></li>`;
    }).join("");
    host.innerHTML = `<div class="trend-summary"><div><small>Latest model estimate</small><strong>Chance of winning</strong></div><span>${esc(new Date(latest.at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))} ET</span></div><ul class="desk-probability-candidates">${rows}</ul>`;
  }

  function renderAnalysis() {
    const rootNode = document.getElementById("focused-race-content");
    if (!rootNode || !state.data) return;
    const data = state.data;
    const phase = derivePhase(state.results);
    const elections = [...(data.history?.elections || [])].sort((a, b) => Number(b.year) - Number(a.year)).slice(0, 2);
    const selected = elections.find((election) => String(election.year) === String(state.historyYear)) || elections[0];
    if (selected) state.historyYear = selected.year;
    const currentCandidates = hasResults(phase) && liveCandidates()?.length ? liveCandidates() : (data.candidates || []);
    const runoffRows = selected?.runoff?.results || [];
    const rowCount = Math.max(currentCandidates.length, Math.min(2, runoffRows.length));
    const columns = currentComparisonColumn(data, phase) + (selected ? historyComparisonColumn(selected.year, selected, rowCount) : "");
    const rail = elections.map((election) => `<button type="button" data-history-column="${election.year}" aria-pressed="${String(election.year === selected?.year)}">${election.year}<span>MAYOR</span></button>`).join("");
    const activeTab = ["trends", "probability", "demographics"].includes(state.activeTab) ? state.activeTab : "trends";
    state.activeTab = activeTab;
    const tabs = `<div class="desk-tabs" role="tablist" aria-label="Race information"><button role="tab" type="button" data-panel-tab="results" aria-selected="false" aria-controls="desk-panel-view">results</button><button role="tab" type="button" data-panel-tab="counties" aria-selected="false" aria-controls="desk-panel-view">counties</button><button role="tab" type="button" data-panel-tab="trends" aria-selected="${activeTab === "trends"}" aria-controls="desk-panel-view">trends</button><button role="tab" type="button" data-panel-tab="probability" aria-selected="${activeTab === "probability"}" aria-controls="desk-panel-view">Probability</button><button role="tab" type="button" data-panel-tab="demographics" aria-selected="${activeTab === "demographics"}" aria-controls="desk-panel-view">demographics</button></div>`;
    let body = "";
    if (activeTab === "demographics") {
      body = `<div id="desk-demographics"><p class="desk-hint">Census estimates are not available for this area yet.</p></div>`;
    } else if (activeTab === "probability") {
      body = `<section class="desk-probability" aria-labelledby="desk-probability-title"><h3 id="desk-probability-title">Probability</h3><div id="desk-win-probability">${probabilityWaitingHtml()}</div></section>`;
    } else {
      body = `<label class="trend-mode-label">Chart <select data-trend-mode aria-label="Trend metric"><option value="total">Total votes</option><option value="share">Candidate vote share</option><option value="margin">Lead margin</option><option value="expected">Expected vote in</option></select></label><div id="desk-trend-chart"><p class="desk-hint">Waiting for more results.</p></div><section id="desk-trend-detail" class="trend-detail" aria-label="Selected results update" role="status"></section>`;
    }
    rootNode.innerHTML = `<section id="desk-past-margins" aria-label="Past election margins"${state.pastOpen ? "" : " hidden"}><header class="comparison-heading"><div><small>PAST &amp; PRESENT</small><strong>Chicago mayoral election</strong></div><span>Earlier elections · Reported returns</span></header><div class="comparison-workspace"><div class="comparison-matrix" style="--comparison-columns:${selected ? 2 : 1};--comparison-rows:${rowCount}">${columns}</div><nav class="comparison-rail" aria-label="Historical comparison controls"><small>COMPARE</small>${rail}</nav></div><p class="comparison-context">Awaiting 2027 results. Historical columns show the earlier election, not a forecast. Blank (—) means no verified comparison for these boundaries.</p></section>${tabs}<section id="desk-panel-view" role="tabpanel" aria-label="${esc(activeTab)}">${body}</section>`;
    document.body.classList.toggle("has-history-comparison", state.pastOpen);
    if (activeTab === "probability") void refreshProbability();
  }

  function tooltipHtml(wardNumber) {
    const ward = state.wardResults.get(wardNumber);
    const phase = derivePhase(state.results);
    if (!ward || (phase === "scheduled" && !ward.reportingPercent && !ward.candidates)) {
      return `<strong>${esc(wardName(wardNumber))}</strong>No results reported yet`;
    }
    const leader = wardLeader(ward);
    const leaderRow = ward.candidates ? (ward.candidates || []).find((candidate) => candidate.name === leader) : null;
    return `<strong>${esc(wardName(wardNumber))}</strong>${leader ? `Leading: ${esc(leader)}${leaderRow ? ` (${formatPercent(leaderRow.percent)})` : ""}<br>` : ""}Reporting: ${formatPercent(ward.reportingPercent)}<br>Votes: ${formatVotes(ward.totalVotes)}`;
  }

  function applyWardSelection() {
    if (state.map) {
      state.map.wardPaths.classed("is-selected", (feature) => state.selectedWard != null && Number(feature.properties.ward) === Number(state.selectedWard));
    }
    document.querySelectorAll("#race-county-table tbody tr[data-ward]").forEach((row) => {
      const selected = state.selectedWard != null && Number(row.dataset.ward) === Number(state.selectedWard);
      row.classList.toggle("is-selected", selected);
      row.setAttribute("aria-selected", String(selected));
    });
    document.querySelectorAll("[data-analysis-ward]").forEach((button) => {
      const selected = state.selectedWard != null && Number(button.dataset.analysisWard) === Number(state.selectedWard);
      button.setAttribute("aria-pressed", String(selected));
    });
  }
  function selectWard(wardNumber) {
    const next = wardNumber == null ? null : Number(wardNumber);
    if (next !== null && state.selectedWard === next) state.selectedWard = null;
    else state.selectedWard = next;
    applyWardSelection();
    renderResults();
  }
  function wardFillColor(feature) {
    const phase = derivePhase(state.results);
    if (!hasResults(phase)) return NEUTRAL_WARD;
    const ward = state.wardResults.get(Number(feature.properties.ward));
    if (!ward) return NEUTRAL_WARD;
    const leader = wardLeader(ward);
    const base = leader ? colorFor(leader, state.colors) : null;
    if (!base) return NEUTRAL_WARD;
    if (state.mapLens !== "margin") return base;
    const wardCandidates = (ward.candidates || []).filter((candidate) => validNumber(candidate.votes) && !candidate.writeIn).sort((a, b) => Number(b.votes) - Number(a.votes));
    const total = validNumber(ward.totalVotes) ? Number(ward.totalVotes) : wardCandidates.reduce((sum, candidate) => sum + Number(candidate.votes || 0), 0);
    if (!(total > 0) || wardCandidates.length < 2) return `color-mix(in srgb, ${base} 34%, #0e1525)`;
    const margin = Math.abs(Number(wardCandidates[0].votes) - Number(wardCandidates[1].votes)) / total * 100;
    const strength = Math.round(Math.max(34, Math.min(90, 34 + margin * 2.4)));
    return `color-mix(in srgb, ${base} ${strength}%, #0e1525)`;
  }

  function fixWinding(d3, geojson) {
    if (!geojson?.features || !d3?.geoArea) return;
    const reverseRings = (rings) => rings.map((ring) => [...ring].slice().reverse());
    for (const feature of geojson.features) {
      if (d3.geoArea(feature) <= Math.PI * 2) continue;
      const geometry = feature.geometry;
      if (!geometry) continue;
      if (geometry.type === "Polygon") geometry.coordinates = reverseRings(geometry.coordinates);
      else if (geometry.type === "MultiPolygon") geometry.coordinates = geometry.coordinates.map(reverseRings);
    }
  }

  // City mask: ward outer rings only, so the mask matches the detailed city border
  // and coastline and does not leave holes inside the city.
  function outerRingsOnly(geojson) {
    return {
      ...geojson,
      features: (geojson?.features || []).map((feature) => {
        const geometry = feature.geometry;
        if (geometry?.type === "Polygon") return { ...feature, geometry: { type: "Polygon", coordinates: geometry.coordinates.slice(0, 1) } };
        if (geometry?.type === "MultiPolygon") return { ...feature, geometry: { type: "MultiPolygon", coordinates: geometry.coordinates.map((polygon) => polygon.slice(0, 1)) } };
        return feature;
      }),
    };
  }

  function renderMap() {
    const svgNode = document.getElementById("chicago-ward-map");
    const shell = document.querySelector(".race-map-card .election-map-shell");
    const tooltip = document.getElementById("ward-tooltip");
    if (!svgNode) return;
    if (!root.d3 || !state.wardsGeo) {
      svgNode.innerHTML = `<text x="20" y="30" fill="#aeb9dc" font-size="12">Ward map unavailable.</text>`;
      renderWardTable();
      return;
    }
    const d3 = root.d3;
    fixWinding(d3, state.wardsGeo);
    if (state.areaCountiesGeo) fixWinding(d3, state.areaCountiesGeo);
    const width = 760;
    const shellBox = shell?.getBoundingClientRect();
    const aspect = shellBox?.width > 0 && shellBox?.height > 0 ? shellBox.width / shellBox.height : 760 / 780;
    const height = Math.max(300, Math.min(1200, Math.round(width / aspect)));
    const baseProjection = d3.geoMercator().fitExtent([[18, 18], [width - 18, height - 18]], state.wardsGeo);
    const center = baseProjection.invert([width / 2, height / 2]);
    const projection = d3.geoMercator().scale(baseProjection.scale() * 0.74).center(center).translate([width / 2, height / 2]);
    const path = d3.geoPath(projection);
    const svg = d3.select(svgNode).attr("viewBox", `0 0 ${width} ${height}`).attr("preserveAspectRatio", "xMidYMid slice").attr("role", "img").attr("aria-label", "Interactive map of Chicago's 50 wards");
    svg.selectAll("*").remove();
    const defs = svg.append("defs");
    const contextMask = defs.append("mask")
      .attr("id", "chicago-context-mask")
      .attr("maskUnits", "userSpaceOnUse")
      .attr("x", 0).attr("y", 0).attr("width", width).attr("height", height);
    contextMask.append("rect").attr("x", 0).attr("y", 0).attr("width", width).attr("height", height).attr("fill", "#fff");
    const cityMaskGeo = outerRingsOnly(state.wardsGeo);
    if (cityMaskGeo.features.length) {
      contextMask.append("g")
        .selectAll("path")
        .data(cityMaskGeo.features)
        .join("path")
        .attr("d", path)
        .attr("fill", "#000")
        .attr("stroke", "#000")
        .attr("stroke-width", 3);
    }
    const layer = svg.append("g");
    const contextLayer = layer.append("g").attr("class", "chicago-context-layer").attr("mask", "url(#chicago-context-mask)");
    if (state.areaCountiesGeo?.features?.length) {
      contextLayer.selectAll("path.chicago-context-county")
        .data(state.areaCountiesGeo.features)
        .join("path")
        .attr("class", "chicago-context-county")
        .attr("d", path);
    }
    const wardGroup = layer.append("g");

    const wardPaths = wardGroup.selectAll("path.ward-shape")
      .data(state.wardsGeo.features)
      .join("path")
      .attr("class", "ward-shape")
      .attr("d", path)
      .attr("tabindex", 0)
      .attr("role", "button")
      .attr("aria-label", (feature) => wardName(feature.properties.ward))
      .attr("fill", wardFillColor)
      .on("mouseenter focus", function (event, feature) {
        const number = Number(feature.properties.ward);
        if (tooltip) {
          tooltip.hidden = false;
          tooltip.innerHTML = tooltipHtml(number);
          const rect = shell.getBoundingClientRect();
          const x = event.clientX ? event.clientX - rect.left + 12 : rect.width / 2;
          const y = event.clientY ? event.clientY - rect.top + 12 : 40;
          tooltip.style.left = `${Math.max(6, Math.min(rect.width - 190, x))}px`;
          tooltip.style.top = `${Math.max(6, Math.min(rect.height - 70, y))}px`;
        }
      })
      .on("mousemove", function (event) {
        if (!tooltip || tooltip.hidden) return;
        const rect = shell.getBoundingClientRect();
        tooltip.style.left = `${Math.max(6, Math.min(rect.width - 190, event.clientX - rect.left + 12))}px`;
        tooltip.style.top = `${Math.max(6, Math.min(rect.height - 70, event.clientY - rect.top + 12))}px`;
      })
      .on("mouseleave blur", () => { if (tooltip) tooltip.hidden = true; })
      .on("click", (event, feature) => selectWard(Number(feature.properties.ward)))
      .on("keydown", (event, feature) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectWard(Number(feature.properties.ward));
        }
      });
    const zoom = d3.zoom().scaleExtent([1, 8]).translateExtent([[0, 0], [width, height]]).extent([[0, 0], [width, height]])
      .on("zoom", (event) => layer.attr("transform", event.transform));
    svg.call(zoom);
    svg.on("dblclick.zoom", null);
    state.map = { svg, layer, wardPaths, zoom };
    document.querySelectorAll("[data-zoom]").forEach((button) => {
      button.onclick = () => {
        const action = button.dataset.zoom;
        if (action === "in") svg.transition().duration(160).call(zoom.scaleBy, 1.45);
        else if (action === "out") svg.transition().duration(160).call(zoom.scaleBy, 1 / 1.45);
        else svg.transition().duration(180).call(zoom.transform, d3.zoomIdentity);
      };
    });
    document.querySelectorAll("[data-map-lens]").forEach((button) => {
      button.onclick = () => {
        state.mapLens = button.dataset.mapLens;
        document.querySelectorAll("[data-map-lens]").forEach((node) => node.setAttribute("aria-checked", String(node === button)));
        wardPaths.attr("fill", wardFillColor);
      };
    });
    state.mapWidth = shellBox?.width || 0;
    state.mapHeight = shellBox?.height || 0;
    if (shell && root.ResizeObserver && !state.mapResizeObserver) {
      state.mapResizeObserver = new ResizeObserver(() => {
        const box = shell.getBoundingClientRect();
        if (Math.abs(box.width - state.mapWidth) < 2 && Math.abs(box.height - state.mapHeight) < 2) return;
        renderMap();
      });
      state.mapResizeObserver.observe(shell);
    }
    renderWardTable();
    applyWardSelection();
  }

  function applyResultsTheme() {
    const theme = root.FEADeskTheme;
    if (!theme) return;
    const preset = theme.presets.find((item) => item.id === "fea-night") || theme.presets[0];
    theme.apply(preset, false);
  }

  function togglePastOpen() {
    state.pastOpen = !state.pastOpen;
    const section = document.getElementById("desk-past-margins");
    const button = document.querySelector("[data-past-margin]");
    if (section) section.hidden = !state.pastOpen;
    button?.setAttribute("aria-expanded", String(state.pastOpen));
    document.body.classList.toggle("has-history-comparison", state.pastOpen);
  }

  function bindPageControls() {
    const share = document.getElementById("race-share");
    const shareStatus = document.getElementById("race-share-status");
    share?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        if (shareStatus) shareStatus.textContent = "Link copied";
      } catch (error) {
        if (shareStatus) shareStatus.textContent = location.href;
      }
      setTimeout(() => { if (shareStatus) shareStatus.textContent = ""; }, 2400);
    });
    const menuButton = document.getElementById("board-menu-button");
    const menu = document.getElementById("board-menu");
    menuButton?.addEventListener("click", () => {
      if (!menu) return;
      const open = menu.hidden;
      menu.hidden = !open;
      menuButton.setAttribute("aria-expanded", String(open));
    });
    document.addEventListener("click", (event) => {
      if (!menu || menu.hidden || event.target.closest(".board-overflow")) return;
      menu.hidden = true;
      menuButton?.setAttribute("aria-expanded", "false");
    });
    document.querySelector("[data-past-margin]")?.addEventListener("click", togglePastOpen);
    document.getElementById("race-results-card")?.addEventListener("click", (event) => {
      if (event.target.closest("[data-unlock-ward]")) {
        selectWard(null);
        return;
      }
      if (!event.target.closest("[data-candidate-toggle]")) return;
      state.candidatesExpanded = !state.candidatesExpanded;
      renderResults();
      document.querySelector("[data-candidate-toggle]")?.focus({ preventScroll: true });
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.selectedWard != null) selectWard(null);
    });
    const analysisContent = document.getElementById("focused-race-content");
    analysisContent?.addEventListener("click", (event) => {
      const tab = event.target.closest("[data-panel-tab]");
      if (tab) {
        state.activeTab = tab.dataset.panelTab;
        renderAnalysis();
        document.querySelector(`[data-panel-tab="${state.activeTab}"]`)?.focus({ preventScroll: true });
        return;
      }
      const historyButton = event.target.closest("[data-history-column]");
      if (historyButton) {
        state.historyYear = Number(historyButton.dataset.historyColumn);
        renderAnalysis();
        return;
      }
      const wardButton = event.target.closest("[data-analysis-ward]");
      if (wardButton) {
        selectWard(Number(wardButton.dataset.analysisWard));
        document.querySelector(".race-map-card .election-map-shell")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
    analysisContent?.addEventListener("keydown", (event) => {
      if (!event.target.matches("[data-panel-tab]") || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const visibleTabs = [...event.target.parentElement.querySelectorAll("[data-panel-tab]")].filter((node) => getComputedStyle(node).display !== "none");
      const index = visibleTabs.indexOf(event.target);
      const next = visibleTabs[event.key === "Home" ? 0 : event.key === "End" ? visibleTabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : visibleTabs.length - 1)) % visibleTabs.length];
      next?.click();
    });
    const countySection = document.getElementById("race-county-section");
    countySection?.addEventListener("click", (event) => {
      const sortButton = event.target.closest("[data-county-sort-key]");
      if (sortButton) {
        const key = sortButton.dataset.countySortKey;
        state.wardSort = state.wardSort.key === key
          ? { key, dir: -state.wardSort.dir }
          : { key, dir: key === "name" ? 1 : -1 };
        state.wardPage = 0;
        renderWardTable();
        return;
      }
      const pageButton = event.target.closest("[data-county-page]");
      if (pageButton && !pageButton.disabled) {
        state.wardPage += pageButton.dataset.countyPage === "next" ? 1 : -1;
        renderWardTable();
      }
    });
    document.getElementById("race-county-search")?.addEventListener("input", (event) => {
      state.wardQuery = event.target.value;
      state.wardPage = 0;
      renderWardTable();
    });
  }

  async function init() {
    applyResultsTheme();
    document.body.classList.add("has-status-rail");
    try {
      const [data, results] = await Promise.all([
        fetch("/data/elections/chicago-mayor-2027.json?v=2").then((response) => { if (!response.ok) throw new Error(`data ${response.status}`); return response.json(); }),
        fetch("/data/elections/chicago-mayor-2027-results.json").then((response) => (response.ok ? response.json() : null)).catch(() => null),
      ]);
      state.data = data;
      state.results = results || { phase: "scheduled", citywide: { candidates: [] }, wards: [] };
      state.colors = candidateColorMap(state.results, data.candidates.map((candidate) => candidate.name), historyCandidateNames(data));
      for (const ward of state.results.wards || []) if (ward && Number.isFinite(Number(ward.ward))) state.wardResults.set(Number(ward.ward), ward);
    } catch (error) {
      const detail = document.getElementById("race-results-card");
      if (detail) detail.innerHTML = `<p class="desk-hint">Election data could not be loaded. Please try again.</p>`;
      return;
    }
    renderStatus();
    renderResults();
    renderAnalysis();
    bindPageControls();
    renderWardTable();
    try {
      const [wardsResponse, countiesResponse] = await Promise.all([
        fetch("/data/features/chicago-wards-2023.geojson"),
        fetch("/data/features/chicago-area-counties.geojson?v=2"),
      ]);
      state.wardsGeo = wardsResponse.ok ? await wardsResponse.json() : null;
      state.areaCountiesGeo = countiesResponse.ok ? await countiesResponse.json() : null;
    } catch (error) {
      state.wardsGeo = state.wardsGeo || null;
    }
    renderMap();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(typeof window !== "undefined" ? window : globalThis);
