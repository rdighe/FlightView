// Live status: how often a flight may be refreshed from AeroDataBox (the quota rules), refreshing one flight, the
// aircraft flying in before it ("where's my plane"), connections between a person's flights, and weather from
// Open-Meteo. Used by api.js (on request) and alerts.js (the cron).
import { aerodataboxByReg, aerodataboxLookup, cached, getJson, livePosition, UpstreamError } from './lookup.js';
import { distanceKm, localToUtc } from './data.js';
import { flightstatsLeg, fsEnabled } from './flightstats.js';
import { saneTimes } from './live.js';

const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
const T = s => (s ? Date.parse(s) : NaN);
const fin = (...v) => v.find(x => isFinite(x));
export const depMs = f => fin(T(f.act_dep), T(f.est_dep), T(f.sched_dep), f.date ? localToUtc(f.date, '12:00', f.from?.tz) : NaN);
export const arrMs = f => fin(T(f.act_arr), T(f.est_arr), T(f.sched_arr), depMs(f) + (f.duration_min || 0) * MIN);
export const hasLanded = f => /^(landed|arrived)$/.test(f.status) || isFinite(T(f.act_arr));
export const hasDeparted = f => hasLanded(f) || /^(departed|en-route)$/.test(f.status) || isFinite(T(f.act_dep));
const localDate = (ms, tz) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms); } catch { return new Date(ms).toISOString().slice(0, 10); } };

/* ---------- the quota rules ---------- */

/** How old (seconds) a shared AeroDataBox answer may be when refreshing this flight, or 0 when it should not be fetched
 *  at all: every 5 min from 3 h before departure until it lands, every 30 min within 24 h, every 6 h up to 3 days out,
 *  never further out or once it has landed. */
export function refreshTtl(f, now = Date.now()) {
  if (!f.number || !f.date || hasLanded(f)) return 0;
  const dep = depMs(f), arr = arrMs(f);
  if (!isFinite(dep)) return 0;
  if (f.status === 'cancelled' && now > dep) return 0;
  if (isFinite(arr) && now > arr + 6 * HOUR) return 0; // long past and never reported landed: leave it to the clock
  const until = dep - now;
  if (until > 3 * DAY) return 0;
  if (until <= 3 * HOUR) return 300;
  if (until <= DAY) return 1800;
  return 6 * 3600;
}

/* ---------- refreshing one flight ---------- */

/** The leg of an AeroDataBox answer that is this flight. */
export const matchLeg = (f, legs) => legs.find(l => l.from.iata === f.from?.iata && l.to.iata === f.to?.iata) || legs.find(l => l.from.iata === f.from?.iata) || (legs.length === 1 ? legs[0] : null);

/** Status from the clock alone (no flight-data key): scheduled, departed or landed by the best times we have. */
export function clockStatus(f, now = Date.now()) {
  if (f.status === 'cancelled' || f.status === 'diverted') return f.status;
  const dep = Date.parse(f.act_dep || f.est_dep || f.sched_dep), arr = Date.parse(f.act_arr || f.est_arr || f.sched_arr);
  if (isFinite(arr) && now >= arr) return 'landed';
  if (isFinite(dep) && now >= dep) return 'departed';
  if (isFinite(dep)) return f.est_dep && f.sched_dep && Date.parse(f.est_dep) - Date.parse(f.sched_dep) >= 15 * 6e4 ? 'delayed' : 'scheduled';
  const today = new Date(now).toISOString().slice(0, 10), yesterday = new Date(now - 864e5).toISOString().slice(0, 10);
  return f.date > today ? 'scheduled' : f.date < yesterday ? 'landed' : 'unknown';
}

/** Copy live data from a leg onto a stored flight. */
export function applyLeg(f, leg) {
  for (const k of ['sched_dep', 'sched_arr', 'act_dep', 'act_arr', 'distance_km', 'duration_min']) if (leg[k] != null) f[k] = leg[k];
  // A source's estimates replace the stored ones, absent included: an estimate it no longer gives (or that was wrong)
  // doesn't linger. Then anything impossible is dropped (live.js saneTimes).
  for (const k of ['est_dep', 'est_arr']) f[k] = leg[k] ?? null;
  saneTimes(f);
  for (const k of ['dep_terminal', 'dep_gate', 'arr_terminal', 'arr_gate', 'baggage']) if (leg[k]) f[k] = leg[k];
  f.status = leg.status === 'unknown' ? clockStatus({ ...f, status: f.status === 'cancelled' || f.status === 'diverted' ? 'scheduled' : f.status }) : leg.status;
  if (leg.aircraft) f.aircraft = { name: leg.aircraft.name || f.aircraft?.name || '', code: f.aircraft?.code || '', reg: leg.aircraft.reg || f.aircraft?.reg || '' };
  if (leg.to.iata !== f.to?.iata && leg.status === 'diverted') f.status = 'diverted';
  // Where a diverted flight actually went (the data sources report the diversion airport as the leg's destination).
  if (f.status === 'diverted' && leg.to?.iata && leg.to.iata !== f.to?.iata) f.diverted_to = { iata: leg.to.iata, icao: leg.to.icao || '', name: leg.to.name || '', city: leg.to.city || '', country: leg.to.country || '', lat: leg.to.lat, lon: leg.to.lon, tz: leg.to.tz || '' };
  else if (f.status !== 'diverted') delete f.diverted_to;
  return f;
}

