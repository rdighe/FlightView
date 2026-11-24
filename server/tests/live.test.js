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

test('the Swift side decodes exactly this shape (app/targets/widget/FlightShared.swift, and its copy in the module)', async () => {
  const { readFileSync } = await import('node:fs');
  const swift = readFileSync(new URL('../../app/targets/widget/FlightShared.swift', import.meta.url), 'utf8');
  const copy = readFileSync(new URL('../../app/modules/flight-live/ios/FlightShared.swift', import.meta.url), 'utf8');
  assert.equal(copy, swift, 'the module copy of FlightShared.swift differs from the widget one');
  const block = name => { const i = swift.indexOf(name); const body = swift.slice(swift.indexOf('{', i) + 1); let depth = 1, j = 0; for (; depth && j < body.length; j++) depth += body[j] === '{' ? 1 : body[j] === '}' ? -1 : 0; return body.slice(0, j); };
  const vars = src => [...src.replace(/struct ContentState[\s\S]*$/, '').matchAll(/^\s*var (\w+): (String|Double)\b/gm)].map(m => m[1]).sort();
  const f = flight();
  assert.deepEqual(vars(block('struct ContentState')), Object.keys(liveState(f, NOW)).sort());
  assert.deepEqual(vars(block('struct FlightActivityAttributes')), Object.keys((await import('../live.js')).liveAttrs(f)).sort());
  assert.deepEqual(vars(block('struct LiveItem')), Object.keys(liveItem(f, NOW)).sort());
});

test('an impossible estimated arrival is dropped (AeroDataBox predicted UA2337 SMF-IAD to arrive as it left)', async () => {
  const { saneTimes } = await import('../live.js');
  const f = flight({ sched_dep: '2026-12-12T16:20:00Z', sched_arr: '2026-12-12T21:18:00Z', est_arr: '2026-12-12T16:20:00Z' });
  assert.equal(liveState(f, NOW).arr, Date.parse('2026-12-12T21:18:00Z') / 1000); // the shape ignores it
  saneTimes(f); assert.equal(f.est_arr, null);
  // A plausible delay stays.
  const g = saneTimes(flight({ sched_dep: '2026-12-12T16:20:00Z', sched_arr: '2026-12-12T21:18:00Z', est_dep: '2026-12-12T17:00:00Z', est_arr: '2026-12-12T21:58:00Z' }));
  assert.equal(g.est_dep, '2026-12-12T17:00:00Z'); assert.equal(g.est_arr, '2026-12-12T21:58:00Z');
  // An estimated departure days away from the schedule goes.
  assert.equal(saneTimes(flight({ sched_dep: '2026-12-12T16:20:00Z', est_dep: '2026-12-20T16:20:00Z' })).est_dep, null);
});

test('a refresh clears an estimate the source no longer gives, and keeps actual times', () => {
  const f = flight({ est_arr: iso(NOW + 2 * H), act_dep: iso(NOW - H) });
  applyLeg(f, { from: ap('SMF', 'Sacramento'), to: ap('IAD', 'Dulles'), sched_dep: f.sched_dep, sched_arr: f.sched_arr, est_dep: null, est_arr: null, act_dep: null, status: 'en-route' });
  assert.equal(f.est_arr, null); assert.equal(f.act_dep, iso(NOW - H));
});
