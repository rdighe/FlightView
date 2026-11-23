// Booking parser tests: synthetic confirmations in the styles airlines and agencies send. Run with `node --test` in server/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./json-hooks.mjs', import.meta.url);
const { parseBooking, bookingDrafts, parsePass } = await import('../parse-booking.js');
const { parseBCBP } = await import('../bcbp.js');
const { parseMime, mailText, forwardedFrom } = await import('../mime.js');

const REF = '2026-11-20T12:00:00Z';
const seg = s => [s.number, s.date, s.from, s.to, s.dep, s.arr].join(' ');

test('United: two flights, "Flight 1 of 2", +1 day, a seat list', () => {
  const r = parseBooking(`UNITED
Thanks for your purchase with United. Your confirmation number is K7Q2ZP.

Flight 1 of 2  UA 857
Mon, Dec 14, 2026
San Francisco, CA, US (SFO) → Shanghai, CN (PVG)
Departs 11:05 AM     Arrives 4:10 PM (+1 day)
Boeing 777-300ER  ·  United Economy (K)

Flight 2 of 2  UA 858
Mon, Dec 28, 2026
Shanghai, CN (PVG) → San Francisco, CA, US (SFO)
Departs 12:45 PM     Arrives 8:55 AM
Boeing 777-300ER  ·  United Economy (K)

Traveler Details
CHEN/MAYA
Seats: 34K / 41C
eTicket number: 0162345678901`, { ref: REF });
  assert.equal(r.pnr, 'K7Q2ZP');
  assert.equal(r.passenger, 'Maya Chen');
  assert.deepEqual(r.segments.map(seg), ['UA857 2026-12-14 SFO PVG 11:05 16:10', 'UA858 2026-12-28 PVG SFO 12:45 08:55']);
  assert.equal(r.segments[0].plus, 1);
  assert.deepEqual(r.segments.map(s => s.seat), ['34K', '41C']);
  assert.deepEqual(r.segments.map(s => s.cabin), ['economy', 'economy']);
});

test('Delta: an all-caps eTicket receipt with city names and no airport codes', () => {
  const r = parseBooking(`DELTA AIR LINES
ETICKET RECEIPT
Confirmation #: GHTX4L
Passenger Name: SMITH/JOHN MR
Ticket #: 0062154789632

FRI 04DEC   DELTA 84          DEPART ATLANTA 5:50PM          ARRIVE PARIS-DE GAULLE 8:15AM (+1)
            MAIN CABIN (V)    SEAT 32B
WED 16DEC   DELTA 85          DEPART PARIS-DE GAULLE 10:55AM   ARRIVE ATLANTA 3:05PM
            MAIN CABIN (V)    SEAT 31B`, { ref: REF });
  assert.equal(r.pnr, 'GHTX4L');
  assert.equal(r.passenger, 'John Smith');
  assert.deepEqual(r.segments.map(seg), ['DL84 2026-12-04 ATL CDG 17:50 08:15', 'DL85 2026-12-16 CDG ATL 10:55 15:05']);
  assert.deepEqual(r.segments.map(s => s.seat), ['32B', '31B']);
  assert.equal(r.segments[0].cabin, 'economy');
});

test('American: an HTML email with a flight table', () => {
  const r = parseBooking(`<html><body><table>
<tr><td>Record Locator:</td><td><b>LXWQTR</b></td></tr>
<tr><td>Passenger</td><td>MARIA GARCIA</td></tr></table>
<table><tr><th>Flight</th><th>Departing</th><th>Arriving</th><th>Class</th></tr>
<tr><td>AA 100<br>American Airlines</td><td>New York JFK<br>Thu, Dec 3, 2026<br>6:10 PM</td><td>London LHR<br>Fri, Dec 4, 2026<br>6:20 AM</td><td>Business<br>Seat: 8J</td></tr>
</table><p>Your trip total: $4,812.60</p></body></html>`, { ref: REF });
  assert.equal(r.pnr, 'LXWQTR');
  assert.equal(r.passenger, 'Maria Garcia');
  assert.deepEqual(r.segments.map(seg), ['AA100 2026-12-03 JFK LHR 18:10 06:20']);
  assert.equal(r.segments[0].plus, 1);
  assert.equal(r.segments[0].seat, '8J');
  assert.equal(r.segments[0].cabin, 'business');
});

