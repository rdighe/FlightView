// FlightView API. Everything needs a TripBook session (auth.js) except config, shared flights and the airport and
// airline search, which hold nothing personal.
//
//   GET    /api/config                    -> {liveStatus, appleMaps}
//   GET    /api/widget                    -> {items} the next flights for the iPhone widgets (activities.js)
//   POST/DELETE /api/live-activities      Live Activity push tokens (activities.js)
//   GET    /api/mapkit-token              -> {token} for Apple Maps (MapKit JS), or 404 when it is not set up
//   GET    /api/airports?q=               -> [Airport]                       public
//   GET    /api/airlines?q=               -> [{iata, icao, name, callsign}]  public
//   GET    /api/shared/:token             -> {flight, by}                    public
//   GET    /api/flights                   -> {flights}
//   POST   /api/flights                   -> {flight}
//   PATCH  /api/flights/:id               -> {flight}
//   DELETE /api/flights/:id               -> {ok}
//   POST   /api/flights/import {flights}  -> {added, skipped}
//   POST   /api/flights/:id/refresh       -> {flight}                        (status.js: quota rules)
//   GET    /api/flights/:id/inbound       -> {state, inbound?, turn_min?, ...} where the aircraft flies in from
//   POST   /api/flights/:id/share         -> {url}
//   DELETE /api/flights/:id/share         -> {ok}
//   GET    /api/lookup?number=&date=      -> {candidates, source}
//   GET    /api/live/:id                  -> {position, aircraft} | {position: null}
//   GET    /api/tripbook-flights          -> {drafts}
//   GET    /api/weather?lat=&lon=&at=     -> {weather}                       Open-Meteo, cached
//   POST|DELETE /api/push-tokens {token}   -> {ok}                            alerts.js
//   GET|PUT /api/alerts                    -> {prefs, devices}                alerts.js
//   POST   /api/parse {text} | {pass}     -> {drafts, pnr, passenger}       a pasted confirmation or a Wallet pass.json
//   GET    /api/inbox                     -> {address, items}              forwarded-email imports (inbox.js)
//   *      /api/friends/...               friends' flights (friends.js)
//   DELETE /api/me[?account=1]            delete all of this user's FlightView data (and, with account=1, their TripBook account)
import { authenticate, tripbook } from './auth.js';
import { mapkitConfigured, mapkitToken } from './mapkit.js';
import { bookingDrafts, parseBooking, parsePass } from './parse-booking.js';
import { forgetFriends, handleFriends, rememberUser } from './friends.js';
import { inboxItems } from './inbox.js';
import { airportByIata, airportByIcao, aircraftName, callsignFor, distanceKm, localToUtc, parseFlightNumber, searchAirlines, searchAirports } from './data.js';
import { blankFlight, durationMin, livePosition, lookupFlight, UpstreamError } from './lookup.js';
import { inboundFor, refreshFlight, weatherAt } from './status.js';
import { alertsApi, deleteAlertData } from './alerts.js';
import { activitiesApi, deleteActivityData } from './activities.js';

const MAX_IMPORT = 2000;
const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });
const err = (status, error) => json({ error }, status);
const rid = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !isNaN(Date.parse(s + 'T00:00:00Z'));
const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';

/* ---------- the Flight object ---------- */

