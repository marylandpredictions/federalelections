(() => {
  const PUBLIC_TZ = "America/New_York";
  const MONTHS_SHORT = ["Jan.", "Feb.", "March", "April", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];
  const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const pct = (value, digits = 1) => {
    if (value == null || !Number.isFinite(Number(value))) return "n/a";
    const n = 100 * Number(value);
    if (n === 0) return "0%";
    if (n > 0 && n < 0.05) return "<0.1%";
    if (n < 1) return `${n.toFixed(Math.max(digits, 2))}%`;
    return `${n.toFixed(digits)}%`;
  };

  const signedPct = (value) => {
    if (value == null || !Number.isFinite(Number(value))) return "";
    const n = 100 * Number(value);
    // Hide exact / near-zero changes — do not imply "+<0.1 pp" when the delta is ~0.
    if (Math.abs(n) < 0.05) return "";
    const body = Math.abs(n).toFixed(n < 1 ? 2 : 1);
    return `${n >= 0 ? "+" : "−"}${body} pp`;
  };

  const parseDateOnly = (value) => {
    if (!value) return null;
    const raw = String(value).slice(0, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!m) {
      const d = new Date(value);
      return Number.isFinite(d.getTime()) ? d : null;
    }
    // Noon UTC avoids DST edge flips when formatting calendar dates.
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  };

  const ymd = (date) => {
    if (!date || !Number.isFinite(date.getTime())) return "";
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    const d = String(date.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  };

  const addDays = (date, days) => {
    const next = new Date(date.getTime());
    next.setUTCDate(next.getUTCDate() + days);
    return next;
  };

  const monthLabel = (date, { withYear = false } = {}) => {
    const label = MONTHS_SHORT[date.getUTCMonth()];
    return withYear ? `${label} ${date.getUTCFullYear()}` : label;
  };

  const fmtDate = (value, { short = false, withYear = true, weekday = false } = {}) => {
    const date = parseDateOnly(value);
    if (!date) return value ? String(value) : null;
    const day = date.getUTCDate();
    const mon = short ? MONTHS_SHORT[date.getUTCMonth()] : date.toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
    const year = date.getUTCFullYear();
    const core = withYear ? `${mon} ${day}, ${year}` : `${mon} ${day}`;
    if (!weekday) return core;
    return `${WEEKDAYS[date.getUTCDay()]}, ${core}`;
  };

  /** Weekly labels like "Dec. 14–20" or "Dec. 28–Jan. 3". */
  const fmtWeekRange = (weekStart, { withYear = false } = {}) => {
    const start = parseDateOnly(weekStart);
    if (!start) return weekStart ? String(weekStart) : "";
    const end = addDays(start, 6);
    const sameMonth = start.getUTCMonth() === end.getUTCMonth();
    const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
    if (!sameYear) {
      return `${monthLabel(start)} ${start.getUTCDate()}, ${start.getUTCFullYear()}–${monthLabel(end)} ${end.getUTCDate()}, ${end.getUTCFullYear()}`;
    }
    const left = `${monthLabel(start)} ${start.getUTCDate()}`;
    const right = sameMonth
      ? `${end.getUTCDate()}`
      : `${monthLabel(end)} ${end.getUTCDate()}`;
    return withYear ? `${left}–${right}, ${start.getUTCFullYear()}` : `${left}–${right}`;
  };

  const fmtUpdated = (iso, asOf) => {
    if (iso) {
      const d = new Date(iso);
      if (Number.isFinite(d.getTime())) {
        return d.toLocaleString("en-US", {
          timeZone: PUBLIC_TZ,
          dateStyle: "medium",
          timeStyle: "short",
        });
      }
    }
    if (asOf) return fmtDate(asOf, { short: true, withYear: true }) || asOf;
    return "n/a";
  };

  const partyClass = (value) => {
    const party = String(value || "").trim().toLowerCase();
    if (party === "d" || party === "dem" || party === "democrat" || party === "democratic") return "dem";
    if (party === "r" || party === "rep" || party === "gop" || party === "republican") return "rep";
    return "other";
  };

  const partyLabel = (value) => {
    const klass = partyClass(value);
    if (klass === "dem") return "D";
    if (klass === "rep") return "R";
    return "O";
  };

  const niceCeil = (value) => {
    if (!Number.isFinite(value) || value <= 0) return 0.01;
    const exp = Math.floor(Math.log10(value));
    const base = 10 ** exp;
    const scaled = value / base;
    const nice = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
    return nice * base;
  };

  const isPreliminary = (forecast) => {
    if (!forecast) return false;
    const status = String(forecast.status || "").toLowerCase();
    if (status.includes("prelim") || status.includes("experimental") || status.includes("baseline")) return true;
    if (forecast.methodologyFlags?.preliminary === true) return true;
    if (forecast.publicationStage === "preliminary") return true;
    return false;
  };

  const RANGE_DAYS = { "3mo": 92, "6mo": 183, "1y": 366, full: null };

  let bundle = null;
  let view = "weekly";
  let rangeKey = "6mo";
  let chartRows = [];
  let showAllCandidates = false;
  let allEvents = [];
  let allCalendar = [];

  function setText(id, text) {
    const node = document.getElementById(id);
    if (node) node.textContent = text;
  }

  function forecastAnchor(forecast) {
    return parseDateOnly(forecast?.asOf) || parseDateOnly(String(forecast?.generatedAt || "").slice(0, 10)) || new Date();
  }

  function rangeEndDate(forecast) {
    const days = RANGE_DAYS[rangeKey];
    if (days == null) return null;
    return addDays(forecastAnchor(forecast), days);
  }

  function seriesForView(forecast) {
    const end = rangeEndDate(forecast);
    const endYmd = end ? ymd(end) : null;

    if (view === "cumulative") {
      return (forecast.cumulative || [])
        .filter((row) => !endYmd || row.date <= endYmd)
        .map((row) => ({ label: row.date, value: row.pByDate, kind: "by", sortKey: row.date }));
    }
    if (view === "weekly") {
      return (forecast.weekly || [])
        .filter((row) => !endYmd || row.weekStart <= endYmd)
        .map((row) => ({ label: row.weekStart, value: row.p, kind: "on", sortKey: row.weekStart }));
    }
    if (view === "monthly") {
      const endMonth = endYmd ? endYmd.slice(0, 7) : null;
      return (forecast.monthly || [])
        .filter((row) => !endMonth || row.month <= endMonth)
        .map((row) => ({ label: row.month, value: row.p, kind: "on", sortKey: `${row.month}-01` }));
    }
    return (forecast.daily || [])
      .filter((row) => !endYmd || row.date <= endYmd)
      .map((row) => ({ label: row.date, value: row.pOnDate, kind: "on", sortKey: row.date }));
  }

  function remainingOutsideWindow(forecast, rows) {
    if (rangeKey === "full" || !rows.length) return 0;
    if (view === "cumulative") {
      const last = rows[rows.length - 1];
      const pIn = Number(last?.value) || 0;
      const pAnn = Number(forecast.pAnnouncementInHorizon);
      if (Number.isFinite(pAnn)) return Math.max(0, pAnn - pIn);
      return 0;
    }
    const shown = rows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
    const pAnn = Number(forecast.pAnnouncementInHorizon);
    if (Number.isFinite(pAnn)) return Math.max(0, pAnn - shown);
    // Fall back: sum of truncated series vs full series for this view.
    let full = 0;
    if (view === "weekly") full = (forecast.weekly || []).reduce((s, r) => s + (Number(r.p) || 0), 0);
    else if (view === "monthly") full = (forecast.monthly || []).reduce((s, r) => s + (Number(r.p) || 0), 0);
    else full = (forecast.daily || []).reduce((s, r) => s + (Number(r.pOnDate) || 0), 0);
    return Math.max(0, full - shown);
  }

  function renderHero(forecast) {
    const headline = document.getElementById("pef-headline");
    const dek = document.getElementById("pef-dek");
    const note = document.getElementById("pef-status-note");
    const prelim = document.getElementById("pef-prelim");

    if (!forecast) {
      if (headline) headline.textContent = "When will the next presidential candidate announce?";
      if (dek) dek.textContent = "No live forecast is posted yet.";
      setText("pef-updated", "Not updated");
      ["pef-stat-30", "pef-stat-90", "pef-stat-median", "pef-stat-mode-week"].forEach((id) => setText(id, "n/a"));
      if (note) note.hidden = true;
      if (prelim) prelim.hidden = true;
      return;
    }

    const h = forecast.horizons || {};
    const medianLabel = fmtDate(forecast.medianDate, { withYear: true });
    const modeWeek = forecast.mostProbableWeek
      ? fmtWeekRange(forecast.mostProbableWeek, { withYear: true })
      : null;

    if (headline) {
      if (forecast.medianDate && Number(forecast.pAnnouncementInHorizon) >= 0.5) {
        headline.textContent = `50% chance of the next announcement by ${medianLabel}`;
      } else if (modeWeek) {
        headline.textContent = `Most likely week for the next announcement: ${modeWeek}`;
      } else {
        headline.textContent = `A ${pct(h.h30, 0)} chance of an announcement in the next 30 days`;
      }
    }
    if (dek) {
      const topNamed = (forecast.candidates || []).find((c) => c.id !== "emerging-unknown");
      dek.textContent = topNamed
        ? `${topNamed.name} currently has the highest chance of going next (${pct(topNamed.pNext)}).`
        : "Odds for the next serious 2028 campaign announcement.";
    }
    if (note) {
      // Keep technical status notes out of the primary dek; show a short plain note if present.
      const raw = forecast.statusNote || "";
      const plain =
        raw && !/hazard|MLE|logistic|coefficient|Monte Carlo/i.test(raw)
          ? raw
          : "";
      note.hidden = !plain;
      note.textContent = plain;
    }
    if (prelim) {
      prelim.hidden = !isPreliminary(forecast);
    }

    setText("pef-updated", `Updated ${fmtUpdated(forecast.generatedAt, forecast.asOf)} ET`);

    setText("pef-stat-30", pct(h.h30, 0));
    setText("pef-stat-90", pct(h.h90, 0));
    setText("pef-stat-median", medianLabel || "undefined");
    setText("pef-stat-mode-week", modeWeek || "n/a");
    setText("pef-stat-24", pct(h.h24, 2));
    setText("pef-stat-7", pct(h.h7, 1));
    setText("pef-stat-14", pct(h.h14, 1));
    setText("pef-stat-60", pct(h.h60, 0));
    setText(
      "pef-stat-mode-month",
      forecast.mostProbableMonth
        ? (() => {
            const d = parseDateOnly(`${forecast.mostProbableMonth}-01`);
            return d
              ? d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
              : forecast.mostProbableMonth;
          })()
        : "n/a",
    );
    setText("pef-stat-mode-day", fmtDate(forecast.mostProbableDate, { withYear: true }) || "n/a");

    const intervals = forecast.predictionIntervals || {};
    const cond = forecast.conditionalPredictionIntervals || {};
    const fmtPair = (pair) => {
      if (!pair) return "n/a";
      const [a, b] = pair;
      return `${fmtDate(a, { short: true, withYear: true }) || "n/a"} to ${fmtDate(b, { short: true, withYear: true }) || "undefined"}`;
    };
    setText(
      "pef-intervals-text",
      `Central half of outcomes: ${fmtPair(intervals.p50)}. ` +
        `If someone does announce in the modeled window, that central half is ${fmtPair(cond.p50)}. ` +
        `Chance of no qualifying announcement in the window: ${pct(forecast.pNoAnnouncementInHorizon, 0)}.`,
    );
  }

  function hideTooltip() {
    const tip = document.getElementById("pef-tooltip");
    if (tip) tip.hidden = true;
  }

  function tooltipLabel(row) {
    if (view === "monthly") {
      const d = parseDateOnly(`${row.label}-01`);
      return d
        ? d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
        : row.label;
    }
    if (view === "weekly") {
      return fmtWeekRange(row.label, { withYear: true });
    }
    return fmtDate(row.label, { short: true, withYear: true, weekday: true });
  }

  function showTooltip(event, row) {
    const tip = document.getElementById("pef-tooltip");
    const labelNode = document.getElementById("pef-tooltip-label");
    const valueNode = document.getElementById("pef-tooltip-value");
    const shell = document.querySelector(".pef-chart-shell");
    if (!tip || !labelNode || !valueNode || !shell) return;
    labelNode.textContent = tooltipLabel(row) || "";
    valueNode.textContent = pct(row.value, row.value < 0.01 ? 2 : 1);
    tip.hidden = false;
    const shellBox = shell.getBoundingClientRect();
    const tipBox = tip.getBoundingClientRect();
    let left = event.clientX - shellBox.left + 14;
    let top = event.clientY - shellBox.top - tipBox.height - 10;
    if (left + tipBox.width > shellBox.width - 8) left = shellBox.width - tipBox.width - 8;
    if (left < 8) left = 8;
    if (top < 8) top = event.clientY - shellBox.top + 16;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function renderChart(forecast) {
    const host = document.getElementById("pef-chart");
    const footnote = document.getElementById("pef-chart-footnote");
    const key = document.getElementById("pef-chart-key");
    if (!host || !forecast) return;
    chartRows = seriesForView(forecast);
    if (!chartRows.length) {
      host.textContent = "Chart unavailable for this timeframe.";
      if (footnote) footnote.textContent = "";
      return;
    }

    if (key) {
      key.textContent =
        view === "cumulative"
          ? "Chance an announcement has already happened by each date."
          : view === "weekly"
            ? "Chance the next announcement falls in each week."
            : view === "monthly"
              ? "Chance the next announcement falls in each month."
              : "Chance the next announcement falls on each day. Daily odds are usually tiny.";
    }

    const dataMax = Math.max(...chartRows.map((row) => row.value), 0);
    const yMax = view === "cumulative" ? 1 : niceCeil(Math.max(dataMax * 1.15, dataMax > 0 ? dataMax : 0.01));
    const width = Math.max(640, chartRows.length * (view === "daily" ? 3.2 : view === "monthly" ? 22 : 14));
    const height = 250;
    const pad = { top: 22, right: 14, bottom: 42, left: 46 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const barSlot = innerW / chartRows.length;
    const barW = Math.max(1, barSlot * (view === "daily" ? 0.72 : 0.78));

    const marker = (dateValue, color, label) => {
      if (!dateValue || (view !== "daily" && view !== "weekly" && view !== "cumulative")) return "";
      let idx = -1;
      if (view === "weekly") {
        const target = String(dateValue).slice(0, 10);
        idx = chartRows.findIndex((row) => {
          const start = row.label;
          const end = ymd(addDays(parseDateOnly(start), 7));
          return target >= start && target < end;
        });
      } else {
        idx = chartRows.findIndex((row) => row.label === dateValue);
      }
      if (idx < 0) return "";
      const x = pad.left + idx * barSlot + barSlot / 2;
      return `<line x1="${x}" x2="${x}" y1="${pad.top}" y2="${pad.top + innerH}" stroke="${color}" stroke-dasharray="4 3" stroke-width="1.5" />
        <text x="${x + 4}" y="${pad.top + 11}" fill="${color}" font-size="10" font-weight="700">${esc(label)}</text>`;
    };

    const markers =
      marker(forecast.medianDate, "var(--gold, #f4a629)", "50% by") +
      (view === "weekly"
        ? marker(forecast.mostProbableWeek, "var(--dem, #1683ff)", "peak")
        : marker(forecast.mostProbableDate, "var(--dem, #1683ff)", "peak"));

    const grid = [0, 0.25, 0.5, 0.75, 1]
      .map((f) => {
        const tick = yMax * f;
        const y = pad.top + innerH - (tick / yMax) * innerH;
        const label = view === "cumulative" ? pct(tick, 0) : pct(tick, tick < 0.01 ? 2 : 1);
        return `<line x1="${pad.left}" x2="${width - pad.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.14" />
          <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="currentColor" fill-opacity="0.55" font-size="11">${esc(label)}</text>`;
      })
      .join("");

    const labelStep = Math.max(1, Math.ceil(chartRows.length / 7));
    const xLabels = chartRows
      .map((row, index) => {
        if (index % labelStep !== 0 && index !== chartRows.length - 1) return "";
        const x = pad.left + index * barSlot + barSlot / 2;
        let text = "";
        if (view === "monthly") {
          text = row.label;
        } else if (view === "weekly") {
          text = fmtWeekRange(row.label, {
            withYear: index === 0 || index === chartRows.length - 1,
          });
        } else {
          text = fmtDate(row.label, {
            short: true,
            withYear: index === 0 || index === chartRows.length - 1,
          });
        }
        return `<text x="${x.toFixed(1)}" y="${height - 12}" text-anchor="middle" fill="currentColor" fill-opacity="0.55" font-size="10">${esc(text || "")}</text>`;
      })
      .join("");

    const bars = chartRows
      .map((row, index) => {
        const h = (row.value / yMax) * innerH;
        const x = pad.left + index * barSlot + (barSlot - barW) / 2;
        const y = pad.top + innerH - h;
        const barH = row.value > 0 ? Math.max(h, 0.75) : 0;
        return `<rect class="pef-chart-bar" data-idx="${index}" x="${x.toFixed(2)}" y="${(pad.top + innerH - barH).toFixed(2)}" width="${barW.toFixed(2)}" height="${barH.toFixed(2)}"></rect>`;
      })
      .join("");

    host.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Announcement chance by date" style="color: var(--ink)">
      ${grid}
      <line x1="${pad.left}" x2="${width - pad.right}" y1="${pad.top + innerH}" y2="${pad.top + innerH}" stroke="currentColor" stroke-opacity="0.35" />
      ${bars}
      ${markers}
      ${xLabels}
    </svg>`;
    host.setAttribute("aria-busy", "false");

    const outside = remainingOutsideWindow(forecast, chartRows);
    if (footnote) {
      const scaleNote =
        view === "cumulative"
          ? "Scale runs from 0% to 100%."
          : `Scale runs from 0% to ${pct(yMax, yMax < 0.05 ? 2 : 1)}. Highest bar here: ${pct(dataMax, dataMax < 0.01 ? 2 : 1)}.`;
      const outsideNote =
        rangeKey !== "full" && outside > 0.0005
          ? ` About ${pct(outside, outside < 0.01 ? 2 : 1)} of announcement probability sits after this timeframe.`
          : rangeKey !== "full"
            ? " Nearly all announcement probability in the model falls inside this timeframe."
            : "";
      footnote.textContent = scaleNote + outsideNote;
    }

    host.querySelectorAll(".pef-chart-bar").forEach((bar) => {
      const move = (event) => {
        const idx = Number(bar.getAttribute("data-idx"));
        host.querySelectorAll(".pef-chart-bar").forEach((node) => node.classList.remove("is-active"));
        bar.classList.add("is-active");
        showTooltip(event, chartRows[idx]);
      };
      bar.addEventListener("pointerenter", move);
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerleave", () => {
        bar.classList.remove("is-active");
        hideTooltip();
      });
      bar.setAttribute("tabindex", "0");
    });
  }

  function renderOdds(forecast) {
    const host = document.getElementById("pef-odds-list");
    const axis = document.getElementById("pef-odds-axis");
    const residual = document.getElementById("pef-odds-residual");
    const expand = document.getElementById("pef-odds-expand");
    if (!host || !forecast) return;

    const named = (forecast.candidates || []).filter((row) => row.id !== "emerging-unknown");
    const emerging = (forecast.candidates || []).find((row) => row.id === "emerging-unknown");
    const display = showAllCandidates ? named : named.slice(0, 12);
    const hiddenNamed = showAllCandidates ? [] : named.slice(12);
    const axisMax = niceCeil(Math.max(...named.map((row) => Number(row.pNext) || 0), 0.05));

    if (axis) {
      axis.innerHTML =
        `<div class="pef-odds-axis-spacer"></div>` +
        `<div class="pef-odds-axis-track">${[0, 0.25, 0.5, 0.75, 1]
          .map((f) => `<span style="left:${(f * 100).toFixed(0)}%">${esc(pct(axisMax * f, axisMax < 0.1 ? 1 : 0))}</span>`)
          .join("")}</div>`;
    }

    host.innerHTML = display
      .map((row) => {
        const party = partyClass(row.party);
        const p = Number(row.pNext) || 0;
        const width = (100 * p) / axisMax;
        const delta = signedPct(row.deltaPNext);
        const zeroClass = p <= 0 ? " is-zero" : "";
        return `<a class="pef-odds-row" href="/presidential-entry-forecast/candidate/${esc(row.id)}">
          <div class="pef-odds-name is-${esc(party)}"><span class="pef-party-tag" aria-label="${esc(party === "dem" ? "Democrat" : party === "rep" ? "Republican" : "Other")}">${esc(partyLabel(row.party))}</span> ${esc(row.name)}</div>
          <div class="pef-odds-pct is-${esc(party)}">${esc(pct(row.pNext))}${delta ? ` <small>${esc(delta)}</small>` : ""}</div>
          <div class="pef-odds-track" aria-hidden="true"><span class="pef-odds-fill is-${esc(party)}${zeroClass}" style="width:${width.toFixed(2)}%"></span></div>
        </a>`;
      })
      .join("");
    host.setAttribute("aria-busy", "false");

    const acc = forecast.probabilityAccounting || {};
    const emerg = Number(acc.emergingUnknown ?? emerging?.pNext) || 0;
    const none = Number(acc.noAnnouncementInHorizon ?? forecast.pNoAnnouncementInHorizon) || 0;
    // When expanded, do not double-count listed candidates as "other tracked".
    const other = showAllCandidates
      ? 0
      : Number(acc.otherTrackedCandidates) ||
        hiddenNamed.reduce((sum, row) => sum + (Number(row.pNext) || 0), 0);

    if (residual) {
      const parts = [];
      if (!showAllCandidates && other > 0) {
        parts.push(`Other tracked candidates not shown: ${pct(other)}`);
      }
      parts.push(`Someone not yet on the radar: ${pct(emerg)}`);
      parts.push(`Nobody announces in the forecast window: ${pct(none)}`);
      residual.textContent =
        parts.join(". ") +
        ". These categories plus the listed candidates sum to 100%.";
    }
    if (expand) {
      expand.hidden = named.length <= 12;
      expand.textContent = showAllCandidates ? "Show top candidates" : `Show full candidate pool (${named.length})`;
    }
  }

  function eventLayer(ev) {
    const layer = ev.layer || ev.extras?.layer || "";
    if (layer) return layer;
    const type = ev.eventType || ev.event_type || "";
    if (/primary|caucus|debate|ballot|fec_reporting|party_calendar/.test(type)) return "calendar";
    if (ev.party === "D" && !ev.candidateId) return "democratic";
    if (ev.party === "R" && !ev.candidateId) return "republican";
    if (ev.party === "O" && !ev.candidateId) return "third_party";
    if (ev.candidateId) return "candidate";
    return "national";
  }

  function isVerifiedEvent(ev) {
    const status = String(ev.verificationStatus || ev.verification_bucket || ev.verification_status || "").toLowerCase();
    if (!status) return true; // verified feed may omit status
    return status === "verified" || status === "confirmed" || status.includes("verif");
  }

  function renderCalendar(events) {
    const host = document.getElementById("pef-calendar");
    if (!host) return;
    const party = document.getElementById("pef-cal-party")?.value || "";
    const category = document.getElementById("pef-cal-category")?.value || "";
    const status = document.getElementById("pef-cal-status")?.value || "";
    const filtered = (events || []).filter((ev) => {
      if (party && (ev.party || "ALL") !== party) return false;
      if (category && ev.category !== category) return false;
      if (status && ev.status !== status) return false;
      return true;
    });
    if (!filtered.length) {
      host.innerHTML = `<p class="pef-empty">No upcoming political calendar events match these filters yet. When primaries, debates, or filing deadlines are confirmed, they will appear here.</p>`;
      host.setAttribute("aria-busy", "false");
      return;
    }
    host.innerHTML = filtered
      .slice(0, 40)
      .map((ev) => {
        const estimated = ev.estimated || ev.status === "unknown" || ev.status === "proposed" || ev.status === "tentative";
        const dateLabel = ev.scheduledDate
          ? fmtDate(ev.scheduledDate, { short: true, withYear: true })
          : "date unknown";
        const statusLabel = (ev.status || "unknown").replace(/_/g, " ");
        return `<article class="pef-event">
          <p class="pef-event-meta">${esc(dateLabel)} · ${esc(ev.party || "ALL")} · ${esc((ev.category || "other").replace(/_/g, " "))} · ${esc(statusLabel)}${estimated ? " · not official" : ""}</p>
          <p class="pef-event-body">${esc(ev.name || "Untitled event")}</p>
          <p class="pef-event-meta">${estimated ? "Contextual or estimated — not an official confirmed date." : "Confirmed or officially scheduled."}${ev.sourceUrl ? ` · <a href="${esc(ev.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source</a>` : ""}</p>
        </article>`;
      })
      .join("");
    host.setAttribute("aria-busy", "false");
  }

  function renderEvents(events) {
    const host = document.getElementById("pef-events");
    if (!host) return;
    const candidate = document.getElementById("pef-event-candidate")?.value || "";
    const party = document.getElementById("pef-event-party")?.value || "";
    const category = document.getElementById("pef-event-category")?.value || "";
    const layer = document.getElementById("pef-event-layer")?.value || "";
    const verified = events.filter(isVerifiedEvent);
    const filtered = verified.filter((ev) => {
      if (candidate && (ev.candidateId || ev.candidate_id) !== candidate) return false;
      if (party && ev.party !== party) return false;
      if (category && (ev.eventType || ev.event_type) !== category) return false;
      if (layer && eventLayer(ev) !== layer) return false;
      return true;
    });
    if (!filtered.length) {
      host.innerHTML = `<p class="pef-empty">No verified developments to show yet. Research is still collecting and checking sources — nothing unverified is listed here.</p>`;
      host.setAttribute("aria-busy", "false");
      return;
    }
    host.innerHTML = filtered
      .slice(0, 40)
      .map((ev) => {
        const type = (ev.eventType || ev.event_type || "event").replace(/_/g, " ");
        const who = ev.candidateName || ev.candidate_name || "";
        const focus = who || eventLayer(ev).replace(/_/g, " ");
        return `<article class="pef-event">
          <p class="pef-event-meta">${esc(fmtDate(ev.eventDate || ev.event_date, { short: true, withYear: true }) || "undated")} · ${esc(focus)} · ${esc(type)}</p>
          <p class="pef-event-body">${esc(ev.summary || ev.excerpt || ev.text || "")}</p>
          <p class="pef-event-meta">${(ev.sourceUrl || ev.source_url) ? `<a href="${esc(ev.sourceUrl || ev.source_url)}" target="_blank" rel="noopener noreferrer">Source</a>` : "Verified"}</p>
        </article>`;
      })
      .join("");
    host.setAttribute("aria-busy", "false");
  }

  function fillEventFilters(events, forecast) {
    const candSel = document.getElementById("pef-event-candidate");
    const catSel = document.getElementById("pef-event-category");
    if (candSel && candSel.options.length <= 1) {
      (forecast?.candidates || [])
        .filter((c) => c.id !== "emerging-unknown")
        .forEach((c) => {
          const opt = document.createElement("option");
          opt.value = c.id;
          opt.textContent = c.name;
          candSel.appendChild(opt);
        });
    }
    if (catSel && catSel.options.length <= 1) {
      [...new Set(events.map((e) => e.eventType).filter(Boolean))].sort().forEach((type) => {
        const opt = document.createElement("option");
        opt.value = type;
        opt.textContent = type.replace(/_/g, " ");
        catSel.appendChild(opt);
      });
    }
  }

  function renderHistory(history) {
    const host = document.getElementById("pef-history");
    if (!host) return;
    const count = history?.count || 0;
    if (!count) {
      host.innerHTML = `<p class="pef-empty">No archived forecasts yet. As new production runs publish, earlier snapshots will appear here so you can see how the outlook moved.</p>`;
      return;
    }
    const rows = history.snapshots || [];
    if (!rows.length) {
      host.innerHTML = `<p>${count} archived forecast${count === 1 ? "" : "s"} on file. A compact history table will fill in as more production runs accumulate.</p>`;
      return;
    }
    host.innerHTML =
      `<p>${count} archived production forecast${count === 1 ? "" : "s"}. Values below are original published snapshots.</p>` +
      `<div class="pef-mini-table">${rows
        .map(
          (row) =>
            `<div><span>${esc(fmtDate(row.asOf, { short: true, withYear: true }) || row.archivedAt || "")}</span>` +
            `<span>30d ${esc(pct(row.h30, 0))}</span><span>90d ${esc(pct(row.h90, 0))}</span>` +
            `<span>50% by ${esc(fmtDate(row.medianDate, { short: true, withYear: true }) || "n/a")}</span></div>`,
        )
        .join("")}</div>`;
  }

  function renderBacktest(backtest) {
    const host = document.getElementById("pef-backtest");
    if (!host) return;
    if (!backtest) {
      host.innerHTML = `<p>No historical accuracy checks on past cycles have been published yet.</p>`;
      return;
    }
    if (backtest.schemaVersion === "pef-backtest-v2" || backtest.modes) {
      const loco = backtest.modes?.leave_one_cycle_out || {};
      const chrono = backtest.modes?.chronological || {};
      const maeLoco = loco.medianAbsError;
      const maeChrono = chrono.medianAbsError;
      let html =
        `<p>Checks on past election cycles (hold-one-cycle-out): ${loco.cyclesEvaluated ?? 0} cycles, ` +
        `typical timing miss ${maeLoco == null ? "n/a" : `${maeLoco} days`}. ` +
        `Chronological checks: ${chrono.cyclesEvaluated ?? 0} cycles, ` +
        `typical timing miss ${maeChrono == null ? "n/a" : `${maeChrono} days`}.</p>`;
      if (loco.brier30 != null) {
        html += `<p>Near-term probability accuracy (30-day window score): ${Number(loco.brier30).toFixed(3)} — lower is better. Full scoring details are on the methodology page.</p>`;
      }
      if (backtest.note) {
        html += `<p>${esc(backtest.note)}</p>`;
      }
      host.innerHTML = html;
      return;
    }
    const cycles = backtest.cyclesEvaluated ?? backtest.results?.length ?? 0;
    const mae = backtest.medianAbsError;
    host.innerHTML =
      `<p>An older historical check (${cycles} cycles, typical miss ${mae == null ? "n/a" : `${mae} days`}) has been superseded by a corrected evaluation. Treat this as archival only.</p>`;
  }

  function renderPerformance(performance, history) {
    const host = document.getElementById("pef-performance");
    if (!host) return;
    const maturity = performance?.maturity || "collecting";
    const archived = history?.count ?? performance?.archivedForecasts ?? 0;
    const resolved = performance?.resolvedWindows ?? performance?.resolvedForecastWindows ?? 0;
    const announcements = performance?.distinctAnnouncements ?? 0;
    const thresholds = performance?.thresholds || {};
    const needAnn = thresholds.preliminary_announcements ?? 10;
    const needUnits = thresholds.preliminary_binary_units ?? 20;
    const units = performance?.eligibleBinaryUnits ?? performance?.binaryUnits ?? 0;

    let html =
      `<p>Live scoring is still collecting evidence: ${archived} archived forecast${archived === 1 ? "" : "s"}, ` +
      `${resolved} resolved window${resolved === 1 ? "" : "s"}, ` +
      `${announcements} verified announcement${announcements === 1 ? "" : "s"} so far.</p>` +
      `<p>Public live grades unlock after roughly ${needAnn} announcements and ${needUnits} scored forecasts ` +
      `(currently ${units} eligible). Repeated forecasts about the same announcement are not treated as independent wins.</p>`;

    if (maturity !== "collecting" && performance?.publishable && performance.brierScore != null) {
      html += `<p>Live probability accuracy score: ${performance.brierScore.toFixed(3)} (lower is better).</p>`;
    } else {
      html += `<p>No public live grade yet — the sample is still too small to be meaningful.</p>`;
    }
    host.innerHTML = html;
  }

  function renderOps(ops) {
    const host = document.getElementById("pef-ops");
    if (!host) return;
    if (!ops) {
      host.innerHTML = `<div><dt>Status</dt><dd>Unavailable</dd></div>`;
      return;
    }
    const fitted = ops.fittedFeatures || {};
    const rows = [
      ["Candidates tracked", ops.candidateCount],
      ["Historical announcements", ops.historicalAnnouncements],
      ["Articles processed", ops.articlesProcessed ?? ops.contemporaryArticlesRetrieved],
      ["Irrelevant articles rejected", ops.irrelevantArticles],
      ["Duplicate articles avoided", ops.duplicatesRemoved],
      ["Verified developments", ops.verifiedEvents],
      ["Provisional developments", ops.provisionalEvents],
      ["Rejected developments", ops.rejectedEvents],
      ["Political calendar events", ops.politicalCalendarEvents],
      ["Confirmed calendar events", ops.confirmedCalendarEvents],
      ["Enabled research sources", ops.activeSources],
      ["Sources contacted successfully", ops.sourcesOk],
      ["Sources temporarily unavailable", ops.sourcesUnavailable],
      ["Research stop reason", ops.researchStopReason || ops.backfillCoverage],
      ["Research status", ops.researchStatus],
      ["Forecast health", ops.forecastHealth || ops.health],
      ["Timing baseline fitted", fitted.timingBaseline ? "yes" : "no"],
      ["Next-announcement baseline fitted", fitted.nextAnnouncementBaseline ? "yes" : "no"],
      ["Last verified development", ops.lastVerifiedDevelopment],
      ["Last successful forecast", ops.lastForecastSuccessfulAt],
      ["Model version", ops.modelVersion],
      ["System health", ops.health],
    ];
    host.innerHTML = rows
      .map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(Array.isArray(value) ? value.join(", ") : value ?? "n/a")}</dd></div>`)
      .join("");
  }

  document.querySelectorAll("[data-pef-view]").forEach((button) => {
    button.addEventListener("click", () => {
      view = button.getAttribute("data-pef-view") || "weekly";
      document.querySelectorAll("[data-pef-view]").forEach((node) => {
        const active = node === button;
        node.classList.toggle("is-active", active);
        node.setAttribute("aria-pressed", active ? "true" : "false");
      });
      hideTooltip();
      if (bundle?.forecast) renderChart(bundle.forecast);
    });
  });

  document.querySelectorAll("[data-pef-range]").forEach((button) => {
    button.addEventListener("click", () => {
      rangeKey = button.getAttribute("data-pef-range") || "6mo";
      document.querySelectorAll("[data-pef-range]").forEach((node) => {
        const active = node === button;
        node.classList.toggle("is-active", active);
        node.setAttribute("aria-pressed", active ? "true" : "false");
      });
      hideTooltip();
      if (bundle?.forecast) renderChart(bundle.forecast);
    });
  });

  document.getElementById("pef-odds-expand")?.addEventListener("click", () => {
    showAllCandidates = !showAllCandidates;
    if (bundle?.forecast) renderOdds(bundle.forecast);
  });

  ["pef-event-candidate", "pef-event-party", "pef-event-category", "pef-event-layer"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => renderEvents(allEvents));
  });
  ["pef-cal-party", "pef-cal-category", "pef-cal-status"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => renderCalendar(allCalendar));
  });

  Promise.all([
    fetch("/api/pef/status", { cache: "no-store" }).then((r) => r.json()),
    fetch("/api/pef/events", { cache: "no-store" }).then((r) => r.json()).catch(() => ({ events: [] })),
    fetch("/api/pef/history?detail=1", { cache: "no-store" }).then((r) => r.json()).catch(() => ({ count: 0 })),
    fetch("/api/pef/ops", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
    fetch("/api/pef/calendar", { cache: "no-store" }).then((r) => r.json()).catch(() => ({ events: [] })),
  ])
    .then(([status, eventsPayload, history, opsPayload, calendarPayload]) => {
      bundle = status;
      allEvents = (eventsPayload.events || []).map((ev) => ({
        ...ev,
        eventType: ev.eventType || ev.event_type,
        eventDate: ev.eventDate || ev.event_date,
        sourceUrl: ev.sourceUrl || ev.source_url,
        verificationStatus: ev.verificationStatus || ev.verification_status || ev.verification_bucket,
        summary: ev.summary || ev.excerpt || "",
        candidateId: ev.candidateId || ev.candidate_id,
        candidateName: ev.candidateName || ev.candidate_name,
      }));
      allCalendar = calendarPayload.events || [];
      renderHero(status.forecast);
      renderChart(status.forecast);
      renderOdds(status.forecast);
      fillEventFilters(allEvents, status.forecast);
      renderCalendar(allCalendar);
      renderEvents(allEvents);
      renderHistory(history);
      renderBacktest(status.historicalBacktest);
      renderPerformance(status.performance, history);
      renderOps(opsPayload?.ops || opsPayload);
    })
    .catch((error) => {
      const headline = document.getElementById("pef-headline");
      if (headline) headline.textContent = `Could not load the forecast (${error.message})`;
    });
})();
