// The iPhone's glanceable surfaces.
//   GET    /api/widget                      -> {items: [liveItem]}   the next few flights, for the widgets (they fetch this
//                                                                      themselves with the token the app shares with them)
//   POST   /api/live-activities  {flightId, token}        a Live Activity's push token (it can rotate: post every one)
//   POST   /api/live-activities  {startToken}             the device's push-to-start token (iOS 17.2+)
//   DELETE /api/live-activities  {token} | {flightId}     the activity ended or was dismissed
// The cron (alerts.js) pushes Live Activity updates to the registered tokens when a flight's live state changes
// (liveactivity.js).
import { liveFlights, liveItem } from './live.js';

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const TOKEN = /^[0-9a-f]{32,400}$/i, ID = /^[\w-]{4,40}$/;

export async function activitiesApi(req, env, me, path) {
  const M = req.method;
  if (path[0] === 'widget' && M === 'GET') {
    const { results } = await env.DB.prepare('SELECT flight_id, data FROM fv_flights WHERE user_id = ?').bind(me.id).all();
    const flights = results.map(r => ({ ...JSON.parse(r.data), id: r.flight_id }));
    return json({ items: liveFlights(flights).map(f => liveItem(f)) });
  }
  if (path[0] !== 'live-activities') return null;
  let b = {}; try { b = await req.json(); } catch {}
  const now = Date.now();
  if (M === 'POST' && b.startToken) {
    if (!TOKEN.test(b.startToken)) return json({ error: 'Bad token' }, 400);
    await env.DB.prepare(`INSERT INTO fv_activity_tokens (token, user_id, flight_id, kind, created, updated) VALUES (?, ?, '', 'start', ?, ?)
      ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, updated = excluded.updated`).bind(b.startToken, me.id, now, now).run();
    return json({ ok: true });
  }
  if (M === 'POST') {
    if (!TOKEN.test(String(b.token || '')) || !ID.test(String(b.flightId || ''))) return json({ error: 'Send {flightId, token}' }, 400);
    const own = await env.DB.prepare('SELECT 1 FROM fv_flights WHERE flight_id = ? AND user_id = ?').bind(b.flightId, me.id).first();
    if (!own) return json({ error: 'Flight not found' }, 404);
    await env.DB.batch([
      // One live token per flight and person: a rotated token replaces the old one.
      env.DB.prepare(`DELETE FROM fv_activity_tokens WHERE user_id = ? AND flight_id = ? AND kind = 'update' AND token != ?`).bind(me.id, b.flightId, b.token),
      env.DB.prepare(`INSERT INTO fv_activity_tokens (token, user_id, flight_id, kind, created, updated) VALUES (?, ?, ?, 'update', ?, ?)
        ON CONFLICT (token) DO UPDATE SET flight_id = excluded.flight_id, updated = excluded.updated`).bind(b.token, me.id, b.flightId, now, now),
    ]);
    return json({ ok: true });
  }
  if (M === 'DELETE') {
    if (b.token) await env.DB.prepare('DELETE FROM fv_activity_tokens WHERE token = ? AND user_id = ?').bind(String(b.token), me.id).run();
    else if (b.flightId) await env.DB.prepare(`DELETE FROM fv_activity_tokens WHERE flight_id = ? AND user_id = ? AND kind = 'update'`).bind(String(b.flightId), me.id).run();
    return json({ ok: true });
  }
  return json({ error: 'Method not allowed' }, 405);
}

export const deleteActivityData = (env, userId) => [env.DB.prepare('DELETE FROM fv_activity_tokens WHERE user_id = ?').bind(userId)];
