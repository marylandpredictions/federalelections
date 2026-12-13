(function (root) {
  const number = (value, digits = 2) => {
    if (!Number.isFinite(value)) return 'Not available';
    const rounded = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value;
    return `${rounded > 0 ? '+' : ''}${rounded.toFixed(digits)}`;
  };

  /** FEA home/results choropleth ends — light wash → party ink by |bias|/7. */
  function palette() {
    const doc = typeof root !== 'undefined' && root.document ? root.document
      : (typeof globalThis !== 'undefined' && globalThis.document) || null;
    const theme = doc?.documentElement?.getAttribute?.('data-theme') || 'dark';
    if (theme === 'light') {
      return { wash: [219, 226, 240], dem: [47, 116, 212], rep: [209, 67, 85], open: [183, 196, 218] };
    }
    // Open (missing) stays a cooler slate than the even-miss wash so empty ≠ even.
    return { wash: [58, 74, 102], dem: [58, 123, 213], rep: [201, 67, 82], open: [74, 84, 104] };
  }

  function mix(a, b, t) {
    return a.map((v, i) => Math.round(v + (b[i] - v) * t));
  }

  function hex(rgb) {
    return '#' + rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('');
  }

  function color(value) {
    const { wash, dem, rep, open } = palette();
    if (!Number.isFinite(value)) return hex(open);
    const abs = Math.abs(value);
    // Near-even averages stay grey — no party tint at 0.
    if (abs < 0.25) return hex(wash);
    const amount = Math.min(abs / 7, 1);
    // Soft ramp: small misses stay greyish before saturating to party color.
    const strength = Math.pow((amount - 0.035) / 0.965, 1.15) * 0.96;
    return hex(mix(wash, value > 0 ? dem : rep, Math.max(0.08, strength)));
  }

  function labelColor(fill) {
    const rgb = fill.slice(1).match(/../g).map(v => parseInt(v, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722 > .179 ? '#000' : '#fff';
  }
  const direction = value => value > 0 ? 'Democratic overstatement' : value < 0 ? 'Republican overstatement' : 'No signed bias';
  const partyNumber = (value, digits = 2) => !Number.isFinite(value) ? 'Not available' : Math.abs(value) < .5 * 10 ** -digits ? 'Even' : `${value > 0 ? 'D' : 'R'} by ${Math.abs(value).toFixed(digits)}`;
  const partyClass = value => !Number.isFinite(value) || value === 0 ? '' : value > 0 ? 'bias-positive' : 'bias-negative';
  const plainBias = value => {
    if (!Number.isFinite(value)) return 'Not available';
    if (value === 0) return 'No clear lean either way';
    const pts = Math.abs(value).toFixed(2);
    return value > 0
      ? `Polls usually made Democrats look about ${pts} points too strong`
      : `Polls usually made Republicans look about ${pts} points too strong`;
  };
  const api = {number, color, labelColor, direction, partyNumber, partyClass, plainBias, palette};
  if (typeof module !== 'undefined') module.exports = api;
  if (!root.document) return;

  const doc = root.document, svgNS = 'http://www.w3.org/2000/svg';
  const element = (tag, attrs = {}, text) => {
    const node = doc.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const cell = (text, className = '') => {
    const node = doc.createElement('td');
    node.textContent = text;
    node.className = className;
    return node;
  };

  function signedSeries(cycles) {
    return cycles.map((cycle) => {
      const value = Number.isFinite(cycle.externalSigned)
        ? cycle.externalSigned
        : cycle.workbookSigned;
      const source = Number.isFinite(cycle.externalSigned) ? 'external' : 'workbook';
      return { year: cycle.year, value, source, workbook: cycle.workbookSigned, external: cycle.externalSigned };
    }).filter((row) => Number.isFinite(row.value));
  }

  function maeSeries(cycles) {
    return cycles.map((cycle) => {
      const value = Number.isFinite(cycle.externalMae) ? cycle.externalMae : cycle.workbookMae;
      const source = Number.isFinite(cycle.externalMae) ? 'external' : 'workbook';
      return { year: cycle.year, value, source };
    }).filter((row) => Number.isFinite(row.value));
  }

  function bindChartHover(host, tip, bars, formatTip) {
    if (!tip) return;
    let active = null;
    const hide = () => {
      tip.hidden = true;
      active?.classList.remove('is-active');
      active = null;
    };
    const show = (bar, event) => {
      const row = bars.get(bar);
      if (!row) return;
      if (active !== bar) {
        active?.classList.remove('is-active');
        active = bar;
        active.classList.add('is-active');
        tip.replaceChildren();
        for (const node of formatTip(row)) tip.append(node);
      }
      tip.hidden = false;
      const frame = host.closest('.bias-chart-frame') || host;
      const shell = frame.getBoundingClientRect();
      const left = Math.max(8, Math.min((event?.clientX ?? shell.left + 24) - shell.left + 12, shell.width - tip.offsetWidth - 8));
      const top = Math.max(8, Math.min((event?.clientY ?? shell.top + 24) - shell.top - tip.offsetHeight - 10, shell.height - tip.offsetHeight - 8));
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    };
    host.addEventListener('pointermove', (event) => {
      if (event.pointerType === 'touch') return;
      const bar = event.target.closest?.('[data-year]');
      if (bar && bars.has(bar)) show(bar, event);
      else hide();
    });
    host.addEventListener('pointerleave', hide);
    host.addEventListener('focusin', (event) => {
      const bar = event.target.closest?.('[data-year]');
      if (bar && bars.has(bar)) show(bar, event);
    });
    host.addEventListener('focusout', hide);
    doc.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') hide();
    });
  }

  function tipNodes(parts) {
    return parts.map(([tag, text, className]) => {
      const node = doc.createElement(tag);
      node.textContent = text;
      if (className) node.className = className;
      return node;
    });
  }

  // Fixed domains so the largest cycle does not own the axis.
  const SIGNED_MAX = 8;
  const MAE_MAX = 8;

  function renderSignedChart(host, rows, tip) {
    if (!rows.length) {
      host.textContent = 'No cycle series available.';
      return;
    }
    const width = 920, height = 260;
    const left = 44, right = 16, top = 18, bottom = 36;
    const plotW = width - left - right, plotH = height - top - bottom;
    const yScale = (v) => top + plotH / 2 - (Math.max(-SIGNED_MAX, Math.min(SIGNED_MAX, v)) / SIGNED_MAX) * (plotH / 2);
    const band = plotW / rows.length;
    const svg = element('svg', {
      class: 'bias-chart',
      viewBox: `0 0 ${width} ${height}`,
      role: 'group',
      'aria-label': 'Signed national Senate polling miss by election year. Hover or focus a year for the exact figure.',
    });
    svg.append(element('line', { class: 'zero', x1: left, x2: left + plotW, y1: yScale(0), y2: yScale(0) }));
    for (const tick of [-SIGNED_MAX, -SIGNED_MAX / 2, SIGNED_MAX / 2, SIGNED_MAX]) {
      const y = yScale(tick);
      svg.append(element('line', { class: 'guide', x1: left, x2: left + plotW, y1: y, y2: y }));
      svg.append(element('text', { class: 'tick', x: left - 8, y: y + 3, 'text-anchor': 'end' },
        `${tick > 0 ? '+' : ''}${tick.toFixed(0)}`));
    }
    const hits = new Map();
    rows.forEach((row, i) => {
      const x = left + i * band + band * 0.18;
      const barW = band * 0.64;
      const y0 = yScale(0);
      const y1 = yScale(row.value);
      const y = Math.min(y0, y1);
      const h = Math.max(1.5, Math.abs(y1 - y0));
      const bar = element('rect', {
        class: `${row.value >= 0 ? 'bar-d' : 'bar-r'}${Math.abs(row.value) < 0.25 ? ' bar-near-zero' : ''}`,
        x, y, width: barW, height: h,
        opacity: row.source === 'workbook' ? 0.72 : 1,
        'data-year': String(row.year),
      });
      svg.append(bar);
      const hit = element('rect', {
        class: 'bar-hit',
        x: left + i * band,
        y: top,
        width: band,
        height: plotH,
        'data-year': String(row.year),
        tabindex: '0',
        role: 'img',
        'aria-label': `${row.year}: ${partyNumber(row.value)} signed miss`,
      });
      svg.append(hit);
      hits.set(hit, row);
      hits.set(bar, row);
      if (i % 2 === 0 || rows.length < 12) {
        svg.append(element('text', {
          class: 'tick',
          x: x + barW / 2,
          y: height - 12,
          'text-anchor': 'middle',
        }, String(row.year)));
      }
    });
    host.replaceChildren(svg);
    bindChartHover(host, tip, hits, (row) => tipNodes([
      ['strong', String(row.year)],
      ['b', partyNumber(row.value), partyClass(row.value)],
      ['p', row.value > 0
        ? `Polls overstated Democrats by ${Math.abs(row.value).toFixed(2)} points nationally.`
        : row.value < 0
          ? `Polls overstated Republicans by ${Math.abs(row.value).toFixed(2)} points nationally.`
          : 'No signed national miss that year.'],
    ]));
  }

  function renderMaeChart(host, rows, tip) {
    if (!rows.length) {
      host.textContent = 'No cycle series available.';
      return;
    }
    const width = 920, height = 240;
    const left = 44, right = 16, top = 16, bottom = 36;
    const plotW = width - left - right, plotH = height - top - bottom;
    const yScale = (v) => top + plotH - (Math.max(0, Math.min(MAE_MAX, v)) / MAE_MAX) * plotH;
    const band = plotW / rows.length;
    const svg = element('svg', {
      class: 'bias-chart',
      viewBox: `0 0 ${width} ${height}`,
      role: 'group',
      'aria-label': 'Mean absolute Senate polling miss by election year. Hover or focus a year for the exact figure.',
    });
    for (const tick of [0, MAE_MAX / 2, MAE_MAX]) {
      const y = yScale(tick);
      svg.append(element('line', { class: 'guide', x1: left, x2: left + plotW, y1: y, y2: y }));
      svg.append(element('text', { class: 'tick', x: left - 8, y: y + 3, 'text-anchor': 'end' }, tick.toFixed(0)));
    }
    const hits = new Map();
    rows.forEach((row, i) => {
      const x = left + i * band + band * 0.18;
      const barW = band * 0.64;
      const y = yScale(row.value);
      const bar = element('rect', {
        class: 'bar-mae',
        x, y, width: barW, height: Math.max(1.5, yScale(0) - y),
        opacity: row.source === 'workbook' ? 0.7 : 1,
        'data-year': String(row.year),
      });
      svg.append(bar);
      const hit = element('rect', {
        class: 'bar-hit',
        x: left + i * band,
        y: top,
        width: band,
        height: plotH,
        'data-year': String(row.year),
        tabindex: '0',
        role: 'img',
        'aria-label': `${row.year}: ${row.value.toFixed(2)} points mean absolute miss`,
      });
      svg.append(hit);
      hits.set(hit, row);
      hits.set(bar, row);
      if (i % 2 === 0 || rows.length < 12) {
        svg.append(element('text', {
          class: 'tick',
          x: x + barW / 2,
          y: height - 12,
          'text-anchor': 'middle',
        }, String(row.year)));
      }
    });
    host.replaceChildren(svg);
    bindChartHover(host, tip, hits, (row) => tipNodes([
      ['strong', String(row.year)],
      ['b', `${row.value.toFixed(2)} pts`],
      ['p', `Typical absolute miss of ${row.value.toFixed(2)} points that cycle.`],
    ]));
  }

  async function start() {
    const [data, geometry] = await Promise.all([
      '/data/features/polling-bias.json?v=20261213-bias6',
      '/data/features/polling-bias-map.json?v=20261030-geometry3',
    ].map(async url => {
      const response = await fetch(url);
      if (!response.ok) throw Error('Data unavailable');
      return response.json();
    }));

    const states = new Map(data.states.map(state => [state.abbr, state]));
    const meta = data.meta || {};
    const cycles = Array.isArray(data.cycles) ? data.cycles : [];
    const setText = (id, text) => {
      const node = document.getElementById(id);
      if (node) node.textContent = text;
    };
    setText('bias-meta-states', String(meta.stateCount || states.size));
    setText('bias-meta-races', String(meta.raceCount ?? '—'));
    setText('bias-meta-polls', String(meta.pollCount ?? '—'));
    setText('bias-meta-span', meta.historySpan || 'Historical Senate races');

    const signedHost = document.getElementById('bias-chart-signed');
    const maeHost = document.getElementById('bias-chart-mae');
    if (signedHost) {
      renderSignedChart(signedHost, signedSeries(cycles), doc.getElementById('bias-chart-signed-tip'));
    }
    if (maeHost) {
      renderMaeChart(maeHost, maeSeries(cycles), doc.getElementById('bias-chart-mae-tip'));
    }

    const selectEl = document.getElementById('bias-state');
    selectEl.replaceChildren(...[...states.values()]
      .sort((a, b) => a.state.localeCompare(b.state))
      .map(state => Object.assign(document.createElement('option'), {value: state.abbr, textContent: state.state})));

    const allRows = document.getElementById('bias-all-rows');
    if (allRows) {
      const ranked = [...states.values()].sort((a, b) => Math.abs(b.prior) - Math.abs(a.prior) || a.state.localeCompare(b.state));
      allRows.replaceChildren(...ranked.map(state => {
        const row = document.createElement('tr');
        const name = document.createElement('th');
        name.scope = 'row';
        const link = document.createElement('a');
        link.href = '#state-details';
        link.dataset.state = state.abbr;
        link.textContent = state.state;
        name.append(link);
        row.append(
          name,
          cell(partyNumber(state.prior), partyClass(state.prior)),
          cell(state.confidence),
          cell(String(state.raceCount)),
          cell(String(state.pollCount)),
        );
        return row;
      }));
    }

    function select(abbr, scroll = false) {
      const state = states.get(abbr);
      if (!state) return;
      selectEl.value = abbr;
      setText('bias-state-name', state.state);
      setText('bias-division-name', state.division);
      const values = {
        prior: partyNumber(state.prior),
        confidence: state.confidence,
        raw: state.raceCount ? partyNumber(state.rawBias) : 'No state race evidence',
        division: partyNumber(state.divisionPrior),
        polls: state.pollCount,
        races: state.raceCount,
        weight: Number(state.evidenceWeight).toFixed(4),
        coherence: state.coherenceMultiplier === 1
          ? 'None'
          : `${Math.round((state.coherenceMultiplier - 1) * 100)}% bump`,
      };
      for (const [key, value] of Object.entries(values)) setText('bias-' + key, value);
      for (const [id, value] of [['prior', state.prior], ['raw', state.raceCount ? state.rawBias : null], ['division', state.divisionPrior]]) {
        const node = document.getElementById('bias-' + id);
        if (node) node.className = partyClass(value);
      }
      setText('bias-reading', `${plainBias(state.prior)} in ${state.state}. This is about polling error — not who will win.`);

      const body = document.getElementById('bias-race-rows');
      const calculationRows = document.getElementById('bias-calculation-rows');
      body.replaceChildren();
      calculationRows.replaceChildren();
      const totalWeight = state.races.reduce((sum, race) => sum + race.weight, 0);
      for (const race of state.races) {
        const row = document.createElement('tr');
        const year = document.createElement('th');
        year.scope = 'row';
        year.textContent = race.year;
        row.append(
          year,
          cell(partyNumber(race.bias), partyClass(race.bias) + ' bias-miss'),
          cell(partyNumber(race.pollMargin), partyClass(race.pollMargin)),
          cell(partyNumber(race.actualMargin), partyClass(race.actualMargin)),
          cell(race.polls),
        );
        body.append(row);

        const calculation = document.createElement('tr');
        const calculationYear = document.createElement('th');
        calculationYear.scope = 'row';
        calculationYear.textContent = race.year;
        calculation.append(calculationYear);
        const period = race.window === '21d'
          ? 'Last 21 days'
          : /^\d+d$/.test(String(race.window || ''))
            ? `Up to ${race.window}`
            : (race.method || race.window || 'Historical window');
        calculation.append(
          cell(period),
          cell(race.pollsFinal21Days),
          cell(partyNumber(race.cappedBias), partyClass(race.cappedBias)),
          cell(totalWeight ? Math.round(race.weight / totalWeight * 100) + '%' : 'Not available'),
        );
        calculationRows.append(calculation);
      }

      const empty = document.getElementById('bias-no-races');
      empty.hidden = !!state.races.length;
      empty.textContent = `No usable Democratic-vs-Republican Senate races for this state in the data, so the average leans on the ${state.division} region and confidence stays low.`;

      document.querySelectorAll('.bias-map a[data-state]').forEach(link => {
        const active = link.dataset.state === abbr;
        link.classList.toggle('selected', active);
        if (active) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      });

      document.getElementById('bias-detail-content').hidden = false;
      document.getElementById('bias-detail-loading').hidden = true;
      if (scroll) {
        document.getElementById('state-details').scrollIntoView({
          behavior: root.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
          block: 'start',
        });
        document.getElementById('bias-state-name').focus({preventScroll: true});
      }
    }

    const host = document.getElementById('bias-map-prior');
    const svg = element('svg', {
      viewBox: geometry.viewBox,
      role: 'group',
      'aria-label': 'Average Senate polling miss by state. Hover or focus for a preview; choose a state for history.',
    });
    for (const shape of geometry.states) {
      const state = states.get(shape.abbr);
      if (!state) continue;
      const fill = color(state.prior);
      const link = element('a', {
        href: '#state-details',
        'data-state': state.abbr,
        'aria-label': `${state.state}: ${plainBias(state.prior)}. View history.`,
      });
      link.append(element('path', {d: shape.d, fill}));
      if (shape.leader) {
        link.append(element('line', {
          x1: shape.leader[0], y1: shape.leader[1],
          x2: shape.label[0] - 14, y2: shape.label[1] - 4,
          class: 'bias-leader',
        }));
      }
      link.append(element('text', {
        x: shape.label[0], y: shape.label[1],
        fill: shape.leader ? 'var(--ink)' : labelColor(fill),
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
      }, state.abbr));
      svg.append(link);
    }
    host.replaceChildren(svg);
    host.setAttribute('aria-busy', 'false');

    const map = host;
    const preview = document.getElementById('bias-preview');
    let previewLink = null, previewFrame = 0;
    function hidePreview() {
      preview.hidden = true;
      previewLink?.removeAttribute('aria-describedby');
      previewLink = null;
      root.cancelAnimationFrame(previewFrame);
      previewFrame = 0;
    }
    function showPreview(link, point) {
      const state = states.get(link.dataset.state);
      if (!state) return;
      if (previewLink !== link) {
        previewLink?.removeAttribute('aria-describedby');
        previewLink = link;
        setText('bias-preview-state', state.state);
        const value = document.getElementById('bias-preview-value');
        value.textContent = partyNumber(state.prior);
        value.className = partyClass(state.prior);
        setText('bias-preview-meaning', plainBias(state.prior));
        setText(
          'bias-preview-evidence',
          state.raceCount
            ? `${state.confidence} confidence · ${state.raceCount} past races · ${state.pollCount} polls`
            : 'Low confidence · regional average',
        );
        link.setAttribute('aria-describedby', 'bias-preview');
      }
      preview.hidden = false;
      root.cancelAnimationFrame(previewFrame);
      previewFrame = root.requestAnimationFrame(() => {
        const card = map.closest('.bias-map-shell') || map.closest('.bias-map-block') || map;
        const box = link.getBoundingClientRect();
        const shell = card.getBoundingClientRect();
        const x = point?.clientX ?? box.x + box.width / 2;
        const y = point?.clientY ?? box.y;
        const left = Math.max(10, Math.min(x + 16, root.innerWidth - preview.offsetWidth - 10));
        const header = document.querySelector('.site-header')?.getBoundingClientRect();
        const safeTop = header && header.top <= 0 && header.bottom > 0 ? header.bottom + 8 : 10;
        const top = Math.max(
          Math.min(safeTop, root.innerHeight - preview.offsetHeight - 10),
          Math.min(y - preview.offsetHeight - 14, root.innerHeight - preview.offsetHeight - 10),
        );
        preview.style.left = (left - shell.left) + 'px';
        preview.style.top = (top - shell.top) + 'px';
      });
    }

    map.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      const link = event.target.closest('a[data-state]');
      if (link) showPreview(link, event);
      else hidePreview();
    });
    map.addEventListener('pointerleave', hidePreview);
    map.addEventListener('focusin', event => {
      const link = event.target.closest('a[data-state]');
      if (link) showPreview(link);
    });
    map.addEventListener('focusout', hidePreview);
    root.addEventListener('scroll', () => {
      if (previewLink && document.activeElement === previewLink) {
        const box = previewLink.getBoundingClientRect();
        if (box.bottom > 0 && box.top < root.innerHeight) {
          showPreview(previewLink);
          return;
        }
      }
      hidePreview();
    }, {passive: true, capture: true});
    root.addEventListener('resize', hidePreview, {passive: true});
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') hidePreview();
    });
    document.addEventListener('click', event => {
      const link = event.target.closest('a[data-state]');
      if (!link || !states.has(link.dataset.state)) return;
      event.preventDefault();
      hidePreview();
      select(link.dataset.state, true);
    });
    selectEl.addEventListener('change', event => select(event.target.value));
    const requested = new URLSearchParams(root.location.search).get('state')?.toUpperCase();
    select(states.has(requested) ? requested : 'PA');
  }

  start().catch(() => {
    for (const host of document.querySelectorAll('.bias-map')) {
      host.textContent = 'The map could not load. Open the source spreadsheet for the full numbers.';
      host.setAttribute('aria-busy', 'false');
    }
    for (const host of document.querySelectorAll('.bias-chart-host')) {
      host.textContent = 'Charts could not load.';
    }
    const loading = document.getElementById('bias-detail-loading');
    if (loading) loading.textContent = 'State detail could not load. Please refresh or open the source spreadsheet.';
  });
})(typeof window === 'undefined' ? globalThis : window);