/** How old (seconds) a shared answer may be when the person presses Refresh: a minute, for any flight from two months
 *  out until 12 hours after it lands (the automatic rules in refreshTtl are for the cron and the open screen). 0 when
 *  there is nothing to ask about (no number, or long over). */
export function manualTtl(f, now = Date.now()) {
  if (!f.number || !f.date) return 0;
  const dep = depMs(f), arr = arrMs(f);
  if (!isFinite(dep) || dep - now > 60 * DAY) return 0;
  if (isFinite(arr) && now > arr + 12 * HOUR) return 0;
  return 60;
}

/** Fresh times, gates and status for one flight: FlightStats, then AeroDataBox (both shared with everyone on the same
 *  flight: within the quota rules, or at most a minute old when the person pressed Refresh), else the clock. Records
 *  what it found in f.checked: { at, source (flightstats, aerodatabox or clock), failed (a source that didn't answer) }. */
export async function refreshFlight(env, f, now = Date.now(), { manual = false } = {}) {
  const ttlOf = () => (manual ? manualTtl(f, now) : refreshTtl(f, now));
  const failed = [], done = (source, x = f) => { x.checked = { at: now, source, ...(failed.length ? { failed } : {}) }; return x; };
  const fsTtl = fsEnabled(env) ? ttlOf() : 0;
  if (fsTtl) {
    let leg = null;
    try { leg = await flightstatsLeg(env, f, fsTtl); }
    catch (e) { if (!(e instanceof UpstreamError)) throw e; console.error(e.message); failed.push('flightstats'); } // AeroDataBox or the clock below
    if (leg && leg.from.iata === f.from?.iata) {
      if (leg.fs_id) f.fs_id = leg.fs_id;
      applyLeg(f, leg);
      const also = await adbTopUp(env, f, now, manual, fsTtl);
      if (also === 'failed') failed.push('aerodatabox');
      return done(also === 'used' ? 'flightstats+aerodatabox' : 'flightstats');
    }
  }
  const ttl = env.AERODATABOX_KEY ? ttlOf() : 0;
  if (ttl) {
    let legs = [];
    try { legs = await aerodataboxLookup(env, f.number, f.date, manual ? Math.max(ttl, 120) : ttl); }
    catch (e) { if (!(e instanceof UpstreamError)) throw e; console.error(e.message); failed.push('aerodatabox'); } // fall back to the clock below
    const leg = matchLeg(f, legs);
    if (leg) return done('aerodatabox', applyLeg(f, leg));
  }
  if (!(f.status === 'arrived' && hasLanded(f))) f.status = clockStatus(f, now);
  return done('clock');
}

/* FlightStats' public pages lag the airline: gates show up there late (UA 1011 had none hours before boarding while the
   airline had one) and its arrival estimate is its own. So close to the flight AeroDataBox is asked too (shared, cached
   answer): it fills gates, terminals and the belt FlightStats lacks, and the airline's own revised times win over
   FlightStats' estimates. Returns 'used', 'failed' or ''. Only from 6 hours before departure until landing (quota),
   or when the person presses Refresh. */
export function adbMerge(f, leg) {
  let used = false;
  for (const k of ['dep_terminal', 'dep_gate', 'arr_terminal', 'arr_gate', 'baggage']) if (leg[k] && !f[k]) { f[k] = leg[k]; used = true; }
  const air = leg._airline_est || {};
  if (!f.act_dep && air.dep && leg.est_dep && leg.est_dep !== f.est_dep) { f.est_dep = leg.est_dep; used = true; }
  if (!f.act_arr && air.arr && leg.est_arr && leg.est_arr !== f.est_arr) { f.est_arr = leg.est_arr; used = true; }
  if (used) saneTimes(f);
  return used;
}
async function adbTopUp(env, f, now, manual, ttl) {
  if (!env.AERODATABOX_KEY || hasLanded(f) || f.status === 'cancelled') return '';
  const dep = depMs(f);
  if (!manual && !(dep - now < 6 * HOUR && now < arrMs(f) + HOUR)) return '';
  let legs;
  try { legs = await aerodataboxLookup(env, f.number, f.date, manual ? Math.max(ttl, 120) : Math.max(ttl, 300)); }
  catch (e) { if (!(e instanceof UpstreamError)) throw e; console.error(e.message); return 'failed'; }
  const leg = matchLeg(f, legs);
  return leg && leg.from.iata === f.from?.iata && adbMerge(f, leg) ? 'used' : '';
}

