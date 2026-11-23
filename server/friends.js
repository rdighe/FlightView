// Friends' flights. A person shares their upcoming and in-air flights with chosen people: by the email of their
// TripBook account (a request the other person accepts) or with an invite link (/?join=<code>, accepted on opening).
// Friends see the flights read-only, without seat, confirmation or notes, and can turn alerts on per friend. Either
// side can stop at any time.
//
//   GET    /api/friends                         -> {following, sharing, requests, invite}
//   POST   /api/friends {email}                 -> {friend, known}         share my flights with this person
//   POST   /api/friends/:id/accept {shareBack}  -> {ok}                    accept a request (and share mine back)
//   PATCH  /api/friends/:id {alerts}            -> {ok}                    alerts about a friend's flights
//   DELETE /api/friends/:id                     -> {ok}                    stop sharing, stop following, or decline
//   POST   /api/friends/invite                  -> {code, url, expires}    my invite link (made once, then reused)
//   DELETE /api/friends/invite                  -> {ok}                    turn the link off
//   GET    /api/friends/invite/:code            -> {by, self, following}
//   POST   /api/friends/invite/:code/accept {shareBack} -> {ok, by}
//   GET    /api/friends/flights                 -> {friends: [{user, alerts, flights}]}
//   GET    /api/friends/live/:flightId          -> {position, aircraft} | {position: null}
//   GET    /api/friends/suggestions             -> {suggestions: [{name, email, trips}]}  tripmates from TripBook
import { tripbook } from './auth.js';
import { callsignFor, parseFlightNumber } from './data.js';
import { livePosition } from './lookup.js';

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const err = (status, error) => json({ error }, status);
const rid = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const normEmail = e => String(e || '').trim().toLowerCase();
const isEmail = e => /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i.test(e) && e.length <= 200;
const INVITE_DAYS = 30;
const PRIVATE = ['seat', 'confirmation', 'notes', 'share_token', 'reason'];

/* ---------- who is who ---------- */

const remembered = new Map(); // user id -> "email|name" written in the last 10 minutes (per isolate)
/** Keep fv_users current for the signed-in person (email -> TripBook id), cheaply: at most once per 10 minutes. */
export async function rememberUser(env, me) {
  const email = normEmail(me.email), key = `${email}|${me.name || ''}`, hit = remembered.get(me.id);
  if (!email || (hit && hit.key === key && hit.at > Date.now() - 600e3)) return;
  await env.DB.prepare(`INSERT INTO fv_users (user_id, email, name, updated) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET email = excluded.email, name = excluded.name, updated = excluded.updated`).bind(me.id, email, String(me.name || '').slice(0, 120), Date.now()).run();
  if (remembered.size > 5000) remembered.clear();
  remembered.set(me.id, { key, at: Date.now() });
}
const userById = (env, id) => env.DB.prepare('SELECT user_id AS id, email, name FROM fv_users WHERE user_id = ?').bind(id).first();
const person = u => u ? { id: u.id, name: u.name || u.email.split('@')[0], email: u.email } : null;

/**
 * Who should hear about this user's flights: friends who follow them with alerts on. [{user_id, email, name}]
 * TODO(push): the notification sender (being built on the fv-status branch) should call this when one of userId's
 * flights changes (gate, delay, departed, landed, cancelled) and send the friend version of the alert
 * ("Maya's flight UA 857 is delayed 40 min") to each watcher, without seat, confirmation or notes.
 */
export async function friendWatchers(env, userId) {
  const { results } = await env.DB.prepare(`SELECT r.viewer_id AS user_id, COALESCE(u.email, r.viewer_email) AS email, COALESCE(u.name, '') AS name
    FROM fv_friends r LEFT JOIN fv_users u ON u.user_id = r.viewer_id
    WHERE r.sharer_id = ? AND r.status = 'active' AND r.alerts = 1 AND r.viewer_id IS NOT NULL`).bind(userId).all();
  return results;
}

/* ---------- flights a friend may see ---------- */

