// Site address → location, utility and energy community. One address drives the weather, the utility rate and the solar credits.
// On the website it asks api/site.js (Census geocoder and federal maps). Without internet it uses the ZIP code or town in data/places.js.

const FIN_CODES={19876:{VA:'dom'},15270:{DC:'pepdc',MD:'pepmd'},1167:{MD:'bge'},17637:{MD:'smeco'},11804:{MA:'ngma'}}; // federal utility numbers with a saved rate list
const FIN_EIA={dom:'19876',pepdc:'15270',pepmd:'15270',bge:'1167',smeco:'17637',ngma:'11804'};
const FIN_LABEL={dom:'Dominion Energy',pepdc:'Pepco',pepmd:'Pepco',bge:'BGE',smeco:'SMECO',ngma:'National Grid'}; // as written on the diagram
const FIN_UTILS={dom:/dominion|virginia e|vepco/i,pepdc:/pepco|potomac/i,pepmd:/pepco|potomac/i,bge:/bge|baltimore/i,smeco:/smeco|southern maryland/i,ngma:/national ?grid|massachusetts e/i};
const FIN_STATE={dom:'VA',pepdc:'DC',pepmd:'MD',bge:'MD',smeco:'MD',ngma:'MA'};
const FIN_AREA={dom:[37.7,-77.6,175],pepdc:[38.9,-77.03,30],pepmd:[38.95,-76.95,40],bge:[39.3,-76.65,55],smeco:[38.45,-76.75,50],ngma:[42.2,-71.6,110]}; // center and reach, miles
const SITE_STATES={virginia:'VA',maryland:'MD',massachusetts:'MA',pennsylvania:'PA',delaware:'DE','new jersey':'NJ','west virginia':'WV','district of columbia':'DC'};
const SITE_ZIPS=[[10,27,'MA'],[70,89,'NJ'],[150,196,'PA'],[197,199,'DE'],[200,200,'DC'],[201,201,'VA'],[202,205,'DC'],[206,219,'MD'],[220,246,'VA'],[247,268,'WV']]; // first three digits of the ZIP code

let _site=null;        // {key: address looked up, lat, lon, st, how:'address'|'zip'|'town', label, utils:[{id,name,customers}], energy:{yes,why,year}|null, sure: no need to ask again}
let _siteT=null, _siteSeq=0, _siteBusy=false, _siteMsg='', _utilKey='';
const _siteWeb=()=>/^https?:/.test(location.protocol);
const siteAddr=()=>(gv('projAddr')||'').replace(/\s*\n\s*/g,', ').replace(/\s+/g,' ').replace(/^[ ,]+|[ ,]+$/g,'');
const _siteZip=a=>(/(?:^|[\s,])(\d{5})(?:-\d{4})?$/.exec(a)||[])[1]||'';
function _siteTown(a){ // "Main St, Leesburg, VA 20175" → [Leesburg, VA]
  const m=/([^,]+?)[,\s]+([A-Za-z]{2}|virginia|maryland|massachusetts|pennsylvania|delaware|new jersey|west virginia|district of columbia)\.?$/i.exec(a.replace(/[\s,]*\d{5}(-\d{4})?$/,''));
  if(!m) return null;
  const st=SITE_STATES[m[2].toLowerCase()]||m[2].toUpperCase(); return [m[1].trim(),st];
}
const siteHasSpot=()=>gc('an-latlonManual')?!!(gv('an-lat')&&gv('an-lon')):!!(_site&&_site.lat!=null&&_site.key===siteAddr());

