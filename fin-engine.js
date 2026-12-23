// Financial model calculations: utility bills, tax credit, solar credits and cash flows for a purchase, a loan or a PPA.
// Plain functions with no page access. Every price, rate and legal rule comes in as data (data/*.js), never written here.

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
// G = the prices, from data/incentives.js (gs2)
function gs2Month(kwh,kw,days,summer,contractKw,G){
  const d=days/30, demand=kwh>200*kw, lines=[];
  const add=(label,qty,unit,rate)=>lines.push({label,qty,unit,rate,amt:qty*rate});
  const lf=kw>0?kwh/(days*24*kw):0;
  add('Basic customer charge',d,'× 30 days',G.customer);
  if(!demand){
    add('Distribution',kwh,'kWh',G.nonDemand.dist);
    add('Generation, '+(summer?'Jun–Sep':'Oct–May'),kwh,'kWh',summer?G.nonDemand.genSummer:G.nonDemand.genOther);
    add('Transmission',kwh,'kWh',G.nonDemand.trans);
  }else{
    const distKw=Math.max(kw,contractKw||0);
    add('Distribution demand'+(distKw>kw?' (contract)':''),distKw*d,'kW',G.demand.distKw);
    add('Distribution',kwh,'kWh',G.demand.dist);
    add('Generation demand, '+(summer?'Jun–Sep':'Oct–May'),kw*d,'kW',summer?G.demand.genKwSummer:G.demand.genKwOther);
    const b=150*kw*d;
    finBlocks(kwh,G.demand.gen.map((p,i)=>[i<3?(i+1)*b:Infinity,p])).forEach(([q,p],i)=>add('Generation, '+['first 150 kWh/kW','next 150','next 150','remainder'][i],q,'kWh',p));
    add('Transmission demand',kw*d,'kW',G.demand.transKw);
  }
  for(const [name,,cNon,cDem,perKw,switches] of G.riders){
    if(!demand) add(name,kwh,'kWh',cNon/100);
    else if(perKw&&(!switches||lf>0.5)) add(name,kw*d,'kW',perKw);
    else add(name,kwh,'kWh',cDem/100);
  }
  finBlocks(kwh,[[2500,G.useTax[0]],[50000,G.useTax[1]],[Infinity,G.useTax[2]]]).forEach(([q,p])=>add('Consumption tax',q,'kWh',p));
  // Minimum on non-demand bills once demand reaches 50 kW
  if(!demand&&kw>=50){
    const sum=lines.reduce((s,l)=>s+l.amt,0), min=G.minPerKw*kw*d;
    if(min>sum) lines.push({label:`Raised to the $${G.minPerKw}/kW minimum`,qty:0,unit:'',rate:0,amt:min-sum});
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
    if(R.gs2){ const g=gs2Month(sum,M.kw,M.days,m>=5&&m<=8,opt.contractKw,R.G); lines=g.lines; mode=g.mode; }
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
function finIrr(flows,top=5,low=-0.95){
  const npv=r=>flows.reduce((s,f,y)=>s+f/Math.pow(1+r,y),0);
  if(!(flows[0]<0)||npv(low)<0||npv(top)>0) return null;
  let lo=low,hi=top; for(let i=0;i<80;i++){ const mid=(lo+hi)/2; if(npv(mid)>0) lo=mid; else hi=mid; }
  return (lo+hi)/2;
}
function finPayback(flows){
  let c=flows[0]; if(c>=0) return 0;
  for(let y=1;y<flows.length;y++){ if(c+flows[y]>=0) return y-1+(-c/flows[y]); c+=flows[y]; }
  return null;
}
const finSim=(a,pv)=>simulate(pv,a.load,a.exportKw,a.batt?a.batt.kw:0,a.batt?a.batt.kwh:0,a.batt?a.batt.rte:1);

// ── Federal tax credit (section 48E) ─────────────────────────────────────────
// p: {start,service ('YYYY-MM-DD'), acKw, wage, domestic, community, foreignOk, storage}, C = the rules (data/incentives.js, itc) → {pct, notes[]}
const _finStep=(table,yr)=>{ const ys=Object.keys(table).map(Number); return table[Math.max(...ys.filter(y=>y<=yr),Math.min(...ys))]; }; // value in force that year
const _finDay=d=>new Date(d+'T12:00:00').toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric'});
function finCredit(p,C){
  const none=t=>({pct:0,notes:[t]}), notes=[], small=p.acKw<C.smallKw, yr=+p.start.slice(0,4);
  if(p.service<p.start) return none('The in-service date is before the construction start.');
  if(p.start>=C.foreignFrom&&!p.foreignOk) return none(`No credit: construction starting ${_finDay(C.foreignFrom)} or later must pass the foreign-content rule.`);
  let share=1;
  if(p.storage){
    share=_finStep(C.storage,yr)/100;
    if(!share) return none(`No credit: it has ended for storage starting construction in ${yr}.`);
    if(share<1) notes.push(`Reduced to ${share*100}% for storage starting in ${yr}.`);
  }else if(p.start>C.solarStartBy){
    if(p.service>C.solarServiceBy) return none(`No credit: solar starting construction after ${_finDay(C.solarStartBy)} must be in service by ${_finDay(C.solarServiceBy)}.`);
    notes.push(`Must be in service by ${_finDay(C.solarServiceBy)}.`);
  }else if(+p.service.slice(0,4)>yr+C.buildYears) notes.push(`More than ${C.buildYears} years after the start year, so the IRS may ask for proof of continuous work.`);
  const full=small||p.wage, add=full?C.addFull:C.addBase;
  notes.push(small?`Under ${C.smallKw/1000} MW AC, so the full rate applies.`:full?'Full rate because wage and apprenticeship rules are met.':`${C.smallKw/1000} MW AC or more without the wage and apprenticeship rules, so the lower rate applies.`);
  return {pct:((full?C.full:C.base)+(p.domestic?add:0)+(p.community?add:0))*share,notes};
}
// Share of the credit paid in cash to an owner that pays no income tax (section 6417; 45Y(g)(12))
const finDirectPay=(p,C)=>p.acKw<C.smallKw||p.domestic?1:_finStep(C.directPay,+p.start.slice(0,4))/100;

// ── Solar credit income ──────────────────────────────────────────────────────
function finCeiling(P,year){
  const ys=Object.keys(P.ceiling).map(Number), last=Math.max(...ys);
  const v=_finStep(P.ceiling,year);
  return v*(P.grow&&year>last?Math.pow(1+P.grow,year-last):1);
}
// $/MWh for each year. Today's price keeps its share of the state's ceiling as the ceiling falls, and never rises above today's price.
// o: {price,yr0 (first full year),years,drop (extra yearly fall, 0–1),after (program that takes over once P.term ends)}
function finSrecPrices(P,o){
  if(!P.ceiling) return Array.from({length:o.years},(_,i)=>o.price*Math.pow(1-(o.drop||0),i));
  const k=Math.min(1,o.price/finCeiling(P,P.baseYear));
  return Array.from({length:o.years},(_,i)=>{
    const y=o.yr0+i, lapsed=P.term&&i>=P.term; if(lapsed&&!o.after) return 0;
    return Math.min(o.price,k*finCeiling(lapsed?o.after:P,y))*Math.pow(1-(o.drop||0),i);
  });
}
// Massachusetts SMART payment, $/kWh of all solar. key = rate class (and zone), e.g. "G-2 WCMA"
function finSmart(S,o){
  const Y=_finStep(S.years,o.year);
  if(o.acKw<=25) return {rate:Y.flat,why:`flat ${Y.flat.toFixed(2)}`};
  if(o.acKw>S.maxKw) return {rate:0,why:'over the 5 MW limit'};
  const value=Y.value[o.key]; if(value==null) return null;
  const base=Y.base.find(b=>o.acKw<=b[0])[1], add=Y.site[o.site]+Y.buyer[o.buyer];
  return {rate:Math.max(0,base+add-value),why:`base ${base.toFixed(4)} + extras ${add.toFixed(2)} − value of energy ${value.toFixed(4)}`};
}

// ── Energy and bills, every year ─────────────────────────────────────────────
// a: {R,pv,load,exportKw,batt:{kw,kwh,rte}|null,opt,years,degr,esc}
// Each year is simulated hour by hour with that year's solar output, so demand and price-block effects are not scaled guesses.
// day: 365 daily totals of kWh, plus `w`, that day's share of the month's energy savings.
function finYears(a){
  const before=finBill(a.R,a.load,{...a.opt,contractKw:0,export:'none'}), years=[]; let bank=null;
  const R=a.R, price=(h,m)=>{ // first-block energy price in this hour, used only to share a month's savings between its days
    if(R.gs2||!R.en) return 1;
    const dow=(Math.floor(h/24)+1)%7, s=dow>=1&&dow<=5?R.enWk:R.enWe, t=R.en[_finIdx(s[m*24+h%24])]; return Math.max(1e-4,t&&t[0]?t[0].rate+(t[0].adj||0):0);
  };
  const energy=b=>b.lines.reduce((s,l)=>s+(l.unit==='kWh'?l.amt:0),0);
  for(let y=1;y<=a.years;y++){
    const f=Math.pow(1-a.degr,y-1), g=Math.pow(1+a.esc,y-1), pv=y===1?a.pv:a.pv.map(v=>v*f), sim=finSim(a,pv);
    const after=finBill(a.R,sim.gridNet,{...a.opt,bank}); bank=after.bank;
    const day={solar:new Float32Array(365),used:new Float32Array(365),out:new Float32Array(365),in:new Float32Array(365),lost:new Float32Array(365),w:new Float32Array(365)};
    const m={kwh:new Array(12).fill(0),before:[],after:[],saveE:[],saveD:[]}; let h=0,d=0;
    for(let mo=0;mo<12;mo++){
      for(let k=0;k<FIN_DAYS[mo];k++,d++) for(let i=0;i<24;i++,h++){
        const n=sim.gridNet[h], p=pv[h], x=n<0?-n:0, c=sim.curtail[h];
        day.solar[d]+=p; day.lost[d]+=c; day.out[d]+=x; day.in[d]+=n>0?n:0; day.used[d]+=p-c-x; day.w[d]+=(a.load[h]-n)*price(h,mo); m.kwh[mo]+=p-c;
      }
      const B=before.months[mo], A=after.months[mo], settle=mo===11?after.settle:0;
      m.before.push(B.total*g); m.after.push((A.total-settle)*g);
      const e=(energy(B)-energy(A)+settle)*g; m.saveE.push(e); m.saveD.push(m.before[mo]-m.after[mo]-e);
    }
    years.push({y,g,after,day,m,kwh:m.kwh.reduce((s,v)=>s+v,0)});
  }
  return {before,after:years[0].after,years};
}

// ── Cash flows for one party ─────────────────────────────────────────────────
// F: {party:'owner' (buys the system) | 'host' (buys its power under a PPA) | 'dev' (owns it and sells the power),
//     cost, upfront, credit, grant, srec:[$/kWh by year], srecTo:'dev'|'host', om ($ a year), other ($ a year), costRise,
//     ppa:{price $/kWh, esc, term, end:'renew'|'buy'|'end', buy $}, loan:{share,rate,years}|null,
//     tax:{fed,state,fedDep[],stateDep[],cut}|null}
// Signs are from this party's side: money in is positive. Energy items fall in the month they happen;
// the tax credit, grants, income tax and any buyout are settled in December of their year.
// Tax: lower bills mean smaller deductions, so savings are taxed; PPA payments, upkeep, interest and depreciation are deducted.
// The depreciable amount is the cost less `cut` × the federal credit. Deductions are used in the year they arise.
const FIN_LINES=['save','ppa','srec','om','other','credit','grant','buy','principal','interest','tax'];
function finLedger(E,F){
  const n=E.years.length*12, L={}, P=F.ppa||null; for(const k of FIN_LINES) L[k]=new Float64Array(n);
  const term=P?P.term:0, buys=P&&P.end==='buy'&&term<=E.years.length, live=y=>!P||y<=term||P.end==='renew';
  const mine=y=>F.party==='owner'||(F.party==='dev'?live(y):buys&&y>term);
  const cost=F.party==='host'?0:(F.cost||0)+(F.upfront||0), loan=F.party!=='host'&&F.loan&&F.loan.share>0?F.loan:null, borrowed=loan?cost*loan.share:0;
  const basis=F.party==='host'?(buys?P.buy:0):cost-(F.credit||0)*(F.tax?F.tax.cut:0), start=borrowed-cost, dep=[], depS=[], taxS=[];
  let owed=borrowed; const i=loan?loan.rate/12:0, pay=loan?(i?borrowed*i/(1-Math.pow(1+i,-loan.years*12)):borrowed/(loan.years*12)):0;
  E.years.forEach((Y,x)=>{
    const y=Y.y, own=mine(y), on=live(y)||own, rise=Math.pow(1+(F.costRise||0),y-1); let interest=0;
    for(let m=0;m<12;m++){
      const t=x*12+m, kwh=on?Y.m.kwh[m]:0;
      if(F.party!=='dev'&&on) L.save[t]=Y.m.before[m]-Y.m.after[m];
      if(P&&live(y)) L.ppa[t]=(F.party==='dev'?1:-1)*kwh*P.price*Math.pow(1+P.esc,y-1);
      if(own?F.party!=='dev'||F.srecTo!=='host':F.party==='host'&&F.srecTo==='host'&&on) L.srec[t]=kwh*((F.srec&&F.srec[x])||0);
      if(own){ L.om[t]=-(F.om||0)*rise/12; if(F.party==='dev') L.other[t]=-(F.other||0)*rise/12; }
      if(loan&&t<loan.years*12){ const c=owed*i; L.interest[t]=-c; L.principal[t]=-(pay-c); owed-=pay-c; interest+=c; if(t===n-1&&owed>0.005){ L.principal[t]-=owed; owed=0; } } // still owed when the cash flow ends: repaid then
    }
    const dec=x*12+11;
    if(y===1&&F.party!=='host'){ L.credit[dec]=F.credit||0; L.grant[dec]=F.grant||0; }
    if(buys&&y===term) L.buy[dec]=F.party==='dev'?P.buy:F.party==='host'?-P.buy:0;
    if(F.tax){
      const s=k=>{ let v=0; for(let m=0;m<12;m++) v+=L[k][x*12+m]; return v; }, age=F.party==='host'?y-term:y, dF=age>0?basis*(F.tax.fedDep[age-1]||0):0, dS=age>0?basis*(F.tax.stateDep[age-1]||0):0;
      const inc=s('save')+s('ppa')+s('srec')+s('grant')+s('om')+s('other')-interest+(F.party==='dev'?L.buy[dec]:0), st=F.tax.state*(inc-dS);
      L.tax[dec]=-(st+F.tax.fed*(inc-dF-st)); dep.push(dF); depS.push(dS); taxS.push(st);
    }else{ dep.push(0); depS.push(0); taxS.push(0); }
  });
  L.net=new Float64Array(n); for(let t=0;t<n;t++) for(const k of FIN_LINES) L.net[t]+=L[k][t];
  let cum=start;
  const rows=E.years.map((Y,x)=>{
    const r={y:Y.y,kwh:Y.kwh,before:Y.m.before.reduce((s,v)=>s+v,0),after:Y.m.after.reduce((s,v)=>s+v,0),dep:dep[x],depS:depS[x],taxS:taxS[x]};
    for(const k of [...FIN_LINES,'net']){ r[k]=0; for(let m=0;m<12;m++) r[k]+=L[k][x*12+m]; }
    if(F.party!=='dev') r.after=r.before-r.save; // once the system is gone the bill goes back up
    cum+=r.net; r.cum=cum; return r;
  });
  return {party:F.party,start,basis,borrowed,m:L,rows,flows:[start,...rows.map(r=>r.net)]};
}
const finNpv=(flows,r)=>flows.reduce((s,f,y)=>s+f/Math.pow(1+r,y),0);
// Cash that turns negative again after turning positive can have no single return
const finTurns=flows=>flows.filter(f=>Math.abs(f)>0.5).reduce((n,f,i,l)=>n+(i&&f>0!==l[i-1]>0?1:0),0);
// Yearly return with each month's cash counted in its own month (the yearly IRR counts it all at year end)
function finIrrMonthly(L){ const r=finIrr([L.start,...L.m.net],0.5,-0.2); return r==null?null:Math.pow(1+r,12)-1; }
// PPA price that gives the developer a set yearly return. Its cash flow is a straight line in the price, so two trials find it exactly.
function finPriceFor(E,F,target){
  const at=price=>finNpv(finLedger(E,{...F,ppa:{...F.ppa,price}}).flows,target), a=at(0), b=at(1);
  return b>a?-a/(b-a):null;
}
// One year, day by day. A month's energy savings are shared between its days by the energy solar saved each day and its price;
// demand and fixed-charge savings are shared evenly; items settled monthly or yearly fall on the last day. Days add up to the month exactly.
function finDays(E,L,y){
  const Y=E.years[y-1], out=[]; let d=0;
  for(let m=0;m<12;m++){
    const t=(y-1)*12+m, nd=FIN_DAYS[m], on=L.m.save[t]!==0||L.party==='dev'; let w=0,k=0;
    for(let i=0;i<nd;i++){ w+=Y.day.w[d+i]; k+=Y.day.solar[d+i]-Y.day.lost[d+i]; }
    for(let i=0;i<nd;i++,d++){
      const kwh=Y.day.solar[d]-Y.day.lost[d], sw=w>1e-6?Y.day.w[d]/w:1/nd, sk=k>1e-6?kwh/k:1/nd, last=i===nd-1;
      const r={m,d:i+1,solar:Y.day.solar[d],used:Y.day.used[d],out:Y.day.out[d],in:Y.day.in[d],lost:Y.day.lost[d],saveE:on&&L.party!=='dev'?Y.m.saveE[m]*sw:0,saveD:on&&L.party!=='dev'?Y.m.saveD[m]/nd:0};
      r.save=r.saveE+r.saveD; r.ppa=L.m.ppa[t]*sk; r.srec=L.m.srec[t]*sk; r.om=L.m.om[t]/nd; r.other=L.m.other[t]/nd;
      for(const c of ['credit','grant','buy','principal','interest','tax']) r[c]=last?L.m[c][t]:0;
      r.net=FIN_LINES.reduce((s,c)=>s+r[c],0); out.push(r);
    }
  }
  return out;
}
