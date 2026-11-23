// FlightStats (www.flightstats.com) flight-tracker pages, read for personal use: the owner's own flights and those of
// family and friends, never in bulk. The page for a number and date embeds its data as JSON (__NEXT_DATA__):
//   - flightTracker.otherDays: every leg of that number on the days around the date, with local times and a flightId
//     (UA 794 flies SAV→EWR→SFO→SAN as three legs), which is what lets the person pick the right one;
//   - flightTracker.flight: one leg in full (with &flightId=…): UTC schedule, estimated/actual times, gates, terminals,
//     baggage belt, aircraft, tail number and status.
// Being a guest on someone else's website: an honest User-Agent, only on a person's request or the alert cron for
// flights that are about to fly, answers cached and shared (see fsPage), and no attempt to get past any bot check. If the
// page changes shape or refuses, callers fall back to AeroDataBox and adsbdb. Set FLIGHTSTATS = "off" to stop using it.
import { airportByIata, distanceKm, localToUtc, parseFlightNumber } from './data.js';
import { UpstreamError, blankFlight, durationMin } from './lookup.js';

const UA = 'FlightView/1.0 (personal flight log; +https://flightview.rohandighe1.workers.dev)';
const BASE = 'https://www.flightstats.com/v2/flight-tracker';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const fsEnabled = env => String(env.FLIGHTSTATS || '').toLowerCase() !== 'off';

/* One page fetch, read and reduced to its flightTracker state. Shared answers: this isolate's memory, then the Cache
   API; concurrent requests for the same page share one fetch. maxAge in seconds. Failures are remembered for 10 min. */
const memory = new Map(), inflight = new Map();
const ERR_TTL = 600;
async function fsPage(env, url, maxAge) {
  const now = Date.now(), m = memory.get(url);
  const fresh = e => e && now - e.at < (e.err ? Math.min(maxAge, ERR_TTL) : maxAge) * 1000;
  const use = e => { if (e.err) throw new UpstreamError(e.err); return e.v; };
  if (fresh(m)) return use(m);
  if (inflight.has(url)) return use(await inflight.get(url));
  const job = (async () => {
    const cache = globalThis.caches?.default, key = new Request(`https://cache.flightview.internal/fs/${encodeURIComponent(url)}`);
    const hit = cache && await cache.match(key).catch(() => null);
    if (hit) { const e = await hit.json(); if (fresh(e)) return e; }
    let e;
    try { e = { v: await fetchTracker(env, url), err: '', at: Date.now() }; }
    catch (x) { if (!(x instanceof UpstreamError)) throw x; e = { v: null, err: x.message, at: Date.now() }; }
    if (cache) await cache.put(key, new Response(JSON.stringify(e), { headers: { 'Cache-Control': `max-age=${Math.max(60, maxAge)}` } })).catch(() => {});
    return e;
  })();
  inflight.set(url, job);
  let e; try { e = await job; } finally { inflight.delete(url); }
  if (memory.size > 300) memory.clear();
  memory.set(url, e);
  return use(e);
}