const STATUSES = ['scheduled', 'delayed', 'departed', 'en-route', 'landed', 'arrived', 'cancelled', 'diverted', 'unknown'];
const CABINS = ['economy', 'premium', 'business', 'first', ''];
const REASONS = ['leisure', 'business', 'other', ''];
const SOURCES = ['manual', 'adsbdb', 'aerodatabox', 'flightstats', 'import', 'tripbook'];
const str = (v, max = 120) => (v == null ? '' : String(v)).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const oneOf = (v, list, dflt) => list.includes(v) ? v : dflt;
const time = v => { if (v == null || v === '') return null; const t = Date.parse(v); return isFinite(t) ? new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z') : null; };
const num = (v, lo, hi) => { const n = +v; return v !== null && v !== '' && isFinite(n) && n >= lo && n <= hi ? n : null; };

/** An airport from a client: our table's copy when the code is known (so lat/lon/tz are right), else a cleaned copy. */
function airport(v) {
  if (!v) return null;
  if (typeof v === 'string') return airportByIata(v.trim()) || airportByIcao(v.trim());
  const known = airportByIata(v.iata) || airportByIcao(v.icao);
  if (known) return known;
  const lat = num(v.lat, -90, 90), lon = num(v.lon, -180, 180);
  if (lat == null || lon == null) return null;
  return { iata: str(v.iata, 3).toUpperCase(), icao: str(v.icao, 4).toUpperCase(), name: str(v.name), city: str(v.city, 80),
    country: str(v.country, 2).toUpperCase(), lat, lon, tz: str(v.tz, 60) };
}

/** Clean a client's flight into a stored Flight; fills airline, distance and duration. Returns {flight} or {error}. */
function normalize(b, prev = {}) {
  const f = { ...blankFlight(), ...prev };
  const number = str(b.number, 10).toUpperCase().replace(/[\s-]/g, '');
  const p = parseFlightNumber(number);
  f.number = p ? p.number : number;
  if (b.airline && (b.airline.iata || b.airline.icao || b.airline.name)) f.airline = { iata: str(b.airline.iata, 3).toUpperCase(), icao: str(b.airline.icao, 3).toUpperCase(), name: str(b.airline.name, 80) };
  else { const a = p?.airlines?.[0]; f.airline = a ? { iata: a.iata, icao: a.icao, name: a.name } : null; }
  if (!isDate(b.date)) return { error: 'Choose the departure date' };
  f.date = b.date;
  f.from = airport(b.from); f.to = airport(b.to);
  if (!f.from || !f.to) return { error: 'Choose the departure and arrival airports' };
  for (const k of ['sched_dep', 'sched_arr', 'est_dep', 'est_arr', 'act_dep', 'act_arr']) f[k] = time(b[k]);
  for (const k of ['dep_terminal', 'dep_gate', 'arr_terminal', 'arr_gate', 'baggage', 'seat']) f[k] = str(b[k], 12);
  f.status = oneOf(b.status, STATUSES, 'scheduled');
  const ac = b.aircraft;
  f.aircraft = ac && (ac.name || ac.code || ac.reg) ? { name: str(ac.name, 60) || aircraftName(ac.code), code: str(ac.code, 4).toUpperCase(), reg: str(ac.reg, 12).toUpperCase() } : null;
  f.cabin = oneOf(b.cabin, CABINS, ''); f.reason = oneOf(b.reason, REASONS, '');
  f.confirmation = str(b.confirmation, 40); f.notes = str(b.notes, 4000);
  f.source = oneOf(b.source, SOURCES, prev.source || 'manual');
  // FlightStats' id for this leg, so refreshes read its own page (flightstats.js).
  if (b.fs_id !== undefined) f.fs_id = /^\d{1,15}$/.test(String(b.fs_id)) ? String(b.fs_id) : '';
  f.distance_km = distanceKm(f.from, f.to);
  f.duration_min = durationMin(f.sched_dep, f.sched_arr);
  return { flight: f };
}
const depKey = f => f.sched_dep || f.est_dep || f.date;

/* ---------- storage ---------- */

const loadFlight = async (env, me, id) => {
  const row = /^[a-f0-9]{8,32}$/.test(id || '') && await env.DB.prepare('SELECT data, created, updated FROM fv_flights WHERE flight_id = ? AND user_id = ?').bind(id, me.id).first();
  return row ? { ...JSON.parse(row.data), id, created: row.created, updated: row.updated } : null;
};
const insertStmt = (env, me, f) => env.DB.prepare('INSERT INTO fv_flights (flight_id, user_id, dep_utc, data, created, updated) VALUES (?, ?, ?, ?, ?, ?)')
  .bind(f.id, me.id, depKey(f), JSON.stringify(f), f.created, f.updated);
async function saveFlight(env, me, f) {
  f.updated = Date.now();
  await env.DB.prepare('UPDATE fv_flights SET dep_utc = ?, data = ?, updated = ? WHERE flight_id = ? AND user_id = ?')
    .bind(depKey(f), JSON.stringify(f), f.updated, f.id, me.id).run();
  return f;
}

/** Add flights to an account, skipping ones it already has (same number and date, or same route and date for flights
 *  without a number) and ones that don't validate. Returns {added, skipped, flights}. Also used by the email inbox. */
export async function importFlights(env, me, list) {
  const { results } = await env.DB.prepare('SELECT data FROM fv_flights WHERE user_id = ?').bind(me.id).all();
  const keyOf = f => f.number ? `n|${f.number}|${f.date}` : `r|${f.from?.iata}|${f.to?.iata}|${f.date}`;
  const have = new Set(results.map(r => keyOf(JSON.parse(r.data))));
  const now = Date.now(), stmts = [], flights = [];
  let skipped = 0;
  for (const item of list) {
    const r = item && typeof item === 'object' ? normalize({ source: 'import', ...item }) : { error: 'bad' };
    if (r.error || have.has(keyOf(r.flight))) { skipped++; continue; }
    have.add(keyOf(r.flight));
    const f = { ...r.flight, id: rid(8), share_token: null, created: now, updated: now };
    flights.push(f); stmts.push(insertStmt(env, me, f));
  }
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return { added: stmts.length, skipped, flights };
}

/* ---------- TripBook import ---------- */

const NUMBER_RE = /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s?(\d{1,4})\b/g;
const ROUTE_RE = /\b([A-Z]{3})\s*(?:→|->|–|—|-|to)\s*([A-Z]{3})\b/;

/** Flight-looking entries in one TripBook trip: itinerary stops of type flight and flight reservations, with dates. */
function tripFlights(doc, states) {
  const out = [];
  const add = (date, text, time) => { if (isDate(date) && text) out.push({ date, text: String(text), time: /^\d{1,2}:\d{2}$/.test(time || '') ? time.padStart(5, '0') : '' }); };
  for (const d of doc.days || []) for (const s of d.stops || []) if (s.type === 'flight') add(d.date, `${s.title || ''} ${s.note || ''}`, s.time);
  for (const r of doc.reservations || []) if (r.kind === 'flight') add(r.date, `${r.title || ''} ${r.details || ''}`, r.time);
  for (const st of states || []) { // tripmates' own additions, kept per device by TripBook
    const data = st.data || {};
    for (const [date, stops] of Object.entries(data.stops || {})) for (const s of Array.isArray(stops) ? stops : []) if (s.type === 'flight') add(date, `${s.title || ''} ${s.note || ''}`, s.time);
  }
  return out;
}

async function tripbookDrafts(env, me) {
  if (!me.token) return [];
  const get = async path => { const r = await tripbook(env, path, me.token); if (!r.ok) throw new UpstreamError(`TripBook ${path}: HTTP ${r.status}`); return r.json(); };
  const { trips = [] } = await get('/api/trips');
  const found = new Map(); // "BA283|2026-12-03" -> {number, date, time, route, trip}
  await Promise.all(trips.slice(0, 40).map(async t => {
    const [{ trip }, { states } = {}] = await Promise.all([get(`/api/trips/${encodeURIComponent(t.id)}`), get(`/api/trips/${encodeURIComponent(t.id)}/state`).catch(() => ({}))]);
    for (const e of tripFlights(trip || {}, states)) {
      const text = e.text.toUpperCase(), route = ROUTE_RE.exec(text);
      for (const m of text.matchAll(NUMBER_RE)) {
        const p = parseFlightNumber(m[1] + m[2]); if (!p || !p.airlines.length) continue; // only real airline codes, not "12 30"
        const key = `${p.number}|${e.date}`;
        if (!found.has(key)) found.set(key, { number: p.number, date: e.date, time: e.time, route, trip: t.title || trip?.title || '' });
      }
    }
  }));
  const drafts = [];
  for (const x of [...found.values()].slice(0, 60)) {
    let c = null;
    try { c = (await lookupFlight(env, x.number, x.date)).candidates[0] || null; } catch { /* keep what the trip says */ }
    const from = (x.route && airportByIata(x.route[1])) || c?.from || null, to = (x.route && airportByIata(x.route[2])) || c?.to || null;
    const d = c && c.from?.iata === from?.iata && c.to?.iata === to?.iata ? { ...c } : blankFlight({ number: x.number, airline: c?.airline || null, from, to });
    if (!d.airline) { const a = parseFlightNumber(x.number)?.airlines[0]; d.airline = a ? { iata: a.iata, icao: a.icao, name: a.name } : null; }
    d.date = x.date; d.source = 'tripbook'; d.notes = x.trip; d.distance_km = distanceKm(from, to);
    if (!d.sched_dep && x.time && from) { // the trip has a departure time: estimate arrival at 800 km/h plus 30 min
      const dep = localToUtc(x.date, x.time, from.tz);
      d.sched_dep = new Date(dep).toISOString().replace(/\.\d{3}Z$/, 'Z');
      if (d.distance_km) d.sched_arr = new Date(dep + Math.round(d.distance_km / 800 * 60 + 30) * 6e4).toISOString().replace(/\.\d{3}Z$/, 'Z');
      d.duration_min = durationMin(d.sched_dep, d.sched_arr);
    }
    drafts.push(d);
  }
  return drafts.sort((a, b) => depKey(a).localeCompare(depKey(b)));
}

/* ---------- routes ---------- */

export async function handleApi(req, env, url) {
  const path = url.pathname.replace(/\/+$/, '').split('/').slice(2).map(decodeURIComponent); // after "/api"
  const M = req.method, q = url.searchParams.get('q') || '';
  const pub = { 'Cache-Control': 'public, max-age=3600' };

  if (path[0] === 'config' && M === 'GET') return json({ liveStatus: !!env.AERODATABOX_KEY, appleMaps: mapkitConfigured(env) });
  if (path[0] === 'airports' && M === 'GET') return json(searchAirports(q.slice(0, 60)), 200, pub);
  if (path[0] === 'airlines' && M === 'GET') return json(searchAirlines(q.slice(0, 60)), 200, pub);
  if (path[0] === 'shared' && path[1] && M === 'GET') {
    const s = /^[a-f0-9]{16,64}$/.test(path[1]) && await env.DB.prepare(`SELECT s.by_name, f.flight_id, f.data FROM fv_shares s JOIN fv_flights f ON f.flight_id = s.flight_id AND f.user_id = s.user_id WHERE s.token = ?`).bind(path[1]).first();
    if (!s) return err(404, 'This link has been turned off or does not exist');
    const { seat, confirmation, notes, ...flight } = JSON.parse(s.data);
    return json({ flight: { ...flight, id: s.flight_id }, by: firstName(s.by_name) });
  }

  let me;
  try { me = await authenticate(req, env); }
  catch (e) { console.error(e); return err(503, 'Sign-in is unavailable right now; try again in a moment'); }
  if (!me) return err(401, 'Please sign in');
  // TripBook's waitlist: an account that isn't approved yet (or was declined) can't use FlightView, except to delete
  // what it has here (TripBook's own account deletion calls DELETE /api/me for any account).
  if (me.status && me.status !== 'active' && !(path[0] === 'me' && M === 'DELETE')) return json({ error: me.status === 'denied' ? "This account doesn't have access" : "You're on the waitlist", waitlist: true, status: me.status }, 403);
  const body = async () => { try { return await req.json(); } catch { return {}; } };
  if (path[0] === 'mapkit-token' && M === 'GET') return mapkitConfigured(env) ? json(await mapkitToken(env)) : err(404, 'Apple Maps is not set up on this server');
  try { await rememberUser(env, me); } catch (e) { console.error('fv_users', e.message); } // email -> account, for friends and the inbox

  try {
    if (path[0] === 'me' && M === 'DELETE') {
      await env.DB.batch([...deleteAlertData(env, me.id), ...deleteActivityData(env, me.id), env.DB.prepare('DELETE FROM fv_shares WHERE user_id = ?').bind(me.id), env.DB.prepare('DELETE FROM fv_flights WHERE user_id = ?').bind(me.id),
        env.DB.prepare('DELETE FROM fv_inbox WHERE user_id = ?').bind(me.id), ...forgetFriends(env, me.id)]);
      // ?account=1 also deletes the TripBook account that FlightView signs in with (App Store guideline 5.1.1(v)).
      if (url.searchParams.get('account') === '1' && !me.dev) {
        const r = await tripbook(env, '/api/me', me.token, 'DELETE');
        if (!r.ok) { console.error(`TripBook DELETE /api/me: HTTP ${r.status}`); return err(502, 'Your flights are deleted, but the TripBook account could not be: try again in a moment'); }
      }
      return json({ ok: true });
    }

    if (path[0] === 'lookup' && M === 'GET') {
      const number = url.searchParams.get('number') || '', date = url.searchParams.get('date') || '';
      if (!parseFlightNumber(number)) return err(400, 'Enter a flight number like BA283');
      if (!isDate(date)) return err(400, 'Choose the departure date');
      const r = await lookupFlight(env, number, date);
      if (!r.candidates.length) return err(404, `No route found for ${parseFlightNumber(number).number}; add it without a flight number instead`);
      return json(r);
    }

    if (path[0] === 'tripbook-flights' && M === 'GET') return json({ drafts: await tripbookDrafts(env, me) });

    if (path[0] === 'weather' && M === 'GET') {
      const lat = num(url.searchParams.get('lat'), -90, 90), lon = num(url.searchParams.get('lon'), -180, 180), at = time(url.searchParams.get('at'));
      if (lat == null || lon == null || !at) return err(400, 'Send lat, lon and at');
      return json({ weather: await weatherAt(env, lat, lon, at) }, 200, { 'Cache-Control': 'private, max-age=900' });
    }

    if (path[0] === 'push-tokens' || path[0] === 'alerts') return await alertsApi(req, env, me, path);
    if (path[0] === 'widget' || path[0] === 'live-activities') return await activitiesApi(req, env, me, path);

    if (path[0] === 'parse' && M === 'POST') {
      const raw = await req.text(); if (raw.length > 1e6) return err(413, 'That is too long; paste just the flight details');
      let b; try { b = JSON.parse(raw); } catch { return err(400, 'Send {text} or {pass}'); }
      const parsed = b.pass && typeof b.pass === 'object' ? parsePass(b.pass) : parseBooking(String(b.text || ''), { ref: Date.now() });
      const drafts = parsed.segments.length ? await bookingDrafts(parsed, { lookup: (n, d) => lookupFlight(env, n, d) }) : [];
      return json({ drafts, pnr: parsed.pnr, passenger: parsed.passenger });
    }
    if (path[0] === 'inbox' && M === 'GET') return json({ address: env.INBOX_ADDRESS || 'flights@foodscape.blog', items: await inboxItems(env, me.id) });
    if (path[0] === 'friends') return handleFriends(req, env, url, me, path);

    if (path[0] === 'live' && path[1] && M === 'GET') {
      const f = await loadFlight(env, me, path[1]);
      if (!f) return err(404, 'Flight not found');
      const dep = Date.parse(f.act_dep || f.est_dep || f.sched_dep), arr = Date.parse(f.act_arr || f.est_arr || f.sched_arr), now = Date.now();
      const p = parseFlightNumber(f.number), cs = p && callsignFor(f.airline?.icao || p.icao, p.digits, p.suffix);
      // Only while the flight could be in the air: from an hour before departure, for at most 20 hours, until an hour after arrival.
      const inWindow = isFinite(dep) && now >= dep - 3600e3 && now <= dep + 20 * 3600e3 && (!isFinite(arr) || now <= arr + 3600e3);
      if (!cs || !inWindow || f.status === 'cancelled') return json({ position: null });
      return json(await livePosition(cs) || { position: null });
    }

    if (path[0] !== 'flights') return err(404, 'Not found');

    if (!path[1]) {
      if (M === 'GET') {
        const { results } = await env.DB.prepare('SELECT flight_id, data, created, updated FROM fv_flights WHERE user_id = ? ORDER BY dep_utc').bind(me.id).all();
        return json({ flights: results.map(r => ({ ...JSON.parse(r.data), id: r.flight_id, created: r.created, updated: r.updated })) });
      }
      if (M === 'POST') {
        const r = normalize(await body()); if (r.error) return err(400, r.error);
        const now = Date.now(), f = { ...r.flight, id: rid(8), share_token: null, created: now, updated: now };
        await insertStmt(env, me, f).run();
        return json({ flight: f }, 201);
      }
      return err(405, 'Method not allowed');
    }

    if (path[1] === 'import' && M === 'POST') {
      const raw = await req.text(); if (raw.length > 8e6) return err(413, 'That file is too large');
      let list; try { list = JSON.parse(raw).flights; } catch { return err(400, 'Send {flights: [...]}'); }
      if (!Array.isArray(list)) return err(400, 'Send {flights: [...]}');
      if (list.length > MAX_IMPORT) return err(400, `Import up to ${MAX_IMPORT} flights at a time`);
      const { added, skipped } = await importFlights(env, me, list);
      return json({ added, skipped });
    }

    const f = await loadFlight(env, me, path[1]);
    if (!f) return err(404, 'Flight not found');
    const sub = path[2];

    if (!sub) {
      if (M === 'PATCH') {
        const b = await body(), merged = { ...f, ...b };
        if ('number' in b && !('airline' in b)) merged.airline = null; // re-derive it from the new number
        const r = normalize(merged, f); if (r.error) return err(400, r.error);
        return json({ flight: await saveFlight(env, me, { ...r.flight, id: f.id, share_token: f.share_token || null, created: f.created }) });
      }
      if (M === 'DELETE') {
        await env.DB.batch([env.DB.prepare('DELETE FROM fv_shares WHERE flight_id = ? AND user_id = ?').bind(f.id, me.id),
          env.DB.prepare('DELETE FROM fv_flights WHERE flight_id = ? AND user_id = ?').bind(f.id, me.id)]);
        return json({ ok: true });
      }
      if (M === 'GET') return json({ flight: f });
    }

    if (sub === 'refresh' && M === 'POST') return json({ flight: await saveFlight(env, me, await refreshFlight(env, f, Date.now(), { manual: url.searchParams.get('manual') === '1' })) });
    if (sub === 'inbound' && M === 'GET') return json(await inboundFor(env, f));

    if (sub === 'share') {
      if (M === 'POST') {
        if (!f.share_token) {
          f.share_token = rid(16);
          await env.DB.prepare('INSERT INTO fv_shares (token, flight_id, user_id, by_name, created) VALUES (?, ?, ?, ?, ?)').bind(f.share_token, f.id, me.id, me.name || '', Date.now()).run();
          await saveFlight(env, me, f);
        }
        return json({ url: `${url.origin}/?share=${f.share_token}` });
      }
      if (M === 'DELETE') {
        await env.DB.prepare('DELETE FROM fv_shares WHERE flight_id = ? AND user_id = ?').bind(f.id, me.id).run();
        f.share_token = null; await saveFlight(env, me, f);
        return json({ ok: true });
      }
    }
    return err(404, 'Not found');
  } catch (e) {
    if (e instanceof UpstreamError) { console.error(e.message); return err(502, 'Flight data is unavailable right now; try again shortly'); }
    throw e;
  }
}
