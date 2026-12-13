(function () {
  const DATA_URL = "/data/dpi/index-v2.json?v=20261213-dpi6";
  const STATE_MAP_URL = "/data/features/polling-bias-map.json?v=20261112-dpi9";
  const HOUSE_SVG_URL = "/data/maps/house-2026.svg?v=20261112-dpi9";

  const state = {
    index: null,
    nationalClimate: null,
    view: "states",
    selectedId: null,
    byId: new Map(),
    sortKey: "lean",
    sortDir: -1,
    filterTier: "all",
    filterScope: "state",
    stateShapes: null,
    housePaths: null,
  };

  const $ = (id) => document.getElementById(id);

  function leanClass(lean) {
    if (!Number.isFinite(lean) || Math.abs(lean) < 0.05) return "is-even";
    return lean > 0 ? "is-dem" : "is-rep";
  }

  /** Saturated fills on navy/slate water; keep clear of water blue. */
  function leanColor(lean) {
    if (!Number.isFinite(lean)) return "#4d5b73";
    const a = Math.abs(lean);
    if (a < 0.5) return "#6b7890";
    const t = Math.min(1, Math.pow(a / 14, 0.65));
    const dem = [32, 112, 224];
    const rep = [214, 52, 68];
    const mid = [108, 118, 140];
    const end = lean > 0 ? dem : rep;
    const mix = mid.map((c, i) => Math.round(c + (end[i] - c) * t));
    return `rgb(${mix.join(",")})`;
  }

  function formatLean(lean) {
    if (!Number.isFinite(lean)) return "-";
    const r = Math.round(lean * 10) / 10;
    if (Math.abs(r) < 0.05) return "EVEN";
    return `${r > 0 ? "D" : "R"} by ${Math.abs(r).toFixed(1)}`;
  }

  function symmetricMarginDomain(values, { floor = 8, step = 4 } = {}) {
    const nums = values.filter(Number.isFinite);
    const maxA = Math.max(floor, ...(nums.length ? nums.map((v) => Math.abs(v)) : [floor]));
    const cap = Math.ceil(maxA / step) * step;
    return [-cap, cap];
  }

  function weightPct(w) {
    return `${Math.round((Number(w) || 0) * 100)}%`;
  }

  function tierLabel(tier) {
    if (tier === "two-election-verified") return "2020 + 2024";
    if (tier === "2024-plus-state-2020") return "2024 + state 2020";
    if (tier === "2024-only") return "2024 only";
    return tier || "-";
  }

  function canonicalizeQuery(raw) {
    const s = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
    if (!s) return null;
    if (/^[A-Z]{2}$/.test(s)) return s;
    if (/^[A-Z]{2}AL$/.test(s)) return `${s.slice(0, 2)}-AL`;
    if (/^[A-Z]{2}-AL$/.test(s)) return s;
    if (/^[A-Z]{2}-\d{1,2}$/.test(s)) {
      const [st, n] = s.split("-");
      return `${st}-${String(Number(n)).padStart(2, "0")}`;
    }
    if (/^[A-Z]{2}\d{1,2}$/.test(s)) return `${s.slice(0, 2)}-${String(Number(s.slice(2))).padStart(2, "0")}`;
    return null;
  }

  async function fetchJson(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Failed to load ${url}`);
    return res.json();
  }

  function indexRows(data) {
    state.byId.clear();
    for (const row of [...data.states, ...data.districts]) state.byId.set(row.id, row);
  }

  function findByQuery(q) {
    const canon = canonicalizeQuery(q);
    if (canon && state.byId.has(canon)) return state.byId.get(canon);
    const lower = String(q || "").trim().toLowerCase();
    if (!lower) return null;
    let partial = null;
    for (const row of state.byId.values()) {
      if (row.name.toLowerCase() === lower) return row;
      if (!partial && row.name.toLowerCase().includes(lower)) partial = row;
    }
    return partial;
  }

  function searchMatches(q) {
    const lower = String(q || "").trim().toLowerCase();
    if (!lower) return [];
    const canon = canonicalizeQuery(q);
    const out = [];
    for (const row of state.byId.values()) {
      if (canon && row.id === canon) out.unshift(row);
      else if (row.id.toLowerCase().includes(lower) || row.name.toLowerCase().includes(lower)) out.push(row);
      if (out.length >= 10) break;
    }
    return out;
  }

  function setView(view) {
    state.view = view;
    $("dpi-view-states").classList.toggle("is-active", view === "states");
    $("dpi-view-districts").classList.toggle("is-active", view === "districts");
    $("dpi-view-states").setAttribute("aria-pressed", String(view === "states"));
    $("dpi-view-districts").setAttribute("aria-pressed", String(view === "districts"));
    $("dpi-map").classList.toggle("path-dense", view === "districts");
    if (view === "districts" && state.filterScope === "state") {
      state.filterScope = "district";
      $("dpi-filter-scope").value = "district";
      renderTable();
    }
    if (view === "states" && state.filterScope === "district") {
      state.filterScope = "state";
      $("dpi-filter-scope").value = "state";
      renderTable();
    }
    drawMap();
  }

  function selectJurisdiction(id, { scrollInspector = false } = {}) {
    const row = state.byId.get(id);
    if (!row) return;
    state.selectedId = id;
    if (row.scope === "state" && state.view !== "states") setView("states");
    if (row.scope === "district" && state.view !== "districts") setView("districts");
    renderInspector(row);
    highlightSelection();
    markTableActive(id);
    const url = new URL(location.href);
    url.searchParams.set(row.scope === "state" ? "state" : "district", id);
    if (row.scope === "state") url.searchParams.delete("district");
    else url.searchParams.delete("state");
    history.replaceState(null, "", url);
    if (scrollInspector && matchMedia("(max-width: 960px)").matches) {
      $("dpi-inspector").scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
    }
  }

  function confidenceLabel(conf) {
    if (!conf) return null;
    if (typeof conf === "string") return conf;
    return conf.label || conf.level || null;
  }

  function formatShift(shift) {
    if (!Number.isFinite(shift) || Math.abs(shift) < 0.05) return null;
    const abs = Math.abs(shift).toFixed(1);
    return shift > 0 ? `+${abs} D since prior` : `+${abs} R since prior`;
  }

  function renderInspector(row) {
    $("dpi-ins-name").textContent = row.name;
    const score = $("dpi-ins-score");
    score.textContent = row.display;
    score.className = `dpi-score ${leanClass(row.lean)}`;
    const basis = $("dpi-ins-basis");
    if (basis) {
      basis.textContent = `Presidential baseline · ${tierLabel(row.tier)} · published index below`;
    }

    const meta = $("dpi-ins-meta");
    if (meta) {
      meta.replaceChildren();
      const conf = confidenceLabel(row.evidenceConfidence || row.dynamicAdjustment?.confidence);
      const shiftText = formatShift(row.shiftSincePrior);
      if (conf || shiftText) {
        meta.hidden = false;
        if (conf) {
          const chip = document.createElement("span");
          const level = row.evidenceConfidence?.level || row.dynamicAdjustment?.confidence?.level || "";
          chip.className = `dpi-meta-chip dpi-confidence ${level ? `is-${level}` : ""}`.trim();
          chip.textContent = conf;
          meta.append(chip);
        }
        if (shiftText) {
          const chip = document.createElement("span");
          chip.className = `dpi-meta-chip dpi-shift ${leanClass(row.shiftSincePrior)}`;
          chip.textContent = shiftText;
          meta.append(chip);
        }
      } else {
        meta.hidden = true;
      }
    }

    const pills = $("dpi-year-pills");
    pills.replaceChildren();
    for (const year of [2016, 2020, 2024]) {
      const obs = (row.observations || []).find((o) => o.year === year);
      if (!obs) continue;
      const span = document.createElement("span");
      span.append(`${year} `);
      const chip = document.createElement("span");
      chip.className = `dpi-chip ${leanClass(obs.lean)}`;
      chip.textContent = formatLean(obs.lean);
      span.append(chip);
      pills.append(span);
    }
    drawChart(row);
    drawBlend(row);
  }

  function drawChart(row) {
    const host = $("dpi-chart");
    const obs = (row.observations || []).slice().sort((a, b) => a.year - b.year);
    if (!obs.length || typeof d3 === "undefined") {
      host.replaceChildren();
      host.setAttribute("aria-hidden", "true");
      return;
    }
    host.setAttribute("aria-hidden", "false");
    const width = Math.max(220, host.clientWidth || 240);
    const height = 158;
    const margin = { top: 16, right: 14, bottom: 30, left: 44 };
    const svg = d3.select(host).selectAll("svg").data([null]).join("svg")
      .attr("viewBox", `0 0 ${width} ${height}`)
      .attr("aria-label", `Lean over time for ${row.name}`);
    svg.selectAll("*").remove();

    const x = d3.scalePoint()
      .domain(obs.map((o) => o.year))
      .range([margin.left, width - margin.right])
      .padding(0.45);
    const structural = Number.isFinite(row.structuralMargin) ? row.structuralMargin : null;
    const living = Number.isFinite(row.livingMargin) ? row.livingMargin : null;
    const yDomain = symmetricMarginDomain(
      [...obs.map((o) => o.lean), structural, living].filter(Number.isFinite),
    );
    const y = d3.scaleLinear()
      .domain(yDomain)
      .range([height - margin.bottom, margin.top]);

    const ink = getComputedStyle(host).color || "#c9d4e4";

    svg.append("line")
      .attr("x1", margin.left).attr("x2", width - margin.right)
      .attr("y1", y(0)).attr("y2", y(0))
      .attr("stroke", ink).attr("stroke-opacity", 0.2)
      .attr("stroke-dasharray", "3 4");

    svg.append("g")
      .attr("transform", `translate(0,${height - margin.bottom})`)
      .call(d3.axisBottom(x).tickFormat(d3.format("d")))
      .attr("font-size", 10)
      .call((g) => g.selectAll("line,path").attr("stroke", ink).attr("stroke-opacity", 0.25))
      .call((g) => g.selectAll("text").attr("fill", ink).attr("fill-opacity", 0.75));

    svg.append("g")
      .attr("transform", `translate(${margin.left},0)`)
      .call(d3.axisLeft(y).ticks(4).tickFormat((v) => formatLean(v)))
      .attr("font-size", 9)
      .call((g) => g.selectAll("line,path").attr("stroke", ink).attr("stroke-opacity", 0.25))
      .call((g) => g.selectAll("text").attr("fill", ink).attr("fill-opacity", 0.75));

    if (obs.length >= 2) {
      const line = d3.line()
        .x((d) => x(d.year))
        .y((d) => y(d.lean))
        .curve(d3.curveMonotoneX);

      // Soft area under the trend
      const area = d3.area()
        .x((d) => x(d.year))
        .y0(y(0))
        .y1((d) => y(d.lean))
        .curve(d3.curveMonotoneX);
      svg.append("path")
        .datum(obs)
        .attr("fill", leanColor(row.lean))
        .attr("fill-opacity", 0.14)
        .attr("d", area);

      svg.append("path")
        .datum(obs)
        .attr("fill", "none")
        .attr("stroke", leanColor(row.lean))
        .attr("stroke-opacity", 0.95)
        .attr("stroke-width", 2.75)
        .attr("stroke-linecap", "round")
        .attr("stroke-linejoin", "round")
        .attr("d", line);
    }

    svg.selectAll("circle").data(obs).join("circle")
      .attr("cx", (d) => x(d.year))
      .attr("cy", (d) => y(d.lean))
      .attr("r", 6)
      .attr("fill", (d) => leanColor(d.lean))
      .attr("stroke", "#fff")
      .attr("stroke-width", 1.6);

    svg.append("text")
      .attr("x", margin.left)
      .attr("y", 11)
      .attr("fill", ink)
      .attr("fill-opacity", 0.65)
      .attr("font-size", 9)
      .text("Presidential margin (D+ up, R+ down)");
  }

  function drawBlend(row) {
    const host = $("dpi-blend");
    const caption = $("dpi-blend-caption");
    if (!host || typeof d3 === "undefined") return;

    const adj = row.dynamicAdjustment;
    const structural = row.structuralMargin ?? row.lean;
    const living = row.livingMargin ?? row.lean;

    host.replaceChildren();
    if (caption) caption.hidden = true;
    if (!adj || !Number.isFinite(structural) || !Number.isFinite(living)) {
      host.setAttribute("aria-hidden", "true");
      return;
    }

    const w = adj.weights || {};
    // Three inputs + published — no duplicate "local blend" row, no essay caption.
    const localLabel = (adj.localSignals || []).length === 1
      ? (adj.localSignals[0].label || "Local")
      : "Local";
    const markers = [
      { id: "pres", label: "Pres.", weight: w.structural, margin: structural },
    ];
    if (Number.isFinite(adj.localImplied) && (w.local || 0) > 0.005) {
      markers.push({
        id: "local",
        label: localLabel,
        weight: w.local,
        margin: adj.localImplied,
      });
    }
    if (Number.isFinite(adj.nationalMargin) && (w.national || 0) > 0.005) {
      markers.push({
        id: "climate",
        label: "Ballot",
        weight: w.national,
        margin: adj.nationalMargin,
      });
    }
    markers.push({
      id: "published",
      label: "Index",
      weight: null,
      margin: living,
      emphasis: true,
    });

    host.setAttribute("aria-hidden", "false");
    const width = Math.max(220, host.clientWidth || 240);
    const labelW = 52;
    const valueW = 58;
    const barW = 28;
    const height = 18 + markers.length * 26 + 22;
    const margin = {
      top: 8,
      right: 8 + valueW,
      bottom: 20,
      left: 8 + labelW + barW,
    };
    const yDomain = symmetricMarginDomain(markers.map((m) => m.margin));
    const x = d3.scaleLinear()
      .domain(yDomain)
      .range([margin.left, width - margin.right]);

    const svg = d3.select(host).append("svg")
      .attr("viewBox", `0 0 ${width} ${height}`)
      .attr("role", "img")
      .attr("aria-label", `Blend of signals for ${row.name}`);

    const ink = getComputedStyle(host).color || "#c9d4e4";

    svg.append("line")
      .attr("x1", x(0)).attr("x2", x(0))
      .attr("y1", margin.top)
      .attr("y2", height - margin.bottom)
      .attr("stroke", ink)
      .attr("stroke-opacity", 0.22)
      .attr("stroke-dasharray", "3 4");

    const tickValues = [yDomain[0], 0, yDomain[1]];
    for (const v of tickValues) {
      const xx = x(v);
      const anchor = v === yDomain[0] ? "start" : v === yDomain[1] ? "end" : "middle";
      svg.append("text")
        .attr("x", xx)
        .attr("y", height - 5)
        .attr("text-anchor", anchor)
        .attr("fill", ink)
        .attr("fill-opacity", 0.65)
        .attr("font-size", 8)
        .text(formatLean(v));
    }

    markers.forEach((m, i) => {
      const cy = margin.top + 13 + i * 26;
      const xx = x(m.margin);
      const color = leanColor(m.margin);
      const zero = x(0);

      // Label column (never overlaps the plot)
      svg.append("text")
        .attr("x", 6)
        .attr("y", cy + 3)
        .attr("fill", ink)
        .attr("fill-opacity", m.emphasis ? 0.95 : 0.72)
        .attr("font-size", 9)
        .attr("font-weight", m.emphasis ? 700 : 500)
        .text(m.label);

      // Weight as a short filled bar (visual, not prose)
      if (m.weight != null) {
        const bw = Math.max(2, barW * clamp01(m.weight / 0.7));
        svg.append("rect")
          .attr("x", 6 + labelW)
          .attr("y", cy - 4)
          .attr("width", bw)
          .attr("height", 7)
          .attr("rx", 2)
          .attr("fill", ink)
          .attr("fill-opacity", m.emphasis ? 0.55 : 0.28);
      }

      svg.append("line")
        .attr("x1", zero).attr("x2", xx)
        .attr("y1", cy).attr("y2", cy)
        .attr("stroke", color)
        .attr("stroke-opacity", m.emphasis ? 0.95 : 0.5)
        .attr("stroke-width", m.emphasis ? 2.2 : 1.5);

      svg.append("circle")
        .attr("cx", xx)
        .attr("cy", cy)
        .attr("r", m.emphasis ? 5.5 : 4)
        .attr("fill", color)
        .attr("stroke", "#fff")
        .attr("stroke-width", m.emphasis ? 1.6 : 1.1);

      svg.append("text")
        .attr("x", width - 6)
        .attr("y", cy + 3)
        .attr("text-anchor", "end")
        .attr("fill", color)
        .attr("font-size", 9)
        .attr("font-weight", m.emphasis ? 700 : 500)
        .text(formatLean(m.margin));
    });
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, Number(v) || 0));
  }

  function waterColor() {
    const theme = document.documentElement.dataset.theme || "dark";
    return theme === "light" ? "#9eb0cb" : "#050b16";
  }

  function drawStateMap() {
    const host = $("dpi-map");
    const geometry = state.stateShapes;
    if (!geometry?.states?.length) {
      host.textContent = "Map unavailable.";
      return;
    }
    host.replaceChildren();
    host.setAttribute("aria-busy", "false");
    host.classList.remove("path-dense");

    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", geometry.viewBox || "0 0 960 600");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.setAttribute("role", "presentation");

    const water = document.createElementNS(svgNS, "rect");
    water.setAttribute("width", "960");
    water.setAttribute("height", "600");
    water.setAttribute("fill", waterColor());
    svg.appendChild(water);

    let drawn = 0;
    for (const shape of geometry.states) {
      const row = state.byId.get(shape.abbr);
      if (!row || !shape.d) continue;
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("class", "unit");
      path.setAttribute("d", shape.d);
      path.setAttribute("data-id", shape.abbr);
      path.setAttribute("fill", leanColor(row.lean));
      path.setAttribute("tabindex", "0");
      path.setAttribute("role", "button");
      path.setAttribute("aria-label", `${row.name}, ${row.display}`);
      path.addEventListener("click", () => selectJurisdiction(shape.abbr, { scrollInspector: true }));
      path.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectJurisdiction(shape.abbr, { scrollInspector: true });
        }
      });
      svg.appendChild(path);
      drawn += 1;
    }
    if (drawn < 50) {
      host.textContent = "Map failed to load. Hard-refresh and try again.";
      return;
    }
    host.appendChild(svg);
    highlightSelection();
  }

  function normalizeHouseKey(region, shortName) {
    const regionText = String(region || "").toUpperCase();
    const short = String(shortName || "").toUpperCase();
    const fromShort = canonicalizeQuery(short.replace(/\s+/g, ""));
    if (fromShort) return fromShort;
    const m = regionText.match(/^([A-Z]{2}).*?(\d+|AL|AT[\s-]?LARGE)/);
    if (m) {
      const dist = /AL|AT/.test(m[2]) ? "AL" : String(Number(m[2])).padStart(2, "0");
      return `${m[1]}-${dist}`;
    }
    return canonicalizeQuery(regionText);
  }

  async function loadHousePaths() {
    if (state.housePaths) return state.housePaths;
    const res = await fetch(HOUSE_SVG_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error("House map unavailable");
    const text = await res.text();
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const root = doc.querySelector("svg");
    const viewBox = root?.getAttribute("viewBox") || "0 0 800 501";
    const nodes = [...doc.querySelectorAll('g[map-type="regions"] > path[region], path[region], path[data-id], path[id]')];
    const paths = [];
    for (const node of nodes) {
      const d = node.getAttribute("d");
      if (!d) continue;
      const key = normalizeHouseKey(
        node.getAttribute("region") || node.getAttribute("data-id") || node.getAttribute("id"),
        node.getAttribute("short-name") || node.getAttribute("shortName")
      );
      if (!key || !state.byId.has(key)) continue;
      paths.push({
        key,
        d,
        name: node.getAttribute("long-name") || node.getAttribute("name") || key,
      });
    }
    const byKey = new Map();
    for (const p of paths) if (!byKey.has(p.key)) byKey.set(p.key, p);
    state.housePaths = { viewBox, paths: [...byKey.values()] };
    return state.housePaths;
  }

  async function drawHouseMap() {
    const host = $("dpi-map");
    host.textContent = "Loading districts…";
    try {
      const pack = await loadHousePaths();
      const paths = pack.paths;
      if (!paths.length) throw new Error("No district paths");
      host.replaceChildren();
      host.setAttribute("aria-busy", "false");
      host.classList.add("path-dense");

      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      // Keep the SVG viewBox; do not re-fit from partial joins.
      svg.setAttribute("viewBox", pack.viewBox || "0 0 800 501");
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
      svg.setAttribute("role", "presentation");

      const water = document.createElementNS(svgNS, "rect");
      const vb = (pack.viewBox || "0 0 800 501").split(/\s+/).map(Number);
      water.setAttribute("x", String(vb[0] || 0));
      water.setAttribute("y", String(vb[1] || 0));
      water.setAttribute("width", String(vb[2] || 800));
      water.setAttribute("height", String(vb[3] || 501));
      water.setAttribute("fill", waterColor());
      svg.appendChild(water);

      for (const entry of paths) {
        const row = state.byId.get(entry.key);
        if (!row) continue;
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("class", "unit");
        path.setAttribute("d", entry.d);
        path.setAttribute("data-id", entry.key);
        path.setAttribute("fill", leanColor(row.lean));
        path.setAttribute("tabindex", "0");
        path.setAttribute("role", "button");
        path.setAttribute("aria-label", `${row.name}, ${row.display}`);
        path.addEventListener("click", () => selectJurisdiction(entry.key, { scrollInspector: true }));
        path.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            selectJurisdiction(entry.key, { scrollInspector: true });
          }
        });
        svg.appendChild(path);
      }
      host.appendChild(svg);
      highlightSelection();
    } catch (err) {
      console.error(err);
      host.textContent = "District map unavailable.";
    }
  }

  function drawMap() {
    if (state.view === "states") drawStateMap();
    else drawHouseMap();
  }

  function highlightSelection() {
    $("dpi-map").querySelectorAll("path[data-id]").forEach((p) => {
      p.classList.toggle("is-selected", p.dataset.id === state.selectedId);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function filteredRows() {
    let rows = [...state.index.states, ...state.index.districts];
    if (state.filterScope !== "all") rows = rows.filter((r) => r.scope === state.filterScope);
    if (state.filterTier !== "all") rows = rows.filter((r) => r.tier === state.filterTier);
    const key = state.sortKey;
    const dir = state.sortDir;
    rows.sort((a, b) => {
      const av = key === "lean" ? a.lean : a[key];
      const bv = key === "lean" ? b.lean : b[key];
      if (typeof av === "string") return av.localeCompare(bv) * dir;
      return ((av ?? -Infinity) - (bv ?? -Infinity)) * dir;
    });
    return rows;
  }

  function renderTable() {
    const body = $("dpi-table-body");
    body.replaceChildren();
    for (const row of filteredRows()) {
      const tr = document.createElement("tr");
      if (row.id === state.selectedId) tr.classList.add("is-active");
      tr.tabIndex = 0;
      tr.dataset.id = row.id;
      const chipClass = leanClass(row.lean);
      tr.innerHTML = `<th scope="row">${escapeHtml(row.name)}</th><td><span class="dpi-chip ${chipClass}">${escapeHtml(row.display)}</span></td><td>${escapeHtml(tierLabel(row.tier))}</td>`;
      tr.addEventListener("click", () => selectJurisdiction(row.id, { scrollInspector: true }));
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectJurisdiction(row.id, { scrollInspector: true });
        }
      });
      body.append(tr);
    }
  }

  function markTableActive(id) {
    $("dpi-table-body").querySelectorAll("tr").forEach((tr) => {
      tr.classList.toggle("is-active", tr.dataset.id === id);
    });
  }

  function yearLeanMap(row) {
    const map = new Map();
    for (const obs of row.observations || []) map.set(obs.year, obs.lean);
    return map;
  }

  function runCompare() {
    const a = findByQuery($("dpi-compare-a").value);
    const b = findByQuery($("dpi-compare-b").value);
    const out = $("dpi-compare-out");
    if (!a || !b) {
      out.hidden = false;
      out.textContent = "Enter two places that appear in the index.";
      return;
    }
    out.hidden = false;
    out.replaceChildren();
    for (const row of [a, b]) {
      const div = document.createElement("div");
      div.className = "pair";
      const years = yearLeanMap(row);
      const yearBits = [2016, 2020, 2024]
        .filter((y) => years.has(y))
        .map((y) => `${y} ${formatLean(years.get(y))}`)
        .join(" · ");
      div.innerHTML = `<span><strong>${escapeHtml(row.name)}</strong><small class="dpi-compare-years">${escapeHtml(yearBits || tierLabel(row.tier))}</small></span><span class="dpi-chip ${leanClass(row.lean)}">${escapeHtml(row.display)}</span>`;
      out.append(div);
    }
    if (Number.isFinite(a.lean) && Number.isFinite(b.lean)) {
      const gap = Math.round((a.lean - b.lean) * 10) / 10;
      const note = document.createElement("p");
      note.className = "dpi-compare-gap";
      if (Math.abs(gap) < 0.05) {
        note.textContent = "Same index (within a tenth).";
      } else if (gap > 0) {
        note.textContent = `${a.name} is ${gap.toFixed(1)} points more Democratic than ${b.name}.`;
      } else {
        note.textContent = `${a.name} is ${Math.abs(gap).toFixed(1)} points more Republican than ${b.name}.`;
      }
      out.append(note);
    }
  }

  function wireControls() {
    $("dpi-view-states").addEventListener("click", () => setView("states"));
    $("dpi-view-districts").addEventListener("click", () => setView("districts"));
    $("dpi-filter-tier").addEventListener("change", (e) => { state.filterTier = e.target.value; renderTable(); });
    $("dpi-filter-scope").addEventListener("change", (e) => { state.filterScope = e.target.value; renderTable(); });
    document.querySelectorAll(".dpi-table [data-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.sort;
        if (state.sortKey === key) state.sortDir *= -1;
        else {
          state.sortKey = key;
          state.sortDir = key === "lean" ? -1 : 1;
        }
        renderTable();
      });
    });

    const search = $("dpi-search");
    const results = $("dpi-search-results");
    search.addEventListener("input", () => {
      const matches = searchMatches(search.value);
      results.replaceChildren();
      if (!matches.length) {
        results.hidden = true;
        return;
      }
      results.hidden = false;
      for (const row of matches) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("role", "option");
        btn.textContent = `${row.name} · ${row.display}`;
        btn.addEventListener("click", () => {
          search.value = row.id;
          results.hidden = true;
          selectJurisdiction(row.id, { scrollInspector: true });
        });
        results.append(btn);
      }
    });
    search.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const row = findByQuery(search.value) || searchMatches(search.value)[0];
        if (row) {
          results.hidden = true;
          selectJurisdiction(row.id, { scrollInspector: true });
        }
      }
      if (e.key === "Escape") results.hidden = true;
    });
    $("dpi-compare-run").addEventListener("click", runCompare);
    window.addEventListener("resize", () => {
      if (state.selectedId) {
        const row = state.byId.get(state.selectedId);
        drawChart(row);
        drawBlend(row);
      }
    });
    document.querySelector("[data-theme-toggle]")?.addEventListener("click", () => {
      setTimeout(() => {
        drawMap();
        if (state.selectedId) {
          const row = state.byId.get(state.selectedId);
          drawChart(row);
          drawBlend(row);
        }
      }, 0);
    });
  }

  async function start() {
    wireControls();
    try {
      const [index, stateShapes] = await Promise.all([
        fetchJson(DATA_URL),
        fetchJson(STATE_MAP_URL),
      ]);
      state.index = index;
      state.nationalClimate = index.nationalClimate || null;
      state.stateShapes = stateShapes;
      indexRows(index);
      const asofEl = $("dpi-asof");
      if (asofEl) {
        const asOf = index.asOf || index.liveResultsAsOf || index.climateAsOf;
        if (asOf) {
          asofEl.hidden = false;
          asofEl.textContent = `As of ${asOf}`;
        }
      }
      const climateEl = $("dpi-climate");
      if (climateEl && index.nationalClimate) {
        climateEl.hidden = false;
        climateEl.textContent = `Generic ballot now · ${index.nationalClimate.display}`;
      }
      renderTable();
      drawMap();
      loadHousePaths().catch(() => {});

      const params = new URLSearchParams(location.search);
      const initial = params.get("district") || params.get("state") || params.get("id");
      const canon = canonicalizeQuery(initial) || initial;
      if (canon && state.byId.has(canon)) selectJurisdiction(canon);
      else selectJurisdiction("PA");
    } catch (err) {
      $("dpi-map").textContent = "Unable to load the index.";
      console.error(err);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
