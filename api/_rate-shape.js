// Compact form of an OpenEI rate, shared by api/rates.js (live lookup) and scripts/update-rates.mjs
// (saved copy). The leading underscore keeps Vercel from publishing this file as an endpoint.
const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyz';
const num = v => (v === '' || v == null || !Number.isFinite(+v) ? null : +v);
const day = v => { // epoch seconds from the API, a date string in the CSV (sometimes with year "24" or "0024")
  if (v === '' || v == null) return '';
  if (/^\d{7,}$/.test(String(v))) return new Date(+v * 1000).toISOString().slice(0, 10);
  const m = /^(\d{1,4})-(\d\d)-(\d\d)/.exec(String(v));
  return m ? `${+m[1] < 100 ? 2000 + +m[1] : m[1]}-${m[2]}-${m[3]}` : '';
};
// 12 months of 24 period numbers → 288 characters, one per hour
const schedule = s => (Array.isArray(s) && s.length === 12 ? s.map(r => r.map(p => LETTERS[p]).join('')).join('') : '');
const tiers = s => (Array.isArray(s) ? s.map(p => (p || []).map(t => {
  const o = { rate: num(t.rate) || 0 };
  if (num(t.adj)) o.adj = num(t.adj);
  if (num(t.max) != null) o.max = num(t.max);
  if (t.unit && t.unit !== 'kWh') o.unit = t.unit;
  return o;
})) : []);
const any = s => s.some(p => p.some(t => t.rate || t.adj));

function shapeRate(r) {
  const out = {
    id: r.label, util: r.utility, name: String(r.name || '').trim(), sector: r.sector || '', service: r.servicetype || '',
    start: day(r.startdate), end: day(r.enddate), src: /^https?:\/\//.test(r.source || '') ? r.source : '',
  };
  if (num(r.peakkwcapacitymin) != null) out.kwMin = num(r.peakkwcapacitymin);
  if (num(r.peakkwcapacitymax) != null) out.kwMax = num(r.peakkwcapacitymax);
  if (num(r.fixedchargefirstmeter)) { out.fixed = num(r.fixedchargefirstmeter); out.fixedUnit = r.fixedchargeunits || '$/month'; }
  const min = num(r.mincharge) || num(r.minmonthlycharge);
  if (min) { out.min = min; out.minUnit = r.minchargeunits || '$/month'; }
  const flat = tiers(r.flatdemandstructure), dem = tiers(r.demandratestructure);
  if (any(flat)) { out.flat = flat; out.flatM = (r.flatdemandmonths || Array(12).fill(0)).map(p => LETTERS[p]).join(''); }
  if (any(dem)) { out.dem = dem; out.demWk = schedule(r.demandweekdayschedule); out.demWe = schedule(r.demandweekendschedule); }
  out.en = tiers(r.energyratestructure);
  out.enWk = schedule(r.energyweekdayschedule); out.enWe = schedule(r.energyweekendschedule);
  // Charges the bill calculation does not cover, shown to the user rather than dropped silently
  const skip = [];
  if (num(r.demandreactivepowercharge)) skip.push('reactive power charge');
  if (num(r.demandratchetpercentage) || num(r.lookbackpercent) || num(r.lookbackPercent) || num(r.lookbackrange) || num(r.lookbackRange)) skip.push('demand ratchet (past peaks setting a minimum demand)');
  if (any(tiers(r.coincidentratestructure))) skip.push('charges set by the grid\'s own peak hour');
  if (num(r.annualmincharge)) skip.push('annual minimum charge');
  if ([r.demandunits, r.flatdemandunit, r.demandrateunit].some(u => u && !/^kW$/i.test(u))) skip.push('demand billed in units other than monthly kW');
  if (skip.length) out.skip = skip;
  return out;
}

// Can the bill calculation use it?
const PER = ['$/month', '$/day', '$/year'], UNITS = ['kWh/kW', 'kWh daily', 'kWh/kW daily'];
function usable(o) {
  const covers = (s, list) => s.length === 288 && [...s].every(c => list[parseInt(c, 36)] && list[parseInt(c, 36)].length);
  return !!(o.start && o.en.length && covers(o.enWk, o.en) && covers(o.enWe, o.en)
    && (!o.dem || (covers(o.demWk, o.dem) && covers(o.demWe, o.dem)))
    && (!o.fixed || PER.includes(o.fixedUnit)) && (!o.min || PER.includes(o.minUnit))
    && o.en.every(p => p.every(t => !t.unit || UNITS.includes(t.unit))));
}

module.exports = { shapeRate, usable };
