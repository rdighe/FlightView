// Push alerts to the iPhone app, even while it is closed.
//   - The app gets an Expo push token and the web app inside it registers it: POST /api/push-tokens {token}; signing
//     out removes it (DELETE /api/push-tokens {token}).
//   - Which alerts a person wants: GET/PUT /api/alerts (fv_alert_prefs; every kind but takeoff on by default).
//   - The cron (worker.js scheduled, every 5 min) refreshes the flights of people with a registered phone that are within
//     24 h of departure or in the air (within the quota rules in status.js), compares them with what was last pushed
//     (fv_notify_log, so nothing is sent twice) and sends through the Expo push service (no key needed).
import { aerodataboxLookup, pruneAdbCache, UpstreamError } from './lookup.js';
import { adbMerge, applyLeg, arrMs, connections, depMs, hasDeparted, hasLanded, matchLeg, refreshTtl } from './status.js';
import { flightstatsLeg, fsEnabled } from './flightstats.js';
import { friendWatchers } from './friends.js';
import { pushLiveActivities } from './liveactivity.js';

const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
const T = s => (s ? Date.parse(s) : NaN);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const TOKEN_RE = /^(Exponent|Expo)PushToken\[[\w-]{10,200}\]$/;

export const KINDS = ['gate', 'delay', 'cancel', 'depart', 'land', 'boarding', 'connection'];
// What friends following someone hear about (not gates, boarding or connections: those are for the traveller).
const FRIEND_KINDS = ['delay', 'cancel', 'divert', 'depart', 'land'];
// On by default, except your own takeoff: you're on the plane, and the push arrives stale once you land.
const DEFAULTS = { ...Object.fromEntries(KINDS.map(k => [k, true])), depart: false };
async function storedPrefs(env, userId) { // only what the person chose, so changing a default reaches everyone who didn't
  const row = await env.DB.prepare('SELECT data FROM fv_alert_prefs WHERE user_id = ?').bind(userId).first();
  let p = {}; try { p = row ? JSON.parse(row.data) : {}; } catch {}
  return p;
}
const withDefaults = p => ({ ...DEFAULTS, clock: '24', ...p });
const prefsOf = async (env, userId) => withDefaults(await storedPrefs(env, userId));

/** /api/push-tokens and /api/alerts. Returns a Response, or null when the path is not one of these. */
export async function alertsApi(req, env, me, path) {
  const M = req.method, body = async () => { try { return await req.json(); } catch { return {}; } };
  if (path[0] === 'push-tokens') {
    const { token, platform } = await body();
    if (!TOKEN_RE.test(String(token || ''))) return json({ error: 'Send {token: "ExponentPushToken[…]"}' }, 400);
    if (M === 'POST') {
      const now = Date.now();
      await env.DB.prepare(`INSERT INTO fv_push_tokens (token, user_id, platform, created, updated) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform, updated = excluded.updated`)
        .bind(token, me.id, platform === 'android' ? 'android' : 'ios', now, now).run();
      return json({ ok: true });
    }
    if (M === 'DELETE') { await env.DB.prepare('DELETE FROM fv_push_tokens WHERE token = ? AND user_id = ?').bind(token, me.id).run(); return json({ ok: true }); }
    return json({ error: 'Method not allowed' }, 405);
  }
  if (path[0] === 'alerts') {
    if (M === 'PUT' || M === 'PATCH') {
      const b = await body(), next = await storedPrefs(env, me.id);
      for (const k of KINDS) if (typeof b.prefs?.[k] === 'boolean') next[k] = b.prefs[k];
      if (b.prefs?.clock === '12' || b.prefs?.clock === '24') next.clock = b.prefs.clock;
      await env.DB.prepare('INSERT OR REPLACE INTO fv_alert_prefs (user_id, data, updated) VALUES (?, ?, ?)').bind(me.id, JSON.stringify(next), Date.now()).run();
      return json({ prefs: withDefaults(next) });
    }
    if (M === 'GET') {
      const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM fv_push_tokens WHERE user_id = ?').bind(me.id).first();
      return json({ prefs: await prefsOf(env, me.id), devices: n?.n || 0 });
    }
    return json({ error: 'Method not allowed' }, 405);
  }
  return null;
}

