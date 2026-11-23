// Flight data from outside services:
//   - AeroDataBox (RapidAPI, only with the AERODATABOX_KEY secret): schedules, live times, terminals, gates, aircraft.
//   - adsbdb (free, no key): the route a callsign usually flies, for adding flights without AeroDataBox.
//   - adsb.lol (free, no key): where a callsign's aircraft is right now.
// Upstream answers are cached briefly with the Cache API, and upstream errors never reach the client verbatim.
import { airportByIata, airportByIcao, aircraftName, callsignFor, distanceKm, parseFlightNumber } from './data.js';

const UA = 'FlightView/1.0 (+https://flightview.rohandighe1.workers.dev)';
const ADB_HOST = 'aerodatabox.p.rapidapi.com';

/** Thrown when a service fails; the API turns it into a plain 502. */
export class UpstreamError extends Error {}

async function getJson(url, headers = {}, timeout = 8000) {
  let r;
  try { r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeout) }); }
  catch (e) { throw new UpstreamError(`${new URL(url).host}: ${e.name}`); }
  if (r.status === 204 || r.status === 404) return null; // "no such flight" on all three services
  if (!r.ok) throw new UpstreamError(`${new URL(url).host}: HTTP ${r.status}`);
  try { return await r.json(); } catch { throw new UpstreamError(`${new URL(url).host}: bad JSON`); }
}

/* A small read-through cache: this isolate's memory first, then the Cache API (shared by isolates in a data centre, but a
   no-op on workers.dev, hence the memory layer). Cache API keys must be URLs, so keys become synthetic ones. */
const memory = new Map();
async function cached(key, ttl, load) {
  const m = memory.get(key);
  if (m && m.until > Date.now()) return m.v;
  const cache = globalThis.caches?.default, req = new Request(`https://cache.flightview.internal/${encodeURIComponent(key)}`);
  const hit = cache && await cache.match(req).catch(() => null);
  let v;
  if (hit) v = (await hit.json()).v;
  else {
    v = await load();
    if (cache) await cache.put(req, new Response(JSON.stringify({ v }), { headers: { 'Cache-Control': `max-age=${ttl}` } })).catch(() => {});
  }
  if (memory.size > 500) memory.clear(); // crude bound; entries are short-lived anyway
  memory.set(key, { v, until: Date.now() + ttl * 1000 });
  return v;
}

const iso = t => { const n = typeof t === 'number' ? t : Date.parse(String(t || '').trim().replace(' ', 'T')); return isFinite(n) ? new Date(n).toISOString().replace(/\.\d{3}Z$/, 'Z') : null; };
const str = v => (v == null ? '' : String(v)).trim();

/** A complete Flight draft with every field present, so clients see one shape. */
export function blankFlight(over = {}) {
  return { number: '', airline: null, date: '', from: null, to: null, sched_dep: null, sched_arr: null, est_dep: null, est_arr: null,
    act_dep: null, act_arr: null, dep_terminal: '', dep_gate: '', arr_terminal: '', arr_gate: '', baggage: '', status: 'scheduled',
    aircraft: null, distance_km: null, duration_min: null, seat: '', cabin: '', reason: '', confirmation: '', notes: '', source: 'manual',
    share_token: null, ...over };
}
export const durationMin = (dep, arr) => { const d = (Date.parse(arr) - Date.parse(dep)) / 6e4; return isFinite(d) && d > 0 && d < 30 * 60 ? Math.round(d) : null; };

/* ---------- adsbdb ---------- */

function adsbdbAirport(a) {
  if (!a) return null;
  const known = airportByIata(a.iata_code) || airportByIcao(a.icao_code);
  if (known) return known;
  if (!isFinite(a.latitude) || !isFinite(a.longitude)) return null;
  return { iata: str(a.iata_code), icao: str(a.icao_code), name: str(a.name), city: str(a.municipality), country: str(a.country_iso_name),
    lat: +(+a.latitude).toFixed(4), lon: +(+a.longitude).toFixed(4), tz: '' };
}

