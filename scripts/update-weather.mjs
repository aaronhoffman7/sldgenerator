// Rebuilds data/weather.js: a typical year of hourly sun, temperature and wind for the towns below, so solar output works offline.
// Run once: NREL_API_KEY=your-key node scripts/update-weather.mjs      (free key: https://developer.nlr.gov/signup/)
// Towns are taken from PVWatts. A town that fails keeps the data already saved. Weather is a typical year, so this rarely needs repeating.
// To add a town, add a line and run it.
import { readFile, writeFile } from 'node:fs/promises';
import vm from 'node:vm';

export const TOWNS = [
  ['Washington, DC', 38.90, -77.04], ['Baltimore, MD', 39.29, -76.61], ['Frederick, MD', 39.41, -77.41], ['Waldorf, MD', 38.62, -76.94],
  ['Salisbury, MD', 38.36, -75.60], ['Hagerstown, MD', 39.64, -77.72], ['Richmond, VA', 37.54, -77.44], ['Norfolk, VA', 36.85, -76.29],
  ['Charlottesville, VA', 38.03, -78.48], ['Roanoke, VA', 37.27, -79.94], ['Lynchburg, VA', 37.41, -79.14], ['Staunton, VA', 38.15, -79.07],
  ['Boston, MA', 42.36, -71.06], ['Worcester, MA', 42.26, -71.80], ['Springfield, MA', 42.10, -72.59], ['New Bedford, MA', 41.64, -70.93],
  ['Philadelphia, PA', 39.95, -75.17], ['Harrisburg, PA', 40.27, -76.88], ['Pittsburgh, PA', 40.44, -79.99],
  ['Newark, NJ', 40.74, -74.17], ['Atlantic City, NJ', 39.36, -74.42], ['Wilmington, DE', 39.74, -75.55],
];
// 8760 hours × 4 bytes: direct light ÷4, diffuse ÷3, (°C+40)×2.5, wind m/s ×12. solar.js reads it back.
export function pack({ dn, df, ta, ws }) {
  const b = Buffer.alloc(8760 * 4), put = (k, a, f) => { for (let i = 0; i < 8760; i++) b[k * 8760 + i] = Math.max(0, Math.min(255, Math.round(f(a[i])))); };
  put(0, dn, v => v / 4); put(1, df, v => v / 3); put(2, ta, v => (v + 40) * 2.5); put(3, ws, v => v * 12);
  return b.toString('base64');
}
export const fromPvwatts = (n, d) => ({ n, src: 'PVWatts', lat: +d.station_info.lat.toFixed(3), lon: +d.station_info.lon.toFixed(3), tz: d.station_info.tz,
  d: pack({ dn: d.outputs.dn, df: d.outputs.df, ta: d.outputs.tamb, ws: d.outputs.wspd }) });
export const save = towns => writeFile(new URL('../data/weather.js', import.meta.url),
  '// Typical-year hourly weather by town. Made by scripts/update-weather.mjs; do not edit.\n// src PVWatts = the National Solar Radiation Database year PVWatts uses now; TMY3 = NREL\'s older 1991–2005 typical year.\nconst SOLAR_WX=[\n'
  + towns.map(t => JSON.stringify(t)).join(',\n') + '\n];\n');

if (process.argv[1] && import.meta.url.endsWith(encodeURI(process.argv[1].split('/').pop()))) {
  const key = process.env.NREL_API_KEY;
  if (!key) throw new Error('Set NREL_API_KEY first. A free key: https://developer.nlr.gov/signup/');
  const old = vm.runInNewContext(await readFile(new URL('../data/weather.js', import.meta.url), 'utf8') + ';SOLAR_WX'), out = [];
  for (const [n, lat, lon] of TOWNS) {
    try {
      const q = new URLSearchParams({ api_key: key, lat, lon, system_capacity: 100, azimuth: 180, tilt: 20, array_type: 1, module_type: 0, losses: 14, timeframe: 'hourly' });
      const r = await fetch('https://developer.nlr.gov/api/pvwatts/v8.json?' + q, { signal: AbortSignal.timeout(60000) }), d = await r.json();
      if (!r.ok || d.outputs?.dn?.length !== 8760) throw new Error(d.errors?.[0] || d.error?.message || 'HTTP ' + r.status);
      out.push(fromPvwatts(n, d)); console.log('✓', n);
    } catch (e) { const o = old.find(t => t.n === n); if (o) out.push(o); console.log('–', n, o ? 'kept the saved copy' : 'skipped', '(' + e.message + ')'); }
  }
  await save(out);
}
