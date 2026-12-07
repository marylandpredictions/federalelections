/* Validated local themes. No imported value is interpreted as HTML or CSS code. */
(function (scope) {
  const hex = /^#[0-9a-f]{6}$/i;
  const defaults = { D: "#1687e8", R: "#df2e38", I: "#9867e8", O: "#d49c39" };
  const groups = {
    Canvas: ["board-bg", "map-bg", "map-neutral"],
    Surfaces: [
      "panel-bg",
      "panel-raised",
      "control-bg",
      "hover-bg",
      "tooltip-bg",
    ],
    Borders: [
      "panel-border",
      "state-border",
      "county-border",
      "district-border",
      "selection",
      "focus",
    ],
    Text: ["text-primary", "text-secondary", "text-muted"],
    Status: ["tossup", "watch", "uncalled", "called", "flip", "warning"],
    Charts: ["chart-grid", "chart-axis", "chart-line"],
    "Election desk": [
      "projection-bg",
      "poll-bg",
      "tray-bg",
      "pin-bg",
      "race-window-bg",
    ],
  };
  const tokenNames = Object.values(groups).flat();
  // Presentation survives saving/duplicating a preset under a custom ID.
  const styles = {
    standard: 'FEA balanced', broadcast: 'NBC broadcast', editorial: 'NYT editorial',
    contrast: 'High visibility', studio: 'California studio', yapms: 'YAPms map maker',
  };
  const presetStyles = { 'nbc-big-board': 'broadcast', 'nyt-results': 'editorial',
    'yapms-map': 'yapms', 'high-contrast': 'contrast', 'california-inspired': 'studio' };
  function validate(raw) {
    if (
      !raw ||
      raw.schemaVersion !== 1 ||
      typeof raw.id !== "string" ||
      !/^[\w-]{1,80}$/.test(raw.id) ||
      typeof raw.name !== "string" ||
      !raw.name.trim() ||
      raw.name.length > 60 ||
      !["dark", "light", "system"].includes(raw.mode) ||
      !hex.test(raw.baseColor)
    )
      throw Error("Invalid theme or unsupported theme version.");
    const partyColors = {};
    for (const p of ["D", "R", "I", "O"]) {
      if (!hex.test(raw.partyColors?.[p]))
        throw Error("Each party color must use six hexadecimal digits.");
      partyColors[p] = raw.partyColors[p];
    }
    const advanced = {};
    if (
      raw.advanced &&
      (typeof raw.advanced !== "object" || Array.isArray(raw.advanced))
    )
      throw Error("Invalid advanced theme.");
    for (const [key, value] of Object.entries(raw.advanced || {})) {
      if (!tokenNames.includes(key) || !hex.test(value))
        throw Error("Unknown or invalid theme token.");
      advanced[key] = value;
    }
    if (raw.motion !== undefined && !["system", "reduced"].includes(raw.motion))
      throw Error("Invalid motion preference.");
    if (raw.presentation !== undefined && !Object.hasOwn(styles, raw.presentation))
      throw Error("Invalid appearance style.");
    return {
      schemaVersion: 1,
      id: raw.id,
      name: raw.name.trim(),
      mode: raw.mode,
      baseColor: raw.baseColor,
      partyColors,
      advanced,
      motion: raw.motion || "system",
      presentation: raw.presentation || presetStyles[raw.id] || 'standard',
    };
  }
  const make = (
    id,
    name,
    mode,
    baseColor,
    partyColors = defaults,
    advanced = {},
  ) =>
    validate({
      schemaVersion: 1,
      id,
      name,
      mode,
      baseColor,
      partyColors,
      advanced,
    });
  const presets = [
    make("fea-night", "FEA Night", "dark", "#849eed"),
    // Map-maker appearance list: YAPms sits directly under FEA Night.
    make("yapms-map", "YAPms · FEA", "dark", "#849eed", {
      D:"#2c54bc", R:"#b5312f", I:"#9361ba", O:"#c79938",
    }, {
      "board-bg":"#0b1220", "map-bg":"#0d1524", "map-neutral":"#3a4558",
      "panel-bg":"#121a2b", "panel-raised":"#1c263a", "control-bg":"#1c263a",
      "panel-border":"#3a4860", "text-primary":"#f4f7ff", "text-secondary":"#c5d0e0", "text-muted":"#9aabc0",
      "tooltip-bg":"#121a2b", "race-window-bg":"#121a2b", "projection-bg":"#121a2b",
      "state-border":"#e8edf7", "district-border":"#c3c9d4", "county-border":"#c3c9d4",
      tossup:"#a8a8a8", selection:"#ffe600", focus:"#9ec1ff",
    }),
    make("fea-light", "FEA Light", "light", "#849eed"),
    make("system", "System", "system", "#849eed"),
    make("high-contrast", "High Contrast", "dark", "#b5c8ff", defaults, {
      "board-bg": "#030712",
      "panel-bg": "#080f1c",
      "text-primary": "#ffffff",
      "text-secondary": "#e1e8f5",
      "panel-border": "#aabbd3",
    }),
    make("california-inspired", "California Inspired", "dark", "#1030b2", {
      ...defaults,
      D: "#1030b2",
      R: "#ff2a4f",
    }),
    make("nbc-big-board", "NBC Big Board", "light", "#174b91", {
      D: "#0078c9",
      R: "#cb1839",
      I: "#8b57b5",
      O: "#d59119",
    }, {
      "board-bg": "#1c2c44",
      "map-bg": "#1c2c44",
      "map-neutral": "#858c9a",
      "panel-bg": "#20334a",
      "panel-raised": "#2b415b",
      "panel-border": "#627b9b",
      "text-primary": "#f4f7fc",
      "text-secondary": "#cbd6e3",
      "text-muted": "#bac9db",
      "state-border": "#ffffff",
      "district-border": "#ffffff",
      "county-border": "#ffffff",
      selection: "#ffce00",
      focus: "#ffce00",
      watch: "#ffce00",
      tossup: "#ffce00",
      "chart-line": "#8dc9ff",
      "control-bg": "#2b415b", "hover-bg": "#354d68",
      "tooltip-bg": "#20334a", "projection-bg": "#20334a",
      "poll-bg": "#20334a", "tray-bg": "#20334a",
      "pin-bg": "#20334a", "race-window-bg": "#20334a",
      "chart-axis": "#cbd6e3", "chart-grid": "#50657d",
    }),
    make("nyt-results", "NYT Results", "light", "#333333", {
      D: "#2b6b9c", R: "#c5232b", I: "#8872a8", O: "#a5792a",
    }, {
      "board-bg": "#ffffff", "map-bg": "#ffffff", "map-neutral": "#d9d9d9",
      "panel-bg": "#ffffff", "panel-raised": "#f1f1ee", "panel-border": "#8b8b85",
      "text-primary": "#151515", "text-secondary": "#41413d", "text-muted": "#55554f",
      "state-border": "#ffffff", "district-border": "#ffffff", "county-border": "#6b6b66",
      focus: "#222222", selection: "#725600", "chart-line": "#333333",
    }),
  ];
  function mix(a, b, t) {
    return (
      "#" +
      [1, 3, 5]
        .map((i) =>
          Math.round(
            parseInt(a.slice(i, i + 2), 16) * (1 - t) +
              parseInt(b.slice(i, i + 2), 16) * t,
          )
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  }
  function luminance(c) {
    const v = [1, 3, 5]
      .map((i) => parseInt(c.slice(i, i + 2), 16) / 255)
      .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return v[0] * 0.2126 + v[1] * 0.7152 + v[2] * 0.0722;
  }
  const contrast = (a, b) => {
    const x = luminance(a),
      y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const foreground = (bg) =>
    contrast("#ffffff", bg) > contrast("#101828", bg) ? "#ffffff" : "#101828";
  function readableColor(color,background,min=4.5){
    if(contrast(color,background)>=min)return color;
    const target=foreground(background);
    for(let i=1;i<=20;i++){const adjusted=mix(color,target,i/20);if(contrast(adjusted,background)>=min)return adjusted;}
    return target;
  }
  function resolve(input, systemDark = true) {
    const t = validate(input),
      mode = t.mode === "system" ? (systemDark ? "dark" : "light") : t.mode,
      dark = mode === "dark",
      b = t.baseColor;
    const out = {
      "board-bg": mix(b, dark ? "#020711" : "#f8fafc", dark ? 0.91 : 0.94),
      "map-bg": mix(b, dark ? "#020711" : "#f8fafc", dark ? 0.91 : 0.94),
      "map-neutral": mix(b, dark ? "#273649" : "#c7d0dc", 0.76),
      "panel-bg": mix(b, dark ? "#101c2c" : "#ffffff", dark ? 0.87 : 0.98),
      "panel-raised": mix(b, dark ? "#1c2c40" : "#eef2f7", 0.86),
      "control-bg": mix(b, dark ? "#21324a" : "#e9eff7", 0.85),
      "hover-bg": mix(b, dark ? "#2d4462" : "#dbe5f3", 0.8),
      "panel-border": mix(b, dark ? "#52627d" : "#c6d2e1", 0.8),
      "text-primary": dark ? "#f5f7fd" : "#152a49",
      "text-secondary": dark ? "#bdcce0" : "#4a5c73",
      "text-muted": dark ? "#a4b7d0" : "#536782",
      selection: dark ? "#ffdc73" : "#725600",
      focus: dark ? "#c1d1ff" : "#223e86",
      "state-border": dark ? "#91a4bf" : "#526782",
      "county-border": dark ? "#9bacc2" : "#5e7189",
      "district-border": dark ? "#adc2de" : "#506780",
      tossup: "#f4d65c",
      watch: b,
      uncalled: mix(b, "#536176", 0.8),
      called: "#a5d8b5",
      flip: "#e2b460",
      warning: dark ? "#ffd18a" : "#765000",
      "chart-line": dark ? mix(b, "#ffffff", 0.4) : mix(b, "#142645", 0.65),
      "chart-grid": dark ? "#43546c" : "#c2cedd",
      "chart-axis": dark ? "#b7c6dc" : "#4a5c73",
    };
    out["tooltip-bg"] = out["panel-bg"];
    for (const key of [
      "projection-bg",
      "poll-bg",
      "tray-bg",
      "pin-bg",
      "race-window-bg",
    ])
      out[key] = out["panel-bg"];
    Object.assign(out, t.advanced);
    if(t.presentation==='yapms'&&!t.advanced.tossup)out.tossup='#a8a8a8';
    const warnings = [];
    for (const [fg, bg] of [
      ["text-primary", "panel-bg"],
      ["text-secondary", "panel-bg"],
      ["text-primary", "control-bg"],
      ["text-primary", "tooltip-bg"],
      ["text-primary", "race-window-bg"],
      ["text-primary", "projection-bg"],
    ])
      if (contrast(out[fg], out[bg]) < 4.5) warnings.push(`${fg} on ${bg}`);
    return { mode, tokens: out, partyColors: t.partyColors, warnings };
  }
  function hash(s) {
    let n = 0;
    for (const c of String(s)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
    return n;
  }
  let current = presets[0],
    resolved = resolve(current);
  function partyRegistry() {
    if (scope.FEACandidateOrder) return scope.FEACandidateOrder;
    try { return typeof require === "function" ? require("./candidate-order.js") : null; } catch { return null; }
  }
  function partyKeyOf(c) {
    return partyRegistry()?.partyKey(c) || String(c.partyCode || c.party || "O").toUpperCase();
  }
  function candidateColor(c = {}, peers = []) {
    const p = partyKeyOf(c),
      registryColor = partyRegistry()?.partyColor(c),
      base = resolved.partyColors[p] || registryColor || resolved.partyColors.O;
    const same = peers.filter((k) => partyKeyOf(k) === p),
      index = same.findIndex((k) => (k.id || k.name) === (c.id || c.name));
    if (index > 0)
      return mix(
        base,
        index % 2 ? "#ffffff" : "#182136",
        Math.min(0.62, 0.22 + index * 0.08),
      );
    if (registryColor) return registryColor;
    if (!["D", "R", "I"].includes(p)) {
      const palette = [
        "#d49c39",
        "#35b4a7",
        "#d278b7",
        "#b2b647",
        "#a8a4ef",
        "#e3844e",
      ];
      return mix(
        palette[hash(p + ":" + (c.id || c.name || "")) % palette.length],
        base,
        0.3,
      );
    }
    return base;
  }
  const key = "feaDeskThemes.v1";
  function read(storage) {
    try {
      const x = JSON.parse(storage.getItem(key));
      if (x?.schemaVersion !== 1) throw Error();
      // Upgrade the untouched earlier NBC palette. Custom colors and saved
      // custom themes keep their exact values.
      if(x.current?.id==='nbc-big-board'&&x.current.partyColors?.D==='#0078bd'&&x.current.partyColors?.R==='#c8203f')
        x.current={...x.current,partyColors:{...x.current.partyColors,D:'#0078c9',R:'#cb1839'}};
      if(x.current?.id==='nbc-big-board'){
        if(x.current.partyColors?.D==='#008cdb'&&x.current.partyColors?.R==='#eb263b')x.current={...x.current,partyColors:{...x.current.partyColors,D:'#0078c9',R:'#cb1839'}};
        const advanced={...x.current.advanced};
        for(const [name,oldValue,newValue] of [['board-bg','#e1e3e5','#1c2c44'],['map-bg','#e1e3e5','#1c2c44'],['map-neutral','#b7c2ce','#858c9a']])
          if(advanced[name]===oldValue)advanced[name]=newValue;
        // Migrate only the previous built-in surface palette. Saved custom IDs
        // and individual custom token values remain untouched.
        const previous={'panel-bg':'#ffffff','panel-raised':'#eef3f9','panel-border':'#627b9b','text-primary':'#102b50','text-secondary':'#3d526c','text-muted':'#43556b','focus':'#174b91','chart-line':'#174b91'};
        const slate=presets.find(p=>p.id==='nbc-big-board').advanced;
        if(advanced['panel-bg']===previous['panel-bg']){
          for(const name of ['control-bg','hover-bg','tooltip-bg','projection-bg','poll-bg','tray-bg','pin-bg','race-window-bg','chart-axis','chart-grid'])
            if(!advanced[name])advanced[name]=slate[name];
        }
        for(const [name,value] of Object.entries(previous))if(advanced[name]===value)advanced[name]=slate[name];
        x.current={...x.current,advanced};
      }
      if(x.current?.id==='yapms-map'&&!x.current.advanced?.tossup)x.current={...x.current,advanced:{...x.current.advanced,tossup:'#a8a8a8'}};
      // YAPms is map-maker-only. If it leaked into the sitewide desk theme, restore FEA Night.
      if(x.current?.id==='yapms-map'||x.current?.presentation==='yapms'){
        x.current=presets[0];
        try{storage.setItem(key,JSON.stringify({schemaVersion:1,current:x.current,saved:x.saved||[]}));}catch{}
      }
      return {
        schemaVersion: 1,
        current: validate(x.current),
        saved: (x.saved || [])
          .slice(0, 30)
          .map(validate)
          .filter((t) => !presets.some((p) => p.id === t.id)),
      };
    } catch {
      return { schemaVersion: 1, current: presets[0], saved: [] };
    }
  }
  function apply(t, persist = false) {
    current = validate(t);
    resolved = resolve(
      current,
      scope.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true,
    );
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = resolved.mode;
      document.body.style.colorScheme = resolved.mode;
      document.body.dataset.motion = current.motion;
      document.body.dataset.themePreset = current.id;
      document.body.dataset.presentation = current.presentation;
      for (const [k, v] of Object.entries(resolved.tokens))
        document.body.style.setProperty("--" + k, v);
      for (const [k, v] of Object.entries(resolved.partyColors)) {
        document.body.style.setProperty("--party-" + k.toLowerCase(), v);
        document.body.style.setProperty(
          "--party-" + k.toLowerCase() + "-text",
          contrast(v, resolved.tokens["panel-bg"]) >= 3
            ? v
            : foreground(resolved.tokens["panel-bg"]),
        );
      }
      if (persist)
        try {
          const x = read(localStorage);
          x.current = current;
          localStorage.setItem(key, JSON.stringify(x));
        } catch {}
      document.dispatchEvent(
        new CustomEvent("fea-desk-theme", { detail: resolved }),
      );
    }
    return resolved;
  }
  const api = {
    validate,
    resolve,
    presets,
    groups,
    tokenNames,
    styles,
    mix,
    contrast,
    foreground,
    readableColor,
    candidateColor,
    read,
    apply,
    key,
    get current() {
      return current;
    },
    get resolved() {
      return resolved;
    },
  };
  if (typeof module !== "undefined") module.exports = api;
  scope.FEADeskTheme = api;
})(typeof window === "undefined" ? globalThis : window);