const T = s => (s ? Date.parse(s) : NaN);
/** Upcoming or in the air: not yet an hour past arrival (by the best times known), and within the coming year. */
function visible(f, now = Date.now()) {
  const dep = [T(f.act_dep), T(f.est_dep), T(f.sched_dep), T(f.date + 'T12:00:00Z')].find(isFinite);
  const arr = [T(f.act_arr), T(f.est_arr), T(f.sched_arr)].find(isFinite) ?? dep + ((f.duration_min || 0) + 12 * 60) * 6e4;
  if (f.status === 'cancelled') return dep > now;
  return arr + 3600e3 > now && dep < now + 366 * 864e5;
}
const strip = f => { const o = { ...f }; for (const k of PRIVATE) delete o[k]; return o; };

async function friendFlights(env, me) {
  const from = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
  const { results } = await env.DB.prepare(`SELECT r.id AS rid, r.alerts, r.sharer_id, u.name, u.email, f.flight_id, f.data, f.created, f.updated
    FROM fv_friends r LEFT JOIN fv_users u ON u.user_id = r.sharer_id
    LEFT JOIN fv_flights f ON f.user_id = r.sharer_id AND f.dep_utc >= ?
    WHERE r.viewer_id = ? AND r.status = 'active' ORDER BY f.dep_utc`).bind(from, me.id).all();
  const by = new Map();
  for (const r of results) {
    if (!by.has(r.sharer_id)) by.set(r.sharer_id, { id: r.rid, user: person({ id: r.sharer_id, name: r.name || '', email: r.email || '' }), alerts: !!r.alerts, flights: [] });
    if (!r.flight_id) continue;
    const f = { ...JSON.parse(r.data), id: r.flight_id, created: r.created, updated: r.updated };
    if (visible(f)) by.get(r.sharer_id).flights.push(strip(f));
  }
  return [...by.values()];
}

/* ---------- TripBook tripmates ---------- */

async function suggestions(env, me, known) {
  if (!me.token) return []; // dev sign-in has no TripBook session
  const r = await tripbook(env, '/api/trips', me.token);
  if (!r.ok) return [];
  const { trips = [] } = await r.json().catch(() => ({}));
  const out = new Map(), mine = normEmail(me.email);
  for (const t of trips) for (const m of t.members || []) {
    const email = normEmail(m.email); if (!email || email === mine || known.has(email)) continue;
    const s = out.get(email) || { name: m.name || email.split('@')[0], email, trips: [] };
    if (t.title && s.trips.length < 3 && !s.trips.includes(t.title)) s.trips.push(t.title);
    out.set(email, s);
  }
  return [...out.values()].sort((a, b) => b.trips.length - a.trips.length || a.name.localeCompare(b.name)).slice(0, 12);
}

/* ---------- routes ---------- */

async function upsertActive(env, sharerId, viewer) {
  const now = Date.now();
  const cur = await env.DB.prepare(`SELECT id FROM fv_friends WHERE sharer_id = ? AND (viewer_id = ? OR (viewer_id IS NULL AND viewer_email = ?))`).bind(sharerId, viewer.id, normEmail(viewer.email)).first();
  if (cur) await env.DB.prepare(`UPDATE fv_friends SET viewer_id = ?, viewer_email = ?, status = 'active', updated = ? WHERE id = ?`).bind(viewer.id, normEmail(viewer.email), now, cur.id).run();
  else await env.DB.prepare(`INSERT INTO fv_friends (id, sharer_id, viewer_email, viewer_id, status, alerts, created, updated) VALUES (?, ?, ?, ?, 'active', 0, ?, ?)`).bind(rid(8), sharerId, normEmail(viewer.email), viewer.id, now, now).run();
}

