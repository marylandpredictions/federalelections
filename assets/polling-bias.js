(function (root) {
  const number = (value, digits = 2) => {
    if (!Number.isFinite(value)) return 'Not available';
    const rounded = Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value;
    return `${rounded > 0 ? '+' : ''}${rounded.toFixed(digits)}`;
  };
  function color(value) {
    if (!Number.isFinite(value)) return '#b2b6c0';
    const amount = Math.min(Math.abs(value) / 7, 1);
    const neutral = [231, 233, 240], end = value >= 0 ? [28, 82, 157] : [180, 49, 64];
    return '#' + neutral.map((v, i) => Math.round(v + (end[i] - v) * amount).toString(16).padStart(2, '0')).join('');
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
  const api = {number, color, labelColor, direction, partyNumber, partyClass, plainBias};
  if (typeof module !== 'undefined') module.exports = api;
  if (!root.document) return;

  const document = root.document, svgNS = 'http://www.w3.org/2000/svg';
  const element = (tag, attrs = {}, text) => {
    const node = document.createElementNS(svgNS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const cell = (text, className = '') => {
    const node = document.createElement('td');
    node.textContent = text;
    node.className = className;
    return node;
  };

  async function start() {
    const [data, geometry] = await Promise.all([
      '/data/features/polling-bias.json?v=20261213-1',
      '/data/features/polling-bias-map.json?v=20261030-geometry3',
    ].map(async url => {
      const response = await fetch(url);
      if (!response.ok) throw Error('Data unavailable');
      return response.json();
    }));

    const states = new Map(data.states.map(state => [state.abbr, state]));
    const meta = data.meta || {};
    const setText = (id, text) => {
      const node = document.getElementById(id);
      if (node) node.textContent = text;
    };
    setText('bias-meta-states', String(meta.stateCount || states.size));
    setText('bias-meta-races', String(meta.raceCount ?? '—'));
    setText('bias-meta-polls', String(meta.pollCount ?? '—'));
    setText('bias-meta-span', meta.historySpan || 'Historical Senate races');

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
      empty.textContent = `There aren’t usable Democratic-vs-Republican Senate races for this state in the data, so the estimate leans on the ${state.division} region and confidence stays low.`;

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
      'aria-label': 'Estimated Senate polling miss by state. Hover or focus for a preview; choose a state for history.',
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
            : 'Low confidence · regional estimate',
        );
        link.setAttribute('aria-describedby', 'bias-preview');
      }
      preview.hidden = false;
      root.cancelAnimationFrame(previewFrame);
      previewFrame = root.requestAnimationFrame(() => {
        const card = map.closest('.bias-map-card').getBoundingClientRect();
        const box = link.getBoundingClientRect();
        const x = point?.clientX ?? box.x + box.width / 2;
        const y = point?.clientY ?? box.y;
        const left = Math.max(10, Math.min(x + 16, root.innerWidth - preview.offsetWidth - 10));
        const header = document.querySelector('.site-header')?.getBoundingClientRect();
        const safeTop = header && header.top <= 0 && header.bottom > 0 ? header.bottom + 8 : 10;
        const top = Math.max(
          Math.min(safeTop, root.innerHeight - preview.offsetHeight - 10),
          Math.min(y - preview.offsetHeight - 14, root.innerHeight - preview.offsetHeight - 10),
        );
        preview.style.left = (left - card.left) + 'px';
        preview.style.top = (top - card.top) + 'px';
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
    const loading = document.getElementById('bias-detail-loading');
    if (loading) loading.textContent = 'State detail could not load. Please refresh or open the source spreadsheet.';
  });
})(typeof window === 'undefined' ? globalThis : window);