test('British Airways: dates as headings, 24 h times, Club World', () => {
  const r = parseBooking(`British Airways
Your booking confirmation
Booking reference: X4JK9P

Passenger(s)
Mr Oliver Bennett

Outbound
Thu 3 Dec 2026
BA0283   London Heathrow (LHR) Terminal 5  to  Los Angeles (LAX) Terminal B
Depart 15:40   Arrive 18:55
Club World   Seat 12A

Return
Thu 10 Dec 2026
BA0282   Los Angeles (LAX) Terminal B  to  London Heathrow (LHR) Terminal 5
Depart 18:35   Arrive 13:00 +1 day
Club World`, { ref: REF });
  assert.equal(r.pnr, 'X4JK9P');
  assert.equal(r.passenger, 'Oliver Bennett');
  assert.deepEqual(r.segments.map(seg), ['BA283 2026-12-03 LHR LAX 15:40 18:55', 'BA282 2026-12-10 LAX LHR 18:35 13:00']);
  assert.equal(r.segments[1].plus, 1);
  assert.deepEqual(r.segments.map(s => s.cabin), ['business', 'business']);
  assert.deepEqual(r.segments.map(s => s.seat), ['12A', '']);
});

test('Southwest: "Flight # 1234" without a code, from the airline the email is from', () => {
  const r = parseBooking(`Southwest Airlines
You're going to Denver!
Confirmation # 8XKQ2M
Passenger: ALEX RIVERA

Friday, 12/18/2026
Flight # 1234
Depart  OAK  6:05 AM
Arrive  DEN  9:35 AM
Wanna Get Away Plus

Sunday, 12/27/2026
Flight # 2251
Depart  DEN  7:20 PM
Arrive  OAK  9:05 PM
Wanna Get Away Plus`, { ref: REF });
  assert.equal(r.pnr, '8XKQ2M');
  assert.equal(r.passenger, 'Alex Rivera');
  assert.deepEqual(r.segments.map(seg), ['WN1234 2026-12-18 OAK DEN 06:05 09:35', 'WN2251 2026-12-27 DEN OAK 19:20 21:05']);
  assert.equal(r.segments[0].cabin, 'economy');
});

test('Lufthansa: a table row per flight, dotted dates, a seat per flight', () => {
  const r = parseBooking(`Lufthansa
Booking confirmation
Your booking code: LH7Q2R
Passenger: Ms Anna Schmidt

Flight      Date        From                         To                           Departure  Arrival
LH 400      03.12.2026  Frankfurt (FRA) Terminal 1   New York (JFK) Terminal 1    10:15      13:05
LH 401      12.12.2026  New York (JFK) Terminal 1    Frankfurt (FRA) Terminal 1   17:50      07:35 +1

Travel class: Premium Economy
Seat reservation: LH 400 seat 21C, LH 401 seat 22C`, { ref: REF });
  assert.equal(r.pnr, 'LH7Q2R');
  assert.equal(r.passenger, 'Anna Schmidt');
  assert.deepEqual(r.segments.map(seg), ['LH400 2026-12-03 FRA JFK 10:15 13:05', 'LH401 2026-12-12 JFK FRA 17:50 07:35']);
  assert.deepEqual(r.segments.map(s => s.seat), ['21C', '22C']);
  assert.deepEqual(r.segments.map(s => s.cabin), ['premium', 'premium']);
  assert.equal(r.segments[1].plus, 1);
});

