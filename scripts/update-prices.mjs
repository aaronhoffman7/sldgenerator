// Rebuilds data/prices.js: every public number the financial model can refresh by itself. Runs monthly (see .github/workflows).
//   states   average electricity price by state and year                 US Energy Information Administration (EIA) API
//   utils    average price each utility's customers paid                 EIA Form 861, yearly
//   srec     traded solar credit prices by state, last three months      PJM GATS public report
//   bench    upkeep and build-cost benchmarks                            NREL Annual Technology Baseline, yearly
//   cost     what business and home systems cost, by state and size      Berkeley Lab Tracking the Sun, yearly
//   tax      top corporate income tax rate by state                      Tax Foundation, yearly
//   cpi      general inflation                                           US Bureau of Labor Statistics
// A section whose source is down or looks wrong keeps the copy already saved, so the app never loses data.
// Run: node scripts/update-prices.mjs [section …]      EIA_API_KEY is optional.
// "cost" also needs: npm install --no-save hyparquet hyparquet-compressors
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

const OUT = new URL('../data/prices.js', import.meta.url), today = new Date(), year = today.getFullYear();
// EIA's site turns away Node's own downloader, so everything uses curl (-g: leave [] in addresses alone)
const curl = (url, ...more) => execFileSync('curl', ['-sSfgL', '-m', '120', '--retry', '2', '--retry-max-time', '200', ...more, url], { maxBuffer: 1 << 28 });
const text = (url, ...more) => curl(url, ...more).toString('utf8');
const need = (ok, why) => { if (!ok) throw new Error(why); };
const round = (v, d) => +v.toFixed(d);
const median = (a, p = 0.5) => a[Math.floor((a.length - 1) * p)];
const S3 = 'https://oedi-data-lake.s3.amazonaws.com/';
const s3List = (prefix, folders) => [...text(`${S3}?list-type=2&prefix=${prefix}${folders ? '&delimiter=/' : ''}`).matchAll(folders ? /<Prefix>([^<]+)<\/Prefix><\/CommonPrefixes>/g : /<Key>([^<]+)</g)].map(m => m[1]);
const STATES = { Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', 'Washington, D.C.': 'DC', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY' };