/** Routes for a flight number from adsbdb: asks for every ICAO callsign the airline might use and the IATA number at
 *  once, and returns each distinct route (an airline's number can mean different routes under different callsigns), so
 *  the person picks the right one. adsbdb knows routes, not schedules: times stay null for the person to fill in. */
export async function adsbdbLookup(number, date) {
  const p = parseFlightNumber(number); if (!p) return [];
  const tries = [...new Set([...p.airlines.slice(0, 3).map(a => callsignFor(a.icao, p.digits, p.suffix)), p.number].filter(Boolean))];
  const routes = await Promise.all(tries.map(cs => cached(`adsbdb:${cs}`, 6 * 3600,
    async () => (await getJson(`https://api.adsbdb.com/v0/callsign/${encodeURIComponent(cs)}`))?.response?.flightroute || null).catch(() => null)));
  const seen = new Set(), out = [];
  for (const route of routes) {
    if (!route) continue;
    const from = adsbdbAirport(route.origin), to = adsbdbAirport(route.destination);
    if (!from || !to) continue;
    const k = `${from.icao || from.iata}-${to.icao || to.iata}`; if (seen.has(k)) continue; seen.add(k);
    const al = route.airline;
    out.push(blankFlight({ number: p.number, date, from, to, source: 'adsbdb', distance_km: distanceKm(from, to),
      airline: al ? { iata: str(al.iata) || p.iata, icao: str(al.icao), name: str(al.name) } : p.airlines[0] ? { iata: p.airlines[0].iata, icao: p.airlines[0].icao, name: p.airlines[0].name } : null }));
  }
  return out;
}

/* ---------- AeroDataBox ---------- */

const ADB_STATUS = { Expected: 'scheduled', CheckIn: 'scheduled', Boarding: 'scheduled', GateClosed: 'scheduled', Delayed: 'delayed',
  Departed: 'departed', EnRoute: 'en-route', Approaching: 'en-route', Arrived: 'arrived', Canceled: 'cancelled', CanceledUncertain: 'cancelled',
  Diverted: 'diverted', Unknown: 'unknown' };

// AeroDataBox has sent times both as {scheduledTime: {utc, local}} and as scheduledTimeUtc; read either.
const adbTime = (m, name) => iso(m?.[name]?.utc ?? m?.[`${name}Utc`]);

function adbAirport(a) {
  if (!a) return null;
  const known = airportByIata(a.iata) || airportByIcao(a.icao);
  if (known) return known;
  const lat = a.location?.lat, lon = a.location?.lon;
  if (!isFinite(lat) || !isFinite(lon)) return null;
  return { iata: str(a.iata), icao: str(a.icao), name: str(a.name || a.shortName), city: str(a.municipalityName), country: str(a.countryCode).toUpperCase(),
    lat: +(+lat).toFixed(4), lon: +(+lon).toFixed(4), tz: str(a.timeZone) };
}

