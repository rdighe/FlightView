// Flight data from outside services:
//   - FlightStats (flightstats.js; free, no key): every leg of a number on a date, with times, gates and aircraft.
//   - AeroDataBox (RapidAPI, only with the AERODATABOX_KEY secret): schedules, live times, terminals, gates, aircraft.
//   - adsbdb (free, no key): the route a callsign usually flies, for adding flights without AeroDataBox.
//   - adsb.lol (free, no key): where a callsign's aircraft is right now.
// Upstream answers are cached briefly (AeroDataBox's in D1 too, shared by everyone; see adbGet), and upstream errors
// never reach the client verbatim.
import { airportByIata, airportByIcao, aircraftName, callsignFor, distanceKm, parseFlightNumber } from './data.js';
import { flightstatsLookup, fsEnabled } from './flightstats.js';

const UA = 'FlightView/1.0 (+https://flightview.rohandighe1.workers.dev)';
const ADB_HOST = 'aerodatabox.p.rapidapi.com';

/** Thrown when a service fails; the API turns it into a plain 502. */
export class UpstreamError extends Error {}

export async function getJson(url, headers = {}, timeout = 8000) {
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
export async function cached(key, ttl, load) {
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

/* Times to "2026-11-23T23:30:00Z". AeroDataBox writes them as "2026-11-23 23:30Z" (utc) and "2026-11-23 16:30-07:00" (local):
   a space, no seconds, so they are parsed field by field rather than trusting Date.parse with non-ISO strings. */
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
export function parseTime(t) {
  if (typeof t === 'number') return isFinite(t) ? t : NaN;
  const m = TIME_RE.exec(String(t || '').trim()); if (!m) return NaN;
  const [, y, mo, d, h, mi, sec = '0', z = 'Z'] = m;
  const off = /^z$/i.test(z) ? 0 : (z[0] === '-' ? -1 : 1) * (+z.slice(1, 3) * 60 + +z.slice(-2));
  return Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec) - off * 6e4;
}
const iso = t => { const n = parseTime(t); return isFinite(n) ? new Date(n).toISOString().replace(/\.\d{3}Z$/, 'Z') : null; };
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
  // revisedTime is the airline's latest gate time, predictedTime AeroDataBox's own model; runwayTime is wheels up or down,
  // but while a flight is still in the air the arrival runwayTime is an estimate (seen on real responses), so it only
  // counts as actual once the flight has arrived.
  const gone = /^(departed|en-route|arrived|diverted)$/.test(status), there = status === 'arrived';
  // predictedTime is AeroDataBox's own model: only within a day of departure (weeks out it has put the arrival at the
  // departure time). revisedTime is the airline's own update and always counts.
  const near = Math.abs(Date.parse(sched_dep) - Date.now()) < 864e5 || gone;
  const est_dep = adbTime(d, 'revisedTime') || (near ? adbTime(d, 'predictedTime') : null);
  const est_arr = adbTime(a, 'revisedTime') || (there ? null : adbTime(a, 'runwayTime')) || (near ? adbTime(a, 'predictedTime') : null);
  const act_dep = gone ? adbTime(d, 'runwayTime') || adbTime(d, 'revisedTime') : null, act_arr = there ? adbTime(a, 'runwayTime') || adbTime(a, 'revisedTime') : null;
  if (status === 'scheduled' && est_dep && sched_dep && Date.parse(est_dep) - Date.parse(sched_dep) >= 15 * 6e4) status = 'delayed';
  const model = str(f.aircraft?.model), reg = str(f.aircraft?.reg).toUpperCase();
  const al = f.airline || {};
  const loc = f.location && isFinite(f.location.lat) && isFinite(f.location.lon) ? f.location : null;
  return blankFlight({
    number: p?.number || str(f.number).replace(/\s/g, ''), date: (str(d.scheduledTime?.local || d.scheduledTimeLocal).slice(0, 10)) || date,
    airline: al.name || al.iata ? { iata: str(al.iata) || p?.iata || '', icao: str(al.icao) || p?.icao || '', name: str(al.name) } : null,
    from, to, sched_dep, sched_arr, est_dep, est_arr, act_dep, act_arr,
    dep_terminal: str(d.terminal), dep_gate: str(d.gate), arr_terminal: str(a.terminal), arr_gate: str(a.gate), baggage: str(a.baggageBelt),
    status, aircraft: model || reg ? { name: model, code: '', reg } : null,
    distance_km: distanceKm(from, to) ?? (isFinite(f.greatCircleDistance?.km) ? Math.round(f.greatCircleDistance.km) : null),
    duration_min: durationMin(sched_dep, sched_arr), source: 'aerodatabox',
    // Not part of the stored Flight: used by the inbound-aircraft lookup.
    // Which estimates are the airline's own (revisedTime), not AeroDataBox's model: refreshFlight prefers those.
    _airline_est: { dep: !!adbTime(d, 'revisedTime'), arr: !!adbTime(a, 'revisedTime') },
    _callsign: str(f.callSign).replace(/\s/g, ''), _codeshare: f.codeshareStatus === 'IsCodeshared',
    _position: loc ? { lat: loc.lat, lon: loc.lon, alt_ft: loc.pressureAltitude?.feet ?? loc.altitude?.feet ?? null, gs_kt: loc.groundSpeed?.kt ?? null,
      track: loc.trueTrack?.deg ?? null, on_ground: false, at: iso(loc.reportedAtUtc) } : null
  });
}

