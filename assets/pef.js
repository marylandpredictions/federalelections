(() => {
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const pct = (value, digits = 1) => {
    if (value == null || !Number.isFinite(Number(value))) return "n/a";
    const n = 100 * Number(value);
    if (n > 0 && n < 0.05) return "<0.1%";
    if (n < 1) return `${n.toFixed(Math.max(digits, 2))}%`;
    return `${n.toFixed(digits)}%`;
  };

  const signedPct = (value) => {
    if (value == null || !Number.isFinite(Number(value))) return "";
    const n = 100 * Number(value);
    const body = Math.abs(n) < 0.05 ? "<0.1" : Math.abs(n).toFixed(n < 1 ? 2 : 1);
    return `${n >= 0 ? "+" : "−"}${body} pp`;
  };

  const fmtDate = (value, { short = false, week = false, withYear = true } = {}) => {
    if (!value) return null;
    const date = new Date(`${String(value).slice(0, 10)}T12:00:00`);
    if (!Number.isFinite(date.getTime())) return String(value);
    if (week) {
      return `week of ${date.toLocaleDateString("en-US", {
        month: short ? "short" : "long",
        day: "numeric",
        year: withYear ? "numeric" : undefined,
      })}`;
    }
    return date.toLocaleDateString("en-US", {
      month: short ? "short" : "long",
      day: "numeric",
      year: withYear ? "numeric" : undefined,
    });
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

  let bundle = null;
  let view = "weekly";
  let chartRows = [];
  let showAllCandidates = false;
  let allEvents = [];

  function setText(id, text) {
    const node = document.getElementById(id);
    if (node) node.textContent = text;
  }

  function renderHero(forecast) {
    const headline = document.getElementById("pef-headline");
    const dek = document.getElementById("pef-dek");
    const note = document.getElementById("pef-status-note");

    if (!forecast) {
      if (headline) headline.textContent = "When will the next presidential candidate announce?";
      if (dek) dek.textContent = "No live forecast is posted yet.";
      setText("pef-updated", "Not updated");
      ["pef-stat-30", "pef-stat-90", "pef-stat-median", "pef-stat-mode-week"].forEach((id) => setText(id, "n/a"));
      if (note) note.hidden = true;
      return;
    }

    const h = forecast.horizons || {};
    const medianLabel = fmtDate(forecast.medianDate, { withYear: true });
    const modeWeek = fmtDate(forecast.mostProbableWeek, { week: true, short: true, withYear: true });

    if (headline) {
      if (forecast.medianDate && Number(forecast.pAnnouncementInHorizon) >= 0.5) {
        headline.textContent = `50% chance of the next announcement by ${medianLabel}`;
      } else if (modeWeek) {
        headline.textContent = `Most probable week for the next announcement: ${modeWeek}`;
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
      note.hidden = !forecast.statusNote;
      note.textContent = forecast.statusNote || "";
    }
    const when = forecast.generatedAt
      ? new Date(forecast.generatedAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })
      : "n/a";
    setText("pef-updated", `Updated ${when}`);

    setText("pef-stat-30", pct(h.h30, 0));
    setText("pef-stat-90", pct(h.h90, 0));
    setText("pef-stat-median", medianLabel || "undefined");
    setText("pef-stat-mode-week", modeWeek || "n/a");
    setText("pef-stat-24", pct(h.h24, 2));
    setText("pef-stat-7", pct(h.h7, 1));
    setText("pef-stat-14", pct(h.h14, 1));
    setText("pef-stat-60", pct(h.h60, 0));
    setText("pef-stat-mode-month", forecast.mostProbableMonth || "n/a");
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
      `Unconditional 50% interval: ${fmtPair(intervals.p50)}. ` +
        `Unconditional 80% upper bound may be undefined when no-announcement chance is high ` +
        `(now ${pct(forecast.pNoAnnouncementInHorizon, 0)}). ` +
        `Conditional-on-announcement 50% interval: ${fmtPair(cond.p50)}.`,
    );
  }

  function seriesForView(forecast) {
    if (view === "cumulative") {
      return (forecast.cumulative || []).map((row) => ({ label: row.date, value: row.pByDate, kind: "by" }));
    }
    if (view === "weekly") {
      return (forecast.weekly || []).map((row) => ({ label: row.weekStart, value: row.p, kind: "on" }));
    }
    if (view === "monthly") {
      return (forecast.monthly || []).map((row) => ({ label: row.month, value: row.p, kind: "on" }));
    }
    return (forecast.daily || []).slice(0, 180).map((row) => ({ label: row.date, value: row.pOnDate, kind: "on" }));
  }

  function hideTooltip() {
    const tip = document.getElementById("pef-tooltip");
    if (tip) tip.hidden = true;
  }

  function showTooltip(event, row) {
    const tip = document.getElementById("pef-tooltip");
    const labelNode = document.getElementById("pef-tooltip-label");
    const valueNode = document.getElementById("pef-tooltip-value");
    const shell = document.querySelector(".pef-chart-shell");
    if (!tip || !labelNode || !valueNode || !shell) return;
    const label =
      view === "monthly"
        ? row.label
        : view === "weekly"
          ? fmtDate(row.label, { week: true, short: true, withYear: true })
          : fmtDate(row.label, { short: true, withYear: true });
    labelNode.textContent = label || "";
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
      host.textContent = "Chart unavailable.";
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
              : "Hover for each day. Daily odds are usually tiny.";
    }

    const dataMax = Math.max(...chartRows.map((row) => row.value), 0);
    const yMax = view === "cumulative" ? 1 : niceCeil(Math.max(dataMax * 1.15, dataMax > 0 ? dataMax : 0.01));
    const width = Math.max(720, chartRows.length * (view === "daily" ? 3.2 : 14));
    const height = 340;
    const pad = { top: 28, right: 16, bottom: 52, left: 50 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const barSlot = innerW / chartRows.length;
    const barW = Math.max(1, barSlot * (view === "daily" ? 0.72 : 0.78));

    const marker = (dateValue, color, label) => {
      if (!dateValue || (view !== "daily" && view !== "weekly" && view !== "cumulative")) return "";
      let idx = -1;
      if (view === "weekly") {
        idx = chartRows.findIndex((row) => row.label === dateValue || (dateValue >= row.label && dateValue < String(new Date(`${row.label}T12:00:00`).getTime() + 7 * 86400000)));
        if (idx < 0) idx = chartRows.findIndex((row) => row.label === forecast.mostProbableWeek);
      } else {
        idx = chartRows.findIndex((row) => row.label === dateValue);
      }
      if (idx < 0) return "";
      const x = pad.left + idx * barSlot + barSlot / 2;
      return `<line x1="${x}" x2="${x}" y1="${pad.top}" y2="${pad.top + innerH}" stroke="${color}" stroke-dasharray="4 3" stroke-width="1.5" />
        <text x="${x + 4}" y="${pad.top + 12}" fill="${color}" font-size="10" font-weight="700">${esc(label)}</text>`;
    };

    const markers =
      marker(forecast.medianDate, "var(--gold, #f4a629)", "50% by") +
      (view === "weekly"
        ? marker(forecast.mostProbableWeek, "var(--dem, #1683ff)", "peak week")
        : marker(forecast.mostProbableDate, "var(--dem, #1683ff)", "peak day"));

    const grid = [0, 0.25, 0.5, 0.75, 1]
      .map((f) => {
        const tick = yMax * f;
        const y = pad.top + innerH - (tick / yMax) * innerH;
        const label = view === "cumulative" ? pct(tick, 0) : pct(tick, tick < 0.01 ? 2 : 1);
        return `<line x1="${pad.left}" x2="${width - pad.right}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="currentColor" stroke-opacity="0.14" />
          <text x="${pad.left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="currentColor" fill-opacity="0.55" font-size="11">${esc(label)}</text>`;
      })
      .join("");

    const labelStep = Math.max(1, Math.ceil(chartRows.length / 8));
    const xLabels = chartRows
      .map((row, index) => {
        if (index % labelStep !== 0 && index !== chartRows.length - 1) return "";
        const x = pad.left + index * barSlot + barSlot / 2;
        const text =
          view === "monthly" ? row.label : fmtDate(row.label, { short: true, withYear: index === 0 || index === chartRows.length - 1 });
        return `<text x="${x.toFixed(1)}" y="${height - 14}" text-anchor="middle" fill="currentColor" fill-opacity="0.55" font-size="10">${esc(text || "")}</text>`;
      })
      .join("");

    const bars = chartRows
      .map((row, index) => {
        const h = (row.value / yMax) * innerH;
        const x = pad.left + index * barSlot + (barSlot - barW) / 2;
        const y = pad.top + innerH - h;
        return `<rect class="pef-chart-bar" data-idx="${index}" x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(2)}" height="${Math.max(h, 0.75).toFixed(2)}"></rect>`;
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

    if (footnote) {
      footnote.textContent =
        view === "cumulative"
          ? "Scale runs from 0% to 100%."
          : `Scale runs from 0% to ${pct(yMax, yMax < 0.05 ? 2 : 1)}. Highest bar here: ${pct(dataMax, dataMax < 0.01 ? 2 : 1)}.`;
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
    const axisMax = niceCeil(Math.max(...named.map((row) => Number(row.pNext) || 0), 0.05));

    if (axis) {
      axis.innerHTML = [0, 0.25, 0.5, 0.75, 1]
        .map((f) => `<span style="left:${(f * 100).toFixed(0)}%">${esc(pct(axisMax * f, axisMax < 0.1 ? 1 : 0))}</span>`)
        .join("");
    }

    host.innerHTML = display
      .map((row) => {
        const party = partyClass(row.party);
        const width = Math.max(0.5, (100 * (Number(row.pNext) || 0)) / axisMax);
        const delta = signedPct(row.deltaPNext);
        return `<a class="pef-odds-row" href="/presidential-entry-forecast/candidate/${esc(row.id)}">
          <div class="pef-odds-name is-${esc(party)}"><span class="pef-party-tag">${esc(partyLabel(row.party))}</span> ${esc(row.name)}</div>
          <div class="pef-odds-pct is-${esc(party)}">${esc(pct(row.pNext))}${delta ? ` <small>${esc(delta)}</small>` : ""}</div>
          <div class="pef-odds-track" aria-hidden="true"><span class="pef-odds-fill is-${esc(party)}" style="width:${width.toFixed(1)}%"></span></div>
        </a>`;
      })
      .join("");
    host.setAttribute("aria-busy", "false");

    const acc = forecast.probabilityAccounting || {};
    const other = Number(acc.otherTrackedCandidates) || 0;
    const emerg = Number(acc.emergingUnknown ?? emerging?.pNext) || 0;
    const none = Number(acc.noAnnouncementInHorizon ?? forecast.pNoAnnouncementInHorizon) || 0;
    if (residual) {
      residual.textContent =
        `Other tracked candidates: ${pct(other)}. ` +
        `Unknown or emerging: ${pct(emerg)}. ` +
        `No qualifying announcement in the forecast horizon: ${pct(none)}. ` +
        `These categories plus the listed candidates sum to 100%.`;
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
      host.innerHTML = `<p class="pef-chart-guide">No political calendar events are stored yet. Calendar ingestion runs in the autonomous PEF workflow.</p>`;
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
        return `<article class="pef-event">
          <p class="pef-event-meta">${esc(dateLabel)} · ${esc(ev.party || "ALL")} · ${esc((ev.category || "other").replace(/_/g, " "))} · ${esc(ev.status || "unknown")}${estimated ? " · not official" : ""}</p>
          <p class="pef-event-body">${esc(ev.name || "Untitled event")}</p>
          <p class="pef-event-meta">${estimated ? "Contextual / estimated — not an official confirmed date." : "Confirmed or officially scheduled."}${ev.sourceUrl ? ` · <a href="${esc(ev.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source</a>` : ""}</p>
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
    const filtered = events.filter((ev) => {
      if (candidate && (ev.candidateId || ev.candidate_id) !== candidate) return false;
      if (party && ev.party !== party) return false;
      if (category && (ev.eventType || ev.event_type) !== category) return false;
      if (layer && eventLayer(ev) !== layer) return false;
      return true;
    });
    if (!filtered.length) {
      host.innerHTML = `<p class="pef-chart-guide">No verified political developments are stored yet. Empty timelines mean research has not completed a successful network backfill.</p>`;
      host.setAttribute("aria-busy", "false");
      return;
    }
    host.innerHTML = filtered
      .slice(0, 40)
      .map((ev) => {
        const type = ev.eventType || ev.event_type || "event";
        const inModel = Boolean(ev.entersModel || ev.extras?.enters_model);
        return `<article class="pef-event">
          <p class="pef-event-meta">${esc(fmtDate(ev.eventDate || ev.event_date, { short: true, withYear: true }) || "undated")} · ${esc(ev.candidateName || ev.candidate_name || ev.candidateId || eventLayer(ev))} · ${esc(type)} · ${esc(ev.verificationStatus || ev.verification_bucket || ev.verification_status || "unverified")} · ${esc(eventLayer(ev))}${inModel ? " · model input" : " · contextual"}</p>
          <p class="pef-event-body">${esc(ev.summary || ev.excerpt || ev.text || "")}</p>
          <p class="pef-event-meta">Retrieved ${esc(fmtDate(ev.retrievedAt, { short: true, withYear: true }) || "n/a")}${(ev.sourceUrl || ev.source_url) ? ` · <a href="${esc(ev.sourceUrl || ev.source_url)}" target="_blank" rel="noopener noreferrer">Source</a>` : ""}</p>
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
      host.textContent = "No archived production forecasts yet.";
      return;
    }
    const rows = history.snapshots || [];
    if (!rows.length) {
      host.textContent = `${count} archived forecast(s). Snapshot chart will fill as more production runs accumulate. Latest id: ${history.latestForecastId || "n/a"}.`;
      return;
    }
    host.innerHTML =
      `<p>${count} archived production forecast(s). Values below are original published snapshots, not reconstructed history.</p>` +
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
      host.textContent = "No historical backtest artifact published yet.";
      return;
    }
    if (backtest.schemaVersion === "pef-backtest-v2" || backtest.modes) {
      const loco = backtest.modes?.leave_one_cycle_out || {};
      const chrono = backtest.modes?.chronological || {};
      const bug = backtest.electionDateBugDiagnostic || [];
      let html =
        `Corrected leakage-aware backtest (${esc(backtest.schemaVersion || "v2")}). ` +
        `Leave-one-cycle-out: ${loco.cyclesEvaluated ?? 0} cycles, median abs error ${loco.medianAbsError ?? "n/a"} days, Brier30 ${loco.brier30 ?? "n/a"}. ` +
        `Chronological: ${chrono.cyclesEvaluated ?? 0} cycles, median abs error ${chrono.medianAbsError ?? "n/a"} days. `;
      if (bug.length) {
        html +=
          "The prior 2028-election-date bug is diagnosed separately and those older results are not treated as valid performance evidence. ";
      }
      html += backtest.note || "Prior v1 backtests used the wrong election dates and are invalid.";
      host.textContent = html;
      return;
    }
    const cycles = backtest.cyclesEvaluated ?? backtest.results?.length ?? 0;
    const mae = backtest.medianAbsError;
    host.textContent =
      `Legacy backtest artifact (${cycles} cycles, median abs error ${mae == null ? "n/a" : `${mae} days`}). ` +
      `This schema is superseded by the corrected pef-backtest-v2 evaluation.`;
  }

  function renderPerformance(performance, history) {
    const host = document.getElementById("pef-performance");
    if (!host) return;
    const maturity = performance?.maturity || "collecting";
    const archived = history?.count ?? performance?.archivedForecasts ?? 0;
    const resolved = performance?.resolvedWindows ?? performance?.resolvedForecastWindows ?? 0;
    const unresolved = performance?.unresolvedWindows ?? performance?.pendingWindows ?? 0;
    const announcements = performance?.distinctAnnouncements ?? 0;
    const units = performance?.eligibleBinaryUnits ?? performance?.binaryUnits ?? 0;
    const thresholds = performance?.thresholds || {};
    const needAnn = thresholds.preliminary_announcements ?? 10;
    const needUnits = thresholds.preliminary_binary_units ?? 20;

    let html =
      `Archived forecasts: ${archived}. Resolved forecast windows: ${resolved}. ` +
      `Unresolved windows: ${unresolved}. Distinct verified announcements: ${announcements}. ` +
      `Eligible evaluation units: ${units}. ` +
      `Publication needs about ${needAnn} announcements and ${needUnits} binary units. ` +
      `Repeated forecasts about the same announcement are not independent observations.`;

    if (maturity !== "collecting" && performance?.publishable && performance.brierScore != null) {
      html += ` Live Brier score: ${performance.brierScore.toFixed(3)} (lower is better).`;
    } else {
      html += " Public live grades stay hidden until those thresholds are met.";
    }
    host.textContent = html;
  }

  function renderOps(ops) {
    const host = document.getElementById("pef-ops");
    if (!host) return;
    if (!ops) {
      host.textContent = "Operational status unavailable.";
      return;
    }
    const fitted = ops.fittedFeatures || {};
    const rows = [
      ["Candidates tracked", ops.candidateCount],
      ["Historical announcements", ops.historicalAnnouncements],
      ["Historical non-running prospects", ops.historicalNonRunningProspects],
      ["Articles processed", ops.articlesProcessed],
      ["Full-text articles", ops.fullTextArticles],
      ["Headline-only records", ops.headlineOnlyRecords],
      ["Verified developments", ops.verifiedEvents],
      ["Provisional developments", ops.provisionalEvents],
      ["Unresolved developments", ops.unresolvedEvents],
      ["Duplicates removed", ops.duplicatesRemoved],
      ["Political calendar events", ops.politicalCalendarEvents],
      ["Confirmed calendar events", ops.confirmedCalendarEvents],
      ["Tentative / unknown calendar events", ops.tentativeCalendarEvents],
      ["Calendar revisions", ops.calendarRevisions],
      ["Historical windows completed", ops.historicalWindowsCompleted],
      ["Historical windows pending", ops.historicalWindowsPending],
      ["Research status", ops.researchStatus],
      ["Backfill coverage", ops.backfillCoverage],
      ["Timing baseline fitted", fitted.timingBaseline ? "yes" : "no"],
      ["Office priors fitted", fitted.officePriors ? "yes" : "experimental/default"],
      ["Next-announcement baseline fitted", fitted.nextAnnouncementBaseline ? "yes" : "no"],
      ["Feature coefficients fitted", fitted.featureCoefficients ? "yes" : "no (experimental priors)"],
      ["Announcement sequence", ops.announcementSequence],
      ["Last verified development", ops.lastVerifiedDevelopment],
      ["Last forecast attempt", ops.lastForecastAttemptedAt],
      ["Last successful forecast", ops.lastForecastSuccessfulAt],
      ["Model version", ops.modelVersion],
      ["NLP rule version", ops.nlpRuleVersion],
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

  let allCalendar = [];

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