// ── Looking it up ────────────────────────────────────────────────────────────
function siteChanged(ms=1200){ // the address was typed, or a project was opened
  const a=siteAddr(); clearTimeout(_siteT); _siteSeq++; _siteBusy=false; _siteMsg='';
  if(_site&&_site.key===a&&_site.sure) return siteApply();
  if(!a){ _site=null; return siteApply(); }
  if(!_siteZip(a)&&!_siteTown(a)){ _siteMsg='Add the town and state, or the ZIP code.'; return siteShow(); }
  _siteT=setTimeout(siteLookup,ms); siteShow();
}
async function siteLookup(){
  const key=siteAddr(), seq=++_siteSeq; _siteBusy=true; _siteMsg=''; siteShow();
  const ask=async q=>{ const r=await fetch('/api/site?'+new URLSearchParams(q)); let d=null; try{ d=await r.json(); }catch(_){} return r.ok&&d&&d.lat!=null?d:r.status===404&&d&&d.error?{missing:true}:null; };
  let site=null, live=null;
  if(_siteWeb()) try{ live=await ask({address:key}); }catch(_){}
  if(live&&!live.missing) site={...live,how:'address',sure:true};
  else{
    site=await siteOffline(key).catch(()=>null);
    if(site&&live){ // the site is reachable but does not know this address: use the ZIP code or town center for the maps
      site.sure=true; try{ const m=await ask({lat:site.lat,lon:site.lon}); if(m&&!m.missing){ if(m.utils&&m.utils.length) site.utils=m.utils; site.energy=m.energy; } }catch(_){}
    }
  }
  if(seq!==_siteSeq) return;
  // Mapped territories overlap near their edges: the ZIP code list says which one really serves here
  if(site&&site.how==='address'&&site.utils&&site.utils.length>1){
    const z=await siteOffline(site.zip||key).catch(()=>null), here=new Set((z&&z.utils||[]).map(u=>u.id)); if(seq!==_siteSeq) return;
    site.utils=site.utils.map(u=>({...u,inZip:here.has(u.id)}));
  }
  // A map was down: the ZIP code list still knows the utility
  if(site&&!(site.utils&&site.utils.length)){ const z=await siteOffline(key).catch(()=>null); if(seq!==_siteSeq) return; site.utils=z?z.utils:[]; }
  _siteBusy=false; _site=site&&{...site,key};
  if(!site) _siteMsg=live?'Address not found. Check it, or set the location by hand on the Load Analysis tab.':'Could not look this up. Add the ZIP code, or set the location by hand on the Load Analysis tab.';
  siteApply();
}
async function siteOffline(a){
  await _loadScript('data/places.js');
  const zip=_siteZip(a), town=_siteTown(a), use=l=>{ const [z,la,lo,ids]=l.split(' '); return {z,lat:la/100,lon:lo/100,utils:(ids||'').split('/').filter(Boolean).map(id=>({id,name:PLACES.names[id]||'',customers:0}))}; };
  if(zip){
    const all=','+PLACES.zip+',', i=all.indexOf(','+zip+' ');
    if(i>=0){ const f=SITE_ZIPS.find(s=>+zip.slice(0,3)>=s[0]&&+zip.slice(0,3)<=s[1]), p=use(all.slice(i+1,all.indexOf(',',i+1))); return {lat:p.lat,lon:p.lon,utils:p.utils,st:f?f[2]:town?town[1]:'',how:'zip',label:zip,energy:null}; }
  }
  if(!town) return null;
  const n=town[0].toLowerCase(), hit=PLACES.town.split(',').map(t=>t.split('|')).find(t=>t[1]===town[1]&&(t[0].toLowerCase()===n||n.endsWith(' '+t[0].toLowerCase())));
  if(!hit) return null;
  const la=hit[2]/100, lo=hit[3]/100; let best=null; // utilities of the nearest ZIP code
  for(const l of PLACES.zip.split(',')){ const [,x,y,ids]=l.split(' '); if(!ids) continue; const d=(x/100-la)**2+((y/100-lo)*0.78)**2; if(!best||d<best.d) best={d,l}; }
  return {lat:la,lon:lo,st:town[1],how:'town',label:hit[0]+', '+hit[1],utils:best?use(best.l).utils:[],energy:null};
}

// ── Which utility ────────────────────────────────────────────────────────────
const _utilRow=id=>{ const P=typeof FIN_PRICES!=='undefined'&&FIN_PRICES.utils; return P&&P.rows[id]||null; };
const _utilName=u=>(_utilRow(u.id)||{}).name||u.name;
// Best match for the address: utilities with customers in this state, first those listed for the ZIP code, then the largest
function siteUtils(){
  if(!_site||!_site.utils) return [];
  const l=_site.utils.filter(u=>{ const r=_utilRow(u.id); return r&&r.st[_site.st]; }), use=l.length?l:_site.utils;
  return use.map(u=>({id:u.id,code:(FIN_CODES[u.id]||{})[_site.st]||'other',name:_utilName(u),customers:u.customers||0,inZip:!!u.inZip})).sort((a,b)=>b.inZip-a.inZip||b.customers-a.customers||(a.code==='other')-(b.code==='other'));
}
// The utility in use: the one picked, or the one found from the address
function siteUtil(){
  const v=gv('fin-utility');
  if(v==='other'){ const name=(gv('fin-other')||'').trim(), s=siteUtils().find(u=>u.name===name); return {code:v,name,id:s?s.id:'',auto:false}; }
  if(v) return {code:v,name:FIN_LABEL[v],id:FIN_EIA[v],auto:false};
  const p=siteUtils()[0]; return p?{...p,name:FIN_LABEL[p.code]||p.name,auto:true}:{code:'',name:'',id:'',auto:true};
}
function siteState(){
  const u=siteUtil(); if(FIN_STATE[u.code]) return FIN_STATE[u.code];
  if(_site&&_site.st) return _site.st;
  const rows=u.name&&typeof FIN_PRICES!=='undefined'&&FIN_PRICES.utils?Object.values(FIN_PRICES.utils.rows).find(r=>r.name===u.name):null, st=rows?Object.keys(rows.st):[];
  return st.length===1?st[0]:'';
}
function siteUseUtil(id){ // one of the alternatives was clicked; '' = back to automatic
  const u=siteUtils().find(x=>x.id===id); $('fin-utility').value=u?u.code:''; $('fin-other').value=u&&u.code==='other'?u.name:''; siteApply(); saveState();
}