test('Expedia-style: airline names instead of codes, an airline confirmation per booking', () => {
  const r = parseBooking(`Expedia
Your trip is booked! Itinerary # 72851936041128

Lisbon to Paris
Wed, Dec 9
Departure
Lisbon (LIS) 7:05am
TAP Air Portugal 432
Arrival
Paris (ORY) 10:40am
Economy / Coach (O) | Seat 14A
Airline confirmation: TP: QW9RTE

Paris to Lisbon
Sun, Dec 13
Departure
Paris (CDG) 6:25pm
Air France 1124
Arrival
Lisbon (LIS) 8:10pm
Economy / Coach (L) | Seat 22C

Traveler: Sam Okafor`, { ref: REF });
  assert.equal(r.pnr, 'QW9RTE');
  assert.equal(r.passenger, 'Sam Okafor');
  assert.deepEqual(r.segments.map(seg), ['TP432 2026-12-09 LIS ORY 07:05 10:40', 'AF1124 2026-12-13 CDG LIS 18:25 20:10']);
  assert.deepEqual(r.segments.map(s => s.seat), ['14A', '22C']);
});

test('A round trip with connections: dates once per direction, the onward flight the next day', () => {
  const r = parseBooking(`Booking reference (PNR): HX2K7M
Traveller: Priya Natarajan

OUTBOUND  Saturday 19 December 2026
  KL 6036  Seattle (SEA) 13:25 → Amsterdam (AMS) 08:35 +1    Operated by Delta
  KL 565   Amsterdam (AMS) 10:20 → Nairobi (NBO) 20:05
RETURN  Sunday 3 January 2027
  KL 566   Nairobi (NBO) 23:15 → Amsterdam (AMS) 06:00 +1
  KL 6035  Amsterdam (AMS) 10:15 → Seattle (SEA) 11:55

Class: Economy`, { ref: REF });
  assert.equal(r.pnr, 'HX2K7M');
  assert.equal(r.passenger, 'Priya Natarajan');
  assert.deepEqual(r.segments.map(seg), [
    'KL6036 2026-12-19 SEA AMS 13:25 08:35', 'KL565 2026-12-20 AMS NBO 10:20 20:05',
    'KL566 2027-01-03 NBO AMS 23:15 06:00', 'KL6035 2027-01-04 AMS SEA 10:15 11:55']);
  assert.ok(r.segments.every(s => s.cabin === 'economy'));
});

test('Iberia in Spanish: "5 de diciembre de 2026", Salida / Llegada, Asiento', () => {
  const r = parseBooking(`Iberia
Confirmación de tu reserva
Código de reserva: R7TQ3W
Pasajero: Lucía Fernández López

Vuelo IB 3166
Fecha: sábado, 5 de diciembre de 2026
Salida: Madrid (MAD) 08:45 · Terminal 4S
Llegada: Londres Heathrow (LHR) 10:10 · Terminal 5
Clase: Turista   Asiento: 23F

Vuelo IB 3167
Fecha: martes, 15 de diciembre de 2026
Salida: Londres Heathrow (LHR) 11:20
Llegada: Madrid (MAD) 14:45
Clase: Turista   Asiento: 24F`, { ref: REF });
  assert.equal(r.pnr, 'R7TQ3W');
  assert.equal(r.passenger, 'Lucía Fernández López');
  assert.deepEqual(r.segments.map(seg), ['IB3166 2026-12-05 MAD LHR 08:45 10:10', 'IB3167 2026-12-15 LHR MAD 11:20 14:45']);
  assert.deepEqual(r.segments.map(s => s.seat), ['23F', '24F']);
  assert.deepEqual(r.segments.map(s => s.cabin), ['economy', 'economy']);
});

test('Air France in French: "13h30", "3 déc. 2026", Départ / Arrivée', () => {
  const r = parseBooking(`Air France
Votre réservation est confirmée
Référence de réservation : P3KX7Z
Passager : M. Julien Moreau

Vol AF 1380 – jeudi 3 déc. 2026
Départ 13h30  Paris-Charles de Gaulle (CDG)
Arrivée 15h05  Barcelone (BCN)
Cabine : Economy`, { ref: REF });
  assert.equal(r.pnr, 'P3KX7Z');
  assert.equal(r.passenger, 'Julien Moreau');
  assert.deepEqual(r.segments.map(seg), ['AF1380 2026-12-03 CDG BCN 13:30 15:05']);
});

