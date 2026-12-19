/* Election Library catalogue: year sections, filters, race search, and result previews.
   Pure helpers are exported for tests through module.exports / FEAElectionLibrary. */
(function (root) {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function dateParts(iso) {
    const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    return { year: Number(match[1]), month: MONTHS[Number(match[2]) - 1] || "", day: Number(match[3]) };
  }
  function formatDate(iso) {
    const parts = dateParts(iso);
    return parts ? `${parts.month} ${parts.day}, ${parts.year}` : "Date not set";
  }
  function statusTone(status) {
    if (status === "scheduled") return "upcoming";
    if (status === "live") return "live";
    if (status === "certified") return "certified";
    return "results";
  }
  function partyTag(party) {
    const code = ["D", "R", "I"].includes(party) ? party : "O";
    return `<span class="party-tag" data-party="${code}">${code}</span>`;
  }
  function shortRaceLabel(race) {
    if (race.type === "house") return `${race.state}-${race.district === "AL" ? "AL" : race.district}`;
    if (race.type === "senate") return `${race.state} Senate`;
    if (race.type === "governor") return `${race.state} Governor`;
    return race.electionName || race.id;
  }
  function raceMargin(race) {
    const rows = [...(race.candidates || [])]
      .filter((candidate) => !candidate.writeIn && Number.isFinite(Number(candidate.percent)))
      .sort((a, b) => Number(b.percent) - Number(a.percent));
    if (rows.length < 2) return null;
    return Math.abs(Number(rows[0].percent) - Number(rows[1].percent));
  }
  function winnerOf(race) {
    return (race.candidates || []).find((candidate) => candidate.winner || candidate.isWinner) || null;
  }

  function electionMatches(election, filters, query) {
    const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (filters.year && filters.year !== "all" && String(election.year) !== String(filters.year)) return false;
    if (filters.type && filters.type !== "all") {
      if (filters.type === "municipal" && election.level !== "municipal") return false;
      if (filters.type === "general" && (election.type !== "general" || election.level === "municipal")) return false;
      if (filters.type === "runoff" && election.type !== "runoff") return false;
    }
    if (filters.geography && filters.geography !== "all" && election.geographyType !== filters.geography) return false;
    if (!tokens.length) return true;
    const haystack = [
      election.name,
      election.shortName,
      election.jurisdiction,
      election.geography,
      election.typeLabel,
      election.statusLabel,
      election.preview?.winner,
      election.preview?.runnerUp,
      election.preview?.note,
      ...(election.tags || []),
      ...(election.races || []).flatMap((race) => [race.id, race.name]),
    ].join(" ").toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  }
  function filterElections(registry, filters = {}, query = "") {
    return (registry?.elections || []).filter((election) => electionMatches(election, filters, query));
  }
  function filterRaces(races, query) {
    const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    return (races || []).filter((race) => tokens.every((token) => race.searchText.includes(token)));
  }

  function buildRaceIndex(registry, liveResults) {
    const index = [];
    const seen = new Set();
    for (const group of liveResults?.groups || []) {
      for (const race of group.races || []) {
        const winner = winnerOf(race);
        const margin = raceMargin(race);
        const title = race.electionName || race.id;
        const searchText = [
          race.id, title, group.stateName, race.state, race.district, race.type,
          ...(race.candidates || []).map((candidate) => candidate.name),
        ].join(" ").toLowerCase();
        index.push({
          id: race.id,
          title,
          subtitle: `${group.stateName || race.state} · ${formatDate(race.electionDate || race.date)}`,
          route: `/2026-results/${encodeURIComponent(race.id)}`,
          winner: winner ? winner.name : "",
          party: winner ? winner.partyCode || winner.party || "" : "",
          margin: margin != null ? margin.toFixed(1) : "",
          upcoming: false,
          searchText,
        });
        seen.add(race.id);
      }
    }
    for (const election of registry?.elections || []) {
      for (const race of election.races || []) {
        if (seen.has(race.id)) continue;
        const preview = election.preview || {};
        const runoff = preview.kind === "runoff";
        const searchText = [race.id, race.name, election.name, election.jurisdiction, preview.winner, preview.runnerUp, preview.note, ...(election.tags || [])].join(" ").toLowerCase();
        index.push({
          id: race.id,
          title: race.name,
          subtitle: `${election.shortName || election.name} · ${formatDate(race.date || election.date)}`,
          route: race.route || election.route,
          winner: runoff ? preview.winner : "",
          party: runoff ? preview.party : "",
          margin: runoff && preview.margin != null ? Number(preview.margin).toFixed(1) : "",
          upcoming: !runoff,
          searchText,
        });
        seen.add(race.id);
      }
    }
    return index;
  }

  function electionPreview(election, liveResults) {
    if (election.liveOffice && liveResults) {
      const races = (liveResults.groups || []).flatMap((group) => group.races || []).filter((race) => race.type === election.liveOffice);
      if (races.length) {
        const counts = { D: 0, R: 0, O: 0 };
        let called = 0;
        let closest = null;
        for (const race of races) {
          const winner = winnerOf(race);
          if (winner) {
            called += 1;
            const party = winner.partyCode || winner.party;
            counts[["D", "R"].includes(party) ? party : "O"] += 1;
          }
          const margin = raceMargin(race);
          if (winner && margin != null && (!closest || margin < closest.margin)) {
            closest = { label: shortRaceLabel(race), party: winner.partyCode || winner.party || "O", margin };
          }
        }
        return { kind: "results", total: races.length, called, counts, closest };
      }
    }
    const preview = election.preview;
    if (preview?.kind === "runoff") return { kind: "runoff", ...preview };
    if (preview?.kind === "upcoming") return { kind: "upcoming", ...preview };
    return { kind: "upcoming", date: election.date, note: election.seats || election.seatLabel || "" };
  }

  function previewHtml(preview) {
    if (preview.kind === "results") {
      const total = preview.total || 1;
      const dPct = (preview.counts.D / total) * 100;
      const rPct = (preview.counts.R / total) * 100;
      const oPct = Math.max(0, 100 - dPct - rPct);
      const closest = preview.closest
        ? `<span class="preview-note">Closest: ${esc(preview.closest.label)} <span class="preview-party-text" data-party="${esc(preview.closest.party)}">${esc(preview.closest.party)} +${preview.closest.margin.toFixed(1)}</span></span>`
        : "";
      return `<div class="election-preview">
        <span class="preview-counts"><span class="preview-party-text" data-party="D">D ${preview.counts.D}</span><span class="preview-party-text" data-party="R">R ${preview.counts.R}</span>${preview.counts.O ? `<span class="preview-party-text" data-party="O">O ${preview.counts.O}</span>` : ""}<span class="preview-called">${preview.called}/${preview.total} called</span></span>
        <span class="preview-bar" aria-hidden="true"><i data-party="D" style="width:${dPct}%"></i><i data-party="R" style="width:${rPct}%"></i>${oPct > 0.1 ? `<i data-party="O" style="width:${oPct}%"></i>` : ""}</span>
        ${closest}
      </div>`;
    }
    if (preview.kind === "runoff") {
      const win = Number(preview.percent) || 0;
      const lose = Number(preview.runnerUpPercent) || 0;
      return `<div class="election-preview">
        <span class="preview-counts"><strong>${esc(preview.winner)}</strong> ${partyTag(preview.party)}<span class="preview-party-text" data-party="${esc(preview.party)}">+${Number(preview.margin).toFixed(1)}</span><span class="preview-runner">over ${esc(preview.runnerUp)} ${partyTag(preview.runnerUpParty)}</span></span>
        <span class="preview-bar" aria-hidden="true"><i data-party="${esc(preview.party)}" style="width:${win}%"></i><i data-party="${esc(preview.runnerUpParty)}" style="width:${lose}%"></i></span>
      </div>`;
    }
    return `<div class="election-preview"><span class="preview-upcoming">${esc(formatDate(preview.date))}${preview.note ? ` · ${esc(preview.note)}` : ""}</span></div>`;
  }

  const api = { filterElections, filterRaces, buildRaceIndex, electionPreview, formatDate, statusTone };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.FEAElectionLibrary = api;
  if (typeof document === "undefined") return;

  const state = { registry: null, live: null, raceIndex: null, raceIndexPromise: null };

  function electionRow(election) {
    const parts = dateParts(election.date);
    const date = parts ? `<strong>${parts.day}</strong><span>${parts.month} ${parts.year}</span>` : `<strong>—</strong><span>Date</span>`;
    const meta = [election.jurisdiction, election.typeLabel, election.seatLabel].filter(Boolean).join(" · ");
    const resultsLink = election.resultsRoute && election.resultsRoute !== election.route
      ? `<a class="library-link" href="${esc(election.resultsRoute)}">Board →</a>`
      : "";
    const preview = electionPreview(election, state.live);
    const actionLabel = election.liveOffice ? "Open →" : election.resultsAvailable ? "View →" : "Open →";
    return `<article class="election-row">
      <div class="election-date">${date}</div>
      <div class="election-main">
        <a class="election-title" href="${esc(election.route)}">${esc(election.name)} <span class="library-status" data-tone="${statusTone(election.status)}">${esc(election.statusLabel)}</span></a>
        <div class="election-meta">${esc(meta)}</div>
        ${previewHtml(preview)}
      </div>
      <div class="election-actions">
        <a class="library-btn library-btn-primary" href="${esc(election.route)}">${actionLabel}</a>
        ${resultsLink}
      </div>
    </article>`;
  }

  function renderElections() {
    const list = document.getElementById("library-list");
    const count = document.getElementById("library-count");
    if (!list || !state.registry) return;
    const filters = {
      year: document.getElementById("library-year")?.value || "all",
      type: document.getElementById("library-type")?.value || "all",
      geography: document.getElementById("library-geography")?.value || "all",
    };
    const query = document.getElementById("library-search")?.value || "";
    const matches = filterElections(state.registry, filters, query);
    if (count) count.textContent = `${matches.length} of ${(state.registry.elections || []).length}`;
    if (!matches.length) {
      list.innerHTML = `<p class="library-empty">No elections match these filters.</p>`;
    } else {
      const years = [...new Set(matches.map((election) => election.year))].sort((a, b) => b - a);
      list.innerHTML = years.map((year) => {
        const items = matches.filter((election) => election.year === year);
        return `<section class="library-year" aria-label="${year} elections">
          <div class="library-year-head"><h2>${year}</h2><span>${items.length} election${items.length === 1 ? "" : "s"}</span></div>
          <div class="library-list">${items.map(electionRow).join("")}</div>
        </section>`;
      }).join("");
    }
    renderRaceSearch(query);
  }

  function renderRaceSearch(query) {
    const section = document.getElementById("library-race-section");
    const list = document.getElementById("library-race-list");
    const count = document.getElementById("library-race-count");
    if (!section || !list) return;
    const trimmed = String(query || "").trim();
    if (trimmed.length < 2) { section.hidden = true; return; }
    section.hidden = false;
    if (!state.raceIndex) {
      list.innerHTML = `<p class="library-empty">Loading races…</p>`;
      if (!state.raceIndexPromise) state.raceIndexPromise = Promise.resolve(buildRaceIndex(state.registry, state.live)).then((index) => { state.raceIndex = index; });
      state.raceIndexPromise.then(() => {
        if ((document.getElementById("library-search")?.value || "").trim() === trimmed) renderRaceSearch(trimmed);
      });
      return;
    }
    const matches = filterRaces(state.raceIndex, trimmed);
    if (count) count.textContent = `${matches.length} race${matches.length === 1 ? "" : "s"}`;
    if (!matches.length) {
      list.innerHTML = `<p class="library-empty">No races match “${esc(trimmed)}”.</p>`;
      return;
    }
    const shown = matches.slice(0, 80);
    list.innerHTML = shown.map((race) => {
      const preview = race.winner
        ? `<span class="race-search-preview" data-party="${esc(race.party || "O")}"><strong>${esc(race.winner)}</strong> ${race.party ? partyTag(race.party) : ""}${race.margin ? `<span class="preview-party-text" data-party="${esc(race.party || "O")}">+${esc(race.margin)}</span>` : ""}</span>`
        : `<span class="race-search-preview is-upcoming">Upcoming</span>`;
      return `<a class="race-search-row" data-party="${esc(race.party || "O")}" href="${esc(race.route)}">
        <span class="race-search-main"><strong>${esc(race.title)}</strong><span>${esc(race.subtitle)}</span></span>
        ${preview}
        <em>Open →</em>
      </a>`;
    }).join("") + (matches.length > shown.length ? `<p class="library-note">First ${shown.length} of ${matches.length}. Narrow your search.</p>` : "");
  }

  function applyResultsTheme() {
    const theme = root.FEADeskTheme;
    if (!theme) return;
    const preset = theme.presets.find((item) => item.id === "fea-night") || theme.presets[0];
    theme.apply(preset, false);
  }

  async function init() {
    applyResultsTheme();
    const list = document.getElementById("library-list");
    try {
      const [registry, live] = await Promise.all([
        fetch("/data/elections/registry.json").then((response) => { if (!response.ok) throw new Error("registry"); return response.json(); }),
        fetch("/data/live-results.json").then((response) => (response.ok ? response.json() : null)).catch(() => null),
      ]);
      state.registry = registry;
      state.live = live;
    } catch (error) {
      if (list) list.innerHTML = `<p class="library-empty">The election registry could not be loaded.</p>`;
      return;
    }
    const years = [...new Set((state.registry.elections || []).map((election) => election.year))].sort((a, b) => b - a);
    const yearSelect = document.getElementById("library-year");
    if (yearSelect) yearSelect.innerHTML = `<option value="all">All years</option>${years.map((year) => `<option value="${year}">${year}</option>`).join("")}`;
    for (const id of ["library-search", "library-year", "library-type", "library-geography"]) {
      const node = document.getElementById(id);
      if (!node) continue;
      node.addEventListener(id === "library-search" ? "input" : "change", () => {
        if (id === "library-search") { clearTimeout(init.searchTimer); init.searchTimer = setTimeout(renderElections, 80); }
        else renderElections();
      });
    }
    renderElections();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(typeof window !== "undefined" ? window : globalThis);
