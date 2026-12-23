// Rebuilds data/modules.js and data/inverters.js from NREL's SAM libraries, which are built from the
// California Energy Commission equipment lists. Run: node scripts/update-equipment.mjs
// Stops without writing anything if a download looks incomplete or its columns have changed.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const BASE = 'https://raw.githubusercontent.com/NREL/SAM/develop/deploy/libraries/';
const OUT = new URL('../data/', import.meta.url);

function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
async function load(file, columns) {
  const res = await fetch(BASE + encodeURIComponent(file));
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  const [head, , , ...rows] = parseCsv(await res.text()); // rows 2 and 3 are units and SAM variable names
  const at = Object.fromEntries(columns.map(c => [c, head.indexOf(c)]));
  const missing = columns.filter(c => at[c] < 0);
  if (missing.length) throw new Error(`${file}: missing column(s) ${missing.join(', ')}`);
  return rows.filter(r => r[0]).map(r => Object.fromEntries(columns.map(c => [c, (r[at[c]] || '').trim()])));
}
const num = (v, digits) => +Number(v).toFixed(digits);
const byName = (a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : a[0] + a[1] > b[0] + b[1] ? 1 : 0);

async function modules() {
  const src = await load('CEC Modules.csv', ['Name', 'Manufacturer', 'STC', 'I_sc_ref', 'V_oc_ref', 'beta_oc', 'Date']);
  const out = new Map(); let listed = '';
  for (const r of src) {
    const w = +r.STC, isc = +r.I_sc_ref, voc = +r.V_oc_ref;
    if (!(w >= 50 && w < 1500 && isc > 0 && isc < 40 && voc > 0 && voc < 400)) continue;
    const model = r.Name.startsWith(r.Manufacturer + ' ') ? r.Name.slice(r.Manufacturer.length + 1) : r.Name;
    const [m, d, y] = r.Date.split('/');
    if (y) { const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`; if (iso > listed) listed = iso; }
    out.set(r.Name, [r.Manufacturer, model, num(w, 1), num(isc, 2), num(voc, 2), num(+r.beta_oc / voc * 100, 3)]);
  }
  return { listed, rows: [...out.values()].sort(byName) };
}

// The list gives voltage but not phase, so phase is worked out here. The last value of each row is the
// app's output-voltage option, or the reason the app cannot use that entry.
function outputVoltage(model, v, kw, volts) {
  if (v === 120) return '120VAC 1ph';
  if (v === 480) return '480VAC 3ph';
  if (v === 600) return '600VAC 3ph';
  if (v === 240) return kw < 20 ? '240VAC 1ph' : '!240 V three-phase is not an option in this app';
  if (v === 208) {
    // Sold at both 208 and 240 V and under 20 kW: a single-phase unit on two legs of a 208 V service
    if (volts.has(240) && kw < 20) return '!208 V single-phase is not an option in this app';
    if (kw >= 8 || volts.has(480) || /3P|^HMT-|^QT2/.test(model)) return '208VAC 3ph';
    return '!208 V, phase not stated in the list';
  }
  if (v === 277) return '!277 V single-phase is not an option in this app';
  return `!${v} V is not an option in this app`;
}
async function inverters() {
  const src = await load('CEC Inverters.csv', ['Name', 'Vac', 'Paco', 'Mppt_low', 'Mppt_high', 'CEC_Date', 'CEC_hybrid']);
  const parsed = [], volts = new Map(); let listed = '';
  for (const r of src) {
    const m = r.Name.match(/^(.*?): (.*?)\s*\{\d+V ?(.*)\}$/), w = +r.Paco, v = +r.Vac;
    if (!m || !(w > 0 && v > 0)) continue;
    const id = m[1] + m[2];
    if (!volts.has(id)) volts.set(id, new Set());
    volts.get(id).add(v);
    if (/^\d{4}-/.test(r.CEC_Date) && r.CEC_Date > listed) listed = r.CEC_Date;
    parsed.push({ r, id, maker: m[1], model: m[2] + (m[3] ? ` ${m[3]}` : ''), v, kw: w / 1000 });
  }
  return { listed, rows: parsed.map(({ r, id, maker, model, v, kw }) => [maker, model, num(kw, kw < 2 ? 3 : 1),
    Math.round(+r.Mppt_low) || 0, Math.round(+r.Mppt_high) || 0, r.CEC_hybrid.startsWith('Y') ? 1 : 0,
    outputVoltage(model, v, kw, volts.get(id))]).sort(byName) };
}

async function save(file, global, { listed, rows }, atLeast) {
  const url = new URL(file, OUT), old = await readFile(url, 'utf8').catch(() => '');
  const before = +(old.match(/"count":(\d+)/) || [])[1] || 0;
  if (rows.length < Math.max(atLeast, before * 0.8)) throw new Error(`${file}: only ${rows.length} entries (had ${before}), not saved`);
  const body = `"rows":[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]};\n`;
  if (old.endsWith(body)) return () => console.log(`${file}: no changes (${rows.length} entries)`);
  const text = `// Generated by scripts/update-equipment.mjs from NREL SAM / CEC equipment lists. Do not edit by hand.\n`
    + `window.${global}={"listed":"${listed}","count":${rows.length},${body}`;
  return async () => { await writeFile(url, text); console.log(`${file}: ${before} -> ${rows.length} entries, listed to ${listed}`); };
}
const [mods, invs] = await Promise.all([modules(), inverters()]);
// Check both before writing either
const writes = [await save('modules.js', 'EQ_MODULES', mods, 10000), await save('inverters.js', 'EQ_INVERTERS', invs, 1000)];
await mkdir(OUT, { recursive: true });
for (const write of writes) await write();
