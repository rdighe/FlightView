import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./json-hooks.mjs', import.meta.url);
const { liveItem, liveFlights, liveState, liveStatus, wantsActivity } = await import('../live.js');
const { applyLeg } = await import('../status.js');

const H = 36e5, NOW = Date.parse('2026-12-12T12:00:00Z');
const iso = ms => new Date(ms).toISOString();
const ap = (iata, city) => ({ iata, city, name: city + ' Intl', country: 'US', lat: 1, lon: 1, tz: 'UTC' });
const flight = (o = {}) => ({ id: 'abcd1234', number: 'UA2337', airline: { name: 'United Airlines' }, from: ap('SMF', 'Sacramento'), to: ap('IAD', 'Dulles'),
  sched_dep: iso(NOW + 2 * H), sched_arr: iso(NOW + 7 * H), status: 'scheduled', seat: '23A', ...o });

test('state: times in seconds, strings never null', () => {
  const s = liveState(flight({ dep_gate: 'B12', aircraft: { name: 'Boeing 737-900', reg: 'N68801' } }), NOW);
  assert.equal(s.dep, (NOW + 2 * H) / 1000); assert.equal(s.arr, (NOW + 7 * H) / 1000);
  assert.equal(s.gate, 'B12'); assert.equal(s.aircraft, 'Boeing 737-900'); assert.equal(s.tail, 'N68801');
  for (const [k, v] of Object.entries(s)) assert.notEqual(v, null, k);
});

test('a delay moves the arrival too, and reads as delayed', () => {
  const f = flight({ est_dep: iso(NOW + 3 * H) });
  assert.equal(liveStatus(f, NOW), 'delayed');
  assert.equal(liveState(f, NOW).arr, (NOW + 8 * H) / 1000);
});

test('departed, landed, cancelled', () => {
  assert.equal(liveStatus(flight({ act_dep: iso(NOW - H) }), NOW), 'departed');
  assert.equal(liveStatus(flight({ status: 'landed' }), NOW), 'landed');
  assert.equal(liveStatus(flight({ status: 'cancelled' }), NOW), 'cancelled');
});

test('a diversion keeps where it went', () => {
  const f = flight(); applyLeg(f, { from: ap('SMF', 'Sacramento'), to: ap('DEN', 'Denver'), status: 'diverted' });
  assert.equal(f.status, 'diverted'); assert.equal(f.diverted_to.iata, 'DEN');
  assert.equal(liveItem(f, NOW).divertedTo, 'DEN');
});

test('activity window: 6 h before departure to 1 h after landing', () => {
  assert.equal(wantsActivity(flight({ sched_dep: iso(NOW + 7 * H), sched_arr: iso(NOW + 9 * H) }), NOW), false);
  assert.equal(wantsActivity(flight(), NOW), true);
  assert.equal(wantsActivity(flight({ sched_dep: iso(NOW - 5 * H), sched_arr: iso(NOW - 30 * 6e4) }), NOW), true);
  assert.equal(wantsActivity(flight({ sched_dep: iso(NOW - 5 * H), sched_arr: iso(NOW - 2 * H) }), NOW), false);
});

test('widget list: upcoming in order, recent landings kept, old ones dropped', () => {
  const a = flight({ id: 'a', sched_dep: iso(NOW + 30 * H), sched_arr: iso(NOW + 33 * H) }), b = flight({ id: 'b' });
  const old = flight({ id: 'old', sched_dep: iso(NOW - 30 * H), sched_arr: iso(NOW - 26 * H) });
  assert.deepEqual(liveFlights([a, old, b], NOW).map(f => f.id), ['b', 'a']);
});
