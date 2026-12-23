// Financial model: utility bills before and after solar, build cost, and cash flow.
// The bill calculation (first half) is plain functions with no page access; the second half draws the tab.
// Hourly solar, load, battery and export limit all come from the diagram and Load Analysis.

// ── Dominion Energy Virginia Schedule GS-2 ───────────────────────────────────
// Base charges: Schedule GS-2, effective 01-01-26. Riders: Dominion's filed Exhibit of Applicable Riders, 11-01-26.
// [name, effective, ¢/kWh on non-demand bills, ¢/kWh on demand bills, $/kW on demand bills, switches at 50% load factor]
// "Switches": on demand bills the ¢/kWh applies up to 50% load factor and the $/kW above it.
const GS2_RIDERS=[
  ['Fuel (A)','07-01-26',3.7648,3.7648,0,false],
  ['Deferred fuel cost','08-01-26',0.2901,0.2901,0,false],
  ['Transmission (T1)','09-01-26',2.9476,0,3.798,false],
  ['Offshore wind (OSW)','09-01-26',0.9231,0.9231,3.366,true],
  ['Renewable standard (RPS)','09-01-26',0.5520,0.5520,0,false],
  ['Clean energy (CE)','05-01-26',0.4480,0.4480,1.633,true],
  ['Generation (GEN)','04-01-26',0.4375,0.4375,1.581,true],
  ['Distribution (DIST)','06-01-26',0.4174,0,1.482,false],
  ['Nuclear life extension (SNA)','09-01-26',0.3674,0.3674,1.322,true],
  ['Coal ash closure (CCR)','01-01-26',0.1765,0.1765,0,false],
  ['Energy efficiency (C4A)','09-01-26',0.0967,0.0967,0,false],
  ['Environmental (E)','11-01-26',0.0618,0.0618,0.222,true],
  ['Chesterfield plant (CERC)','03-01-26',0.0574,0.0574,0.208,true],
  ['Peak shaving (C1A)','09-01-26',0.0335,0.0335,0,false],
  ['Universal service (PIPP)','11-01-26',0.0158,0.0158,0,false],
  ['Small modular reactor (SMR)','09-01-26',0.0130,0.0130,0.046,true],
  ['Sales and use tax surcharge','01-01-26',0.0712,0.0712,0,false],
];
const GS2={id:'va-gs2',util:'Dominion Energy Virginia',name:'GS-2 Intermediate General Service',sector:'Commercial',service:'Bundled',
  start:'2026-01-01',end:'',kwMin:30,kwMax:500,gs2:true,src:'https://www.dominionenergy.com/virginia/rates-and-tariffs/business-rates'};
const FIN_DAYS=[31,28,31,30,31,30,31,31,30,31,30,31];

// Split a quantity across price blocks [[top, price], …], the last top being Infinity
function finBlocks(qty,blocks){
  let left=qty,floor=0; const out=[];
  for(const [top,price] of blocks){
    const q=Math.min(left,Math.max(0,top-floor));
    if(q>0) out.push([q,price]);
    left-=q; floor=Math.max(floor,top);
    if(left<=1e-9) break;
  }
  return out;
}

// One GS-2 month. kwh = billed energy, kw = peak demand, contractKw = contract demand for parallel operation (0 = none)
function gs2Month(kwh,kw,days,summer,contractKw){
  const d=days/30, demand=kwh>200*kw, lines=[];
  const add=(label,qty,unit,rate)=>lines.push({label,qty,unit,rate,amt:qty*rate});
  const lf=kw>0?kwh/(days*24*kw):0;
  add('Basic customer charge',d,'× 30 days',31.90);
  if(!demand){
    add('Distribution',kwh,'kWh',0.035418);
    add('Generation, '+(summer?'Jun–Sep':'Oct–May'),kwh,'kWh',summer?0.030838:0.025627);
    add('Transmission',kwh,'kWh',0.01476);
  }else{
    const distKw=Math.max(kw,contractKw||0);
    add('Distribution demand'+(distKw>kw?' (contract)':''),distKw*d,'kW',4.963);
    add('Distribution',kwh,'kWh',0.000079);
    add('Generation demand, '+(summer?'Jun–Sep':'Oct–May'),kw*d,'kW',summer?1.803:0.588);
    const b=150*kw*d;
    finBlocks(kwh,[[b,0.039031],[2*b,0.021879],[3*b,0.009461],[Infinity,0.002301]]).forEach(([q,p],i)=>add('Generation, '+['first 150 kWh/kW','next 150','next 150','remainder'][i],q,'kWh',p));
    add('Transmission demand',kw*d,'kW',1.971);
  }
  for(const [name,,cNon,cDem,perKw,switches] of GS2_RIDERS){
    if(!demand) add(name,kwh,'kWh',cNon/100);
    else if(perKw&&(!switches||lf>0.5)) add(name,kw*d,'kW',perKw);
    else add(name,kwh,'kWh',cDem/100);
  }
  finBlocks(kwh,[[2500,0.001565],[50000,0.001055],[Infinity,0.000845]]).forEach(([q,p])=>add('Consumption tax',q,'kWh',p));
  // Minimum on non-demand bills once demand reaches 50 kW
  if(!demand&&kw>=50){
    const sum=lines.reduce((s,l)=>s+l.amt,0), min=4.39*kw*d;
    if(min>sum) lines.push({label:'Raised to the $4.39/kW minimum',qty:0,unit:'',rate:0,amt:min-sum});
  }
  return {lines,mode:demand?'Demand':'Non-demand'};
}

// ── Any OpenEI schedule ──────────────────────────────────────────────────────
const _finIdx=c=>parseInt(c,36);
const _finPer=(unit,days)=>unit==='$/day'?days:unit==='$/year'?1/12:1;
// Tiers → blocks for this month. Limits may be per kW of demand and/or per day.
function finTiers(tiers,kw,days){
  return tiers.map((t,i)=>[i===tiers.length-1||t.max==null?Infinity:t.max*(/\/kW/.test(t.unit||'')?kw:1)*(/daily/.test(t.unit||'')?days:1),t.rate+(t.adj||0)]);
}

// Hourly grid flow (+ import, − export) → what a meter would record each month for this schedule.
// Weekdays follow the load profile's calendar: hour 0 is a Monday.
function finMeter(net,R){
  const nE=R.gs2?1:R.en.length, nD=R.dem?R.dem.length:0, out=[]; let h=0;
  for(let m=0;m<12;m++){
    const M={days:FIN_DAYS[m],kw:0,imp:new Array(nE).fill(0),exp:new Array(nE).fill(0),kwD:new Array(nD).fill(0)};
    for(let d=0;d<FIN_DAYS[m];d++){
      const dow=(h/24+1)%7, wk=dow>=1&&dow<=5;
      const eS=R.gs2?null:(wk?R.enWk:R.enWe), dS=nD?(wk?R.demWk:R.demWe):null;
      for(let hr=0;hr<24;hr++,h++){
        const g=net[h], at=m*24+hr, p=eS?_finIdx(eS[at]):0;
        if(g>=0) M.imp[p]+=g; else M.exp[p]-=g;
        if(g>M.kw) M.kw=g;
        if(dS){ const q=_finIdx(dS[at]); if(g>M.kwD[q]) M.kwD[q]=g; }
      }
    }
    out.push(M);
  }
  return out;
}