// ── Putting it to use ────────────────────────────────────────────────────────
function siteApply(){
  const u=siteUtil(), key=u.code+'|'+u.name;
  if(!gc('an-latlonManual')){
    const spot=_site&&_site.lat!=null?[_site.lat.toFixed(2),_site.lon.toFixed(2)]:FIN_AREA[u.code]?FIN_AREA[u.code].slice(0,2):['',''];
    $('an-lat').value=spot[0]; $('an-lon').value=spot[1];
  }
  if(key!==_utilKey){ _utilKey=key; if(u.name) $('utilityName').value=u.name; finUtilReset(); render(); }
  siteShow(); if($('tab-analysis').classList.contains('active')) syncAnalysisFromSLD();
  scheduleAnalysis(); saveState();
}
function siteShow(){
  const st=$('site-status'), u=siteUtil(), all=siteUtils(), auto=all[0], v=gv('fin-utility'), good=_site&&_site.key===siteAddr();
  st.style.color=_siteMsg?'#f5a742':'var(--muted)';
  st.textContent=_siteMsg||(_siteBusy?'Looking up the address…':!good?'':_site.how==='address'?'✓ Found: '+_site.label
    :`✓ Located by ${_site.how==='zip'?'ZIP code '+_site.label:'town, '+_site.label}${_site.sure?' (street address not found)':_siteWeb()?' until there is internet':''}`);
  $('fin-utility').options[0].text=auto?'From the address: '+(FIN_LABEL[auto.code]||auto.name)+(auto.code==='pepdc'?', DC':auto.code==='pepmd'?', Maryland':''):'From the site address';
  $('fin-other-row').style.display=v==='other'?'':'none';
  const others=all.filter(x=>x.name!==u.name&&(FIN_LABEL[x.code]||x.name)!==u.name), clash=v&&auto&&!all.some(x=>x.code===v&&(v!=='other'||x.name===u.name));
  const btn=(x,t)=>`<button type="button" class="hbtn" style="padding:2px 8px;font-size:10px" onclick="siteUseUtil('${escAttr(x)}')">${esc(t)}</button>`;
  $('site-util-note').innerHTML=clash?`This address is served by ${esc(FIN_LABEL[auto.code]||auto.name)}. ${btn('','Use it')}`
    :!v&&others.length?`Also serving this area: ${others.slice(0,3).map(x=>btn(x.id,FIN_LABEL[x.code]||x.name)).join(' ')}`:'';
  const hand=gc('an-latlonManual');
  $('an-spot').textContent=hand?`Set by hand: ${gv('an-lat')||'—'}, ${gv('an-lon')||'—'}`:good&&_site.lat!=null?`${_site.how==='address'?'Site address':_site.how==='zip'?'ZIP code '+_site.label:_site.label}: ${gv('an-lat')}, ${gv('an-lon')}`
    :FIN_AREA[u.code]?`Center of ${u.name}'s area until an address is entered`:'Enter the site address in the main inputs';
}
function siteSpotTyped(){ $('an-latlonManual').checked=true; siteShow(); }

// ── Projects ─────────────────────────────────────────────────────────────────
// saved = the project's stored state, or nothing for a new project
function siteRestore(saved){
  clearTimeout(_siteT); _siteSeq++; _siteBusy=false; _siteMsg=''; _site=saved&&saved.__site||null;
  if(saved&&saved.__site===undefined){ // from before the address set the location and utility
    const old=saved['fin-utility'], name=(saved.utilityName||'').trim(), byName=Object.keys(FIN_UTILS).filter(k=>FIN_UTILS[k].test(name)); let u='';
    if(old&&old!=='own'&&(old!=='dom'||parseFloat(saved.finCostW)>0)) u=old; // chosen on the Financial Model tab
    else if(name&&name!=='Pepco'&&name!=='Utility') u=byName.length>1&&/\bMD\b|maryland/i.test(saved.projAddr||'')?'pepmd':byName[0]||'other';
    $('fin-utility').value=u; if(u==='other'&&!saved['fin-other']) $('fin-other').value=name;
    const la=parseFloat(saved['an-lat']), lo=parseFloat(saved['an-lon']);
    $('an-latlonManual').checked=!isNaN(la)&&!isNaN(lo)&&!(la===39.9&&lo===-75.2); // 39.9, −75.2 was the starting value
    if(saved['fin-community']===true) $('fin-ec').value='yes';
    $('fin-omRise').value='0'; // upkeep used to stay flat
  }
  if(!saved) $('utilityName').value='';
  const u=siteUtil(); _utilKey=u.code+'|'+u.name;
  siteShow();
}
window.addEventListener('online',()=>{ if(_sessionStarted){ if(siteAddr()&&!(_site&&_site.sure)) siteChanged(0); anPvRetry(); } });
