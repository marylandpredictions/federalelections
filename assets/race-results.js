/* Results experience: the national overview links every race to its own page,
   and race pages (/2026-results/<raceId>) lay the board's renderers out as a
   document instead of a floating window. Results, calls and map math are unchanged. */
(function (root) {
  const RACE_ID = /^(?:house|senate|governor)-[A-Z]{2}(?:-(?:\d{1,2}|AL))?(?:-runoff)?$/;
  const OFFICES = { house: "House", senate: "Senate", governor: "Governor" };
  const OFFICE_PLURAL = { house: "House", senate: "Senate", governor: "Governors" };
  const RUNOFF_SIBLINGS = ["house-LA-6-runoff", "house-LA-5-runoff"];

  function raceIdFromPath(pathname) {
    const match = String(pathname || "").match(/^\/2026-results\/([^/?#]+)\/?$/);
    let id = "";
    try { id = match ? decodeURIComponent(match[1]) : ""; } catch { id = ""; }
    return RACE_ID.test(id) ? id : "";
  }

  function isRunoffRaceId(id) {
    return String(id || "").endsWith("-runoff");
  }

  function raceUrl(id, view = {}) {
    const params = new URLSearchParams();
    for (const key of ["tab", "county", "lens"]) if (view[key]) params.set(key, view[key]);
    const query = params.toString();
    return `/2026-results/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
  }

  function officeUrl(office) {
    return OFFICES[office] ? `/2026-results?office=${office}` : "/2026-results";
  }

  function districtNumber(race) {
    return race.district === "AL" || race.district == null ? 0 : Number(race.district) || 0;
  }

  // Neighbouring races in the same office, ordered by state then district.
  function siblingRaces(races, id) {
    const ordered = [...(races || [])].sort((a, b) =>
      String(a.state).localeCompare(String(b.state)) || districtNumber(a) - districtNumber(b));
    const index = ordered.findIndex((race) => race.id === id);
    if (index < 0) return { previous: null, next: null };
    return { previous: ordered[index - 1] || null, next: ordered[index + 1] || null };
  }

  const api = { RACE_ID, raceIdFromPath, raceUrl, officeUrl, siblingRaces, isRunoffRaceId };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.FEARaceRoutes = api;
  if (typeof document === "undefined") return;

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (value) => Number(value || 0).toLocaleString("en-US");
  const pct = (value) => Number.isFinite(value) ? `${value.toFixed(1)}%` : "—";
  const signed = (value) => Number.isFinite(value) ? `${value >= 0 ? "D" : "R"} +${Math.abs(value).toFixed(1)}` : "—";
  const lastName = (name) => String(name || "").replace(/\s+(jr\.?|sr\.?|ii|iii|iv)$/i, "").trim().split(/\s+/).at(-1) || name;
  const stateName = (race) => (typeof STATE_NAMES !== "undefined" && STATE_NAMES[race.state]) || race.state;
  const raceTitle = (race) => {
    const base = root.FEAResultsUI?.raceLabel?.({ ...race, stateName: stateName(race) }) || race.id;
    return isRunoffRaceId(race?.id) ? `${base} runoff` : base;
  };
  const candidateColor = (candidate, peers) => root.FEADeskTheme?.candidateColor(candidate, peers) || "#8b93a5";
  const partyTag = (candidate) => root.FEAResultsUI?.partyTagHtml?.(candidate) || "";
  const ordered = (candidates) => (root.FEACandidateOrder?.orderCandidates || ((rows) => [...(rows || [])]))(candidates || []);
  const countyFips = (feature) => typeof featureCountyFipsForElectionNight === "function" ? featureCountyFipsForElectionNight(feature) : "";

  const body = document.body;
  const pathRace = raceIdFromPath(location.pathname);
  const isRacePage = body.classList.contains("race-page");
  const isNationalPage = body.classList.contains("national-page");
  const isRunoffPage = isRacePage && isRunoffRaceId(pathRace);
  if (isRunoffPage) body.classList.add("race-page-runoff");

  // Race pages carry the race in the path; the board reads views from the query.
  if (isRacePage && pathRace && root.FEANight?.parseView) {
    const parse = root.FEANight.parseView;
    root.FEANight.parseView = function (search) {
      const view = parse.call(this, search);
      if (search !== location.search) return view;
      const extra = new URLSearchParams(search).get("tab");
      return { ...view, office: pathRace.split("-")[0], race: pathRace, ...(extra === "probability" ? { tab: extra } : {}) };
    };
  }

  function nationalPage(Page) {
    const p = Page.prototype;
    const old = {
      restore: p.restoreNightView,
      select: p.selectRace,
      open: p.openDashboardRace,
      tooltip: p.showTooltip,
      init: p.init,
    };
    p.init = async function (...args) {
      const map = document.getElementById("election-map");
      map?.addEventListener("pointerdown", (event) => { this.lastPointerType = event.pointerType; }, true);
      map?.addEventListener("keydown", () => { this.lastPointerType = "keyboard"; }, true);
      document.addEventListener("click", (event) => {
        const preview = document.getElementById("race-preview-card");
        if (!preview || preview.hidden) return;
        if (event.target.closest("#race-preview-card") || event.target.closest("#election-map path")) return;
        this.closeRacePreview();
      });
      return old.init.apply(this, args);
    };
    // Links shared before race pages existed still open the right race.
    p.restoreNightView = async function (view = {}) {
      const linked = new URLSearchParams(location.search).get("race");
      if (view.race && linked === view.race) {
        location.replace(raceUrl(view.race, view));
        return;
      }
      const { race, county, tab, ...rest } = view;
      return old.restore.call(this, rest);
    };
    p.selectRace = async function (race) {
      if (!race) return;
      if (this.lastPointerType === "touch" && this.previewRaceId !== race.id) {
        this.lastPointerType = null;
        this.showRacePreview(race);
        return;
      }
      location.assign(raceUrl(race.id));
    };
    p.openDashboardRace = async function (id) {
      if (RACE_ID.test(String(id || ""))) location.assign(raceUrl(id));
    };
    p.showTooltip = function (event, html) {
      if (this.lastPointerType === "touch") return this.hideTooltip();
      const shape = event?.currentTarget;
      const raceShape = shape?.classList && !shape.classList.contains("county-result-shape");
      const hint = raceShape && String(html || "").trim() ? '<div class="election-map-tooltip-hint">Click for full results</div>' : "";
      return old.tooltip.call(this, event, String(html || "") + hint);
    };
    // Touch has no hover: the first tap pins this preview, a second tap or the link opens the race.
    p.showRacePreview = function (race) {
      let card = document.getElementById("race-preview-card");
      if (!card) {
        card = document.createElement("aside");
        card.id = "race-preview-card";
        card.className = "race-preview-card";
        card.setAttribute("aria-live", "polite");
        document.querySelector(".election-map-shell")?.append(card);
      }
      const note = typeof this.comparisonTooltipNote === "function" ? this.comparisonTooltipNote(race) : "";
      const preview = typeof tooltipMarkup === "function" ? tooltipMarkup(race, raceTitle(race), note) : `<strong>${esc(raceTitle(race))}</strong>`;
      card.innerHTML = `<button type="button" class="race-preview-close" aria-label="Close preview">×</button>${preview}<a class="race-preview-link" href="${esc(raceUrl(race.id))}">View full results</a>`;
      card.querySelector(".race-preview-close").onclick = () => this.closeRacePreview();
      card.hidden = false;
      this.previewRaceId = race.id;
      this.hideTooltip();
    };
    p.closeRacePreview = function () {
      const card = document.getElementById("race-preview-card");
      if (card) card.hidden = true;
      this.previewRaceId = null;
    };
  }

  function racePage(Page) {
    const p = Page.prototype;
    const raceId = pathRace;
    const runoffPage = isRunoffRaceId(raceId);
    const old = {
      init: p.init,
      restore: p.restoreNightView,
      select: p.selectRace,
      mode: p.switchMode,
      focused: p.renderFocusedRace,
      controls: p.addZoomControls,
      county: p.renderCountyDetailMap,
      lock: p.lockCounty,
      extent: p.mapExtent,
      map: p.renderMap,
      data: p.loadData,
      detail: p.loadLiveRaceDetail,
      countyFeatures: p.loadCountyFeatures,
      refresh: p.refreshResults,
    };
    const raceType = raceId.split("-")[0];
    const raceState = raceId.split("-")[1] || "";
    const statewide = raceType === "senate" || raceType === "governor";
    const noop = function () {};
    for (const name of ["positionFocusPanelForRace", "setPanelSize", "savePanelSize", "restorePanelSize", "resetPanelSize", "keepFocusedPanelInView", "hideFocusPanel"])
      p[name] = noop;
    p.transformWithPanelClearance = (transform) => transform;
    p.mapExtent = function (width, height) {
      if (!this.raceReady && !this.currentRace) return old.extent.call(this, width, height);
      return [[18, 18], [width - 18, height - 18]];
    };

    p.init = async function (...args) {
      if (!raceId) {
        renderMissing();
        return;
      }
      this.bindRacePage();
      this.racePrefetch = old.detail.call(this, raceId);
      return old.init.apply(this, args);
    };
    // The race detail and county shapes load in parallel with the board instead of after it.
    p.loadLiveRaceDetail = function (id) {
      if (id === raceId && this.racePrefetch) {
        const pending = this.racePrefetch;
        this.racePrefetch = null;
        return pending;
      }
      return old.detail.call(this, id);
    };
    p.loadCountyFeatures = function (state) {
      const key = String(state || this.currentRace?.state || "");
      this.countyFeatureRequests ||= new Map();
      if (!this.countyFeatureRequests.has(key))
        this.countyFeatureRequests.set(key, Promise.resolve(old.countyFeatures.call(this, state)).finally(() => this.countyFeatureRequests.delete(key)));
      return this.countyFeatureRequests.get(key);
    };
    p.loadData = async function (...args) {
      const result = await old.data.apply(this, args);
      if (runoffPage) {
        const detail = await this.loadLiveRaceDetail(raceId);
        if (!detail) {
          renderMissing();
          return result;
        }
        const normalize = typeof normalizeElectionRace === "function"
          ? normalizeElectionRace
          : (race) => race;
        const geography = this.districtGeography?.districts || {};
        const siblings = [];
        for (const id of RUNOFF_SIBLINGS) {
          const row = id === raceId ? detail : await this.loadLiveRaceDetail(id);
          if (!row) continue;
          const race = normalize(row);
          const geo = geography[root.FEAResultsUI?.districtId?.(race)];
          if (geo?.currentComparable) race.geometryId = geo.geometryId;
          if (geo && !geo.currentComparable) race.geometryReviewRequired = true;
          race.watch = this.watchlist?.get?.(id);
          siblings.push(race);
        }
        this.runoffRaces = siblings;
        this.dataByMode.house = siblings.filter((race) => race.type === "house");
        this.dataByMode.senate = [];
        this.dataByMode.governor = [];
        this.liveRaceIndex = siblings;
        this.callTracker?.observe?.(siblings);
      }
      if (statewide && raceState !== "AK") this.loadCountyFeatures(raceState).catch(() => {});
      return result;
    };
    // A statewide race page never shows the national map, so skip drawing it before the county map.
    p.renderMap = async function (...args) {
      if (statewide && !this.raceReady) {
        const container = document.getElementById("election-map");
        if (container && !container.querySelector("svg")) container.innerHTML = '<div class="election-map-loading">Loading map…</div>';
        await Promise.all([this.loadResultStateFeatures(), this.loadHighwayFeatures()]);
        this.stateFeatures = this.resultStateFeatures || this.stateFeatures;
        return;
      }
      return old.map.apply(this, args);
    };
    p.restoreNightView = async function (view = {}) {
      const race = this.findDeskRace(raceId);
      if (!race) {
        renderMissing();
        this.raceReady = true;
        return;
      }
      const tab = view.tab || new URLSearchParams(location.search).get("tab");
      if (["trends", "probability", "demographics"].includes(tab)) this.raceAnalysisTab = tab;
      await old.restore.call(this, { ...view, office: race.type, race: race.id });
      this.raceReady = true;
      if (this.currentRace?.id === race.id && this.pastMarginRace !== race.id) {
        this.pastMarginRace = race.id;
        this.renderFocusedRace(this.currentRace);
      }
      document.body.classList.add("race-page-ready");
    };
    p.selectRace = function (race, ...args) {
      if (this.raceReady && race && race.id !== raceId) {
        if (runoffPage && !isRunoffRaceId(race.id)) return Promise.resolve();
        location.assign(raceUrl(race.id));
        return Promise.resolve();
      }
      return old.select.call(this, race, ...args);
    };
    p.openDashboardRace = async function (id) {
      if (id === raceId) {
        document.getElementById("race-page-head")?.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (runoffPage && !isRunoffRaceId(id)) return;
      if (RACE_ID.test(String(id || ""))) location.assign(raceUrl(id));
    };
    p.switchMode = function (mode, ...args) {
      // Runoff pages are standalone — do not jump into the national board.
      if (runoffPage) return Promise.resolve();
      if (this.raceReady) {
        location.assign(officeUrl(mode));
        return Promise.resolve();
      }
      return old.mode.call(this, mode, ...args);
    };
    p.clearFocus = function () {
      this.hideTooltip();
      if (this.lockedCounty) {
        this.lockCounty(this.lockedCounty);
        return;
      }
      if (this.detailMapActive) this.focusRenderedSelection(".county-result-shape", { pad: 28 });
    };
    p.addZoomControls = function (...args) {
      const result = old.controls.apply(this, args);
      const toolbar = document.getElementById("race-map-toolbar");
      const controls = document.querySelector("#election-map .election-map-controls");
      if (toolbar && controls) toolbar.replaceChildren(controls);
      return result;
    };
    p.renderCountyDetailMap = function (...args) {
      const result = old.county.apply(this, args);
      this.viewport?.selectAll(".county-result-shape")
        .on("mouseenter.race-page", (event, feature) => this.highlightCounty(countyFips(feature), "map"))
        .on("mouseleave.race-page", () => this.highlightCounty(null, "map"));
      return result;
    };
    p.lockCounty = function (fips, ...args) {
      const result = old.lock.call(this, fips, ...args);
      if (this.lockedCounty && this.lockedCountySource === "map") this.scrollCountyRowIntoView = true;
      this.lockedCountySource = null;
      const race = this.currentRace, county = this.lockedCounty;
      if (race) {
        this.renderRaceResults(race);
        this.renderRaceCounties(race);
      }
      if (race && county)
        this.loadCountyHistory(race, county).then(() => {
          if (this.currentRace?.id === race.id && this.lockedCounty === county) {
            this.renderRaceResults(race);
            this.renderRaceCounties(race);
          }
        }).catch(() => {});
      return result;
    };

    p.renderFocusedRace = function (race) {
      if (!race || race.id !== raceId) return;
      const tab = this.focusedPanelTab;
      if (["trends", "probability", "demographics"].includes(tab)) this.raceAnalysisTab = tab;
      let next = this.raceAnalysisTab || "trends";
      if (next === "probability" && (this.lockedCounty || this.isLabPage ||
          (race.electionDate !== "2026-11-03" && !String(race.id || "").endsWith("-runoff")))) next = "trends";
      this.focusedPanelTab = next;
      old.focused.call(this, race);
      this.focusedPanelTab = next;
      this.renderRaceHeader(race);
      this.renderRaceResults(race);
      this.renderRaceCounties(race);
      this.syncRaceUrl();
    };

    p.bindRacePage = function () {
      if (runoffPage) {
        const menu = document.getElementById("board-menu");
        if (menu) menu.innerHTML = `<a href="/">Return to main site</a><a href="/2026-results/house-LA-6-runoff">LA-6 runoff</a><a href="/2026-results/house-LA-5-runoff">LA-5 runoff</a>`;
        for (const tab of document.querySelectorAll(".election-mode-toggle [data-mode]")) {
          tab.setAttribute("aria-disabled", "true");
          tab.tabIndex = -1;
        }
      }
      const section = document.getElementById("race-county-section");
      const unlockCounty = (event) => {
        if (!event.target.closest("[data-unlock-county]")) return false;
        if (this.lockedCounty) this.lockCounty(this.lockedCounty);
        return true;
      };
      document.getElementById("race-results-card")?.addEventListener("click", (event) => {
        unlockCounty(event);
      });
      section?.addEventListener("click", (event) => {
        const sort = event.target.closest("[data-county-sort-key]");
        if (sort) {
          const key = sort.dataset.countySortKey;
          this.countyTableSort = this.countyTableSort?.key === key
            ? { key, dir: -this.countyTableSort.dir }
            : { key, dir: key === "name" ? 1 : -1 };
          this.countyPage = 0;
          this.renderRaceCounties(this.currentRace);
          return;
        }
        const page = event.target.closest("[data-county-page]");
        if (page) {
          this.countyPage = (this.countyPage || 0) + (page.dataset.countyPage === "next" ? 1 : -1);
          this.renderRaceCounties(this.currentRace);
          const wrap = section.querySelector(".race-county-table-wrap");
          if (wrap) wrap.scrollTop = 0;
          return;
        }
        if (unlockCounty(event)) return;
        const row = event.target.closest("[data-county-fips]");
        if (row) this.lockCounty(row.dataset.countyFips);
      });
      section?.addEventListener("keydown", (event) => {
        const row = event.target.closest("tr[data-county-fips]");
        if (row && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          this.lockCounty(row.dataset.countyFips);
        }
      });
      section?.addEventListener("input", (event) => {
        if (!event.target.matches("#race-county-search")) return;
        this.countyQuery = event.target.value;
        this.countyPage = 0;
        this.renderRaceCounties(this.currentRace);
      });
      if (section && typeof ResizeObserver === "function") {
        let lastHeight = 0;
        new ResizeObserver(() => {
          const height = Math.round(section.clientHeight);
          if (Math.abs(height - lastHeight) < 2) return;
          lastHeight = height;
          cancelAnimationFrame(this.countyResizeFrame);
          this.countyResizeFrame = requestAnimationFrame(() => {
            if (this.currentRace && section.dataset.raceKey) this.renderRaceCounties(this.currentRace);
          });
        }).observe(section);
      }
      section?.addEventListener("mouseover", (event) => {
        const row = event.target.closest("tr[data-county-fips]");
        this.highlightCounty(row?.dataset.countyFips || null, "table");
      });
      section?.addEventListener("mouseleave", () => this.highlightCounty(null, "table"));
      document.getElementById("election-map")?.addEventListener("click", (event) => {
        if (event.target.closest(".county-result-shape")) this.lockedCountySource = "map";
      }, true);
      document.getElementById("race-share")?.addEventListener("click", async () => {
        const url = new URL(raceUrl(raceId, this.raceView()), location.origin).href;
        const status = document.getElementById("race-share-status");
        try {
          await navigator.clipboard.writeText(url);
          if (status) status.textContent = "Link copied";
        } catch {
          if (status) status.textContent = url;
        }
        setTimeout(() => { if (status) status.textContent = ""; }, 4000);
      });
    };

    p.raceView = function () {
      return {
        ...(this.raceAnalysisTab && this.raceAnalysisTab !== "trends" ? { tab: this.raceAnalysisTab } : {}),
        ...(this.lockedCounty ? { county: this.lockedCounty } : {}),
        ...(this.comparisonMode && this.comparisonMode !== "live" ? { lens: this.comparisonMode } : {}),
      };
    };
    p.syncRaceUrl = function () {
      if (!this.raceReady) return;
      const next = raceUrl(raceId, this.raceView());
      if (next !== location.pathname + location.search) history.replaceState(null, "", next);
    };

    p.highlightCounty = function (fips, from) {
      if (from !== "map")
        this.viewport?.selectAll(".county-result-shape").classed("is-county-hover", (feature) => Boolean(fips) && countyFips(feature) === fips);
      if (from !== "table")
        for (const row of document.querySelectorAll("#race-county-table tr[data-county-fips]"))
          row.classList.toggle("is-county-hover", Boolean(fips) && row.dataset.countyFips === fips);
    };

    p.startRaceLiveClock = function () {
      const tick = () => {
        const node = document.getElementById("race-page-now");
        if (!node?.isConnected) return;
        const now = new Date();
        node.dateTime = now.toISOString();
        node.textContent = now.toLocaleString("en-US", {
          timeZone: "America/New_York",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        }) + " ET";
      };
      tick();
      if (this._raceClockTimer) return;
      this._raceClockTimer = setInterval(tick, 1000);
      if (!this._raceClockVisibilityBound) {
        this._raceClockVisibilityBound = true;
        document.addEventListener("visibilitychange", () => {
          if (document.hidden) {
            clearInterval(this._raceClockTimer);
            this._raceClockTimer = null;
          } else if (document.getElementById("race-page-now")) {
            this.startRaceLiveClock();
          }
        });
      }
    };

    p.softRefreshRacePageDetail = async function () {
      if (!this.currentRace || this.currentRace.id !== raceId || this.raceSoftRefreshBusy) return;
      this.raceSoftRefreshBusy = true;
      try {
        const previous = this.liveRaceDetails?.get(raceId);
        const detail = await old.detail.call(this, raceId);
        if (!detail?.id || this.currentRace?.id !== raceId) return;
        const fingerprint = (row) => [
          row?.version || "",
          row?.lastUpdated || row?.updatedAt || "",
          root.FEADesk?.total?.(row) || 0,
          (row?.candidates || []).map((c) => `${c.name}:${c.votes || 0}`).join("|"),
          row?.expectedVotePercent ?? row?.estimatedVoteReporting ?? "",
        ].join("·");
        if (previous && fingerprint(previous) === fingerprint(detail)) return;
        const y = window.scrollY;
        this.liveRaceDetails?.set(raceId, detail);
        const race = this.currentRace;
        Object.assign(race, {
          candidates: detail.candidates,
          lastUpdated: detail.lastUpdated,
          updatedAt: detail.updatedAt,
          expectedVotePercent: detail.expectedVotePercent,
          estimatedVoteReporting: detail.estimatedVoteReporting,
          reportingPercent: detail.reportingPercent,
          version: detail.version,
          detailVersion: detail.detailVersion,
          calls: detail.calls || race.calls,
          counties: detail.counties?.length ? detail.counties : previous?.counties || race.counties,
          voteHistory: detail.voteHistory || previous?.voteHistory || race.voteHistory,
        });
        if (Array.isArray(this.liveRaceIndex)) {
          const index = this.liveRaceIndex.findIndex((row) => row.id === raceId);
          if (index >= 0) this.liveRaceIndex[index] = race;
        }
        if (runoffPage && Array.isArray(this.dataByMode?.house)) {
          const index = this.dataByMode.house.findIndex((row) => row.id === raceId);
          if (index >= 0) this.dataByMode.house[index] = race;
        }
        this._raceUpdatePulse = true;
        this.renderFocusedRace(race);
        this._raceUpdatePulse = false;
        requestAnimationFrame(() => {
          if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
        });
      } finally {
        this.raceSoftRefreshBusy = false;
      }
    };

    p.refreshResults = async function (...args) {
      if (typeof old.refresh === "function") await old.refresh.apply(this, args);
      await this.softRefreshRacePageDetail();
    };

    p.renderRaceHeader = function (race) {
      const data = this.panelData(race);
      const name = raceTitle(race);
      const office = OFFICES[race.type] || "Race";
      document.title = `${name} results | Federal Elections Analysis`;
      const kicker = document.getElementById("race-page-kicker");
      if (kicker) {
        kicker.innerHTML = runoffPage
          ? `<a href="/">Home</a><span aria-hidden="true">/</span><a href="/elections">Election Library</a><span aria-hidden="true">/</span><span>Louisiana runoffs</span><span aria-hidden="true">/</span><span>${esc(stateName(race))} ${esc(String(race.district))}</span>`
          : `<a href="/elections">Election Library</a><span aria-hidden="true">/</span><a href="/elections/2026/${esc(race.type)}">2026 ${esc(OFFICE_PLURAL[race.type] || office)}</a><span aria-hidden="true">/</span><span>${esc(stateName(race))}</span>`;
      }
      const heading = document.getElementById("race-page-title");
      if (heading) heading.textContent = name;
      const call = data.calls?.[0];
      const total = root.FEADesk?.total?.(data) || 0;
      const reporting = data.expectedVotePercent ?? data.estimatedVoteReporting;
      const leader = ordered(data.candidates)[0];
      const winner = call && data.candidates?.find((c) => c.name === call.candidate);
      const watch = root.FEAResultsUI?.watchLabel?.(race.watch) || "";
      const status = document.getElementById("race-page-status");
      if (status) {
        const state = call ? "called" : total ? "counting" : "awaiting";
        const label = call
          ? `FEA projects ${esc(call.candidate)} ${winner ? partyTag(winner) : ""}`
          : total
            ? `Counting${leader ? ` · ${esc(leader.name)} leads` : ""}`
            : "Awaiting results";
        const liveFresh = this._raceUpdatePulse ? " is-fresh" : "";
        const now = new Date();
        const nowLabel = now.toLocaleString("en-US", {
          timeZone: "America/New_York",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          second: "2-digit",
        }) + " ET";
        status.dataset.state = state;
        status.innerHTML = `<span class="race-live-cluster"><span class="race-live-badge${liveFresh}" title="Results update automatically"><i class="race-live-dot" aria-hidden="true"></i>Live</span><span class="race-live-clock" title="Page clock · still checking for new batches"><span class="race-live-clock-label">Checking</span><time id="race-page-now" datetime="${esc(now.toISOString())}">${esc(nowLabel)}</time></span></span><span class="race-status-pill">${call ? "✓ " : ""}${label}</span>${Number.isFinite(reporting) && total ? `<span class="race-status-reporting"><b>${pct(reporting)}</b> expected vote in<i style="--reporting:${Math.max(0, Math.min(100, reporting))}%"></i></span>` : ""}${watch ? `<span class="race-status-watch">${esc(watch)}</span>` : ""}`;
        this.startRaceLiveClock();
      }
      const siblings = runoffPage
        ? (this.runoffRaces || this.dataByMode?.house || [])
        : this.dataByMode?.[race.type];
      const { previous, next } = siblingRaces(siblings, race.id);
      const nav = document.getElementById("race-page-siblings");
      if (nav) {
        nav.innerHTML = runoffPage
          ? `${previous ? `<a href="${esc(raceUrl(previous.id))}" rel="prev">‹ ${esc(raceTitle(previous))}</a>` : ""}<a href="/">Home</a>${next ? `<a href="${esc(raceUrl(next.id))}" rel="next">${esc(raceTitle(next))} ›</a>` : ""}`
          : `${previous ? `<a href="${esc(raceUrl(previous.id))}" rel="prev">‹ ${esc(raceTitle(previous))}</a>` : ""}<a href="${officeUrl(race.type)}">All ${esc(OFFICE_PLURAL[race.type] || office)} races</a>${next ? `<a href="${esc(raceUrl(next.id))}" rel="next">${esc(raceTitle(next))} ›</a>` : ""}`;
      }
    };

    p.renderRaceResults = function (race) {
      const card = document.getElementById("race-results-card");
      if (!card) return;
      const data = this.panelData(race);
      const county = this.lockedCounty
        ? (data.counties || []).find((row) => String(row.fips) === String(this.lockedCounty))
        : null;
      const scopeKey = county ? `county:${county.fips}` : `race:${race.id}`;
      const scopeChanged = this.raceResultsScopeKey && this.raceResultsScopeKey !== scopeKey;
      this.raceResultsScopeKey = scopeKey;
      const oldNumbers = new Map([...card.querySelectorAll("[data-number]")].map((node) => [node.dataset.number, node.textContent]));
      const oldBars = new Map([...card.querySelectorAll("[data-bar-id]")].map((node) => [node.dataset.barId, node.style.width]));
      const advancedOpen = card.querySelector(".desk-advanced")?.open;
      const polling = !county && this.pollingReference?.races?.[race.id];
      const pollingNote = polling && polling.candidates.every((c) => race.candidates?.some((k) => k.name === c.name))
        ? `<aside class="desk-polling-reference"><a href="https://votehub.com/polls/api/" target="_blank" rel="noopener">Race-wide polling reference · VoteHub data</a><strong>${esc(polling.candidates.map((c) => `${c.name} ${c.percent.toFixed(1)}%`).join(" · "))}</strong><small>${esc(`${this.pollingReference.label || "FEA race-poll aggregate"} · ${polling.effectivePollsters || polling.pollCount} pollsters · latest poll ${polling.latestPoll} · as of ${this.pollingReference.asOf}. Not a prediction.`)}</small></aside>`
        : "";
      const geometry = !county && race.geometryReviewRequired ? '<p class="desk-geometry-warning">Current district boundaries are unavailable. Historical district comparisons are paused.</p>' : "";
      const title = county
        ? `<h2 class="race-section-title">${esc(county.name)} <button type="button" class="race-clear-county" data-unlock-county>Full race results</button></h2>`
        : `<h2 class="race-section-title">Results</h2>`;
      const body = county ? this.countyMarkup(data, county) : this.resultsMarkup(data);
      card.innerHTML = `${title}${geometry}${body}${pollingNote}`;
      card.classList.toggle("is-county-scope", Boolean(county));
      if (scopeChanged && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        card.classList.remove("is-results-swap");
        void card.offsetWidth;
        card.classList.add("is-results-swap");
      }
      if (advancedOpen) card.querySelector(".desk-advanced")?.setAttribute("open", "");
      for (const node of card.querySelectorAll("[data-number]")) {
        const before = oldNumbers.get(node.dataset.number);
        if (before !== undefined && before !== node.textContent) node.classList.add("number-updated");
      }
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        for (const bar of card.querySelectorAll("[data-bar-id]")) {
          const target = bar.style.width, before = oldBars.get(bar.dataset.barId);
          if (before && before !== target) {
            bar.style.width = before;
            requestAnimationFrame(() => (bar.style.width = target));
          }
        }
    };

    const sameCandidate = (a, b) => {
      if (!a || !b) return false;
      const keys = (c) => [c.name, c.id].filter(Boolean);
      if (keys(a).some((key) => keys(b).includes(key))) return true;
      return lastName(a.name) === lastName(b.name) && String(a.party || "") === String(b.party || "");
    };

    p.countyRows = function (race, data) {
      const baselines = race.type !== "house" ? this.comparisonData?.get("pres-2024:county")?.rows : null;
      const baselineByFips = new Map((baselines || []).map((row) => [String(row.fips), row]));
      const featured = ordered(data.candidates).slice(0, 2);
      return (data.counties || []).map((county) => {
        const total = root.FEADesk.voteDenominator(county);
        const candidates = ordered(county.candidates);
        const [first, second] = candidates;
        const baseline = baselineByFips.get(String(county.fips)) || null;
        const metrics = root.FEADesk.metrics(county, null, baseline);
        const shareOf = (candidate) => {
          const match = (county.candidates || []).find((c) => sameCandidate(c, candidate));
          return total > 0 && match ? (Number(match.votes) || 0) / total * 100 : null;
        };
        return {
          county,
          fips: String(county.fips),
          name: county.name || String(county.fips),
          total,
          reporting: Number.isFinite(county.estimatedVoteReporting) ? county.estimatedVoteReporting : null,
          leader: total > 0 ? first : null,
          lead: total > 0 && first ? ((Number(first.votes) || 0) - (Number(second?.votes) || 0)) / total * 100 : null,
          shares: featured.map(shareOf),
          baseline: baseline ? root.FEAResultsUI.margin(baseline) : null,
          shift: metrics.shift,
        };
      });
    };

    p.renderRaceCounties = function (race) {
      const section = document.getElementById("race-county-section");
      if (!section || !race) return;
      const data = this.panelData(race);
      const unit = data.localReporting
        ? { title: "Town and city results", one: "town or city", column: "Town / city", search: "Search towns and cities" }
        : data.districtReporting
          ? { title: "State House district results", one: "district", column: "District", search: "Search districts" }
          : { title: "County results", one: "county", column: "County", search: "Search counties" };
      if (!data.counties?.length) {
        section.dataset.raceKey = "";
        section.innerHTML = `<h2 class="race-section-title">${esc(unit.title)}</h2><p class="desk-hint">${esc(unit.title)} are not available for this race yet.</p>`;
        return;
      }
      const key = `${race.id}:${unit.one}`;
      if (section.dataset.raceKey !== key) {
        section.dataset.raceKey = key;
        section.innerHTML = `<div class="race-county-head"><h2 class="race-section-title">${esc(unit.title)}</h2><label class="race-county-search"><span class="board-sr-only">${esc(unit.search)}</span><input id="race-county-search" type="search" placeholder="${esc(unit.search)}" autocomplete="off" value="${esc(this.countyQuery || "")}"></label><small id="race-county-count" role="status"></small></div><div id="race-county-detail"></div><div class="race-county-table-wrap"><table id="race-county-table" class="race-county-table"></table></div><nav class="race-county-pager" aria-label="${esc(unit.title)} pages" hidden></nav>`;
      }
      const featured = ordered(data.candidates).slice(0, 2);
      const rows = this.countyRows(race, data);
      const hasBaseline = rows.some((row) => row.baseline !== null);
      const hasShift = rows.some((row) => Number.isFinite(row.shift));
      const query = String(this.countyQuery || "").trim().toLowerCase();
      const visible = query ? rows.filter((row) => row.name.toLowerCase().includes(query)) : rows;
      const sort = this.countyTableSort || { key: "votes", dir: -1 };
      const value = (row) => sort.key === "name" ? row.name
        : sort.key === "lead" ? row.lead
          : sort.key === "reporting" ? row.reporting
            : sort.key === "baseline" ? row.baseline
              : sort.key === "shift" ? row.shift
                : /^share-\d$/.test(sort.key) ? row.shares[Number(sort.key.slice(6))]
                  : row.total;
      visible.sort((a, b) => {
        const x = value(a), y = value(b);
        if (sort.key === "name") return x.localeCompare(y) * sort.dir;
        const missing = (x === null || !Number.isFinite(x)) - (y === null || !Number.isFinite(y));
        return missing || ((x - y) * sort.dir) || a.name.localeCompare(b.name);
      });
      const header = (label, sortKey, className = "") => {
        const active = sort.key === sortKey;
        return `<th scope="col" class="${className}" aria-sort="${active ? (sort.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-county-sort-key="${sortKey}">${label}${active ? `<span aria-hidden="true">${sort.dir > 0 ? " ▲" : " ▼"}</span>` : ""}</button></th>`;
      };
      const table = document.getElementById("race-county-table");
      const headRow = `<thead><tr>${header(esc(unit.column), "name", "is-name")}${header("Leader", "lead")}${featured.map((c, i) => header(`${esc(lastName(c.name))} ${partyTag(c)}`, `share-${i}`, "is-share")).join("")}${header("Votes", "votes")}${header("Expected in", "reporting", "is-reporting")}${hasBaseline ? header("2024 pres.", "baseline", "is-history") : ""}${hasShift ? header("Shift", "shift", "is-history") : ""}</tr></thead>`;
      const bodyRows = (list) => list.map((row) => {
        const selected = row.fips === this.lockedCounty;
        const color = row.leader ? candidateColor(data.candidates?.find((c) => sameCandidate(c, row.leader)) || row.leader, data.candidates) : "";
        return `<tr data-county-fips="${esc(row.fips)}" tabindex="0" aria-selected="${selected}" class="${selected ? "is-selected" : ""}"><th scope="row" class="is-name">${esc(row.name)}</th><td class="is-leader">${row.leader ? `<span class="race-county-swatch" style="background:${color}"></span>${esc(lastName(row.leader.name))} <b>+${row.lead.toFixed(1)}</b>` : '<span class="is-muted">Awaiting</span>'}</td>${row.shares.map((share) => `<td class="is-share">${pct(share)}</td>`).join("")}<td>${row.total ? fmt(row.total) : "—"}</td><td class="is-reporting">${row.reporting !== null ? `${Math.round(row.reporting)}%` : "—"}</td>${hasBaseline ? `<td class="is-history">${signed(row.baseline)}</td>` : ""}${hasShift ? `<td class="is-history">${signed(row.shift)}</td>` : ""}</tr>`;
      }).join("");
      table.innerHTML = `${headRow}<tbody>${bodyRows(visible) || `<tr><td colspan="9" class="is-muted">No ${esc(unit.one)} matches “${esc(query)}”.</td></tr>`}</tbody>`;
      const wrap = section.querySelector(".race-county-table-wrap");
      const pager = section.querySelector(".race-county-pager");
      let pageSize = visible.length || 1;
      if (pager) pager.hidden = true;
      if (wrap && pager && wrap.scrollHeight > wrap.clientHeight + 1) {
        pager.hidden = false;
        const headHeight = table.tHead?.offsetHeight || 0;
        const rowHeight = table.tBodies[0]?.rows[0]?.offsetHeight || 34;
        pageSize = Math.max(5, Math.floor((wrap.clientHeight - headHeight) / rowHeight));
      }
      const pages = Math.max(1, Math.ceil(visible.length / pageSize));
      if (this.scrollCountyRowIntoView && this.lockedCounty) {
        const index = visible.findIndex((row) => row.fips === this.lockedCounty);
        if (index >= 0) this.countyPage = Math.floor(index / pageSize);
      }
      this.countyPage = Math.min(Math.max(0, this.countyPage || 0), pages - 1);
      if (pages > 1) {
        const start = this.countyPage * pageSize;
        const end = Math.min(visible.length, start + pageSize);
        table.tBodies[0].innerHTML = bodyRows(visible.slice(start, end));
        pager.innerHTML = `<button type="button" data-county-page="prev" ${this.countyPage === 0 ? "disabled" : ""} aria-label="Previous page">‹ Prev</button><span>${start + 1}–${end} of ${visible.length}</span><button type="button" data-county-page="next" ${this.countyPage >= pages - 1 ? "disabled" : ""} aria-label="Next page">Next ›</button>`;
      } else if (pager) {
        pager.hidden = true;
        pager.innerHTML = "";
      }
      const count = document.getElementById("race-county-count");
      if (count) count.textContent = query ? `${visible.length} of ${rows.length}` : `${rows.length} reporting units`;
      const detail = document.getElementById("race-county-detail");
      const county = this.lockedCounty && data.counties.find((c) => String(c.fips) === this.lockedCounty);
      if (detail) {
        // County results live in the primary results panel when selected.
        detail.hidden = true;
        detail.innerHTML = "";
      }
      if (this.scrollCountyRowIntoView) {
        this.scrollCountyRowIntoView = false;
        const row = table.querySelector("tr.is-selected");
        if (wrap && row) wrap.scrollTop = Math.max(0, row.offsetTop - wrap.clientHeight / 2);
      }
    };
  }

  function renderMissing() {
    document.body.classList.add("race-page-missing");
    const heading = document.getElementById("race-page-title");
    if (heading) heading.textContent = "Race not found";
    const status = document.getElementById("race-page-status");
    if (status) status.innerHTML = '<span class="race-status-pill">This race is not on the 2026 results board.</span> <a href="/2026-results">Go to the national results</a>';
    document.title = "Race not found | Federal Elections Analysis";
  }

  root.FEAResultsExperience = function (Page) {
    if (isRacePage) racePage(Page);
    else if (isNationalPage) nationalPage(Page);
  };
})(typeof window !== "undefined" ? window : globalThis);