async function fetchTracker(env, url) {
  const base = env.FLIGHTSTATS_BASE; // only for local tests against saved pages
  let r;
  try { r = await fetch(base ? url.replace(BASE, base) : url, { headers: { 'User-Agent': UA, Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(10000) }); }
  catch (e) { throw new UpstreamError(`flightstats: ${e.name}`); }
  if (!r.ok) throw new UpstreamError(`flightstats: HTTP ${r.status}`);
  return trackerFromHtml(await r.text());
}

/** The flightTracker state embedded in a flight-tracker page, or an UpstreamError when the page has no such data. */
export function trackerFromHtml(html) {
  const at = html.indexOf('__NEXT_DATA__');
  if (at < 0) throw new UpstreamError('flightstats: no page data');
  const start = html.indexOf('{', at);
  const end = scanJson(html, start);
  let data; try { data = JSON.parse(html.slice(start, end)); } catch { throw new UpstreamError('flightstats: unreadable page data'); }
  const ft = data?.props?.initialState?.flightTracker;
  if (!ft) throw new UpstreamError('flightstats: no flight data');
  return { flight: ft.flight && ft.flight.flightId ? ft.flight : null, otherDays: Array.isArray(ft.otherDays) ? ft.otherDays : [] };
}
/* End index of the JSON object starting at i (braces counted outside strings). */
function scanJson(s, i) {
  let depth = 0, inStr = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (inStr) { if (c === '\\') j++; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true; else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  throw new UpstreamError('flightstats: truncated page data');
}

const pageUrl = (carrier, digits, date, flightId) => {
  const [y, m, d] = date.split('-').map(Number);
  return `${BASE}/${encodeURIComponent(carrier)}/${encodeURIComponent(digits)}?year=${y}&month=${m}&date=${d}${flightId ? `&flightId=${encodeURIComponent(flightId)}` : ''}`;
};
const str = v => (v == null ? '' : String(v)).trim();
const localToUtcIso = (date, time, tz) => { if (!/^\d{1,2}:\d{2}$/.test(time || '')) return null; const t = localToUtc(date, time, tz); return isFinite(t) ? new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z') : null; };
const iso = t => { const n = Date.parse(t); return isFinite(n) ? new Date(n).toISOString().replace(/\.\d{3}Z$/, 'Z') : null; };
const airline = p => p?.airlines?.[0] ? { iata: p.airlines[0].iata, icao: p.airlines[0].icao, name: p.airlines[0].name } : (p ? { iata: p.iata || '', icao: '', name: '' } : null);
const airportOf = a => (a && (airportByIata(a.iata) || airportByIata(a.fs))) || null;
const idFromUrl = u => (/[?&]flightId=(\d+)/.exec(u || '') || [])[1] || '';

/** Every leg of this number departing on this local date: [Flight draft with fs_id], in departure order. */
export async function flightstatsLookup(env, number, date, maxAge = 600) {
  const p = parseFlightNumber(number); if (!p) return [];
  const t = await fsPage(env, pageUrl(p.iata, p.digits + (p.suffix || ''), date), maxAge);
  const [y, m, d] = date.split('-').map(Number);
  const day = t.otherDays.find(x => +x.year === y && x.date1 === `${String(d).padStart(2, '0')}-${MONTHS[m - 1]}`);
  const legs = (day?.flights || []).map(l => legFromDay(l, p, date)).filter(Boolean);
  // The number page may contain only the day list, even when there is just one leg. Fetch each leg's own page
  // during lookup: historical flights and flights far in the future won't get a live refresh after saving.
  const full = t.flight && legFromFull(t.flight, p);
  if (full?.date === date) { const i = legs.findIndex(l => l.fs_id === full.fs_id); if (i >= 0) legs[i] = { ...legs[i], ...pick(full) }; else if (!legs.length) legs.push(full); }
  const detailed = await Promise.all(legs.map(async leg => {
    if (!leg.fs_id || (full?.date === date && full.fs_id === leg.fs_id)) return leg;
    try {
      const page = await fsPage(env, pageUrl(p.iata, p.digits + (p.suffix || ''), date, leg.fs_id), maxAge);
      const detail = page.flight && legFromFull(page.flight, p);
      // A provider may return a default flight when an old/future id is unavailable. Never substitute that flight.
      if (detail?.fs_id === leg.fs_id && detail.date === date && detail.from.iata === leg.from.iata) return { ...leg, ...pick(detail) };
    } catch (e) {
      if (!(e instanceof UpstreamError)) throw e;
      console.error('FlightStats leg details failed', e.message);
    }
    return leg; // Keep the schedule usable when details aren't published or the provider refuses the request.
  }));
  return detailed.sort((a, b) => String(a.sched_dep).localeCompare(String(b.sched_dep)));
}
const pick = f => Object.fromEntries(Object.entries(f).filter(([, v]) => v != null && v !== ''));

/* A leg from the "other days" list: local times only; UTC worked out from each airport's time zone. */
function legFromDay(l, p, date) {
  const from = airportOf(l.departureAirport), to = airportOf(l.arrivalAirport);
  if (!from || !to) return null;
  const dep = l.sortTime ? iso(l.sortTime) : localToUtcIso(date, l.departureTime24, from.tz);
  let arr = l.arrivalTime24 ? localToUtcIso(date, l.arrivalTime24, to.tz) : null;
  // Arrivals after midnight (local) land the next day, or two for long flights westward-to-eastward.
  for (let i = 0; arr && dep && Date.parse(arr) <= Date.parse(dep) && i < 2; i++) arr = new Date(Date.parse(arr) + 864e5).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return blankFlight({ number: p.number, airline: airline(p), date, from, to, sched_dep: dep, sched_arr: arr,
    distance_km: distanceKm(from, to), duration_min: durationMin(dep, arr), source: 'flightstats', fs_id: idFromUrl(l.url) });
}

const STATUS = { S: 'scheduled', A: 'en-route', L: 'landed', C: 'cancelled', D: 'diverted', R: 'diverted', DN: 'unknown', NO: 'cancelled', U: 'unknown' };

/* A leg in full (the page's "flight"): times, gates, aircraft, status. */
export function legFromFull(f, p) {
  const s = f.schedule || {}, st = f.status || {}, da = f.departureAirport || {}, aa = f.arrivalAirport || {};
  const from = airportOf(da), to = airportOf(aa);
  if (!from || !to) return null;
  const sched_dep = iso(s.scheduledDepartureUTC), sched_arr = iso(s.scheduledArrivalUTC);
  const depActual = /actual/i.test(s.estimatedActualDepartureTitle || ''), arrActual = /actual/i.test(s.estimatedActualArrivalTitle || '');
  const ead = iso(s.estimatedActualDepartureUTC), eaa = iso(s.estimatedActualArrivalUTC);
  let status = STATUS[st.statusCode] || 'unknown';
  if (status === 'scheduled' && (st.delay?.departure?.minutes || 0) >= 15) status = 'delayed';
  if (status === 'en-route' && !depActual) status = 'departed';
  if (st.diverted) status = 'diverted';
  const eq = f.additionalFlightInfo?.equipment, tail = f.positional?.flexTrack?.tailNumber;
  const diverted = f.divertedAirport && airportOf(f.divertedAirport);
  const pp = p || parseFlightNumber(`${f.resultHeader?.carrier?.fs || ''}${f.resultHeader?.flightNumber || ''}`);
  return blankFlight({
    number: pp?.number || '', airline: f.resultHeader?.carrier?.name ? { iata: str(f.resultHeader.carrier.fs), icao: pp?.airlines?.[0]?.icao || '', name: str(f.resultHeader.carrier.name) } : airline(pp),
    date: str(s.scheduledDeparture).slice(0, 10), from, to: diverted || to, sched_dep, sched_arr,
    est_dep: depActual ? null : ead, act_dep: depActual ? ead : null, est_arr: arrActual ? null : eaa, act_arr: arrActual ? eaa : null,
    dep_terminal: str(da.terminal), dep_gate: str(da.gate), arr_terminal: str(aa.terminal), arr_gate: str(aa.gate), baggage: str(aa.baggage),
    status, aircraft: eq?.name || tail ? { name: str(eq?.name), code: '', reg: str(tail) } : null,
    distance_km: distanceKm(from, diverted || to), duration_min: durationMin(sched_dep, sched_arr), source: 'flightstats', fs_id: str(f.flightId)
  });
}

/** Live data for a stored flight: its leg's page (found by fs_id, or by matching the route among the day's legs). */
export async function flightstatsLeg(env, f, maxAge) {
  const p = parseFlightNumber(f.number); if (!p || !f.date) return null;
  let id = f.fs_id;
  if (!id) {
    const legs = await flightstatsLookup(env, f.number, f.date, Math.max(maxAge, 600));
    const leg = legs.find(l => l.from.iata === f.from?.iata && l.to.iata === f.to?.iata) || legs.find(l => l.from.iata === f.from?.iata);
    id = leg?.fs_id; if (!id) return null;
  }
  const t = await fsPage(env, pageUrl(p.iata, p.digits + (p.suffix || ''), f.date, id), maxAge);
  return t.flight ? legFromFull(t.flight, p) : null;
}