/* ---------- where's my plane ---------- */

const WIDE = /\b(A30[06]|A310|A33\d|A34\d|A35\d|A38\d|B?74\d|B?76\d|B?77\d|B?78\d|IL-?96|MD-?11|DC-?10|L-?1011)\b|A330|A340|A350|A380|747|767|777|787/i;
export const isWidebody = ac => WIDE.test(`${ac?.code || ''} ${ac?.name || ''}`);

/** The aircraft flying in to this flight's departure airport before it: {state, ...}. States: nokey, later (more than
 *  24 h out), gone (already departed or cancelled), unknown (no aircraft assigned yet), first (the plane's first flight
 *  of the day), known (with inbound, turn_min, min_turn, short, position). */
export async function inboundFor(env, f, now = Date.now()) {
  if (!env.AERODATABOX_KEY) return { state: 'nokey' };
  const dep = depMs(f);
  if (f.status === 'cancelled' || hasDeparted(f) || now > dep + 30 * MIN) return { state: 'gone' };
  if (dep - now > DAY) return { state: 'later', from: new Date(dep - DAY).toISOString() };
  const ttl = refreshTtl(f, now) || 300;
  let reg = f.aircraft?.reg || '', aircraft = f.aircraft;
  if (!reg && f.number) { // the aircraft is usually assigned on the day: our own flight's (shared, cached) answer may know it
    const leg = matchLeg(f, await aerodataboxLookup(env, f.number, f.date, ttl));
    reg = leg?.aircraft?.reg || ''; if (leg?.aircraft) aircraft = { ...aircraft, ...leg.aircraft };
  }
  if (!reg) return { state: 'unknown' };
  const day = localDate(dep, f.from?.tz);
  const before = legs => legs.filter(l => l.to.iata === f.from?.iata && isFinite(arrMs(l)) && arrMs(l) < dep + HOUR && !(l.number === f.number && l.from.iata === f.from?.iata))
    .sort((a, b) => arrMs(b) - arrMs(a))[0];
  let legs = await aerodataboxByReg(env, reg, day, ttl), inbound = before(legs);
  // An early departure's plane may have flown in the evening before.
  if (!inbound && +new Intl.DateTimeFormat('en-GB', { timeZone: f.from?.tz || 'UTC', hour: '2-digit', hourCycle: 'h23' }).format(dep) < 12) {
    inbound = before(await aerodataboxByReg(env, reg, localDate(dep - DAY, f.from?.tz), ttl));
  }
  // Only call it the plane's first flight of the day when its day is known and includes this flight.
  if (!inbound) return { state: legs.some(l => l.number === f.number && l.from.iata === f.from?.iata) ? 'first' : 'unknown', reg };
  const wide = isWidebody(aircraft) || isWidebody(inbound.aircraft), min_turn = wide ? 75 : 45;
  const arr = arrMs(inbound), turn_min = Math.round((dep - arr) / MIN);
  const sa = T(inbound.sched_arr), arr_delay = isFinite(sa) ? Math.round((fin(T(inbound.act_arr), T(inbound.est_arr)) - sa) / MIN) : null;
  const airborne = hasDeparted(inbound) && !hasLanded(inbound);
  let position = null;
  if (airborne) {
    // adsb.lol by registration, if the plane it reports is somewhere along this leg (a stale or reused registration isn't);
    // else the position AeroDataBox sent with the leg.
    const live = (await livePosition(reg, 'reg').catch(() => null))?.position, span = distanceKm(inbound.from, inbound.to) + 150;
    const onRoute = live && !live.on_ground && distanceKm(live, inbound.from) <= span && distanceKm(live, inbound.to) <= span;
    position = onRoute ? live : inbound._position || null;
  }
  const leg = Object.fromEntries(['number', 'airline', 'from', 'to', 'sched_dep', 'est_dep', 'act_dep', 'sched_arr', 'est_arr', 'act_arr', 'status'].map(k => [k, inbound[k]]));
  return { state: 'known', reg, aircraft: aircraft || inbound.aircraft || null, inbound: leg, airborne, position,
    arr_delay_min: isFinite(arr_delay) ? arr_delay : null, turn_min, min_turn, wide, short: turn_min < min_turn };
}