/** /api/friends/*; path is the part after /api (["friends", ...]). */
export async function handleFriends(req, env, url, me, path) {
  const M = req.method, body = async () => { try { return await req.json(); } catch { return {}; } };
  const sub = path[1], email = normEmail(me.email);
  const origin = url.origin;

  if (!sub && M === 'GET') {
    const [following, sharing, requests, invite] = await Promise.all([
      env.DB.prepare(`SELECT r.id, r.alerts, r.created, u.user_id AS uid, u.name, u.email FROM fv_friends r LEFT JOIN fv_users u ON u.user_id = r.sharer_id
        WHERE r.viewer_id = ? AND r.status = 'active' ORDER BY u.name`).bind(me.id).all(),
      env.DB.prepare(`SELECT r.id, r.status, r.viewer_email, r.created, u.user_id AS uid, u.name, u.email FROM fv_friends r LEFT JOIN fv_users u ON u.user_id = r.viewer_id
        WHERE r.sharer_id = ? ORDER BY r.status = 'active' DESC, r.created`).bind(me.id).all(),
      env.DB.prepare(`SELECT r.id, r.created, u.user_id AS uid, u.name, u.email FROM fv_friends r LEFT JOIN fv_users u ON u.user_id = r.sharer_id
        WHERE r.viewer_id IS NULL AND r.status = 'pending' AND r.viewer_email = ? AND r.sharer_id <> ? ORDER BY r.created DESC`).bind(email, me.id).all(),
      env.DB.prepare('SELECT code, expires FROM fv_friend_invites WHERE user_id = ? AND expires > ? ORDER BY created DESC LIMIT 1').bind(me.id, Date.now()).first()
    ]);
    return json({
      following: following.results.map(r => ({ id: r.id, alerts: !!r.alerts, since: r.created, user: person({ id: r.uid, name: r.name || '', email: r.email || '' }) })),
      sharing: sharing.results.map(r => ({ id: r.id, status: r.status, since: r.created, user: r.uid ? person({ id: r.uid, name: r.name || '', email: r.email || '' }) : { id: null, name: '', email: r.viewer_email } })),
      requests: requests.results.map(r => ({ id: r.id, since: r.created, from: person({ id: r.uid, name: r.name || '', email: r.email || '' }) })),
      invite: invite ? { code: invite.code, url: `${origin}/?join=${invite.code}`, expires: invite.expires } : null
    });
  }

  if (!sub && M === 'POST') {
    const to = normEmail((await body()).email);
    if (!isEmail(to)) return err(400, 'Enter the email address they sign in to TripBook with');
    if (to === email) return err(400, "That's your own address");
    const known = await env.DB.prepare('SELECT user_id AS id, email, name FROM fv_users WHERE email = ? ORDER BY updated DESC LIMIT 1').bind(to).first();
    const cur = await env.DB.prepare(`SELECT id, status FROM fv_friends WHERE sharer_id = ? AND (viewer_email = ? ${known ? 'OR viewer_id = ?' : ''})`).bind(...[me.id, to, known?.id].filter(v => v !== undefined)).first();
    if (cur) return json({ friend: { id: cur.id, status: cur.status }, known: !!known });
    const id = rid(8), now = Date.now();
    await env.DB.prepare(`INSERT INTO fv_friends (id, sharer_id, viewer_email, viewer_id, status, alerts, created, updated) VALUES (?, ?, ?, NULL, 'pending', 0, ?, ?)`).bind(id, me.id, to, now, now).run();
    return json({ friend: { id, status: 'pending' }, known: !!known }, 201);
  }

  if (sub === 'invite' && !path[2]) {
    if (M === 'POST') {
      let inv = await env.DB.prepare('SELECT code, expires FROM fv_friend_invites WHERE user_id = ? AND expires > ? ORDER BY created DESC LIMIT 1').bind(me.id, Date.now()).first();
      if (!inv) { inv = { code: rid(9), expires: Date.now() + INVITE_DAYS * 864e5 }; await env.DB.prepare('INSERT INTO fv_friend_invites (code, user_id, created, expires) VALUES (?, ?, ?, ?)').bind(inv.code, me.id, Date.now(), inv.expires).run(); }
      return json({ code: inv.code, url: `${origin}/?join=${inv.code}`, expires: inv.expires });
    }
    if (M === 'DELETE') { await env.DB.prepare('DELETE FROM fv_friend_invites WHERE user_id = ?').bind(me.id).run(); return json({ ok: true }); }
  }

  if (sub === 'invite' && path[2]) {
    const inv = /^[a-f0-9]{8,32}$/.test(path[2]) && await env.DB.prepare('SELECT i.user_id, u.name, u.email FROM fv_friend_invites i LEFT JOIN fv_users u ON u.user_id = i.user_id WHERE i.code = ? AND i.expires > ?').bind(path[2], Date.now()).first();
    if (!inv) return err(404, 'This invite link has been turned off or has expired');
    const by = person({ id: inv.user_id, name: inv.name || '', email: inv.email || '' });
    const following = !!(await env.DB.prepare(`SELECT 1 FROM fv_friends WHERE sharer_id = ? AND viewer_id = ? AND status = 'active'`).bind(inv.user_id, me.id).first());
    if (M === 'GET' && !path[3]) return json({ by: { name: by.name }, self: inv.user_id === me.id, following });
    if (M === 'POST' && path[3] === 'accept') {
      if (inv.user_id === me.id) return err(400, 'This is your own invite link');
      await upsertActive(env, inv.user_id, me);
      if ((await body()).shareBack) await upsertActive(env, me.id, { id: inv.user_id, email: inv.email || '' });
      return json({ ok: true, by: { name: by.name } });
    }
  }

  if (sub === 'flights' && M === 'GET') return json({ friends: await friendFlights(env, me) });

  if (sub === 'live' && path[2] && M === 'GET') {
    const row = /^[a-f0-9]{8,32}$/.test(path[2]) && await env.DB.prepare(`SELECT f.data FROM fv_flights f JOIN fv_friends r ON r.sharer_id = f.user_id
      WHERE f.flight_id = ? AND r.viewer_id = ? AND r.status = 'active'`).bind(path[2], me.id).first();
    if (!row) return err(404, 'Flight not found');
    const f = JSON.parse(row.data), now = Date.now();
    const dep = Date.parse(f.act_dep || f.est_dep || f.sched_dep), arr = Date.parse(f.act_arr || f.est_arr || f.sched_arr);
    const p = parseFlightNumber(f.number), cs = p && callsignFor(f.airline?.icao || p.icao, p.digits, p.suffix);
    const inWindow = isFinite(dep) && now >= dep - 3600e3 && now <= dep + 20 * 3600e3 && (!isFinite(arr) || now <= arr + 3600e3);
    if (!cs || !inWindow || f.status === 'cancelled') return json({ position: null });
    return json(await livePosition(cs) || { position: null });
  }

  if (sub === 'suggestions' && M === 'GET') {
    const { results } = await env.DB.prepare(`SELECT COALESCE(u.email, r.viewer_email) AS email FROM fv_friends r LEFT JOIN fv_users u ON u.user_id = r.viewer_id WHERE r.sharer_id = ?
      UNION SELECT u.email FROM fv_friends r JOIN fv_users u ON u.user_id = r.sharer_id WHERE r.viewer_id = ?`).bind(me.id, me.id).all();
    let list = [];
    try { list = await suggestions(env, me, new Set(results.map(r => normEmail(r.email)))); } catch (e) { console.error('suggestions', e.message); }
    return json({ suggestions: list });
  }

  if (sub && /^[a-f0-9]{16}$/.test(sub)) {
    const row = await env.DB.prepare('SELECT * FROM fv_friends WHERE id = ?').bind(sub).first();
    const mineAsSharer = row?.sharer_id === me.id, mineAsViewer = row && (row.viewer_id === me.id || (row.viewer_id == null && row.viewer_email === email));
    if (!row || (!mineAsSharer && !mineAsViewer)) return err(404, 'Not found');
    if (M === 'DELETE') { await env.DB.prepare('DELETE FROM fv_friends WHERE id = ?').bind(sub).run(); return json({ ok: true }); }
    if (M === 'POST' && path[2] === 'accept') {
      if (!mineAsViewer || mineAsSharer) return err(400, 'Only the person it was sent to can accept it');
      await env.DB.prepare(`UPDATE fv_friends SET viewer_id = ?, status = 'active', updated = ? WHERE id = ?`).bind(me.id, Date.now(), sub).run();
      if ((await body()).shareBack) { const s = await userById(env, row.sharer_id); if (s) await upsertActive(env, me.id, s); }
      return json({ ok: true });
    }
    if (M === 'PATCH') {
      if (!mineAsViewer || row.status !== 'active') return err(400, 'Alerts are for friends whose flights you follow');
      const b = await body();
      await env.DB.prepare('UPDATE fv_friends SET alerts = ?, updated = ? WHERE id = ?').bind(b.alerts ? 1 : 0, Date.now(), sub).run();
      return json({ ok: true });
    }
  }
  return err(404, 'Not found');
}

/** Everything about this user in the friends tables (for DELETE /api/me). */
export const forgetFriends = (env, userId) => [
  env.DB.prepare('DELETE FROM fv_friends WHERE sharer_id = ? OR viewer_id = ?').bind(userId, userId),
  env.DB.prepare('DELETE FROM fv_friend_invites WHERE user_id = ?').bind(userId),
  env.DB.prepare('DELETE FROM fv_users WHERE user_id = ?').bind(userId)
];