// Twelve monthly bills.
// opt.export: 'net' = exported kWh offset imported kWh in the same time-of-use period, extra carries forward;
//             'credit' = exports paid at opt.credit $/kWh;  'none' = exports earn nothing.
// opt.adder = extra $/kWh (supply contract, local tax); opt.contractKw = GS-2 contract demand; opt.bank = kWh carried in.
function finBill(R,net,opt){
  const meter=finMeter(net,R), nE=meter[0].imp.length;
  const bank0=(opt.bank&&opt.bank.length===nE)?opt.bank.slice():new Array(nE).fill(0);
  let bank=bank0, total=0; const billed=new Array(nE).fill(0);
  const months=meter.map((M,m)=>{
    const kwh=M.imp.map((imp,p)=>{
      if(opt.export!=='net') return imp;
      const n=imp-M.exp[p];
      if(n<=0){ bank[p]-=n; return 0; }
      const use=Math.min(bank[p],n); bank[p]-=use; return n-use;
    });
    kwh.forEach((k,p)=>billed[p]+=k);
    const sum=kwh.reduce((a,b)=>a+b,0);
    let lines=[],mode='';
    const add=(label,qty,unit,rate)=>{ if(qty&&rate) lines.push({label,qty,unit,rate,amt:qty*rate}); };
    if(R.gs2){ const g=gs2Month(sum,M.kw,M.days,m>=5&&m<=8,opt.contractKw); lines=g.lines; mode=g.mode; }
    else{
      if(R.fixed) add('Fixed charge',_finPer(R.fixedUnit,M.days),R.fixedUnit==='$/day'?'days':'month',R.fixed);
      if(R.flat) finBlocks(M.kw,finTiers(R.flat[_finIdx(R.flatM[m])]||[],0,M.days)).forEach(([q,p])=>add('Demand',q,'kW',p));
      if(R.dem) M.kwD.forEach((k,q)=>finBlocks(k,finTiers(R.dem[q],0,M.days)).forEach(([x,p])=>add('Demand, period '+(q+1),x,'kW',p)));
      kwh.forEach((k,p)=>finBlocks(k,finTiers(R.en[p],M.kw,M.days)).forEach(([q,r])=>add('Energy'+(nE>1?', period '+(p+1):''),q,'kWh',r)));
    }
    if(opt.adder) add('Added energy charge',sum,'kWh',opt.adder);
    let amt=lines.reduce((s,l)=>s+l.amt,0);
    if(R.min){ const min=R.min*_finPer(R.minUnit,M.days); if(min>amt){ lines.push({label:'Raised to the minimum bill',qty:0,unit:'',rate:0,amt:min-amt}); amt=min; } }
    if(opt.export==='credit'&&opt.credit){ const x=M.exp.reduce((a,b)=>a+b,0); if(x){ lines.push({label:'Export credit',qty:x,unit:'kWh',rate:-opt.credit,amt:-x*opt.credit}); amt-=x*opt.credit; } }
    total+=amt;
    return {kwh:sum,imp:M.imp.reduce((a,b)=>a+b,0),exp:M.exp.reduce((a,b)=>a+b,0),kw:M.kw,mode,lines,total:amt};
  });
  // Year end: credits carry over up to the kWh billed this year (Dominion's net-metering rule); the rest is settled at opt.credit
  let settled=0;
  if(opt.export==='net') bank=bank.map((b,p)=>{ const keep=Math.min(b,billed[p]); settled+=b-keep; return keep; });
  const settle=settled*(opt.credit||0);
  return {months,total:total-settle,settled,settle,bank};
}

// flows[0] is the build cost (negative); null when there is no sensible answer
function finIrr(flows){
  const npv=r=>flows.reduce((s,f,y)=>s+f/Math.pow(1+r,y),0);
  if(!(flows[0]<0)||npv(-0.95)<0||npv(5)>0) return null;
  let lo=-0.95,hi=5; for(let i=0;i<80;i++){ const mid=(lo+hi)/2; if(npv(mid)>0) lo=mid; else hi=mid; }
  return (lo+hi)/2;
}
function finPayback(flows){
  let c=flows[0]; if(c>=0) return 0;
  for(let y=1;y<flows.length;y++){ if(c+flows[y]>=0) return y-1+(-c/flows[y]); c+=flows[y]; }
  return null;
}
const finSim=(a,pv)=>simulate(pv,a.load,a.exportKw,a.batt?a.batt.kw:0,a.batt?a.batt.kwh:0,a.batt?a.batt.rte:1);

// ── Federal tax credit (section 48E) ─────────────────────────────────────────
// p: {start,service ('YYYY-MM-DD'), acKw, wage, domestic, community, foreignOk, storage} → {pct, notes[]}
// Law read at law.cornell.edu/uscode/text/26/48E and /45Y; foreign-content rule in section 7701(a)(51)–(52).
function finCredit(p){
  const none=t=>({pct:0,notes:[t]}), notes=[], small=p.acKw<1000, yr=+p.start.slice(0,4);
  if(p.service<p.start) return none('The in-service date is before the construction start.');
  if(p.start>'2025-12-31'&&!p.foreignOk) return none('No credit: construction starting after 2025 must pass the foreign-content rule.');
  let share=1;
  if(p.storage){
    share=yr<=2033?1:yr===2034?0.75:yr===2035?0.5:0;
    if(!share) return none('No credit: it ends for storage starting construction after 2035.');
    if(share<1) notes.push(`Reduced to ${share*100}% for storage starting in ${yr}.`);
  }else if(p.start>'2026-07-04'){
    if(p.service>'2027-12-31') return none('No credit: solar starting construction after July 4, 2026 must be in service by the end of 2027.');
    notes.push('Must be in service by December 31, 2027.');
  }else if(+p.service.slice(0,4)>yr+4) notes.push(`More than four years after the start year, so the IRS may ask for proof of continuous work.`);
  const full=small||p.wage;
  notes.push(small?'Under 1 MW AC, so the full rate applies.':full?'Full rate because wage and apprenticeship rules are met.':'1 MW AC or more without the wage and apprenticeship rules: one fifth of the full rate.');
  return {pct:((full?30:6)+(p.domestic?(full?10:2):0)+(p.community?(full?10:2):0))*share,notes};
}
// Share of the credit paid in cash to an owner that pays no income tax (section 6417; 45Y(g)(12))
const finDirectPay=p=>p.acKw<1000||p.domestic?1:({2024:0.9,2025:0.85})[+p.start.slice(0,4)]??(p.start<'2024'?1:0);

// 5-year depreciation, half-year rule: double declining balance, switching to straight line
function finMacrs(){
  const out=[]; let left=1;
  for(let y=0;y<6;y++){ const life=5-Math.max(0,y-0.5), d=y===5?left:Math.min(left,Math.max(left*0.4,left/life)*(y===0?0.5:1)); out.push(d); left-=d; }
  return out;
}