function adbFlight(f, date) {
  const d = f.departure || {}, a = f.arrival || {};
  const from = adbAirport(d.airport), to = adbAirport(a.airport);
  if (!from || !to) return null;
  const p = parseFlightNumber(f.number);
  const sched_dep = adbTime(d, 'scheduledTime'), sched_arr = adbTime(a, 'scheduledTime');
  let status = ADB_STATUS[f.status] || 'unknown';
  const est_dep = adbTime(d, 'revisedTime') || adbTime(d, 'predictedTime'), est_arr = adbTime(a, 'revisedTime') || adbTime(a, 'predictedTime');
  if (status === 'scheduled' && est_dep && sched_dep && Date.parse(est_dep) - Date.parse(sched_dep) >= 15 * 6e4) status = 'delayed';
  const model = str(f.aircraft?.model), reg = str(f.aircraft?.reg);
  const al = f.airline || {};
  return blankFlight({
    number: p?.number || str(f.number).replace(/\s/g, ''), date: (str(d.scheduledTime?.local || d.scheduledTimeLocal).slice(0, 10)) || date,
    airline: al.name || al.iata ? { iata: str(al.iata) || p?.iata || '', icao: str(al.icao) || p?.icao || '', name: str(al.name) } : null,
    from, to, sched_dep, sched_arr, est_dep, est_arr, act_dep: adbTime(d, 'runwayTime'), act_arr: adbTime(a, 'runwayTime'),
    dep_terminal: str(d.terminal), dep_gate: str(d.gate), arr_terminal: str(a.terminal), arr_gate: str(a.gate), baggage: str(a.baggageBelt),
    status, aircraft: model || reg ? { name: model, code: '', reg } : null,
    distance_km: distanceKm(from, to) ?? (isFinite(f.greatCircleDistance?.km) ? Math.round(f.greatCircleDistance.km) : null),
    duration_min: durationMin(sched_dep, sched_arr), source: 'aerodatabox'
  });
}

/** Every leg AeroDataBox knows for this number and local departure date (codeshare copies dropped). */
export async function aerodataboxLookup(env, number, date, ttl = 120) {
  const p = parseFlightNumber(number); if (!p) return [];
  const url = `https://${ADB_HOST}/flights/number/${encodeURIComponent(p.number)}/${date}?withAircraftImage=false&withLocation=false`;
  const list = await cached(`adb:${p.number}:${date}`, ttl, () => getJson(url, { 'X-RapidAPI-Key': env.AERODATABOX_KEY, 'X-RapidAPI-Host': ADB_HOST }, 10000));
  const seen = new Set(), out = [];
  for (const f of Array.isArray(list) ? list : []) {
    if (f?.codeshareStatus === 'IsCodeshared') continue;
    const x = adbFlight(f, date); if (!x) continue;
    const k = `${x.from.iata}-${x.to.iata}-${x.sched_dep}`; if (seen.has(k)) continue;
    seen.add(k); out.push(x);
  }
  return out;
}

/** Lookup used by /api/lookup and TripBook import: AeroDataBox when there is a key, else adsbdb. */
export async function lookupFlight(env, number, date) {
  if (env.AERODATABOX_KEY) {
    try { const c = await aerodataboxLookup(env, number, date); if (c.length) return { candidates: c, source: 'aerodatabox' }; }
    catch (e) { console.error('AeroDataBox lookup failed', e.message); } // fall back to adsbdb below
  }
  return { candidates: await adsbdbLookup(number, date), source: 'adsbdb' };
}

/* ---------- adsb.lol ---------- */

/** Where the aircraft flying this callsign is now, or null. */
export async function livePosition(callsign) {
  const j = await cached(`adsblol:${callsign}`, 20, () => getJson(`https://api.adsb.lol/v2/callsign/${encodeURIComponent(callsign)}`, {}, 6000));
  const ac = (j?.ac || []).filter(a => isFinite(a.lat) && isFinite(a.lon)).sort((x, y) => (x.seen_pos ?? 99) - (y.seen_pos ?? 99))[0];
  if (!ac) return null;
  const now = isFinite(j.now) ? j.now : Date.now(), ground = ac.alt_baro === 'ground';
  return {
    position: { lat: ac.lat, lon: ac.lon, alt_ft: ground ? 0 : isFinite(ac.alt_baro) ? ac.alt_baro : isFinite(ac.alt_geom) ? ac.alt_geom : null,
      gs_kt: isFinite(ac.gs) ? ac.gs : null, track: isFinite(ac.track) ? ac.track : isFinite(ac.true_heading) ? ac.true_heading : null,
      on_ground: ground, at: iso(now - (ac.seen_pos || 0) * 1000) },
    aircraft: { code: str(ac.t), name: aircraftName(ac.t), reg: str(ac.r) }
  };
}
