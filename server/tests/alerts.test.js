import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./json-hooks.mjs', import.meta.url);
const { flightEvents } = await import('../alerts.js');

const HOUR = 36e5, MIN = 6e4, now = Date.parse('2026-11-25T23:25:00Z');
const prefs = { clock: '24' };
const flight = (o = {}) => ({ number: 'UA225', date: '2026-11-26', status: 'scheduled', airline: { name: 'United' },
  from: { iata: 'PHL', tz: 'America/New_York', city: 'Philadelphia' }, to: { iata: 'SFO', tz: 'America/Los_Angeles', city: 'San Francisco' },
  sched_dep: new Date(now + 24 * HOUR - 4 * MIN).toISOString(), sched_arr: new Date(now + 30 * HOUR).toISOString(), ...o });
const log = o => new Map(Object.entries(o));
const pushed = evs => evs.filter(e => !e.quiet);

test('first terminal/gate heard a day out is logged, not pushed', () => {
  const evs = flightEvents(flight({ dep_terminal: 'D', dep_gate: 'D11' }), log({}), prefs, now);
  assert.deepEqual(evs.map(e => [e.kind, e.value, !!e.quiet]), [['gate', 'D|D11', true]]);
});

test('a gate published after the terminal is not pushed', () => {
  assert.equal(pushed(flightEvents(flight({ dep_terminal: 'D', dep_gate: 'D11' }), log({ gate: ['D|'] }), prefs, now)).length, 0);
});

test('a source leaving the terminal out is not a change', () => {
  assert.equal(pushed(flightEvents(flight({ dep_gate: 'D11' }), log({ gate: ['D|D11'] }), prefs, now)).length, 0);
});

test('a real gate change is pushed', () => {
  const [e] = pushed(flightEvents(flight({ dep_terminal: 'D', dep_gate: 'D4' }), log({ gate: ['D|D11'] }), prefs, now));
  assert.equal(e.kind, 'gate'); assert.match(e.body, /Gate changed to D4 \(was D11\)/);
});

test('delays: first at 15 min, then only on a 30 min move or back on time', () => {
  const sd = Date.parse(flight().sched_dep), at = m => new Date(sd + m * MIN).toISOString();
  assert.equal(pushed(flightEvents(flight({ est_dep: at(10) }), log({}), prefs, now)).length, 0);
  assert.equal(pushed(flightEvents(flight({ est_dep: at(20) }), log({}), prefs, now))[0].kind, 'delay');
  assert.equal(pushed(flightEvents(flight({ est_dep: at(40) }), log({ delay: [at(20)] }), prefs, now)).length, 0);
  assert.equal(pushed(flightEvents(flight({ est_dep: at(50) }), log({ delay: [at(20)] }), prefs, now))[0].kind, 'delay');
  assert.match(pushed(flightEvents(flight({ est_dep: at(0) }), log({ delay: [at(20)] }), prefs, now))[0].body, /Back on time/);
});
