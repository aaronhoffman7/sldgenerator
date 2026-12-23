// Offline copy of the site. With internet, pages and data come from the site as usual and the copy is refreshed.
// Without it, or if the site takes over 4 seconds, the copy is used. /api/ calls are never stored.
// Add any new file the app needs to FILES, and raise the number in CACHE.
const CACHE='sld-4';
const FILES=['./','logo.png','pvstring.svg','solar.js','location.js','fin-engine.js','finance.js',
  'lib/chart.umd.min.js','lib/jspdf.umd.min.js','lib/html2canvas.min.js','lib/three.min.js','lib/ColladaLoader.js','lib/OrbitControls.js','lib/images.js',
  'data/incentives.js','data/prices.js','data/rates.js','data/weather.js','data/places.js','data/modules.js','data/inverters.js'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>/^sld-/.test(k)&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request, u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/')) return;
  const key=r.mode==='navigate'?new URL('./',self.registration.scope).href:r.url;
  const live=fetch(r).then(async a=>{ if(a.ok){ const c=await caches.open(CACHE); await c.put(key,a.clone()); } return a; });
  e.waitUntil(live.catch(()=>{}));
  e.respondWith((async()=>{
    const kept=await caches.match(key,{ignoreSearch:true});
    if(!kept) return live;
    const slow=new Promise(ok=>setTimeout(()=>ok(null),4000));
    const a=await Promise.race([live.catch(()=>null),slow]);
    return a&&a.ok?a:kept;
  })());
});
