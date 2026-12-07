import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parseDelimited} from './csv.mjs';
import {resultRow,historicalParty} from './expand-comparisons.mjs';

export const SENATE_HISTORY_YEARS=[2024,2022,2020];
const SOURCE_FILE='data/baselines/source/1976-2024-senate-state.tab';
const SOURCE_URL='https://doi.org/10.7910/DVN/PEJ5QU';
const MANIFEST='data/result-comparison-baselines.json';

const titleCase=name=>String(name||'').toLowerCase().replace(/(^|[\s\-'.(\/])([a-z])/g,(m,p,c)=>p+c.toUpperCase()).replace(/\bMc([a-z])/g,(m,c)=>'Mc'+c.toUpperCase()).replace(/\b(Ii|Iii|Iv|Jr|Sr)\b/g,s=>s==='Jr'||s==='Sr'?s+'.':s.toUpperCase()).replace(/\.\./g,'.');
const NOT_CANDIDATES=/^(OVER ?VOTES?|UNDER ?VOTES?|BLANK|VOID|SPOILED)$/i;
const SHORT_PARTY={DEMOCRAT:'D',DEMOCRATIC:'D',REPUBLICAN:'R',LIBERTARIAN:'LIB',GREEN:'GRN',INDEPENDENT:'IND'};
const partyLabel=row=>{
  const detailed=String(row.party_detailed||'').toUpperCase(),simple=String(row.party_simplified||'').toUpperCase();
  return SHORT_PARTY[detailed]||SHORT_PARTY[simple]||(/INDEPENDENT|BY PETITION/.test(detailed)?'IND':'OTH');
};
// The source leaves party blank for Alaska's 2022 top-four general; labels follow the state ballot.
const PARTY_OVERRIDES={'2022|AK':{'MURKOWSKI, LISA':'R','TSHIBAKA, KELLY C.':'R','KELLEY, BUZZ A.':'R','CHESBRO, PATRICIA R.':'D'}};
const FIRST_CHOICE=new Set(['2022|AK','2024|ME']);
const displayName=name=>{
  const text=String(name||'').trim();
  const comma=text.match(/^([^,]+),\s*(.+)$/);
  return titleCase(comma?`${comma[2]} ${comma[1]}`:text);
};

export function senateHistoryRows(rows,year){
  const general=rows.filter(r=>Number(r.year)===year&&String(r.stage).toUpperCase()==='GEN'&&String(r.mode).toUpperCase()==='TOTAL');
  const byState=new Map();
  for(const r of general){
    const key=`${r.state_po}|${r.special}`;
    if(!byState.has(key))byState.set(key,[]);
    byState.get(key).push(r);
  }
  const states=[];
  for(const state of [...new Set(general.map(r=>r.state_po))].sort()){
    const special=!byState.has(`${state}|False`);
    const contest=byState.get(`${state}|${special?'True':'False'}`);
    const candidates=new Map();
    for(const r of contest){
      const votes=Math.round(Number(r.candidatevotes));
      if(!Number.isSafeInteger(votes)||votes<0)throw Error(`Invalid ${year} ${state} Senate votes`);
      if(NOT_CANDIDATES.test(String(r.candidate).trim()))continue;
      const writein=String(r.writein).toLowerCase()==='true'||!r.candidate||/^(WRITE-?IN|SCATTER)/i.test(r.candidate);
      const other=!writein&&/^OTHER$/i.test(String(r.candidate).trim());
      const name=writein?'Write-ins':other?'Other':displayName(r.candidate);
      const label=writein?'W':other?'OTH':PARTY_OVERRIDES[`${year}|${state}`]?.[String(r.candidate).trim()]||partyLabel(r);
      const party=writein||other?'O':['LIB','GRN'].includes(label)?label:historicalParty(label);
      if(!candidates.has(name))candidates.set(name,{name,party,partyLabel:label,votes:0});
      candidates.get(name).votes+=votes;
    }
    const list=[...candidates.values()].filter(c=>c.votes>0).sort((a,b)=>b.votes-a.votes);
    if(!list.length)continue;
    const firstChoice=FIRST_CHOICE.has(`${year}|${state}`);
    states.push(resultRow(list,{state,year,baselineRace:`${year} Senate${special?' special':''}${firstChoice?' · First-choice votes':''}`,...(firstChoice?{round:'first-choice'}:{})}));
  }
  return states;
}

export function buildSenateHistory(){
  const rows=parseDelimited(readFileSync(SOURCE_FILE,'utf8'),'\t');
  const manifest=JSON.parse(readFileSync(MANIFEST,'utf8'));
  const coverage={};
  for(const year of SENATE_HISTORY_YEARS){
    const states=senateHistoryRows(rows,year);
    coverage[year]=states.length;
    const file=`data/results/comparisons/senate-${year}-states.json`;
    const bytes=JSON.stringify({source:'MIT Election Data and Science Lab, U.S. Senate statewide returns 1976-2024',sourceUrl:SOURCE_URL,marginBasis:'all-votes',note:'General-election totals. Regular contest preferred when a state held two; runoffs excluded.',states},null,2)+'\n';
    if(!existsSync(file)||readFileSync(file,'utf8')!==bytes)writeFileSync(file,bytes);
    const id=`senate-${year}`;
    let source=manifest.sources.find(s=>s.id===id);
    if(!source){
      source={id};
      const after=manifest.sources.findIndex(s=>s.id===`pres-${year}`);
      const before=manifest.sources.findIndex(s=>s.id==='house-2024');
      manifest.sources.splice(after>=0?after+1:before>=0?before:manifest.sources.length,0,source);
    }
    Object.assign(source,{label:`${year} Senate result`,description:`Statewide ${year} U.S. Senate general-election result. State level only.`,appliesTo:['senate','governor'],countyCompatible:false,status:'available',stateFile:file,marginBasis:'all-votes',sourceUrls:[SOURCE_URL]});
  }
  const dated=s=>/^(pres|senate)-\d{4}$/.test(s.id);
  const slots=manifest.sources.map((s,i)=>dated(s)?i:-1).filter(i=>i>=0);
  const ordered=slots.map(i=>manifest.sources[i]).sort((a,b)=>b.id.slice(-4)-a.id.slice(-4)||(a.id.startsWith('pres')?-1:1));
  slots.forEach((slot,i)=>{manifest.sources[slot]=ordered[i];});
  const bytes=JSON.stringify(manifest,null,2)+'\n';
  if(readFileSync(MANIFEST,'utf8')!==bytes)writeFileSync(MANIFEST,bytes);
  return coverage;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(buildSenateHistory());