// ── Solar credit income ──────────────────────────────────────────────────────
function finCeiling(P,year){
  const ys=Object.keys(P.ceiling).map(Number), last=Math.max(...ys);
  const v=P.ceiling[Math.max(...ys.filter(y=>y<=year),Math.min(...ys))];
  return v*(P.grow&&year>last?Math.pow(1+P.grow,year-last):1);
}
// $/MWh for each year. Today's price keeps its share of the state's ceiling as the ceiling falls, and never rises above today's price.
// o: {price,yr0 (first full year),years,drop (extra yearly fall, 0–1),after (program that takes over once P.term ends)}
function finSrecPrices(P,o){
  const k=Math.min(1,o.price/finCeiling(P,P.baseYear));
  return Array.from({length:o.years},(_,i)=>{
    const y=o.yr0+i, lapsed=P.term&&i>=P.term; if(lapsed&&!o.after) return 0;
    return Math.min(o.price,k*finCeiling(lapsed?o.after:P,y))*Math.pow(1-(o.drop||0),i);
  });
}
// Massachusetts SMART payment, $/kWh of all solar. key = rate class (and zone), e.g. "G-2 WCMA"
function finSmart(S,o){
  const Y=S.years[o.year<=2026?2026:2027];
  if(o.acKw<=25) return {rate:Y.flat,why:`flat ${Y.flat.toFixed(2)}`};
  if(o.acKw>S.maxKw) return {rate:0,why:'over the 5 MW limit'};
  const value=Y.value[o.key]; if(value==null) return null;
  const base=Y.base.find(b=>o.acKw<=b[0])[1], add=Y.site[o.site]+Y.buyer[o.buyer];
  return {rate:Math.max(0,base+add-value),why:`base ${base.toFixed(4)} + extras ${add.toFixed(2)} − value of energy ${value.toFixed(4)}`};
}

// a: {R,pv,load,exportKw,batt:{kw,kwh,rte}|null,opt,cost,years,degr,esc,om,omKw,
//     srec:[$/kWh of solar by year], credit:$, grant:$, tax:{fed,state,fedDep[],stateDep[]}|null} → year-by-year results.
// Every year is re-simulated with that year's solar output, so demand and price-block effects are not scaled guesses.
// tax: a business. Lower bills mean smaller deductions, so savings, solar credits and grants are taxed; upkeep and depreciation are deducted.
// The depreciable amount is the cost less half the federal credit. Deductions are used in the year they arise.
function finRun(a){
  const before=finBill(a.R,a.load,{...a.opt,contractKw:0,export:'none'}), rows=[], flows=[-(a.cost||0)], basis=(a.cost||0)-(a.credit||0)/2;
  let bank=null, first=null, cum=flows[0];
  for(let y=1;y<=a.years;y++){
    const f=Math.pow(1-a.degr,y-1), g=Math.pow(1+a.esc,y-1), pv=y===1?a.pv:a.pv.map(v=>v*f), sim=finSim(a,pv);
    const after=finBill(a.R,sim.gridNet,{...a.opt,bank}); bank=after.bank;
    if(y===1) first=after;
    const om=a.om*a.omKw, save=(before.total-after.total)*g, once=y===1?1:0;
    const kwh=pv.reduce((s,v,i)=>s+v-sim.curtail[i],0), srec=kwh*((a.srec&&a.srec[y-1])||0), credit=once*(a.credit||0), grant=once*(a.grant||0);
    let tax=0, dep=0;
    if(a.tax){
      const inc=save+srec+grant-om; dep=basis*(a.tax.fedDep[y-1]||0);
      const st=a.tax.state*(inc-basis*(a.tax.stateDep[y-1]||0)); tax=st+a.tax.fed*(inc-dep-st);
    }
    const r={y,before:before.total*g,after:after.total*g,save,kwh,srec,om,credit,grant,dep,tax,net:save+srec+grant+credit-om-tax};
    cum+=r.net; r.cum=cum; rows.push(r); flows.push(r.net);
  }
  return {before,after:first,rows,flows,basis};
}

// ── Page ─────────────────────────────────────────────────────────────────────
const FIN_UTILS={dom:/dominion|virginia e|vepco/i,pepdc:/pepco|potomac/i,pepmd:/pepco|potomac/i,bge:/bge|baltimore/i,smeco:/smeco|southern maryland/i,ngma:/national ?grid|massachusetts e/i};
const FIN_STATE={dom:'VA',pepdc:'DC',pepmd:'MD',bge:'MD',smeco:'MD',ngma:'MA'}, FIN_ST_NAME={VA:'Virginia',DC:'DC',MD:'Maryland',MA:'Massachusetts',PA:'Pennsylvania',NJ:'New Jersey'};
const FIN_AREA={dom:[37.7,-77.6,175],pepdc:[38.9,-77.03,30],pepmd:[38.95,-76.95,40],bge:[39.3,-76.65,55],smeco:[38.45,-76.75,50],ngma:[42.2,-71.6,110]}; // center and reach, miles
let _finRate='va-gs2';   // chosen schedule (kept in the project so results stay the same when the database changes)
let _finList=[], _finListKey='', _finListSeq=0, _finT=null, _finCharts={}, _finView=0, _finRes=null;
const _finLive={};       // utility name → schedules fetched this session
const _fmt$=(v,d=0)=>(v<0&&+v.toFixed(d)!==0?'−$':'$')+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const _fmtN=(v,d=0)=>v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const _finDate=s=>s?new Date(s+'T12:00:00').toLocaleDateString('en-US',{month:'short',year:'numeric'}):'';
const _finToday=()=>new Date().toISOString().slice(0,10);
const _finEnded=r=>!!r.end&&r.end<_finToday();
const _finHome=r=>/^Res/.test(r.sector);
const _finName=r=>r.name+(r.service==='Delivery'?' (delivery only)':r.service==='Delivery with Standard Offer'?' (with utility supply)':'');
const finActive=()=>$('tab-finance').classList.contains('active');
const finUtil=()=>gv('fin-utility')||'dom';
const finKwDc=()=>parseFloat(gv('an-pvKw'))||0;
const FIN_ALWAYS='0'.repeat(288);

function finCurrent(){
  if(finUtil()==='own') return {id:'own',util:'',name:'My own prices',sector:'',service:'Bundled',start:'',end:'',fixed:anNum('fin-ownFixed',0),fixedUnit:'$/month',
    flat:[[{rate:anNum('fin-ownKw',0)}]],flatM:'0'.repeat(12),en:[[{rate:anNum('fin-ownKwh',0)/100}]],enWk:FIN_ALWAYS,enWe:FIN_ALWAYS};
  return _finRate==='va-gs2'?GS2:_finRate;
}
// Stand-in for reading inputs and monthly peaks while no rate is chosen
const FIN_BLANK={en:[[{rate:0}]],enWk:FIN_ALWAYS,enWe:FIN_ALWAYS};

// Build cost and the flat price each appear in two places; both edit the same number
function finCostChanged(from){ const v=$(from).value; ['finCostW','fin-costW'].forEach(id=>{ if(id!==from) $(id).value=v; }); }
function finOwnRateChanged(from){ const v=$(from).value; ['an-rate','fin-ownKwh'].forEach(id=>{ if(id!==from) $(id).value=v; }); }

function finSync(){
  const kw=finKwDc(), w=parseFloat(gv('finCostW')), t=w>0&&kw>0?`${_fmt$(w*kw*1000)} for ${_fmtN(kw,1)} kW DC`:'';
  ['fin-side-total','fin-cost-total'].forEach(id=>{ $(id).textContent=t; });
}
function finChanged(ms=350){ // called on every input change and after a project loads
  finSync();
  if(!finActive()) return;
  clearTimeout(_finT); _finT=setTimeout(renderFinance,ms);
}

