(() => {
  const $ = id => document.getElementById(id);
  const svgNS = 'http://www.w3.org/2000/svg';
  const fmtPct = value => `${Number(value).toFixed(1)}%`;
  const fmtMargin = value => `${value > 0 ? '+' : ''}${Number(value).toFixed(1)}`;
  const fmtDate = iso => {
    const d = new Date(`${iso}T12:00:00Z`);
    return d.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});
  };
  const populationLabel = code => ({lv: 'LV', rv: 'RV', a: 'Adults', v: 'Voters'}[code] || code);

  let chartSeries = [];
  let chartPolls = [];
  let chartMode = 'split';

  // Margin colors scale with size: 0 stays the plain text color, and the color
  // moves toward Democratic blue (positive) or Republican red (negative).
  // House margins run smaller than Trump net approval, so the scale is tighter.
  const NET_SCALE = 10;
  function netColor(value) {
    const v = Number(value);
    if (!Number.isFinite(v)) return 'var(--ink)';
    const share = Math.min(100, (Math.abs(v) / NET_SCALE) * 100);
    const tone = v >= 0 ? 'var(--approve)' : 'var(--disapprove)';
    return `color-mix(in srgb, ${tone} ${share.toFixed(1)}%, var(--ink))`;
  }

  function resolveColor(cssColor) {
    const probe = document.createElement('span');
    probe.style.color = cssColor;
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved || cssColor;
  }

  // Vertical gradient for the net line: top of the plot is the highest value.
  function netGradient(y, minY, maxY) {
    const defs = el('defs');
    const grad = el('linearGradient', {
      id: 'approval-net-gradient',
      gradientUnits: 'userSpaceOnUse',
      x1: 0, x2: 0, y1: y(maxY), y2: y(minY),
    });
    const steps = 12;
    for (let i = 0; i <= steps; i++) {
      const value = maxY - ((maxY - minY) * i) / steps;
      grad.append(el('stop', {offset: `${(i / steps) * 100}%`, 'stop-color': resolveColor(netColor(value))}));
    }
    defs.append(grad);
    return defs;
  }

  function el(tag, attrs = {}, text) {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text != null) node.textContent = text;
    return node;
  }

  function setCurrent(data, freshness) {
    const {current} = data;
    const api = window.FEAPollingFreshness;
    const delta = api?.signedDelta(freshness?.current?.margin, freshness?.prev?.margin);
    $('approval-asof').textContent = api?.asofLabel(freshness, delta, data.builtAt || data.asOf) || `As of ${fmtDate(data.asOf)}`;
    const approve = $('approval-approve');
    const disapprove = $('approval-disapprove');
    const net = $('approval-net');
    approve.textContent = fmtPct(current.dem);
    approve.className = 'is-approve';
    disapprove.textContent = fmtPct(current.rep);
    disapprove.className = 'is-disapprove';
    net.textContent = fmtMargin(current.margin);
    net.className = current.margin >= 0 ? 'is-approve' : 'is-disapprove';
    net.style.color = netColor(current.margin);
    $('approval-enop').textContent = Number.isFinite(current.enop) ? current.enop.toFixed(2) : 'n/a';
    const total = current.dem + current.rep;
    const approveShare = total > 0 ? (100 * current.dem) / total : 50;
    $('approval-meter-approve').style.width = `${approveShare}%`;
    $('approval-meter-disapprove').style.width = `${100 - approveShare}%`;
    $('approval-method-text').textContent = data.method;
    const guide = $('approval-chart-guide');
    if (guide) guide.textContent = 'Hover or focus for each day.';
  }

  function setPollTable(polls) {
    const body = $('approval-poll-rows');
    body.replaceChildren();
    for (const poll of polls) {
      const tr = document.createElement('tr');
      const name = document.createElement('th');
      name.scope = 'row';
      if (poll.url) {
        const a = document.createElement('a');
        a.href = poll.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = poll.pollster;
        name.append(a);
      } else name.textContent = poll.pollster;
      const dates = document.createElement('td');
      dates.textContent = poll.startDate === poll.endDate
        ? fmtDate(poll.endDate)
        : `${fmtDate(poll.startDate)} to ${fmtDate(poll.endDate)}`;
      const sample = document.createElement('td');
      sample.textContent = poll.sampleSize
        ? `${poll.sampleSize.toLocaleString('en-US')} ${populationLabel(poll.population)}`
        : populationLabel(poll.population) || 'n/a';
      const approve = document.createElement('td');
      approve.className = poll.dem > poll.rep ? 'is-approve is-leading' : 'is-approve';
      approve.textContent = fmtPct(poll.dem);
      const disapprove = document.createElement('td');
      disapprove.className = poll.rep > poll.dem ? 'is-disapprove is-leading' : 'is-disapprove';
      disapprove.textContent = fmtPct(poll.rep);
      const net = document.createElement('td');
      net.className = poll.margin >= 0 ? 'is-approve' : 'is-disapprove';
      net.style.color = netColor(poll.margin);
      net.textContent = fmtMargin(poll.margin);
      const weight = document.createElement('td');
      weight.textContent = poll.weight.toFixed(2);
      tr.append(name, dates, sample, approve, disapprove, net, weight);
      body.append(tr);
    }
  }

  function updateLegend() {
    const legend = $('approval-legend');
    if (!legend) return;
    if (chartMode === 'net') {
      legend.innerHTML = '<span class="approval-legend-net">Margin (Dem − Rep)</span>';
    } else {
      legend.innerHTML =
        '<span class="approval-legend-approve">Democrats</span>' +
        '<span class="approval-legend-disapprove">Republicans</span>';
    }
  }

  function drawChart(series, mode = chartMode) {
    const host = $('approval-chart');
    const tip = $('approval-tooltip');
    const tipDate = $('approval-tooltip-date');
    const tipValues = $('approval-tooltip-values');
    host.replaceChildren();
    host.removeAttribute('aria-busy');
    if (!series.length) {
      host.textContent = 'Not enough polls to chart yet.';
      return;
    }

    const width = 960;
    const height = 420;
    const margin = {top: 18, right: 150, bottom: 42, left: 46};
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;
    const xs = series.map(p => Date.parse(`${p.date}T12:00:00Z`));
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const polls = chartPolls
      .map(poll => ({...poll, t: Date.parse(`${poll.endDate}T12:00:00Z`)}))
      .filter(poll => poll.t >= minX && poll.t <= maxX);
    const values = (mode === 'net'
      ? [...series.map(p => p.margin), ...polls.map(p => p.margin)]
      : [...series.flatMap(p => [p.dem, p.rep]), ...polls.flatMap(p => [p.dem, p.rep])])
      .filter(Number.isFinite);
    let minY = Math.min(...values);
    let maxY = Math.max(...values);
    if (mode === 'net') {
      const span = Math.max(8, maxY - minY);
      const pad = span * 0.15;
      minY = Math.floor(minY - pad);
      maxY = Math.ceil(maxY + pad);
      if (minY < 0 && maxY > 0) {
        // keep zero in frame
      } else if (minY >= 0) minY = Math.min(0, minY);
      else maxY = Math.max(0, maxY);
    } else {
      const pad = Math.max(2, (maxY - minY) * 0.12);
      minY = Math.max(0, Math.floor(minY - pad));
      maxY = Math.min(100, Math.ceil(maxY + pad));
    }
    const x = t => margin.left + ((t - minX) / Math.max(1, maxX - minX)) * innerW;
    const y = v => margin.top + ((maxY - v) / Math.max(1e-6, maxY - minY)) * innerH;
    const line = key => series.map((p, i) =>
      `${i ? 'L' : 'M'}${x(xs[i]).toFixed(2)} ${y(p[key]).toFixed(2)}`).join(' ');

    const svg = el('svg', {
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-label': mode === 'net'
        ? 'Generic ballot Democratic margin over time'
        : 'Generic ballot Democratic and Republican shares over time',
    });
    const plot = el('g', {class: 'plot'});
    const grid = el('g', {class: 'grid'});
    const ticks = 5;
    for (let i = 0; i <= ticks; i++) {
      const value = minY + ((maxY - minY) * i) / ticks;
      const yy = y(value);
      grid.append(el('line', {x1: margin.left, x2: width - margin.right, y1: yy, y2: yy}));
      const label = mode === 'net'
        ? `${value > 0 ? '+' : ''}${Math.round(value)}`
        : `${Math.round(value)}%`;
      svg.append(el('text', {class: 'axis', x: margin.left - 10, y: yy + 4, 'text-anchor': 'end'}, label));
    }
    plot.append(grid);
    if (mode === 'net' && minY < 0 && maxY > 0) {
      plot.append(el('line', {
        class: 'zero-line',
        x1: margin.left,
        x2: width - margin.right,
        y1: y(0),
        y2: y(0),
      }));
    }
    const midterm = Date.parse('2026-11-03T12:00:00Z');
    if (Number.isFinite(midterm) && midterm >= minX && midterm <= maxX) {
      const xx = x(midterm);
      plot.append(el('line', {
        class: 'election-line',
        x1: xx, x2: xx,
        y1: margin.top,
        y2: margin.top + innerH,
      }));
      svg.append(el('text', {
        class: 'election-line-label',
        x: xx + 6,
        y: margin.top + 14,
      }, 'Nov. 3'));
    }

    const labelIndexes = [0, Math.floor((series.length - 1) / 2), series.length - 1];
    for (const i of new Set(labelIndexes)) {
      svg.append(el('text', {
        class: 'axis',
        x: x(xs[i]),
        y: height - 14,
        'text-anchor': i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle',
      }, (window.FEAPollingFreshness?.axisDateLabel(series[i].date, window.FEAPollingFreshness.calendarToday(), fmtDate) || fmtDate(series[i].date))));
    }

    const dots = el('g', {class: 'poll-dots', 'aria-hidden': 'true'});
    const maxWeight = Math.max(1e-6, ...polls.map(poll => poll.weight || 0));
    for (const poll of polls) {
      const r = (1.8 + 3 * Math.sqrt((poll.weight || 0) / maxWeight)).toFixed(2);
      const keys = mode === 'net'
        ? [['margin', 'net']]
        : [['dem', 'approve'], ['rep', 'disapprove']];
      for (const [field, css] of keys) {
        const v = poll[field];
        if (!Number.isFinite(v) || v < minY || v > maxY) continue;
        const attrs = {class: `poll-dot poll-dot-${css}`, cx: x(poll.t).toFixed(2), cy: y(v).toFixed(2), r};
        if (mode === 'net') attrs.style = `fill: ${resolveColor(netColor(poll.margin))}`;
        dots.append(el('circle', attrs));
      }
    }
    plot.append(dots);

    const last = series[series.length - 1];
    const endLabel = (key, value, name, yy) => {
      const text = el('text', {class: `end-label end-${key}`, x: width - margin.right + 10, y: yy + 5});
      text.append(el('tspan', {}, key === 'net' ? fmtMargin(value) : fmtPct(value)));
      text.append(el('tspan', {class: 'end-name', dx: 6}, name));
      return text;
    };
    if (mode === 'net') {
      svg.append(netGradient(y, minY, maxY));
      plot.append(el('path', {class: 'series-net', d: line('margin'), style: 'stroke: url(#approval-net-gradient)'}));
      const netLabel = endLabel('net', last.margin, 'Margin', y(last.margin));
      netLabel.setAttribute('style', `fill: ${resolveColor(netColor(last.margin))}`);
      svg.append(netLabel);
    } else {
      plot.append(el('path', {class: 'series-approve', d: line('dem')}));
      plot.append(el('path', {class: 'series-disapprove', d: line('rep')}));
      let ya = y(last.dem);
      let yd = y(last.rep);
      if (Math.abs(ya - yd) < 20) {
        const mid = (ya + yd) / 2;
        const sign = ya >= yd ? 1 : -1;
        ya = mid + sign * 10;
        yd = mid - sign * 10;
      }
      svg.append(endLabel('approve', last.dem, 'Democrats', ya));
      svg.append(endLabel('disapprove', last.rep, 'Republicans', yd));
    }
    if (last.unchanged) {
      window.FEAPollingFreshness?.markUnchangedOnChart(svgNS, plot, svg, {
        xx: x(xs[xs.length - 1]),
        top: margin.top,
        height: innerH,
      });
    }

    const cursor = el('line', {
      class: 'cursor-line',
      x1: 0, x2: 0, y1: margin.top, y2: margin.top + innerH,
      visibility: 'hidden',
    });
    const markerDemocrats = el('circle', {class: 'marker marker-approve', r: 5, visibility: 'hidden'});
    const markerRepublicans = el('circle', {class: 'marker marker-disapprove', r: 5, visibility: 'hidden'});
    const markerNet = el('circle', {class: 'marker marker-net', r: 5, visibility: 'hidden'});
    plot.append(cursor, markerDemocrats, markerRepublicans, markerNet);
    svg.append(plot);

    const hide = () => {
      tip.hidden = true;
      cursor.setAttribute('visibility', 'hidden');
      markerDemocrats.setAttribute('visibility', 'hidden');
      markerRepublicans.setAttribute('visibility', 'hidden');
      markerNet.setAttribute('visibility', 'hidden');
    };

    const show = (point, clientX, clientY) => {
      tip.hidden = false;
      tipDate.textContent = point.unchanged ? `${fmtDate(point.date)} · unchanged` : fmtDate(point.date);
      const xx = x(Date.parse(`${point.date}T12:00:00Z`));
      cursor.setAttribute('visibility', 'visible');
      cursor.setAttribute('x1', xx);
      cursor.setAttribute('x2', xx);
      if (mode === 'net') {
        const netClass = point.margin >= 0 ? 'is-approve' : 'is-disapprove';
        tipValues.innerHTML =
          `<span class="tip-net ${netClass}" style="color: ${netColor(point.margin)}">Margin ${fmtMargin(point.margin)}</span>` +
          (point.unchanged ? '<span class="tip-unchanged">Unchanged</span>' : '');
        markerNet.setAttribute('visibility', 'visible');
        markerNet.setAttribute('cx', xx);
        markerNet.setAttribute('cy', y(point.margin));
        markerNet.setAttribute('style', `stroke: ${resolveColor(netColor(point.margin))}`);
        markerDemocrats.setAttribute('visibility', 'hidden');
        markerRepublicans.setAttribute('visibility', 'hidden');
      } else {
        tipValues.innerHTML =
          `<span class="tip-approve">Democrats: ${fmtPct(point.dem)}</span>` +
          `<span class="tip-disapprove">Republicans: ${fmtPct(point.rep)}</span>` +
          (point.unchanged ? '<span class="tip-unchanged">Unchanged</span>' : '');
        markerDemocrats.setAttribute('visibility', 'visible');
        markerRepublicans.setAttribute('visibility', 'visible');
        markerDemocrats.setAttribute('cx', xx);
        markerDemocrats.setAttribute('cy', y(point.dem));
        markerRepublicans.setAttribute('cx', xx);
        markerRepublicans.setAttribute('cy', y(point.rep));
        markerNet.setAttribute('visibility', 'hidden');
      }
      const bounds = host.getBoundingClientRect();
      const left = Math.min(Math.max(12, clientX - bounds.left + 14), bounds.width - 160);
      const top = Math.min(Math.max(12, clientY - bounds.top - 72), bounds.height - 88);
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };

    for (let i = 0; i < series.length; i++) {
      const left = i === 0 ? margin.left : (x(xs[i - 1]) + x(xs[i])) / 2;
      const right = i === series.length - 1 ? width - margin.right : (x(xs[i]) + x(xs[i + 1])) / 2;
      const hit = el('rect', {
        class: 'hit',
        x: left,
        y: margin.top,
        width: Math.max(1, right - left),
        height: innerH,
        tabindex: '0',
        role: 'listitem',
        'aria-label': mode === 'net'
          ? `${fmtDate(series[i].date)}: margin ${fmtMargin(series[i].margin)}${series[i].unchanged ? ', unchanged' : ''}`
          : `${fmtDate(series[i].date)}: Democrats ${fmtPct(series[i].dem)}, Republicans ${fmtPct(series[i].rep)}${series[i].unchanged ? ', unchanged' : ''}`,
      });
      hit.addEventListener('pointerenter', event => show(series[i], event.clientX, event.clientY));
      hit.addEventListener('pointermove', event => show(series[i], event.clientX, event.clientY));
      hit.addEventListener('pointerleave', hide);
      hit.addEventListener('focus', () => {
        const box = hit.getBoundingClientRect();
        const hostBox = host.getBoundingClientRect();
        show(series[i], box.left + box.width / 2, hostBox.top + 40);
      });
      hit.addEventListener('blur', hide);
      svg.append(hit);
    }

    host.append(svg);
    if (!host.contains(tip)) host.append(tip);
    hide();
  }

  function setMode(mode) {
    chartMode = mode;
    const split = $('approval-view-split');
    const net = $('approval-view-net');
    if (split && net) {
      split.classList.toggle('is-active', mode === 'split');
      net.classList.toggle('is-active', mode === 'net');
      split.setAttribute('aria-pressed', mode === 'split' ? 'true' : 'false');
      net.setAttribute('aria-pressed', mode === 'net' ? 'true' : 'false');
    }
    updateLegend();
    drawChart(chartSeries, mode);
  }

  function bindToggle() {
    $('approval-view-split')?.addEventListener('click', () => setMode('split'));
    $('approval-view-net')?.addEventListener('click', () => setMode('net'));
  }

  async function boot() {
    bindToggle();
    try {
      const response = await fetch('/data/polling/generic-ballot.json?v=20261213-gb6', {
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const data = await response.json();
      const prepared = window.FEAPollingFreshness?.prepareSeries(
        data.series || [],
        (a, b) => window.FEAPollingFreshness.numericEqual(a, b, ['dem', 'rep', 'margin']),
      ) || {series: data.series || [], freshness: null};
      chartSeries = prepared.series;
      // pollHistory rows are [endDate, approve, disapprove, dotWeight] for every poll,
      // so dots cover the whole chart. Older data files only have recentPolls.
      chartPolls = Array.isArray(data.pollHistory)
        ? data.pollHistory.map(([endDate, dem, rep, weight]) => ({
          endDate, dem, rep, margin: dem - rep, weight,
        }))
        : (data.recentPolls || []);
      setCurrent(data, prepared.freshness);
      setPollTable(data.recentPolls || []);
      updateLegend();
      drawChart(chartSeries, chartMode);
    } catch (error) {
      $('approval-asof').textContent = 'Unable to load generic ballot average.';
      $('approval-chart').textContent = 'Chart unavailable.';
      console.error(error);
    }
  }

  boot();
})();
