// Current rate schedules for one utility, from the OpenEI Utility Rate Database.
// Uses OPENEI_API_KEY, or the same key as PVWatts if that is not set.
const { shapeRate, usable } = require('./_rate-shape.js');

const fail = (res, status, msg) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: msg });
};

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return fail(res, 405, 'Method not allowed'); }
  // Same-origin only, as in pvwatts.js: keeps other sites from spending the key's quota
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return fail(res, 403, 'Forbidden');
  const key = process.env.OPENEI_API_KEY || process.env.NREL_API_KEY;
  if (!key) { console.error('OPENEI_API_KEY / NREL_API_KEY not set'); return fail(res, 500, 'Rate lookup is not configured on the server'); }

  // eia = the utility's federal ID number, or utility = its name as OpenEI spells it
  const eia = String(req.query.eia || ''), utility = String(req.query.utility || '').trim();
  if (!/^\d{1,6}$/.test(eia) && (!utility || utility.length > 120)) return fail(res, 400, 'Choose a utility');

  const params = new URLSearchParams({ version: '8', format: 'json', api_key: key, ...(/^\d{1,6}$/.test(eia) ? { eia } : { ratesforutility: utility }),
    detail: 'full', approved: 'true', limit: '500', orderby: 'startdate', direction: 'desc' });
  try {
    const upstream = await fetch(`https://api.openei.org/utility_rates?${params}`, { signal: AbortSignal.timeout(25000) });
    let data = null; try { data = await upstream.json(); } catch (_) {}
    if (!upstream.ok || !data || !Array.isArray(data.items)) {
      const why = data && data.error && (data.error.message || data.error.code || data.error);
      console.error('OpenEI error:', upstream.status, why);
      return fail(res, upstream.status === 429 ? 429 : 502, upstream.status === 429 ? 'Rate lookup limit reached. Try again in an hour' : 'OpenEI did not return rates');
    }
    const today = new Date().toISOString().slice(0, 10);
    const rates = data.items.map(shapeRate).filter(r => usable(r) && r.start >= '2018' && r.start <= today && (!r.end || r.end >= today));
    res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');
    res.status(200).json({ rates });
  } catch (err) {
    console.error('OpenEI proxy error:', err.message);
    return fail(res, err.name === 'TimeoutError' ? 504 : 502, 'Could not reach OpenEI');
  }
};
