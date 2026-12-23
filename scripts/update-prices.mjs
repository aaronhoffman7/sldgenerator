// Rebuilds data/prices.js: average electricity price by state and year, from the US Energy Information Administration.
// Run: node scripts/update-prices.mjs   (EIA_API_KEY is optional; the shared demo key is enough for one monthly run)
import { writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
const FROM = 2014, key = process.env.EIA_API_KEY || 'DEMO_KEY';
const url = `https://api.eia.gov/v2/electricity/retail-sales/data/?api_key=${key}&frequency=annual&data[0]=price&facets[sectorid][]=COM&facets[sectorid][]=RES&start=${FROM}&length=5000`;
// EIA's site turns away Node's own downloader, so this uses curl (-g: leave the [] in the address alone)
const text = execFileSync('curl', ['-sSfg', '-m', '60', '--retry', '2', '--retry-max-time', '120', url], { encoding: 'utf8', maxBuffer: 1 << 26 });
const rows = JSON.parse(text).response.data.filter(r => /^[A-Z]{2}$/.test(r.stateid) && r.price != null);
const last = Math.max(...rows.map(r => +r.period)), years = Array.from({ length: last - FROM + 1 }, (_, i) => FROM + i), out = { biz: {}, res: {} };
for (const r of rows) (out[r.sectorid === 'COM' ? 'biz' : 'res'][r.stateid] ||= years.map(() => null))[r.period - FROM] = +r.price;
for (const k of ['biz', 'res']) {
  if (Object.keys(out[k]).length < 51 || out[k].VA.some(v => !(v > 3 && v < 100))) throw new Error('The download looks incomplete; nothing was written.');
  out[k] = Object.fromEntries(Object.entries(out[k]).sort());
}
await writeFile(new URL('../data/prices.js', import.meta.url),
  `// Average electricity price, ¢/kWh, by state and year (US EIA). Made by scripts/update-prices.mjs; do not edit.\nconst FIN_PRICES=${JSON.stringify({ years, ...out })};\n`);
console.log(`Saved ${Object.keys(out.biz).length} states, ${FROM}–${last}`);
