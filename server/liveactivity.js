// Live Activity pushes, from the cron (alerts.js runAlerts) after it refreshes flights:
//   - update: a running activity's state changed (status, times, gates, belt, aircraft): its token gets the new state.
//   - end: the flight left the activity window (an hour after landing) or was cancelled and has left.
//   - start: a flight entered the window (6 h before departure) and the phone hasn't started one itself: the device's
//     push-to-start token (iOS 17.2+) starts it, once.
// Updates are silent (the ordinary push alerts already say what changed); the start carries an alert, as Apple requires.
import { apnsConfigured, apnsSend } from './apns.js';
import { liveAttrs, liveState, liveStatus, liveTimes, liveWeather, wantsActivity } from './live.js';
import { weatherAt } from './status.js';

/* The state to push: once a flight has landed, with the arrival airport's weather for the Arrived layout. */
async function stateFor(env, f, now) {
  if (liveStatus(f, now) !== 'landed' || !f.to || !isFinite(f.to.lat)) return liveState(f, now);
  let w = null; try { w = await weatherAt(env, f.to.lat, f.to.lon, new Date(liveTimes(f).arr).toISOString()); } catch {}
  return liveState(f, now, liveWeather(w, f.to.country));
}

const TOPIC = bundle => `${bundle}.push-type.liveactivity`;
const sameState = (a, b) => { const { updated: x, ...p } = a || {}, { updated: y, ...q } = b || {}; return JSON.stringify(p) === JSON.stringify(q); };

export async function pushLiveActivities(env, flights, now = Date.now()) {
  if (!apnsConfigured(env)) return { sent: 0 };
  const topic = TOPIC(env.IOS_BUNDLE_ID || 'com.rohanatstanford.flightview'), ts = Math.floor(now / 1000);
  const rows = (await env.DB.prepare('SELECT token, user_id, flight_id, kind, last_state FROM fv_activity_tokens').all()).results;
  const byFlight = new Map(flights.map(f => [f.id, f]));
  const writes = [], gone = [];
  let sent = 0;

  for (const r of rows.filter(r => r.kind === 'update')) {
    const f = byFlight.get(r.flight_id);
    if (!f) continue; // not one the cron is looking at now (far off, or long past)
    const state = await stateFor(env, f, now), last = r.last_state ? JSON.parse(r.last_state) : null, live = wantsActivity(f, now);
    if (live && sameState(state, last)) continue;
    const big = !last || last.status !== state.status || last.gate !== state.gate || Math.abs(last.dep - state.dep) >= 300 || last.belt !== state.belt;
    const aps = live
      ? { timestamp: ts, event: 'update', 'content-state': state, 'stale-date': ts + (state.status === 'departed' ? 45 * 60 : 3 * 3600) }
      : { timestamp: ts, event: 'end', 'content-state': state, 'dismissal-date': ts + 30 * 60 };
    const res = await apnsSend(env, r.token, { aps }, { topic, pushType: 'liveactivity', priority: big || !live ? 10 : 5 });
    if (res.gone) { gone.push(r.token); continue; }
    if (!res.ok) { console.error('live activity push', res.status, res.reason); continue; }
    sent++;
    writes.push(live ? env.DB.prepare('UPDATE fv_activity_tokens SET last_state = ?, updated = ? WHERE token = ?').bind(JSON.stringify(state), now, r.token)
      : env.DB.prepare('DELETE FROM fv_activity_tokens WHERE token = ?').bind(r.token));
  }

  // Push-to-start: one per flight, for flights in the window whose owner's phone has no activity for it yet.
  const starters = rows.filter(r => r.kind === 'start'), running = new Set(rows.filter(r => r.kind === 'update').map(r => r.flight_id));
  if (starters.length) {
    const started = new Set((await env.DB.prepare(`SELECT flight_id FROM fv_notify_log WHERE kind = 'la-start' AND sent > ?`).bind(now - 2 * 864e5).all()).results.map(r => r.flight_id));
    for (const f of flights) {
      if (running.has(f.id) || started.has(f.id) || !wantsActivity(f, now) || liveState(f, now).status === 'landed' || f.status === 'cancelled') continue;
      const mine = starters.filter(r => r.user_id === f._user);
      if (!mine.length) continue;
      const a = liveAttrs(f), state = liveState(f, now);
      const aps = { timestamp: ts, event: 'start', 'attributes-type': 'FlightActivityAttributes', attributes: a, 'content-state': state,
        alert: { title: `${a.number} to ${a.toCity || a.toCode}`, body: state.gate ? `Gate ${state.gate}. Follow it on your Lock Screen.` : 'Follow it on your Lock Screen.' } };
      for (const r of mine) {
        const res = await apnsSend(env, r.token, { aps }, { topic, pushType: 'liveactivity', priority: 10 });
        if (res.gone) gone.push(r.token); else if (!res.ok) console.error('live activity start', res.status, res.reason); else sent++;
      }
      writes.push(env.DB.prepare(`INSERT OR IGNORE INTO fv_notify_log (flight_id, kind, value, sent) VALUES (?, 'la-start', '', ?)`).bind(f.id, now));
    }
  }
  for (const t of gone) writes.push(env.DB.prepare('DELETE FROM fv_activity_tokens WHERE token = ?').bind(t));
  for (let i = 0; i < writes.length; i += 50) await env.DB.batch(writes.slice(i, i + 50));
  return { sent };
}