/* AeroDataBox calls cost quota, so every answer is kept and shared: by everyone asking about the same flight number and
   date (or registration and date), across isolates (D1 table fv_adb_cache), with concurrent requests sharing one fetch.
   The caller says how old an answer may be (see refreshTtl in status.js). Failures are remembered for 10 minutes, so a
   broken key or an exhausted quota is not hammered. */
const ADB_ERR_TTL = 600;
const adbMemory = new Map(), adbInflight = new Map();
async function adbGet(env, path, maxAge) {
  const key = 'adb:' + path, now = Date.now();
  const fresh = e => e && now - e.at < (e.err ? Math.min(maxAge, ADB_ERR_TTL) : maxAge) * 1000;
  const use = e => { if (e.err) throw new UpstreamError(e.err); return e.v; };
  let e = adbMemory.get(key);
  if (fresh(e)) return use(e);
  if (adbInflight.has(key)) return use(await adbInflight.get(key));
  const job = (async () => {
    const row = env.DB && await env.DB.prepare('SELECT body, fetched FROM fv_adb_cache WHERE key = ?').bind(key).first().catch(() => null);
    if (row) { const b = JSON.parse(row.body); const hit = { v: b.v ?? null, err: b.err || '', at: row.fetched }; if (fresh(hit)) return hit; }
    const base = env.AERODATABOX_BASE || `https://${ADB_HOST}`; // AERODATABOX_BASE only for local tests against fixtures
    let out;
    try { out = { v: await getJson(base + path, { 'X-RapidAPI-Key': env.AERODATABOX_KEY, 'X-RapidAPI-Host': ADB_HOST }, 10000), err: '', at: Date.now() }; }
    catch (x) { if (!(x instanceof UpstreamError)) throw x; out = { v: null, err: x.message, at: Date.now() }; }
    if (env.DB) await env.DB.prepare('INSERT OR REPLACE INTO fv_adb_cache (key, body, fetched) VALUES (?, ?, ?)').bind(key, JSON.stringify({ v: out.v, err: out.err || undefined }), out.at).run().catch(e => console.error('adb cache', e.message));
    return out;
  })();
  adbInflight.set(key, job);
  try { e = await job; } finally { adbInflight.delete(key); }
  if (adbMemory.size > 500) adbMemory.clear();
  adbMemory.set(key, e);
  return use(e);
}
/** When the shared answer for this number and date was fetched (ms), or null. */
export const adbFetchedAt = (number, date) => adbMemory.get(`adb:${numberPath(number, date)}`)?.at ?? null;

