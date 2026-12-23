// Site address → location, the utilities whose territory covers it, and whether it is in an energy community.
// Free federal services, no key: Census geocoder, the HIFLD electric service territory map, and the NETL energy community maps.
const GEO = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const TERRITORY = 'https://services3.arcgis.com/OYP7N6mAJJCyH6hd/arcgis/rest/services/Electric_Retail_Service_Territories_HIFLD/FeatureServer/0/query';
const NETL = 'https://arcgis.netl.doe.gov/server/rest/services/Hosted';

const fail = (res, status, msg) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: msg });
};
async function getJson(url, ms = 12000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  if (d.error) throw new Error(d.error.message || 'service error');
  return d;
}
const at = (lat, lon, fields) => new URLSearchParams({ geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', inSR: '4326',
  spatialRel: 'esriSpatialRelIntersects', outFields: fields, returnGeometry: 'false', f: 'json' });

async function utilities(lat, lon) {
  const d = await getJson(`${TERRITORY}?${at(lat, lon, 'ID,NAME,CUSTOMERS')}`);
  return (d.features || []).map(f => f.attributes).filter(a => a.ID).map(a => ({ id: String(a.ID), name: String(a.NAME || ''), customers: Math.max(0, +a.CUSTOMERS || 0) }))
    .sort((a, b) => b.customers - a.customers).slice(0, 8);
}

let _layers = null; // names of the newest coal-closure and fossil-employment maps, found once per server start
async function energyLayers() {
  if (_layers) return _layers;
  const names = ((await getJson(`${NETL}?f=json`)).services || []).map(s => s.name.split('/').pop());
  const newest = re => names.filter(n => re.test(n)).sort().pop();
  const l = [newest(/^20\d\d_Coal_Closure_Energy_Communities$/i), newest(/^20\d\d_MSAs_NonMSAs_that_are_Energy_Communities$/i)];
  if (!l[0] || !l[1]) throw new Error('energy community maps not found');
  return _layers = l;
}
async function energy(lat, lon) {
  const [coal, msa] = await energyLayers();
  const hit = async n => ((await getJson(`${NETL}/${n}/FeatureServer/0/query?${at(lat, lon, '*')}`)).features || []).map(f => f.attributes);
  const [a, b] = await Promise.all([hit(coal), hit(msa)]);
  const qualifies = x => !/^no/i.test(x.ec_qual_status || '');
  const why = [a.length && 'a coal closure area', b.some(qualifies) && 'a fossil fuel employment area'].filter(Boolean);
  return { yes: why.length > 0, why, year: Math.max(+coal.slice(0, 4), +msa.slice(0, 4)) };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return fail(res, 405, 'Method not allowed'); }
  const from = req.headers['sec-fetch-site']; // same-origin only, as in pvwatts.js
  if (from && from !== 'same-origin') return fail(res, 403, 'Forbidden');

  const address = String(req.query.address || '').replace(/\s+/g, ' ').trim();
  let lat = parseFloat(req.query.lat), lon = parseFloat(req.query.lon), st = '', zip = '', label = '';
  try {
    if (address) {
      if (address.length > 200) return fail(res, 400, 'The address is too long');
      const d = await getJson(`${GEO}?${new URLSearchParams({ address, benchmark: 'Public_AR_Current', format: 'json' })}`, 15000);
      const m = d.result && d.result.addressMatches && d.result.addressMatches[0];
      if (!m) return fail(res, 404, 'Address not found');
      lat = m.coordinates.y; lon = m.coordinates.x; label = m.matchedAddress;
      st = (m.addressComponents && m.addressComponents.state) || ''; zip = (m.addressComponents && m.addressComponents.zip) || '';
    } else if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return fail(res, 400, 'Enter an address');
    // A map that is down leaves its answer out; the app then uses its saved ZIP code list
    const [u, e] = await Promise.allSettled([utilities(lat, lon), energy(lat, lon)]);
    for (const r of [u, e]) if (r.status === 'rejected') console.error('site map error:', r.reason && r.reason.message);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.status(200).json({ lat, lon, st, zip, label, utils: u.status === 'fulfilled' ? u.value : null, energy: e.status === 'fulfilled' ? e.value : null });
  } catch (err) {
    console.error('site lookup error:', err.message);
    return fail(res, err.name === 'TimeoutError' ? 504 : 502, 'Could not reach the address service');
  }
};
