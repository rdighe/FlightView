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

export function liveTimes(f) {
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

export function liveState(f, now = Date.now()) {
  const { sd, sa, dep, arr } = liveTimes(f);
  return {
    status: liveStatus(f, now), dep: sec(dep), arr: sec(arr), schedDep: sec(sd), schedArr: sec(sa),
    gate: f.dep_gate || '', term: f.dep_terminal || '', arrGate: f.arr_gate || '', arrTerm: f.arr_terminal || '', belt: f.baggage || '',
    aircraft: f.aircraft?.name || f.aircraft?.code || '', tail: f.aircraft?.reg || '', divertedTo: code(f.diverted_to),
    updated: sec(now),
  };
}

export function liveAttrs(f) {
  return { id: String(f.id || ''), number: pretty(f.number), airline: f.airline?.name || '', fromCode: code(f.from), fromCity: f.from?.city || '',
    toCode: code(f.to), toCity: f.to?.city || '', fromTz: f.from?.tz || '', toTz: f.to?.tz || '', seat: f.seat || '' };
}

/** Both halves together, for the widgets. */
export const liveItem = (f, now = Date.now()) => ({ ...liveAttrs(f), ...liveState(f, now) });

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
