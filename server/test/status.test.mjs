// Tests for the AeroDataBox mapping (against real, anonymised responses in fixtures/), the quota rules, connections and
// the alert rules. Run from the repo root: node server/test/status.test.mjs
// The server modules import JSON tables the Workers way, so they are bundled with esbuild (installed with wrangler) first.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { outputFiles } = await build({ stdin: { contents: "export * from './lookup.js'; export * from './status.js'; export * from './alerts.js';", resolveDir: join(here, '..') },
  bundle: true, format: 'esm', platform: 'neutral', loader: { '.json': 'json' }, write: false, logLevel: 'warning' });
const M = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
const fixture = n => fs.readFileSync(join(here, 'fixtures', n));
let calls = 0;
globalThis.fetch = async url => {
  calls++;
  const u = String(url), n = /number\/([^/]+)\//.exec(u)?.[1], f = n ? `adb-number-${n}.json` : /\/reg\//.test(u) ? 'adb-reg.json' : '';
  return f && fs.existsSync(join(here, 'fixtures', f)) ? new Response(fixture(f), { status: 200 }) : new Response('', { status: 204 });
};
const env = { AERODATABOX_KEY: 'test' };
const t = (name, fn) => Promise.resolve().then(fn).then(() => console.log('ok  ', name), e => { console.log('FAIL', name); console.error(e); process.exitCode = 1; });

await t('times: AeroDataBox "2026-11-23 16:30-07:00" style, parsed field by field', () => {
  assert.equal(M.parseTime('2026-11-23 23:30Z'), Date.UTC(2026, 10, 23, 23, 30));
  assert.equal(M.parseTime('2026-11-23 16:30-07:00'), Date.UTC(2026, 10, 23, 23, 30));
  assert.equal(M.parseTime('2026-11-24T05:00+05:30'), Date.UTC(2026, 10, 23, 23, 30));
  assert.ok(isNaN(M.parseTime('23 Nov 2026')));
});

await t('number lookup: single leg with only a predicted arrival (WN1234, status Unknown)', async () => {
  const [l, ...rest] = await M.aerodataboxLookup(env, 'WN1234', '2026-11-23');
  assert.equal(rest.length, 0);
  assert.deepEqual([l.from.iata, l.to.iata, l.status, l.date], ['SJD', 'SAN', 'unknown', '2026-11-23']);
  assert.equal(l.sched_dep, '2026-11-23T23:30:00Z'); assert.equal(l.sched_arr, '2026-11-24T01:45:00Z');
  assert.equal(l.est_arr, '2026-11-24T02:13:00Z'); assert.equal(l.act_dep, null); assert.equal(l.dep_terminal, '2');
});

await t('number lookup: cancelled international flight (BA283)', async () => {
  const [l] = await M.aerodataboxLookup(env, 'BA283', '2026-11-23');
  assert.equal(l.status, 'cancelled'); assert.equal(l.aircraft.name, 'Boeing 777-300ER'); assert.equal(l.distance_km > 8000, true);
});

await t('number lookup: in the air, arrival runwayTime is an estimate until it lands (LH454)', async () => {
  const [l] = await M.aerodataboxLookup(env, 'LH454', '2026-11-23');
  assert.equal(l.status, 'en-route'); assert.equal(l.act_dep, '2026-11-23T10:35:00Z');
  assert.equal(l.act_arr, null); assert.equal(l.est_arr, '2026-11-23T21:09:00Z');
  assert.equal(l.dep_gate, 'Z19'); assert.equal(l.baggage, 'CL4'); assert.equal(l.aircraft.reg, 'D-AZZZ');
});

await t('by registration: codeshare copies dropped, position kept', async () => {
  const legs = await M.aerodataboxByReg(env, 'D-AZZZ', '2026-11-23');
  assert.equal(legs.length, 1); assert.equal(legs[0].number, 'LH454'); assert.ok(legs[0]._position && isFinite(legs[0]._position.lat));
});

