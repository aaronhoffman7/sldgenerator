// Financial Model tab: reads the design, load and rate, runs fin-engine.js, and draws the results.
// Hourly solar, load, battery and export limit all come from the diagram and Load Analysis.
// Prices and rules: data/prices.js (refreshed by script), data/incentives.js (kept by hand), data/rates.js (OpenEI).

const FIN_ST_NAME={VA:'Virginia',DC:'DC',MD:'Maryland',MA:'Massachusetts',PA:'Pennsylvania',NJ:'New Jersey',DE:'Delaware',WV:'West Virginia',NC:'North Carolina'};
const FIN_SRC={gats:'https://gats.pjm-eis.com/GATS2/PublicReports/SolarWeightedAveragePrice',tax:'https://taxfoundation.org/data/all/state/state-corporate-income-tax-rates-brackets/',
  eia:'https://www.eia.gov/electricity/data.php',atb:'https://atb.nrel.gov/',cpi:'https://www.bls.gov/cpi/',lbl:'https://emp.lbl.gov/tracking-the-sun'};
let _finRate=null;       // chosen schedule, 'va-gs2' or 'own' (kept in the project so results stay the same when the database changes)
let _finOv={};           // figures typed over in "Every figure used": {path: value}
let _finScen=finScenNew(); // PPA offers and which scenario is on screen
let _finList=[], _finListKey='', _finListSeq=0, _finT=null, _finCharts={}, _finView=0, _finRes=null, _finMemo={key:'',E:null};
const _finLive={};       // utility → schedules fetched this session
const _fmt$=(v,d=0)=>(v<0&&+v.toFixed(d)!==0?'−$':'$')+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const _fmtN=(v,d=0)=>v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const _fmtP=v=>v==null?'—':(v*100).toFixed(1).replace('-','−')+'%';
const _fmtC=v=>(v*100).toFixed(2).replace('-','−')+'¢';
const _finDate=s=>s?new Date(s+'T12:00:00').toLocaleDateString('en-US',{month:'short',year:'numeric'}):'';
const _finToday=()=>new Date().toISOString().slice(0,10);
const _finEnded=r=>!!r.end&&r.end<_finToday();
const _finHome=r=>/^Res/.test(r.sector);
const _finName=r=>r.name+(r.service==='Delivery'?' (delivery only)':r.service==='Delivery with Standard Offer'?' (with utility supply)':'');
const _finLink=(u,t)=>/^https?:/.test(u||'')?`<a href="${escAttr(u)}" target="_blank" rel="noopener" style="color:var(--accent)">${t} ↗</a>`:t;
const finActive=()=>$('tab-finance').classList.contains('active');
const finUtil=()=>siteUtil().code;
const finKwDc=()=>parseFloat(gv('an-pvKw'))||0;
const finAcKw=()=>finKwDc()/(parseFloat(gv('an-dcAc'))||1.2);
const finIsHome=()=>gv('fin-sector')==='res';
const finSvcYear=()=>+(gv('fin-service')||'').slice(0,4)||new Date().getFullYear()+1;
const _finCap=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const FIN_ALWAYS='0'.repeat(288);
const FIN_BLANK={en:[[{rate:0}]],enWk:FIN_ALWAYS,enWe:FIN_ALWAYS}; // stand-in for reading inputs and monthly peaks while no rate is chosen

// ── Figures in use: saved data plus this project's own values ────────────────
const _finSet=(o,path,v)=>{ const k=path.split('.'), last=k.pop(); for(const p of k){ if(o==null) return; o=o[p]; } if(o!=null&&last in o) o[last]=v; };
function finX(){
  const X=structuredClone(FIN_INC), P=FIN_PRICES, st=siteState(), who=finIsHome()?'res':'biz', yr=finSvcYear(), step=t=>t?_finStep(t,yr):null;
  for(const p of Object.values(X.srec)){ const g=P.srec&&P.srec[p.gats]; p.price=g?+(g.price*(p.times||1)).toFixed(2):0; p.asOf=g?g.to:''; p.baseYear=g?+g.to.slice(-4):yr; }
  X.st=st; X.stTax=P.tax&&P.tax.st[st]!=null?P.tax.st[st]:null;
  const up=P.cpi&&P.bench&&P.cpi.year[P.bench.dollars]?P.cpi.latest/P.cpi.year[P.bench.dollars]:1; // benchmark dollars → today's
  X.om=P.bench?+(step(P.bench.om[who])*up).toFixed(2):0; X.capex=P.bench?step(P.bench.capex[who])*up/1000:null;
  X.omRise=P.cpi?P.cpi.rise:0;
  const l=st&&P.states&&P.states[who][st], ok=l?l.map((v,i)=>[P.states.years[i],v]).filter(q=>q[1]):[], a=ok[0], b=ok[ok.length-1];
  X.hist=ok.length>1?{from:a[0],to:b[0],rise:+((Math.pow(b[1]/a[1],1/(b[0]-a[0]))-1)*100).toFixed(2)}:null; X.esc=X.hist?X.hist.rise:0;
  const row=P.utils&&P.utils.rows[siteUtil().id]; X.avg=row&&row.st[st]?row.st[st][finIsHome()?1:0]:null;
  for(const [k,v] of Object.entries(_finOv)) if(!k.startsWith('rate:')) _finSet(X,k,v);
  return X;
}
const GS2={id:'va-gs2',util:'Dominion Energy Virginia',name:'GS-2 Intermediate General Service',sector:'Commercial',service:'Bundled',
  start:FIN_INC.gs2.start,end:'',kwMin:30,kwMax:500,gs2:true,src:FIN_INC.gs2.src};
// A schedule with this project's own prices put in
function finRateWith(R){
  const pre='rate:'+R.id+'.', mine=Object.entries(_finOv).filter(([k])=>k.startsWith(pre)); if(R.gs2) R={...R,G:finX().gs2};
  if(!mine.length) return R;
  const c=structuredClone(R); mine.forEach(([k,v])=>_finSet(c,k.slice(pre.length),v)); return c;
}
function finCurrent(){
  if(_finRate==='own') return {id:'own',util:'',name:'My own prices',sector:'',service:'Bundled',start:'',end:'',fixed:anNum('fin-ownFixed',0),fixedUnit:'$/month',
    flat:[[{rate:anNum('fin-ownKw',0)}]],flatM:'0'.repeat(12),en:[[{rate:anNum('fin-ownKwh',0)/100}]],enWk:FIN_ALWAYS,enWe:FIN_ALWAYS};
  const R=_finRate==='va-gs2'?GS2:_finRate; return R?finRateWith(R):null;
}
function finOverride(el){
  for(const k of [el.dataset.fig,el.dataset.also]) if(k){ if(el.value==='') delete _finOv[k]; else _finOv[k]=el.type==='date'?el.value:parseFloat(el.value); }
  finChanged(0); saveState();
}

function finItcUse(v){ $('finItc').value=v; finChanged(0); saveState(); }
const finItcRate=()=>_finCap(anNum('finItc',0),0,100);
function finCostUse(v){ $('finCostW').value=v; finChanged(0); saveState(); }
// ¢ per kWh that saving energy is worth, for Load Analysis: typed there, or the energy part of the bill on the chosen rate
function finEnergyRate(){
  const typed=parseFloat(gv('an-rate')), note=(v,t)=>{ $('an-rate').placeholder=v.toFixed(1); $('an-rate-note').textContent=t; return v; };
  const R=finCurrent(), P=R?anProfiles():null, X=finX(); let auto=null;
  if(P&&P.load){ const b=finBill(R,P.load,{export:'none',credit:0,adder:anNum('fin-adder',0)/100,contractKw:0}); let c=0; for(const m of b.months) for(const l of m.lines) if(l.unit==='kWh') c+=l.amt; auto=note(c/anSum(P.load)*100,`Automatic: the energy charges on ${R.name}`); }
  else auto=X.avg?note(X.avg,`Automatic: the average ${finIsHome()?'residential':'business'} price at ${siteUtil().name}, until a rate is chosen`):note(15,'Automatic once a utility is known. 15¢ until then');
  if(typed>=0) $('an-rate-note').textContent='Typed in. Clear it to use the chosen utility rate';
  return typed>=0?typed:auto;
}

function finSync(){ // the Financial section of the main inputs
  const kw=finKwDc(), w=parseFloat(gv('finCostW')), X=finX(), stName=FIN_ST_NAME[X.st]||X.st, home=finIsHome(), show=(id,on)=>{ $(id).style.display=on?'':'none'; };
  $('fin-cost-total').textContent=w>0&&kw>0?`${_fmt$(w*kw*1000)} for ${_fmtN(kw,1)} kW DC`:'';
  const c=finItcRate(), o=gv('fin-owner');
  $('fin-itc-total').textContent=!c?'':o==='off'?'Not counted: taxes and credits are left out':o==='home'?'Counts only for a PPA developer':w>0&&kw>0?`${_fmt$(w*kw*10*c)} credit`:'';
  const rule=finItcRule(), use=rule&&+rule.pct.toFixed(2);
  $('fin-itc-hint').innerHTML=!rule?'Enter the project dates on the Financial Model tab to see what the rules allow.':`The rules allow ${use}% for these dates and choices. ${Math.abs(use-c)<0.01?'':`<a href="#" onclick="finItcUse(${use});return false" style="color:var(--accent)">Use ${use}%</a>`}`;
  show('fin-battCost-row',gc('hasBatt'));
  // Build-cost guides: Berkeley Lab's record of real projects, and NREL's benchmark
  const L=FIN_PRICES.cost, rows=L&&L.st[X.st]||{}, r=home?rows.res:kw<=100?rows.a:kw<=1000?rows.b:rows.c, link=v=>`<a href="#" onclick="finCostUse(${v.toFixed(2)});return false" style="color:var(--accent)">Use $${v.toFixed(2)}</a>`;
  $('fin-cost-ref').innerHTML=[r&&`${esc(stName)} ${home?'homes':'business projects this size'}: $${r[0].toFixed(2)}–${r[2].toFixed(2)}/W, middle $${r[1].toFixed(2)} (${_fmtN(r[3])} built ${L.from}–${L.to}, ${_finLink(FIN_SRC.lbl,'Berkeley Lab')}). ${link(r[1])}`,
    X.capex&&`National benchmark for ${finSvcYear()}: $${X.capex.toFixed(2)}/W (${_finLink(FIN_SRC.atb,'NREL')}). ${link(X.capex)}`].filter(Boolean).join('<br>');
}
function finChanged(ms=350){ // called on every input change and after a project loads
  finSync();
  if(!finActive()) return;
  clearTimeout(_finT); _finT=setTimeout(renderFinance,ms);
}

