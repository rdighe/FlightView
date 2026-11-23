// Reference data held in memory: airports (mwgg/Airports, MIT), airlines (OpenFlights, ODbL) and aircraft type names.
// The tables are bundled into the Worker (see tools/build-data.mjs), so search and lookup never leave the isolate.
import AIRPORTS from './data/airports.json';
import AIRLINES from './data/airlines.json';
import AIRCRAFT from './data/aircraft.js';

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const byIata = new Map(AIRPORTS.map(a => [a.iata, a]));
const byIcao = new Map(AIRPORTS.filter(a => a.icao).map(a => [a.icao, a]));
export const airportByIata = code => byIata.get(String(code || '').toUpperCase()) || null;
export const airportByIcao = code => byIcao.get(String(code || '').toUpperCase()) || null;

// Big airports first when a city has several ("london" -> LHR before Biggin Hill). The tables carry no traffic figures,
// so this is a hand-kept list of the world's busier passenger airports, roughly busiest first within each region.
const MAJOR = new Map(('ATL DFW DEN ORD LAX JFK LAS MCO MIA CLT SEA PHX EWR SFO IAH BOS FLL MSP LGA DTW PHL SLC DCA IAD SAN BWI TPA AUS ' +
  'HNL YYZ YVR YUL MEX CUN GRU GIG EZE BOG LIM SCL PTY LHR LGW STN MAN DUB CDG ORY AMS FRA MUC ZRH GVA VIE CPH ARN OSL HEL MAD BCN ' +
  'LIS FCO MXP IST SAW ATH DXB AUH DOH JED RUH CAI JNB CPT NBO ADD LOS CMN DEL BOM BLR MAA HYD CCU SIN KUL BKK DMK CGK MNL HKG TPE ' +
  'ICN GMP NRT HND KIX PEK PKX PVG SHA CAN SZX CTU SYD MEL BNE PER AKL').split(' ').map((c, i, all) => [c, 12 - 4 * i / all.length]));

// Search keys are built on first use, not at startup, so requests that never search don't pay for them.
let airportKeys = null;
/** Up to `limit` airports matching an IATA or ICAO code, city or name, best first. */
export function searchAirports(q, limit = 12) {
  const s = fold(q).trim(); if (!s) return [];
  airportKeys ||= AIRPORTS.map(a => ({ a, city: fold(a.city), name: fold(a.name), bonus: MAJOR.get(a.iata) || (/international/i.test(a.name) ? 3 : 0) }));
  const u = s.toUpperCase(), word = ' ' + s, hits = [];
  for (const k of airportKeys) {
    const { a } = k;
    // Matches inside names must start a word, so "sfo" does not find Kingsford.
    const score = a.iata === u ? 100 : a.icao === u ? 90 : k.city === s ? 70 : k.city.startsWith(s) ? 60 : k.name.startsWith(s) ? 50
      : (' ' + k.city).includes(word) ? 30 : (' ' + k.name).includes(word) ? 20 : 0;
    if (score) hits.push([score + k.bonus, a]);
  }
  return hits.sort((x, y) => y[0] - x[0] || x[1].iata.localeCompare(y[1].iata)).slice(0, limit).map(h => h[1]);
}

/** Airlines with this IATA designator; OpenFlights lists a few codes more than once, so callers may try each. */
export const airlinesByIata = code => AIRLINES.filter(a => a.iata === String(code || '').toUpperCase());
export const airlineByIcao = code => AIRLINES.find(a => a.icao === String(code || '').toUpperCase()) || null;

export function searchAirlines(q, limit = 12) {
  const s = fold(q).trim(); if (!s) return [];
  const u = s.toUpperCase(), hits = [];
  for (const a of AIRLINES) {
    const name = fold(a.name), cs = fold(a.callsign);
    const score = a.iata === u ? 100 : a.icao === u ? 90 : name.startsWith(s) ? 60 : name.includes(s) ? 30 : cs.startsWith(s) ? 20 : 0;
    if (score) hits.push([score, a]);
  }
  return hits.sort((x, y) => y[0] - x[0] || x[1].name.localeCompare(y[1].name)).slice(0, limit).map(h => h[1]);
}

/** Split a flight number ("BA283", "BA 0283", "BAW283", "4Z123") into its airline and number, or null. */
export function parseFlightNumber(input) {
  const s = String(input || '').toUpperCase().replace(/[\s-]/g, '');
  let m = /^([A-Z]{3})(\d{1,4})([A-Z]?)$/.exec(s);
  if (m && airlineByIcao(m[1])) { // an ICAO-style number such as BAW283
    const al = airlineByIcao(m[1]);
    return { iata: al.iata, icao: al.icao, digits: String(+m[2]), suffix: m[3], number: `${al.iata}${+m[2]}${m[3]}`, airlines: [al] };
  }
  m = /^([A-Z0-9]{2})(\d{1,4})([A-Z]?)$/.exec(s);
  if (!m || /^\d\d$/.test(m[1])) return null;
  const airlines = airlinesByIata(m[1]);
  return { iata: m[1], icao: airlines[0]?.icao || '', digits: String(+m[2]), suffix: m[3], number: `${m[1]}${+m[2]}${m[3]}`, airlines };
}

/** ATC callsigns drop leading zeros: BA0283 flies as BAW283. */
export const callsignFor = (icao, digits, suffix = '') => icao ? `${icao}${+digits}${suffix}` : '';

export const aircraftName = code => AIRCRAFT[String(code || '').toUpperCase()] || '';

/** Great-circle distance in km (haversine, mean Earth radius). */
export function distanceKm(a, b) {
  if (!a || !b || !isFinite(a.lat) || !isFinite(b.lat)) return null;
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/** The UTC instant (ms) of a local wall-clock time ("2026-12-03", "14:05") in an IANA zone. */
export function localToUtc(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number), [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  if (!tz) return guess;
  let fmt; try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); }
  catch { return guess; }
  const offset = t => { const p = Object.fromEntries(fmt.formatToParts(t).map(x => [x.type, +x.value])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t; };
  const first = guess - offset(guess);
  return guess - offset(first); // second pass settles times near a DST change
}