test('Not flights: prices, aircraft types, gates, times, addresses and the forwarded header date', () => {
  const r = parseBooking(`---------- Forwarded message ---------
From: Travel Desk <desk@example.com>
Date: Mon, Nov 23, 2026 at 10:02 AM
Subject: Your hotel and car

Hotel check-in 3:00 PM, Thu, Dec 3, 2026. Gate B12 is closest to the rental car shuttle.
The Airbus A320 and Boeing 737 fleets are being refreshed. Total $112.50 at 10:30 PM 2 nights.
1 Market St, San Francisco, CA 94105. Join us 2 hours early; Western Union 24/7; call 1-800-433-7300 for American Express.`, { ref: REF });
  assert.deepEqual(r.segments, []);
});

test('Dates without a year roll into next year after the email was sent', () => {
  const r = parseBooking(`Flight UA 1 on Jan 6 from San Francisco (SFO) to Singapore (SIN), departs 10:55 PM`, { ref: '2026-11-20' });
  assert.equal(r.segments[0]?.date, '2027-01-06');
});

test('BCBP: one and two legs, Julian dates, seats, cabins, names', () => {
  const one = 'M1DOE/JANE MRS        EK7Q2ZP SFOLHRBA 0286 337J004A0012 100';
  const b = parseBCBP(one, Date.parse(REF));
  assert.equal(b.name, 'Jane Doe');
  assert.equal(b.pnr, 'K7Q2ZP');
  assert.deepEqual(b.legs.map(l => [l.number, l.date, l.from, l.to, l.seat, l.cabin, l.sequence].join(' ')), ['BA286 2026-12-03 SFO LHR 4A business 12']);
  const two = 'M2SMITH/JOHN          EABC123 SEAAMSKL 6036 353Y032C0045 100' + 'ABC123 AMSNBOKL 0565 354Y041A0046 100';
  const t = parseBCBP(two, Date.parse(REF));
  assert.deepEqual(t.legs.map(l => [l.number, l.date, l.from, l.to, l.seat, l.cabin].join(' ')), ['KL6036 2026-12-19 SEA AMS 32C economy', 'KL565 2026-12-20 AMS NBO 41A economy']);
  // A pasted barcode string is read by the text parser too.
  assert.deepEqual(parseBooking('My boarding pass: ' + one, { ref: REF }).segments.map(s => s.number + ' ' + s.seat), ['BA286 4A']);
});

test('Apple Wallet pass.json: barcode first, then the fields', () => {
  const r = parsePass({
    formatVersion: 1, organizationName: 'British Airways', relevantDate: '2026-12-03T15:10:00-08:00',
    barcode: { format: 'PKBarcodeFormatPDF417', message: 'M1DOE/JANE MRS        EK7Q2ZP SFOLHRBA 0286 337J004A0012 100' },
    boardingPass: { transitType: 'PKTransitTypeAir',
      headerFields: [{ key: 'gate', label: 'GATE', value: 'A7' }, { key: 'flight', label: 'FLIGHT', value: 'BA 286' }],
      primaryFields: [{ key: 'origin', label: 'San Francisco', value: 'SFO' }, { key: 'destination', label: 'London', value: 'LHR' }],
      auxiliaryFields: [{ key: 'departs', label: 'DEPARTS', value: '16:50' }, { key: 'seat', label: 'SEAT', value: '4A' }] }
  });
  assert.deepEqual(r.segments.map(s => [s.number, s.date, s.from, s.to, s.dep, s.seat, s.cabin, s.gate].join(' ')), ['BA286 2026-12-03 SFO LHR 16:50 4A business A7']);
  assert.equal(r.pnr, 'K7Q2ZP');
  // Without a barcode, from the fields alone.
  const f = parsePass({ relevantDate: '2026-12-18T05:20:00-08:00', boardingPass: {
    primaryFields: [{ key: 'depart', label: 'Oakland', value: 'OAK' }, { key: 'arrive', label: 'Denver', value: 'DEN' }],
    auxiliaryFields: [{ key: 'flightNumber', label: 'FLIGHT', value: 'WN 1234' }, { key: 'boardingTime', label: 'BOARDING', value: '5:25 AM' }] } });
  assert.deepEqual(f.segments.map(s => [s.number, s.date, s.from, s.to].join(' ')), ['WN1234 2026-12-18 OAK DEN']);
});