// ── Rate list ────────────────────────────────────────────────────────────────
function finUtilNames(){ // every utility OpenEI and EIA know, for the "Another utility" box
  _loadScript('data/rates.js').catch(()=>{}).then(()=>{
    if($('fin-util-names').options.length) return;
    const all=new Set([...siteUtils().map(u=>u.name),...(typeof FIN_RATES!=='undefined'?FIN_RATES.utilities:[])]);
    $('fin-util-names').innerHTML=[...all].map(u=>`<option value="${escAttr(u)}">`).join('');
  });
}
// Saved copy for the listed utilities; live lookup for any other
async function finLoadList(){
  const U=siteUtil(), util=U.code, other=U.id||U.name, key=util==='other'?'other:'+other:util, st=$('fin-list-status');
  if(key===_finListKey) return;
  const seq=++_finListSeq;
  const done=(list,msg)=>{ if(seq!==_finListSeq) return; _finList=list; _finListKey=msg?'':key; st.textContent=msg||''; finFillRates(); };
  if(!util) return done([],'Enter the site address, or pick the utility in the main inputs.');
  if(util!=='other'){
    st.textContent='Loading rates…';
    try{ await _loadScript('data/rates.js'); }catch(e){ return done(util==='dom'?[GS2]:[],'The saved rate list could not load.'); }
    let list=FIN_RATES.rates[util]||[];
    // OpenEI stores GS-2 as two unrelated schedules, without the monthly switch between them
    if(util==='dom') list=[GS2,...list.filter(r=>!/^GS-2 (Non-)?Demand$/.test(r.name))];
    return done(list,'');
  }
  if(!other) return done([],'Type the utility name in the main inputs.');
  if(_finLive[other]) return done(_finLive[other],'');
  st.textContent='Loading rates…';
  try{
    const resp=await fetch('/api/rates?'+new URLSearchParams(U.id?{eia:U.id}:{utility:U.name}));
    let data=null; try{ data=await resp.json(); }catch(_){}
    if(!resp.ok||!data||!data.rates) throw new Error((data&&data.error)||'Live rate lookup only works on the deployed site');
    if(data.rates.length){ _finLive[other]=data.rates; idbPut('rates_'+other,data.rates).catch(()=>{}); } // kept for working offline
    done(data.rates,data.rates.length?'':'OpenEI has no current rates for this utility. Pick "My own prices" instead.');
  }catch(e){
    const kept=await idbGet('rates_'+other).catch(()=>null);
    if(kept) return done(_finLive[other]=kept,'');
    done([],(e instanceof TypeError?'Looking up another utility needs an internet connection the first time':e.message)+'.');
  }
}
function finFillRates(){
  const home=finIsHome(), sel=$('fin-rate'), own=_finRate==='own', cur=own?null:_finRate==='va-gs2'?GS2:_finRate;
  const list=_finList.filter(r=>_finHome(r)===home), has=cur&&list.some(r=>r.id===cur.id);
  const opt=r=>`<option value="${escAttr(r.id)}">${esc(_finName(r))}${_finEnded(r)?' — ended '+_finDate(r.end):''}</option>`;
  sel.innerHTML='<option value="">Choose a rate…</option><option value="own">My own prices</option>'+(cur&&!has?opt(cur):'')+list.map(opt).join('');
  sel.value=own?'own':cur?cur.id:'';
}
// The utility changed: start from its usual rate and solar credit program
function finUtilReset(){
  if(_finRate!=='own') _finRate=finUtil()==='dom'?'va-gs2':null;
  _finListKey=''; _finList=[]; if(finUtil()==='dom'&&_finRate==='va-gs2') $('fin-sector').value='biz';
  if(!['own','none'].includes(gv('fin-srec'))){ $('fin-srec').value='auto'; $('fin-srecPrice').value=''; $('fin-srecList').value=''; } // a typed price belonged to the old program
  finFillRates(); finChanged(0);
}
function finSetRate(id){
  if(id==='va-gs2'||id==='own') _finRate=id;
  else _finRate=_finList.find(r=>r.id===id)||(_finRate&&_finRate.id===id?_finRate:null);
  finFillRates(); finChanged(0); saveState();
}
// A project was opened or reset; saved = the project's stored state, if any
function finRestore(saved){
  if(saved) document.querySelectorAll('[id^="fin"]').forEach(el=>{ // projects from before an input existed: its default, not the last project's value
    if(!/^(INPUT|SELECT)$/.test(el.tagName)||saved[el.id]!==undefined) return;
    if(el.type==='checkbox') el.checked=el.defaultChecked;
    else if(el.tagName==='SELECT') el.selectedIndex=Math.max(0,[...el.options].findIndex(o=>o.defaultSelected)); else el.value=el.id==='fin-ownKwh'?saved['an-rate']||el.defaultValue:el.defaultValue;
  });
  siteRestore(saved);
  // An older project's rate is kept only if it belongs to the utility the project now has
  const mine=saved&&saved.__finRate!==undefined&&(saved.__site!==undefined||saved['fin-utility']===finUtil());
  _finRate=saved&&saved['fin-utility']==='own'?'own':mine?saved.__finRate:finUtil()==='dom'?'va-gs2':null;
  _finOv=saved&&saved.__finOv?{...saved.__finOv}:{}; _finScen=saved&&saved.__finScen?structuredClone(saved.__finScen):finScenNew();
  if(saved&&saved.__v!==2){ // from before the inputs were merged
    if(saved.finItc===undefined){ const old=saved['fin-itc'], r=old===''||old===undefined?finItcRule():null; $('finItc').value=old||(r?+r.pct.toFixed(2):0); } // a blank rate used to mean "what the rules allow"
    if(saved['an-rate']==='15'||_finRate==='own') $('an-rate').value=''; // 15 was the starting value; it now follows the chosen rate
  }
  if(!_finScen.byTerm){ _finScen.byTerm=true; _finScen.rows.forEach(r=>{ if(!r.term) r.term=String(FIN_TERM); if(r.end==='renew') r.end='end'; }); } // offers used to renew unless told otherwise
  _finListKey=''; _finList=[]; _finRes=null; _finMemo.key=''; $('fin-year').innerHTML=''; finFillRates(); finPpaDraw(); finSync();
}

