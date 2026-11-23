// Synthetic provider pages; no network or live flight-data credentials required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./json-hooks.mjs', import.meta.url);
const { flightstatsLookup } = await import('../flightstats.js');
const { lookupFlight } = await import('../lookup.js');

const html = tracker => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { initialState: { flightTracker: tracker } } })}</script>`;
const leg = (id, from = 'SFO', to = 'ORD') => ({
  departureAirport: { iata: from }, arrivalAirport: { iata: to }, departureTime24: '10:00', arrivalTime24: '16:00', url: `?flightId=${id}`
});
const full = (id, date, extra = {}) => ({
  flightId: id, departureAirport: { iata: 'SFO', terminal: '3', gate: 'F12' }, arrivalAirport: { iata: 'ORD', terminal: '1', gate: 'B8', baggage: '7' },
  schedule: { scheduledDeparture: `${date}T10:00:00`, scheduledDepartureUTC: `${date}T18:00:00Z`, scheduledArrivalUTC: `${date}T22:00:00Z`,
    estimatedActualDepartureTitle: 'Actual', estimatedActualDepartureUTC: `${date}T18:15:00Z`,
    estimatedActualArrivalTitle: 'Actual', estimatedActualArrivalUTC: `${date}T22:10:00Z` },
  status: { statusCode: 'L' }, resultHeader: { carrier: { fs: 'UA', name: 'United Airlines' } },
  additionalFlightInfo: { equipment: { name: 'Boeing 737-900' } }, positional: { flexTrack: { tailNumber: 'N12345' } }, ...extra
});
const day = (date, flights) => ({ year: +date.slice(0, 4), date1: `${date.slice(8)}-Nov`, flights });
function provider(t, pages) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const u = new URL(url), id = u.searchParams.get('flightId') || 'number'; calls.push(id);
    assert.ok(id in pages, `unexpected provider request: ${url}`);
    return typeof pages[id] === 'number' ? new Response('', { status: pages[id] }) : new Response(html(pages[id]));
  });
  return calls;
}

for (const date of ['2024-11-05', '2027-11-05']) test(`single leg on ${date}: lookup pulls every available detail before save`, async t => {
  const calls = provider(t, { number: { otherDays: [day(date, [leg('101')])] }, 101: { flight: full('101', date) } });
  const result = await lookupFlight({}, 'UA123', date);
  assert.equal(result.source, 'flightstats');
  assert.equal(result.candidates.length, 1);
  const [f] = result.candidates;
  assert.deepEqual([f.number, f.date, f.from.iata, f.to.iata], ['UA123', date, 'SFO', 'ORD']);
  assert.deepEqual([f.dep_terminal, f.dep_gate, f.arr_terminal, f.arr_gate, f.baggage], ['3', 'F12', '1', 'B8', '7']);
  assert.deepEqual(f.aircraft, { name: 'Boeing 737-900', code: '', reg: 'N12345' });
  assert.equal(f.act_dep, `${date}T18:15:00Z`); assert.equal(f.act_arr, `${date}T22:10:00Z`);
  assert.equal(f.status, 'landed'); assert.equal(f.duration_min, 240); assert.ok(f.distance_km > 2000);
  assert.deepEqual(calls, ['number', '101']);
  await lookupFlight({}, 'UA123', date);
  assert.equal(calls.length, 2, 'number and detail pages share the cache');
});

test('full single-flight number page works without an otherDays list or another fetch', async t => {
  const date = '2026-11-06', calls = provider(t, { number: { flight: full('201', date) } });
  const [f] = await flightstatsLookup({}, 'UA124', date);
  assert.equal(f.dep_gate, 'F12'); assert.equal(f.fs_id, '201'); assert.deepEqual(calls, ['number']);
});

test('multiple legs: reuse the embedded detail and enrich the remaining leg', async t => {
  const date = '2026-11-07', calls = provider(t, {
    number: { otherDays: [day(date, [leg('301'), leg('302', 'ORD', 'EWR')])], flight: full('301', date) },
    302: { flight: full('302', date, { departureAirport: { iata: 'ORD', gate: 'C2' }, arrivalAirport: { iata: 'EWR', gate: 'A1' } }) }
  });
  const flights = await flightstatsLookup({}, 'UA125', date);
  assert.equal(flights.length, 2);
  assert.deepEqual(flights.map(f => f.dep_gate), ['F12', 'C2']);
  assert.deepEqual(calls, ['number', '302']);
});

for (const [name, detail] of [
  ['provider failure', 503], ['missing full flight', {}],
  ['wrong date', { flight: full('401', '2026-11-09') }],
  ['wrong id', { flight: full('999', '2026-11-08') }],
  ['wrong origin', { flight: full('401', '2026-11-08', { departureAirport: { iata: 'LAX' } }) }]
]) test(`keep the requested schedule on ${name}`, async t => {
  // Distinct numbers avoid sharing cached pages between tests.
  const date = '2026-11-08', number = `UA${130 + ['provider failure', 'missing full flight', 'wrong date', 'wrong id', 'wrong origin'].indexOf(name)}`;
  provider(t, { number: { otherDays: [day(date, [leg('401')])] }, 401: detail });
  const [f] = await flightstatsLookup({}, number, date);
  assert.equal(f.date, date); assert.equal(f.from.iata, 'SFO'); assert.equal(f.fs_id, '401');
  assert.ok(f.sched_dep); assert.ok(f.sched_arr); assert.equal(f.dep_gate, '');
});

test('ignore a number page full flight from a different date', async t => {
  const date = '2026-11-10';
  provider(t, { number: { flight: full('501', '2026-11-11') } });
  assert.deepEqual(await flightstatsLookup({}, 'UA140', date), []);
});