const numberPath = (number, date) => `/flights/number/${encodeURIComponent(number)}/${date}?withAircraftImage=false&withLocation=false`;
function adbLegs(list, date, byNumber) {
  let all = (Array.isArray(list) ? list : []).map(f => f && adbFlight(f, date)).filter(Boolean);
  // A number can come back as the operating flight plus codeshare copies; keep the operator's, unless the number asked
  // for is itself a codeshare (then its copies are all there is).
  // By registration, every marketing number of each leg comes back too (LH 454 as OS 7325, UA 8829, ...): same rule.
  if (all.some(x => !x._codeshare)) all = all.filter(x => !x._codeshare);
  // "Both" date matching also returns legs that only arrive on that date; keep the ones departing on it when there are any.
  if (byNumber && all.some(x => x.date === date)) all = all.filter(x => x.date === date);
  const seen = new Set(), out = [];
  for (const x of all.sort((a, b) => String(a.sched_dep).localeCompare(String(b.sched_dep)))) {
    const k = `${x.from.iata}-${x.to.iata}-${x.sched_dep}`; if (seen.has(k)) continue;
    seen.add(k); out.push(x);
  }
  return out;
}
const publicLeg = ({ _callsign, _codeshare, _position, ...x }) => x;

/** Every leg AeroDataBox knows for this number and local departure date, in departure order (WN1234 can have several).
 *  maxAge: how old a shared answer may be, in seconds. */
export async function aerodataboxLookup(env, number, date, maxAge = 120) {
  const p = parseFlightNumber(number); if (!p) return [];
  return adbLegs(await adbGet(env, numberPath(p.number, date), maxAge), date, true).map(publicLeg);
}

/** What one aircraft (by registration) flies on a local date, with its position when airborne, for "where's my plane". */
export async function aerodataboxByReg(env, reg, date, maxAge = 300) {
  const r = String(reg || '').toUpperCase().replace(/[^A-Z0-9-]/g, ''); if (!r) return [];
  return adbLegs(await adbGet(env, `/flights/reg/${encodeURIComponent(r)}/${date}?withAircraftImage=false&withLocation=true`, maxAge), date, false);
}

/** Drop shared answers older than three days (run from the cron). */
export const pruneAdbCache = env => env.DB.prepare('DELETE FROM fv_adb_cache WHERE fetched < ?').bind(Date.now() - 3 * 864e5).run();

/** Lookup used by /api/lookup and TripBook import: FlightStats, then AeroDataBox when there is a key, then adsbdb.
 *  Every leg the number flies that day comes back, so the person picks theirs (UA 794: SAV→EWR, EWR→SFO, SFO→SAN). */
export async function lookupFlight(env, number, date) {
  if (fsEnabled(env)) {
    try { const c = await flightstatsLookup(env, number, date); if (c.length) return { candidates: c, source: 'flightstats' }; }
    catch (e) { if (!(e instanceof UpstreamError)) throw e; console.error('FlightStats lookup failed', e.message); }
  }
  if (env.AERODATABOX_KEY) {
    try { const c = await aerodataboxLookup(env, number, date); if (c.length) return { candidates: c, source: 'aerodatabox' }; }
    catch (e) { console.error('AeroDataBox lookup failed', e.message); } // fall back to adsbdb below
  }
  return { candidates: await adsbdbLookup(number, date), source: 'adsbdb' };
}

/* ---------- adsb.lol ---------- */

/** Where the aircraft flying this callsign (or with this registration, by = 'reg') is now, or null. */
export async function livePosition(callsign, by = 'callsign') {
  const j = await cached(`adsblol:${by}:${callsign}`, 20, () => getJson(`https://api.adsb.lol/v2/${by}/${encodeURIComponent(callsign)}`, {}, 6000));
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