/** Everything this user has in the alert tables (for DELETE /api/me). */
export const deleteAlertData = (env, userId) => [ // before the flights go (the log is keyed by flight)
  env.DB.prepare('DELETE FROM fv_notify_log WHERE flight_id IN (SELECT flight_id FROM fv_flights WHERE user_id = ?)').bind(userId),
  env.DB.prepare('DELETE FROM fv_push_tokens WHERE user_id = ?').bind(userId),
  env.DB.prepare('DELETE FROM fv_alert_prefs WHERE user_id = ?').bind(userId)];

/* ---------- the words ---------- */

const fmtTime = (ms, tz, clock) => {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', hour: clock === '12' ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: clock === '12' ? 'h12' : 'h23' }).format(ms).replace(/\s?([AP])M$/, (_, a) => a.toLowerCase() + 'm'); }
  catch { return new Date(ms).toISOString().slice(11, 16); }
};
const dur = min => { min = Math.round(Math.abs(min)); const h = Math.floor(min / 60), m = min % 60; return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`; };
const pretty = n => String(n || '').replace(/^([A-Z0-9]{2})(\d)/, '$1 $2');
const code = a => a?.iata || a?.icao || '';
const title = f => `${pretty(f.number) ? pretty(f.number) + ' · ' : ''}${code(f.from)} → ${code(f.to)}`;
const where = (term, gate, label = 'Gate') => [term && `Terminal ${term}`, gate && `${label} ${gate}`].filter(Boolean).join(' · ');

/** What changed on one flight since the last pushes: [{kind, value, title, body}]. `log` maps "kind" to the values
 *  already sent, newest first. */
export function flightEvents(f, log, prefs, now = Date.now()) {
  const out = [], sent = k => log.get(k) || [], clock = prefs.clock;
  const add = (kind, value, body) => { if (!sent(kind).includes(value)) out.push({ kind, value, title: title(f), body }); };
  const quiet = (kind, value) => { if (!sent(kind).includes(value)) out.push({ kind, value, quiet: true }); }; // logged, not pushed
  const dep = depMs(f), sd = T(f.sched_dep), tz = f.from?.tz, gone = hasDeparted(f), landed = hasLanded(f), ahead = !gone && now < dep;
  if (f.status === 'cancelled') { add('cancel', '', `Cancelled. Check with ${f.airline?.name || 'the airline'} about rebooking.`); return out; }
  if (f.status === 'diverted') add('divert', code(f.diverted_to), f.diverted_to ? `Diverted to ${f.diverted_to.city || code(f.diverted_to)} (${code(f.diverted_to)}) instead of ${f.to?.city || code(f.to)}. Check with ${f.airline?.name || 'the airline'}.`
    : `Diverted: it won't land in ${f.to?.city || code(f.to)} as planned. Check with ${f.airline?.name || 'the airline'}.`);
  // Gates: the first terminal/gate heard is logged quietly (the boarding reminder carries it); only a real change of a
  // known gate or terminal is pushed. A source that leaves a field out isn't a change.
  if (ahead && (f.dep_gate || f.dep_terminal)) {
    const term = f.dep_terminal || '', gate = f.dep_gate || '', v = `${term}|${gate}`, last = sent('gate')[0];
    if (last == null) quiet('gate', v);
    else if (last !== v) {
      const [t0, g0] = last.split('|'), gateMoved = gate && g0 && gate !== g0, termMoved = term && t0 && term !== t0;
      if (gateMoved) add('gate', v, `Gate changed to ${gate} (was ${g0})${term ? `, Terminal ${term}` : ''}.`);
      else if (termMoved) add('gate', v, `Now ${where(term, gate)} (was Terminal ${t0}).`);
      else quiet('gate', v); // filled in (gate published, terminal added): the boarding reminder says where
    }
  }
  if (ahead && isFinite(sd) && isFinite(T(f.est_dep))) {
    const est = T(f.est_dep), delay = (est - sd) / MIN, last = sent('delay')[0], lastMs = T(last);
    const value = new Date(est).toISOString();
    // First alert at 15 min late; after that only when the time moves another 30 min, or it's back on time.
    if (isFinite(lastMs) ? Math.abs(est - lastMs) >= 30 * MIN || (delay < 5 && (lastMs - sd) / MIN >= 5) : delay >= 15)
      add('delay', value, delay >= 5 ? `Delayed ${dur(delay)}. Now departs ${fmtTime(est, tz, clock)} (scheduled ${fmtTime(sd, tz, clock)}).`
        : `Back on time: departs ${fmtTime(est, tz, clock)}.`);
  }
  if (gone && !landed && f.status !== 'diverted' && now - dep < 2 * HOUR)
    add('depart', '', `Took off${isFinite(T(f.act_dep)) ? ` at ${fmtTime(T(f.act_dep), tz, clock)}` : ''} from ${f.from?.city || code(f.from)}. Lands at ${fmtTime(arrMs(f), f.to?.tz, clock)} local.`);
  if (landed && now - arrMs(f) < 3 * HOUR) {
    const at = fmtTime(arrMs(f), f.to?.tz, clock), belt = f.baggage ? ` Bags on belt ${f.baggage}.` : '';
    if (!sent('land').length) add('land', f.baggage || '', `Landed in ${f.to?.city || code(f.to)} at ${at}.${f.arr_gate ? ` Gate ${f.arr_gate}.` : ''}${belt}`);
    else if (f.baggage && !sent('land').includes(f.baggage)) add('belt', f.baggage, `Bags from ${code(f.from)} are coming to belt ${f.baggage}${f.arr_terminal ? `, Terminal ${f.arr_terminal}` : ''}.`);
  }
  // Boarding reminder (from the best departure time), once, from 45 min before departure.
  if (ahead && now >= dep - 45 * MIN && now < dep - 5 * MIN) add('boarding', '', `Boarding around ${fmtTime(dep - 40 * MIN, tz, clock)}${where(f.dep_terminal, f.dep_gate) ? ` · ${where(f.dep_terminal, f.dep_gate)}` : ''}.`);
  return out;
}

