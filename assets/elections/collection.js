/* 2026 election collection pages (House, Senate, Governor).
   Reads live results, the FEA/Cook watchlist, and the portrait index. */
(function (root) {
  const STATE_NAMES = {
    AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut",
    DE: "Delaware", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
    KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan",
    MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
    NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma",
    OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee",
    TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  };

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function formatNumber(value) {
    return Number.isFinite(Number(value)) ? Number(value).toLocaleString("en-US") : "—";
  }
  function formatPercent(value) {
    return Number.isFinite(Number(value)) ? `${Number(value).toFixed(1)}%` : "—";
  }
  function initials(name) {
    return String(name || "").replace(/["()]/g, " ").split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?";
  }
  function districtOrder(race) {
    return race.district === "AL" || race.district == null ? 0 : Number(race.district) || 0;
  }
  function raceTitle(race) {
    if (race.electionName) return race.electionName;
    if (race.type === "house") return `${race.state} House ${race.district}`;
    if (race.type === "senate") return `${race.state} Senate`;
    return `${race.state} Governor`;
  }
  function sortedCandidates(race) {
    return [...(race.candidates || [])].sort((a, b) => {
      const bv = Number(b.votes) || 0;
      const av = Number(a.votes) || 0;
      if (bv !== av) return bv - av;
      return String(a.name).localeCompare(String(b.name));
    });
  }
  function winnerOf(race) {
    return (race.candidates || []).find((candidate) => candidate.winner || candidate.isWinner) || null;
  }
  function isCalled(race) {
    return race.status === "called" || Boolean(winnerOf(race)) || Boolean(race.calls?.length);
  }
  function marginInfo(race) {
    const rows = sortedCandidates(race).filter((candidate) => !candidate.writeIn);
    const first = rows[0];
    const second = rows[1];
    if (!first || !second) return null;
    const p1 = Number(first.percent);
    const p2 = Number(second.percent);
    const v1 = Number(first.votes);
    const v2 = Number(second.votes);
    const points = Number.isFinite(p1) && Number.isFinite(p2) ? Math.abs(p1 - p2) : null;
    const votes = Number.isFinite(v1) && Number.isFinite(v2) ? Math.abs(v1 - v2) : null;
    return { points, votes };
  }
  function filterRaceList(races, filters = {}, stateNames = STATE_NAMES) {
    const tokens = String(filters.query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (races || []).filter((race) => {
      if (filters.state && filters.state !== "all" && race.state !== filters.state) return false;
      if (filters.status === "called" && !isCalled(race)) return false;
      if (filters.status === "uncalled" && isCalled(race)) return false;
      if (!tokens.length) return true;
      const haystack = [
        race.id,
        race.electionName,
        race.state,
        stateNames[race.state],
        race.district ? String(race.district) : "",
        ...(race.candidates || []).map((candidate) => candidate.name),
      ].join(" ").toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }
  function groupByState(races, stateNames = STATE_NAMES) {
    const map = new Map();
    for (const race of races) {
      if (!map.has(race.state)) map.set(race.state, []);
      map.get(race.state).push(race);
    }
    return [...map.entries()]
      .map(([state, rows]) => ({
        state,
        name: stateNames[state] || state,
        races: rows.sort((a, b) => districtOrder(a) - districtOrder(b) || String(a.id).localeCompare(String(b.id))),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  function featuredIds(watchlist, office) {
    const entries = Object.entries(watchlist?.races || {}).filter(([id]) => id.startsWith(`${office}-`));
    const tossups = entries.filter(([, value]) => value.tossup).map(([id]) => id);
    if (tossups.length >= 4) return tossups;
    return entries.filter(([, value]) => value.tossup || value.watch).map(([id]) => id);
  }

  const api = { filterRaceList, groupByState, marginInfo, isCalled, winnerOf, sortedCandidates, featuredIds, raceTitle, initials };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.FEACollection = api;
  if (typeof document === "undefined") return;

  const state = { office: "house", live: null, watchlist: null, portraits: {}, races: [], stateNames: { ...STATE_NAMES } };

  function avatar(race, candidate, large = false) {
    const photo = state.portraits?.[race.id]?.[candidate.name];
    if (photo) return `<span class="candidate-avatar${large ? " is-lg" : ""}"><img src="${esc(photo)}" alt="Portrait of ${esc(candidate.name)}" loading="lazy" decoding="async"></span>`;
    return `<span class="candidate-avatar${large ? " is-lg" : ""}" aria-hidden="true">${esc(initials(candidate.name))}</span>`;
  }
  function partyTag(candidate) {
    const code = candidate.partyCode || candidate.party || "O";
    return `<span class="party-tag" data-party="${esc(["D", "R", "I"].includes(code) ? code : "O")}" title="${esc((candidate.partyLabels || [])[0] || code)}">${esc(code)}</span>`;
  }
  function statusPill(race) {
    if (isCalled(race)) return `<span class="library-status" data-tone="results">Called</span>`;
    const total = (race.candidates || []).some((candidate) => Number(candidate.votes) > 0);
    return `<span class="library-status" data-tone="live">${total ? "Counting" : "Uncalled"}</span>`;
  }
  function renderFeatured() {
    const root = document.getElementById("featured-races");
    const note = document.getElementById("featured-note");
    if (!root) return;
    const byId = new Map(state.races.map((race) => [race.id, race]));
    const ids = featuredIds(state.watchlist, state.office).filter((id) => byId.has(id));
    if (note) {
      note.textContent = ids.length
        ? `${ids.length} FEA featured races selected from the 2026 election watchlist. Toss-up ratings are sourced from Cook Political Report; watch-list selections are FEA editorial.`
        : "No featured races are configured for this election yet.";
    }
    if (!ids.length) {
      root.innerHTML = `<p class="library-empty">No featured races available.</p>`;
      return;
    }
    root.innerHTML = ids.map((id) => {
      const race = byId.get(id);
      const watch = state.watchlist.races[id] || {};
      const candidates = sortedCandidates(race).slice(0, 2);
      const winner = winnerOf(race);
      const margin = marginInfo(race);
      const rows = candidates.map((candidate) => `<div class="featured-candidate${winner && winner.name === candidate.name ? " is-winner" : ""}">
        ${avatar(race, candidate)}
        <span>${esc(candidate.name)} ${partyTag(candidate)}</span>
        <b>${formatPercent(candidate.percent)}</b>
      </div>`).join("");
      const tags = [watch.tossup ? "Cook toss-up" : "", watch.watch ? "FEA watch" : ""].filter(Boolean);
      const marginText = margin?.points != null ? `Margin ${margin.points.toFixed(1)} pts` : "Awaiting totals";
      return `<a class="featured-race" href="/2026-results/${encodeURIComponent(race.id)}">
        <div class="featured-head"><strong>${esc(raceTitle(race))}</strong>${statusPill(race)}</div>
        <div class="featured-candidates">${rows}</div>
        <div class="featured-foot"><span>${esc(tags.join(" · "))}</span><span>${esc(marginText)} · View race →</span></div>
      </a>`;
    }).join("");
  }
  function renderDirectory() {
    const root = document.getElementById("race-directory");
    const count = document.getElementById("directory-count");
    if (!root) return;
    const filters = {
      query: document.getElementById("directory-search")?.value || "",
      state: document.getElementById("directory-state")?.value || "all",
      status: document.getElementById("directory-status")?.value || "all",
    };
    const matches = filterRaceList(state.races, filters, state.stateNames);
    if (count) count.textContent = `Showing ${matches.length} of ${state.races.length} races`;
    if (!matches.length) {
      root.innerHTML = `<p class="library-empty">No races match these filters.</p>`;
      return;
    }
    root.innerHTML = groupByState(matches, state.stateNames).map((group) => `<section class="state-group" aria-label="${esc(group.name)}">
      <header class="state-group-head"><h3>${esc(group.name)}</h3><span>${group.races.length} race${group.races.length === 1 ? "" : "s"}</span></header>
      ${group.races.map((race) => {
        const winner = winnerOf(race);
        const margin = marginInfo(race);
        const rows = sortedCandidates(race).filter((candidate) => !candidate.writeIn).map((candidate) => `<span class="race-row-candidate${winner && winner.name === candidate.name ? " is-winner" : ""}">
          ${avatar(race, candidate)}${esc(candidate.name)} ${partyTag(candidate)}
        </span>`).join("");
        const resultTitle = winner ? `${esc(winner.name)} ${partyTag(winner)}${winner.incumbent ? " · incumbent" : ""}` : isCalled(race) ? "Called" : "No winner projected";
        const marginLine = margin?.points != null ? `Margin ${margin.points.toFixed(1)} pts` : "Margin —";
        const votesLine = margin?.votes != null ? `${formatNumber(margin.votes)} votes` : "Votes —";
        const subtitle = [race.electionType || race.electionScope, race.date || race.electionDate].filter(Boolean).join(" · ");
        return `<div class="race-row" data-race-id="${esc(race.id)}" data-party="${esc(winner ? (winner.partyCode || winner.party || "O") : "")}">
          <div class="race-row-name"><a href="/2026-results/${encodeURIComponent(race.id)}">${esc(raceTitle(race))}</a><small>${esc(subtitle)}</small></div>
          <div class="race-row-candidates">${rows || "<span class=\"race-row-candidate\">Candidates —</span>"}</div>
          <div class="race-row-result"><strong>${resultTitle}</strong><small>${esc(marginLine)} · ${esc(votesLine)}</small></div>
          <a class="library-btn" href="/2026-results/${encodeURIComponent(race.id)}">Results →</a>
        </div>`;
      }).join("")}
    </section>`).join("");
  }

  function applyResultsTheme() {
    const theme = root.FEADeskTheme;
    if (!theme) return;
    const preset = theme.presets.find((item) => item.id === "fea-night") || theme.presets[0];
    theme.apply(preset, false);
  }

  async function init() {
    applyResultsTheme();
    state.office = document.body.dataset.office || "house";
    const root = document.getElementById("race-directory");
    try {
      const [live, watchlist, portraits] = await Promise.all([
        fetch("/data/live-results.json").then((response) => { if (!response.ok) throw new Error(`live ${response.status}`); return response.json(); }),
        fetch("/data/election-night-watchlist.json").then((response) => (response.ok ? response.json() : { races: {} })).catch(() => ({ races: {} })),
        fetch("/data/elections/candidate-portraits.json").then((response) => (response.ok ? response.json() : { races: {} })).catch(() => ({ races: {} })),
      ]);
      state.live = live;
      state.watchlist = watchlist;
      state.portraits = portraits.races || {};
      for (const group of live.groups || []) {
        if (group.state && group.stateName) state.stateNames[group.state] = group.stateName;
        for (const race of group.races || []) {
          if (race.type === state.office) state.races.push({ ...race, stateName: group.stateName || state.stateNames[race.state] || race.state });
        }
      }
      state.races.sort((a, b) => a.state.localeCompare(b.state) || districtOrder(a) - districtOrder(b) || String(a.id).localeCompare(String(b.id)));
    } catch (error) {
      if (root) root.innerHTML = `<p class="library-empty">The 2026 race directory could not be loaded. Please try again.</p>`;
      return;
    }
    const countNode = document.getElementById("collection-race-count");
    if (countNode) countNode.textContent = `${state.races.length} races`;
    const stateSelect = document.getElementById("directory-state");
    if (stateSelect) {
      const states = [...new Set(state.races.map((race) => race.state))].sort((a, b) => (state.stateNames[a] || a).localeCompare(state.stateNames[b] || b));
      stateSelect.innerHTML = `<option value="all">All states</option>${states.map((code) => `<option value="${code}">${esc(state.stateNames[code] || code)}</option>`).join("")}`;
    }
    for (const id of ["directory-search", "directory-state", "directory-status"]) {
      const node = document.getElementById(id);
      if (!node) continue;
      node.addEventListener(id === "directory-search" ? "input" : "change", () => {
        if (id === "directory-search") {
          clearTimeout(init.timer);
          init.timer = setTimeout(renderDirectory, 80);
        } else renderDirectory();
      });
    }
    renderFeatured();
    renderDirectory();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(typeof window !== "undefined" ? window : globalThis);
