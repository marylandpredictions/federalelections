(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FEAPollingFreshness = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function round1(value) {
    return Math.round(Number(value) * 10) / 10;
  }

  function calendarToday(timeZone) {
    return new Date().toLocaleDateString('en-CA', {timeZone: timeZone || 'America/New_York'});
  }

  function addDays(iso, days) {
    const ms = Date.parse(`${iso}T12:00:00Z`) + days * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }

  function fmtShortDate(iso) {
    if (!iso) return '';
    const text = String(iso);
    const hasTime = text.includes('T');
    const d = hasTime ? new Date(text) : new Date(`${text.slice(0, 10)}T12:00:00Z`);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: hasTime ? 'America/New_York' : 'UTC',
    });
  }

  function signedDelta(now, then) {
    if (!Number.isFinite(Number(now)) || !Number.isFinite(Number(then))) return '';
    const delta = round1(now) - round1(then);
    const text = `${delta > 0 ? '+' : ''}${delta.toFixed(1)}`;
    return text;
  }

  function numericEqual(a, b, keys) {
    if (!a || !b) return false;
    return keys.every((key) => round1(a[key]) === round1(b[key]));
  }

  function primaryEqual(a, b) {
    if (!a || !b) return false;
    const rows = [...(a.candidates || []), ...(b.candidates || [])];
    const ids = [...new Set(rows.map((row) => row.id))];
    if (!ids.length) return true;
    return ids.every((id) => {
      const left = a.candidates?.find((row) => row.id === id);
      const right = b.candidates?.find((row) => row.id === id);
      const lv = left && Number.isFinite(left.pct) ? round1(left.pct) : null;
      const rv = right && Number.isFinite(right.pct) ? round1(right.pct) : null;
      return lv === rv;
    });
  }

  function extendSeriesToToday(series, today) {
    const day = today || calendarToday();
    if (!Array.isArray(series) || !series.length) return [];
    const out = series.map((point) => ({...point}));
    let last = out.at(-1).date;
    if (!last || last > day) return out;
    while (last < day) {
      last = addDays(last, 1);
      const prev = out.at(-1);
      out.push({
        ...prev,
        date: last,
        unchanged: true,
        carriedForward: true,
      });
    }
    return out;
  }

  function tagUnchangedDays(series, equalFn) {
    return (series || []).map((point, index, rows) => ({
      ...point,
      unchanged: index > 0 && equalFn(point, rows[index - 1]),
    }));
  }

  function describeFreshness(series, equalFn, today) {
    const day = today || calendarToday();
    const rows = series || [];
    const last = rows.at(-1) || null;
    let movedIndex = 0;
    for (let i = rows.length - 1; i >= 1; i--) {
      if (!equalFn(rows[i], rows[i - 1])) {
        movedIndex = i;
        break;
      }
    }
    const unchanged = Boolean(last && rows.length >= 2 && equalFn(last, rows.at(-2)));
    return {
      today: day,
      lastDate: last?.date || null,
      unchanged,
      movedDate: rows[movedIndex]?.date || last?.date || null,
      prev: movedIndex > 0 ? rows[movedIndex - 1] : null,
      current: last,
    };
  }

  function asofLabel(freshness, deltaLabel, checkedAt) {
    const asOfDate = fmtShortDate(checkedAt) || fmtShortDate(freshness?.lastDate);
    const asOf = asOfDate ? `As of ${asOfDate}` : 'As of —';
    const moved = fmtShortDate(freshness?.movedDate);
    const movement = moved
      ? `last movement ${moved}${deltaLabel ? `, ${deltaLabel}` : ''}`
      : '';
    return movement ? `${asOf} · ${movement}` : asOf;
  }

  function prepareSeries(series, equalFn, today) {
    const extended = extendSeriesToToday(series, today);
    const tagged = tagUnchangedDays(extended, equalFn);
    const freshness = describeFreshness(tagged, equalFn, today);
    return {series: tagged, freshness};
  }

  function axisDateLabel(iso, today, fmtDate) {
    return iso === today ? 'Today' : fmtDate(iso);
  }

  function markUnchangedOnChart(svgNS, plot, svg, {xx, top, height}) {
    if (!Number.isFinite(xx)) return;
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('class', 'unchanged-line');
    line.setAttribute('x1', xx);
    line.setAttribute('x2', xx);
    line.setAttribute('y1', top);
    line.setAttribute('y2', top + height);
    plot.append(line);
    const label = document.createElementNS(svgNS, 'text');
    label.setAttribute('class', 'unchanged-label');
    label.setAttribute('x', xx - 6);
    label.setAttribute('y', top + 14);
    label.setAttribute('text-anchor', 'end');
    label.textContent = 'Unchanged';
    plot.append(label);
  }

  return {
    round1,
    calendarToday,
    addDays,
    fmtShortDate,
    signedDelta,
    numericEqual,
    primaryEqual,
    extendSeriesToToday,
    tagUnchangedDays,
    describeFreshness,
    asofLabel,
    prepareSeries,
    axisDateLabel,
    markUnchangedOnChart,
  };
});