// Saved copy for the listed utilities; live lookup for any other
async function finLoadList(){
  const util=finUtil(), other=(gv('fin-other')||'').trim(), key=util==='other'?'other:'+other:util, st=$('fin-list-status');
  if(key===_finListKey) return;
  const seq=++_finListSeq;
  const done=(list,msg)=>{ if(seq!==_finListSeq) return; _finList=list; _finListKey=msg?'':key; st.textContent=msg||''; finFillRates(); };
  if(util==='own') return done([],'');
  st.textContent='Loading rates…';
  try{
    await _loadScript('data/rates.js');
    if(!$('fin-util-names').options.length) $('fin-util-names').innerHTML=FIN_RATES.utilities.map(u=>`<option value="${escAttr(u)}">`).join('');
  }catch(e){ if(util!=='other') return done(util==='dom'?[GS2]:[],'The saved rate list could not load.'); }
  if(util!=='other'){
    let list=FIN_RATES.rates[util]||[];
    // OpenEI stores GS-2 as two unrelated schedules, without the monthly switch between them
    if(util==='dom') list=[GS2,...list.filter(r=>!/^GS-2 (Non-)?Demand$/.test(r.name))];
    return done(list,'');
  }
  if(!other) return done([],'Type a utility name and pick it from the list.');
  if(_finLive[other]) return done(_finLive[other],'');
  try{
    const resp=await fetch('/api/rates?utility='+encodeURIComponent(other));
    let data=null; try{ data=await resp.json(); }catch(_){}
    if(!resp.ok||!data||!data.rates) throw new Error((data&&data.error)||'Live rate lookup only works on the deployed site');
    if(data.rates.length){ _finLive[other]=data.rates; idbPut('rates_'+other,data.rates).catch(()=>{}); } // kept for working offline
    done(data.rates,data.rates.length?'':'OpenEI has no current rates for this utility. Use "My own prices" instead.');
  }catch(e){
    const kept=await idbGet('rates_'+other).catch(()=>null);
    if(kept) return done(_finLive[other]=kept,'');
    done([],(e instanceof TypeError?'Looking up another utility needs an internet connection the first time':e.message)+'.');
  }
}
function finFillRates(){
  const home=gv('fin-sector')==='res', sel=$('fin-rate'), cur=_finRate==='va-gs2'?GS2:_finRate;
  const list=_finList.filter(r=>_finHome(r)===home), has=cur&&list.some(r=>r.id===cur.id);
  const opt=r=>`<option value="${escAttr(r.id)}">${esc(_finName(r))}${_finEnded(r)?' — ended '+_finDate(r.end):''}</option>`;
  sel.innerHTML='<option value="">Choose a rate…</option>'+(cur&&!has?opt(cur):'')+list.map(opt).join('');
  sel.value=cur?cur.id:'';
}
function finUtilChanged(){
  _finRate=finUtil()==='dom'?'va-gs2':null; _finListKey=''; _finList=[];
  if(finUtil()==='dom') $('fin-sector').value='biz';
  finFillRates(); finChanged(0); saveState();
}
function finSetRate(id){
  if(id==='va-gs2') _finRate=id;
  else _finRate=_finList.find(r=>r.id===id)||(_finRate&&_finRate.id===id?_finRate:null);
  finFillRates(); finChanged(0); saveState();
}
// A project was opened or reset; saved = the project's stored state, if any
function finRestore(saved){
  if(saved) document.querySelectorAll('[id^="fin"]').forEach(el=>{ // projects from before this tab: defaults, not the last project's numbers
    if(!/^(INPUT|SELECT)$/.test(el.tagName)||saved[el.id]!==undefined) return;
    if(el.type==='checkbox') el.checked=el.defaultChecked;
    else if(el.tagName==='SELECT') el.selectedIndex=Math.max(0,[...el.options].findIndex(o=>o.defaultSelected)); else el.value=el.id==='fin-ownKwh'?gv('an-rate'):el.defaultValue;
  });
  _finRate=saved&&saved.__finRate!==undefined?saved.__finRate:finUtil()==='dom'?'va-gs2':null;
  _finListKey=''; _finList=[]; _finRes=null; finFillRates(); finSync();
}

const finState=()=>FIN_STATE[finUtil()]||gv('fin-state');
// Which solar credit program applies: the one chosen, or the usual one for this state, size and in-service date
function finSrecId(acKw){
  const id=gv('fin-srec'); if(id!=='auto') return id;
  const st=finState(), svc=gv('fin-service'), C=FIN_INC.srec.mdc;
  if(st==='VA') return acKw<=1000?'vad':'vag';
  if(st==='MD') return svc>=C.from&&svc<C.before&&acKw<=C.maxMw*1000?'mdc':'md';
  return {DC:'dc',PA:'pa',MA:'smart'}[st]||'none';
}
// National Grid value-of-energy key from the chosen schedule, e.g. "G-2 Demand WCMA Load Zone" → "G-2 WCMA"
function finSmartKey(R){
  const c=/^(R-[12]|G-[123])\b/.exec(R&&R.name||''), z=/\b(NEMA|SEMA|WCMA)\b/.exec(R&&R.name||'');
  return !c?'':/^G-[23]/.test(c[1])?c[1]+' '+(z?z[1]:''):c[1];
}
// Solar credit income for each year, $/kWh, with the text that explains it
function finSrecInput(R,acKw,years){
  const id=finSrecId(acKw), svc=gv('fin-service'), typed=parseFloat(gv('fin-srecPrice')), fee=1-Math.min(100,Math.max(0,anNum('fin-srecFee',0)))/100;
  // First full year on: a system in service by June counts that year as year 1
  const yr0=svc?+svc.slice(0,4)+(svc.slice(5,7)>'06'?1:0):new Date().getFullYear()+1;
  const paid=anNum('fin-srecYears',99), cut=list=>list.map((v,i)=>i<paid?v*fee:0);
  if(id==='none') return {id,list:[],info:'No program counted.',name:''};
  if(id==='own') return {id,name:'Fixed-price contract',list:cut(new Array(years).fill((typed||0)/1000)),info:typed>0?'':'Enter the contract price below.'};
  if(id==='smart'){
    const S=FIN_INC.smart, year=svc?+svc.slice(0,4):yr0, q=typed>=0?{rate:typed/1000,why:'typed in'}:finSmart(S,{acKw,year,key:finSmartKey(R),site:gv('fin-smartSite'),buyer:gv('fin-smartBuyer')});
    if(!q) return {id,name:S.name,list:[],info:'Choose a National Grid G-1, G-2, G-3, R-1 or R-2 rate, or type the SMART payment below.'};
    return {id,name:S.name,list:cut(Array.from({length:years},(_,i)=>i<S.term?q.rate:0)),info:`${S.name}: ${(q.rate*100).toFixed(2)}¢ per kWh of solar for ${S.term} years (${q.why}).`};
  }
  const P=FIN_INC.srec[id], price=typed>=0?typed:P.price, list=finSrecPrices(P,{price,yr0,years,drop:anNum('fin-srecDrop',0)/100,after:P.then&&FIN_INC.srec[P.then]});
  return {id,name:P.name,P,yr0,list:cut(list.map(v=>v/1000)),
    info:`${P.name}. Market price ${_fmt$(P.price,2)} (${P.asOf}). Used here: ${_fmt$(list[0],2)} in ${yr0}${years>1?`, ${_fmt$(list[years-1],2)} by ${yr0+years-1}`:''}. The price follows the penalty suppliers pay instead of buying credits (${_fmt$(finCeiling(P,yr0),2)} in ${yr0}) down, but is never raised above today's.`};
}
// Credit, depreciation and tax inputs
function finTaxInput(a){
  const owner=gv('fin-owner'), start=gv('fin-start'), service=gv('fin-service'), typed=parseFloat(gv('fin-itc')), grant=owner==='off'?0:Math.max(0,anNum('fin-grant',0));
  const batt=a.batt?Math.min(a.cost,Math.max(0,anNum('fin-battCost',0))):0, solar=a.cost-batt, t={owner,batt,grant,credit:0,parts:[],notes:[],tax:null};
  if(owner==='biz'||owner==='exempt'){
    const dated=start&&service, base={start,service,wage:gc('fin-wage'),domestic:gc('fin-domestic'),community:gc('fin-community'),foreignOk:gc('fin-foreign')};
    if(!dated&&!(typed>=0)) t.notes.push('Enter both dates to include the credit.');
    else for(const [name,amt,acKw,storage] of [['Solar',solar,a.acKw,false],['Battery',batt,a.batt?a.batt.kw:0,true]]){
      if(storage&&!batt) continue;
      const p={...base,acKw,storage}, c=typed>=0?{pct:typed,notes:['Rate typed in.']}:finCredit(p), pay=owner==='exempt'&&dated?finDirectPay(p):1;
      t.parts.push({name,amt,pct:c.pct,pay}); t.credit+=amt*c.pct/100*pay;
      t.notes.push(...c.notes.map(n=>batt?name+': '+n:n));
      if(pay<1&&c.pct) t.notes.push(`${name}: a nonprofit or government gets ${pay*100}% of the credit in cash at this size without enough US-made content.`);
    }
    // A tax-exempt grant plus the cash credit may not add up to more than the cost (Treas. Reg. 1.6417-2(c)(3))
    if(owner==='exempt'&&t.credit>0&&t.credit+grant>a.cost){ t.credit=Math.max(0,a.cost-grant); t.notes.push('Limited so grants plus credit do not exceed the cost.'); }
  }
  if(owner==='biz'){
    const st=parseFloat(gv('fin-stTax')), sched=id=>gv(id)==='bonus'?[1]:gv(id)==='macrs'?finMacrs():[];
    t.tax={fed:anNum('fin-fedTax',21)/100,state:(st>=0?st:FIN_INC.stateTax[finState()]||0)/100,fedDep:sched('fin-dep'),stateDep:sched('fin-stDep')};
  }
  return t;
}
function finPriceHistory(){
  const st=finState(), l=st&&FIN_PRICES[gv('fin-sector')==='res'?'res':'biz'][st], n=l?l.length-1:0;
  return n&&l[0]&&l[n]?{st,n,rise:Math.pow(l[n]/l[0],1/n)-1}:null;
}

