import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const A = runInNewContext(readFileSync(new URL('../analytics.js', import.meta.url), 'utf8') + '\nFlightAnalytics;', { Intl, Date });
const NOW = Date.parse('2026-11-23T12:00:00Z');
const SFO = { iata: 'SFO', country: 'US', tz: 'America/Los_Angeles' }, JFK = { iata: 'JFK', country: 'US', tz: 'America/New_York' }, LHR = { iata: 'LHR', country: 'GB', tz: 'Europe/London' };
const flight = (over = {}) => ({ id: 'one', from: SFO, to: JFK, date: '2026-01-01', sched_dep: '2026-01-01T16:00:00Z', sched_arr: '2026-01-01T22:00:00Z', distance_km: 4000, status: 'landed', airline: { name: 'United' }, ...over });
const plain = value => JSON.parse(JSON.stringify(value));

test('completed personal flights only: excludes airborne, future, cancelled and friends', () => {
  const rows = A.records([flight(), flight({ id: 'cx', status: 'cancelled' }), flight({ id: 'friend', _friend: {} }),
    flight({ id: 'future', sched_dep: '2027-01-01T16:00:00Z', sched_arr: '2027-01-01T22:00:00Z' }),
    flight({ id: 'air', status: 'en-route', sched_dep: '2026-11-23T10:00:00Z', sched_arr: '2026-11-23T16:00:00Z' })], NOW);
  assert.deepEqual(plain(rows.map(r => r.f.id)), ['one']);
});

test('on-time denominator uses only actual arrivals, with a strict 15-minute boundary', () => {
  const rows = A.records([flight({ act_arr: '2026-01-01T21:50:00Z' }), flight({ act_arr: '2026-01-01T22:14:00Z' }), flight({ act_arr: '2026-01-01T22:15:00Z' }), flight({ est_arr: '2026-01-01T22:00:00Z' })], NOW);
  const s = A.summarize(rows);
  assert.equal(s.measured, 3); assert.equal(s.onTime, 2 / 3 * 100); assert.equal(s.medianDelay, 14); assert.equal(s.delayMinutes, 29);
  assert.equal(A.summarize(A.records([flight()], NOW)).onTime, null);
});

test('duration uses actual, scheduled, then logged values and excludes missing from averages', () => {
  const rows = A.records([flight({ act_dep: '2026-01-01T16:10:00Z', act_arr: '2026-01-01T21:10:00Z' }), flight(),
    flight({ sched_arr: null, duration_min: 120 }), flight({ sched_arr: null, duration_min: null })], NOW);
  const s = A.summarize(rows);
  assert.equal(s.minutes, 780); assert.equal(s.avgMinutes, 260); assert.equal(s.timed, 3); assert.equal(s.actualTimed, 1);
  assert.equal(s.count, 4);
});

test('year, month and weekday use the departure airport date across UTC midnight', () => {
  const [r] = A.records([flight({ sched_dep: '2026-01-01T02:00:00Z', sched_arr: '2026-01-01T08:00:00Z' })], NOW);
  assert.equal(r.date, '2025-12-31'); assert.equal(r.year, '2025'); assert.equal(r.month, '2025-12'); assert.equal(r.weekday, 2);
});

test('routes combine both directions, retain individual flights and sort by selected measure', () => {
  const rows = A.records([flight({ distance_km: 100 }), flight({ id: 'back', from: JFK, to: SFO, distance_km: 100 }), flight({ id: 'london', to: LHR, distance_km: 9000 })], NOW);
  const byFlights = A.routes(rows), byDistance = A.routes(rows, 'km');
  assert.equal(byFlights[0].key, 'JFK~SFO'); assert.equal(byFlights[0].count, 2); assert.equal(byFlights[0].rows.length, 2);
  assert.equal(byDistance[0].key, 'LHR~SFO'); assert.equal(byDistance[0].km, 9000);
  assert.equal(A.summarize(rows).repeatShare, 1 / 3 * 100);
});

test('breakdowns conserve totals, including unknown categories', () => {
  const rows = A.records([flight({ distance_km: 100 }), flight({ airline: null, aircraft: null, cabin: '', reason: '', distance_km: 300 }), flight({ to: LHR, distance_km: 900 })], NOW);
  for (const dimension of ['airline', 'airport', 'country', 'aircraft', 'cabin', 'reason']) {
    const groups = A.groups(rows, dimension, 'km');
    assert.equal(groups.reduce((s, g) => s + g.count, 0), 3);
    assert.equal(groups.reduce((s, g) => s + g.km, 0), 1300);
  }
  assert.ok(A.groups(rows, 'airline').some(g => g.key === 'Unknown airline'));
  assert.equal(A.summarize(rows).domestic, 2); assert.equal(A.summarize(rows).international, 1);
});

test('activity fills zero months and keeps local year boundaries', () => {
  const rows = A.records([flight()], NOW), months = A.activity(rows, '2026');
  assert.equal(months.length, 12); assert.equal(months[0].count, 1); assert.equal(months[11].count, 0);
  const rolling = A.activity(rows, '');
  assert.equal(rolling[0].key, '2025-02'); assert.equal(rolling[11].key, '2026-01');
  assert.equal(rolling.reduce((s, m) => s + m.count, 0), 1);
});

test('empty or incomplete histories never manufacture performance or infinite metrics', () => {
  const s = A.summarize([]);
  assert.equal(s.onTime, null); assert.equal(s.medianDelay, null); assert.equal(s.avgMinutes, null); assert.equal(s.repeatShare, 0);
  assert.equal(A.records([flight({ status: 'scheduled', sched_dep: null, sched_arr: null, date: '2027-01-01' })], NOW).length, 0);
});

test('past imports with only a date, or a departure but no arrival, still count; future ones do not', () => {
  const rows = A.records([flight({ id: 'a', status: 'scheduled', sched_dep: null, sched_arr: null, date: '2022-03-05' }),
    flight({ id: 'b', status: 'scheduled', sched_arr: null, date: '2022-04-05', sched_dep: '2022-04-05T16:00:00Z' }),
    flight({ id: 'c', status: 'scheduled', sched_arr: null, date: '2026-11-23', sched_dep: '2026-11-23T11:30:00Z', distance_km: 4000 })], NOW);
  assert.deepEqual(plain(rows.map(r => r.f.id)), ['a', 'b']);
  assert.equal(A.summarize(rows).count, 2);
});

test('an arrival before departure or a 24-hour date slip is ignored, not counted as early or on time', () => {
  const rows = A.records([flight({ act_dep: '2026-01-01T16:00:00Z', act_arr: '2026-01-01T03:00:00Z' }), flight({ act_arr: '2026-01-01T22:00:00Z' }), flight({ act_arr: '2025-12-31T22:00:00Z' })], NOW);
  const s = A.summarize(rows);
  assert.equal(s.count, 3); assert.equal(s.measured, 1);
});

test('all-time activity shows one bar per year once history spans more than 12 months', () => {
  const rows = A.records([flight({ date: '2022-05-01', sched_dep: '2022-05-01T16:00:00Z', sched_arr: '2022-05-01T22:00:00Z' }), flight({ id: 'x', date: '2022-06-01', sched_dep: '2022-06-01T16:00:00Z', sched_arr: '2022-06-01T22:00:00Z' }), flight({})], NOW);
  const a = A.activity(rows, '');
  assert.deepEqual(plain(a.map(m => [m.key, m.count])), [['2022', 2], ['2023', 0], ['2024', 0], ['2025', 0], ['2026', 1]]);
  assert.equal(A.activity(rows, '2022').length, 12);
});