await t('shared cache: the same number and date is fetched once', async () => {
  const before = calls;
  await M.aerodataboxLookup(env, 'LH454', '2026-11-23', 300); await M.aerodataboxLookup(env, 'LH454', '2026-11-23', 300);
  assert.equal(calls, before);
});

await t('quota rules', () => {
  const now = Date.UTC(2026, 10, 23, 12), f = h => ({ number: 'LH454', date: '2026-11-23', status: 'scheduled', sched_dep: new Date(now + h * 36e5).toISOString(), sched_arr: new Date(now + (h + 10) * 36e5).toISOString() });
  assert.equal(M.refreshTtl(f(2), now), 300); assert.equal(M.refreshTtl(f(-2), now), 300);
  assert.equal(M.refreshTtl(f(10), now), 1800); assert.equal(M.refreshTtl(f(48), now), 6 * 3600);
  assert.equal(M.refreshTtl(f(24 * 4), now), 0); assert.equal(M.refreshTtl({ ...f(-12), act_arr: new Date(now).toISOString() }, now), 0);
});

await t('connections: tight after a delay, airport change in New York', () => {
  const ap = (iata, country = 'US', city = '') => ({ iata, country, city });
  const a = { id: 'a', from: ap('SFO'), to: ap('ORD'), sched_dep: '2026-11-23T20:00:00Z', sched_arr: '2026-11-24T00:00:00Z', est_arr: '2026-11-24T00:30:00Z', status: 'scheduled' };
  const b = { id: 'b', from: ap('ORD'), to: ap('FRA', 'DE'), sched_dep: '2026-11-24T01:30:00Z', sched_arr: '2026-11-24T10:00:00Z', status: 'scheduled' };
  const [c] = M.connections([b, a]);
  assert.deepEqual([c.gap, c.schedGap, c.mct, c.risk], [60, 90, 75, 'tight']);
  const ev = M.connectionEvents(c, new Map(), {});
  assert.equal(ev.length, 1); assert.equal(M.connectionEvents(c, new Map([['connection', [ev[0].value]]]), {}).length, 0);
  const x = { id: 'x', from: ap('FRA', 'DE'), to: ap('JFK'), sched_dep: '2026-12-02T09:40:00Z', sched_arr: '2026-12-02T18:20:00Z', status: 'scheduled' };
  const y = { id: 'y', from: ap('LGA'), to: ap('MIA'), sched_dep: '2026-12-02T20:10:00Z', sched_arr: '2026-12-02T23:20:00Z', status: 'scheduled' };
  const [d] = M.connections([x, y]); assert.equal(d.change, true); assert.equal(d.mct, 90); assert.equal(d.risk, 'short');
});

await t('alerts: gate change, delay moves, nothing twice', () => {
  const f = { id: 'f', number: 'UA1120', airline: { name: 'United' }, from: { iata: 'SFO', city: 'San Francisco', tz: 'America/Los_Angeles' }, to: { iata: 'ORD', city: 'Chicago', tz: 'America/Chicago' },
    date: '2026-11-23', sched_dep: '2026-11-23T20:00:00Z', sched_arr: '2026-11-24T00:00:00Z', est_dep: '2026-11-23T20:45:00Z', status: 'delayed', dep_gate: 'F14', dep_terminal: '3', baggage: '' };
  const now = Date.UTC(2026, 10, 23, 18), log = new Map([['gate', ['3|F12']], ['delay', ['2026-11-23T20:25:00Z']]]);
  const ev = M.flightEvents(f, log, { clock: '24' }, now).map(e => [e.kind, e.body]);
  assert.deepEqual(ev, [['gate', 'Gate changed to F14 (was F12), Terminal 3.'], ['delay', 'Delayed 45 min. Now departs 12:45 (scheduled 12:00).']]);
  const sent = new Map([['gate', ['3|F14']], ['delay', ['2026-11-23T20:45:00.000Z']]]);
  assert.deepEqual(M.flightEvents(f, sent, { clock: '24' }, now), []);
});