function finUi(R){
  const u=finUtil(), show=(id,on)=>{ $(id).style.display=on?'':'none'; };
  show('fin-other-row',u==='other'); show('fin-own-row',u==='own'); show('fin-rate-row',u!=='own');
  show('fin-contract-row',!!(R&&R.gs2));
  const ex=gv('fin-export');
  $('fin-credit-label').textContent=ex==='net'?'Paid for credits left at year end (¢/kWh)':'Paid for exports (¢/kWh)';
  show('fin-credit-row',ex!=='none');
  const owner=gv('fin-owner'), dc=finKwDc(), ac=dc/(parseFloat(gv('an-dcAc'))||1.2), st=finState(), home=gv('fin-sector')==='res', hasB=gc('hasBatt');
  const battKw=hasB?(parseFloat(gv('battKw'))||0)*Math.max(1,parseInt(gv('battQty'))||1):0;
  show('fin-state-row',u==='other'||u==='own');
  show('fin-tax-rows',owner==='biz'||owner==='exempt'); show('fin-biz-rows',owner==='biz'); show('fin-grant-row',owner!=='off');
  show('fin-wage-row',ac>=1000||battKw>=1000); show('fin-battCost-row',hasB);
  show('fin-home-note',owner==='home');
  $('fin-stTax').placeholder=FIN_INC.stateTax[st]!=null?`${FIN_INC.stateTax[st]} (${st})`:'0';
  const id=finSrecId(ac), prog=FIN_INC.srec[id];
  show('fin-smart-rows',id==='smart'); show('fin-srecPrice-row',id!=='none'); show('fin-srecDrop-row',!!prog);
  $('fin-srecPrice-label').textContent=prog?'Price today ($ per MWh)':'Price ($ per MWh of solar)';
  $('fin-srecPrice').placeholder=prog?`${prog.price} (${prog.asOf})`:id==='smart'?'Automatic':'Enter a price';
  const cr=!home&&(FIN_INC.cost[st]||[]).find(c=>dc<=c[0]);
  $('fin-cost-ref').innerHTML=cr?`${FIN_ST_NAME[st]} business projects this size cost $${cr[1].toFixed(2)}–${cr[3].toFixed(2)}/W, middle $${cr[2].toFixed(2)} (${cr[4]} built 2021–2023, <a href="${FIN_INC.cost.src}" target="_blank" rel="noopener" style="color:var(--accent)">Berkeley Lab ↗</a>)`:'';
  const H=finPriceHistory();
  $('fin-esc-ref').textContent=H?`${FIN_ST_NAME[st]} ${home?'residential':'business'} prices rose ${(H.rise*100).toFixed(1)}% a year, ${FIN_PRICES.years[0]}–${FIN_PRICES.years[H.n]} (EIA)`:'';
  $('fin-rate-info').innerHTML=!R||u==='own'?'':[R.start&&'In effect '+_finDate(R.start)+(R.end?' to '+_finDate(R.end):''),R.gs2&&'riders Nov 2026',
    /^https?:/.test(R.src||'')&&`<a href="${escAttr(R.src)}" target="_blank" rel="noopener" style="color:var(--accent)">utility source ↗</a>`].filter(Boolean).join(' · ');
}

// Peak months decide which schedules a customer can be on
function finFits(R,peaks){
  if(R.gs2) return peaks.filter(k=>k>=30).length>=3&&peaks.filter(k=>k>=500).length<=2;
  const k=Math.max(...peaks); return !(R.kwMin!=null&&k<R.kwMin)&&!(R.kwMax!=null&&k>R.kwMax);
}
function finInputs(R){
  const P=anProfiles(); if(!P.load) return null;
  const qty=Math.max(1,parseInt(gv('battQty'))||1), usable=(parseFloat(gv('battKwh'))||0)*qty*((parseFloat(gv('battSocMax'))||90)-anNum('battSocMin',10))/100;
  const pct=(id,d)=>anNum(id,d)/100;
  const a={P,R,pv:P.pv,load:P.load,exportKw:anExportLimitKw(),acKw:P.pvKw/P.dcAcRatio,
    batt:gc('hasBatt')&&usable>0?{kw:(parseFloat(gv('battKw'))||0)*qty,kwh:usable,rte:pct('an-rte',90)||0.9}:null,
    opt:{export:gv('fin-export'),credit:pct('fin-credit',0),adder:pct('fin-adder',0),contractKw:anNum('fin-contract',0)},
    cost:Math.max(0,anNum('finCostW',0))*P.pvKw*1000, years:Math.min(40,Math.max(1,Math.round(anNum('fin-years',25)))),
    degr:Math.min(0.2,Math.max(0,pct('fin-degr',0.5))), esc:pct('fin-esc',0), om:anNum('fin-om',0), omKw:P.pvKw};
  a.sr=finSrecInput(R,a.acKw,a.years); a.srec=a.sr.list;
  a.tx=finTaxInput(a); a.credit=a.tx.credit; a.grant=a.tx.grant; a.tax=a.tx.tax;
  return a;
}

