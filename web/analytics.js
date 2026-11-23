/* Travel analytics shared by the website and bundled iOS page. No network requests or inferred punctuality. */
const FlightAnalytics = (() => {
  const MIN = 60000;
  const time = value => value ? Date.parse(value) : NaN;
  const code = a => a?.iata || a?.icao || '';
  const positive = value => Number.isFinite(value) && value > 0 ? value : 0;
  const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  const median = values => { const s = [...values].sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length ? (s[m] + s[Math.floor((s.length - 1) / 2)]) / 2 : null; };
  const dateFormats = new Map(), hourFormats = new Map();
  const formatter = (cache, tz, options) => { const key = tz || 'UTC'; if (!cache.has(key)) cache.set(key, new Intl.DateTimeFormat('en-US', { timeZone: key, ...options })); return cache.get(key); };
  function localHour(ms, tz) { try { return +formatter(hourFormats, tz, { hour: '2-digit', hourCycle: 'h23' }).format(ms); } catch { return null; } }
  function localDate(ms, tz) {
    try { const p = Object.fromEntries(formatter(dateFormats, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms).map(p => [p.type, p.value])); return `${p.year}-${p.month}-${p.day}`; }
    catch { return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : ''; }
  }
  const routeKey = f => [code(f.from), code(f.to)].sort().join('~');
  function records(flights, now = Date.now()) {
    return flights.flatMap(f => {
      if (f._friend || f.status === 'cancelled' || !code(f.from) || !code(f.to)) return [];
      const dep = time(f.act_dep) || time(f.sched_dep);
      // An arrival at or before the departure is a bad record (for example an overnight time stored on the departure date).
      const goodArr = v => { const t = time(v); return Number.isFinite(t) && (!Number.isFinite(dep) || t > dep) ? t : NaN; };
      const actArr = goodArr(f.act_arr), schedArr = goodArr(f.sched_arr), arr = Number.isFinite(actArr) ? actArr : schedArr;
      const actual = (actArr - time(f.act_dep)) / MIN, scheduled = (schedArr - time(f.sched_dep)) / MIN;
      const minutes = positive(actual) || positive(scheduled) || positive(f.duration_min);
      // Without any usable arrival time (date-only imports, for example) estimate one, so a past flight still counts.
      const estimate = minutes || (positive(f.distance_km) ? positive(f.distance_km) / 800 * 60 + 30 : 0);
      const date = Number.isFinite(dep) ? localDate(dep, f.from?.tz) : f.date || '';
      const end = Number.isFinite(arr) ? arr : Number.isFinite(dep) ? dep + estimate * MIN : NaN;
      const today = localDate(now, f.from?.tz);
      const completed = Number.isFinite(end) ? end <= now : !!date && (date < today || (date === today && /^(landed|arrived)$/.test(f.status)));
      if (!completed || !date || (Number.isFinite(dep) && dep > now)) return [];
      // A delay beyond 12 hours is almost always a date mix-up in the record, so it is left out rather than counted.
      const rawDelay = (actArr - schedArr) / MIN, delay = Math.abs(rawDelay) <= 720 ? rawDelay : NaN;
      const hour = Number.isFinite(dep) ? localHour(dep, f.from?.tz) : null;
      return [{ f, date, year: date.slice(0, 4), month: date.slice(0, 7), dep, km: positive(f.distance_km), minutes,
        actualDuration: positive(actual) || null, delay: Number.isFinite(delay) ? delay : null, route: routeKey(f),
        weekday: (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7,
        localHour: hour, international: f.from?.country && f.to?.country ? f.from.country !== f.to.country : null }];
    }).sort((a, b) => a.date.localeCompare(b.date) || a.dep - b.dep);
  }
  function summarize(rows) {
    const known = rows.filter(r => r.delay !== null), timed = rows.filter(r => r.minutes > 0), actual = rows.filter(r => r.actualDuration !== null);
    return { count: rows.length, km: rows.reduce((s, r) => s + r.km, 0), minutes: rows.reduce((s, r) => s + r.minutes, 0),
      timed: timed.length, actualTimed: actual.length, distanceKnown: rows.filter(r => r.km > 0).length,
      airports: new Set(rows.flatMap(r => [code(r.f.from), code(r.f.to)])).size,
      countries: new Set(rows.flatMap(r => [r.f.from?.country, r.f.to?.country]).filter(Boolean)).size,
      routes: new Set(rows.map(r => r.route)).size,
      measured: known.length, onTime: known.length ? known.filter(r => r.delay < 15).length / known.length * 100 : null,
      medianDelay: median(known.map(r => r.delay)), delayMinutes: known.reduce((s, r) => s + Math.max(0, r.delay), 0),
      avgMinutes: mean(timed.map(r => r.minutes)), avgKm: mean(rows.filter(r => r.km > 0).map(r => r.km)),
      weekdays: Array.from({ length: 7 }, (_, i) => rows.filter(r => r.weekday === i).length),
      short: rows.filter(r => r.km > 0 && r.km < 1500).length, medium: rows.filter(r => r.km >= 1500 && r.km < 4000).length, long: rows.filter(r => r.km >= 4000).length,
      domestic: rows.filter(r => r.international === false).length, international: rows.filter(r => r.international === true).length,
      morning: rows.filter(r => r.localHour !== null && r.localHour < 12).length,
      evening: rows.filter(r => r.localHour !== null && r.localHour >= 18).length,
      repeatShare: rows.length ? (rows.length - new Set(rows.map(r => r.route)).size) / rows.length * 100 : 0 };
  }
  const dimensions = {
    airline: r => r.f.airline?.name || r.f.airline?.iata || 'Unknown airline',
    airport: r => code(r.f.from), country: r => r.f.to?.country || 'Unknown',
    aircraft: r => r.f.aircraft?.name || r.f.aircraft?.code || 'Unknown aircraft',
    cabin: r => ({ economy: 'Economy', premium: 'Premium economy', business: 'Business', first: 'First' }[r.f.cabin] || 'Unknown cabin'),
    reason: r => ({ business: 'Business', leisure: 'Leisure', other: 'Other' }[r.f.reason] || 'Unknown reason')
  };
  function groups(rows, dimension = 'airline', metric = 'count') {
    const m = new Map();
    for (const r of rows) { const key = (dimensions[dimension] || dimensions.airline)(r); if (!m.has(key)) m.set(key, []); m.get(key).push(r); }
    return [...m].map(([key, rows]) => ({ key, rows, ...summarize(rows) })).sort((a, b) => b[metric] - a[metric] || a.key.localeCompare(b.key));
  }
  function routes(rows, metric = 'count') {
    const m = new Map();
    for (const r of rows) { if (!m.has(r.route)) m.set(r.route, []); m.get(r.route).push(r); }
    return [...m].map(([key, rows]) => ({ key, rows, ...summarize(rows) })).sort((a, b) => b[metric] - a[metric] || a.key.localeCompare(b.key));
  }
  function activity(rows, year) {
    if (!year) {
      const first = rows[0]?.month, last = rows.at(-1)?.month;
      // All time: monthly bars only while the history fits in 12 months, otherwise one bar per year so nothing is cut off.
      if (first && last && (+last.slice(0, 4) - +first.slice(0, 4)) * 12 + +last.slice(5) - +first.slice(5) >= 12) {
        return Array.from({ length: +last.slice(0, 4) - +first.slice(0, 4) + 1 }, (_, i) => { const key = String(+first.slice(0, 4) + i); return { key, yearly: true, ...summarize(rows.filter(r => r.year === key)) }; });
      }
    }
    const last = rows.at(-1)?.month, start = year ? `${year}-01` : last ? new Date(Date.UTC(+last.slice(0, 4), +last.slice(5) - 12, 1)).toISOString().slice(0, 7) : `${new Date().getUTCFullYear()}-01`;
    return Array.from({ length: 12 }, (_, i) => {
      const date = new Date(Date.UTC(+start.slice(0, 4), +start.slice(5) - 1 + i, 1)), key = date.toISOString().slice(0, 7), items = rows.filter(r => r.month === key);
      return { key, ...summarize(items) };
    });
  }
  return { records, summarize, groups, routes, activity, routeKey, mean, median, code };
})();
