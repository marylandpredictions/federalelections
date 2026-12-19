/* Shared live analyst comments for election page.
   Uses the existing data/result-analysis-notes.json store and admin API.
   Add a container with data-analyst-notes (race id or "auto") under the map. */
(function (root) {
  const PROFILES = {
    "fea-analysis-desk": { image: "/assets/img/FEA_Icon.webp" },
    "federal-elections-analysis": { image: "/assets/img/FEA_Icon.webp" },
    "nathan-wang": { image: "/assets/img/analysts/nathan-wang.webp" },
    "nevonomical": { image: "/assets/img/analysts/Nevonomical.webp" },
  };
  // Keep the last successful response. Never replace it with an empty or failed one.
  const cache = { data: null, at: 0, seq: 0, applied: 0 };
  const CACHE_TTL_MS = 15000;

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function slugify(value) {
    return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  }
  function initials(name) {
    const parts = String(name || "").replace(/[()]/g, " ").split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts.at(-1)[0]).toUpperCase();
  }
  function safeMediaUrl(value) {
    const url = String(value || "").trim();
    if (!url) return "";
    if (/^(https?:)?\/\//i.test(url) || /^assets\//i.test(url) || /^\/assets\//i.test(url) || /^data\/article-images\//i.test(url)) return url;
    return "";
  }
  function normalizedEmbedUrl(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw, location.href);
      const host = url.hostname.replace(/^www\./, "").toLowerCase();
      if (host === "youtube.com" || host === "m.youtube.com") {
        const id = url.searchParams.get("v");
        if (id && /^[a-zA-Z0-9_-]{6,}$/.test(id)) return `https://www.youtube.com/embed/${id}`;
        if (url.pathname.startsWith("/embed/")) return url.href;
      }
      if (host === "youtu.be") {
        const id = url.pathname.replace("/", "");
        if (id && /^[a-zA-Z0-9_-]{6,}$/.test(id)) return `https://www.youtube.com/embed/${id}`;
      }
      const allowed = new Set(["youtube.com", "player.vimeo.com", "docs.google.com", "drive.google.com", "datawrapper.dwcdn.net", "flo.uri.sh", "public.flourish.studio", "observablehq.com"]);
      if (!allowed.has(host) || url.protocol !== "https:") return "";
      return url.href;
    } catch {
      return "";
    }
  }
  function textMarkup(value) {
    const normalized = String(value ?? "").replace(/\r\n?/g, "\n").trim();
    if (!normalized) return "";
    return normalized
      .split(/\n{2,}/)
      .map((block) => `<p class="analysis-note-text">${esc(block).replace(/\n/g, "<br>")}</p>`)
      .join("");
  }
  function imageMarkup(value) {
    const block = typeof value === "string" ? { url: value } : (value || {});
    const url = safeMediaUrl(block.url || block.src);
    if (!url) return "";
    const size = ["small", "medium", "large", "full"].includes(block.size) ? block.size : "medium";
    const caption = block.caption ? `<figcaption>${esc(block.caption)}</figcaption>` : "";
    const alt = block.alt || block.caption || "Analyst comment image";
    return `<figure class="analysis-note-media analysis-note-media-${esc(size)}"><a class="analysis-note-media-link" href="${esc(url)}" target="_blank" rel="noopener" aria-label="Open full image"><img src="${esc(url)}" alt="${esc(alt)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>${caption}</figure>`;
  }
  function embedMarkup(value) {
    const block = typeof value === "string" ? { url: value } : (value?.embed || value || {});
    if (block.type === "governor-race-preview" || block.type === "governor-state-preview") return "";
    const url = normalizedEmbedUrl(block.url || block.src);
    if (!url) return "";
    const size = ["small", "medium", "large", "full"].includes(block.size) ? block.size : "large";
    const height = Math.min(900, Math.max(180, Number(block.height) || 320));
    const caption = block.caption ? `<figcaption>${esc(block.caption)}</figcaption>` : "";
    return `<figure class="analysis-note-embed analysis-note-embed-${esc(size)}"><iframe src="${esc(url)}" title="${esc(block.title || block.alt || "Analyst note embed")}" height="${height}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allow="fullscreen; accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>${caption}</figure>`;
  }
  function byline(note) {
    const author = note.author || "Federal Elections Analysis";
    const authorSlug = slugify(author);
    const key = Object.keys(PROFILES).find((entry) => authorSlug.includes(entry));
    const profile = key ? PROFILES[key] : null;
    const avatar = profile ? `<img src="${esc(profile.image)}" alt="">` : esc(initials(author));
    const placeholder = note.isPlaceholder ? " is-placeholder" : "";
    return `<div class="analysis-note-byline"><span class="analysis-note-avatar ${profile ? "has-image" : ""}${placeholder}">${avatar}</span><span>${note.date ? `<strong>${esc(note.date)}</strong>` : ""}<small>${esc(author)}${note.role ? `, ${esc(note.role)}` : ""}</small></span></div>`;
  }
  function panelMarkup(notes, options = {}) {
    const list = Array.isArray(notes) ? notes.slice() : [];
    if (!list.length) {
      if (options.hideWhenEmpty) return "";
      list.push({
        date: "", author: "Federal Elections Analysis", role: "Analysis desk",
        text: "No analyst comment has been posted for this race yet.", image: "", embed: "", isPlaceholder: true,
      });
    }
    const [latest, ...history] = list;
    const media = latest.image ? imageMarkup(latest.image) : latest.embed ? embedMarkup(latest.embed) : "";
    const latestText = textMarkup(latest.text || "No note text entered.");
    return `<div class="analysis-note-copy"><p class="kicker">Latest analyst comment</p>${byline(latest)}${latestText}</div>${media}${history.length ? `<details class="analysis-note-history"><summary>Previous analyst comments</summary>${history.map((note) => `<article>${textMarkup(note.text || "")}${byline(note)}</article>`).join("")}</details>` : ""}`;
  }
  async function loadNotes(force = false) {
    if (!force && cache.data && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
    const seq = ++cache.seq;
    let response = null;
    try {
      response = await fetch(`/data/result-analysis-notes.json?v=${Date.now()}`, { cache: "no-store" });
    } catch {
      return cache.data;
    }
    if (!response?.ok) return cache.data;
    const data = await response.json().catch(() => null);
    if (!data || typeof data !== "object" || !data.races || typeof data.races !== "object") return cache.data;
    // A newer request already wrote the cache: never let an older response win.
    if (seq >= cache.applied) {
      cache.data = data;
      cache.at = Date.now();
      cache.applied = seq;
    }
    return cache.data;
  }
  function deriveRaceId(element) {
    const attr = String(element?.dataset?.analystNotes || "").trim();
    if (attr && attr !== "auto") return attr;
    const pathMatch = location.pathname.match(/^\/2026-results\/([^/?#]+)\/?$/);
    if (pathMatch) {
      try { return decodeURIComponent(pathMatch[1]); } catch { /* fall through */ }
    }
    return document.body?.dataset?.election || document.body?.dataset?.race || "";
  }
  async function mount(element, force = false) {
    if (!element) return;
    const raceId = deriveRaceId(element);
    if (!raceId) return;
    element.dataset.analystNotes = raceId;
    const data = await loadNotes(force);
    if (!data) return;
    const notes = Array.isArray(data.races?.[String(raceId)]) ? data.races[String(raceId)] : [];
    const html = panelMarkup(notes, { hideWhenEmpty: element.dataset.analystHideEmpty === "true" });
    if (element.dataset.analystHtml === html) return;
    element.dataset.analystHtml = html;
    element.innerHTML = html;
    element.hidden = !html;
  }
  function mountAll(container = document, force = false) {
    return Promise.all([...container.querySelectorAll("[data-analyst-notes]")].map((element) => mount(element, force)));
  }
  root.FEAAnalystNotes = { mount, mountAll, panelMarkup, loadNotes, deriveRaceId };
  if (typeof document === "undefined") return;
  // A failed media load hides only that media block. The comment stays visible.
  document.addEventListener("error", (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.closest(".analysis-note-media")) return;
    const figure = image.closest("figure");
    if (figure) figure.hidden = true;
  }, true);
  const start = () => {
    mountAll();
    setInterval(() => {
      if (document.visibilityState === "visible") mountAll(document, true);
    }, 30000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") mountAll(document, true);
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof window !== "undefined" ? window : globalThis);
