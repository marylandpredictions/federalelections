(function (root) {
  const finite = (value) =>
    value !== null &&
    value !== undefined &&
    value !== "" &&
    Number.isFinite(Number(value))
      ? Number(value)
      : NaN;
  function watchMetadata(data, catalogue = []) {
    const validIds = new Set(catalogue.map((r) => r.id));
    return new Map(
      Object.entries(data?.races || {})
        .filter(
          ([id, row]) =>
            (!validIds.size || validIds.has(id)) &&
            row &&
            (row.tossup === true || row.watch === true),
        )
        .map(([id, row]) => [
          id,
          { tossup: row.tossup === true, watch: row.watch === true },
        ]),
    );
  }
  const watchLabel = (row) =>
    row?.tossup ? "Toss-up" : row?.watch ? "To watch" : "";
  function margin(row) {
    if (!row) return NaN;
    const d = finite(row.demVotes),
      r = finite(row.repVotes),
      total = finite(row.totalVotes);
    return total > 0 && d >= 0 && r >= 0 && d + r <= total
      ? ((d - r) / total) * 100
      : NaN;
  }
  function districtId(race) {
    const d = String(race?.district ?? "").toUpperCase();
    return `${race?.state}-${["AL", "0"].includes(d) ? "AL" : String(Number(d)).padStart(2, "0")}`;
  }
  function historyOffice(race) {
    // Presidential baselines are keyed to governor/senate/house; mayor and
    // president detail reuse those state returns for past-election context.
    if (race?.type === "mayor" || race?.type === "president") return "governor";
    return race?.type;
  }
  function baselineMargin(race, source, datasets = {}) {
    if (
      !race ||
      !source ||
      source.id === "live" ||
      source.status !== "available" ||
      !source.appliesTo?.includes(historyOffice(race))
    )
      return NaN;
    if (race.type === "house") {
      const dataset = datasets.district;
      const row = dataset?.districts?.find((r) => r.id === districtId(race));
      // Never substitute a statewide margin, even when a district row is absent.
      if (
        !row ||
        !row.geographyVerified ||
        !race.geometryId ||
        row.geometryId !== race.geometryId ||
        dataset.marginBasis !== "all-votes"
      )
        return NaN;
      return margin(row);
    }
    const dataset = datasets.state;
    if (dataset?.marginBasis !== "all-votes") return NaN;
    const row = dataset.states?.find(
      (r) => r.state === race.state && r.valid !== false,
    );
    return margin(row);
  }
  function historicalSnapshot(race, source, datasets = new Map(), countyFips = null) {
    if (!race || !source || source.status !== 'available' || !source.appliesTo?.includes(historyOffice(race))) return null;
    let row, value;
    // Ward/council/tract ids are not county FIPS — fall back to statewide.
    const fips = countyFips && /^\d{5}(\d{5})?$/.test(String(countyFips)) ? countyFips : null;
    if (fips) {
      const data = datasets.get(`${source.id}:county`);
      if ((race.type === 'house' && source.countyReferenceCompatible!==true) || source.countyCompatible !== true || data?.marginBasis !== 'all-votes') return null;
      const matches = (data.counties || data.rows || []).filter(r => String(r.fips || r.countyFips || '') === String(fips) && r.valid !== false);
      if (matches.length !== 1) return null;
      row = matches[0]; value = margin(row);
    } else {
      value = baselineMargin(race, source, {state:datasets.get(`${source.id}:state`),district:datasets.get(`${source.id}:district`)});
      row = race.type === 'house' ? datasets.get(`${source.id}:district`)?.districts?.find(r=>r.id===districtId(race)) : datasets.get(`${source.id}:state`)?.states?.find(r=>r.state===race.state&&r.valid!==false);
    }
    if (!Number.isFinite(value) || !row) return null;
    const total = Number(row.totalVotes), other = total - Number(row.demVotes) - Number(row.repVotes);
    const candidates=Array.isArray(row.candidates)&&row.candidates.length?row.candidates:[
      {name:source.candidateLabels?.D||'Democratic',party:'D',votes:Number(row.demVotes)},
      {name:source.candidateLabels?.R||'Republican',party:'R',votes:Number(row.repVotes)},
      ...(other > 0 ? [{name:'Other votes',party:'O',votes:other}] : []),
    ];
    if(candidates.some(c=>!c.name||!Number.isSafeInteger(c.votes)||c.votes<0)||candidates.reduce((n,c)=>n+c.votes,0)>total)return null;
    return {margin:value,total,name:row.county||row.name,year:row.year,label:row.baselineRace,round:row.round,scope:race.type==='house'&&countyFips?'whole-county-reference':countyFips?'county':'race',candidates};
  }
  function orderCandidates(candidates, options) {
    return (root.FEACandidateOrder?.orderCandidates || ((rows) => [...(rows || [])].sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0))))(candidates, options);
  }
  function candidateOrder() {
    if(root.FEACandidateOrder)return root.FEACandidateOrder;
    try{return typeof require==='function'?require('./candidate-order.js'):null;}catch{return null;}
  }
  function partyTagHtml(candidate) {
    const order=candidateOrder();
    if(!order)return '';
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const tag=order.partyTag(candidate);
    if(!tag)return '';
    const color=order.partyColor(candidate);
    if(!color)return `<span class="candidate-party-tag" data-party-tag="${tag}">${tag}</span>`;
    return `<span class="candidate-party-tag" data-party-tag="${esc(tag)}" title="${esc(order.partyName(candidate))}" style="--party-tag-color:${color}">${esc(tag)}</span>`;
  }
  function candidateLead(candidates,total) {
    if(!(total>0)||!Array.isArray(candidates)||!candidates.length||candidates.some(c=>!Number.isFinite(c.votes)||c.votes<0))return null;
    const rows=orderCandidates(candidates,{live:true});
    if(rows.reduce((n,c)=>n+c.votes,0)>total)return null;
    return {name:rows[0].name,party:rows[0].partyCode||rows[0].party||'O',margin:(rows[0].votes-(rows[1]?.votes||0))/total*100};
  }
  function historicalTooltip(snapshot, options = {}) {
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const head=`<div class="election-map-tooltip-title">${esc(options.name||snapshot?.name||'Historical result')}</div><div class="election-map-tooltip-muted">${esc(options.label||'Historical election')}</div>`;
    if(!snapshot)return head+'<div class="election-map-tooltip-foot"><span>No verified comparable result</span></div>';
    const sorted=orderCandidates(snapshot.candidates,{live:true}),rows=sorted.slice(0,3);
    if(sorted.length>3)rows.push({name:'Other candidates',party:'O',votes:sorted.slice(3).reduce((n,c)=>n+c.votes,0)});
    const body=rows.map(c=>{
      const color=options.color?.(c);
      const swatch=/^#[0-9a-f]{6}$/i.test(color||'')?`<span class="tooltip-party-bar" style="background:${color}"></span>`:'';
      return `<tr><td>${swatch}${esc(c.name)} ${c.name==='Other candidates'?'':partyTagHtml(c)}</td><td>${c.votes.toLocaleString('en-US')}</td><td>${(c.votes/snapshot.total*100).toFixed(1)}%</td></tr>`;
    }).join('');
    const lead=candidateLead(snapshot.candidates,snapshot.total),margin=lead?(lead.margin===0?'Even':`${lead.party} +${lead.margin.toFixed(1)}`):'—';
    const context=snapshot.round==='first-choice'?'First-choice historical returns':snapshot.round==='final-ranked-choice'?'Final ranked-choice returns':'Published historical returns';
    return head+`<table class="election-map-tooltip-table"><thead><tr><th>Candidate</th><th>Votes</th><th>Pct</th></tr></thead><tbody>${body}</tbody></table><div class="election-map-tooltip-foot"><span>Lead ${esc(margin)}</span><span>${snapshot.total.toLocaleString('en-US')} votes</span></div><div class="election-map-tooltip-muted">${context}</div>`;
  }
  // Shared by the live board and scenario explorer: same historical cards,
  // typography and theme treatment, without manufacturing a current result.
  function comparisonPlaceholders(count){
    return Array.from({length:Math.max(0,count||0)},()=>'<div class="comparison-candidate is-placeholder" aria-hidden="true"></div>').join('');
  }
  function historicalUnavailableReason(race, source, datasets = new Map(), countyFips = null, geography = null) {
    if (historicalSnapshot(race, source, datasets, countyFips)) return "";
    if (countyFips) return "No verified historical result for this reporting unit.";
    if (race?.type !== "house" || !source) return "No verified result for these boundaries.";
    const id = districtId(race);
    const row = datasets.get(`${source.id}:district`)?.districts?.find((r) => r.id === id);
    if (row?.unavailableReason) return String(row.unavailableReason);
    const geo = geography?.districts?.[id];
    if (geo && geo.historicalComparable === false) {
      const year = String(source.id).match(/20\d{2}/)?.[0] || "that";
      if (String(source.id).startsWith("house-"))
        return `${id} was redrawn for 2026. The ${year} House election used different district lines, so those returns are not shown here.`;
      if (String(source.id).startsWith("pres-"))
        return `${id}’s current 2026 lines did not exist for the ${year} presidential election. No verified presidential tabulation is available for these boundaries.`;
    }
    return "No verified result for these boundaries.";
  }
  function comparisonColumn(heading,subtitle,snapshot,theme,rows=0,unavailableNote=""){
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const lead=snapshot?candidateLead(snapshot.candidates,snapshot.total):null;
    const ordered=snapshot?orderCandidates(snapshot.candidates):[];
    const missing = unavailableNote || "No verified result for these boundaries.";
    return `<section class="comparison-column" aria-label="${esc(heading+' '+subtitle)}"><header><strong class="comparison-year">${esc(heading)}</strong><span>${esc(subtitle)}</span>${snapshot?.total?`<small class="comparison-reporting">${snapshot.total.toLocaleString()} votes</small>`:''}</header><div class="comparison-candidates">${snapshot?ordered.map(c=>{
      const color=theme.candidateColor(c,ordered),ink=theme.foreground(color),party=root.FEACandidateOrder?.partyTag?.(c)||c.partyCode||c.party||'O';
      return `<div class="comparison-candidate ${snapshot.total&&c.votes===Math.max(...ordered.map(r=>r.votes))?'is-history-leader':''}" style="--candidate-color:${color};--candidate-ink:${ink}"><small>${esc(party)}</small><strong title="${esc(c.name)}">${esc(c.name)}</strong><b>${snapshot.total?(c.votes/snapshot.total*100).toFixed(1)+'<em>%</em>':'—'}</b><span>${snapshot.total?Number(c.votes).toLocaleString()+' votes':'—'}</span></div>`;
    }).join('')+comparisonPlaceholders(rows-ordered.length):`<div class="comparison-unavailable"${rows>0?` style="--comparison-span:${rows}"`:''}><strong>—</strong><span>${esc(missing)}</span></div>`}</div><footer><span>Lead margin</span><strong>${lead?lead.margin===0?'Even':esc(root.FEACandidateOrder?.partyTag?.({partyCode:lead.party})||lead.party)+' +'+lead.margin.toFixed(1):'—'}</strong></footer></section>`;
  }
  function demographicProfile(row,{district=false,county=false,house=false,simulated=false}={}){
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const fmt=value=>Number(value).toLocaleString('en-US');
    const congress=Number(row.congress);
    const currentRedrawn=district&&row.boundaryStatus==='current-comparable'&&congress===120;
    const historical=district&&row.boundaryStatus==='historical-boundaries';
    const source=simulated
      ? 'Simulated demographic fixture · Not Census data'
      : district
        ? (row.source
            ? `${row.source}${Number.isFinite(congress)?` · ${congress}th Congress`:''}`
            : '2024 ACS 1-year estimates · U.S. Census Bureau · 119th Congress')
        : '2024 ACS 5-year estimates · U.S. Census Bureau';
    const warning=historical
      ? '<p class="demographic-boundary-warning">Earlier district boundaries · This profile describes the 119th Congress, not the redrawn 2026 district.</p>'
      : currentRedrawn
        ? '<p class="demographic-boundary-warning">Redrawn 2026 boundaries · Population and race shares use 2020 Census counts on the current map. ACS income, age, and education estimates are not yet published for these lines.</p>'
        : '';
    const description=row.description?`<p class="demographic-description">${esc(row.description)}</p>`:'';
    return `<h3>${esc(row.name)}</h3>${warning}${description}<p class="demographic-source">${esc(source)}</p><dl class="race-facts"><div><dt>Population</dt><dd data-number="Population">${fmt(row.population)}</dd></div>${row.income!==null&&row.income!==undefined?`<div><dt>Median household income</dt><dd data-number="Median household income">$${fmt(row.income)}</dd></div>`:''}</dl><div class="demographic-bars">${[['White, non-Hispanic',row.whiteNH],['Black alone',row.black],['Hispanic / Latino',row.hispanic],['Asian alone',row.asian],['Age 65+',row.age65],['Bachelor’s degree+',row.bachelors]].filter(([,v])=>Number.isFinite(v)).map(([label,value])=>`<div><span>${label}</span><strong>${value.toFixed(1)}%</strong><i style="--bar:${Math.min(100,value)}%"></i></div>`).join('')}</div><p class="desk-hint">Race and ethnicity overlap. Education covers adults 25+. Estimates describe residents, not party registration or voters.${county&&house?' Whole-county estimates; not a district-portion tabulation.':district?(currentRedrawn?' Direct district counts on verified 2026 geometry; county medians were not averaged.':' Direct district estimates; county medians were not averaged.'):''}</p>`;
  }
  function pastMargins(race, sources = [], datasets = new Map(), countyFips = null) {
    return sources.filter(s => s.id !== 'live' && s.appliesTo?.includes(race?.type)).map(source => {
      let value = NaN;
      if (countyFips) {
        // Never substitute statewide or district returns for a local reporting unit.
        const data = datasets.get(`${source.id}:county`);
        if (race.type !== 'house' && source.status === 'available' && source.countyCompatible === true && data?.marginBasis === 'all-votes') {
          const rows = data.counties || data.rows || [];
          const matches = rows.filter(r => String(r.fips || r.countyFips || '') === String(countyFips) && r.valid !== false);
          if (matches.length === 1) value = margin(matches[0]);
        }
      } else value = baselineMargin(race, source, {
        state: datasets.get(`${source.id}:state`), district: datasets.get(`${source.id}:district`),
      });
      return { id: source.id, label: source.label.replace(/shift$/i, 'margin'), margin: Number.isFinite(value) ? value : null };
    });
  }
  function shift(current, baseline) {
    const a = finite(current),
      b = finite(baseline);
    return Number.isFinite(a) && Number.isFinite(b) ? a - b : NaN;
  }
  /**
   * NYT-style shift arrows (hedgehog map):
   * Dem ↖ up-left / blue, Rep ↗ up-right / red; length = |shift| pp.
   * Drawn as filled arrow polygons over a neutral county plate.
   */
  function drawSwingArrows(layer, arrows, options = {}) {
    if (!layer || typeof d3 === 'undefined') return;
    const minAbs = options.minAbs ?? 0.25;
    // Modest bump over the original hedgehog arrows for readability.
    const scale = options.scale ?? 2.2;
    const maxLen = (options.maxLen ?? 18) * scale;
    const colorD = options.colorD || '#3d7dd6';
    const colorR = options.colorR || '#d94a55';
    const rows = (arrows || []).filter((a) => Number.isFinite(a?.shift) && Math.abs(a.shift) >= minAbs && Number.isFinite(a.x) && Number.isFinite(a.y));
    const root = layer.selectAll ? layer : d3.select(layer);
    root.selectAll('.fea-swing-layer').remove();
    const g = root.append('g').attr('class', 'fea-swing-layer').attr('aria-hidden', 'true');

    const arrowPath = (d) => {
      const abs = Math.abs(d.shift);
      const len = Math.min(maxLen, (4.5 + abs * 0.95) * scale);
      // Dem ↖ (−135°), Rep ↗ (−45°) — up and left/right, not flat.
      const angle = (d.shift > 0 ? -135 : -45) * Math.PI / 180;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const px = -uy;
      const py = ux;
      const half = Math.max(0.85 * scale, Math.min(2.0 * scale, (0.65 + abs * 0.05) * scale));
      const headLen = Math.max(3.2 * scale, Math.min(6.5 * scale, len * 0.38));
      const headHalf = half * 2.35;
      const tipX = d.x + ux * (len * 0.55);
      const tipY = d.y + uy * (len * 0.55);
      const baseX = d.x - ux * (len * 0.45);
      const baseY = d.y - uy * (len * 0.45);
      const neckX = tipX - ux * headLen;
      const neckY = tipY - uy * headLen;
      const pt = (x, y, offset) => `${x + px * offset},${y + py * offset}`;
      return [
        `M${pt(baseX, baseY, -half)}`,
        `L${pt(neckX, neckY, -half)}`,
        `L${pt(neckX, neckY, -headHalf)}`,
        `L${tipX},${tipY}`,
        `L${pt(neckX, neckY, headHalf)}`,
        `L${pt(neckX, neckY, half)}`,
        `L${pt(baseX, baseY, half)}`,
        'Z'
      ].join(' ');
    };

    g.selectAll('path.fea-swing-arrow').data(rows).join('path')
      .attr('class', (d) => `fea-swing-arrow atlas-swing-arrow ${d.shift > 0 ? 'is-dem' : 'is-rep'}`)
      .attr('data-party', (d) => (d.shift > 0 ? 'D' : 'R'))
      .attr('fill', (d) => (d.shift > 0 ? colorD : colorR))
      .attr('fill-opacity', 0.9)
      .attr('stroke', 'none')
      .attr('pointer-events', 'none')
      .attr('d', arrowPath);
  }
  function stateLabel(state) {
    return (
      {
        UNCALLED: "Not called",
        NBC_PENDING: "Waiting to publish",
        NBC_AUTO_ACCEPTED: "Published from NBC",
        MANUAL_FEA_CALL: "FEA call",
        NBC_HELD: "Held for review",
        NBC_IGNORED: "NBC call ignored",
        MANUAL_OVERRIDE: "FEA override",
      }[state] || "Not called"
    );
  }
  function feedLabel(health = {}) {
    return health.status === "CONNECTED" && !health.stale
      ? "Connected"
      : health.status === "UNAVAILABLE"
        ? "Not connected yet"
        : "Results may be delayed";
  }
  function raceLabel(race = {}) {
    const state = race.stateName || race.state || "";
    if (race.type === "house")
      return `${state} ${["AL", "0"].includes(String(race.district)) ? "At-large" : `District ${Number(race.district)}`}`;
    return `${state} ${race.type === "senate" ? "Senate" : "Governor"}`;
  }
  function callPresentation(state = {}) {
    const manual =
      state.manualOverride || state.calls?.[0]?.source === "fea-manual";
    return {
      candidate: manual
        ? state.calls?.[0]?.candidate || "Not called"
        : state.providerCall?.candidate || state.calls?.[0]?.candidate || "",
      label: manual ? "FEA call" : "NBC call",
      nbcCandidate: manual ? state.providerCall?.candidate : null,
    };
  }
  const api = {
    finite,
    watchMetadata,
    watchLabel,
    margin,
    districtId,
    baselineMargin,
    pastMargins,
    historicalSnapshot,
    historicalUnavailableReason,
    comparisonColumn,
    demographicProfile,
    orderCandidates,
    partyTagHtml,
    candidateLead,
    historicalTooltip,
    shift,
    drawSwingArrows,
    comparisonPlaceholders,
    stateLabel,
    feedLabel,
    raceLabel,
    callPresentation,
  };
  root.FEAResultsUI = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