const SECTIONS = {
  states() {
    const from = year - 12, url = `https://api.eia.gov/v2/electricity/retail-sales/data/?api_key=${process.env.EIA_API_KEY || 'DEMO_KEY'}&frequency=annual&data[0]=price&facets[sectorid][]=COM&facets[sectorid][]=RES&start=${from}&length=5000`;
    const rows = JSON.parse(text(url)).response.data.filter(r => /^[A-Z]{2}$/.test(r.stateid) && r.price != null);
    const last = Math.max(...rows.map(r => +r.period)), years = Array.from({ length: last - from + 1 }, (_, i) => from + i), out = { biz: {}, res: {} };
    for (const r of rows) (out[r.sectorid === 'COM' ? 'biz' : 'res'][r.stateid] ||= years.map(() => null))[r.period - from] = +r.price;
    for (const k of ['biz', 'res']) {
      need(Object.keys(out[k]).length >= 51 && out[k].VA.every(v => v > 3 && v < 100), 'incomplete');
      out[k] = Object.fromEntries(Object.entries(out[k]).sort());
    }
    return { years, ...out };
  },

  async utils() {
    const dir = await mkdtemp(join(tmpdir(), 'eia-'));
    try {
      for (let y = year - 1; y > year - 4; y--) {
        const zip = join(dir, 'a.zip'), book = join(dir, `Sales_Ult_Cust_${y}.xlsx`);
        try { await writeFile(zip, curl(`https://www.eia.gov/electricity/data/eia861/zip/f861${y}.zip`)); execFileSync('unzip', ['-oqj', zip, `*Sales_Ult_Cust_${y}.xlsx`, '-d', dir], { stdio: 'ignore' }); } catch { continue; }
        const part = p => execFileSync('unzip', ['-p', book, p], { maxBuffer: 1 << 28 }).toString('utf8');
        const un = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
        const words = [...part('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => un([...m[1].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(x => x[1]).join('')));
        const rows = {};
        for (const [, r] of part('xl/worksheets/sheet1.xml').matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
          const c = {}; for (const [, col, attrs, v] of r.matchAll(/<c r="([A-Z]+)\d+"([^>]*)>(?:<f>[^<]*<\/f>)?<v>([^<]*)<\/v>/g)) c[col] = /t="s"/.test(attrs) ? words[+v] : v;
          // B number, C name, E service type, G state; revenue ($k) and MWh: J/K homes, M/N businesses
          if (c.E !== 'Bundled' || !/^[A-Z]{2}$/.test(c.G || '')) continue;
          const avg = (a, b) => +c[a] > 0 && +c[b] > 0 ? round(100 * c[a] / c[b], 2) : null, biz = avg('M', 'N'), res = avg('J', 'K');
          if (biz || res) (rows[+c.B] ||= { name: c.C, st: {} }).st[c.G] = [biz, res];
        }
        need(Object.keys(rows).length > 1000 && rows[19876]?.st.VA?.[0] > 4 && rows[15270]?.st.DC?.[1] > 4, 'layout changed');
        return { year: y, rows };
      }
      throw new Error('no yearly file found');
    } finally { await rm(dir, { recursive: true, force: true }); }
  },

  srec() {
    const now = (year - 1999) * 12 + today.getMonth() + 1, from = now - 5, out = {}; // GATS numbers months from January 1999
    for (const st of ['DC', 'DE', 'MD', 'NJ', 'OH', 'PA', 'VA']) {
      const html = text('https://gats.pjm-eis.com/GATS2/PublicReports/SolarWeightedAveragePrice/Filter', '--data', new URLSearchParams({
        HiddenSelectedState: st, HiddenSelectedFromTimeID: from, HiddenSelectedToTimeID: now, HiddenSelectedCompPeriod: 'ALL', SelectedState_VI: st, SelectedState: st,
        SelectedFromTimeID_VI: from, SelectedToTimeID_VI: now, SelectedCompPeriod_VI: 'ALL', SelectedCompPeriod: 'ALL', SubmitButton: 'Submit' }).toString());
      const cells = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '|').replace(/&nbsp;/g, '').split('|').map(s => s.trim()).filter(Boolean), rows = [];
      for (let i = 0; i < cells.length - 10; i++) if (/^[A-Z][a-z]{2}$/.test(cells[i]) && /^20\d\d$/.test(cells[i + 1]) && cells[i + 2] === st)
        rows.push({ when: `${cells[i]} ${cells[i + 1]}`, traded: +cells[i + 5].replace(/,/g, ''), price: +cells[i + 9].replace(/[$,]/g, '') });
      const used = rows.filter(r => r.traded > 0 && r.price > 0).slice(0, 3), n = used.reduce((s, r) => s + r.traded, 0); // newest first
      if (n > 500) out[st] = { price: round(used.reduce((s, r) => s + r.traded * r.price, 0) / n, 2), traded: n, from: used.at(-1).when, to: used[0].when };
    }
    need(out.DC?.price > 20 && out.DC.price < 600 && out.MD?.price > 3 && out.PA?.price > 1 && out.VA, 'report layout changed');
    return out;
  },

  async bench(old) {
    const newest = s3List('ATB/electricity/csv/', true).filter(p => /\/20\d\d\/$/.test(p)).sort().at(-1);
    const key = s3List(newest).filter(k => /ATBe\.csv$/.test(k)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
    if (old && old.file === key) return old; // 300 MB; read it only when NREL publishes a new one
    const out = { edition: +key.match(/csv\/(\d{4})/)[1], file: key, om: { biz: {}, res: {} }, capex: { biz: {}, res: {} } };
    const p = spawn('curl', ['-sSf', '-m', '900', S3 + key]); let head = null;
    for await (const line of createInterface({ input: p.stdout })) {
      if (!head) { head = line.replace(/^\uFEFF/, '').split(','); continue; }
      if (!/,(CommPV|ResPV),/.test(line) || !/,(Fixed O&M|CAPEX),/.test(line)) continue;
      const c = line.split(',').slice(0, head.length), g = n => c[head.indexOf(n)]; // the fields used come before any quoted text
      if (g('core_metric_case') !== 'R&D' || g('scenario') !== 'Moderate' || g('techdetail') !== 'Class5') continue;
      out[g('core_metric_parameter') === 'CAPEX' ? 'capex' : 'om'][g('technology') === 'CommPV' ? 'biz' : 'res'][g('core_metric_variable')] = round(+g('value'), 2);
    }
    need(out.om.biz[year] > 3 && out.om.biz[year] < 60 && out.capex.res[year] > 500, 'layout changed');
    for (const a of [out.om, out.capex]) for (const k in a) a[k] = Object.fromEntries(Object.entries(a[k]).filter(([y]) => y >= year - 1 && y <= year + 5));
    out.dollars = out.edition - 2; // each edition is in dollars of two years earlier
    return out;
  },

  async cost(old) {
    const newest = s3List('tracking-the-sun/', true).filter(p => /\/20\d\d\/$/.test(p)).sort().at(-1), edition = +newest.match(/(\d{4})\/$/)[1];
    if (old && old.edition === edition) return old;
    const { parquetReadObjects } = await import('hyparquet'), { compressors } = await import('hyparquet-compressors');
    const from = edition - 3, out = { edition, from, to: edition - 1, st: {} }, bins = [[100, 'a'], [1000, 'b'], [Infinity, 'c']];
    for (const key of s3List(newest).filter(k => /parquet$/.test(k))) {
      const st = key.match(/state=(..)/)?.[1]; if (!st) continue;
      const b = curl(S3 + key), file = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), g = {};
      for (const r of await parquetReadObjects({ file, compressors, columns: ['installation_date', 'pv_system_size_dc', 'total_installed_price', 'customer_segment', 'technology_type'] })) {
        const y = r.installation_date instanceof Date ? r.installation_date.getFullYear() : 0, kw = r.pv_system_size_dc, w = r.total_installed_price / kw / 1000;
        if (y < from || y > edition - 1 || !(kw > 0) || !(w > 0.5 && w < 15) || r.technology_type !== 'pv-only' || r.customer_segment === '-1') continue;
        (g[r.customer_segment === 'RES' ? 'res' : bins.find(x => kw <= x[0])[1]] ||= []).push(w);
      }
      for (const k in g) { if (g[k].length < 20) continue; g[k].sort((x, y) => x - y); (out.st[st] ||= {})[k] = [0.2, 0.5, 0.8].map(p => round(median(g[k], p), 2)).concat(g[k].length); }
    }
    need(Object.keys(out.st).length >= 8, 'too few states');
    return out;
  },

  tax() {
    const html = text('https://taxfoundation.org/data/all/state/state-corporate-income-tax-rates-brackets/');
    const cells = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '|').replace(/&nbsp;|&#160;/g, ' ').split('|').map(s => s.trim()).filter(Boolean), st = {}, from = cells.indexOf('Alabama');
    const name = s => STATES[s.replace(/\s*\([a-z, ]+\)$/, '')];
    for (let i = from; i < cells.length; i++) {
      const id = name(cells[i]); if (id === 'AL' && i > from + 3) break; // the page repeats the table for earlier years
      if (!id) continue;
      const v = /^([\d.]+)%$/.exec(cells[i + 1] || '');
      if (v) st[id] = Math.max(st[id] || 0, +v[1]); else st[id] ??= 0;
    }
    const y = +(html.match(/(20\d\d) State Corporate Income Tax Rates/)?.[1] || 0);
    need(Object.keys(st).length === 51 && st.VA >= 4 && st.VA <= 9 && st.WY === 0 && Object.values(st).every(v => v < 14), `read ${Object.keys(st).length} states`);
    return { year: y || year, st };
  },

  cpi() {
    const d = JSON.parse(text('https://api.bls.gov/publicAPI/v1/timeseries/data/', '-H', 'Content-Type: application/json', '-d', JSON.stringify({ seriesid: ['CUUR0000SA0'], startyear: String(year - 9), endyear: String(year) })));
    const v = d.Results.series[0].data.filter(x => +x.value > 0 && /^M(0\d|1[0-2])$/.test(x.period)).map(x => ({ y: +x.year, m: +x.period.slice(1), v: +x.value })), by = {};
    for (const x of v) (by[x.y] ||= []).push(x.v);
    const ys = Object.keys(by).map(Number).sort(), hi = v[0], lo = v.at(-1), span = hi.y - lo.y + (hi.m - lo.m) / 12;
    need(span > 5 && hi.v > 250, 'incomplete');
    return { rise: round((Math.pow(hi.v / lo.v, 1 / span) - 1) * 100, 2), from: lo.y, to: hi.y, latest: hi.v, year: Object.fromEntries(ys.map(y => [y, round(by[y].reduce((a, b) => a + b) / by[y].length, 2)])) };
  },
};

let old = {};
try { old = vm.runInNewContext(await readFile(OUT, 'utf8') + ';FIN_PRICES'); } catch {}
old = JSON.parse(JSON.stringify(old)); if (!old.got) old = { got: {} };
const ask = process.argv.slice(2), out = { got: { ...old.got } }; let failed = 0;
for (const k of Object.keys(SECTIONS)) {
  if (ask.length && !ask.includes(k)) { out[k] = old[k]; continue; }
  try { out[k] = await SECTIONS[k](old[k]); out.got[k] = today.toISOString().slice(0, 10); console.log('✓', k); }
  catch (e) { failed++; out[k] = old[k]; console.log('–', k, out[k] ? 'kept the saved copy' : 'missing', '(' + e.message.split('\n')[0] + ')'); }
}
if (Object.keys(SECTIONS).some(k => !out[k])) { console.error('A section has never been saved; nothing was written.'); process.exit(1); }
await writeFile(OUT, '// Public prices and benchmarks. Made by scripts/update-prices.mjs, which lists the sources; do not edit.\nconst FIN_PRICES=' + JSON.stringify(out) + ';\n');
if (failed) process.exitCode = 2; // shows in the run log; the file is still good
