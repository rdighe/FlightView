// Live Activity pushes from the cron, against a fake D1 and a fake APNs (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { register } from 'node:module';
register('./json-hooks.mjs', import.meta.url);
const { pushLiveActivities } = await import('../liveactivity.js');

const H = 36e5, NOW = Date.parse('2026-12-12T12:00:00Z');
const iso = ms => new Date(ms).toISOString();
const ap = (iata, city) => ({ iata, city, tz: 'UTC' });
const flight = (o = {}) => ({ id: 'abcd1234', _user: 7, number: 'UA2337', from: ap('SMF', 'Sacramento'), to: ap('IAD', 'Dulles'),
  sched_dep: iso(NOW + 2 * H), sched_arr: iso(NOW + 7 * H), status: 'scheduled', dep_gate: 'B12', ...o });

// Just enough of D1 for liveactivity.js.
function fakeDB(tokens, log = []) {
  const run = (sql, args) => {
    if (sql.startsWith('SELECT token')) return { results: tokens };
    if (sql.startsWith('SELECT flight_id FROM fv_notify_log')) return { results: log };
    if (sql.startsWith('UPDATE fv_activity_tokens')) { const t = tokens.find(t => t.token === args[2]); if (t) t.last_state = args[0]; }
    if (sql.startsWith('DELETE FROM fv_activity_tokens')) { const i = tokens.findIndex(t => t.token === args[0]); if (i >= 0) tokens.splice(i, 1); }
    if (sql.includes("'la-start'")) log.push({ flight_id: args[0] });
    return { results: [] };
  };
  const stmt = sql => ({ bind: (...args) => ({ all: async () => run(sql, args), run: async () => run(sql, args), _run: () => run(sql, args) }), all: async () => run(sql, []) });
  return { prepare: stmt, batch: async list => list.forEach(s => s._run()) };
}
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const env = db => ({ DB: db, APNS_KEY_ID: 'KEY1234567', APNS_TEAM_ID: 'TEAM123456', APNS_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
let calls = [];
globalThis.fetch = async (url, init) => { calls.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return new Response(null, { status: 200 }); };

test('a changed flight is pushed once, as a silent update to its activity', async () => {
  calls = [];
  const tokens = [{ token: 'aa'.repeat(32), user_id: 7, flight_id: 'abcd1234', kind: 'update', last_state: null }];
  await pushLiveActivities(env(fakeDB(tokens)), [flight()], NOW);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /api\.push\.apple\.com\/3\/device\/a{64}$/);
  assert.equal(calls[0].headers['apns-push-type'], 'liveactivity');
  assert.equal(calls[0].headers['apns-topic'], 'com.rohanatstanford.flightview.push-type.liveactivity');
  assert.equal(calls[0].body.aps.event, 'update');
  assert.equal(calls[0].body.aps['content-state'].gate, 'B12');
  assert.equal(calls[0].body.aps.alert, undefined);
  // Nothing new: nothing sent.
  calls = [];
  await pushLiveActivities(env(fakeDB(tokens)), [flight()], NOW + 5 * 6e4);
  assert.equal(calls.length, 0);
  // A gate change: sent at high priority.
  await pushLiveActivities(env(fakeDB(tokens)), [flight({ dep_gate: 'C3' })], NOW + 10 * 6e4);
  assert.equal(calls.length, 1); assert.equal(calls[0].headers['apns-priority'], '10'); assert.equal(calls[0].body.aps['content-state'].gate, 'C3');
});

test('an hour after landing the activity is ended and its token forgotten', async () => {
  calls = [];
  const tokens = [{ token: 'bb'.repeat(32), user_id: 7, flight_id: 'abcd1234', kind: 'update', last_state: null }];
  await pushLiveActivities(env(fakeDB(tokens)), [flight({ sched_dep: iso(NOW - 8 * H), sched_arr: iso(NOW - 2 * H), status: 'landed' })], NOW);
  assert.equal(calls[0].body.aps.event, 'end');
  assert.equal(tokens.length, 0);
});

test('push-to-start: once per flight, with an alert and the attributes', async () => {
  calls = [];
  const tokens = [{ token: 'cc'.repeat(32), user_id: 7, flight_id: '', kind: 'start', last_state: null }], log = [];
  await pushLiveActivities(env(fakeDB(tokens, log)), [flight()], NOW);
  assert.equal(calls.length, 1);
  const aps = calls[0].body.aps;
  assert.equal(aps.event, 'start'); assert.equal(aps['attributes-type'], 'FlightActivityAttributes');
  assert.equal(aps.attributes.fromCode, 'SMF'); assert.ok(aps.alert.title);
  calls = [];
  await pushLiveActivities(env(fakeDB(tokens, log)), [flight()], NOW + 5 * 6e4);
  assert.equal(calls.length, 0);
});

test('no APNs key: nothing is sent', async () => {
  calls = [];
  await pushLiveActivities({ DB: fakeDB([{ token: 'dd'.repeat(32), user_id: 7, flight_id: 'abcd1234', kind: 'update' }]) }, [flight()], NOW);
  assert.equal(calls.length, 0);
});
