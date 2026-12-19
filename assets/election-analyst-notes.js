/* Shared live analyst comments for race results pages.
   Uses the existing data/result-analysis-notes.json store and admin API.
   Add a container with data-analyst-notes (race id or "auto") under the map. */
(function (root) {
  const PROFILES = {
    "fea-analysis-desk": { image: "/assets/img/FEA_Icon.webp" },
    "federal-elections-analysis": { image: "/assets/img/FEA_Icon.webp" },
    "nathan-wang": { image: "/assets/img/analysts/nathan-wang.webp" },
    "nevonomical": { image: "/assets/img/analysts/Nevonomical.webp" },
  };
  const cache = { data: null, at: 0 };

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
  function imageMarkup(value) {
    const block = typeof value === "string" ? { url: value } : (value || {});
    const url = safeMediaUrl(block.url || block.src);
    if (!url) return "";
    const size = ["small", "medium", "large", "full"].includes(block.size) ? block.size : "medium";
    const caption = block.caption ? `<figcaption>${esc(block.caption)}</figcaption>` : "";
    return `<figure class="analysis-note-media analysis-note-media-${esc(size)}"><img src="${esc(url)}" alt="${esc(block.alt || block.caption || "")}" loading="lazy">${caption}</figure>`;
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
    const list = Array.isArray(notes) ? notes : [];
    if (!list.length) {
      if (options.hideWhenEmpty) return "";
      list.push({
        date: "", author: "Federal Elections Analysis", role: "Analysis desk",
        text: "No analyst comment has been posted for this race yet.", image: "", embed: "", isPlaceholder: true,
      });
    }
    const [latest, ...history] = list;
    const media = latest.image ? imageMarkup(latest.image) : latest.embed ? embedMarkup(latest.embed) : "";
    return `<div class="analysis-note-copy"><p class="kicker">Latest analyst comment</p>${byline(latest)}<p>${esc(latest.text || "No note text entered.")}</p></div>${media}${history.length ? `<details class="analysis-note-history"><summary>Previous analyst comments</summary>${history.map((note) => `<article><p>${esc(note.text || "")}</p>${byline(note)}</article>`).join("")}</details>` : ""}`;
  }
  async function loadNotes(force = false) {
    if (!force && cache.data && Date.now() - cache.at < 15000) return cache.data;
    const response = await fetch(`/data/result-analysis-notes.json?v=${Date.now()}`, { cache: "no-store" }).catch(() => null);
    const data = response?.ok ? await response.json().catch(() => null) : null;
    cache.data = data || { races: {} };
    cache.at = Date.now();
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
    const notes = data.races?.[String(raceId)] || [];
    const html = panelMarkup(notes, { hideWhenEmpty: element.dataset.analystHideEmpty === "true" });
    if (element.dataset.analystHtml === html) return;
    element.dataset.analystHtml = html;
    element.innerHTML = html;
    element.hidden = !html;
  }
  function mountAll(container = document) {
    return Promise.all([...container.querySelectorAll("[data-analyst-notes]")].map((element) => mount(element)));
  }
  root.FEAAnalystNotes = { mount, mountAll, panelMarkup, loadNotes, deriveRaceId };
  if (typeof document === "undefined") return;
  const start = () => {
    mountAll();
    setInterval(() => {
      if (document.visibilityState === "visible") mountAll();
    }, 30000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") mountAll();
    });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof window !== "undefined" ? window : globalThis);