test('A forwarded raw email: quoted-printable text, base64 HTML, the original sender', () => {
  const raw = readFileSync(new URL('./fixtures/forwarded-united.eml', import.meta.url));
  const mail = parseMime(new Uint8Array(raw));
  assert.equal(mail.from.email, 'maya@example.com');
  assert.match(mail.subject, /^Fwd: eTicket Itinerary/);
  const text = mailText(mail);
  assert.equal(forwardedFrom(mail, text)?.name, 'United Airlines');
  const r = parseBooking(text, { ref: mail.date });
  assert.deepEqual(r.segments.map(seg), ['UA857 2026-12-14 SFO PVG 11:05 16:10', 'UA858 2026-12-28 PVG SFO 12:45 08:55']);
  assert.equal(r.pnr, 'K7Q2ZP');
});

test('Drafts: the lookup fills in, but the booking wins when they disagree', async () => {
  const parsed = parseBooking(`Booking reference: X4JK9P
Thu 3 Dec 2026
BA0283   London Heathrow (LHR) to Los Angeles (LAX)
Depart 15:40   Arrive 18:55   Seat 12A
Thu 10 Dec 2026
BA0282   (no route given)   Depart 18:35`, { ref: REF });
  const LHR = { iata: 'LHR', tz: 'Europe/London', lat: 51.47, lon: -0.4543, name: 'London Heathrow', city: 'London', country: 'GB' };
  const LAX = { iata: 'LAX', tz: 'America/Los_Angeles', lat: 33.9425, lon: -118.408, name: 'Los Angeles International', city: 'Los Angeles', country: 'US' };
  const lookup = async (number) => {
    if (number === 'BA283') return { candidates: [{ number, from: LHR, to: { ...LAX, iata: 'SFO' }, sched_dep: '2026-12-03T15:40:00Z', sched_arr: null, airline: { iata: 'BA', icao: 'BAW', name: 'British Airways' } }] };
    if (number === 'BA282') return { candidates: [{ number, from: LAX, to: LHR, sched_dep: null, sched_arr: null, airline: { iata: 'BA', icao: 'BAW', name: 'British Airways' }, aircraft: { name: 'Airbus A380-800', code: 'A388', reg: '' } }] };
    throw new Error('offline');
  };
  const d = await bookingDrafts(parsed, { lookup });
  assert.equal(d.length, 2);
  assert.equal(d[0].to.iata, 'LAX', 'the booking route wins over a lookup that disagrees');
  assert.equal(d[0].sched_dep, '2026-12-03T15:40:00Z');
  assert.equal(d[0].sched_arr, '2026-12-04T02:55:00Z');
  assert.equal(d[0].seat, '12A');
  assert.equal(d[0].confirmation, 'X4JK9P');
  assert.equal(d[1].from.iata, 'LAX', 'the lookup fills a route the booking left out');
  assert.equal(d[1].sched_dep, '2026-12-11T02:35:00Z');
  assert.equal(d[1].aircraft.code, 'A388');
  const none = await bookingDrafts({ segments: [{ number: 'XQ999', date: '2026-12-01', from: '', to: '', dep: '', arr: '' }] }, { lookup });
  assert.equal(none[0].from, null);
});
