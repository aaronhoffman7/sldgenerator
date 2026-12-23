// Rebuilds data/places.js: where each ZIP code and town is, and which utilities serve each ZIP code, so an address works offline.
// Census gazetteer (ZIP codes and towns) and OpenEI's yearly "Electric Utility Companies and Rates: Look-up by Zip Code".
// Run: node scripts/update-places.mjs      Changes once a year.
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const curl = url => execFileSync('curl', ['-sSfgL', '-m', '120', '--retry', '2', url], { maxBuffer: 1 << 28 });
const TOWN_STATES = ['DC', 'DE', 'MA', 'MD', 'NJ', 'PA', 'VA', 'WV']; // towns without a ZIP code are looked up offline in these states
const year = new Date().getFullYear(), dir = await mkdtemp(join(tmpdir(), 'places-'));
async function gaz(kind) {
  for (let y = year; y > year - 4; y--) {
    try {
      const f = join(dir, 'g.zip'); await writeFile(f, curl(`https://www2.census.gov/geo/docs/maps-data/data/gazetteer/${y}_Gazetteer/${y}_Gaz_${kind}_national.zip`));
      const lines = execFileSync('unzip', ['-p', f], { maxBuffer: 1 << 28 }).toString('utf8').split(/\r?\n/).filter(Boolean), cut = /\|/.test(lines[0]) ? '|' : '\t';
      const head = lines[0].split(cut).map(s => s.trim());
      return lines.slice(1).map(l => { const c = l.split(cut); return Object.fromEntries(head.map((h, i) => [h, (c[i] || '').trim()])); });
    } catch {}
  }
  throw new Error('no gazetteer for ' + kind);
}
const page = curl('https://data.openei.org/search?q=utility+companies+rates+look-up+by+zip+code').toString('utf8');
const ids = [...new Set([...page.matchAll(/submissions\/(\d+)/g)].map(m => m[1]))];
let best = null;
for (const id of ids) { // the newest edition wins
  let p; try { p = curl('https://data.openei.org/submissions/' + id).toString('utf8'); } catch { continue; }
  const m = p.match(/files\/\d+\/iou_zipcodes_(\d{4})\.csv/); if (m && (!best || +m[1] > best.y)) best = { y: +m[1], base: `https://data.openei.org/files/${id}/` };
}
if (!best) throw new Error('ZIP code to utility file not found');
const serve = {}, names = {};
for (const kind of ['iou', 'non_iou']) {
  const [head, ...rows] = curl(`${best.base}${kind}_zipcodes_${best.y}.csv`).toString('utf8').split(/\r?\n/).filter(Boolean).map(l => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(s => s.replace(/,$/, '').replace(/^"|"$/g, '')));
  const at = n => head.indexOf(n);
  for (const r of rows) {
    if (!/bundled/i.test(r[at('service_type')])) continue;
    const id = r[at('eiaid')], z = r[at('zip')].padStart(5, '0'); names[id] = r[at('utility_name')];
    (serve[z] ||= new Set()).add(id);
  }
}
const n = v => Math.round(v * 100), zips = await gaz('zcta'), towns = (await gaz('place')).filter(p => TOWN_STATES.includes(p.USPS));
const zip = zips.map(z => [z.GEOID, n(z.INTPTLAT), n(z.INTPTLONG), [...(serve[z.GEOID] || [])].join('/')].join(' ').trim()).join(',');
const town = towns.map(t => [t.NAME.replace(/ (city|town|CDP|borough|village|municipality|corporation|township)( \(balance\))?$/i, ''), t.USPS, n(t.INTPTLAT), n(t.INTPTLONG)].join('|')).join(',');
await rm(dir, { recursive: true, force: true });
if (zips.length < 30000 || towns.length < 2000 || Object.keys(serve).length < 25000 || !serve['20003']) throw new Error('The downloads look incomplete; nothing was written.');
await writeFile(new URL('../data/places.js', import.meta.url), `// ZIP codes and towns (US Census) with the utilities serving each ZIP (OpenEI ${best.y}). Made by scripts/update-places.mjs; do not edit.\n`
  + `// zip: "code lat×100 lon×100 EIA-utility-number/…"   town: "name|state|lat×100|lon×100"\nconst PLACES=${JSON.stringify({ edition: best.y, names, zip, town })};\n`);
console.log(zips.length, 'ZIP codes,', towns.length, 'towns,', Object.keys(names).length, 'utilities, edition', best.y);