// ── Reading the inputs ───────────────────────────────────────────────────────
// Which solar credit program applies: the one chosen, or the usual one for this state, size and in-service date
function finSrecAuto(acKw){
  const st=siteState(), svc=gv('fin-service'), C=FIN_INC.srec.mdc;
  if(st==='VA') return acKw<=FIN_INC.srec.vad.maxMw*1000?'vad':'vag';
  if(st==='MD') return (!svc||svc>=C.from&&svc<C.before)&&acKw<=C.maxMw*1000?'mdc':'md';
  return {DC:'dc',PA:'pa',DE:'de',MA:finUtil()==='ngma'?'smart':''}[st]||'none';
}
const finSrecId=acKw=>gv('fin-srec')==='auto'?finSrecAuto(acKw):gv('fin-srec');
// National Grid value-of-energy key from the chosen schedule, e.g. "G-2 Demand WCMA Load Zone" → "G-2 WCMA"
function finSmartKey(R){
  const c=/^(R-[12]|G-[123])\b/.exec(R&&R.name||''), z=/\b(NEMA|SEMA|WCMA)\b/.exec(R&&R.name||'');
  return !c?'':/^G-[23]/.test(c[1])?c[1]+' '+(z?z[1]:''):c[1];
}
// Solar credit income for each year, $/kWh, with the text that explains it
function finSrecInput(X,R,acKw,years){
  const id=finSrecId(acKw), svc=gv('fin-service'), typed=parseFloat(gv('fin-srecPrice')), fee=1-_finCap(anNum('fin-srecFee',0),0,100)/100;
  // First full year on: a system in service by June counts that year as year 1
  const yr0=svc?+svc.slice(0,4)+(svc.slice(5,7)>'06'?1:0):new Date().getFullYear()+1;
  const paid=anNum('fin-srecYears',99), cut=list=>list.map((v,i)=>i<paid?v*fee:0);
  const own=(gv('fin-srecList').match(/\d+(\.\d+)?/g)||[]).map(Number);
  if(id==='none') return {id,yr0,list:[],name:'',info:gv('fin-srec')!=='auto'?'No program counted.':!siteState()?'Enter the site address to find the program.':`No automatic program for ${FIN_ST_NAME[siteState()]||siteState()}. Choose one above, or enter a contract price.`};
  const name=id==='own'?'Fixed-price contract':id==='smart'?X.smart.name:X.srec[id].name, P=X.srec[id]||null;
  if(own.length) return {id,name,P,yr0,list:cut(Array.from({length:years},(_,i)=>own[Math.min(i,own.length-1)]/1000)),info:`${name}, at the prices you listed.`};
  if(id==='own') return {id,name,yr0,list:cut(new Array(years).fill((typed||0)/1000)),info:typed>0?'':'Enter the contract price below.'};
  if(id==='smart'){
    const S=X.smart, year=svc?+svc.slice(0,4):yr0, q=typed>=0?{rate:typed/1000,why:'typed in'}:finSmart(S,{acKw,year,key:finSmartKey(R),site:gv('fin-smartSite'),buyer:gv('fin-smartBuyer')});
    if(!q) return {id,name,yr0,list:[],info:'Choose a National Grid G-1, G-2, G-3, R-1 or R-2 rate, or type the SMART payment below.'};
    return {id,name,yr0,list:cut(Array.from({length:years},(_,i)=>i<S.term?q.rate:0)),info:`${name}: ${_fmtC(q.rate)} per kWh of solar for ${S.term} years (${q.why}).`};
  }
  const price=typed>=0?typed:P.price, list=finSrecPrices(P,{price,yr0,years,drop:anNum('fin-srecDrop',0)/100,after:P.then&&X.srec[P.then]});
  return {id,name,P,yr0,list:cut(list.map(v=>v/1000)),
    info:`${name}. ${typed>=0?'Price typed in':`Average trade ${_fmt$(P.price,2)} per MWh (${P.asOf})`}. Used here: ${_fmt$(list[0],2)} in ${yr0}${years>1?`, ${_fmt$(list[years-1],2)} by ${yr0+years-1}`:''}.${P.ceiling?` The price follows the penalty suppliers pay instead of buying credits (${_fmt$(finCeiling(P,yr0),2)} in ${yr0}) down, but is never raised above today's.`:' Held flat.'}`};
}
const finInEc=()=>{ const v=gv('fin-ec'); return v==='yes'||v==='auto'&&!!(_site&&_site.energy&&_site.energy.yes); };
// What the tax credit rules allow for these dates and choices, to check the entered rate against; null until both dates are in
function finItcRule(){
  const start=gv('fin-start'), service=gv('fin-service'), C=finX().itc; if(!start||!service) return null;
  const p={start,service,wage:gc('fin-wage'),domestic:gc('fin-domestic'),community:finInEc(),foreignOk:gc('fin-foreign')}, cost=anNum('finCostW',0)*finKwDc()*1000;
  const solar=finCredit({...p,acKw:finAcKw(),storage:false},C), share=gc('hasBatt')&&cost>0?_finCap(anNum('fin-battCost',0)/cost,0,1):0;
  if(!share) return {pct:solar.pct,notes:solar.notes};
  const batt=finCredit({...p,acKw:(parseFloat(gv('battKw'))||0)*Math.max(1,parseInt(gv('battQty'))||1),storage:true},C);
  return {pct:+(solar.pct*(1-share)+batt.pct*share).toFixed(2),notes:[`Solar ${+solar.pct.toFixed(1)}%, battery ${+batt.pct.toFixed(1)}%.`,...solar.notes.map(n=>'Solar: '+n),...batt.notes.map(n=>'Battery: '+n)]};
}
// Credit, depreciation and tax for whoever owns the system. cost = theirs; rates = their own tax rates, if different
function finTaxInput(a,owner,cost,rates={}){
  const C=a.X.itc, start=gv('fin-start'), service=gv('fin-service'), pct=finItcRate(), grant=owner==='off'?0:Math.max(0,anNum('fin-grant',0));
  const batt=a.batt?Math.min(cost,Math.max(0,anNum('fin-battCost',0))):0, solar=cost-batt, t={owner,batt,grant,credit:0,parts:[],notes:[],tax:null};
  if(owner==='biz'||owner==='exempt'){
    if(pct) for(const [name,amt,acKw,storage] of [['Solar',solar,a.acKw,false],['Battery',batt,a.batt?a.batt.kw:0,true]]){
      if(storage&&!batt) continue;
      const pay=owner==='exempt'&&start&&service?finDirectPay({start,acKw,domestic:gc('fin-domestic')},C):1;
      t.parts.push({name,amt,pct,pay}); t.credit+=amt*pct/100*pay;
      if(pay<1) t.notes.push(`${name}: a nonprofit or government gets ${pay*100}% of the credit in cash at this size without enough US-made content.`);
    }
    // A tax-exempt grant plus the cash credit may not add up to more than the cost (Treas. Reg. 1.6417-2(c)(3))
    if(owner==='exempt'&&t.credit>0&&t.credit+grant>cost){ t.credit=Math.max(0,cost-grant); t.notes.push('Limited so grants plus credit do not exceed the cost.'); }
  }
  if(owner==='biz'){
    const sched=id=>gv(id)==='bonus'?[C.bonus/100]:gv(id)==='macrs'?C.macrs.map(v=>v/100):[], or=(...v)=>v.find(x=>x!=null&&!isNaN(x));
    t.tax={fed:or(rates.fed,anNum('fin-fedTax',C.fedTax))/100,state:or(rates.state,anNum('fin-stTax',a.X.stTax||0))/100,fedDep:sched('fin-dep'),stateDep:sched('fin-stDep'),cut:C.cut/100};
  }
  return t;
}
// Peak months decide which schedules a customer can be on
function finFits(R,peaks){
  if(R.gs2) return peaks.filter(k=>k>=R.kwMin).length>=3&&peaks.filter(k=>k>=R.kwMax).length<=2;
  const k=Math.max(...peaks); return !(R.kwMin!=null&&k<R.kwMin)&&!(R.kwMax!=null&&k>R.kwMax);
}
function finInputs(R){
  const P=anProfiles(); if(!P.load) return null;
  const X=finX(), qty=Math.max(1,parseInt(gv('battQty'))||1), usable=(parseFloat(gv('battKwh'))||0)*qty*((parseFloat(gv('battSocMax'))||90)-anNum('battSocMin',10))/100;
  const pct=(id,d)=>anNum(id,d)/100;
  const a={P,R,X,pv:P.pv,load:P.load,exportKw:anExportLimitKw(),acKw:P.pvKw/P.dcAcRatio,
    batt:gc('hasBatt')&&usable>0?{kw:(parseFloat(gv('battKw'))||0)*qty,kwh:usable,rte:pct('an-rte',90)||0.9}:null,
    opt:{export:gv('fin-export'),credit:pct('fin-credit',0),adder:pct('fin-adder',0),contractKw:anNum('fin-contract',0)},
    cost:Math.max(0,anNum('finCostW',0))*P.pvKw*1000, years:_finCap(Math.round(anNum('fin-years',25)),1,40),
    degr:_finCap(pct('fin-degr',0.5),0,0.2), esc:pct('fin-esc',X.esc), om:anNum('fin-om',X.om)*P.pvKw, omRise:pct('fin-omRise',X.omRise), disc:parseFloat(gv('fin-disc'))};
  a.span=Math.max(a.years,..._finScen.rows.map(finTerm)); // a PPA may run longer than the purchase is modeled
  a.owner=gv('fin-owner'); a.sr=finSrecInput(X,R,a.acKw,a.span); a.srec=a.sr.list;
  const share=_finCap(pct('fin-loanShare',0),0,1), term=anNum('fin-loanYears',0), rate=anNum('fin-loanRate',NaN);
  a.loan=share>0&&term>0&&rate>=0?{share,rate:rate/100,years:Math.min(term,40)}:null; a.loanAsked=share>0;
  a.tx=finTaxInput(a,a.owner,a.cost);
  // The developer is a business that pays income tax, unless taxes are left out altogether
  a.dev={cost:Math.max(0,anNum('fin-devCost',anNum('finCostW',0)))*P.pvKw*1000,upfront:Math.max(0,anNum('fin-devUp',0)),other:Math.max(0,anNum('fin-devOther',0))};
  a.dev.tx=finDevTax(a,a.dev.cost); return a;
}
const finDevTax=(a,cost)=>finTaxInput(a,a.owner==='off'?'off':'biz',cost,{fed:parseFloat(gv('fin-devFed')),state:parseFloat(gv('fin-devSt'))});

// ── Purchase and PPA scenarios ───────────────────────────────────────────────
const FIN_TERM=20; // years, when an offer's term is left blank
const finTerm=r=>parseFloat(r.term)>0?_finCap(Math.round(parseFloat(r.term)),1,40):FIN_TERM;
function finScenNew(){ return {show:'cash',side:'host',byTerm:true,rows:[{id:'p1',name:'PPA 1',price:'',esc:'0',term:'20',end:'end',buy:'',target:'',srecTo:'dev'}]}; }
function finPpaAdd(){
  const l=_finScen.rows, n=l.reduce((m,r)=>Math.max(m,+r.id.slice(1)),0)+1, last=l[l.length-1];
  l.push({...(last||finScenNew().rows[0]),id:'p'+n,name:'PPA '+n}); finPpaDraw(); finChanged(0); saveState();
}
function finPpaDrop(id){ _finScen.rows=_finScen.rows.filter(r=>r.id!==id); if(_finScen.show===id) _finScen.show='cash'; finPpaDraw(); finChanged(0); saveState(); }
function finPpaSet(el){
  const r=_finScen.rows.find(x=>x.id===el.dataset.r); if(!r) return; r[el.dataset.k]=el.value;
  if(el.dataset.k==='end') finPpaLock(); finChanged(); saveState();
}
function finShow(id,side){ _finScen.show=id; _finScen.side=side; finChanged(0); saveState(); }
function finPpaDraw(){ // drawn only when an offer is added, removed or loaded, so typing is never interrupted
  const inp=(r,k,w,ph,step,min)=>`<input type="number" data-r="${r.id}" data-k="${k}" value="${escAttr(r[k])}" placeholder="${ph}" step="${step}" min="${min}" style="width:${w}px" oninput="finPpaSet(this)" aria-label="${k}">`;
  const sel=(r,k,o)=>`<select data-r="${r.id}" data-k="${k}" onchange="finPpaSet(this)" style="width:auto" aria-label="${k}">${o.map(([v,t])=>`<option value="${v}"${r[k]===v?' selected':''}>${t}</option>`).join('')}</select>`;
  $('fin-ppas').innerHTML=!_finScen.rows.length?'':'<table class="ws-t"><tr><th>Name</th><th>Price ($/kWh)</th><th>Target return (%)</th><th>Yearly rise (%)</th><th>Term (years)</th><th>When it ends</th><th>Buyout ($)</th><th>Solar credits go to</th><th></th></tr>'
    +_finScen.rows.map(r=>`<tr><td><input type="text" data-r="${r.id}" data-k="name" value="${escAttr(r.name)}" style="width:92px" oninput="finPpaSet(this)" aria-label="Name"></td><td>${inp(r,'price',82,'Solve','0.005',0)}</td><td>${inp(r,'target',72,'e.g. 10','0.5',0)}</td><td>${inp(r,'esc',64,'0','0.25',-5)}</td><td>${inp(r,'term',72,FIN_TERM,'1',1)}</td>
      <td>${sel(r,'end',[['end','Contract ends'],['buy','Customer buys it'],['renew','Renews, same terms']])}</td><td>${inp(r,'buy',90,'0','1000',0)}</td><td>${sel(r,'srecTo',[['dev','Developer'],['host','Customer']])}</td><td><button class="hbtn" style="padding:3px 8px;font-size:11px" onclick="finPpaDrop('${r.id}')">Remove</button></td></tr>`).join('')+'</table>';
  finPpaLock();
}
function finPpaLock(){ // a buyout price only matters if the customer buys
  _finScen.rows.forEach(r=>{ const el=document.querySelector(`#fin-ppas [data-r="${r.id}"][data-k="buy"]`); if(el) el.disabled=r.end!=='buy'; });
}
// Cash flows of every scenario, for the customer and the developer
function finScenarios(a,all){
  // A PPA's cash flow lasts for its term. It runs on to the years modeled only if it renews, or for a customer who has bought the system
  const first=n=>({...all,years:all.years.slice(0,n)}), E=first(a.years);
  const own={party:'owner',cost:a.cost,credit:a.tx.credit,grant:a.tx.grant,srec:a.srec,om:a.om,costRise:a.omRise,tax:a.tx.tax}, out=[{id:'cash',name:'Cash purchase',host:finLedger(E,own)}];
  if(a.loan) out.push({id:'loan',name:`Purchase, ${_fmtN(a.loan.share*100)}% loan`,host:finLedger(E,{...own,loan:a.loan})});
  for(const r of _finScen.rows){
    const n=k=>parseFloat(r[k]), term=finTerm(r), long=first(Math.max(term,a.years)), short=first(term), s={id:r.id,name:r.name||'PPA',ppa:{price:n('price'),esc:(n('esc')||0)/100,term,end:r.end,buy:r.end==='buy'?n('buy')||0:0},target:n('target')/100,srecTo:r.srecTo};
    const T=a.dev.tx, dev={party:'dev',cost:a.dev.cost,upfront:a.dev.upfront,other:a.dev.other,credit:T.credit,grant:T.grant,srec:a.srec,srecTo:r.srecTo,om:a.om,costRise:a.omRise,ppa:s.ppa,loan:gc('fin-devLoan')?a.loan:null,tax:T.tax};
    s.F=dev; s.E=r.end==='renew'?long:short; out.push(s);
    if(!(s.ppa.price>=0)){
      if(!(s.target>=0)){ s.need='Enter a price or a target return'; continue; }
      if(!(a.dev.cost>0)){ s.need='Enter a build cost to solve the price'; continue; }
      s.ppa.price=finPriceFor(s.E,dev,s.target); s.solved=true;
      if(s.ppa.price==null){ s.need='No price reaches that return'; continue; }
      const got=finIrr(finLedger(s.E,dev).flows);
      if(got==null||Math.abs(got-s.target)>1e-4){ s.ppa.price=NaN; s.solved=false; s.need='No clear price: the developer is paid back early, then loses money again'+(dev.loan?'. Try a smaller or shorter loan':''); continue; }
    }
    if(a.dev.cost>0) s.dev=finLedger(s.E,dev);
    s.host=finLedger(r.end==='end'?short:long,{party:'host',srec:a.srec,srecTo:r.srecTo,om:a.om,costRise:a.omRise,ppa:s.ppa,tax:a.tx.tax});
  }
  for(const s of out){ if(s.host) s.hostNpv=a.disc>0?finNpv(s.host.flows,a.disc/100):null; const L=s.dev||(!s.ppa&&a.cost>0?s.host:null); if(L){ s.irr=finIrr(L.flows); s.mixed=s.irr==null&&finTurns(L.flows)>1; s.irrM=finIrrMonthly(L); } if(s.dev){ s.devNpv=a.disc>0?finNpv(s.dev.flows,a.disc/100):null; } }
  return out;
}

// ── On screen ────────────────────────────────────────────────────────────────
function finUi(R){
  const show=(id,on)=>{ $(id).style.display=on?'':'none'; }, X=finX(), st=X.st, stName=FIN_ST_NAME[st]||st, home=finIsHome(), own=_finRate==='own', U=siteUtil();
  const owner=gv('fin-owner'), ac=finAcKw(), hasB=gc('hasBatt'), battKw=hasB?(parseFloat(gv('battKw'))||0)*Math.max(1,parseInt(gv('battQty'))||1):0;
  $('fin-util-now').innerHTML=(U.name?`<b>${esc(U.name)}</b>${st?', '+esc(stName):''}`:'No utility yet')+'<div class="cnote" style="margin-top:2px">Set by the site address in the main inputs</div>';
  show('fin-own-row',own); show('fin-contract-row',!!(R&&R.gs2));
  const ex=gv('fin-export');
  $('fin-credit-label').textContent=ex==='net'?'Paid for credits left at year end (¢/kWh)':'Paid for exports (¢/kWh)';
  show('fin-credit-row',ex!=='none');
  show('fin-tax-rows',owner!=='off'); show('fin-biz-rows',owner!=='off'); show('fin-biz-note',owner!=='biz'); show('fin-grant-row',owner!=='off');
  show('fin-wage-row',ac>=X.itc.smallKw||battKw>=X.itc.smallKw); show('fin-home-note',owner==='home');
  $('fin-fedTax').placeholder=X.itc.fedTax; $('fin-stTax').placeholder=X.stTax!=null?`${X.stTax} (${st})`:'0';
  $('fin-devFed').placeholder=gv('fin-fedTax')||X.itc.fedTax; $('fin-devSt').placeholder=gv('fin-stTax')||(X.stTax!=null?X.stTax:0);
  $('fin-esc').placeholder=X.esc; $('fin-om').placeholder=X.om; $('fin-omRise').placeholder=X.omRise;
  $('fin-esc-ref').textContent=X.hist?`Automatic: ${stName} ${home?'residential':'business'} prices, ${X.hist.from}–${X.hist.to} (EIA)`:'Enter the site address to use this state\'s history';
  $('fin-om-ref').textContent='Automatic: NREL benchmark in today\'s dollars, rising with inflation';
  const E=_site&&_site.energy; $('fin-ec').options[0].text=E?`From the address: ${E.yes?'yes':'no'} (${E.year} map)`:'From the address: not known yet';
  const id=finSrecId(ac), prog=X.srec[id], auto=finSrecAuto(ac), listed=gv('fin-srecList').trim()!=='';
  $('fin-srec').options[0].text='Automatic: '+(auto==='none'?'none found':auto==='smart'?X.smart.name:X.srec[auto].name);
  show('fin-smart-rows',id==='smart'); show('fin-srecPrice-row',id!=='none'); show('fin-srecDrop-row',!!prog&&!listed); $('fin-srecPrice').disabled=listed;
  $('fin-srecPrice-label').textContent=prog?'Price today ($ per MWh)':'Price ($ per MWh of solar)';
  $('fin-srecPrice').placeholder=prog?`${prog.price} (${prog.asOf})`:id==='smart'?'Automatic':'Enter a price';
  $('fin-rate-info').innerHTML=!R||own?'':[R.start&&'In effect '+_finDate(R.start)+(R.end?' to '+_finDate(R.end):''),R.gs2&&'riders '+_finDate(R.G.riderDate),/^https?:/.test(R.src||'')&&_finLink(R.src,'utility source')].filter(Boolean).join(' · ');
}

function finWarnings(a,E,list){
  const R=a.R,w=[],U=siteUtil(),u=U.code,un=(gv('utilityName')||'').trim(),peaks=E.before.months.map(m=>m.kw),peak=Math.max(...peaks), home=finIsHome(), dates=[gv('fin-start'),gv('fin-service')], it=a.X.itc;
  const ppas=list.filter(s=>s.ppa), T=a.tx, D=a.dev.tx, Q=a.sr, q=Q.P, credit=T.credit>0||ppas.length&&D.credit>0;
  if(!siteHasSpot()) w.push(FIN_AREA[u]?`No site location yet, so solar uses the weather at the center of ${U.name}'s area. Enter the site address.`:'No site location yet, so solar uses Philadelphia weather. Enter the site address.');
  else if(_site&&_site.how!=='address'&&!gc('an-latlonManual')) w.push('The location is the middle of the ZIP code or town, not the exact address. Near a utility border, check the utility.');
  if(a.P.pvKind==='clear') w.push('Solar output is a rough estimate with no cloudy days, which overstates how much solar lowers peak demand. No saved weather fits this location and array type, so this needs PVWatts (internet).');
  if(FIN_AREA[u]&&gc('an-latlonManual')){
    const [la,lo,reach]=FIN_AREA[u], lat=anNum('an-lat',NaN), lon=anNum('an-lon',NaN);
    if(milesBetween(lat,lon,la,lo)>reach) w.push(`The location set by hand (${lat}, ${lon}) is outside this utility's area.`);
  }
  const avg=a.X.avg, got=E.before.total/anSum(a.load)*100;
  if(avg&&R.id!=='own'&&R.service!=='Delivery'&&(got<avg*0.6||got>avg*2)) w.push(`The bill before solar works out to ${got.toFixed(1)}¢/kWh, but this utility's ${home?'homes':'businesses'} paid ${avg.toFixed(1)}¢ on average in ${FIN_PRICES.utils.year}. Check the rate and the load.`);
  if(a.loanAsked&&!a.loan) w.push('Enter the loan\'s interest rate and years to include it.');
  if(credit){
    const rule=finItcRule(), rate=finItcRate();
    if(!rule) w.push('A tax credit is counted, but the project dates are missing. Enter them to check that the project qualifies.');
    else if(rate>rule.pct+0.01) w.push(`The tax credit rate entered (${rate}%) is higher than the rules allow for these dates and choices (${+rule.pct.toFixed(2)}%).`);
    if(dates[0]>=it.foreignFrom&&gc('fin-foreign')) w.push('The tax credit counts on the equipment passing the foreign-content rule. Get written certification from the module, inverter and battery suppliers.');
    if(dates[0]&&dates[0]<=it.solarStartBy&&dates[1]>it.solarServiceBy) w.push(`The credit depends on proving construction began by ${_finDay(it.solarStartBy)}. Keep records of the physical work or the 5% spent.`);
    if(a.batt&&!T.batt) w.push("The battery's cost is not split out, so the solar rules and deadline are applied to all of it.");
    if(gv('fin-ec')==='auto'&&finInEc()&&rule) w.push(`The rate the rules allow includes the energy community bonus, because the site is in ${_site.energy.why.join(' and ')} on the ${_site.energy.year} federal map. The status can change each year; confirm it for the construction start date.`);
  }
  if((a.tx.tax||D.tax&&ppas.length)&&a.cost>0){
    w.push('Taxes assume the owner has enough other income to use the credit and deductions right away.');
    if(gv('fin-stDep')==='bonus') w.push('Many states do not allow the first-year write-off. Confirm it for this state.');
  }
  if(ppas.some(s=>s.mixed)) w.push('An offer marked "Unclear" pays the developer back early, then loses money again, so it has no single return. Judge it by net present value.');
  if(gc('fin-devLoan')&&a.loan&&ppas.some(s=>s.dev&&s.dev.rows.length<a.loan.years)) w.push('The loan runs longer than a PPA term, so the rest of it is repaid in the last year of the PPA.');
  if(ppas.some(s=>s.host)){
    w.push('A PPA with an outside developer must be allowed by the state and the utility, and some limit its size. Confirm before offering one.');
    const cut=ppas.filter(s=>s.ppa.end==='buy'&&s.host);
    if(cut.some(s=>s.ppa.term<6)&&D.credit>0) w.push('A sale to the customer in the first five years makes the developer pay back part of the tax credit. That is not included.');
    if(cut.some(s=>s.ppa.term>=a.years)) w.push('A buyout is counted, but not what the customer gains from owning the system afterward. Raise "Years" under Long-term assumptions above the PPA term to include it.');
    if(cut.length) w.push('For the developer to keep the tax credit, the buyout has to be at fair market value when it happens.');
    if(ppas.some(s=>s.solved&&s.ppa.price<0)) w.push('A solved price below zero means the developer reaches the target return from credits alone.');
  }
  if(q&&q.maxMw&&a.acKw>q.maxMw*1000) w.push(`${Q.name} is limited to systems up to ${q.maxMw} MW AC.`);
  if(Q.id==='mdc') w.push(`Maryland Certified SRECs need state approval and have a capacity cap that is filling up. Above 20 kW the system must be on a roof, canopy, brownfield or similar, or part of net metering up to 2 MW${a.acKw>1000?'; above 1 MW it must also pay prevailing wages':''}.`);
  if(Q.id==='mdc'&&dates[1]&&!(dates[1]>=q.from&&dates[1]<q.before)) w.push('Maryland Certified SRECs require an in-service date from July 1, 2024 to December 31, 2027.');
  if(Q.id==='md'||Q.id==='mdc') w.push('Maryland reports one average price for regular and certified credits together. This assumes most trades are certified.');
  if(Q.id==='smart') w.push('SMART pays only after the project is accepted, and each year has a capacity limit. The rate is set by the year it is accepted; this uses the in-service year.'+(a.batt?' The extra payment for a battery is not included.':''));
  const old=d=>Date.now()-new Date(d)>183*864e5, stale=Object.values(FIN_PRICES.got||{}).filter(old).sort()[0];
  if(old(FIN_INC.checked)) w.push(`The credit rules, program rules and GS-2 prices were last checked ${_finDate(FIN_INC.checked)}. Check them again before relying on this.`);
  if(stale) w.push(`Some saved market prices date from ${_finDate(stale)}. Run the update script to refresh them.`);
  if(!arrNs().some(n=>parseFloat(agv(n,'systemKw'))>0)) w.push(`No system size is entered on the diagram, so this uses ${_fmtN(a.P.pvKw,1)} kW.`);
  if(FIN_UTILS[u]&&un&&!FIN_UTILS[u].test(un)) w.push(`The diagram says the utility is ${un}, but this rate is from ${FIN_LABEL[u]}.`);
  if(_finEnded(R)) w.push(`This rate ended ${_finDate(R.end)}. It is the newest version in the database; check the utility for current prices.`);
  else if(R.start&&!R.gs2&&Date.now()-new Date(R.start)>540*864e5) w.push(`This rate dates from ${_finDate(R.start)}. Check the utility for newer prices.`);
  if(R.service==='Delivery'&&!a.opt.adder) w.push('This rate covers delivery only. Enter the customer\'s supply price under "Added energy charge", or pick the version with utility supply.');
  if(R.sector&&!R.service) w.push('The database does not say whether this rate includes the energy supply. Check before comparing it with others.');
  if(R.sector&&!finFits(R,peaks)) w.push(`A ${_fmtN(peak)} kW peak load may not qualify for this rate (${R.kwMin!=null?R.kwMin:0} kW ${R.kwMax!=null?'to '+R.kwMax+' kW':'and up'}).`);
  if(R.skip) w.push('Not included in these bills: '+R.skip.join('; ')+'.');
  if(!R.gs2&&R.en.some(p=>p.some(t=>(t.adj||0)>=0.1))) w.push('The database adds more than 10¢/kWh of adjustments to this rate. Check it against a real bill; some entries contain mistakes.');
  if(a.batt){
    const gain=finBill(R,finSim({...a,batt:null},a.pv).gridNet,a.opt).total-E.after.total;
    w.push(`The battery changes the year 1 bill by ${_fmt$(-gain)}. Here it only stores solar that would otherwise be curtailed; using it to cut peak demand is not modeled yet.`);
  }
  if(R.gs2){
    if(!a.opt.contractKw) w.push('GS-2 bills distribution demand on a contracted kW when a customer takes parallel-operation service. Ask Dominion whether that applies to this project, then enter it under "Contract demand".');
    if(peak>=500) w.push('GS-2 sets a 12-month minimum demand once demand reaches 500 kW. That is not included.');
    if(a.opt.export==='net'){
      const y=anSum(a.pv)/anSum(a.load);
      if(y>1.5) w.push(`Solar is ${_fmtN(y*100)}% of annual use. Dominion limits net metering to 150%.`);
      if(a.acKw>3000) w.push('Dominion limits non-residential net metering to 3 MW.');
    }
  }
  return w;
}

const _finPrice=l=>l.unit==='kWh'?(l.rate*100).toFixed(4).replace('-','−')+'¢':_fmt$(l.rate,l.unit==='kW'?3:2);
function finBillCard(title,m){
  const qty=l=>_fmtN(l.qty,l.unit==='kW'?1:l.unit==='× 30 days'?3:0)+' '+l.unit;
  return `<div class="ws-card"><b style="font-size:12px">${title}</b><div style="margin-top:4px;font-size:11px;color:var(--muted)">${_fmtN(m.kwh)} kWh billed · ${_fmtN(m.kw,1)} kW peak${m.mode?' · '+m.mode+' billing':''}</div>
    <table class="ws-t"><tr><th>Charge</th><th>Amount</th><th>Price</th><th>Cost</th></tr>${m.lines.map(l=>`<tr><td>${esc(l.label)}</td><td>${l.unit?qty(l):''}</td><td>${l.unit?_finPrice(l):''}</td><td>${_fmt$(l.amt,2)}</td></tr>`).join('')}
    <tr class="sum"><td>Total</td><td></td><td></td><td>${_fmt$(m.total,2)}</td></tr></table></div>`;
}
function finShowMonth(m){
  _finView=+m; if(!_finRes) return; const E=_finRes.E;
  $('fin-bills').innerHTML=finBillCard('Before solar, '+AN_MONTHS[_finView],E.before.months[_finView])+finBillCard('After solar, '+AN_MONTHS[_finView],E.after.months[_finView]);
}
// The hour-by-hour years are the slow part; keep them while only money inputs change
function finEnergy(a){
  const key=JSON.stringify([a.R,a.opt,a.span,a.degr,a.esc,a.exportKw===Infinity?'none':a.exportKw,a.batt,anSum(a.pv),anSum(a.load),a.pv[4000],a.load[4000],a.load[100]]);
  if(_finMemo.key!==key) _finMemo={key,E:finYears({...a,years:a.span})};
  return _finMemo.E;
}

async function renderFinance(){
  const say=msg=>{ $('fin-msg').textContent=msg; $('fin-msg').style.display=msg?'':'none'; $('fin-results').style.display=msg?'none':'flex'; };
  finUi(finCurrent());
  await Promise.all([finLoadList(),anLoadWeather()]);
  if(!finActive()) return;
  const R=finCurrent(); finUi(R); _finRes=null; $('fin-compare-card').style.display=_finList.length?'':'none';
  try{
    const a=finInputs(R);
    if(!a){ $('fin-compare-card').style.display='none'; $('fin-basis').innerHTML=''; say('Upload an hourly load file on the Load Analysis tab, or pick a load type there.'); return; }
    finEnergyRate();
    const P=a.P, annPv=anSum(P.pv), annLoad=anSum(P.load), rule=finItcRule();
    $('fin-itc-info').innerHTML=[...(rule?rule.notes:[]),...a.tx.notes].map(esc).join('<br>');
    $('fin-srec-info').textContent=a.sr.info;
    $('fin-basis').innerHTML=`<div>Solar: <b>${_fmtN(P.pvKw,1)} kW DC</b>, ${_fmtN(annPv/1000,1)} MWh a year<br><span style="color:var(--muted)">${esc(P.pvSrc)}</span></div>
      <div>Load: <b>${_fmtN(annLoad/1000,1)} MWh a year</b>, ${_fmtN(P.load.reduce((m,v)=>Math.max(m,v),0))} kW peak</div>
      <div>Battery: <b>${a.batt?`${_fmtN(a.batt.kw)} kW, ${_fmtN(a.batt.kwh)} kWh usable`:'none'}</b></div>
      <div>Export limit: <b>${a.exportKw===Infinity?'none':a.exportKw<0?`must import ${-a.exportKw} kW`:a.exportKw+' kW'}</b></div>`;
    if(_finList.length) finCompare(a);
    if(!R){ say(_finList.length?'Choose a rate schedule, or press Use on one below.':finUtil()?'Choose a rate schedule on the left, or "My own prices".':'Enter the site address in the main inputs, or pick the utility there. You can also choose "My own prices" as the rate.'); return; }
    const why=(document.activeElement.dataset||{}).why; // redrawing must not lose the keyboard's place
    const E=finEnergy(a), list=finScenarios(a,E), pick=list.find(s=>s.id===_finScen.show&&s.host)||list[0], side=pick.ppa&&_finScen.side==='dev'&&pick.dev?'dev':'host';
    _finRes={a,E,list,s:pick,side,L:side==='dev'?pick.dev:pick.host}; say('');
    finRate5(); finScenTable(); finCards(); finBreak(); if(why){ const el=document.querySelector(`[data-why="${why}"]`); if(el) el.focus({preventScroll:true}); }
    finTaxTable(); finGrid(); finFlow(); finFigs();
    const warn=finWarnings(a,E,list);
    $('fin-warn-card').style.display=warn.length?'':'none';
    $('fin-warn').innerHTML=warn.map(t=>`<li>${esc(t)}</li>`).join('');
    const gs2=!!R.gs2, B=E.before.months, A=E.after.months, S=(x,k)=>x.reduce((s,m)=>s+m[k],0), td=v=>`<td>${v}</td>`;
    $('fin-months').innerHTML=`<table class="ws-t"><tr><th>Month</th><th>kWh before</th><th>kW before</th>${gs2?'<th>Billing</th>':''}<th>Bill before</th><th>kWh after</th><th>kW after</th>${gs2?'<th>Billing</th>':''}<th>Bill after</th><th>Saved</th></tr>`
      +B.map((b,i)=>'<tr>'+td(AN_MONTHS[i])+td(_fmtN(b.kwh))+td(_fmtN(b.kw,1))+(gs2?td(b.mode):'')+td(_fmt$(b.total))+td(_fmtN(A[i].kwh))+td(_fmtN(A[i].kw,1))+(gs2?td(A[i].mode):'')+td(_fmt$(A[i].total))+td(_fmt$(b.total-A[i].total))+'</tr>').join('')
      +(E.after.settle?`<tr><td colspan="${gs2?8:6}">Payment for credits left at year end (${_fmtN(E.after.settled)} kWh)</td>${td(_fmt$(-E.after.settle))}${td(_fmt$(E.after.settle))}</tr>`:'')
      +'<tr class="sum">'+td('Year 1')+td(_fmtN(S(B,'kwh')))+td('')+(gs2?td(''):'')+td(_fmt$(E.before.total))+td(_fmtN(S(A,'kwh')))+td('')+(gs2?td(''):'')+td(_fmt$(E.after.total))+td(_fmt$(E.before.total-E.after.total))+'</tr></table>';
    const kept=E.after.bank.reduce((x,y)=>x+y,0);
    $('fin-months-note').textContent=(a.opt.export==='net'?'"kWh after" is what gets billed once exports are netted off and earlier credits are used. ':'')
      +(kept>1?`${_fmtN(kept)} kWh of credits carry into year 2. `:'')+(E.after.settled>1&&!E.after.settle?`${_fmtN(E.after.settled)} kWh of credits are left over at year end and earn nothing.`:'');
    $('fin-month').value=_finView; finShowMonth(_finView);
    finChart('fin-chart-bills',{labels:AN_MONTHS,datasets:[{label:'Before solar',data:B.map(m=>m.total),backgroundColor:'#5a6485'},{label:'After solar',data:A.map(m=>m.total),backgroundColor:'#4fd98e'}]},true);
  }catch(e){ console.error(e); say('The model could not be calculated: '+e.message); }
}

// Average price of the customer's electricity over the first years of a PPA, before and after solar
function finAvgRate(a,s){
  const n=Math.min(5,s.host.rows.length,s.ppa.end==='renew'?Infinity:s.ppa.term), kwh=anSum(a.load), rows=s.host.rows.slice(0,n).map(r=>({y:r.y,before:r.before,bill:r.after,ppa:-r.ppa,after:r.after-r.ppa})), sum=k=>rows.reduce((q,r)=>q+r[k],0);
  const T={before:sum('before'),bill:sum('bill'),ppa:sum('ppa'),after:sum('after')};
  return {n,kwh,rows,T,before:T.before/(n*kwh),after:T.after/(n*kwh),years:n>1?`years 1–${n}`:'year 1'};
}
const finRateScen=()=>{ const {s,list}=_finRes; return s.ppa?s:list.find(x=>x.ppa&&x.host); };
// The headline: what a PPA does to the customer's average rate
function finRate5(){
  const {a}=_finRes, s=finRateScen(), box=$('fin-rate5'); box.style.display=s?'':'none'; if(!s) return;
  const r=finAvgRate(a,s), ch=r.before?r.after/r.before-1:0, up=ch>0.0005, same=Math.abs(ch)<=0.0005, d=r.T.before-r.T.after, part=(l,v,t,c)=>`<div><span>${l}</span><b${c?` style="color:${c}"`:''}>${v}</b><span>${t}</span></div>`;
  box.innerHTML=`<h3>Average electricity rate, ${r.years}: ${esc(s.name)}</h3><div class="fin-r5">${part('Before solar',_fmtC(r.before),'per kWh, all from the utility')}${part('After solar',_fmtC(r.after),'per kWh, utility and PPA together')}${part('Change',same?'None':`${Math.abs(ch*100).toFixed(1)}% ${up?'higher':'lower'}`,same?'':`${_fmt$(Math.abs(d))} ${up?'more':'less'} over ${r.n>1?r.n+' years':'the year'}`,same?'':up?'#f5a742':'var(--green)')}</div>
    <div class="fin-how"><button class="fin-why"${finWhyAt('rate5','rate',s,'host')}>See how this was worked out</button></div>`;
}

// ── Breakouts: click a result to see how it was worked out ───────────────────
let _finOpen=null; // {at: where it was clicked, key: which result}
const finWhyAt=(at,key,s,side)=>` type="button" data-why="${at}:${key}:${s.id}:${side}" aria-controls="fin-break" onclick="finWhy(this)"`;
const finIsOpen=(at,key,id,side)=>!!_finOpen&&_finOpen.at===at&&_finOpen.key===key&&(at!=='scen'||_finRes.s.id===id&&_finRes.side===side);
function finWhy(el){
  if(!_finRes) return; const [at,key,id,side]=el.dataset.why.split(':'), was=finIsOpen(at,key,id,side); _finOpen=was?null:{at,key,go:true};
  if(!was&&at==='scen'&&(_finRes.s.id!==id||_finRes.side!==side)) finShow(id,side); else finBreak();
}
function finBreak(){
  const box=$('fin-break'), o=_finOpen, B=o&&_finRes?finBreakout(o.key,o.at==='rate5'?finRateScen():_finRes.s,o.at==='rate5'?'host':_finRes.side):null;
  if(!B&&_finRes) _finOpen=null;
  box.style.display=B?'':'none';
  document.querySelectorAll('#fin-results [data-why]').forEach(el=>el.setAttribute('aria-expanded',!!B&&finIsOpen(...el.dataset.why.split(':'))));
  if(!B) return;
  $({rate5:'fin-rate5',scen:'fin-scen-card',cards:'fin-cards'}[o.at]).after(box);
  box.innerHTML=`<div style="display:flex;gap:10px;align-items:flex-start"><h3 style="flex:1">${B.title}</h3><button class="hbtn" style="padding:3px 9px;font-size:11px" onclick="_finOpen=null;finBreak()">Close</button></div>${B.html}`;
  if(o.go){ o.go=false; box.scrollIntoView({block:'nearest'}); }
}
// How one result was worked out: {title, html}, or null when it does not apply to this scenario
function finBreakout(key,s,side){
  const {a,E}=_finRes, dev=side==='dev', L=dev?s.dev:s.host, own=!s.ppa, N=L.rows.length, lab=finLabels(s,side), P=s.ppa, T=dev?a.dev.tx:a.tx, y1=L.rows[0], year=y=>y?finYearName(y):'Up front', name=esc(s.name)+(own?'':dev?', developer':', customer');
  const tr=(c,b)=>`<tr${b?' class="sum"':''}>${c.map((v,i)=>`<td${i?'':' style="white-space:normal"'}>${v}</td>`).join('')}</tr>`;
  const tbl=(head,rows,sum)=>`<div class="ws-scroll" style="max-height:420px;overflow:auto"><table class="ws-t"><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr>${rows.map(r=>tr(r)).join('')}${sum?tr(sum,1):''}</table></div>`;
  const say=(...t)=>`<div class="cnote" style="font-size:12px;line-height:1.5;margin:8px 0">${t.filter(Boolean).join(' ')}</div>`, out=(title,html)=>({title:`${title}: ${name}`,html}), sum=(l,f)=>l.reduce((q,x)=>q+f(x),0), kw=_fmtN(a.P.pvKw,1);
  if(key==='rate'){
    if(own) return null; const r=finAvgRate(a,s), c=v=>_fmtC(v/r.kwh);
    return out(`Average electricity rate, ${r.years}`,say(`Before = the bill without solar ÷ all the electricity used. After = (the bill still paid to the utility + PPA payments) ÷ the same electricity.`,`Utility prices rise ${+(a.esc*100).toFixed(2)}% a year. Amounts are before income tax.`,a.sr.id!=='none'&&s.srecTo==='host'&&'Solar credits the customer keeps would lower the cost further; they are not counted here.')
      +tbl(['Year','Bill without solar','Utility bill with solar','PPA payments','Total with solar','Electricity used (kWh)','Rate before','Rate after'],r.rows.map(x=>[year(x.y),_fmt$(x.before),_fmt$(x.bill),_fmt$(x.ppa),_fmt$(x.after),_fmtN(r.kwh),c(x.before),c(x.after)]),['Total and average',_fmt$(r.T.before),_fmt$(r.T.bill),_fmt$(r.T.ppa),_fmt$(r.T.after),_fmtN(r.kwh*r.n),_fmtC(r.before),_fmtC(r.after)]));
  }
  if(key==='total'){
    const l=FIN_LINES.filter(k=>L.rows.some(r=>Math.abs(r[k])>0.005));
    return out(`Net cash over ${N} years`,say('Every line of the cash flow added up. The table further down shows each year, month and day.')
      +tbl(['Line','Total'],[...(L.start?[[L.borrowed?'Own money paid up front':'Paid up front',_fmt$(L.start)]]:[]),...l.map(k=>[lab[k],_fmt$(sum(L.rows,r=>r[k]))])],['Net',_fmt$(L.rows[N-1].cum)]));
  }
  if(key==='npv'||key==='irr'){
    const irr=key==='irr'; if(irr?!own&&!dev:!(a.disc>0)) return null; const r=irr?s.irr:a.disc/100;
    if(r==null) return out('Return (IRR)',say(finTurns(L.flows)>1?'There is no single return, because cash turns negative again after the cost is paid back. Judge it by net present value.':'These cash flows give no return that can be worked out: the cost is never paid back, or there is almost no cost.')+tbl(['Year','Net cash'],L.flows.map((f,y)=>[year(y),_fmt$(f)])));
    const pv=(f,y)=>f/Math.pow(1+r,y);
    return out(irr?`Return (IRR) of ${_fmtP(r)}`:`Net present value at ${a.disc}%`,say(irr?`The return is the yearly rate that makes all the cash flows, valued today, add up to zero. It counts each year's cash at year end.${s.irrM!=null?` Counting each month's cash in its own month gives ${_fmtP(s.irrM)}.`:''}`:`Each year's net cash is divided by (1 + ${a.disc}%) for every year of waiting, then added up.`)
      +tbl(['Year','Net cash','Divided by','Worth today'],L.flows.map((f,y)=>[year(y),_fmt$(f),Math.pow(1+r,y).toFixed(4),_fmt$(pv(f,y))]),['Total',_fmt$(sum(L.flows,f=>f)),'',_fmt$(irr?0:s[dev?'devNpv':'hostNpv'])]));
  }
  if(key==='price'){
    if(own) return null; let how=''; const at=y=>P.price*Math.pow(1+P.esc,y-1), live=L.rows.filter(r=>r.y<=P.term||P.end==='renew'), kwh=y=>E.years[y-1].kwh;
    if(s.solved){
      const v=price=>finNpv(finLedger(s.E,{...s.F,ppa:{...P,price}}).flows,s.target), v0=v(0), c=(v(1)-v0)/100, pct=+(s.target*100).toFixed(2)+'%';
      how=say(`This price was solved so the developer earns ${pct} a year. At the right price, its cash flows valued today at ${pct} add up to zero.`)
        +tbl(['Step','Amount'],[[`Developer's cash flows at a price of zero, valued today at ${pct}`,_fmt$(v0)],['Added by each 1¢ on the year 1 price',_fmt$(c)]],[`Price needed: ${_fmt$(-v0)} ÷ ${_fmt$(c)}`,_fmtC(P.price)]);
    }
    return out('PPA price and payments',how+say(`${s.solved?'':'The year 1 price is the one entered. '}${P.esc?`It changes ${+(P.esc*100).toFixed(2)}% a year.`:'It stays the same each year.'} Payments are the price times the solar delivered, which falls ${+(a.degr*100).toFixed(2)}% a year.`)
      +tbl(['Year','Price per kWh','Solar delivered (kWh)',dev?'Income':'Payment'],live.map(r=>[year(r.y),_fmtC(at(r.y)),_fmtN(kwh(r.y)),_fmt$(Math.abs(r.ppa))]),['Total','',_fmtN(sum(live,r=>kwh(r.y))),_fmt$(Math.abs(sum(live,r=>r.ppa)))]));
  }
  if(key==='cost'){
    if(!own&&!dev) return null; const c=own?a.cost:a.dev.cost, typed=dev&&gv('fin-devCost')!=='';
    return out('Build cost',say(typed?"The developer's own cost per watt is entered under PPA developer.":'The cost per watt is entered in the main inputs, under Financial.')
      +tbl(['Item','Amount'],[[`$${(c/a.P.pvKw/1000).toFixed(2)} per watt × ${kw} kW DC`,_fmt$(c)],...(T.batt?[['Of which battery',_fmt$(T.batt)]]:[]),...(dev&&a.dev.upfront?[['Other up-front costs',_fmt$(a.dev.upfront)]]:[]),...(L.borrowed?[[`Borrowed (${_fmtN(a.loan.share*100)}%)`,_fmt$(-L.borrowed)]]:[])],['Own money paid up front',_fmt$(-L.start)]));
  }
  if(key==='bill'){
    if(dev) return null; const g=new Map(), put=(B,k)=>B.months.forEach(m=>m.lines.forEach(l=>{ const x=g.get(l.label)||[0,0]; x[k]+=l.amt; g.set(l.label,x); })); put(E.before,0); put(E.after,1);
    if(E.after.settle) g.set('Payment for credits left at year end',[0,-E.after.settle]);
    return out('Bill savings, year 1',say(`The same year billed twice on ${esc(_finName(a.R))}: once with the full load, once with what solar leaves to buy. Each month's charges are under "How each bill was calculated".`)
      +tbl(['Charge','Before solar','After solar','Saved'],[...g].map(([l,[b,c]])=>[esc(l),_fmt$(b),_fmt$(c),_fmt$(b-c)]),['Year 1',_fmt$(E.before.total),_fmt$(E.after.total),_fmt$(E.before.total-E.after.total)]));
  }
  if(key==='net'){
    if(own||dev) return null; const l=L.rows.filter(r=>r.y<=P.term||P.end==='renew'), c=(v,k)=>k?_fmtC(v/k):'—', sr=l.some(r=>r.srec), f=r=>r.save+r.ppa+r.srec;
    return out('Net savings',say('Solar saves the customer money when a kWh takes more off the bill than the PPA charges for it.',a.tx.tax&&'Before income tax.')
      +tbl(['Year','Solar (kWh)','Off the bill, per kWh','PPA price','Bill savings','PPA payments',...(sr?['Solar credits']:[]),'Net savings'],l.map(r=>[year(r.y),_fmtN(r.kwh),c(r.save,r.kwh),c(-r.ppa,r.kwh),_fmt$(r.save),_fmt$(r.ppa),...(sr?[_fmt$(r.srec)]:[]),_fmt$(f(r))]),['Total',_fmtN(sum(l,r=>r.kwh)),'','',_fmt$(sum(l,r=>r.save)),_fmt$(sum(l,r=>r.ppa)),...(sr?[_fmt$(sum(l,r=>r.srec))]:[]),_fmt$(sum(l,f))]));
  }
  if(key==='credit'){
    if(!own&&!dev||T.owner!=='biz'&&T.owner!=='exempt') return null; const full=sum(T.parts,p=>p.amt*p.pct/100*p.pay);
    return out('Federal tax credit',say('The rate is entered in the main inputs, under Financial.',...T.notes.map(esc),'What the rules allow is worked out under "Owner, taxes and credit check".')
      +(T.parts.length?tbl(['Part','Credit'],[...T.parts.map(p=>[`${p.name}: ${_fmt$(p.amt)} × ${+p.pct.toFixed(2)}%${p.pay<1?` × ${p.pay*100}% paid in cash`:''}`,_fmt$(p.amt*p.pct/100*p.pay)]),...(full-T.credit>0.5?[['Limited because of grants',_fmt$(T.credit-full)]]:[])],['Tax credit',_fmt$(T.credit)]):''));
  }
  if(key==='srec'){
    if(a.sr.id==='none') return null; const l=L.rows.filter(r=>r.srec);
    return out('Solar credit income',say(esc(a.sr.info),dev&&s.srecTo==='host'&&'In this offer the customer keeps the credits.')+(l.length?tbl(['Year','Solar counted (MWh)','$ per MWh','Income'],l.map(r=>[year(r.y),_fmtN(r.kwh/1000,1),_fmt$((a.srec[r.y-1]||0)*1000,2),_fmt$(r.srec)]),['Total',_fmtN(sum(l,r=>r.kwh)/1000,1),'',_fmt$(sum(l,r=>r.srec))]):''));
  }
  if(key==='loan'){
    if(!L.borrowed) return null; let left=L.borrowed; const l=L.rows.filter(r=>r.principal);
    return out('Loan',say(`${_fmt$(L.borrowed)} borrowed at ${+(a.loan.rate*100).toFixed(2)}% for ${a.loan.years} years, in equal monthly payments.`)
      +tbl(['Year','Paid','Interest','Principal','Still owed'],l.map(r=>[year(r.y),_fmt$(-r.interest-r.principal),_fmt$(-r.interest),_fmt$(-r.principal),_fmt$(Math.max(0,left+=r.principal))]),['Total',_fmt$(-sum(l,r=>r.interest+r.principal)),_fmt$(-sum(l,r=>r.interest)),_fmt$(-sum(l,r=>r.principal)),'']));
  }
  if(key==='payback'){
    if(!own&&!dev) return null; const p=finPayback(L.flows), n=p==null?N:Math.min(N,Math.floor(p)+1), short=-(L.start+sum(L.rows.slice(0,n-1),r=>r.net)); let run=L.start;
    return out('Payback',say(p==null?`The running total never reaches zero within ${N} years.`:!p?'There is no cost to pay back.':`${n>1?`After year ${n-1}, ${_fmt$(short)} is still to be earned back.`:`${_fmt$(short)} has to be earned back.`} Year ${n} brings in ${_fmt$(L.rows[n-1].net)}, so payback takes ${n-1} + ${_fmt$(short)} ÷ ${_fmt$(L.rows[n-1].net)} = ${p.toFixed(1)} years.`,p&&finTurns(L.flows)>1&&'The total falls below zero again later.')
      +tbl(['Year','Net cash','Running total'],[['Up front',_fmt$(L.start),_fmt$(L.start)],...L.rows.slice(0,n).map(r=>[year(r.y),_fmt$(r.net),_fmt$(run+=r.net)])]));
  }
  return null;
}

// ── Scenarios side by side ───────────────────────────────────────────────────
function finScenTable(){
  const {a,list,s:cur,side}=_finRes, npv=a.disc>0, td=v=>`<td>${v}</td>`, last=L=>L.rows[L.rows.length-1].cum, why=(s,k,key,v)=>`<button class="fin-why"${finWhyAt('scen',key,s,k)}>${v}</button>`;
  const btn=(s,k,t)=>`<button class="hbtn${cur===s&&side===k?' primary':''}" style="padding:3px 9px;font-size:11px" onclick="finShow('${s.id}','${k}')"${cur===s&&side===k?' aria-current="true"':''}>${t}</button>`;
  $('fin-scen').innerHTML=`<table class="ws-t" style="font-size:12px"><tr><th>Scenario</th><th>PPA price, year 1</th><th>Average rate, years 1–5</th><th>Customer pays up front</th><th>Customer, total net</th>${npv?'<th>Customer NPV</th>':''}<th>Return (IRR)</th>${npv?'<th>Developer NPV</th>':''}<th>Show details</th></tr>`
    +list.map(s=>{ const n=esc(s.name);
      if(s.need) return `<tr><td>${n}</td><td colspan="${npv?8:6}" style="color:var(--muted)">${s.need}</td></tr>`;
      const buy=!s.ppa, noCost=buy&&!(a.cost>0), k=buy?'host':'dev', r=buy?null:finAvgRate(a,s);
      return '<tr>'+td(n)+td(buy?'—':why(s,'host','price',_fmtC(s.ppa.price))+(s.solved?' <small>solved</small>':''))+td(buy?'—':why(s,'host','rate',_fmtC(r.after))+` <small>was ${_fmtC(r.before)}${r.n<5?`, ${r.years}`:''}</small>`)
        +td(noCost?'Enter a build cost':_fmt$(s.host.start?-s.host.start:0))+td(noCost?'—':why(s,'host','total',_fmt$(last(s.host)))+` <small>${s.host.rows.length} yrs</small>`)+(npv?td(noCost?'—':why(s,'host','npv',_fmt$(s.hostNpv))):'')
        +td(noCost?'—':!buy&&!s.dev?'Enter a build cost':why(s,k,'irr',s.irr==null?(s.mixed?'Unclear':'None'):`<b>${_fmtP(s.irr)}</b>`)+` <small>${buy?'owner':'developer'}</small>`)+(npv?td(s.dev?why(s,'dev','npv',_fmt$(s.devNpv)):'—'):'')+td(buy?btn(s,'host','Owner'):btn(s,'host','Customer')+(s.dev?' '+btn(s,'dev','Developer'):''))+'</tr>'; }).join('')+'</table>'
    +`<div class="cnote" style="font-size:11px">Click an underlined figure to see how it was worked out. Totals${npv?', NPV':''} and returns are ${a.owner==='biz'?'after income tax and incentives':'after incentives'}; the average rate is before tax.${npv?` NPV is at ${a.disc}% a year.`:' Enter a discount rate to see net present values.'}</div>`;
}

// The parts behind the scenario on screen; totals and returns are in the table above
function finCards(){
  const {a,E,s,side,L}=_finRes, y1=L.rows[0], N=L.rows.length, dev=side==='dev', own=!s.ppa, T=dev?a.dev.tx:a.tx, cost=own?a.cost:a.dev.cost+a.dev.upfront, has=cost>0, need='Enter it in the main inputs', out=[];
  const card=(key,l,v,t)=>out.push(`<button class="summary-card"${finWhyAt('cards',key,s,side)}><div class="s-label">${l}</div><div class="s-val">${v}</div><div class="s-sub" style="font-size:11px">${t}</div></button>`), per=v=>`${(y1.kwh?v/y1.kwh*100:0).toFixed(1)}¢ per kWh of solar`;
  $('fin-viewing').textContent=s.name+(own?'':dev?', developer\'s side':', customer\'s side');
  const bills=()=>card('bill','Bill savings, year 1',_fmt$(y1.save),`From ${_fmt$(E.before.total)} to ${_fmt$(E.after.total)}. ${per(y1.save)}`), ppa=l=>card('price',l+', year 1',_fmt$(Math.abs(y1.ppa)),`${_fmtC(s.ppa.price)} per kWh${s.ppa.esc?`, ${s.ppa.esc>0?'rising':'falling'} ${+(Math.abs(s.ppa.esc)*100).toFixed(2)}% a year`:''}`);
  if(own||dev){
    if(has||dev) card('cost','Build cost',has?_fmt$(cost):'—',L.borrowed?`${_fmt$(L.borrowed)} borrowed, ${_fmt$(-L.start)} own money`:'Before incentives');
    else out.push(`<div class="summary-card"><div class="s-label">Build cost</div><div class="s-val">—</div><div class="s-sub" style="font-size:11px">${need}</div></div>`);
    if(own) bills(); else ppa('PPA income');
    if(has&&(T.owner==='biz'||T.owner==='exempt')) card('credit','Federal tax credit',_fmt$(T.credit),T.credit>0?`${+(T.credit/(own?a.cost:a.dev.cost)*100).toFixed(1)}% of build cost${T.owner==='exempt'?', paid in cash':''}`:'The credit rate is 0%');
  }else{
    bills(); ppa('PPA payments'); const net=y1.save+y1.ppa+y1.srec, bad=L.rows.find(r=>r.y>1&&(r.y<=s.ppa.term||s.ppa.end==='renew')&&r.save+r.ppa+r.srec<0);
    card('net','Net savings, year 1',_fmt$(net),`${(net/E.before.total*100).toFixed(1)}% of the old bill${a.tx.tax?', before tax':''}${net>=0&&bad?`. Costs more than it saves in year ${bad.y}`:''}`);
  }
  if(a.sr.id!=='none'&&(own||dev||y1.srec)) card('srec',a.sr.id==='smart'?'SMART income, year 1':'Solar credits, year 1',_fmt$(y1.srec),dev&&s.srecTo==='host'?'Kept by the customer':per(y1.srec));
  if(L.borrowed) card('loan','Loan payments, year 1',_fmt$(-(y1.principal+y1.interest)),`${a.loan.years} years at ${+(a.loan.rate*100).toFixed(2)}%`);
  if((own||dev)&&has){ const pay=finPayback(L.flows); card('payback','Payback',pay==null?'None':pay.toFixed(1)+' years',pay==null?`Not within ${N} years`:'After incentives'+(T.tax?' and taxes':'')); }
  $('fin-cards').innerHTML=out.join('');
}

// ── Cash flow by year, month or day ──────────────────────────────────────────
const finLabels=(s,side)=>({save:'Bill savings',saveE:'Energy savings',saveD:'Demand and other savings',ppa:side==='dev'?'PPA income':'PPA payments',srec:'Solar credits',om:'Upkeep',other:'Other yearly costs',credit:'Tax credit',grant:'Grants',buy:side==='dev'?'Sale of the system':'Buyout',principal:'Loan principal',interest:'Loan interest',tax:'Income tax',net:'Net'});
const finYearName=y=>y+(gv('fin-service')?` (${_finRes.a.sr.yr0+y-1})`:'');
// Columns and rows for one level. col: {label, f: row → value, d: decimals (0 = kWh)}; src: [[row name, row]]
function finTable(level,y){
  const {E,s,side,L}=_finRes, lab=finLabels(s,side), lines=FIN_LINES.filter(k=>L.m[k].some(v=>v)), bill=side!=='dev', col=[], src=[], add=(label,f,d)=>col.push({label,f,d});
  if(level==='year'){
    add('Solar kWh',r=>r.kwh,0); if(bill){ add('Bill without solar',r=>r.before); add('Bill with solar',r=>r.after); }
    lines.filter(k=>!(bill&&k==='save')).forEach(k=>add(lab[k],r=>r[k])); add('Net',r=>r.net); add('Running total',r=>r.cum);
    L.rows.forEach(r=>src.push([finYearName(r.y),r]));
  }else if(level==='month'){
    add('Solar kWh',r=>r.Y.m.kwh[r.m],0); if(bill){ add('Bill without solar',r=>r.Y.m.before[r.m]); add('Bill with solar',r=>r.Y.m.before[r.m]-L.m.save[r.t]); }
    lines.filter(k=>!(bill&&k==='save')).forEach(k=>add(lab[k],r=>L.m[k][r.t])); add('Net',r=>L.m.net[r.t]);
    for(const Y of E.years.slice(0,L.rows.length)) if(!y||Y.y===y) for(let m=0;m<12;m++) src.push([AN_MONTHS[m]+(y?'':', year '+finYearName(Y.y)),{Y,m,t:(Y.y-1)*12+m}]);
  }else{
    const D=finDays(E,L,y);
    add('Solar kWh',r=>r.solar,0); add('Used on site kWh',r=>r.used,0); add('Exported kWh',r=>r.out,0); add('Bought from grid kWh',r=>r.in,0); if(D.some(r=>r.lost>0.01)) add('Curtailed kWh',r=>r.lost,0);
    lines.flatMap(k=>k==='save'?['saveE','saveD']:[k]).forEach(k=>add(lab[k],r=>r[k],2)); add('Net',r=>r.net,2);
    D.forEach(r=>src.push([AN_MONTHS[r.m]+' '+r.d,r]));
  }
  return {col,src};
}
function finFlow(){
  if(!_finRes) return;
  const {a,s,side,L}=_finRes, level=gv('fin-level')||'year', sel=$('fin-year'), show=!!s.ppa||a.cost>0; $('fin-flow-card').style.display=show?'':'none'; if(!show) return;
  const keep=sel.value||'1';
  sel.innerHTML=(level==='month'?'<option value="0">All years</option>':'')+L.rows.map(r=>`<option value="${r.y}">Year ${finYearName(r.y)}</option>`).join(''); sel.style.display=level==='year'?'none':'';
  sel.value=[...sel.options].some(o=>o.value===keep)?keep:'1';
  const y=+sel.value, T=finTable(level,y), start=c=>c.label==='Net'||c.label==='Running total', show1=(c,v)=>`<td>${c.d===0?_fmtN(v):_fmt$(v,c.d||0)}</td>`;
  $('fin-flow-title').textContent='Cash flow: '+s.name+(s.ppa?side==='dev'?', developer':', customer':'');
  $('fin-flow').innerHTML=`<table class="ws-t"><tr><th>${level==='day'?'Day':level==='month'?'Month':'Year'}</th>${T.col.map(c=>`<th>${c.label}</th>`).join('')}</tr>`
    +(level==='year'?`<tr><td>0</td>${T.col.map(c=>`<td>${start(c)?_fmt$(L.start):''}</td>`).join('')}</tr>`:'')
    +T.src.map(([n,r])=>`<tr><td>${n}</td>${T.col.map(c=>show1(c,c.f(r))).join('')}</tr>`).join('')
    +(level==='year'?'':`<tr class="sum"><td>Total</td>${T.col.map(c=>show1(c,T.src.reduce((q,[,r])=>q+c.f(r),0))).join('')}</tr>`)+'</table>';
  $('fin-flow-note').textContent=[L.m.tax.some(v=>v>0)&&'Income tax above zero is tax saved.',level!=='year'&&'The tax credit, grants, taxes and any buyout fall in December.',
    level==='day'&&"A month's energy savings are shared between its days by the energy solar saved; demand savings and yearly costs are spread evenly. Days add up to the month."].filter(Boolean).join(' ');
  // Year-end items would dwarf everything else, so the monthly and daily charts leave them out
  const op=r=>['save','ppa','srec','om','other'].reduce((q,k)=>q+(level==='day'?r[k]:L.m[k][r.t]),0);
  const data=level==='year'?[L.start,...L.rows.map(r=>r.cum)]:T.src.map(([,r])=>op(r)), labels=level==='year'?data.map((_,i)=>i):T.src.map(r=>r[0]);
  finChart('fin-chart-flow',{labels,datasets:[{label:level==='year'?'Running total':'Before year-end items and loan payments',data,backgroundColor:c=>c.raw<0?'#f5a742':'#4fd98e'}]},level!=='year',c=>(level==='year'?'Year ':'')+c[0].label);
}
function finCsvText(all){
  const {a,E,s,side,L}=_finRes, level=all?'day':gv('fin-level')||'year', y=+$('fin-year').value, q=v=>/[",]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v, num=v=>+v.toFixed(level==='day'?4:2), start=k=>k==='Net'||k==='Running total';
  let lines;
  if(all){
    const lab=finLabels(s,side), money=['saveE','saveD',...FIN_LINES.filter(k=>k!=='save'),'net'], en=[['solar','Solar kWh'],['used','Used on site kWh'],['out','Exported kWh'],['in','Bought from grid kWh'],['lost','Curtailed kWh']];
    lines=[['Year','Month','Day',...en.map(e=>e[1]),...money.map(k=>lab[k]+' $')].map(q).join(','),['0','','',...en.map(()=>''),...money.map(k=>k==='net'?num(L.start):'')].join(',')];
    for(let k=1;k<=L.rows.length;k++) for(const r of finDays(E,L,k)) lines.push([k,r.m+1,r.d,...en.map(e=>num(r[e[0]])),...money.map(x=>num(r[x]))].join(','));
  }else{
    const T=finTable(level,y); lines=[[level==='day'?'Day':level==='month'?'Month':'Year',...T.col.map(c=>c.label+(c.d===0?'':' $'))].map(q).join(',')];
    if(level==='year') lines.push(['0',...T.col.map(c=>start(c.label)?num(L.start):'')].join(','));
    T.src.forEach(([n,r])=>lines.push([q(String(n)),...T.col.map(c=>num(c.f(r)))].join(',')));
  }
  return {text:lines.join('\n')+'\n',name:[gv('projName')||'project',s.name,s.ppa?side==='dev'?'developer':'customer':'',all?'daily all years':{year:'yearly',month:'monthly',day:'daily year '+y}[level]].filter(Boolean).join(' ').replace(/[^a-z0-9]+/gi,'_')+'.csv'};
}
function finCsv(all){
  if(!_finRes) return; const f=finCsvText(all), el=document.createElement('a');
  el.href=URL.createObjectURL(new Blob([f.text],{type:'text/csv'})); el.download=f.name; el.click(); setTimeout(()=>URL.revokeObjectURL(el.href),2000);
}

// Developer's yearly return if the price and the build cost come out differently
function finGrid(){
  const {a,list,s:cur}=_finRes, s=cur.ppa&&cur.dev?cur:list.find(x=>x.dev); $('fin-grid-card').style.display=s?'':'none'; if(!s) return;
  const step=_finCap(anNum('fin-gridStep',10),1,40)/100, k=[-2,-1,0,1,2].map(i=>1+i*step), p0=s.ppa.price, c0=a.dev.cost, kw=a.P.pvKw*1000, goal=s.target;
  $('fin-grid').innerHTML=`<table class="ws-t ws-main"><tr><th>${esc(s.name)}</th>${k.map(m=>`<th>${_fmtC(p0*m)}</th>`).join('')}</tr>`+k.map(n=>{
    const cost=c0*n, T=finDevTax(a,cost);
    return `<tr><td>$${(cost/kw).toFixed(2)}/W</td>`+k.map(m=>{
      const flows=finLedger(s.E,{...s.F,cost,credit:T.credit,grant:T.grant,tax:T.tax,ppa:{...s.ppa,price:p0*m}}).flows, irr=finIrr(flows), mid=Math.abs(m-1)+Math.abs(n-1)<1e-9;
      return `<td style="${irr!=null&&goal>0&&irr>=goal-1e-6?'color:var(--green);':''}${mid?'font-weight:700;text-decoration:underline':''}">${irr==null?(finTurns(flows)>1?'Unclear':'None'):_fmtP(irr)}</td>`; }).join('')+'</tr>'; }).join('')
    +`</table><div class="cnote" style="font-size:11px">PPA price in year 1 across, build cost down. Underlined: this offer.${goal>0?` Green: reaches the ${+(goal*100).toFixed(2)}% target.`:''}</div>`;
}

// Each year's income tax, step by step
function finTaxTable(){
  const {a,s,side,L}=_finRes, dev=side==='dev', T=dev?a.dev.tx:a.tx, X=T.tax, own=!s.ppa||dev, pc=v=>+(v*100).toFixed(3)+'%', out=[];
  if(X){
    const lab=finLabels(s,side), l=['save','ppa','srec','grant','om','other','interest','buy'].filter(k=>(k!=='buy'||dev)&&L.rows.some(r=>r[k]));
    out.push(`<table class="ws-t"><tr><th>Income tax by year</th>${l.map(k=>`<th>${lab[k]}</th>`).join('')}<th>State depreciation</th><th>State tax, ${pc(X.state)}</th><th>Federal depreciation</th><th>Federal tax, ${pc(X.fed)}</th><th>Total tax</th></tr>`
      +L.rows.map(r=>`<tr><td>${finYearName(r.y)}</td>${l.map(k=>`<td>${_fmt$(r[k])}</td>`).join('')}<td>${_fmt$(-r.depS)}</td><td>${_fmt$(r.taxS)}</td><td>${_fmt$(-r.dep)}</td><td>${_fmt$(-r.tax-r.taxS)}</td><td>${_fmt$(-r.tax)}</td></tr>`).join('')+'</table>'
      +`<div class="cnote" style="font-size:11px">${side==='dev'?'':'Lower bills mean smaller deductions, so savings are taxed. '}State tax is deducted before federal tax. ${L.basis>0?`Depreciation is on ${_fmt$(L.basis)}${T.credit&&own?`: the cost less ${pc(X.cut)} of the credit`:''}. `:''}Negative tax is tax saved.</div>`);
  }
  $('fin-tax-card').style.display=out.length?'':'none'; $('fin-tax').innerHTML=out.join('');
}

// ── Every figure used ────────────────────────────────────────────────────────
// Groups of {l:label, id:input it belongs to | path:place in the data (also: second place with the same value), v:automatic value, u:unit, src}
function finFigures(a){
  const X=a.X, R=a.R, P=FIN_PRICES, got=k=>P.got&&P.got[k]?'updated '+_finDate(P.got[k]):'', out=[], hand='checked '+_finDate(FIN_INC.checked), G=(title,rows)=>out.push({title,rows:rows.filter(Boolean)});
  const inp=(l,id,v,u,src)=>({l,id,v,u,src}), fig=(l,path,v,u,src)=>({l,path,v,u,src}), eia=_finLink(FIN_SRC.eia,'EIA'), st=FIN_ST_NAME[X.st]||X.st||'State';
  G('Long-term assumptions',[
    inp('Utility price rise','fin-esc',X.esc,'% a year',X.hist?`${st} average ${X.hist.from}–${X.hist.to}, ${eia}, ${got('states')}`:'No state history yet'),
    inp('Upkeep','fin-om',X.om,'$/kW DC a year',P.bench?`${_finLink(FIN_SRC.atb,'NREL benchmark')} ${P.bench.edition}, in today's dollars, ${got('bench')}`:''),
    inp('Upkeep rise','fin-omRise',X.omRise,'% a year',P.cpi?`Inflation ${P.cpi.from}–${P.cpi.to}, ${_finLink(FIN_SRC.cpi,'BLS')}, ${got('cpi')}`:''),
    inp('Solar output loss','fin-degr',0.5,'% a year','Common planning value'), inp('Years modeled','fin-years',25,'years','Your choice')]);
  if(a.owner!=='off') G('Taxes and credit',[
    inp('Tax credit rate','finItc',0,'%','Your input. The figures below are the rules it is checked against'),
    inp('Federal income tax','fin-fedTax',X.itc.fedTax,'%','Federal law, '+hand), inp('State income tax','fin-stTax',X.stTax||0,'%',X.stTax!=null?`${st} top rate ${P.tax.year}, ${_finLink(FIN_SRC.tax,'Tax Foundation')}, ${got('tax')}`:'No state yet'),
    ...[['full','Credit, full rate','%'],['base','Credit, lower rate','%'],['addFull','Each bonus, full rate','points'],['addBase','Each bonus, lower rate','points'],['smallKw','Full rate without wage rules, under','kW AC'],['solarStartBy','Solar must start construction by','date'],['solarServiceBy','or be in service by','date'],['foreignFrom','Foreign-content rule applies from','date'],['cut','Share of credit taken off depreciation','%'],['bonus','First-year write-off','%']]
      .map(([k,l,u])=>fig(l,'itc.'+k,X.itc[k],u,`${_finLink(X.itc.src,'Section 48E')} and related law, ${hand}`))]);
  const s=a.sr, prog=(id,p)=>[fig(p.name+' market price',`srec.${id}.price`,p.price,'$/MWh',`${_finLink(FIN_SRC.gats,'PJM GATS')} average, ${p.asOf}${p.times?`, × ${p.times}`:''}, ${got('srec')}`),
    ...Object.entries(p.ceiling||{}).filter(([y])=>+y>=s.yr0-1||+y===Math.max(...Object.keys(p.ceiling))).map(([y,v])=>fig(`${p.name} penalty, ${y}`,`srec.${id}.ceiling.${y}`,v,'$/MWh',`${_finLink(p.law,'State law')}, ${hand}`))];
  if(s.P) G('Solar credits',[...prog(s.id,s.P),...(s.P.then?prog(s.P.then,X.srec[s.P.then]):[])]);
  else if(s.id==='smart'){
    const ys=Object.keys(X.smart.years).map(Number), y=Math.max(...ys.filter(v=>v<=finSvcYear()),Math.min(...ys)), S=X.smart.years[y], bi=S.base.findIndex(b=>a.acKw<=b[0]), key=finSmartKey(R), src=`${_finLink(X.smart.law,'State program')}, ${hand}`, si=gv('fin-smartSite'), bu=gv('fin-smartBuyer'), at='smart.years.'+y;
    G('SMART, '+y,a.acKw<=25?[fig('Flat payment',at+'.flat',S.flat,'$/kWh',src)]:[bi>=0&&fig('Base payment',`${at}.base.${bi}.1`,S.base[bi][1],'$/kWh',src),fig('Extra for location',`${at}.site.${si}`,S.site[si],'$/kWh',src),fig('Extra for who uses it',`${at}.buyer.${bu}`,S.buyer[bu],'$/kWh',src),S.value[key]!=null&&fig('Value of energy, '+key,`${at}.value.${key}`,S.value[key],'$/kWh',src)]);
  }
  if(R.gs2){
    const g=R.G, src=`${_finLink(GS2.src,'Dominion tariff')} ${_finDate(g.start)}`, f=(l,p,v,u)=>fig(l,'gs2.'+p,v,u,src);
    G('Dominion GS-2 prices',[f('Customer charge','customer',g.customer,'$/30 days'),f('Distribution, non-demand','nonDemand.dist',g.nonDemand.dist,'$/kWh'),f('Generation, non-demand, Jun–Sep','nonDemand.genSummer',g.nonDemand.genSummer,'$/kWh'),f('Generation, non-demand, Oct–May','nonDemand.genOther',g.nonDemand.genOther,'$/kWh'),f('Transmission, non-demand','nonDemand.trans',g.nonDemand.trans,'$/kWh'),
      f('Distribution demand','demand.distKw',g.demand.distKw,'$/kW'),f('Distribution, demand bills','demand.dist',g.demand.dist,'$/kWh'),f('Generation demand, Jun–Sep','demand.genKwSummer',g.demand.genKwSummer,'$/kW'),f('Generation demand, Oct–May','demand.genKwOther',g.demand.genKwOther,'$/kW'),
      ...g.demand.gen.map((v,i)=>f('Generation, '+['first 150 kWh/kW','second 150','third 150','the rest'][i],'demand.gen.'+i,v,'$/kWh')),f('Transmission demand','demand.transKw',g.demand.transKw,'$/kW'),...g.useTax.map((v,i)=>f('Consumption tax, '+['first 2,500 kWh','to 50,000 kWh','the rest'][i],'useTax.'+i,v,'$/kWh')),f('Minimum, non-demand from 50 kW','minPerKw',g.minPerKw,'$/kW')]);
    G('Dominion riders',g.riders.flatMap(([n,d,c,e,k,sw],i)=>{
      const h=`Filed exhibit ${_finDate(g.riderDate)}, in effect ${d}`, at=`gs2.riders.${i}.`, base=FIN_INC.gs2.riders[i];
      if(base[2]===base[3]&&!base[4]) return [{...fig(n,at+2,c,'¢/kWh',h),also:at+3}];
      return [fig(n+', non-demand bills',at+2,c,'¢/kWh',h),base[3]>0&&fig(n+', demand bills'+(sw?' to 50% load factor':''),at+3,e,'¢/kWh',h),base[4]>0&&fig(n+', demand bills'+(sw?' above 50% load factor':''),at+4,k,'$/kW',h)];
    }));
  }else if(R.id!=='own'){
    const pre='rate:'+R.id+'.', src=`${_finLink(R.src,'Utility tariff')} via OpenEI, ${_finDate(R.start)}`, f=(l,p,v,u)=>fig(l,pre+p,v,u,src);
    const many=(name,k,t,u)=>(t||[]).flatMap((tiers,i)=>(tiers||[]).flatMap((x,j)=>{ const l=name+(t.length>1?`, period ${i+1}`:'')+(tiers.length>1?`, block ${j+1}`:''), at=`${k}.${i}.${j}.`; return [f(l,at+'rate',x.rate,u),x.adj!=null&&f(l+', adjustments',at+'adj',x.adj,u)]; }));
    G(_finName(R),[R.fixed!=null&&f('Fixed charge','fixed',R.fixed,R.fixedUnit||'$/month'),R.min!=null&&f('Minimum bill','min',R.min,R.minUnit||'$/month'),...many('Energy','en',R.en,'$/kWh'),...many('Demand','flat',R.flat,'$/kW'),...many('Demand by time','dem',R.dem,'$/kW')]);
  }else G('My own prices',[inp('Energy','fin-ownKwh',0,'¢/kWh','Your input'),inp('Demand','fin-ownKw',0,'$/kW','Your input'),inp('Fixed','fin-ownFixed',0,'$/month','Your input')]);
  if(X.avg) G('For checking only',[{l:`${siteUtil().name}, average ${finIsHome()?'residential':'business'} price`,v:X.avg,u:'¢/kWh',src:`${eia} Form 861, ${P.utils.year}, ${got('utils')}`}]);
  return out;
}
function finGo(id){ const el=$(id); if(id==='finItc'&&$('fin-body').style.display==='none') toggleSec('fin-body','fin-arrow'); el.scrollIntoView({block:'center'}); el.focus(); }
function finFigs(){
  if(!_finRes||!$('fin-figs-card').open) return;
  const box=$('fin-figs'), at=document.activeElement, key=box.contains(at)?at.dataset.fig:'', show=v=>v==null?'':typeof v==='string'?_finDay(v):String(+(+v).toFixed(6)).replace('-','−');
  box.innerHTML=finFigures(_finRes.a).map(g=>`<table class="ws-t" style="margin-top:14px"><tr><th style="width:34%">${esc(g.title)}</th><th style="width:18%">In use</th><th style="width:150px">Your value</th><th>Source</th></tr>`+g.rows.map(r=>{
    const mine=r.id?gv(r.id):r.path in _finOv?String(_finOv[r.path]):'', date=typeof r.v==='string', now=mine!==''&&!date?+mine:mine||r.v, changed=mine!==''&&mine!==String(r.id?r.v:'');
    const box=`data-fig="${escAttr(r.path||'')}"${r.also?` data-also="${r.also}"`:''}`;
    return `<tr><td style="white-space:normal">${esc(r.l)}</td><td${changed?' style="color:var(--accent)"':''}>${show(now)} <small>${date?'':r.u}</small></td><td>${r.id?`<a href="#" onclick="finGo('${r.id}');return false" style="color:var(--accent)">Change input</a>`:r.path?`<input type="${date?'date':'number'}" step="any" ${box} value="${escAttr(mine)}" placeholder="Automatic" aria-label="${escAttr(r.l)}" onchange="finOverride(this)" style="width:130px">`:''}</td><td style="white-space:normal;color:var(--muted)">${r.src||''}</td></tr>`; }).join('')+'</table>').join('');
  if(key){ const el=[...box.querySelectorAll('input')].find(i=>i.dataset.fig===key); if(el) el.focus(); }
}
$('fin-figs-card').addEventListener('toggle',finFigs);

function finChart(id,data,legend,title){
  if(typeof Chart==='undefined') return; // the tables hold the same numbers
  if(_finCharts[id]) _finCharts[id].destroy();
  const tick={color:'#7a84a0',font:{size:11}};
  _finCharts[id]=new Chart($(id).getContext('2d'),{type:'bar',data,options:{responsive:true,maintainAspectRatio:false,animation:false,
    plugins:{legend:{display:legend,labels:{...tick,boxWidth:12}},tooltip:{backgroundColor:'#1e2335',bodyColor:'#e8eaf0',titleColor:'#e8eaf0',callbacks:{label:c=>c.dataset.label+': '+_fmt$(c.parsed.y),...(title?{title}:{})}}},
    scales:{x:{ticks:{...tick,maxTicksLimit:26},grid:{display:false}},y:{ticks:{...tick,callback:v=>_fmt$(v)},grid:{color:'#2a3050'}}}}});
}

// The same load and solar on every schedule this customer could take
function finCompare(a){
  const home=finIsHome(), cur=finCurrent(), peaks=finMeter(a.load,FIN_BLANK).map(m=>m.kw), net=finSim(a,a.pv).gridNet;
  // On a delivery-only rate the added charge is the supply price, so it belongs only on other delivery-only rates
  const supply=!!(cur&&cur.service==='Delivery'&&a.opt.adder);
  const pool=_finList.filter(r=>_finHome(r)===home), fit=pool.filter(r=>finFits(r,peaks)), use=fit.filter(r=>r.service!=='Delivery'||supply).map(finRateWith);
  const rows=use.map(R=>{
    const o={...a.opt,adder:supply&&R.service!=='Delivery'?0:a.opt.adder};
    const b=finBill(R,a.load,{...o,export:'none',contractKw:0}).total, c=finBill(R,net,o).total; return {R,b,c,s:b-c};
  }).sort((x,y)=>x.c-y.c);
  $('fin-compare').innerHTML=rows.length?`<table class="ws-t"><tr><th>Rate</th><th>Prices from</th><th>Bill before</th><th>Bill after</th><th>Saved</th><th></th></tr>`
    +rows.map(({R,b,c,s})=>`<tr><td style="white-space:normal;min-width:220px">${esc(_finName(R))}</td><td>${R.gs2?_finDate(R.G.riderDate):_finEnded(R)?`<span style="color:#f5a742">ended ${_finDate(R.end)}</span>`:_finDate(R.start)}</td><td>${_fmt$(b)}</td><td>${_fmt$(c)}</td><td>${_fmt$(s)}</td><td>${cur&&cur.id===R.id?'<span style="color:var(--green)">In use</span>':`<button class="hbtn" style="padding:3px 10px;font-size:11px" onclick="finSetRate('${escAttr(R.id)}')">Use</button>`}</td></tr>`).join('')+'</table>'
    :'<div style="font-size:11px;color:var(--muted)">No rate in the list fits this load.</div>';
  const off=pool.length-fit.length, del=fit.length-use.length;
  $('fin-compare-note').textContent=[rows.length&&'Primary, high-voltage and transmission rates need service at that voltage.',off&&`${off} left out because the peak load is outside their kW range.`,
    del&&`${del} delivery-only left out: to compare those, choose one and enter a supply price as the added energy charge.`,
    finUtil()==='dom'&&!home&&'Dominion\'s other rates come from OpenEI with January 2026 riders. On GS-2 those riders are 3–4¢/kWh higher than in Dominion\'s November filing, so the others may look too expensive next to GS-2.'].filter(Boolean).join(' ');
}
