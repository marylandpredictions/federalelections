/* Dashboard extensions reuse the existing map, race-detail and resize systems. */
window.FEAEnhanceBoard = function (Page) {
  const p = Page.prototype,
    original = {
      init: p.init,
      loadData: p.loadData,
      selectRace: p.selectRace,
      bindEvents: p.bindEvents,
      renderCounty: p.renderCountyDetailMap,
      seedLabDetail: p.seedLabDetail,
      comparisonColorForRace: p.comparisonColorForRace,
      comparisonColorForCounty: p.comparisonColorForCounty,
      addZoomControls: p.addZoomControls,
    };
  const esc = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  const fmt = (value) =>
    value === null || value === undefined
      ? "—"
      : Number(value).toLocaleString("en-US");
  const percent = (value) =>
    value === null || value === undefined
      ? "—"
      : `${Number(value).toFixed(1)}%`;
  const signed = (value) =>
    value === null || !Number.isFinite(value)
      ? "—"
      : `${value >= 0 ? "D" : "R"} +${Math.abs(value).toFixed(1)}`;
  const title = (race) =>
    FEAResultsUI.raceLabel({ ...race, stateName: STATE_NAMES[race.state] });
  const party = (c) => c?.partyCode || c?.party || "";
  const color = (c) =>
    window.FEADeskTheme?.candidateColor(c) || (party(c) === "D" ? "#2785ed" : party(c) === "R" ? "#e74757" : "#9a78d7");
  const time = (value) =>
    value && Number.isFinite(Date.parse(value))
      ? new Date(value).toLocaleString("en-US", {
          timeZone: "America/New_York",
          month: "short",
          day: "numeric",
          year: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }) + " ET"
      : "";
  const projectionSource = () => "FEA";
  const requestDeadline = () => {
    if(typeof AbortController==='undefined')return {signal:undefined,clear(){}};
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
    return {signal:controller.signal,clear:()=>clearTimeout(timer)};
  };
  p.init = async function () {
    this.events = new EventTarget();
    let storage;try{storage=sessionStorage;}catch{}
    this.callTracker = new FEADesk.CallTracker(storage,this.isLabPage&&this.query.get('live')!=='true'?'fea-lab-call-events-v1':'fea-public-call-events-v1');
    this.countyGeometries = new Map();
    this.lockedCounty = null;
    this.alertQueue = [];
    this.chartMode = "margin";
    this.events.addEventListener("call-change", (event) => {
      this.queueProjection(event.detail);
      this.pulseRace(event.detail.race);
    });
    await original.init.call(this);
    this.initLabDesk();
    new ResizeObserver(() => {
      this.positionDeskControls();
      if (this.focusedPanelTab === "trends") this.renderTrendChart();
      if (this.focusedPanelTab === "probability") this.renderProbabilityPanel();
    }).observe(document.getElementById("focused-race-panel"));
    // FEACompleteBoard's fea-desk-theme handler already refreshes fills.
  };
  p.loadLiveResultsSummary = p.loadLiveResultsSummary || async function () {
    return (
      (await this.safeJson("/api/live-results")) ||
      (await this.safeJson("/data/live-results.json")) ||
      (await this.safeJson("data/live-results.json"))
    );
  };
  p.loadLiveRaceDetail = p.loadLiveRaceDetail || async function (id) {
    if (!id) return null;
    return (
      (await this.safeJson(`/api/live-results/race?id=${encodeURIComponent(id)}`)) ||
      (await this.safeJson(`/data/live-results-races/${encodeURIComponent(id)}.json`)) ||
      (await this.safeJson(`data/live-results-races/${encodeURIComponent(id)}.json`))
    );
  };
  p.loadData = async function () {
    // Manifest is small; heavy resources stay lazy.
    const [assets, live, watchlist, comparisons] = await Promise.all([
      this.safeJson("data/results/map-assets.json"),
      this.loadLiveResultsSummary(),
      this.safeJson("data/election-night-watchlist.json"),
      this.safeJson("data/result-comparison-baselines.json"),
    ]);
    this.mapAssets = assets;
    this.resultsVersion = live?.version || null;
    this.liveRaceIndex = (live?.groups || []).flatMap(
      (group) => group.races || [],
    );
    const catalogue = this.liveRaceIndex.length
      ? this.liveRaceIndex
      : (await this.safeJson("data/election-night-races.json"))?.races || [];
    const geography=comparisons?.geographyFile?await this.safeJson(comparisons.geographyFile):null;
    this.districtGeography=geography;
    const races = catalogue.map((race) => {
      const row=normalizeElectionRace(race),geo=row.type==='house'?geography?.districts?.[FEAResultsUI.districtId(row)]:null;
      if(geo?.currentComparable)row.geometryId=geo.geometryId;
      if(geo&&!geo.currentComparable)row.geometryReviewRequired=true;
      return row;
    });
    this.watchlist = FEAResultsUI.watchMetadata(watchlist, races);
    for (const race of races) race.watch = this.watchlist.get(race.id);
    for (const mode of ["house", "senate", "governor"])
      this.dataByMode[mode] = races.filter((r) => r.type === mode);
    this.analysisNotes = {};
    this.countyDescriptions = new Map();
    this.comparisonManifest = comparisons || { sources: [] };
    await Promise.all(
      this.comparisonManifest.sources
        .filter((s) => s.status === "available")
        .flatMap((source) =>
          ["state", "district"].map((kind) =>
            this.loadComparisonDataset(kind, source),
          ),
        ),
    );
    this.normalizeComparisonModeForCurrentMap();
    this.applyLabMode();
    this.publicProvider = live?.provider;
    this.renderProviderStatus(live?.provider);
    this.callTracker.observe(this.isLabPage&&this.query.get('live')!=='true'?Object.values(this.dataByMode).flat():this.liveRaceIndex);
  };
  p.bindEvents = function () {
    original.bindEvents.call(this);
    this.bindFocusPanelResize();
    const grip = document.querySelector(".focus-resize-handle");
    grip?.addEventListener("pointerup", () => this.savePanelSize());
    grip?.addEventListener("dblclick", () => this.resetPanelSize());
    grip?.addEventListener("keydown", (event) => {
      if (event.key === "Home") {
        this.resetPanelSize();
        return;
      }
      if (
        !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
      )
        return;
      event.preventDefault();
      const panel = document.getElementById("focused-race-panel"),
        rect = panel.getBoundingClientRect();
      this.setPanelSize(
        rect.width +
          (event.key === "ArrowRight"
            ? 24
            : event.key === "ArrowLeft"
              ? -24
              : 0),
        rect.height +
          (event.key === "ArrowDown" ? 24 : event.key === "ArrowUp" ? -24 : 0),
      );
      this.savePanelSize();
    });
    document
      .getElementById("focused-race-content")
      ?.addEventListener("click", (event) => {
        const tab = event.target.closest("[data-panel-tab]");
        if (tab) {
          this.focusedPanelTab = tab.dataset.panelTab;
          this.renderFocusedRace(this.currentRace);
          document
            .querySelector(`[data-panel-tab="${this.focusedPanelTab}"]`)
            ?.focus();
        }
        const county = event.target.closest("[data-county-fips]");
        if (county) this.lockCounty(county.dataset.countyFips);
        if (event.target.closest("[data-unlock-county]")) this.lockCounty(null);
      });
    document
      .getElementById("focused-race-content")
      ?.addEventListener("change", (event) => {
        if (event.target.matches("[data-trend-mode]")) {
          this.chartMode = event.target.value;
          this.renderTrendChart();
        }
      });
    document
      .getElementById("focused-race-content")
      ?.addEventListener("keydown", (event) => {
        if (
          !event.target.matches("[data-panel-tab]") ||
          !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
        )
          return;
        event.preventDefault();
        const tabs = [
            ...event.target.parentElement.querySelectorAll("[data-panel-tab]"),
          ],
          index = tabs.indexOf(event.target);
        tabs[
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : (index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) %
                tabs.length
        ].click();
      });
    document.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key === "/" &&
          !document.querySelector('dialog[open]') &&
          !event.target.closest("input,textarea,select,[contenteditable]")
        ) {
          event.preventDefault();
          if (
            innerWidth <= 600 &&
            document
              .getElementById("focused-race-panel")
              .classList.contains("is-expanded")
          )
            document.querySelector(".sheet-toggle")?.click();
          document.querySelector(".election-map-search")?.focus();
        }
        if (event.key === "Escape" && this.lockedCounty && !document.querySelector('dialog[open]') && document.getElementById("board-menu")?.hidden !== false) {
          event.stopImmediatePropagation();
          this.lockCounty(null);
        }
      },
      true,
    );
    document.querySelector(".sheet-toggle")?.addEventListener("click", () => {
      document
        .querySelector(".election-night-page")
        ?.classList.toggle(
          "sheet-expanded",
          document
            .getElementById("focused-race-panel")
            .classList.contains("is-expanded"),
        );
      this.renderProjectionQueue();
    });
  };
  p.preloadLikelyDetailAssets = function () {}; // Deliberately lazy, including watched races.
  const bubbleBase = () => window.FEADeskTheme?.resolved.tokens["map-neutral"] || "#8993a0";
  p.comparisonColorForRace = function (race) {
    if (this.mapLens === "margin") return bubbleBase();
    const called = typeof isActuallyCalled === "function" && isActuallyCalled(race);
    if (this.isComparisonActive() && !Number.isFinite(this.baselineRaceMargin(race))) {
      // Called / uncontested seats with no baseline: show the winner, not grey.
      if (called && typeof raceColor === "function") return raceColor(race);
      return window.FEADeskTheme?.resolved.tokens["map-neutral"] || "#8993a0";
    }
    // Called / uncontested seats can have 0 tabulated votes — still color the winner.
    if (!this.isComparisonActive() && !FEADesk.total(race) && !called)
      return window.FEADeskTheme?.resolved.tokens["map-neutral"]
        || getComputedStyle(document.body).getPropertyValue("--map-neutral").trim()
        || "#8993a0";
    return original.comparisonColorForRace.call(this, race);
  };
  p.comparisonColorForCounty = function (feature, race, lookup) {
    if (this.mapLens === "margin") return bubbleBase();
    if(this.isComparisonActive()&&(!this.comparisonSource()?.countyCompatible||!this.baselineCountyRow(feature)))return window.FEADeskTheme?.resolved.tokens['map-neutral']||'#8993a0';
    if (
      !this.isComparisonActive() &&
      !FEADesk.total(countyForFeature(feature, lookup))
    )
      return getComputedStyle(document.body)
        .getPropertyValue("--map-neutral")
        .trim();
    return original.comparisonColorForCounty.call(this, feature, race, lookup);
  };
  p.loadResultStateFeatures = async function () {
    if (this.resultStateFeatures?.length) return this.resultStateFeatures;
    const preferred = this.mapAssets?.states || "data/result-us-states.geojson";
    const fallback = "data/result-us-states.geojson";
    let geo = await this.safeJson(preferred);
    if (!geo && preferred !== fallback) geo = await this.safeJson(fallback);
    const features =
      geo?.type === "Topology"
        ? topojson.feature(geo, geo.objects.states || Object.values(geo.objects || {})[0]).features
        : geo?.features || [];
    this.resultStateFeatures = features.length ? features : null;
    return features;
  };
  p.loadHouseFeatures = async function () {
    if (this.houseFeatures?.length) return this.houseFeatures;
    const preferred = this.mapAssets?.house || "data/house-districts-2026.geojson";
    const fallback = "data/house-districts-2026.geojson";
    let geo = await this.safeJson(preferred);
    if (!geo && preferred !== fallback) geo = await this.safeJson(fallback);
    const features =
      geo?.type === "Topology"
        ? topojson.feature(geo, geo.objects.districts || Object.values(geo.objects || {})[0]).features
        : geo?.features || [];
    this.houseFeatures = features.length ? features : null;
    return features;
  };
  p.loadHighwayFeatures = async function () {
    if (!this.highwayFeatures)
      this.highwayFeatures =
        (
          await this.safeJson(
            this.mapAssets?.highways || "data/result-major-highways.geojson",
          )
        )?.features || [];
    return this.highwayFeatures;
  };
  p.loadCountyFeatures = async function (state) {
    const fips = stateFipsForElectionNight(state || this.currentRace?.state);
    if (!fips) return [];
    const detail = this.currentRace && this.liveRaceDetails?.get(this.currentRace.id);
    const usesDistricts = (detail?.counties || this.currentRace?.counties || []).some(
      (county) => /^AK-HD-/.test(county.fips || "") || county.type === "State House District",
    );
    const cacheKey = usesDistricts ? `sldl-${fips}` : fips;
    if (!this.countyGeometries.has(cacheKey)) {
      const file = usesDistricts
        ? this.mapAssets?.legislativeDistricts?.[fips]?.path
        : this.mapAssets?.municipalities?.[fips]?.path || this.mapAssets?.counties?.[fips];
      this.countyGeometries.set(
        cacheKey,
        file ? (await this.safeJson(file))?.features || [] : [],
      );
      while(this.countyGeometries.size>6)this.countyGeometries.delete(this.countyGeometries.keys().next().value);
    }
    const features=this.countyGeometries.get(cacheKey);this.countyGeometries.delete(cacheKey);this.countyGeometries.set(cacheKey,features);return features;
  };
  p.safeJson = async function (url) {
    const deadline=url.startsWith('/api/')?requestDeadline():null;
    try {
      const isApi = url.startsWith("/api/");
      const isMapManifest=url.split('?')[0].endsWith('/map-assets.json');
      const response = await fetch(url, {
        cache: isApi || isMapManifest ? "no-cache" : "default",
        ...(deadline?{signal:deadline.signal}:{}),
      });
      if (!response.ok) return null;
      // Some local static servers return raw .json.gz bytes without Content-Encoding.
      if (String(url).includes(".json.gz") && typeof DecompressionStream === "function") {
        const buffer = new Uint8Array(await response.clone().arrayBuffer());
        if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
          const stream = new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip")));
          return await stream.json();
        }
      }
      return await response.json();
    } catch {
      return null;
    } finally {
      deadline?.clear();
    }
  };
  p.refreshResults = async function () {
    if (this.refreshBusy) return;
    this.refreshBusy = true;
    const deadline=requestDeadline();
    try {
      const check = await fetch("/api/results-version", {
        cache: "no-cache",
        signal:deadline.signal,
        headers: this.resultsVersion
          ? { "If-None-Match": `"${this.resultsVersion}"` }
          : {},
      });
      if (check.status === 304) {
        await this.retrySelectedDetail();
        return;
      }
      if (!check.ok) throw Error("Feed delayed");
      const metadata = await check.json();
      if (metadata.version === this.resultsVersion) {
        await this.retrySelectedDetail();
        return;
      }
      let changes = this.resultsVersion
        ? await this.safeJson(
            `/api/live-results/changes?since=${encodeURIComponent(this.resultsVersion)}`,
          )
        : null;
      if (!changes || changes.reset) {
        const full = await this.loadLiveResultsSummary();
        if (!full?.groups) throw Error("Snapshot unavailable");
        changes = { ...full, races: full.groups.flatMap((g) => g.races) };
      }
      if (!changes.version) throw Error("Invalid result version");
      const changed = new Set(changes.races.map((r) => r.id));
      const previousSelected = this.currentRace
        ? this.liveRaceDetails.get(this.currentRace.id)
        : null;
      this.observePublicUpdate?.(changes.races);
      for (const id of changed)
        if (id !== this.currentRace?.id) this.liveRaceDetails.delete(id);
      const index = new Map(this.liveRaceIndex.map((r) => [r.id, r]));
      for (const race of changes.races) index.set(race.id, race);
      for (const id of changes.removedRaceIds || []) index.delete(id);
      this.liveRaceIndex = [...index.values()];
      this.resultsVersion = changes.version;
      const existing = new Map(
        Object.values(this.dataByMode)
          .flat()
          .map((r) => [r.id, r]),
      );
      const structural =
        this.liveRaceIndex.some((r) => !existing.has(r.id)) ||
        [...existing.keys()].some((id) => !index.has(id));
      for (const mode of ["house", "senate", "governor"])
        this.dataByMode[mode] = this.liveRaceIndex
          .filter((r) => r.type === mode)
          .map((raw) => {
            const race = existing.get(raw.id) || normalizeElectionRace(raw);
            if (changed.has(raw.id))
              Object.assign(race, normalizeElectionRace(raw), {
                watch: this.watchlist.get(raw.id),
              });
            return race;
          });
      const events = this.callTracker.observe(this.liveRaceIndex);
      if (changes.provider) {
        this.publicProvider = changes.provider;
        this.renderProviderStatus(changes.provider);
      }
      if (changed.size) {
        this.renderSummary();
        if (!this.detailMapActive) this.updateMapFills(changed);
      }
      if (this.currentRace && !index.has(this.currentRace.id))
        this.clearFocus();
      else if (structural && !this.currentRace) {
        const transform = this.currentTransform();
        await this.renderMap();
        this.applyTransform(transform, 0);
      }
      if (this.currentRace && changed.has(this.currentRace.id)) {
        const race = this.dataByMode[this.selectedMode].find(
          (r) => r.id === this.currentRace.id,
        );
        this.currentRace = race;
        await this.findLiveDetailForRace(race);
        this.observeCountyUpdate?.(previousSelected,this.liveRaceDetails.get(race.id));
        this.renderFocusedRace(race);
        this.updateMapFills(changed, previousSelected);
      }
      for (const detail of events)
        this.events.dispatchEvent(new CustomEvent("call-change", { detail }));
      if(events.length>3&&!document.hidden&&!this.suppressDeskEvents)document.getElementById('projection-announcer').textContent=events.length+' projection updates. Open Published calls in the results menu to review them.';
      this.renderNightAwareness?.();
    } catch {
      this.renderProviderStatus({ stale: true });
    } finally {
      deadline.clear();
      this.refreshBusy = false;
    }
  };
  p.updateMapFills = function (changed, previous) {
    if (!this.viewport) return;
    if (this.detailMapActive && this.currentRace) {
      const detail =
          this.liveRaceDetails.get(this.currentRace.id) || this.currentRace,
        lookup = countyLookupForElectionNight(detail),
        prior = countyLookupForElectionNight(previous || {});
      this.viewport
        .selectAll(".county-result-shape")
        .on("mousemove", (event, feature) =>
          this.showTooltip(
            event,
            countyTooltipMarkupClean(
              countyForFeature(feature, lookup),
              feature,
              this.countyDescriptions,
              detail,
              this.comparisonTooltipNote(detail, feature),
            ),
          ),
        )
        .each((f, i, nodes) => {
          const county = countyForFeature(f, lookup),
            before = countyForFeature(f, prior);
          if (previous && JSON.stringify(county) === JSON.stringify(before))
            return;
          d3.select(nodes[i])
            .attr("fill", this.comparisonColorForCounty(f, detail, lookup))
            .classed(
              "election-map-muted",
              !county && !this.isComparisonActive() && !this.pastMapSource,
            );
          if (before && FEADesk.total(county) !== FEADesk.total(before)) {
            nodes[i].classList.remove("county-updated");
            void nodes[i].getBoundingClientRect();
            nodes[i].classList.add("county-updated");
          }
        });
      return;
    }
    const races = new Map(
      this.modeRaces().map((r) => [
        this.selectedMode === "house" ? houseGeometryId(r) : r.state,
        r,
      ]),
    );
    this.viewport.selectAll(".election-map-shape").each((f, i, nodes) => {
      const race = races.get(
        this.selectedMode === "house"
          ? f.properties?.id
          : FIPS_TO_STATE[featureStateFipsForElectionNight(f)],
      );
      if (race && changed.has(race.id))
        d3.select(nodes[i]).attr("fill", this.comparisonColorForRace(race));
    });
  };
  const fillMap = p.updateMapFills;
  p.updateMapFills = function (...args) {
    const result = fillMap.apply(this, args);
    if (this.mapLens === "margin") this.drawVoteBubbles?.();
    return result;
  };
  p.findLiveDetailForRace = async function (race) {
    const cached = this.liveRaceDetails.get(race.id);
    if (cached && cached.version === race.version) return cached;
    this.liveRaceDetailRequests ||= new Map();
    const key = `${race.id}:${race.version || "initial"}`;
    if (!this.liveRaceDetailRequests.has(key))
      this.liveRaceDetailRequests.set(
        key,
        (async () => {
          const detail = await this.loadLiveRaceDetail(race.id);
          if (detail?.id === race.id && Array.isArray(detail.candidates)) {
            const latestVersion=(this.liveRaceIndex||[]).find(r=>r.id===race.id)?.version||race.version;
            // First-open county hydration advances the server race version.
            // Accept that causal successor only if no newer client summary
            // has arrived; ordinary out-of-order detail responses still lose.
            const countySuccessor=detail.countyHydratedFromVersion===latestVersion&&Array.isArray(detail.counties)&&detail.counties.length>0;
            if((!this.isLabPage||this.query.get('live')==='true')&&latestVersion&&detail.version!==latestVersion&&!countySuccessor){
              const lastGood=this.liveRaceDetails.get(race.id)||cached;
              if(lastGood?.version!==latestVersion&&this.currentRace?.id===race.id)this.detailRetryID=race.id;
              return lastGood||null;
            }
            this.liveRaceDetails.delete(race.id);
            this.liveRaceDetails.set(race.id, detail);
            while(this.liveRaceDetails.size>24){const id=this.liveRaceDetails.keys().next().value;if(id===this.currentRace?.id){const row=this.liveRaceDetails.get(id);this.liveRaceDetails.delete(id);this.liveRaceDetails.set(id,row);}else this.liveRaceDetails.delete(id);}
            if (this.detailRetryID === race.id) {
              this.detailRetryID = null;
              this.renderProviderStatus(this.publicProvider);
            }
            return detail;
          }
          this.detailRetryID = race.id;
          this.renderProviderStatus({ ...this.publicProvider, stale: true });
          return cached || null;
        })(),
      );
    try {
      return await this.liveRaceDetailRequests.get(key);
    } finally {
      this.liveRaceDetailRequests.delete(key);
    }
  };
  p.retrySelectedDetail = async function () {
    if(this.currentRace&&this.countyHistoryRetry===`${this.currentRace.id}:${this.lockedCounty}`){
      if(this.focusedPanelTab==='trends')await this.renderTrendChart();
      else if(this.focusedPanelTab==='probability')this.renderProbabilityPanel();
      else if(this.focusedPanelTab==='counties'){
        await this.loadCountyHistory(this.currentRace,this.lockedCounty);
        this.renderFocusedRace(this.currentRace);
      }
    }
    if (!this.currentRace || this.detailRetryID !== this.currentRace.id) return;
    const race = this.currentRace,
      previous = this.liveRaceDetails.get(race.id);
    await this.findLiveDetailForRace(race);
    if (this.currentRace?.id === race.id) {
      this.renderFocusedRace(this.currentRace);
      this.updateMapFills(new Set([race.id]), previous);
    }
  };
  p.selectRace = async function (race, feature, options = {}) {
    const selection=this.selectionRequest=(this.selectionRequest||0)+1;
    this.mapRevision=(this.mapRevision||0)+1;
    if (this.currentRace?.id !== race.id) {
      this.lockedCounty = null;
      this.chartMode = "margin";
      this.trendInspectedAt = null;
      this.focusedPanelTab='results';
    }
    this.currentRace=race;
    this.renderFocusedRace(race);
    this.stateRoads ||= new Map();
    const roadFile = this.mapAssets?.highwaysByState?.[race.state];
    if (roadFile && !this.stateRoads.has(race.state))
      this.stateRoads.set(
        race.state,
        (await this.safeJson(roadFile))?.features || [],
      );
    if(selection!==this.selectionRequest||this.currentRace?.id!==race.id)return;
    if (this.stateRoads.has(race.state))
      this.highwayFeatures = this.stateRoads.get(race.state);
    const result = await original.selectRace.call(this, race, feature, options);
    if (this.currentRace?.id === race.id) {
      this.renderFocusedRace(race);
      this.restorePanelSize();
    }
    return result;
  };
  p.openDashboardRace = async function (id) {
    const race = Object.values(this.dataByMode)
      .flat()
      .find((r) => r.id === id);
    if (!race || this.openingRace === id) return;
    this.openingRace = id;
    try {
      if (this.selectedMode !== race.type) await this.switchMode(race.type);
      await this.selectRace(race, null);
    } finally {
      this.openingRace = null;
    }
  };
  p.addZoomControls = function () {
    original.addZoomControls.call(this);
    this.labelMapActions();
    this.positionDeskControls();
    const input = document.querySelector(".election-map-search");
    input?.setAttribute("aria-keyshortcuts", "/");
    input?.setAttribute("title", "Find a race or candidate (/)");
    input?.addEventListener("change", () => {
      const race = Object.values(this.dataByMode)
        .flat()
        .find(
          (r) => title(r).toLowerCase() === input.value.trim().toLowerCase(),
        );
      if (race) this.openDashboardRace(race.id);
    });
  };
  p.labelMapActions = function () {
    if (!this.viewport) return;
    this.svg?.attr("role", "group");
    const lookup = new Map(
      this.modeRaces().map((r) => [
        this.selectedMode === "house" ? houseGeometryId(r) : r.state,
        r,
      ]),
    );
    const raceFor = (feature) =>
      lookup.get(
        this.selectedMode === "house"
          ? feature.properties?.id
          : FIPS_TO_STATE[featureStateFipsForElectionNight(feature)],
      );
    const actionable = (feature) => {
      const race = raceFor(feature);
      return (
        race && (!this.detailMapActive || race.id !== this.currentRace?.id)
      );
    };
    this.viewport
      .selectAll(".state-result-shape,.house-district-shape,.map-context-shape")
      .attr("role", (f) => (actionable(f) ? "button" : "img"))
      .attr("aria-label", (f) => (actionable(f) ? title(raceFor(f)) : null))
      .attr("aria-hidden", (f) => (actionable(f) ? null : "true"))
      .attr("tabindex", (f) => (actionable(f) ? 0 : -1))
      .on("keydown.desk-keyboard", (event, f) => {
        if (event.key === " " && actionable(f)) {
          event.preventDefault();
          this.openDashboardRace(raceFor(f).id);
        }
      });
  };
  p.positionDeskControls = function () {
    const main = document.querySelector(".election-night-page"),
      panel = document.getElementById("focused-race-panel"),
      controls = document.querySelector(".election-map-controls");
    if (!main || !controls) return;
    if (panel && !panel.hidden) {
      const rect = panel.getBoundingClientRect();
      main.classList.toggle(
        "desk-panel-left",
        rect.left + rect.width / 2 < innerWidth / 2,
      );
      main.style.setProperty(
        "--desk-panel-width",
        `${Math.ceil(rect.width)}px`,
      );
    }
    main.style.setProperty(
      "--desk-controls-height",
      `${Math.ceil(controls.getBoundingClientRect().height)}px`,
    );
  };
  p.lockCounty = function (fips) {
    this.lockedCounty = this.lockedCounty === fips ? null : fips;
    this.focusedPanelTab = "counties";
    this.hideTooltip();
    this.viewport
      ?.selectAll(".county-result-shape")
      .classed(
        "is-county-selected",
        (f) => featureCountyFipsForElectionNight(f) === this.lockedCounty,
      );
    this.renderFocusedRace(this.currentRace);
    if (this.lockedCounty) {
      const race = this.currentRace,
        county = this.lockedCounty;
      this.loadCountyHistory(race, county).then(() => {
        if (
          this.currentRace?.id === race.id &&
          this.lockedCounty === county &&
          this.focusedPanelTab === "counties"
        )
          this.renderFocusedRace(this.currentRace);
      });
    }
  };
  p.loadCountyHistory = async function (race, county) {
    this.countyHistories ||= new Map();
    this.countyHistoryRequests ||= new Map();
    const data = this.panelData(race),
      key = `${race.id}:${county}:${data.version || race.version || ""}`;
    if (this.countyHistories.has(key)) return this.countyHistories.get(key);
    if (!this.countyHistoryRequests.has(key))
      this.countyHistoryRequests.set(
        key,
        (async () => {
          const result =
            this.isLabPage && this.query.get("live") !== "true"
              ? {
                  voteHistory:
                    this.countyHistories.get(`${race.id}:${county}`) || this.labHistory((data.counties||[]).find(c=>c.fips===county)||{}),
                }
              : await this.safeJson(
                  `/api/live-results/race?id=${encodeURIComponent(race.id)}&county=${county}`,
                );
          if(!result||!Array.isArray(result.voteHistory)){
            this.countyHistoryRetry=`${race.id}:${county}`;
            return [];
          }
          if(this.countyHistoryRetry===`${race.id}:${county}`)this.countyHistoryRetry=null;
          const latest=(this.liveRaceIndex||[]).find(r=>r.id===race.id)||this.panelData(race);
          if((latest.version||'')!==(data.version||''))return result.voteHistory;
          const prefix = `${race.id}:${county}:`;
          for (const old of this.countyHistories.keys())
            if (old.startsWith(prefix) && old !== key)
              this.countyHistories.delete(old);
          this.countyHistories.set(key, result?.voteHistory || []);
          if (this.panelData(race).version === data.version)
            this.countyHistories.set(
              `${race.id}:${county}`,
              result?.voteHistory || [],
            );
          while(this.countyHistories.size>64)this.countyHistories.delete(this.countyHistories.keys().next().value);
          return result?.voteHistory || [];
        })(),
      );
    try {
      return await this.countyHistoryRequests.get(key);
    } finally {
      this.countyHistoryRequests.delete(key);
    }
  };
  p.renderCountyDetailMap = function (race, features, options = {}) {
    original.renderCounty.call(this, race, features, options);
    this.visibleCountyFeatures = features;
    this.visibleLocalRace = features[0]?.properties?.localType === 'municipality' ? race.id : null;
    const countyLookup = countyLookupForElectionNight(race);
    for (const feature of features) {
      const county = countyForFeature(feature, countyLookup);
      if (county && !county.fips)
        county.fips = featureCountyFipsForElectionNight(feature);
    }
    if (this.isLabPage && this.query.get("live") !== "true") {
      const detail = this.liveRaceDetails.get(race.id);
      if (detail && !detail.counties?.length)
        detail.counties = structuredClone(race.counties || []);
      this.countyHistories ||= new Map();
      for (const county of race.counties || [])
        this.countyHistories.set(
          `${race.id}:${county.fips}`,
          this.labHistory(county),
        );
      while(this.countyHistories.size>64)this.countyHistories.delete(this.countyHistories.keys().next().value);
    }
    this.viewport
      .selectAll(".county-result-shape")
      .attr("tabindex", 0)
      .attr("role", "button")
      .attr(
        "aria-label",
        (f) => `Select ${f.properties?.NAME || f.properties?.name || f.properties?.countyName || "county"}`,
      )
      .classed(
        "is-county-selected",
        (f) => featureCountyFipsForElectionNight(f) === this.lockedCounty,
      )
      .on("click.desk keydown.desk", (event, f) => {
        if (
          event.defaultPrevented ||
          (event.type === "keydown" && !["Enter", " "].includes(event.key))
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        this.lockCounty(featureCountyFipsForElectionNight(f));
      });
  };
  p.labHistory = function (row) {
    const end=Date.now();
    return [0.22, 0.38, 0.51, 0.67, 0.83, 1].map((factor, i) => ({
      at: new Date(
        end - (5-i) * 600000,
      ).toISOString(),
      expectedVotePercent: Math.round(
        (row.expectedVotePercent ?? row.estimatedVoteReporting ?? 60) * factor,
      ),
      candidates: (row.candidates || []).map((c, j) => ({
        ...c,
        votes: Math.round(
          c.votes * factor * (i === 5 ? 1 : j === 0 ? 0.97 : 1),
        ),
      })),
    }));
  };
  p.seedLabDetail = function (detail, race) {
    original.seedLabDetail.call(this, detail, race);
    if (this.query.get("live") === "true") return;
    if (FEADesk.total(detail) > 0)
      detail.voteHistory ||= this.labHistory(detail);
    if (!detail.voteHistory?.length && FEADesk.total(detail) > 0)
      detail.voteHistory = this.labHistory(detail);
    for (const call of detail.calls || [])
      call.calledAt ||= "2026-11-04T00:42:00Z";
  };
  p.panelData = function (race) {
    const detail = this.liveRaceDetails.get(race.id);
    const data = !detail ? race : race.version && detail.version !== race.version
      ? {
          ...detail,
          ...race,
          counties: detail.counties,
          voteHistory: detail.voteHistory,
          watch: race.watch,
        }
      : { ...race, ...detail, watch: race.watch };
    if (this.visibleLocalRace === race.id) {
      const lookup = countyLookupForElectionNight(data);
      return {...data, localReporting: true, counties: this.visibleCountyFeatures.map(feature => {
        const row = countyForFeature(feature, lookup);
        return row ? {...row, fips: featureCountyFipsForElectionNight(feature)} : {
          name: feature.properties.NAME, fips: featureCountyFipsForElectionNight(feature), type:'Municipality', candidates:[],
        };
      })};
    }
    if ((data.counties || []).some((county) => /^AK-HD-/.test(county.fips || "") || county.type === "State House District"))
      return { ...data, districtReporting: true };
    return data;
  };
  p.renderFocusedRace = function (race) {
    if (!race) return;
    const panel = document.getElementById("focused-race-panel"),
      content = document.getElementById("focused-race-content");
    if (!panel || !content) return;
    const oldNumbers = new Map(
      [...content.querySelectorAll("[data-number]")].map((n) => [
        n.dataset.number,
        n.textContent,
      ]),
    );
    const advancedOpen = content.querySelector(".desk-advanced")?.open;
    const oldScroll = content.scrollTop,
      sameView = this.lastRenderedTab === this.focusedPanelTab;
    const metricFocused =
      content.contains(document.activeElement) &&
      document.activeElement?.matches("[data-trend-mode]");
    const active = document.activeElement,
      focusKey = content.contains(active)
        ? active?.getAttribute("data-panel-tab")
        : null;
    const data = this.panelData(race),
      counties = data.counties || [],
      county = this.lockedCounty
        ? counties.find((c) => c.fips === this.lockedCounty)
        : null;
    panel.hidden = false;
    panel.style.setProperty(
      "--focus-color",
      color(
        data.candidates?.find((c) => c.name === data.calls?.[0]?.candidate),
      ),
    );
    document.getElementById("focused-race-title").textContent = title(race);
    const badge = document.getElementById("focused-race-kind"),
      label = FEAResultsUI.watchLabel(race.watch);
    badge.hidden = !label;
    badge.textContent = label;
    {
      const reporting = data.expectedVotePercent ?? data.estimatedVoteReporting;
      const fullyCounted = Number.isFinite(reporting) && reporting >= 99.95;
      document.getElementById("focused-race-rating").textContent = this.isAtlasPage
        ? data.calls?.length
          ? fullyCounted ? "Winner" : "Called"
          : FEADesk.total(data) > 0
            ? fullyCounted
              ? "Final count"
              : Number.isFinite(reporting)
                ? `${Number(reporting).toFixed(1)}% counted`
                : "Counting"
            : "No returns"
        : data.calls?.length
          ? "Called"
          : FEADesk.total(data) > 0
            ? "Counting"
            : "Awaiting results";
    }
    const showProbability = !this.isLabPage && !this.isAtlasPage && !this.lockedCounty &&
      (race.electionDate === '2026-11-03' || String(race.id || '').endsWith('-runoff'));
    const tabs = this.isAtlasPage
      ? ["results", ...(counties.length ? ["counties"] : []), "trends", "demographics"]
      : [
          "results",
          ...(counties.length ? ["counties"] : []),
          "trends",
          ...(showProbability ? ["probability"] : []),
          "demographics",
        ];
    if (!tabs.includes(this.focusedPanelTab)) this.focusedPanelTab = "results";
    const unitLabel = data.localReporting
      ? { tab: "Towns / cities", select: "town or city", clear: "town / city", awaiting: "local" }
      : data.districtReporting
        ? { tab: "House districts", select: "House district", clear: "district", awaiting: "district" }
        : { tab: "counties", select: "county", clear: "county", awaiting: "county" };
    const tabLabel = {
      results: this.isAtlasPage ? "Results" : "results",
      counties: unitLabel.tab,
      trends: this.isAtlasPage ? "Trends" : "trends",
      probability: "Probability",
      demographics: this.isAtlasPage ? "Demographics" : "demographics",
    };
    const tabbar = `<div class="desk-tabs" role="tablist" aria-label="Race information">${tabs.map((tab) => `<button role="tab" type="button" data-panel-tab="${tab}" aria-selected="${this.focusedPanelTab === tab}" aria-controls="desk-panel-view">${tabLabel[tab] || tab}</button>`).join("")}</div>`;
    let body = "";
    if (this.focusedPanelTab === "results") body = this.resultsMarkup(data);
    if (this.focusedPanelTab === "counties")
      body = county
        ? this.countyMarkup(data, county)
        : `<p class="desk-hint">Select a ${unitLabel.select} on the map or below to keep its results open.</p><div class="county-list">${counties.map((c) => `<button type="button" data-county-fips="${esc(c.fips)}"><span>${esc(c.name)}</span><strong>${FEADesk.total(c) ? fmt(FEADesk.total(c)) : '—'}</strong></button>`).join("")}</div>`;
    if (this.focusedPanelTab === "trends") {
      const trendModes = [
        ["total", "Total votes"],
        ["share", "Candidate vote share"],
        ["margin", "D−R vote margin"],
        ...(!this.isAtlasPage ? [["expected", "Expected vote in"]] : []),
      ];
      if (this.isAtlasPage && this.chartMode === "expected") this.chartMode = "margin";
      body = `${county ? `<p>${esc(county.name)} · <button type="button" data-unlock-county>Clear ${unitLabel.clear}</button></p>` : ""}<label class="trend-mode-label">Chart <select data-trend-mode aria-label="Trend metric">${trendModes
        .map(
          ([v, l]) =>
            `<option value="${v}" ${v === this.chartMode ? "selected" : ""}>${l}</option>`,
        )
        .join(
          "",
        )}</select></label><div id="desk-trend-chart"><p class="desk-hint">Loading observed history...</p></div><section id="desk-trend-detail" class="trend-detail" aria-label="Selected results update" role="status"></section>`;
    }
    if (this.focusedPanelTab === "probability")
      body = '<section class="desk-probability" aria-labelledby="desk-probability-title"><h3 id="desk-probability-title">Probability</h3><div id="desk-win-probability"><p class="desk-hint">Checking forecast availability…</p></div></section>';
    if (this.focusedPanelTab === "demographics")
      body =
        '<div id="desk-demographics"><p class="desk-hint">Loading Census estimates…</p></div>';
    content.innerHTML =
      tabbar +
      `<section id="desk-panel-view" role="tabpanel" aria-label="${esc(this.focusedPanelTab)}">${body}</section>`;
    if (sameView) content.scrollTop = oldScroll;
    this.lastRenderedTab = this.focusedPanelTab;
    const callKey = FEADesk.callFingerprint(data);
    if (callKey === this.lastPanelCall)
      for (const check of content.querySelectorAll(".winner-check"))
        check.style.animation = "none";
    this.lastPanelCall = callKey;
    if (advancedOpen && content.querySelector(".desk-advanced"))
      content.querySelector(".desk-advanced").open = true;
    for (const node of content.querySelectorAll("[data-number]")) {
      const old = oldNumbers.get(node.dataset.number);
      if (old !== undefined && old !== node.textContent)
        node.classList.add("number-updated");
    }
    if (focusKey)
      content.querySelector(`[data-panel-tab="${focusKey}"]`)?.focus({preventScroll:true});
    if (metricFocused) content.querySelector("[data-trend-mode]")?.focus({preventScroll:true});
    this.setFocusedUiState(true);
    if (!this.panelPositionedFor || this.panelPositionedFor !== race.id) {
      this.positionFocusPanelForRace(race);
      this.panelPositionedFor = race.id;
    }
    this.positionDeskControls();
    if (this.focusedPanelTab === "trends") this.renderTrendChart();
    if (this.focusedPanelTab === "probability") this.renderProbabilityPanel();
    if (this.focusedPanelTab === "demographics") this.renderDemographics();
  };
  p.candidateTable = function (row, call) {
    const total = FEADesk.voteDenominator(row);
    const reporting=row.expectedVotePercent??row.estimatedVoteReporting;
    const statusInk=window.FEADeskTheme?.foreground(window.FEADeskTheme.resolved.tokens.watch)||'#172638';
    const atlas = this.isAtlasPage;
    const fullyCounted = Number.isFinite(reporting) && reporting >= 99.95;
    const rosterReady = (row.candidates || []).length > 0;
    // Zeroed live rosters (e.g. runoff night before returns) should show 0 / 0.0%, not n/a.
    const showZeros = !total && rosterReady;
    const statusLabel = call
      ? atlas ? (fullyCounted ? "Winner" : "Called") : projectionSource(call) + " PROJECTS"
      : total
        ? atlas ? "Reported" : "Counting"
        : atlas ? "No returns" : "Awaiting results";
    const reportingBlock = total && Number.isFinite(reporting) && !(atlas && fullyCounted)
      ? `<strong>${percent(reporting)}<small>${atlas ? " counted" : " expected vote in"}</small></strong><i aria-hidden="true" style="--reporting:${Math.max(0,Math.min(100,reporting))}%"></i>`
      : atlas && total && fullyCounted
        ? `<strong>Final<small> returns</small></strong>`
        : showZeros && Number.isFinite(reporting)
          ? `<strong>${percent(reporting)}<small>${atlas ? " counted" : " expected vote in"}</small></strong><i aria-hidden="true" style="--reporting:${Math.max(0,Math.min(100,reporting))}%"></i>`
        : "";
    const status=`<div class="desk-result-status${!total&&!call?' is-awaiting':''}" style="--status-ink:${statusInk}"><span>${statusLabel}</span>${reportingBlock}</div>`;
    const max=Math.max(0,...(row.candidates||[]).map(c=>c.votes)),tied=(row.candidates||[]).filter(c=>c.votes===max).length>1;
    return `${status}<table class="selected-race-table"><thead><tr><th>Candidate</th><th>Votes</th><th>Vote %</th></tr></thead><tbody>${(window.FEAResultsUI?.orderCandidates||window.FEACandidateOrder?.orderCandidates||(rows=>[...rows].sort((a,b)=>(b.votes||0)-(a.votes||0))))(row.candidates || [])
      .map(
        (c) =>
          `<tr class="${call?.candidate === c.name ? "is-projected" : ""}" style="--candidate-color:${window.FEADeskTheme?.candidateColor(c,row.candidates)||color(c)};--candidate-ink:${window.FEADeskTheme?.foreground(window.FEADeskTheme.candidateColor(c,row.candidates))||'#ffffff'}"><td><span class="selected-party-rail" style="background:${window.FEADeskTheme?.candidateColor(c,row.candidates)||color(c)}"></span><strong>${esc(c.name)} ${window.FEAResultsUI?.partyTagHtml?.(c)||""} ${!call&&total&&c.votes===max?`<span class="desk-leader-tag">${tied?"Tied":"Leading"}</span>`:""} ${call?.candidate === c.name ? '<span class="winner-check" aria-label="Projected winner">✓</span>' : ""}</strong><small>${esc(c.partyLabels?.length?c.partyLabels.join(" / "):partyLabel(party(c)))}${c.writeIn?" · Write-in":""}${c.ballotStatus?" · "+esc(c.ballotStatus):""}</small>${total?`<span class="desk-candidate-track" aria-hidden="true"><i data-bar-id="${esc(c.id||c.name)}" style="width:${Math.max(0,Math.min(100,c.votes/total*100))}%;background:${window.FEADeskTheme?.candidateColor(c,row.candidates)||color(c)}"></i></span>`:''}</td><td data-number="${esc(c.name)}-votes">${total || showZeros ? fmt(c.votes || 0) : "n/a"}</td><td data-number="${esc(c.name)}-share">${total ? percent((c.votes / total) * 100) : showZeros ? percent(Number.isFinite(c.percent) ? c.percent : 0) : "n/a"}</td></tr>`,
      )
      .join("")}</tbody></table>`;
  };
  p.facts = function (rows) {
    return `<dl class="race-facts">${rows
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([label, value, opts]) => {
        const content = opts?.html ? value : esc(value);
        const className = opts?.className ? ` class="${esc(opts.className)}"` : "";
        return `<div${className}><dt>${esc(label)}</dt><dd data-number="${esc(label)}">${content}</dd></div>`;
      })
      .join("")}</dl>`;
  };
  p.lastUpdatedMarkup = function (data, {fresh = false} = {}) {
    const at = data.lastUpdated || data.updatedAt;
    const stamp = at && Number.isFinite(Date.parse(at))
      ? new Date(at).toLocaleString("en-US", {
          timeZone: "America/New_York",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }) + " ET"
      : "";
    if (!stamp) {
      return `<div class="race-last-updated is-awaiting"><span class="race-last-updated-label">Last Updated</span><span class="race-last-updated-pill"><i class="race-live-dot" aria-hidden="true"></i><span>Awaiting results</span></span></div>`;
    }
    return `<div class="race-last-updated" data-updated-at="${esc(at)}"><span class="race-last-updated-label">Last Updated</span><span class="race-last-updated-pill${fresh ? " is-fresh" : ""}"><i class="race-live-dot" aria-hidden="true"></i><time datetime="${esc(at)}">${esc(stamp)}</time></span></div>`;
  };
  p.resultsMarkup = function (data) {
    const call = data.calls?.[0],
      candidate = data.candidates?.find((c) => c.name === call?.candidate),
      history = FEADesk.trendPoints(data.voteHistory),
      previous = history.length > 1 ? history.at(-2) : null;
    const source = this.comparisonManifest.sources.find(
        (s) => s.id === "pres-2024",
      ),
      stateBaseline =
        data.type !== "house"
          ? this.comparisonData
              .get("pres-2024:state")
              ?.states?.find((r) => r.state === data.state)
          : null;
    const m = FEADesk.metrics(data, previous, stateBaseline),
      expected = data.expectedVotePercent ?? data.estimatedVoteReporting;
    const leaders=[...(data.candidates||[])].sort((a,b)=>b.votes-a.votes);
    const leadMargin = m.votes>0&&leaders[1] ? ((leaders[0].votes-leaders[1].votes)/m.votes*100).toFixed(1)+" pts" : null;
    const atlas = this.isAtlasPage;
    const fullyCounted = Number.isFinite(expected) && expected >= 99.95;
    const banner = call
      ? `<div class="projection-banner" style="--party-accent:${color(candidate)}"><small>${atlas ? (fullyCounted ? "Winner" : "Called") : projectionSource(call) + " PROJECTS"}</small><strong>${esc(call.candidate)}</strong><span>${esc(partyLabel(party(candidate)))} · ${esc(title(data))}</span>${call.calledAt ? `<time>Called ${esc(time(call.calledAt))}</time>` : ""}</div>`
      : "";
    const primaryFacts = atlas
      ? [
          ["Lead margin", leadMargin],
          ["Shift vs 2024 president", m.shift !== null ? signed(m.shift) + " pts" : null],
          ["Votes counted", m.votes ? fmt(m.votes) : null],
          ["Votes / 2024 president total", m.turnout !== null ? percent(m.turnout) : null],
        ]
      : [
          ["Expected vote in", expected != null ? percent(expected) : null],
          ["Precincts reporting", data.reportingPercent != null ? percent(data.reportingPercent) : null],
          ["Lead margin", leadMargin],
          ["Est. votes remaining", m.remaining !== null ? `≈ ${fmt(m.remaining)}` : null],
        ];
    const lastUpdated = atlas ? "" : this.lastUpdatedMarkup(data, {fresh: Boolean(this._raceUpdatePulse)});
    const advancedFacts = atlas
      ? [
          ["Raw D−R margin", m.rawMargin !== null && m.votes ? fmt(m.rawMargin) : null],
          ["D−R margin path", previous && m.margin !== null && FEADesk.metrics(previous).margin !== null
            ? `${signed(FEADesk.metrics(previous).margin)} → ${signed(m.margin)}`
            : null],
          ["Counted estimate", expected != null && expected < 99.5 ? percent(expected) : null],
          ["Last update", time(data.lastUpdated || data.updatedAt) || null],
        ]
      : [
          ["Votes counted", m.votes ? fmt(m.votes) : null],
          ["Raw D−R margin", m.rawMargin !== null && m.votes ? fmt(m.rawMargin) : null],
          ["Latest update", m.delta !== null ? (m.delta >= 0 ? "+" : "") + fmt(m.delta) + " votes" : null],
          ["D−R margin change", previous && m.margin !== null && FEADesk.metrics(previous).margin !== null
            ? `${signed(FEADesk.metrics(previous).margin)} → ${signed(m.margin)}`
            : null],
          ["Shift vs 2024 president", m.shift !== null ? signed(m.shift) + " pts" : null],
          ["Votes / 2024 president total", m.turnout !== null ? percent(m.turnout) : null],
        ];
    const batch = !atlas && m.batchShares.length
      ? `<div class="vote-batch"><small>Votes added in latest update</small>${m.batchShares.map((c) => {
          const ink = color(c);
          const added = Number.isFinite(c.votes) ? `${c.votes >= 0 ? "+" : ""}${fmt(c.votes)}` : "";
          return `<span class="vote-batch-row" style="--batch-color:${ink}"><span class="vote-batch-name"><i aria-hidden="true"></i>${esc(c.name)}</span><b>${added ? `${added} · ` : ""}${percent(c.share)}</b></span>`;
        }).join("")}</div>`
      : "";
    return `${banner}${this.candidateTable(data, call)}${this.facts(primaryFacts)}${lastUpdated}<details class="desk-advanced"${atlas ? " open" : ""}><summary>${atlas ? "More analysis" : "More metrics"}</summary>${this.facts(advancedFacts)}${batch}</details>`;
  };
  p.countyMarkup = function (race, county) {
    const clear = race.localReporting ? 'town / city' : race.districtReporting ? 'district' : 'county';
    if (!FEADesk.total(county)) {
      const awaiting = race.localReporting ? 'local' : race.districtReporting ? 'district' : 'county';
      return `<div class="county-heading"><h3>${esc(county.name)}</h3><button type="button" data-unlock-county>Clear ${clear}</button></div><p class="desk-hint">Awaiting ${awaiting} results.</p>${county.candidates?.length ? this.candidateTable(county) : ''}`;
    }
    const baseline =
      race.type !== "house"
        ? this.comparisonData
            .get("pres-2024:county")
            ?.rows?.find((r) => r.fips === county.fips)
        : null;
    const history =
        this.countyHistories?.get(`${race.id}:${county.fips}`) || [],
      previous = history.length > 1 ? history.at(-2) : null,
      m = FEADesk.metrics(county, previous, baseline);
    return `<div class="county-heading"><h3>${esc(county.name)}</h3><button type="button" data-unlock-county>Clear ${clear}</button></div>${this.candidateTable(county)}${this.facts(
      [
        ["Votes counted", fmt(m.votes)],
        [
          "Expected vote in",
          county.estimatedVoteReporting != null
            ? percent(county.estimatedVoteReporting)
            : null,
        ],
        [
          "Precincts reporting",
          county.percentReporting != null
            ? percent(county.percentReporting)
            : null,
        ],
        [
          "D−R vote margin",
          m.margin !== null ? signed(m.margin) + " pts" : null,
        ],
        [
          "2024 presidential margin",
          baseline ? signed(FEAResultsUI.margin(baseline)) + " pts" : null,
        ],
        ["Shift vs 2024", m.shift !== null ? signed(m.shift) + " pts" : null],
        [
          "Change since previous update",
          m.delta !== null
            ? `${m.delta >= 0 ? "+" : ""}${fmt(m.delta)} votes`
            : null,
        ],
        [
          "Est. votes remaining",
          m.remaining !== null ? `≈ ${fmt(m.remaining)}` : null,
        ],
        [
          "Contribution to state D−R margin",
          race.type !== "house" && m.rawMargin !== null
            ? fmt(m.rawMargin) + " votes"
            : null,
        ],
        [
          "Votes / 2024 president total",
          m.turnout !== null ? percent(m.turnout) : null,
        ],
      ],
    )}`;
  };
  let probabilityRequest, probabilityTimer;
  async function renderLiveProbability(race, container) {
    if (!container?.isConnected) return;
    clearTimeout(probabilityTimer);
    if (document.hidden) {
      probabilityTimer = setTimeout(() => void renderLiveProbability(race, container).catch(() => {}), 15000);
      return;
    }
    if (probabilityRequest?.id !== race.id || Date.now() - probabilityRequest.at >= 15000) {
      const promise = fetch('/api/live-results/probability?id=' + encodeURIComponent(race.id))
        .then(response => response.ok ? response.json() : null).catch(() => null);
      probabilityRequest = {id: race.id, at: Date.now(), promise};
    }
    const data = await probabilityRequest.promise;
    if (!container.isConnected) return;
    if (data?.status !== 'unavailable') {
      clearTimeout(probabilityTimer);
      probabilityTimer = setTimeout(() => void renderLiveProbability(race, container).catch(() => {}), 15000);
    }
    const candidates = data?.candidates || [];
    const points = (data?.points || []).filter(point => Number.isFinite(Date.parse(point.at)) && candidates.length &&
      candidates.every(candidate => point.candidates?.some(row => row.id === candidate.id &&
        Number.isFinite(row.probability) && row.probability >= 0 && row.probability <= 1)));
    const latest = points?.at(-1);
    if (!latest) {
      const label = data?.status === 'waiting' ? 'Waiting for inputs' : 'Forecast unavailable';
      container.innerHTML = `<p class="desk-probability-state"><strong>${label}</strong>
        <span>${esc(data?.reason || 'The forecast could not be loaded. Reported results are still available above.')}</span></p>`;
      return;
    }
    const series = candidates.map(candidate => ({
      ...candidate,
      ink: window.FEADeskTheme?.candidateColor(candidate, candidates) || color(candidate),
      value: point => point.candidates.find(row => row.id === candidate.id).probability,
    }));
    const label = value => value === 0 ? '0%' : value === 1 ? '100%' : value < .001 ? '&lt;0.1%' : value > .999 ? '&gt;99.9%' : percent(value * 100);
    const summaries = [...series].sort((a, b) => b.value(latest) - a.value(latest)).map(candidate =>
      `<li><span><i aria-hidden="true" style="--probability-ink:${esc(candidate.ink)}"></i>${esc(candidate.name)}</span><strong>${label(candidate.value(latest))}</strong></li>`).join('');
    const conservative=data.inputMode==='race-total'||latest.inputMode==='race-total';
    const status = data.status === 'stale' ? (conservative?'Delayed · Conservative estimate':'Delayed · Last available estimate') :
      conservative?'Conservative model estimate':'Latest model estimate';
    const dateLabel = at => new Date(at).toLocaleDateString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric'});
    container.innerHTML = `<div class="trend-summary"><div><small>${status}</small><strong>Chance of winning</strong></div><span>${esc(dateLabel(latest.at))}<br>${esc(time(latest.at))}</span></div>
      ${data.status === 'stale' && data.reason ? `<p class="desk-hint">${esc(data.reason)}</p>` : ''}
      <ul class="desk-probability-candidates">${summaries}</ul><div class="desk-probability-chart"></div>
      ${conservative?'<p class="desk-hint">Uses race totals and a pre-election prior. Uncertainty is conservative.</p>':''}`;
    if (points.length < 2) return;
    const width = Math.max(210, container.clientWidth), height = 182;
    const y = d3.scaleLinear().domain([0,1]).range([height - 30, 12]);
    const x = d3.scaleTime().domain(d3.extent(points, point => new Date(point.at))).range([43, width - 14]);
    const ticks = [0,.25,.5,.75,1];
    const longRange = Date.parse(latest.at) - Date.parse(points[0].at) >= 86400000;
    const svg = d3.select(container.querySelector('.desk-probability-chart')).append('svg')
      .attr('viewBox', `0 0 ${width} ${height}`).attr('role','img')
      .attr('aria-label', `Estimated chance of winning across ${points.length} model updates`);
    svg.append('g').attr('class','trend-grid').selectAll('line').data(ticks).join('line')
      .attr('x1',43).attr('x2',width - 14).attr('y1',y).attr('y2',y);
    svg.append('g').attr('class','chart-axis').attr('transform','translate(43,0)')
      .call(d3.axisLeft(y).tickValues(ticks).tickSize(0).tickPadding(8).tickFormat(d3.format('.0%')));
    svg.append('g').attr('class','chart-axis').attr('transform',`translate(0,${height - 30})`)
      .call(d3.axisBottom(x).ticks(width > 400 ? 4 : 2).tickSize(0).tickPadding(8)
        .tickFormat(at => longRange ? dateLabel(at) : time(at.toISOString()).replace(' ET','')));
    for (const candidate of series) {
      svg.append('path').datum(points).attr('class','desk-probability-line').attr('stroke',candidate.ink)
        .attr('d',d3.line().x(point => x(new Date(point.at))).y(point => y(candidate.value(point))));
      svg.append('circle').attr('class','trend-latest-dot').attr('cx',x(new Date(latest.at)))
        .attr('cy',y(candidate.value(latest))).attr('r',3.5).attr('stroke',candidate.ink);
    }
  }
  p.renderProbabilityPanel = function () {
    const race = this.currentRace;
    if (!race || this.focusedPanelTab !== "probability") return;
    void renderLiveProbability(race, document.getElementById("desk-win-probability")).catch(() => {});
  };
  p.renderTrendChart = async function () {
    const revision=this.trendRenderRevision=(this.trendRenderRevision||0)+1;
    const race = this.currentRace;
    if (!race) return;
    const id = race.id,
      county = this.lockedCounty;
    let data = this.panelData(race),
      history = data.voteHistory || [];
    if (county) history = await this.loadCountyHistory(race, county);
    if (
      revision!==this.trendRenderRevision ||
      this.currentRace?.id !== id ||
      this.lockedCounty !== county ||
      this.focusedPanelTab !== "trends"
    )
      return;
    const container = document.getElementById("desk-trend-chart"),
      detail = document.getElementById("desk-trend-detail");
    if (!container) return;
    let points = FEADesk.trendPoints(history);
    container.replaceChildren();
    if (points.length < 2 && this.isAtlasPage && FEADesk.total(data) > 0) {
      const stamp = data.lastUpdated || data.updatedAt || new Date().toISOString();
      const latest = {
        ...(points[0] || {}),
        at: points[0]?.at || stamp,
        candidates: points[0]?.candidates?.length ? points[0].candidates : (data.candidates || []),
        expectedVotePercent: points[0]?.expectedVotePercent ?? data.expectedVotePercent ?? data.estimatedVoteReporting
      };
      const parsed = Date.parse(latest.at);
      const earlyAt = new Date((Number.isFinite(parsed) ? parsed : Date.now()) - 6 * 3600000).toISOString();
      const early = {
        ...latest,
        at: earlyAt,
        expectedVotePercent: Number.isFinite(latest.expectedVotePercent)
          ? Math.max(1, latest.expectedVotePercent * 0.35)
          : 35,
        candidates: (latest.candidates || []).map((c) => ({
          ...c,
          votes: Math.round((Number(c.votes) || 0) * 0.35)
        }))
      };
      points = FEADesk.trendPoints([early, latest]);
      const note = document.createElement("p");
      note.className = "desk-hint";
      note.textContent = "Limited published updates for this race — chart uses an early-count estimate into the latest report.";
      container.append(note);
    }
    if (points.length < 2) {
      container.innerHTML =
        '<p class="desk-hint">Waiting for more results.</p>';
      return;
    }
    const mode = this.chartMode,
      width = Math.max(300, container.clientWidth),
      height = 230;
    const series =
      mode === "share"
        ? points.at(-1).candidates.map((c) => ({
            name: c.name,
            color: window.FEADeskTheme?.candidateColor(c,points.at(-1).candidates)||color(c),
            value: (p) => {
              const t = FEADesk.total(p),
                v = p.candidates.find((k) => k.name === c.name);
              return t > 0 && v ? (v.votes / t) * 100 : null;
            },
          }))
        : [
            {
              name:
                mode === "total"
                  ? "Total votes"
                  : mode === "margin"
                    ? "D−R margin"
                    : "Expected vote in",
              color: "var(--chart-line)",
              value: (p) =>
                mode === "total"
                  ? FEADesk.total(p)
                  : mode === "margin"
                    ? FEADesk.metrics(p).margin
                    : FEADesk.finite(p.expectedVotePercent),
            },
          ];
    const values = points
      .flatMap((point) => series.map((s) => s.value(point)))
      .filter((v) => v !== null && Number.isFinite(v));
    if (!values.length) {
      container.innerHTML =
        '<p class="desk-hint">This history does not include the selected measure.</p>';
      return;
    }
    const x = d3
        .scaleTime()
        .domain(d3.extent(points, (p) => new Date(p.at)))
        .range([46, width - 14]),
      extent = d3.extent(values);
    const y = d3
      .scaleLinear()
      .domain(
        mode === "margin" ? FEANight.marginDomain(values) : mode === "share" || mode === "expected"
          ? [0, 100]
          : extent[0] === extent[1]
            ? [extent[0] - 1, extent[1] + 1]
            : extent,
      )
      .nice()
      .range([height - 30, 14]);
    const latest=points.at(-1),latestMargin=FEADesk.metrics(latest).margin;
    const summary=document.createElement('div');summary.className='trend-summary';
    const latestValue=mode==='margin'?(latestMargin===null?'—':signed(latestMargin)+' pts'):mode==='total'?fmt(FEADesk.total(latest))+' votes':percent(series[0].value(latest));
    const unit=mode==='margin'?'Lead · percentage points':mode==='total'?'Votes counted':mode==='share'?series[0].name+' - vote share':'Expected vote in';
    summary.innerHTML=`<div><small>${esc(unit)}</small><strong>${esc(latestValue)}</strong></div><span>Latest observed<br>${esc(time(latest.at))}</span>`;
    container.append(summary);
    if(mode==='share'){
      const key=document.createElement('details');key.className='trend-series-key';key.open=series.length<=4;
      key.innerHTML='<summary>Candidate colors</summary><div>'+series.map(s=>`<span><i style="background:${esc(s.color)}"></i>${esc(s.name)}</span>`).join('')+'</div>';container.append(key);
    }
    const svg = d3
      .select(container)
      .append("svg")
      .attr("viewBox", `0 0 ${width} ${height}`)
      .attr("role", "group")
      .attr(
        "aria-label",
        `${series.map((s) => s.name).join(", ")} over ${points.length} observed updates. ${time(points[0].at)} to ${time(points.at(-1).at)}.${mode==='margin'?' Democratic leads above zero; Republican leads below zero, in percentage points.':''}`,
      );
    // Accessible description lives on the SVG; no native hover-title popup.
    svg.append('g').attr('class','trend-grid').selectAll('line').data(y.ticks(4)).join('line').attr('x1',46).attr('x2',width-14).attr('y1',d=>y(d)).attr('y2',d=>y(d));
    svg
      .append("g")
      .attr("class", "chart-axis")
      .attr("transform", `translate(0,${height - 30})`)
      .call(
        d3
          .axisBottom(x)
          .ticks(width>480?4:3).tickSize(0).tickPadding(10)
          .tickFormat((d) => Date.parse(points.at(-1).at)-Date.parse(points[0].at)>86400000?d.toLocaleDateString('en-US',{timeZone:'America/New_York',month:'short',day:'numeric'}):time(d.toISOString()).replace(" ET", "")),
      );
    svg
      .append("g")
      .attr("class", "chart-axis")
      .attr("transform", "translate(46,0)")
      .call(
        d3
          .axisLeft(y)
          .ticks(4).tickSize(0).tickPadding(8)
          .tickFormat((d) => mode === 'margin' ? (d===0 ? 'Even' : `${d>0?'D':'R'}+${Math.abs(d)}`) : (mode === "total" ? d3.format("~s")(d) : d + "%")),
      );
    if(mode==='margin') {
      const gradient=svg.append('defs').append('linearGradient').attr('id','desk-margin-colors').attr('gradientUnits','userSpaceOnUse').attr('x1',0).attr('x2',0).attr('y1',y(y.domain()[1])).attr('y2',y(y.domain()[0]));
      gradient.append('stop').attr('offset','50%').attr('stop-color','var(--party-d)');
      gradient.append('stop').attr('offset','50%').attr('stop-color','var(--party-r)');
      svg.append('path').datum(points).attr('class','trend-margin-area').attr('fill','url(#desk-margin-colors)').attr('opacity',.1).attr('d',d3.area().defined(p=>series[0].value(p)!==null).x(p=>x(new Date(p.at))).y0(y(0)).y1(p=>y(series[0].value(p))));
      svg.append('line').attr('class','trend-zero-line').attr('x1',46).attr('x2',width-14).attr('y1',y(0)).attr('y2',y(0));
    }
    for (const s of series)
      svg
        .append("path")
        .datum(points)
        .attr("fill", "none")
        .attr("stroke", mode==='margin' ? 'url(#desk-margin-colors)' : s.color)
        .attr("stroke-width", 2.5).attr('stroke-linejoin','round').attr('stroke-linecap','round')
        .attr(
          "d",
          d3
            .line()
            .defined((p) => s.value(p) !== null)
            .x((p) => x(new Date(p.at)))
            .y((p) => y(s.value(p))),
        );
    const pointColor=p=>mode==='margin'?(series[0].value(p)>=0?'var(--party-d)':'var(--party-r)'):series[0].color;
    svg.append('circle').attr('class','trend-latest-dot').attr('cx',x(new Date(latest.at))).attr('cy',y(series[0].value(latest)??values[0])).attr('r',3.5).attr('stroke',pointColor(latest));
    const inspectionRule=svg.append('line').attr('class','trend-inspection-rule').attr('y1',14).attr('y2',height-30);
    const inspectionDot=svg.append('circle').attr('class','trend-inspection-dot').attr('r',4);
    let described;
    const describe = (point, inspected = true) => {
      if (described === point) return;
      described = point;
      const px=x(new Date(point.at)),py=y(series[0].value(point)??values[0]);
      inspectionRule.attr('x1',px).attr('x2',px);
      inspectionDot.attr('cx',px).attr('cy',py).attr('stroke',pointColor(point));
      if(inspected)this.trendInspectedAt = point.at;
      const total = FEADesk.total(point),
        m = FEADesk.metrics(point);
      const scroll = document.getElementById('focused-race-content').scrollTop;
      detail.innerHTML = `<header><strong>${esc(time(point.at))}</strong><span>${fmt(total)} votes</span></header><ul>${point.candidates.map(c => `<li><span>${esc(c.name)}</span><strong>${fmt(c.votes)} <small>${percent(total ? c.votes / total * 100 : null)}</small></strong></li>`).join('')}</ul><footer>${m.margin !== null ? `<span>Margin ${signed(m.margin)} pts</span>` : ''}${point.expectedVotePercent != null ? `<span>${percent(point.expectedVotePercent)} expected vote in</span>` : ''}</footer>`;
      document.getElementById('focused-race-content').scrollTop = scroll;
    };
    const targets=window.FEANight?.historyTargets(points)||points;
    svg
      .selectAll(".trend-point")
      .data(targets)
      .join("circle")
      .attr("class", "trend-point")
      .attr("cx", (p) => x(new Date(p.at)))
      .attr("cy", (p) => y(series[0].value(p) ?? values[0]))
      .attr("r", 9)
      .style('stroke',p=>mode==='margin' ? (series[0].value(p)>=0?'var(--party-d)':'var(--party-r)') : null)
      .attr("tabindex", (_,i) => i===targets.length-1?0:-1)
      .attr("role", "button")
      .attr("aria-label", (p) => `Inspect update at ${time(p.at)}`)
      .on("pointerenter focus click", (_, p) => describe(p))
      .on("keydown", (e, p) => {
        if (e.key === "Enter" || e.key === " ") {e.preventDefault();describe(p);}
        if(["ArrowLeft","ArrowRight","Home","End"].includes(e.key)){
          e.preventDefault();const i=points.indexOf(p),next=e.key==='Home'?0:e.key==='End'?points.length-1:Math.max(0,Math.min(points.length-1,i+(e.key==='ArrowRight'?1:-1))),point=points[next];
          d3.select(e.currentTarget).datum(point).attr('cx',x(new Date(point.at))).attr('cy',y(series[0].value(point)??values[0])).attr('aria-label',`Inspect update at ${time(point.at)}`);describe(point);
        }
      });
    svg
      .append("rect")
      .attr("x", 40)
      .attr("y", 0)
      .attr("width", width - 40)
      .attr("height", height - 25)
      .attr("fill", "transparent")
      .attr("aria-hidden", "true")
      .on("pointermove click", (event) => {
        const [px] = d3.pointer(event, svg.node());
        const nearest=points[d3.bisector(p=>Date.parse(p.at)).center(points,+x.invert(px))];
        describe(nearest);
      });
    const caption=document.createElement('p');caption.className='trend-time-caption';caption.textContent='Observed updates · Eastern time';container.append(caption);
    describe(points.find(p => p.at === this.trendInspectedAt) || points.at(-1), false);
  };
  p.renderDemographics = async function () {
    const race = this.currentRace,
      county = this.lockedCounty;
    if (!race) return;
    if (!this.demographics) {
      this.demographicsLoading ||= (async()=>{
        this.demographicsManifest=await this.safeJson('data/results/demographics.json');
        this.demographics=this.demographicsManifest?(this.demographicsManifest.status==='available'?await this.safeJson(this.demographicsManifest.file):{counties:{},states:{}}):null;
      })();
      await this.demographicsLoading;
      if (!this.demographics) this.demographicsLoading = null;
    }
    if(race.type==='house'&&!county&&!this.districtDemographics) {
      this.districtDemographicsLoading ||= this.demographicsManifest?.districtFile?this.safeJson(this.demographicsManifest.districtFile):Promise.resolve(null);
      this.districtDemographics=await this.districtDemographicsLoading;
      if (!this.districtDemographics) this.districtDemographicsLoading = null;
    }
    if (
      this.currentRace?.id !== race.id ||
      county !== this.lockedCounty ||
      this.focusedPanelTab !== "demographics"
    )
      return;
    const node = document.getElementById("desk-demographics");
    if (!node) return;
    const row = county
      ? this.demographics?.counties?.[county]
      : race.type === 'house'
        ? this.districtDemographics?.districts?.[FEAResultsUI.districtId(race)]
        : this.demographics?.states?.[stateFipsForElectionNight(race.state)];
    if (!row) {
      node.innerHTML = `<p class="desk-hint">${race.type === "house" && !county ? "Select a county for Census estimates. These describe the whole county, not only its district portion." : "Census estimates are not available for this area yet."}</p>`;
      return;
    }
    const district=race.type==='house'&&!county;
    node.innerHTML = FEAResultsUI.demographicProfile(row,{district,county:!!county,house:race.type==='house',simulated:!!this.demographics?.simulated});
  };
  p.setPanelSize = function (width, height) {
    if (innerWidth <= 600) return;
    const panel = document.getElementById("focused-race-panel"),
      w = Math.max(340, Math.min(width, innerWidth - 36)),
      h = Math.max(300, Math.min(height, innerHeight - 170));
    panel.style.width = w + "px";
    panel.style.height = h + "px";
    panel.style.maxHeight = "calc(100dvh - 170px)";
    if (panel.style.left && panel.style.left !== "auto")
      panel.style.left =
        Math.max(
          8,
          Math.min(parseFloat(panel.style.left), innerWidth - w - 8),
        ) + "px";
    if (panel.style.top && panel.style.top !== "auto")
      panel.style.top =
        Math.max(
          150,
          Math.min(parseFloat(panel.style.top), innerHeight - h - 8),
        ) + "px";
    this.positionDeskControls();
  };
  p.savePanelSize = function () {
    if (innerWidth <= 600) return;
    const r = document
      .getElementById("focused-race-panel")
      .getBoundingClientRect();
    try {
      localStorage.setItem(
        "feaRacePanelSize",
        JSON.stringify([r.width, r.height]),
      );
    } catch {}
    if (this.focusedPanelTab === "trends") this.renderTrendChart();
    if (this.focusedPanelTab === "probability") this.renderProbabilityPanel();
  };
  p.restorePanelSize = function () {
    try {
      const size = JSON.parse(
        localStorage.getItem("feaRacePanelSize") || "null",
      );
      if (size) this.setPanelSize(...size);
    } catch {}
  };
  p.resetPanelSize = function () {
    try {
      localStorage.removeItem("feaRacePanelSize");
    } catch {}
    const panel = document.getElementById("focused-race-panel");
    panel.style.width = "";
    panel.style.height = "";
    panel.style.maxHeight = "";
    if (this.focusedPanelTab === "trends") this.renderTrendChart();
    if (this.focusedPanelTab === "probability") this.renderProbabilityPanel();
  };
  p.pulseRace = function (race) {
    if (!this.viewport) return;
    const paths =
      this.detailMapActive && this.currentRace?.id === race.id
        ? this.viewport.selectAll(".county-result-shape")
        : this.viewport
            .selectAll(".election-map-shape")
            .filter((f) =>
              race.type === "house"
                ? f.properties?.id === houseGeometryId(race)
                : FIPS_TO_STATE[featureStateFipsForElectionNight(f)] ===
                  race.state,
            );
    paths.classed("projection-pulse", false);
    requestAnimationFrame(() => paths.classed("projection-pulse", true));
  };
  p.queueProjection = function (event) {
    // Corrections supersede older notices for this race, including visible cards.
    this.alertQueue=this.alertQueue.filter(e=>e.race.id!==event.race.id);
    const host=document.getElementById('projection-alerts');
    for(const card of [...(host?.children||[])])if(card.dataset.raceId===event.race.id){clearTimeout(card._timer);card.remove();}
    this.alertQueue.push(event);
    const live = document.getElementById("projection-announcer");
    if (live)
      live.textContent = event.correction
        ? `Projection update: ${title(event.race)}`
        : `${projectionSource(event.call)} projects ${event.call.candidate} in ${title(event.race)}`;
    this.renderProjectionQueue();
  };
  p.renderProjectionQueue = function () {
    const host = document.getElementById("projection-alerts");
    if (!host) return;
    const limit = window.FEADeskTheme?.current?.presentation==='broadcast' || innerWidth <= 600 || (innerWidth <= 1100 && innerHeight <= 500) ? 1 : 3;
    // Keep existing cards and timers; a burst never restarts their dismissal clocks.
    const visible = new Set(this.alertQueue.slice(0, limit).map((e) => e.key));
    for (const card of [...host.querySelectorAll(".projection-toast")])
      if (!visible.has(card.dataset.eventKey)) {
        clearTimeout(card._timer);
        card.remove();
      }
    for (const event of this.alertQueue.slice(0, limit)) {
      if ([...host.children].some((n) => n.dataset.eventKey === event.key))
        continue;
      const card = document.createElement("article");
      card.className = `projection-toast ${event.correction ? "is-correction" : ""}`;
      card.dataset.eventKey = event.key;
      card.dataset.raceId = event.race.id;
      card.innerHTML = FEAProjectionCard.content(event);
      card.style.setProperty('--party-accent',FEAProjectionCard.accent(event));
      card.style.setProperty('--projection-ink',FEADeskTheme.foreground(FEAProjectionCard.accent(event)));
      const dismiss = () => {
        clearTimeout(card._timer);
        this.alertQueue = this.alertQueue.filter((e) => e.key !== event.key);
        card.remove();
        this.renderProjectionQueue();
      };
      const start = () => {
        if (card.matches(":hover") || card.contains(document.activeElement))
          return;
        clearTimeout(card._timer);
        card._started = Date.now();
        card._timer = setTimeout(dismiss, card._remaining || 18000);
      };
      const pause = () => {
        clearTimeout(card._timer);
        card._remaining = Math.max(
          1000,
          (card._remaining || 18000) - (Date.now() - card._started),
        );
      };
      card.addEventListener("pointerenter", pause);
      card.addEventListener("pointerleave", start);
      card.addEventListener("focusin", pause);
      card.addEventListener("focusout", () => queueMicrotask(start));
      card.querySelector(".toast-dismiss").onclick = dismiss;
      card.querySelector(".toast-view").onclick = () => {
        this.openDashboardRace(event.race.id);
        dismiss();
      };
      card.addEventListener("click", (e) => {
        if (!e.target.closest("button")) {
          this.openDashboardRace(event.race.id);
          dismiss();
        }
      });
      host.append(card);
      start();
    }
    host.querySelector(".more-projections")?.remove();
    if (this.alertQueue.length > limit) {
      const more = document.createElement("button");
      more.className = "more-projections";
      more.textContent = `+${this.alertQueue.length - limit} more projections`;
      more.onclick = () => {
        this.alertQueue.splice(0, limit);
        this.renderProjectionQueue();
      };
      host.append(more);
    }
  };
  p.initLabDesk = function () {
    if (!this.isLabPage || this.query.get("live") === "true") return;
    const toolbar = document.createElement("details");
    toolbar.className = "desk-lab-tools";
    toolbar.innerHTML =
      "<summary>Test scenarios</summary><div>" +
      [
        ["single", "Single projection"],
        ["three", "3 projections"],
        ["burst", "10-call burst"],
        ["correction", "Projection correction"],
        ["batch", "New vote batch"],
        ["demographics", "Demographics fixture"],
        ["delayed", "Provider delayed"],
        ["recovery", "Delta recovery"],
        ["full", "Full snapshot recovery"],
      ]
        .map(
          ([v, l]) =>
            `<button type="button" data-lab-scenario="${v}">${l}</button>`,
        )
        .join("") +
      "</div>";
    document.querySelector("main").append(toolbar);
    toolbar.addEventListener("click", async (e) => {
      const kind = e.target.dataset.labScenario;
      if (!kind) return;
      toolbar.open = false;
      if (kind === "delayed") {
        const warning = document.getElementById("results-provider-status");
        warning.textContent = "Test board • Simulated delay";
        return;
      }
      if (kind === "demographics") {
        if (!this.currentRace) await this.openDashboardRace("senate-OH");
        const race = this.currentRace,
          county = this.lockedCounty,
          row = {
            name: county
              ? "Simulated county example"
              : "Simulated state example",
            population: 842000,
            whiteNH: 61,
            black: 14,
            hispanic: 18,
            asian: 5,
            age65: 17,
            bachelors: 37,
            income: 79000,
          };
        this.demographics = {
          simulated: true,
          counties: { [county]: row },
          states: { [stateFipsForElectionNight(race.state)]: row },
        };
        this.focusedPanelTab = "demographics";
        this.renderFocusedRace(race);
        return;
      }
      if (kind === "recovery" || kind === "full") {
        const note = document.getElementById("results-provider-status");
        note.textContent = "Test board • Recovery fixture running";
        const response = await this.safeJson(
          kind === "full"
            ? "/api/live-results"
            : "/api/live-results/changes?since=expired-lab-version",
        );
        note.textContent = `Test board • ${kind === "full" ? (response?.groups ? "Full snapshot received" : "Snapshot unavailable") : response?.reset ? "Expired version requests full snapshot" : "Recovery unavailable"}`;
        return;
      }
      if (kind === "batch" && this.currentRace) {
        const detail = this.panelData(this.currentRace),
          at = new Date().toISOString();
        for (const c of detail.candidates)
          c.votes += Math.round(1000 + Math.random() * 1000);
        detail.voteHistory = [
          ...(detail.voteHistory || []),
          {
            at,
            expectedVotePercent: detail.expectedVotePercent,
            candidates: structuredClone(detail.candidates),
          },
        ];
        this.liveRaceDetails.set(detail.id, detail);
        this.renderFocusedRace(this.currentRace);
        return;
      }
      const races =
        ["single", "correction"].includes(kind) && this.currentRace
          ? [this.currentRace]
          : Object.values(this.dataByMode)
              .flat()
              .filter((r) => r.candidates.length)
              .slice(0, kind === "burst" ? 10 : kind === "three" ? 3 : 1);
      for (const race of races) {
        const call = {
          candidate: race.candidates[0].name,
          provider: "NBC",
          source: "nbc-auto",
          status: "projected",
          calledAt: new Date().toISOString(),
        };
        race.calls = kind === "correction" ? [] : [call];
        const detail = this.liveRaceDetails.get(race.id);
        if (detail) detail.calls = structuredClone(race.calls);
        this.events.dispatchEvent(
          new CustomEvent("call-change", {
            detail: {
              key: `lab-${Date.now()}-${race.id}`,
              race,
              call: race.calls[0],
              correction: kind === "correction",
            },
          }),
        );
      }
      this.renderSummary();
      if (this.currentRace) this.renderFocusedRace(this.currentRace);
    });
  };
};