/** A connection a delay has made tight: it was long enough on the schedule, and isn't with the latest times. */
export function connectionEvents(c, log, prefs) {
  if (hasDeparted(c.b) || c.schedGap < c.mct || (c.risk !== 'tight' && c.risk !== 'missed')) return [];
  const value = `${c.b.id}:${c.risk}`;
  if ((log.get('connection') || []).includes(value)) return [];
  const at = code(c.a.to) === code(c.b.from) ? code(c.a.to) : `${code(c.a.to)}, then ${code(c.b.from)}`;
  return [{ kind: 'connection', value, title: title(c.a), body: c.risk === 'missed'
    ? `With the latest times you land after ${pretty(c.b.number) || 'your next flight'} leaves ${code(c.b.from)}. Check with ${c.b.airline?.name || 'the airline'}.`
    : `Your connection in ${at} to ${pretty(c.b.number) || 'your next flight'} is now tight: ${dur(c.gap)} (about ${c.mct} min is usual).` }];
}

/* ---------- sending ---------- */

/** Send through the Expo push service; returns the tokens it says are gone. */
export async function sendPush(env, messages) {
  const gone = [];
  for (let i = 0; i < messages.length; i += 100) {
    const batch = messages.slice(i, i + 100);
    try {
      const r = await fetch(env.EXPO_PUSH_URL || 'https://exp.host/--/api/v2/push/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(batch), signal: AbortSignal.timeout(10000) });
      const j = await r.json().catch(() => ({}));
      (j.data || []).forEach((t, k) => { if (t?.details?.error === 'DeviceNotRegistered') gone.push(batch[k].to); else if (t?.status === 'error') console.error('push', t.message); });
      if (!r.ok) console.error('push: HTTP', r.status);
    } catch (e) { console.error('push', e.message); }
  }
  return gone;
}

/* ---------- the cron ---------- */

const MAX_FETCHES = 40; // AeroDataBox calls per run at most (one per flight number and date, shared)

export async function runAlerts(env, now = Date.now()) {
  const tokens = (await env.DB.prepare('SELECT token, user_id FROM fv_push_tokens').all()).results;
  if (now % (6 * HOUR) < 5 * MIN) { await pruneAdbCache(env).catch(() => {}); await env.DB.prepare('DELETE FROM fv_notify_log WHERE sent < ?').bind(now - 14 * DAY).run(); }
  if (!tokens.length) return { users: 0 };
  const iso = ms => new Date(ms).toISOString();
  // Flights from 20 h ago (still in the air) to 48 h ahead (the next flight of a connection), of people with a phone.
  // ...and of people whose friends follow them with alerts on and have a phone (friends.js friendWatchers).
  const { results } = await env.DB.prepare(`SELECT flight_id, user_id, data FROM fv_flights WHERE (user_id IN (SELECT DISTINCT user_id FROM fv_push_tokens)
      OR user_id IN (SELECT r.sharer_id FROM fv_friends r JOIN fv_push_tokens t ON t.user_id = r.viewer_id WHERE r.status = 'active' AND r.alerts = 1))
    AND dep_utc >= ? AND dep_utc <= ?`).bind(iso(now - 20 * HOUR).slice(0, 10), iso(now + 48 * HOUR)).all();
  const flights = results.map(r => ({ ...JSON.parse(r.data), id: r.flight_id, _user: r.user_id, _raw: r.data }))
    .filter(f => isFinite(depMs(f)) && depMs(f) > now - 20 * HOUR);
  const near = f => depMs(f) - now <= DAY && !(hasLanded(f) && now - arrMs(f) > 3 * HOUR);

  // Refresh: FlightStats first (each leg's page, shared by everyone on that leg), then one shared AeroDataBox answer per
  // flight number and date, as old as the quota rules allow.
  if (fsEnabled(env) || env.AERODATABOX_KEY) {
    const groups = new Map();
    for (const f of flights.filter(near)) { const ttl = refreshTtl(f, now); if (!ttl) continue; const k = `${f.number}|${f.date}`; const g = groups.get(k) || { ttl, list: [] }; g.ttl = Math.min(g.ttl, ttl); g.list.push(f); groups.set(k, g); }
    const order = [...groups].sort((x, y) => x[1].ttl - y[1].ttl).slice(0, MAX_FETCHES);
    await Promise.all(order.map(async ([k, g]) => {
      const [number, date] = k.split('|'), left = [], topUp = [];
      for (const f of g.list) {
        let leg = null;
        if (fsEnabled(env)) { try { leg = await flightstatsLeg(env, f, g.ttl); } catch (e) { if (!(e instanceof UpstreamError)) throw e; console.error(e.message); } }
        if (leg && leg.from.iata === f.from?.iata) {
          if (leg.fs_id) f.fs_id = leg.fs_id; applyLeg(f, leg);
          // Close to the flight AeroDataBox fills what FlightStats lacks (gates, the airline's own times): status.js adbMerge.
          if (!hasLanded(f) && f.status !== 'cancelled' && depMs(f) - now < 6 * HOUR) topUp.push(f);
        } else left.push(f);
      }
      if (!(left.length || topUp.length) || !env.AERODATABOX_KEY) return;
      let legs; try { legs = await aerodataboxLookup(env, number, date, Math.max(g.ttl, topUp.length && !left.length ? 300 : 0)); } catch (e) { if (!(e instanceof UpstreamError)) throw e; console.error(e.message); return; }
      for (const f of left) { const leg = matchLeg(f, legs); if (leg) applyLeg(f, leg); }
      for (const f of topUp) { const leg = matchLeg(f, legs); if (leg && leg.from.iata === f.from?.iata) adbMerge(f, leg); }
    }));
    const saves = [];
    for (const f of flights) {
      const { _user, _raw, ...d } = f, prev = JSON.parse(_raw);
      if (JSON.stringify({ ...prev, ...d }) === JSON.stringify({ ...prev, id: f.id })) continue; // nothing new
      const next = { ...prev, ...d, updated: now };
      saves.push(env.DB.prepare('UPDATE fv_flights SET dep_utc = ?, data = ?, updated = ? WHERE flight_id = ? AND user_id = ?')
        .bind(next.sched_dep || next.est_dep || next.date, JSON.stringify(next), now, f.id, _user));
    }
    for (let i = 0; i < saves.length; i += 50) await env.DB.batch(saves.slice(i, i + 50));
  }

  // Live Activities on the Lock Screen and in the Dynamic Island follow the refreshed flights (liveactivity.js).
  try { await pushLiveActivities(env, flights, now); } catch (e) { console.error('live activities', e.message); }

  // What has been sent already.
  const logs = new Map();
  for (const r of (await env.DB.prepare('SELECT flight_id, kind, value FROM fv_notify_log WHERE sent > ? ORDER BY sent DESC').bind(now - 7 * DAY).all()).results) {
    const m = logs.get(r.flight_id) || new Map(); logs.set(r.flight_id, m); const l = m.get(r.kind) || []; l.push(r.value); m.set(r.kind, l);
  }
  const byUser = new Map(); for (const f of flights) { const l = byUser.get(f._user) || []; l.push(f); byUser.set(f._user, l); }
  const messages = [], logged = [];
  for (const [user, list] of byUser) {
    const prefs = await prefsOf(env, user), to = tokens.filter(t => t.user_id === user).map(t => t.token), events = [];
    for (const f of list.filter(near)) for (const e of flightEvents(f, logs.get(f.id) || new Map(), prefs, now)) events.push({ ...e, f });
    for (const c of connections(list)) if (depMs(c.a) - now <= DAY) for (const e of connectionEvents(c, logs.get(c.a.id) || new Map(), prefs)) events.push({ ...e, f: c.a });
    for (const e of events) {
      // Logged even when that kind is turned off, so turning it on later doesn't replay old news.
      logged.push(env.DB.prepare('INSERT OR IGNORE INTO fv_notify_log (flight_id, kind, value, sent) VALUES (?, ?, ?, ?)').bind(e.f.id, e.kind, e.value, now));
      if (e.quiet) continue;
      const pref = { divert: 'cancel', belt: 'land' }[e.kind] || e.kind;
      if (!prefs[pref]) continue;
      if (e.kind === 'land' && !e.f.baggage) continue; // the traveller hears once, with the belt ('belt' follows when known)
      for (const t of to) messages.push({ to: t, title: e.title, body: e.body, sound: 'default', data: { flightId: e.f.id, kind: e.kind } });
    }
    // Friends who follow this person with alerts on hear the big moments too, as "Maya · UA 857" (no seat or booking).
    const friendly = events.filter(e => FRIEND_KINDS.includes(e.kind));
    if (!friendly.length) continue;
    const watchers = (await friendWatchers(env, user)).filter(w => w.user_id !== user);
    if (!watchers.length) continue;
    const who = (await env.DB.prepare('SELECT name, email FROM fv_users WHERE user_id = ?').bind(user).first()) || {};
    const name = who.name || (who.email || '').split('@')[0] || 'A friend';
    for (const w of watchers) {
      // The per-friend Alerts switch decides these; the settings toggles are about your own flights.
      const wTo = tokens.filter(t => t.user_id === w.user_id).map(t => t.token);
      for (const e of friendly) {
        for (const t of wTo) messages.push({ to: t, title: `${name} · ${e.title}`, body: e.body, sound: 'default', data: { friendFlightId: e.f.id, kind: e.kind } });
      }
    }
  }
  if (messages.length) {
    const gone = await sendPush(env, messages);
    for (const t of new Set(gone)) logged.push(env.DB.prepare('DELETE FROM fv_push_tokens WHERE token = ?').bind(t));
  }
  for (let i = 0; i < logged.length; i += 50) await env.DB.batch(logged.slice(i, i + 50));
  return { users: byUser.size, flights: flights.length, sent: messages.length };
}
