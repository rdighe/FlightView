// One flight as the iPhone's glanceable surfaces see it: the Home Screen and Lock Screen widgets, and the Live Activity
// (Lock Screen and Dynamic Island). The same shape is built here (for GET /api/widget and the Live Activity pushes the
// cron sends) and in the web app (inlined by tools/build.mjs as FlightLive, for the app to start and update activities
// while it is open), so it is plain JS with no imports.
//
// Times are Unix seconds (numbers), so Swift can decode them without a date strategy. Strings are never null.
// The Live Activity splits it: `attrs` (fixed for the activity: who and where) and `state` (everything that moves);
// the Swift ContentState in app/targets/widget/FlightActivity.swift must match `state` field for field.

const sec = ms => (isFinite(ms) ? Math.round(ms / 1000) : 0);
const P = s => (s ? Date.parse(s) : NaN);
const first = (...v) => v.find(x => isFinite(x));
const code = a => a?.iata || a?.icao || '';
const pretty = n => String(n || '').replace(/^([A-Z0-9]{2})(\d)/, '$1 $2');

/** Estimates that can be right. A provider's statistical prediction weeks before a flight can put the arrival at the
 *  departure time (seen: AeroDataBox, UA2337 SMF-IAD, "arriving" 11:20 local on a 5 h flight). Dropped: an estimated
 *  departure more than 3 h before or 48 h after the schedule; an estimated arrival less than half the flight time after
 *  departure, or more than 12 h past it. Actual times are kept (they are what happened). */
export function saneTimes(f) {
  const H = 36e5, sd = P(f.sched_dep), sa = P(f.sched_arr);
  const block = isFinite(sd) && isFinite(sa) && sa > sd ? sa - sd : (f.duration_min || 0) * 6e4;
  const ed = P(f.est_dep);
  if (isFinite(ed) && isFinite(sd) && (ed < sd - 3 * H || ed > sd + 48 * H)) f.est_dep = null;
  const dep = first(P(f.act_dep), P(f.est_dep), sd), ea = P(f.est_arr);
  if (isFinite(ea) && isFinite(dep) && block > 0 && (ea - dep < block * 0.5 || ea - dep > block + 12 * H)) f.est_arr = null;
  return f;
}

export function liveTimes(f) {
  f = saneTimes({ ...f });
  const sd = P(f.sched_dep), sa = P(f.sched_arr);
  const dep = first(P(f.act_dep), P(f.est_dep), sd);
  const arr = first(P(f.act_arr), P(f.est_arr), isFinite(dep) && isFinite(sd) && isFinite(sa) ? dep + (sa - sd) : NaN, sa);
  return { sd, sa, dep, arr };
}

/** Where a flight stands, from its stored status and the clock. */
export function liveStatus(f, now = Date.now()) {
  const { sd, dep, arr } = liveTimes(f);
  if (f.status === 'cancelled') return 'cancelled';
  if (f.status === 'diverted') return 'diverted';
  if (/^(landed|arrived)$/.test(f.status) || isFinite(P(f.act_arr)) || (isFinite(arr) && now >= arr + 10 * 6e4)) return 'landed';
  if (/^(departed|en-route)$/.test(f.status) || isFinite(P(f.act_dep)) || (isFinite(dep) && now >= dep)) return 'departed';
  if (isFinite(dep) && isFinite(sd) && dep - sd >= 15 * 6e4) return 'delayed';
  return 'scheduled';
}

/** The arrival airport's weather for the Arrived Live Activity, from weatherAt() (status.js): strings, '' when unknown.
 *  °F at US airports, °C elsewhere; wxSymbol is an SF Symbol name. */
export function liveWeather(w, country = '') {
  if (!w || w.temp_c == null) return { wxTemp: '', wxText: '', wxSymbol: '', wxHiLo: '' };
  const f = /^(US|PR|GU|VI|AS|MP|LR|MM)$/.test(country || ''), deg = c => (c == null ? '' : `${Math.round(f ? c * 9 / 5 + 32 : c)}°`);
  const c = w.code, night = w.is_day === false;
  const [text, sym] = c == null ? ['', 'cloud'] : c === 0 ? ['Clear', night ? 'moon.stars.fill' : 'sun.max.fill'] : c <= 2 ? ['Partly cloudy', night ? 'cloud.moon.fill' : 'cloud.sun.fill']
    : c === 3 ? ['Cloudy', 'cloud.fill'] : c <= 48 ? ['Fog', 'cloud.fog.fill'] : c <= 57 ? ['Drizzle', 'cloud.drizzle.fill'] : c <= 67 ? ['Rain', 'cloud.rain.fill']
    : c <= 77 ? ['Snow', 'cloud.snow.fill'] : c <= 82 ? ['Showers', 'cloud.heavyrain.fill'] : c <= 86 ? ['Snow showers', 'cloud.snow.fill'] : ['Thunderstorms', 'cloud.bolt.rain.fill'];
  return { wxTemp: deg(w.temp_c), wxText: text, wxSymbol: sym, wxHiLo: w.hi_c != null && w.lo_c != null ? `H ${deg(w.hi_c)} L ${deg(w.lo_c)}` : '' };
}

export function liveState(f, now = Date.now(), wx = null) {
  const { sd, sa, dep, arr } = liveTimes(f);
  return {
    status: liveStatus(f, now), dep: sec(dep), arr: sec(arr), schedDep: sec(sd), schedArr: sec(sa),
    gate: f.dep_gate || '', term: f.dep_terminal || '', arrGate: f.arr_gate || '', arrTerm: f.arr_terminal || '', belt: f.baggage || '',
    aircraft: f.aircraft?.name || f.aircraft?.code || '', tail: f.aircraft?.reg || '', divertedTo: code(f.diverted_to),
    ...(wx || liveWeather(null)), updated: sec(now),
  };
}

export function liveAttrs(f) {
  return { id: String(f.id || ''), number: pretty(f.number), airline: f.airline?.name || '', fromCode: code(f.from), fromCity: f.from?.city || '',
    toCode: code(f.to), toCity: f.to?.city || '', fromTz: f.from?.tz || '', toTz: f.to?.tz || '', seat: f.seat || '' };
}

/** Both halves together, for the widgets. */
export const liveItem = (f, now = Date.now(), wx = null) => ({ ...liveAttrs(f), ...liveState(f, now, wx) });

/** Flights worth showing: not cancelled long ago, not landed more than 3 h ago, in departure order; at most `n`. */
export function liveFlights(flights, now = Date.now(), n = 4) {
  return flights.map(f => ({ f, t: liveTimes(f) }))
    .filter(({ f, t }) => isFinite(t.dep) && (isFinite(t.arr) ? t.arr : t.dep) > now - 3 * 36e5 && !(f.status === 'cancelled' && t.dep < now))
    .sort((a, b) => a.t.dep - b.t.dep).slice(0, n).map(({ f }) => f);
}

/** When a Live Activity is worth having: from 6 h before departure until 1 h after landing (or departure, if cancelled). */
export function wantsActivity(f, now = Date.now()) {
  const { dep, arr } = liveTimes(f);
  if (!isFinite(dep)) return false;
  const end = f.status === 'cancelled' ? dep : (isFinite(arr) ? arr : dep + 12 * 36e5) + 36e5;
  return now >= dep - 6 * 36e5 && now <= end;
}