function finWarnings(a,r){
  const R=a.R,w=[],u=finUtil(),un=(gv('utilityName')||'').trim(),peaks=r.before.months.map(m=>m.kw),peak=Math.max(...peaks);
  const home=gv('fin-sector')==='res', dates=[gv('fin-start'),gv('fin-service')];
  if(a.P.pvKind==='clear') w.push('Solar output is a rough estimate with no cloudy days, which overstates how much solar lowers peak demand. No saved weather fits this location and array type; fetch PVWatts on the Load Analysis tab.');
  if(FIN_AREA[u]){
    const [la,lo,reach]=FIN_AREA[u], lat=anNum('an-lat',39.9), lon=anNum('an-lon',-75.2);
    if(milesBetween(lat,lon,la,lo)>reach) w.push(`The site location (${lat}, ${lon}) is outside this utility's area. Set the latitude and longitude on the Load Analysis tab so the solar output is right.`);
  }
  const avg=FIN_INC.utilAvg[home?'res':'biz'][u], got=r.before.total/anSum(a.load)*100;
  if(avg&&R.service!=='Delivery'&&(got<avg*0.6||got>avg*2)) w.push(`The bill before solar works out to ${got.toFixed(1)}¢/kWh, but this utility's ${home?'homes':'businesses'} paid ${avg.toFixed(1)}¢ on average in ${FIN_INC.utilAvg.year}. Check the rate and the load.`);
  const T=a.tx, Q=a.sr, q=Q.P;
  if(T.credit>0){
    if(dates[0]>'2025-12-31'&&gc('fin-foreign')) w.push('The tax credit counts on the equipment passing the foreign-content rule. Get written certification from the module, inverter and battery suppliers.');
    if(dates[0]&&dates[0]<='2026-07-04'&&dates[1]>'2027-12-31') w.push('The credit depends on proving construction began by July 4, 2026. Keep records of the physical work or the 5% spent.');
    if(a.batt&&!T.batt) w.push("The battery's cost is not split out, so the solar rules and deadline are applied to all of it.");
  }
  if(a.tax&&a.cost>0){
    w.push('Taxes assume the business has enough other income to use the credit and deductions right away.');
    if(gv('fin-stDep')==='bonus') w.push('Many states do not allow the first-year write-off. Confirm it for this state.');
  }
  if(q&&q.maxMw&&a.acKw>q.maxMw*1000) w.push(`${Q.name} is limited to systems up to ${q.maxMw} MW AC.`);
  if(Q.id==='mdc') w.push(`Maryland Certified SRECs need state approval and have a capacity cap that is filling up. Above 20 kW the system must be on a roof, canopy, brownfield or similar, or part of net metering up to 2 MW${a.acKw>1000?'; above 1 MW it must also pay prevailing wages':''}.`);
  if(Q.id==='mdc'&&dates[1]&&!(dates[1]>=q.from&&dates[1]<q.before)) w.push('Maryland Certified SRECs require an in-service date from July 1, 2024 to December 31, 2027.');
  if(Q.id==='smart') w.push('SMART pays only after the project is accepted, and each year has a capacity limit. The rate is set by the year it is accepted; this uses the in-service year.'+(a.batt?' The extra payment for a battery is not included.':''));
  if(!arrNs().some(n=>parseFloat(agv(n,'systemKw'))>0)) w.push(`No system size is entered on the diagram, so this uses ${_fmtN(a.P.pvKw,1)} kW.`);
  if(FIN_UTILS[u]&&un&&!FIN_UTILS[u].test(un)) w.push(`The diagram says the utility is ${un}, but this rate is from ${$('fin-utility').selectedOptions[0].text}.`);
  if(_finEnded(R)) w.push(`This rate ended ${_finDate(R.end)}. It is the newest version in the database; check the utility for current prices.`);
  else if(R.start&&Date.now()-new Date(R.start)>540*864e5) w.push(`This rate dates from ${_finDate(R.start)}. Check the utility for newer prices.`);
  if(R.service==='Delivery'&&!a.opt.adder) w.push('This rate covers delivery only. Enter the customer\'s supply price under "Added energy charge", or pick the version with utility supply.');
  if(R.sector&&!R.service) w.push('The database does not say whether this rate includes the energy supply. Check before comparing it with others.');
  if(R.sector&&!finFits(R,peaks)) w.push(`A ${_fmtN(peak)} kW peak load may not qualify for this rate (${R.kwMin!=null?R.kwMin:0} kW ${R.kwMax!=null?'to '+R.kwMax+' kW':'and up'}).`);
  if(R.skip) w.push('Not included in these bills: '+R.skip.join('; ')+'.');
  if(!R.gs2&&R.en.some(p=>p.some(t=>(t.adj||0)>=0.1))) w.push('The database adds more than 10¢/kWh of adjustments to this rate. Check it against a real bill; some entries contain mistakes.');
  if(a.batt){
    const gain=finBill(R,finSim({...a,batt:null},a.pv).gridNet,a.opt).total-r.after.total;
    w.push(`The battery changes the year 1 bill by ${_fmt$(-gain)}. Here it only stores solar that would otherwise be curtailed; using it to cut peak demand is not modeled yet.`);
  }
  if(R.gs2){
    if(!a.opt.contractKw) w.push('GS-2 bills distribution demand on a contracted kW when a customer takes parallel-operation service. Ask Dominion whether that applies to this project, then enter it under "Contract demand".');
    if(peak>=500) w.push('GS-2 sets a 12-month minimum demand once demand reaches 500 kW. That is not included.');
    if(a.opt.export==='net'){
      const y=anSum(a.pv)/anSum(a.load);
      if(y>1.5) w.push(`Solar is ${_fmtN(y*100)}% of annual use. Dominion limits net metering to 150%.`);
      if(a.P.pvKw/a.P.dcAcRatio>3000) w.push('Dominion limits non-residential net metering to 3 MW.');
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
  _finView=+m; if(!_finRes) return;
  $('fin-bills').innerHTML=finBillCard('Before solar, '+AN_MONTHS[_finView],_finRes.before.months[_finView])+finBillCard('After solar, '+AN_MONTHS[_finView],_finRes.after.months[_finView]);
}

async function renderFinance(){
  const say=msg=>{ $('fin-msg').textContent=msg; $('fin-msg').style.display=msg?'':'none'; $('fin-results').style.display=msg?'none':'flex'; };
  finUi(finCurrent());
  await Promise.all([finLoadList(),anLoadWeather()]);
  if(!finActive()) return;
  const R=finCurrent(), own=finUtil()==='own'; finUi(R);
  _finRes=null; $('fin-compare-card').style.display=own?'none':'';
  try{
    const a=finInputs(R);
    if(!a){ $('fin-compare-card').style.display='none'; $('fin-basis').innerHTML=''; say('Upload an hourly load file on the Load Analysis tab, or pick a load type there.'); return; }
    const P=a.P, annPv=anSum(P.pv), annLoad=anSum(P.load);
    $('fin-itc-info').innerHTML=a.tx.notes.map(esc).join('<br>');
    $('fin-srec-info').textContent=a.sr.info;
    $('fin-itc').placeholder=a.tx.parts.length?`Automatic: ${[...new Set(a.tx.parts.map(p=>+p.pct.toFixed(1)))].join(' and ')}`:'Automatic';
    $('fin-basis').innerHTML=`<div>Solar: <b>${_fmtN(P.pvKw,1)} kW DC</b>, ${_fmtN(annPv/1000,1)} MWh a year<br><span style="color:var(--muted)">${esc(P.pvSrc)}</span></div>
      <div>Load: <b>${_fmtN(annLoad/1000,1)} MWh a year</b>, ${_fmtN(P.load.reduce((m,v)=>Math.max(m,v),0))} kW peak</div>
      <div>Battery: <b>${a.batt?`${_fmtN(a.batt.kw)} kW, ${_fmtN(a.batt.kwh)} kWh usable`:'none'}</b></div>
      <div>Export limit: <b>${a.exportKw===Infinity?'none':a.exportKw<0?`must import ${-a.exportKw} kW`:a.exportKw+' kW'}</b></div>`;
    if(!own) finCompare(a);
    if(!R){ say(_finList.length?'Choose a rate schedule, or press Use on one below.':'Choose a utility and a rate on the left.'); return; }
    const r=finRun(a); _finRes=r; say('');
    const pay=finPayback(r.flows), irr=finIrr(r.flows), last=r.rows[r.rows.length-1], disc=parseFloat(gv('fin-disc')), hasCost=a.cost>0;
    const card=(l,v,s)=>`<div class="summary-card"><div class="s-label">${l}</div><div class="s-val">${v}</div><div class="s-sub" style="font-size:11px">${s}</div></div>`;
    const save=r.before.total-r.after.total, need='Enter a build cost';
    const T=a.tx, y1=r.rows[0], extras=[T.credit>0&&'tax credit',a.tax&&'taxes',a.srec.some(v=>v>0)&&'solar credits',T.grant>0&&'grants'].filter(Boolean);
    const after=extras.length?'After '+(extras.length>1?extras.slice(0,-1).join(', ')+' and '+extras[extras.length-1]:extras[0]):'Before incentives and taxes';
    $('fin-cards').innerHTML=card('Build cost',hasCost?_fmt$(a.cost):'—',hasCost?`$${(+gv('finCostW')).toFixed(2)}/W, before incentives`:need)
      +card('Bill before solar',_fmt$(r.before.total),`${(r.before.total/annLoad*100).toFixed(1)}¢ per kWh on average`)
      +card('Bill after solar',_fmt$(r.after.total),'Year 1')
      +card('Bill savings',_fmt$(save),`${(save/annPv*100).toFixed(1)}¢ per kWh of solar, year 1`)
      +(T.owner==='biz'||T.owner==='exempt'?card('Federal tax credit',!hasCost?'—':_fmt$(T.credit),!hasCost?need:T.credit>0?`${+(T.credit/a.cost*100).toFixed(1)}% of cost${T.owner==='exempt'?', paid in cash':''}`:!T.parts.length?'Enter the project dates':'Does not qualify'):'')
      +(a.sr.id!=='none'?card(a.sr.id==='smart'?'SMART income':'Solar credit income',_fmt$(y1.srec),`Year 1, ${(y1.kwh?y1.srec/y1.kwh*100:0).toFixed(1)}¢ per kWh of solar`):'')
      +card('Payback',hasCost?(pay==null?'None':pay.toFixed(1)+' years'):'—',hasCost?(pay==null?`Not within ${a.years} years`:after):need)
      +card(`${a.years}-year net`,hasCost?_fmt$(last.cum):'—',hasCost?(irr!=null?`${(irr*100).toFixed(1)}% a year return (IRR)`:last.cum>0?'Return above 500% a year':'No positive return'):need)
      +(hasCost&&disc>0?card('Net present value',_fmt$(r.flows.reduce((s,f,y)=>s+f/Math.pow(1+disc/100,y),0)),`At ${disc}% a year`):'');
    finTaxTable(a,r);
    const warn=finWarnings(a,r);
    $('fin-warn-card').style.display=warn.length?'':'none';
    $('fin-warn').innerHTML=warn.map(t=>`<li>${esc(t)}</li>`).join('');
    const gs2=!!R.gs2, B=r.before.months, A=r.after.months, S=(x,k)=>x.reduce((s,m)=>s+m[k],0), td=v=>`<td>${v}</td>`;
    $('fin-months').innerHTML=`<table class="ws-t"><tr><th>Month</th><th>kWh before</th><th>kW before</th>${gs2?'<th>Billing</th>':''}<th>Bill before</th><th>kWh after</th><th>kW after</th>${gs2?'<th>Billing</th>':''}<th>Bill after</th><th>Saved</th></tr>`
      +B.map((b,i)=>'<tr>'+td(AN_MONTHS[i])+td(_fmtN(b.kwh))+td(_fmtN(b.kw,1))+(gs2?td(b.mode):'')+td(_fmt$(b.total))+td(_fmtN(A[i].kwh))+td(_fmtN(A[i].kw,1))+(gs2?td(A[i].mode):'')+td(_fmt$(A[i].total))+td(_fmt$(b.total-A[i].total))+'</tr>').join('')
      +(r.after.settle?`<tr><td colspan="${gs2?8:6}">Payment for credits left at year end (${_fmtN(r.after.settled)} kWh)</td>${td(_fmt$(-r.after.settle))}${td(_fmt$(r.after.settle))}</tr>`:'')
      +'<tr class="sum">'+td('Year 1')+td(_fmtN(S(B,'kwh')))+td('')+(gs2?td(''):'')+td(_fmt$(r.before.total))+td(_fmtN(S(A,'kwh')))+td('')+(gs2?td(''):'')+td(_fmt$(r.after.total))+td(_fmt$(save))+'</tr></table>';
    const kept=r.after.bank.reduce((x,y)=>x+y,0);
    $('fin-months-note').textContent=(a.opt.export==='net'?'"kWh after" is what gets billed once exports are netted off and earlier credits are used. ':'')
      +(kept>1?`${_fmtN(kept)} kWh of credits carry into year 2. `:'')+(r.after.settled>1&&!r.after.settle?`${_fmtN(r.after.settled)} kWh of credits are left over at year end and earn nothing.`:'');
    $('fin-month').value=_finView; finShowMonth(_finView);
    const cols=[['Bill without solar','before'],['Bill with solar','after'],a.sr.id!=='none'&&['Solar credits','srec'],['Upkeep','om'],(T.credit||T.grant)&&['Tax credit and grants',x=>x.credit+x.grant],a.tax&&['Income tax','tax'],['Net','net'],['Running total','cum']].filter(Boolean);
    $('fin-flow').innerHTML='<table class="ws-t"><tr><th>Year</th>'+cols.map(c=>`<th>${c[0]}</th>`).join('')+'</tr><tr><td>0</td>'+'<td></td>'.repeat(cols.length-2)+td(_fmt$(-a.cost))+td(_fmt$(-a.cost))+'</tr>'
      +r.rows.map(x=>'<tr>'+td(x.y)+cols.map(c=>td(_fmt$(typeof c[1]==='string'?x[c[1]]:c[1](x)))).join('')+'</tr>').join('')+'</table>'+(a.tax?'<div class="cnote" style="font-size:11px">A negative income tax is tax saved.</div>':'');
    $('fin-riders-card').style.display=gs2?'':'none';
    if(gs2) $('fin-riders').innerHTML='<table class="ws-t"><tr><th>Rider</th><th>In effect</th><th>Non-demand bills</th><th>Demand bills</th></tr>'
      +GS2_RIDERS.map(([n,d,c,e,k,sw])=>'<tr>'+td(n)+td(d)+td(c.toFixed(4)+'¢/kWh')+td(sw?`${e.toFixed(4)}¢/kWh, or $${k.toFixed(3)}/kW above 50% load factor`:k?`$${k.toFixed(3)}/kW`:`${e.toFixed(4)}¢/kWh`)+'</tr>').join('')+'</table>';
    finDraw(r,a);
  }catch(e){ console.error(e); say('The model could not be calculated: '+e.message); }
}

// The credit, first-year tax and solar credit prices, step by step
function finTaxTable(a,r){
  const T=a.tx, y=r.rows[0], X=a.tax, row=(l,v,b)=>`<tr${b?' class="sum"':''}><td style="white-space:normal">${l}</td><td>${v}</td></tr>`, pc=v=>+(v*100).toFixed(3)+'%', out=[];
  if(T.parts.length&&a.cost>0) out.push('<table class="ws-t"><tr><th>Federal tax credit (48E)</th><th>Amount</th></tr>'+T.parts.map(p=>row(`${p.name}: ${_fmt$(p.amt)} × ${+p.pct.toFixed(2)}%${p.pay<1?` × ${p.pay*100}% paid in cash`:''}`,_fmt$(p.amt*p.pct/100*p.pay))).join('')+row('Credit, counted in year 1',_fmt$(T.credit),1)+'</table>');
  if(X){
    const sd=r.basis*(X.stateDep[0]||0), st=X.state*(y.save+y.srec+y.grant-y.om-sd), half=T.credit?' (cost less half the credit)':'';
    out.push('<table class="ws-t"><tr><th>Income tax, year 1</th><th>Amount</th></tr>'+row('Bill savings (smaller deduction)',_fmt$(y.save))+row('Solar credits',_fmt$(y.srec))+(y.grant?row('Grants',_fmt$(y.grant)):'')+row('Upkeep',_fmt$(-y.om))
      +row(`State depreciation: ${pc(X.stateDep[0]||0)} of ${_fmt$(r.basis)}${half}`,_fmt$(-sd))+row(`State tax at ${pc(X.state)}`,_fmt$(st))
      +row(`Federal depreciation: ${pc(X.fedDep[0]||0)} of ${_fmt$(r.basis)}`,_fmt$(-y.dep))+row(`Federal tax at ${pc(X.fed)}, after deducting state tax`,_fmt$(y.tax-st))+row(y.tax<0?'Tax saved in year 1':'Tax added in year 1',_fmt$(Math.abs(y.tax)),1)+'</table>');
  }
  if(a.sr.id!=='none'&&a.srec.length) out.push('<table class="ws-t"><tr><th>Year</th><th>Solar counted (MWh)</th><th>$ per MWh</th><th>Income</th></tr>'+r.rows.map((x,i)=>`<tr><td>${x.y}${a.sr.yr0?' ('+(a.sr.yr0+i)+')':''}</td><td>${_fmtN(x.kwh/1000,1)}</td><td>${_fmt$((a.srec[i]||0)*1000,2)}</td><td>${_fmt$(x.srec)}</td></tr>`).join('')+'</table>');
  const src=a.sr.P||(a.sr.id==='smart'?FIN_INC.smart:null), link=(u,t)=>`<a href="${escAttr(u)}" target="_blank" rel="noopener" style="color:var(--accent)">${t} ↗</a>`;
  $('fin-tax-card').style.display=out.length?'':'none';
  $('fin-tax').innerHTML=out.join('')+`<div class="cnote" style="font-size:11px">Rates and prices last checked ${_finDate(FIN_INC.checked)}. Sources: ${[link('https://www.law.cornell.edu/uscode/text/26/48E','tax credit law'),X&&link(FIN_INC.stateTaxSrc,'state tax rates'),src&&link(src.law,'program rules'),src&&link(src.market,a.sr.id==='smart'?'program page':'current prices')].filter(Boolean).join(' · ')}</div>`;
}

function finDraw(r,a){
  $('fin-flow-card').style.display=a.cost>0?'':'none';
  if(typeof Chart==='undefined') return; // offline: the tables hold the same numbers
  const make=(id,data,legend,title)=>{
    if(_finCharts[id]) _finCharts[id].destroy();
    const tick={color:'#7a84a0',font:{size:11}};
    _finCharts[id]=new Chart($(id).getContext('2d'),{type:'bar',data,options:{responsive:true,maintainAspectRatio:false,animation:false,
      plugins:{legend:{display:legend,labels:{...tick,boxWidth:12}},tooltip:{backgroundColor:'#1e2335',bodyColor:'#e8eaf0',titleColor:'#e8eaf0',callbacks:{label:c=>c.dataset.label+': '+_fmt$(c.parsed.y),...(title?{title}:{})}}},
      scales:{x:{ticks:tick,grid:{display:false}},y:{ticks:{...tick,callback:v=>_fmt$(v)},grid:{color:'#2a3050'}}}}});
  };
  make('fin-chart-bills',{labels:AN_MONTHS,datasets:[
    {label:'Before solar',data:r.before.months.map(m=>m.total),backgroundColor:'#5a6485'},
    {label:'After solar',data:r.after.months.map(m=>m.total),backgroundColor:'#4fd98e'}]},true);
  if(a.cost>0) make('fin-chart-flow',{labels:r.flows.map((_,y)=>y),datasets:[{label:'Running total',data:[-a.cost,...r.rows.map(x=>x.cum)],backgroundColor:c=>c.raw<0?'#f5a742':'#4fd98e'}]},false,c=>'Year '+c[0].label);
}

// The same load and solar on every schedule this customer could take
function finCompare(a){
  const home=gv('fin-sector')==='res', cur=finCurrent(), peaks=finMeter(a.load,FIN_BLANK).map(m=>m.kw), net=finSim(a,a.pv).gridNet;
  // On a delivery-only rate the added charge is the supply price, so it belongs only on other delivery-only rates
  const supply=!!(cur&&cur.service==='Delivery'&&a.opt.adder);
  const pool=_finList.filter(r=>_finHome(r)===home), fit=pool.filter(r=>finFits(r,peaks)), use=fit.filter(r=>r.service!=='Delivery'||supply);
  const rows=use.map(R=>{
    const o={...a.opt,adder:supply&&R.service!=='Delivery'?0:a.opt.adder};
    const b=finBill(R,a.load,{...o,export:'none',contractKw:0}).total, c=finBill(R,net,o).total; return {R,b,c,s:b-c};
  }).sort((x,y)=>x.c-y.c);
  $('fin-compare').innerHTML=rows.length?`<table class="ws-t"><tr><th>Rate</th><th>Prices from</th><th>Bill before</th><th>Bill after</th><th>Saved</th>${a.cost>0?'<th>Cost ÷ savings</th>':''}<th></th></tr>`
    +rows.map(({R,b,c,s})=>`<tr><td style="white-space:normal;min-width:220px">${esc(_finName(R))}</td><td>${R.gs2?'Nov 2026':_finEnded(R)?`<span style="color:#f5a742">ended ${_finDate(R.end)}</span>`:_finDate(R.start)}</td><td>${_fmt$(b)}</td><td>${_fmt$(c)}</td><td>${_fmt$(s)}</td>${a.cost>0?`<td>${s>0?(a.cost/s).toFixed(1)+' years':'—'}</td>`:''}<td>${cur&&cur.id===R.id?'<span style="color:var(--green)">In use</span>':`<button class="hbtn" style="padding:3px 10px;font-size:11px" onclick="finSetRate('${escAttr(R.id)}')">Use</button>`}</td></tr>`).join('')+'</table>'
    :`<div style="font-size:11px;color:var(--muted)">${_finList.length?'No rate in the list fits this load.':'No rates loaded.'}</div>`;
  const off=pool.length-fit.length, del=fit.length-use.length;
  $('fin-compare-note').textContent=[rows.length&&'Primary, high-voltage and transmission rates need service at that voltage.',off&&`${off} left out because the peak load is outside their kW range.`,
    del&&`${del} delivery-only left out: to compare those, choose one and enter a supply price as the added energy charge.`,
    finUtil()==='dom'&&!home&&'Dominion\'s other rates come from OpenEI with January 2026 riders. On GS-2 those riders are 3–4¢/kWh higher than in Dominion\'s November filing, so the others may look too expensive next to GS-2.'].filter(Boolean).join(' ');
}
