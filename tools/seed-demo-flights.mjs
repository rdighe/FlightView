// Give the App Review demo account sample flights: the trip in its TripBook account ("Cape Town & Kruger", Dec 2026)
// plus past 2026 trips, so the passport and stats have something to show. Signs in through TripBook's review login.
//   REVIEW_EMAIL=… REVIEW_PASSWORD=… node tools/seed-demo-flights.mjs
// Flights it already has (same number and date) are skipped, so running it twice is harmless.
const TB = process.env.TRIPBOOK_SERVER || 'https://tripbook.rohandighe1.workers.dev';
const FV = process.env.FLIGHTVIEW_SERVER || 'https://flightview.rohandighe1.workers.dev';
const sign = await fetch(`${TB}/api/auth/review`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: process.env.REVIEW_EMAIL, password: process.env.REVIEW_PASSWORD }) });
const s = await sign.json(); if (!s.token) throw new Error('Review sign-in failed: ' + JSON.stringify(s));

const F = (number, date, from, to, dep, arr, extra = {}) => ({ number, date, from, to, sched_dep: dep, sched_arr: arr, cabin: 'economy', reason: 'leisure', ...extra });
const landed = (dep, arr) => ({ status: 'landed', act_dep: dep, act_arr: arr });
const flights = [
  // Cape Town & Kruger (matches the TripBook trip)
  F('UA2337', '2026-12-12', 'SFO', 'IAD', '2026-12-12T16:20:00Z', '2026-12-12T21:45:00Z', { aircraft: { code: 'B39M' }, seat: '32A', confirmation: 'K7QX2M', dep_terminal: '3' }),
  F('UA722', '2026-12-12', 'IAD', 'CPT', '2026-12-13T02:15:00Z', '2026-12-13T16:10:00Z', { aircraft: { code: 'B789' }, seat: '41A', confirmation: 'K7QX2M', notes: 'Overnight. Window seat, row 41.' }),
  F('4Z663', '2026-12-16', 'CPT', 'MQP', '2026-12-16T10:30:00Z', '2026-12-16T12:15:00Z', { aircraft: { code: 'E190' }, seat: '7F', confirmation: 'YU5998' }),
  F('4Z664', '2026-12-19', 'MQP', 'CPT', '2026-12-19T11:30:00Z', '2026-12-19T13:30:00Z', { aircraft: { code: 'E190' }, seat: '9A', confirmation: 'YU5998' }),
  F('UA2023', '2026-12-20', 'CPT', 'IAD', '2026-12-20T18:50:00Z', '2026-12-21T11:20:00Z', { aircraft: { code: 'B789' }, seat: '38K', confirmation: 'LRH7SX' }),
  F('UA770', '2026-12-21', 'IAD', 'SFO', '2026-12-21T14:20:00Z', '2026-12-21T20:05:00Z', { aircraft: { code: 'B738' }, seat: '22C', confirmation: 'LRH7SX' }),
  // Earlier in 2026
  F('UA901', '2026-03-06', 'SFO', 'LHR', '2026-03-07T00:30:00Z', '2026-03-07T10:55:00Z', { aircraft: { code: 'B77W' }, seat: '44J', reason: 'business', ...landed('2026-03-07T00:41:00Z', '2026-03-07T10:38:00Z'), baggage: '7' }),
  F('BA285', '2026-03-15', 'LHR', 'SFO', '2026-03-15T11:40:00Z', '2026-03-15T21:30:00Z', { aircraft: { code: 'A388' }, seat: '71A', reason: 'business', ...landed('2026-03-15T11:52:00Z', '2026-03-15T21:24:00Z') }),
  F('TP236', '2026-05-07', 'SFO', 'LIS', '2026-05-08T01:45:00Z', '2026-05-08T13:40:00Z', { aircraft: { code: 'A339' }, seat: '28A', ...landed('2026-05-08T02:05:00Z', '2026-05-08T13:51:00Z') }),
  F('TP237', '2026-05-15', 'LIS', 'SFO', '2026-05-15T10:30:00Z', '2026-05-15T22:00:00Z', { aircraft: { code: 'A339' }, seat: '30K', ...landed('2026-05-15T10:44:00Z', '2026-05-15T21:47:00Z') }),
  F('NH7', '2026-08-20', 'SFO', 'NRT', '2026-08-20T19:30:00Z', '2026-08-21T06:30:00Z', { aircraft: { code: 'B77W' }, seat: '27A', ...landed('2026-08-20T19:46:00Z', '2026-08-21T06:12:00Z') }),
  F('NH8', '2026-08-29', 'NRT', 'SFO', '2026-08-29T08:00:00Z', '2026-08-29T17:15:00Z', { aircraft: { code: 'B77W' }, seat: '31K', ...landed('2026-08-29T08:09:00Z', '2026-08-29T16:58:00Z') }),
];
const r = await fetch(`${FV}/api/flights/import`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.token }, body: JSON.stringify({ flights }) });
console.log(r.status, await r.text());