/* ---------- connections (the same rules as the web app's connections()) ---------- */

// Airports that serve one city: changing between them is a connection with an airport change.
const METROS = ['JFK LGA EWR', 'LHR LGW STN LTN LCY SEN', 'CDG ORY BVA', 'NRT HND', 'IAD DCA BWI', 'ORD MDW', 'SFO OAK SJC', 'LAX BUR LGB SNA ONT',
  'MXP LIN BGY', 'SVO DME VKO', 'GRU CGH VCP', 'GIG SDU', 'PVG SHA', 'PEK PKX', 'ICN GMP', 'KIX ITM UKB', 'ARN BMA NYO', 'FCO CIA', 'IAH HOU', 'DFW DAL',
  'MIA FLL', 'EZE AEP', 'IST SAW', 'YYZ YTZ', 'BKK DMK', 'KUL SZB', 'TPE TSA', 'CGK HLP', 'DXB DWC', 'BRU CRL', 'OSL TRF', 'TLV SDV', 'MEX NLU']
  .map(s => s.split(' '));
const metro = (a, b) => METROS.some(m => m.includes(a) && m.includes(b));
/** Consecutive flights (by departure) where the first lands where, or in the same city as, the second leaves within 24 h. */
export function connections(flights) {
  const list = flights.filter(f => f.status !== 'cancelled' && f.from && f.to).sort((a, b) => depMs(a) - depMs(b)), out = [];
  for (let i = 0; i + 1 < list.length; i++) {
    const a = list[i], b = list[i + 1], x = a.to?.iata, y = b.from?.iata;
    const same = x && x === y, change = !same && x && y && (metro(x, y) || (a.to.city && a.to.city === b.from.city && a.to.country === b.from.country));
    if (!same && !change) continue;
    const gap = (depMs(b) - arrMs(a)) / MIN;
    if (!isFinite(gap) || gap > 24 * 60 || gap < -12 * 60) continue;
    const intl = new Set([a.from.country, a.to.country, b.from.country, b.to.country].filter(Boolean)).size > 1;
    const mct = change ? 90 : intl ? 75 : 45;
    const schedGap = (fin(T(b.sched_dep), depMs(b)) - fin(T(a.sched_arr), arrMs(a))) / MIN;
    out.push({ a, b, gap: Math.round(gap), schedGap: Math.round(schedGap), mct, change, intl, risk: gap < 0 ? 'missed' : gap < mct ? 'tight' : gap < mct + 30 ? 'short' : 'ok' });
  }
  return out;
}

/* ---------- weather (Open-Meteo, free, no key) ---------- */

/** The hourly forecast at a place for the hour around `at`: {at, temp_c, code (WMO), precip_prob, wind_kmh, is_day}, or
 *  plus the day's hi_c and lo_c, or null outside the 16-day forecast. One day's forecast per place (to 0.1°) is cached for 30 minutes. */
export async function weatherAt(env, lat, lon, at) {
  const t = Date.parse(at);
  if (!isFinite(t) || t < Date.now() - 6 * HOUR || t > Date.now() + 15 * DAY) return null;
  const la = (+lat).toFixed(1), lo = (+lon).toFixed(1), hour = new Date(Math.round(t / HOUR) * HOUR).toISOString().replace('.000Z', 'Z'), day = hour.slice(0, 10);
  const base = env.OPEN_METEO_BASE || 'https://api.open-meteo.com'; // OPEN_METEO_BASE only for local tests against fixtures
  const j = await cached(`wx:${la},${lo}:${day}`, 1800, () => getJson(`${base}/v1/forecast?latitude=${la}&longitude=${lo}&hourly=temperature_2m,precipitation_probability,weather_code,wind_speed_10m,is_day&daily=temperature_2m_max,temperature_2m_min&timezone=GMT&start_date=${day}&end_date=${day}`, {}, 8000));
  const h = j?.hourly, i = h?.time?.indexOf(hour.slice(0, 16));
  if (!h || i == null || i < 0) return null;
  return { at: hour, temp_c: h.temperature_2m?.[i] ?? null, code: h.weather_code?.[i] ?? null, precip_prob: h.precipitation_probability?.[i] ?? null,
    wind_kmh: h.wind_speed_10m?.[i] ?? null, is_day: h.is_day?.[i] === 1, hi_c: j.daily?.temperature_2m_max?.[0] ?? null, lo_c: j.daily?.temperature_2m_min?.[0] ?? null };
}
