// Download airports and airlines and write the compact tables the server imports (server/data/*.json).
//   Airports: mwgg/Airports (MIT), only those with an IATA code.
//   Airlines: OpenFlights airlines.dat (ODbL), active airlines with both an IATA and an ICAO code.
// Run with `npm run data` and commit the output; the Worker never downloads these at run time.
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'data');
const AIRPORTS = 'https://raw.githubusercontent.com/mwgg/Airports/master/airports.json';
const AIRLINES = 'https://raw.githubusercontent.com/jpatokal/openflights/master/data/airlines.dat';

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'FlightView/1.0 (build-data)' }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}
const round4 = n => Math.round(n * 1e4) / 1e4;
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

// Airports, keyed by IATA. A few IATA codes appear twice (old and new fields); keep the one that has a time zone.
const raw = JSON.parse(await get(AIRPORTS));
const byIata = new Map();
for (const a of Object.values(raw)) {
  const iata = clean(a.iata).toUpperCase();
  if (!/^[A-Z]{3}$/.test(iata) || !isFinite(a.lat) || !isFinite(a.lon)) continue;
  const row = { iata, icao: clean(a.icao).toUpperCase(), name: clean(a.name), city: clean(a.city), country: clean(a.country).toUpperCase(),
    lat: round4(+a.lat), lon: round4(+a.lon), tz: clean(a.tz) };
  const prev = byIata.get(iata);
  if (!prev || (!prev.tz && row.tz)) byIata.set(iata, row);
}
const airports = [...byIata.values()].sort((a, b) => a.iata.localeCompare(b.iata));

// airlines.dat is CSV with quoted fields and \N for null: id, name, alias, IATA, ICAO, callsign, country, active.
const parseLine = line => {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out.map(v => v === '\\N' ? '' : v);
};
const airlines = [];
for (const line of (await get(AIRLINES)).split('\n')) {
  if (!line.trim()) continue;
  const [, name, , iata, icao, callsign, , active] = parseLine(line);
  if (active !== 'Y' || !/^[A-Z0-9]{2}$/.test(iata) || !/^[A-Z]{3}$/.test(icao)) continue;
  airlines.push({ iata, icao, name: clean(name), callsign: clean(callsign) });
}
// OpenFlights stopped being updated around 2017; these fix or add airlines it lacks (they replace any row with the same IATA code).
const SUPPLEMENT = [
  { iata: '4Z', icao: 'LNK', name: 'Airlink', callsign: 'LINK' },
  { iata: 'FA', icao: 'SFR', name: 'Safair', callsign: 'SAFAIR' },
  { iata: 'AS', icao: 'ASA', name: 'Alaska Airlines', callsign: 'ALASKA' },
  { iata: 'MX', icao: 'MXY', name: 'Breeze Airways', callsign: 'MOXY' },
  { iata: 'XP', icao: 'VXP', name: 'Avelo Airlines', callsign: 'AVELO' }
];
for (const s of SUPPLEMENT) { for (let i = airlines.length - 1; i >= 0; i--) if (airlines[i].iata === s.iata) airlines.splice(i, 1); airlines.push(s); }
airlines.sort((a, b) => a.iata.localeCompare(b.iata) || a.icao.localeCompare(b.icao));

writeFileSync(join(OUT, 'airports.json'), JSON.stringify(airports));
writeFileSync(join(OUT, 'airlines.json'), JSON.stringify(airlines));
console.log(`Wrote ${airports.length} airports and ${airlines.length} airlines to ${OUT}`);
