// Read flights out of a booking confirmation: an airline or travel-agency email (text, or HTML turned into text), a
// pasted itinerary, IATA boarding-pass barcodes (BCBP) and Apple Wallet boarding passes (pass.json).
//
// parseBooking(text, {ref, sender}) -> {segments, pnr, passenger, airline}, with no network: heuristics only.
//   1. Atoms: flight numbers (an IATA designator from the airline table, "Delta 123", or "Flight #1234" with the email's
//      airline), dates (ISO, numeric, and month names in English, German, French, Spanish, Portuguese and Italian, with
//      or without a year), times (12 and 24 h, "13h30"), airport codes in strong contexts only ("(SFO)", "SFO → LHR",
//      "Depart: ATL", rows of a flight table; three-letter words such as THE or SEA are airports too), city names after
//      Depart/Arrive as a last resort, seats and cabins.
//   2. Each flight number takes the nearest date, the nearest unused airport pair and the times around it, with a small
//      preference for what follows it (most emails) over what precedes it (dates as headings).
// bookingDrafts(parsed, {lookup}) -> [Flight draft]: each segment looked up by number and date; the parsed route and
//   times win where the lookup disagrees or finds nothing.
// parsePass(passJson) -> the same shape as parseBooking, from the barcode (BCBP) and the pass's fields.
import AIRLINES from './data/airlines.json';
import { airportByIata, airlinesByIata, distanceKm, localToUtc, parseFlightNumber, searchAirports } from './data.js';
import { blankFlight, durationMin } from './lookup.js';
import { htmlToText } from './mime.js';
import { findBCBP, parseBCBP } from './bcbp.js';

const fold = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
/** Lower-case and drop accents without changing the length, so columns found in either version line up. */
const foldKeep = s => String(s || '').replace(/[^\u0000-\u007f]/g, c => c.normalize('NFD')[0] || c).toLowerCase();
const pad2 = n => String(n).padStart(2, '0');
const isoUtc = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/* ---------- words ---------- */

const MONTHS = (() => {
  const m = {}, add = (n, names) => names.split(' ').forEach(w => { m[w] = n; });
  add(1, 'january jan januar janvier janv enero ene janeiro gennaio'); add(2, 'february feb februar fevrier fevr fev febrero fevereiro febbraio');
  add(3, 'march mar marz maerz mars marzo marco'); add(4, 'april apr avril avr abril abr aprile');
  add(5, 'may mai mayo maio maggio'); add(6, 'june jun juni juin junio junho giugno');
  add(7, 'july jul juli juillet juil julio julho luglio'); add(8, 'august aug aout agosto ago');
  add(9, 'september sep sept septembre septiembre setiembre setembro settembre'); add(10, 'october oct oktober okt octobre octubre outubro ottobre out');
  add(11, 'november nov novembre noviembre novembro'); add(12, 'december dec dezember dez decembre diciembre dic dezembro dicembre');
  return m;
})();
const MONTH_ALT = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

// Three-letter words that are also airport codes; outside a strong context they are words.
const STOP = new Set(('THE AND FOR ALL ARE OUR NEW AIR BAG GET PER SEE VIA TOP USA HOT DAY WAY FLY SUN BUS CAR BOX OUT MRS MIS NOT YOU CAN MAN ' +
  'SEA HER HIS ITS ONE TWO SIX TEN WHO WHY HOW ANY BUT NOW OFF OLD OWN SAY SHE TOO USE BIG END FEW LET PUT RUN SET TRY YES ' +
  'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC MON TUE WED THU FRI SAT SUN ' +
  'ARR DEP PNR REF FLT CAB ECO ETK TKT USD EUR GBP CAD AUD CHF JPY TAX FEE PDF APP WEB URL COM NET ORG WWW FAQ MSG ' +
  'MRS DES LES UND DER DIE DAS VON NACH ZUR AUF MIT DEL LOS LAS POR UNA CON SUR AUX EST QUE PAS VOS NOS ' +
  'KID INF ADT CHD YTH SNR CHK BKG RES REQ OPS CXL TBA TBC NIL VAT GST HST QST PST').split(' '));

// Labels before a time or date on the same line. Short words ("de", "a", "to") are left out: they are too common.
const DEP_LABEL = /(?<![a-z])(depart(?:s|ure|ing)?|dep|leaves?|from|abflug|d[ée]part|salida|sale|partenza|partida|takeoff|take-off)(?![a-z])[^\n]{0,30}$/i;
const ARR_LABEL = /(?<![a-z])(arriv(?:e|es|al|ing|[ée]e)?|arr|lands?|landing|ankunft|llegada|llega|arrivo|chegada)(?![a-z])[^\n]{0,30}$/i;
// Dates that are not travel dates: when the booking was made or issued, birthdays, and the headers of a forwarded email.
const NOT_TRAVEL_LINE = /^\s*(booked(?: on)?|booking date|issued(?: on)?|issue date|date of issue|purchased(?: on)?|purchase date|order date|reservation made|ausgestellt(?: am)?|buchungsdatum|[ée]mis le|date d'[ée]mission|fecha de (?:emisi[oó]n|compra|reserva)|date of birth|geburtsdatum|expires|valid until|g[üu]ltig bis)\b/i;
const MAIL_HEADER = /^\s*(date|sent|gesendet|datum|envoy[ée]|fecha|enviado|data|from|de|von|to|para|an|à|cc|subject|asunto|betreff|objet|oggetto|assunto)\s*:/i;
const roleOf = before => { const d = DEP_LABEL.exec(before), a = ARR_LABEL.exec(before); return d && a ? (d.index > a.index ? 'dep' : 'arr') : d ? 'dep' : a ? 'arr' : ''; };
const MAIL_SUBJECT = /^\s*(subject|asunto|betreff|objet|oggetto|assunto|from|von)\s*:/i;
const NOT_A_FLIGHT_BEFORE = /(airbus|boeing|embraer|bombardier|aircraft|equipment|plane|flugzeug|avion|avi[oó]n|aeronave|type|gate|gates|porte|puerta|terminal|seat|seats|sitz|platz|row|reihe|rang[ée]e|fila|room|suite|apt|unit|zone|group|gruppe|groupe|grupo|boarding group|ticket|order|invoice|po box|phone|tel|fax|step|page|item|version|v)\s*[:#.]?\s*$/i;
const OPERATED = /(operated by|durchgef[üu]hrt von|opéré par|opere par|operado por|operato da)\s*[^\n]{0,40}$/i;
const FLIGHT_WORD = /(flight|flug|vol|vuelo|volo|voo|flt|flight number|flugnummer|num[ée]ro de vol|n[úu]mero de vuelo)\s*(?:no\.?|nr\.?|n[º°o]\.?|#|number)?\s*:?\s*$/i;

/* ---------- airlines by name ---------- */

let ALIASES = null; // folded name -> IATA code
function aliases() {
  if (ALIASES) return ALIASES;
  const seen = new Map(), put = (k, code) => { k = fold(k).replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); if (k.length < 3) return; const s = seen.get(k) || new Set(); s.add(code); seen.set(k, s); };
  const generic = new Set(['air', 'airlines', 'airways', 'jet', 'sky', 'star', 'sun', 'express', 'connection', 'regional', 'cargo', 'international', 'national', 'royal', 'global', 'charter', 'aviation', 'trans', 'air lines', 'the']);
  for (const a of AIRLINES) {
    if (!a.iata || /cargo|freight/i.test(a.name)) continue;
    put(a.name, a.iata);
    const short = a.name.replace(/\s+(international\s+)?(air\s*lines|airlines|airways|air|aviation|royal dutch airlines|portugal|system)$/i, '');
    if (short !== a.name && !generic.has(fold(short))) put(short, a.iata);
  }
  const extra = { swiss: 'LX', klm: 'KL', sas: 'SK', tap: 'TP', 'tap air portugal': 'TP', ana: 'NH', 'all nippon': 'NH', aeromexico: 'AM', 'air new zealand': 'NZ',
    'virgin atlantic': 'VS', 'aer lingus': 'EI', easyjet: 'U2', ryanair: 'FR', norwegian: 'DY', jetblue: 'B6', southwest: 'WN', hawaiian: 'HA', alaska: 'AS',
    icelandair: 'FI', condor: 'DE', eurowings: 'EW', vueling: 'VY', 'air france': 'AF', 'british airways': 'BA', lufthansa: 'LH', iberia: 'IB', delta: 'DL',
    united: 'UA', american: 'AA', emirates: 'EK', qatar: 'QR', etihad: 'EY', turkish: 'TK', qantas: 'QF', 'air canada': 'AC', westjet: 'WS', 'singapore airlines': 'SQ',
    'cathay pacific': 'CX', finnair: 'AY', austrian: 'OS', brussels: 'SN', 'ita airways': 'AZ', spirit: 'NK', frontier: 'F9', 'sun country': 'SY', avianca: 'AV', latam: 'LA' };
  ALIASES = new Map();
  // From the table only names of two words or more: one-word names there include "Hello", "Western", "First" and "US".
  for (const [k, s] of seen) if (s.size === 1 && k.includes(' ') && k.length >= 6) ALIASES.set(k, [...s][0]);
  for (const k of ['aegean', 'alitalia', 'allegiant', 'airasia', 'asiana', 'azul', 'copa', 'egyptair', 'jetstar', 'luxair', 'scoot', 'tarom', 'tunisair', 'volaris', 'wizz', 'airtran', 'volotea', 'pegasus'])
    { const code = seen.get(k); if (code?.size === 1) ALIASES.set(k, [...code][0]); }
  for (const [k, v] of Object.entries(extra)) ALIASES.set(k, v);
  return ALIASES;
}
const airlineInfo = iata => { const a = airlinesByIata(iata)[0]; return a ? { iata: a.iata, icao: a.icao, name: a.name } : null; };

/** The airline a whole email is from: the sender's name or domain, else the airline named most often. */
function docAirline(text, sender) {
  const al = aliases();
  if (sender) {
    const name = fold(sender.name || '').replace(/[^a-z0-9 ]+/g, ' ').trim(), dom = (sender.email || '').split('@')[1] || '';
    for (const words = name.split(/\s+/); words.length; words.pop()) { const hit = al.get(words.join(' ')); if (hit) return hit; }
    const label = { 'aa.com': 'AA', 'united.com': 'UA', 'delta.com': 'DL', 'southwest.com': 'WN', 'luv.southwest.com': 'WN', 'britishairways.com': 'BA', 'ba.com': 'BA',
      'lufthansa.com': 'LH', 'jetblue.com': 'B6', 'alaskaair.com': 'AS', 'airfrance.fr': 'AF', 'airfrance.com': 'AF', 'iberia.com': 'IB', 'klm.com': 'KL', 'aircanada.ca': 'AC',
      'virginatlantic.com': 'VS', 'emirates.com': 'EK', 'qatarairways.com': 'QR', 'qantas.com': 'QF', 'aerlingus.com': 'EI', 'easyjet.com': 'U2', 'ryanair.com': 'FR' };
    for (const [d, c] of Object.entries(label)) if (dom === d || dom.endsWith('.' + d)) return c;
  }
  const counts = new Map(), f = ' ' + fold(text).replace(/[^a-z0-9]+/g, ' ') + ' ';
  for (const k of ['united airlines', 'american airlines', 'delta air lines', 'southwest airlines', 'southwest', 'british airways', 'lufthansa', 'air france', 'iberia', 'jetblue', 'alaska airlines', 'klm', 'air canada', 'emirates', 'qatar airways', 'qantas', 'virgin atlantic', 'aer lingus', 'easyjet', 'ryanair', 'turkish airlines', 'swiss'])
    { const n = f.split(` ${k} `).length - 1; if (n) counts.set(al.get(k), (counts.get(al.get(k)) || 0) + n); }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

/* ---------- dates and times ---------- */

function inferYear(mo, d, ref) {
  const r = new Date(ref), y = r.getUTCFullYear();
  const t = Date.UTC(y, mo - 1, d);
  return t < r.getTime() - 60 * 864e5 ? y + 1 : y;
}
function mkDate(y, mo, d, ref) {
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return '';
  if (y == null) y = inferYear(mo, d, ref); else if (y < 100) y += 2000;
  if (y < 2000 || y > 2100) return '';
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCMonth() === mo - 1 ? t.toISOString().slice(0, 10) : '';
}

/** Dates in one line: [{col, date, hasYear}]. `order` is 'mdy' or 'dmy' for numeric dates. */
function datesIn(line, ref, order) {
  const s = foldKeep(line), out = [], taken = [];
  const push = (col, len, date, hasYear) => { if (!date || taken.some(([a, b]) => col < b && col + len > a)) return; taken.push([col, col + len]); out.push({ col, date, hasYear }); };
  for (const m of s.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)) push(m.index, m[0].length, mkDate(+m[1], +m[2], +m[3], ref), true);
  for (const m of s.matchAll(/(?<![\d.\/:])(\d{1,2})([.\/-])(\d{1,2})\2(\d{4}|\d{2})(?![\d:]|[.\/]\d)/g)) {
    let a = +m[1], b = +m[3];
    const [d, mo] = a > 12 ? [a, b] : b > 12 ? [b, a] : order === 'mdy' && m[2] === '/' ? [b, a] : [a, b];
    push(m.index, m[0].length, mkDate(+m[4], mo, d, ref), true);
  }
  const dm = new RegExp(`(?<![\\d:])(\\d{1,2})(?:st|nd|rd|th|er|\\.|º)?(?:\\s*de)?[\\s-]*(${MONTH_ALT})(?![a-z])\\.?(?:\\s*de)?(?:[\\s,-]*(\\d{4}|\\d{2}(?![\\d:h])))?`, 'g');
  for (const m of s.matchAll(dm)) push(m.index, m[0].length, mkDate(m[3] ? +m[3] : null, MONTHS[m[2]], +m[1], ref), !!m[3]);
  const md = new RegExp(`(?<![a-z])(${MONTH_ALT})(?![a-z])\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])(?:,?\\s+(\\d{4}))?`, 'g');
  for (const m of s.matchAll(md)) push(m.index, m[0].length, mkDate(m[3] ? +m[3] : null, MONTHS[m[1]], +m[2], ref), !!m[3]);
  return out.sort((a, b) => a.col - b.col);
}

const DURATION_BEFORE = /(duration|dur[ée]e|dauer|duraci[oó]n|durata|travel time|flight time|flugzeit|reisezeit|temps de vol|tiempo de vuelo|layover|stopover|connection|umsteigezeit|escale|escala|total)\s*:?\s*$/i;
/** Times in one line: [{col, hm}]. */
function timesIn(line) {
  const out = [];
  const re = /(?<![\d:.,$€£])(\d{1,2})(?:(:)(\d{2})|(h)(\d{2})|(\.)(\d{2})(?=\s*(?:uhr|h\b|[ap]\.?m)))(?:\s*(a\.?m\.?|p\.?m\.?)|(a|p)(?![a-z]))?(?![\d:]|\.\d)|(?<![\d:.,$€£])(\d{1,2})\s*(a\.m\.|p\.m\.|am|pm)(?![a-z])/gi;
  for (const m of line.matchAll(re)) {
    let h, mi, ap;
    if (m[10]) { h = +m[10]; mi = 0; ap = m[11]; } else { h = +m[1]; mi = +(m[3] ?? m[5] ?? m[7]); ap = m[8] || m[9]; }
    if (DURATION_BEFORE.test(line.slice(Math.max(0, m.index - 24), m.index))) continue;
    if (/^\s*(?:h|hr|hrs|hours|std|min)\b/i.test(line.slice(m.index + m[0].length))) continue; // "2:05 hrs"
    if (ap) { const p = /^p/i.test(ap); if (h < 1 || h > 12) continue; h = (h % 12) + (p ? 12 : 0); }
    if (h > 23 || mi > 59) continue;
    out.push({ col: m.index, hm: `${pad2(h)}:${pad2(mi)}` });
  }
  return out;
}

/* ---------- airports ---------- */

/** Airport codes in one line, in strong contexts: [{col, code, role}] (role 'dep' | 'arr' | ''). */
function airportsIn(line, rowLike, skip = []) {
  const out = [], seen = new Set();
  const add = (col, code, role = '') => { if (!airportByIata(code) || seen.has(col) || skip.some(([a, b]) => col >= a && col < b)) return; seen.add(col); out.push({ col, code, role }); };
  for (const m of line.matchAll(/\(([A-Z]{3})\)/g)) add(m.index + 1, m[1]);
  for (const m of line.matchAll(/(?<![A-Za-z])([A-Z]{3})\s*(?:→|->|=>|–|—|-|>|►|▶|✈|\/|to|nach|à|a|al|vers)\s*([A-Z]{3})(?![A-Za-z])/g)) {
    if (STOP.has(m[1]) && STOP.has(m[2])) continue;
    add(m.index, m[1], 'dep'); add(m.index + m[0].length - 3, m[2], 'arr');
  }
  for (const m of line.matchAll(/\b(from|to|depart(?:s|ure|ing)?|arriv(?:e|es|al|ing)|origin|destination|von|nach|ab|an|de|vers|desde|hacia|origen|destino|d[ée]part|arriv[ée]e|salida|llegada|partenza|arrivo)\b\s*:?\s+([A-Za-z]{3})(?![A-Za-z])/gi)) {
    const code = m[2]; if (code !== code.toUpperCase()) continue;
    const arr = /^(to|arriv|destination|nach|an|vers|hacia|destino|llegada)/i.test(m[1]);
    add(m.index + m[0].length - 3, code, arr ? 'arr' : 'dep');
  }
  for (const m of line.matchAll(/(?<![A-Za-z0-9])([A-Z]{3})(?![A-Za-z0-9])/g)) {
    const ap = airportByIata(m[1]); if (!ap) continue;
    // "New York JFK", "LHR London": a code next to its own city or airport name is a code wherever it is.
    const ctx = ' ' + fold(line.slice(Math.max(0, m.index - 32), m.index) + ' ' + line.slice(m.index + 3, m.index + 36)).replace(/[^a-z]+/g, ' ') + ' ';
    const city = fold(ap.city).replace(/[^a-z]+/g, ' ').trim(), name = fold(ap.name).replace(/[^a-z]+/g, ' ').trim().split(' ')[0];
    if ((city.length > 2 && ctx.includes(' ' + city + ' ')) || (name.length > 3 && ctx.includes(' ' + name + ' ')) || (rowLike && !STOP.has(m[1]))) add(m.index, m[1]);
  }
  return out.sort((a, b) => a.col - b.col);
}

/** A city name to its main airport ("ATLANTA" -> ATL, "PARIS-DE GAULLE" -> CDG). */
function cityAirport(name) {
  const words = fold(name).replace(/[^a-z ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  for (let k = Math.min(words.length, 4); k >= 1; k--) {
    const q = words.slice(0, k).join(' '); if (q.length < 3) continue;
    const r = searchAirports(q, 8); if (!r.length) continue;
    const rest = words.slice(k).filter(w => w.length > 2);
    const pick = r.find(a => rest.some(w => fold(a.name).includes(w))) || r[0];
    if (fold(pick.city).startsWith(words[0]) || fold(pick.name).includes(words[0])) return pick.iata;
  }
  return '';
}

/* ---------- seats, cabins, people, confirmation ---------- */

const SEAT_RE = /\b(?:seats?|sitz(?:platz)?|si[eè]ges?|asientos?|posto|lugar|place)\s*(?:no\.?|number|nr\.?|#|assignment|assigned)?\s*[:\-]?\s*(\d{1,2}[A-K])\b/gi;
function cabinOf(s) {
  const t = fold(s);
  if (/\b(first class|flagship first|la premiere|first suite|primera clase|cabin:? first|class:? first|first)\b(?! name| of| officer| bag| checked| time| day| flight| segment| and| step| last)/.test(t) && /\b(first class|flagship first|la premiere|first suite|primera clase|cabin:? first|class:? first|(?:cabin|class|klasse|clase|classe)\s*[:\-]?\s*first)\b/.test(t)) return 'first';
  if (/\b(business(?: class| saver| classic| flex| plus)?|club world|polaris|delta one|flagship business|upper class|club class|clase business|classe affaires|affaires|geschaftsklasse|businessklasse|mint)\b/.test(t) && !/business days?|business hours|business travel|business select/.test(t.match(/business\s+\w+/)?.[0] || '')) return 'business';
  if (/\b(premium economy|premium select|world traveller plus|economy plus|comfort\+|delta comfort|premium plus|premium eco|premium economy class|economy premium)\b/.test(t)) return 'premium';
  if (/\b(economy|coach|main cabin|basic economy|economy class|turista|economica|wanna get away|business select|anytime|eco light|economy light|economy classic|light|classic)\b/.test(t)) return 'economy';
  return '';
}
const CABIN_LABEL = /\b(?:cabin|class|travel class|fare class|klasse|reiseklasse|clase|classe|tarif|fare)\s*[:\-]?\s*([^\n]{2,40})/i;

const NAME_STOP = /^(information|details|detail|name|names|list|count|type|summary|receipt|itinerary|of|and|services?|record|info)$/i;
const cap = w => w.toLowerCase().replace(/(^|[\s'’-])\p{L}/gu, c => c.toUpperCase());
const PAX_LABEL = /\b(?:passengers?|travell?ers?|passagiers?|passagierin|reisende[rn]?|passager(?:s)?|pasajeros?|passageiros?|passeggeri|guests?|name of passenger|passenger name|traveller details|traveler details|passenger details|passenger information)\b(?:\s*\(s\))?(?:\s*(?:name|names|details|information))?\s*[:\-]?\s*/iu;
const PAX_NAME = /^(?:\d+[.)]\s*)?(?:(?:mr|mrs|ms|miss|dr|herr|frau|m\.|mme|sr\.?|sra\.?)\s+)?([A-Z][A-Za-zÀ-ɏ'’-]+(?:\s*\/\s*[A-Z][A-Za-zÀ-ɏ'’-]+|\s+[A-Z][A-Za-zÀ-ɏ'’-]+){1,3})/iu;
function passengerOf(lines) {
  for (let i = 0; i < lines.length; i++) {
    const lab = PAX_LABEL.exec(lines[i]); if (!lab) continue;
    const rest = lines[i].slice(lab.index + lab[0].length).trim();
    // The name follows the label, or sits on the next line when the label is a heading.
    const m = PAX_NAME.exec(rest) || (!rest && PAX_NAME.exec((lines[i + 1] || '').trim()));
    if (!m) continue;
    let n = m[1].trim().replace(/\s+(MR|MRS|MS|MISS|DR)$/i, '');
    if (n.includes('/')) { const [last, first] = n.split(/\s*\/\s*/); n = `${first.replace(/\s*(MR|MRS|MS|MISS|DR)$/i, '')} ${last}`; }
    const words = n.split(/\s+/).filter(w => !NAME_STOP.test(w));
    if (words.length < 2) continue;
    if (/^(seat|flight|date|from|to|ticket|confirmation|record|booking|frequent)$/i.test(words[0])) continue;
    return cap(words.slice(0, 4).join(' '));
  }
  return '';
}
const PNR_LABELS = [
  /airline (?:confirmation|booking reference|reference|record locator)(?: code| number| #)?/i,
  /(?:confirmation|confirmación|confirmação)\s*(?:code|number|no\.?|#|n[úu]mero|c[óo]digo)?/i, /record locator/i, /booking (?:reference|code|ref\.?)/i,
  /reservation (?:code|number|#)/i, /\bpnr\b/i, /buchungs(?:code|nummer|referenz)/i, /c[óo]digo de reserva|localizador/i,
  /r[ée]f[ée]rence (?:de (?:r[ée]servation|dossier)|du dossier|de la r[ée]servation)|code de r[ée]servation|num[ée]ro de r[ée]servation/i,
  /codice (?:di )?prenotazione/i, /\bbooking\b|\breference\b|\breservation\b/i];
const PNR_STOP = /^(NUMBER|STATUS|TICKET|DETAIL|DETAILS|CODE|BOOKING|AIRLINE|FLIGHT|NUMMER|PLEASE|TRAVEL|RECORD|LOCATOR|ISSUED|RESERV|CONFIRM|ECONOMY|ONLINE|CHANGE|MANAGE|RECEIPT|ITINERARY|SUMMARY|BOARDING|CHECKIN|CHECK|RETURN|DEPART|ARRIVE)$/;
function pnrOf(text) {
  for (const label of PNR_LABELS) {
    const re = new RegExp(`(?:${label.source})` + `\\s*(?:\\(pnr\\))?\\s*(?:is|ist|est|es)?\\s*[:#\\-]?\\s*(?:[A-Z0-9]{2}\\s*:\\s*)?([A-Z0-9]{5,8})(?![A-Za-z0-9])`, 'gi');
    for (const m of text.matchAll(re)) {
      const c = m[1]; if (c !== c.toUpperCase() || !/[A-Z]/.test(c) || PNR_STOP.test(c) || /^\d+$/.test(c)) continue;
      if (c.length === 6 || (c.length >= 5 && c.length <= 8 && /\d/.test(c))) return c;
    }
  }
  return '';
}

/* ---------- flight numbers ---------- */

function flightHits(lines, airlineHint) {
  const hits = [], al = aliases();
  lines.forEach((line, li) => {
    const taken = [];
    const add = (col, len, number, kind, before) => {
      if (taken.some(([a, b]) => col < b && col + len > a)) return;
      if (NOT_A_FLIGHT_BEFORE.test(before) || OPERATED.test(before)) return;
      if (/\d[:.h]\d{2}\s*(?:[ap]\.?m\.?)?\s*$/i.test(before) && kind === 'code' && /^(AM|PM|A\.|P\.)/.test(number)) return;
      const p = parseFlightNumber(number); if (!p || !p.airlines.length) return;
      taken.push([col, col + len]);
      hits.push({ line: li, col, len, number: p.number, iata: p.iata, kind, flightWord: FLIGHT_WORD.test(before) });
    };
    for (const m of line.matchAll(/(?<![A-Za-z0-9])([A-Z][A-Z0-9]|[0-9][A-Z])\s?-?(\d{1,4})(?![A-Za-z0-9]|[:.,]\d)/g)) {
      const before = line.slice(Math.max(0, m.index - 40), m.index);
      if (/^(AM|PM)$/.test(m[1]) && /\d\s*$/.test(before)) continue;
      if (/^A3$/.test(m[1]) && /^(1[89]|2[01]|3[0-9]|50|80)\d?$/.test(m[2]) && !FLIGHT_WORD.test(before)) continue; // Airbus A320, A380
      add(m.index, m[0].length, m[1] + m[2], 'code', before);
    }
    const f = foldKeep(line);
    for (const m of f.matchAll(/(?<![a-z0-9])([a-z][a-z.&'-]*(?:\s+[a-z][a-z.&'-]*){0,3})\s+(?:(?:flight|flug|vol|vuelo|volo|voo)\s+)?(?:no\.?\s*|nr\.?\s*|#\s*)?(\d{1,4})(?![a-z0-9]|[:.,]\d)/g)) {
      const words = m[1].split(/\s+/);
      for (let k = Math.min(4, words.length); k >= 1; k--) {
        const name = words.slice(words.length - k).join(' ').replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim(), code = al.get(name);
        if (!code) continue;
        const start = m.index + m[0].lastIndexOf(words[words.length - k], m[0].length - m[2].length);
        if (!/[A-Z]/.test(line[start])) break; // airline names are capitalised

        add(start, m.index + m[0].length - start, code + m[2], 'name', line.slice(Math.max(0, start - 40), start));
        break;
      }
    }
    if (airlineHint) for (const m of line.matchAll(/\b(?:flight|flug|vol|vuelo|volo|voo|flt)\s*(?:no\.?|nr\.?|n[º°o]\.?|number|#)?\s*:?\s*#?\s*(\d{1,4})(?![\d:]|\s+(?:of|von|de|sur|sobre)\s+\d)/gi)) add(m.index, m[0].length, airlineHint + m[1], 'word', '');
  });
  return hits;
}

/* ---------- the parser ---------- */

/**
 * Flight segments in a confirmation's text.
 * opts.ref: when the email was sent (ms or a date string), for dates without a year; opts.sender: {name, email} of the
 * airline or agency that sent it (forwarded mail), which names flights written as "Flight #1234".
 */
export function parseBooking(input, opts = {}) {
  let text = String(input || '');
  if (/<(html|body|table|div|p|br|td)\b/i.test(text)) text = htmlToText(text);
  text = text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/ /g, ' ').replace(/^[ \t]*(>[ \t]?)+/gm, '').slice(0, 200000);
  const ref = isFinite(Date.parse(opts.ref)) ? Date.parse(opts.ref) : isFinite(opts.ref) ? +opts.ref : Date.now();
  const lines = text.split('\n').map(l => l.replace(/[ ]{3,}/g, '   ').trimEnd());
  const airline = docAirline(text, opts.sender);
  const pnr = pnrOf(text), passenger = passengerOf(lines);

  // Boarding-pass barcodes are exact: take them as they are.
  const bcbp = findBCBP(text).map(s => parseBCBP(s, ref)).filter(Boolean);
  const fromBcbp = bcbp.flatMap(b => b.legs.map(l => ({ number: l.number, date: l.date, from: l.from, to: l.to, seat: l.seat, cabin: l.cabin, pnr: l.pnr, dep: '', arr: '', plus: 0 })));

  const order = /\b\d{1,2}:\d{2}\s*[ap]\.?m\b/i.test(text) || /,\s*[A-Z]{2}\s+\d{5}\b/.test(text) ? 'mdy' : 'dmy';
  const hits = flightHits(lines, airline);
  const atoms = { dates: [], aps: [], times: [] };
  const hitLines = new Set(hits.map(h => h.line)), hitLineList = [...hitLines].sort((a, b) => a - b);
  lines.forEach((line, li) => {
    const header = NOT_TRAVEL_LINE.test(line) || (MAIL_HEADER.test(line) && lines.slice(Math.max(0, li - 3), li + 4).some(l => MAIL_SUBJECT.test(l)));
    const ts = timesIn(line);
    // A date on a line of its own just above a flight is a heading: it belongs to the flights below it only.
    const nextHit = hitLineList.find(l => l > li), heading = !hitLines.has(li) && !ts.length && nextHit != null && nextHit - li <= 3;
    for (const d of datesIn(line, ref, order)) if (!header) {
      const before = line.slice(0, d.col);
      atoms.dates.push({ ...d, line: li, role: roleOf(before), heading });
    }
    const rowLike = hitLines.has(li) || ts.length >= 2;
    for (const a of airportsIn(line, rowLike, hits.filter(h => h.line === li).map(h => [h.col, h.col + h.len]))) atoms.aps.push({ ...a, line: li });
    for (const t of ts) {
      const before = line.slice(0, t.col);
      if (/(boarding|board|check-in|checkin|einsteigen|boarding time|embarquement|embarque|embarco|gate closes?|doors close)\s*(time|zeit|heure)?\s*:?\s*(at\s*)?[^\n]{0,8}$/i.test(before)) continue;
      atoms.times.push({ ...t, line: li, role: roleOf(before) });
    }
    // City names after Depart/Arrive when no code is given ("DEPART ATLANTA 8:35PM ARRIVE PARIS-DE GAULLE 11:05AM").
    if (!airportsIn(line, false).length) {
      for (const m of line.matchAll(/\b(depart(?:s|ure)?|leave|from|abflug|d[ée]part|salida|arriv(?:e|es|al)|ankunft|arriv[ée]e|llegada)\b\s*:?\s+([A-Za-zÀ-ɏ][A-Za-zÀ-ɏ .'\/-]{2,40}?)(?=\s{2,}|\s+\d|\s+at\b|\s*[,(]|$)/gi)) {
        const code = cityAirport(m[2]); if (!code) continue;
        atoms.aps.push({ col: m.index + m[0].length - m[2].length, code, role: /^(arr|ank|llegada)/i.test(m[1]) ? 'arr' : 'dep', line: li, city: true });
      }
    }
  });

  // Score each flight-number hit and drop the ones that are probably not flights.
  const near = (list, h, span) => list.filter(a => Math.abs(a.line - h.line) <= span);
  const good = hits.filter(h => {
    let s = h.flightWord || h.kind === 'word' ? 2 : 0;
    if (near(atoms.aps, h, 3).length >= 2) s += 2;
    if (near(atoms.dates, h, 6).length) s += 1;
    if (near(atoms.times, h, 4).length) s += 1;
    if (h.kind === 'name' || h.iata === airline) s += 1;
    return s >= 3;
  });
  // Codeshares: a second number on the same line with nothing of its own in between is the same flight.
  // A number mentioned again (a summary, a seat list) keeps only its richest mention: the one with most around it.
  const rich = h => [...atoms.aps, ...atoms.dates, ...atoms.times].filter(a => a.line >= h.line && a.line <= h.line + 2).length + (h.flightWord ? .5 : 0);
  const best = new Map();
  for (const h of good) { const b = best.get(h.number); if (!b || rich(h) > rich(b)) best.set(h.number, h); }
  const segHits = [];
  for (const h of good.filter(h => best.get(h.number) === h).sort((a, b) => a.line - b.line || a.col - b.col)) {
    const prev = segHits[segHits.length - 1];
    if (prev && prev.line === h.line) {
      const between = [...atoms.aps, ...atoms.dates].filter(a => a.line === h.line && a.col > prev.col && a.col < h.col);
      if (between.length < 2) continue;
    }
    segHits.push(h);
  }

  // Airport pairs: two codes on a line (or labelled from/to on consecutive lines) make one route.
  const routes = [];
  const byLine = new Map(); for (const a of atoms.aps) { if (!byLine.has(a.line)) byLine.set(a.line, []); byLine.get(a.line).push(a); }
  let single = null;
  for (const li of [...byLine.keys()].sort((a, b) => a - b)) {
    const list = byLine.get(li).filter((a, i, all) => !all.slice(0, i).some(b => b.code === a.code));
    if (list.length >= 2) {
      // On a row of several flights, pair codes left to right.
      const dep = list.find(a => a.role === 'dep') || list[0], arr = list.find(a => a.role === 'arr' && a !== dep) || list.find(a => a !== dep);
      if (list.length >= 4) for (let i = 0; i + 1 < list.length; i += 2) routes.push({ from: list[i], to: list[i + 1], line: li, col: list[i].col });
      else routes.push({ from: dep, to: arr, line: li, col: dep.col });
      single = null;
    } else if (single && li - single.line <= 3 && list[0].code !== single.code && list[0].role !== 'dep') {
      routes.push({ from: single, to: list[0], line: single.line, col: single.col, end: li }); single = null;
    } else single = list[0];
  }

  const used = new Set();
  const dist = (h, a) => { const dl = a.line - h.line; return Math.abs(dl) + (dl === 0 ? (a.col < h.col ? .3 : 0) : dl < 0 ? .6 : 0); };
  const segments = segHits.map((h, i) => {
    const next = segHits[i + 1], prev = segHits[i - 1];
    const inReach = a => a.line >= (prev ? prev.line : h.line - 6) && a.line <= (next ? next.line + (next.line === h.line ? 0 : -0) : h.line + 14) &&
      (!next || a.line < next.line || (a.line === next.line && a.col < next.col)) && (!prev || a.line > prev.line || a.col > prev.col);
    const nearest = (list, filter = () => true) => list.filter(a => filter(a)).sort((x, y) => dist(h, x) - dist(h, y))[0] || null;
    const route = nearest(routes, r => !used.has(r) && inReach(r) && (r.line - h.line) >= -4);
    if (route) used.add(route);
    const usable = d => !d.heading || d.line < h.line;
    const depDate = nearest(atoms.dates, d => usable(d) && d.role !== 'arr' && (inReach(d) || d.line < h.line) && h.line - d.line <= 12) || nearest(atoms.dates, d => usable(d) && inReach(d));
    if (!depDate) return null;
    // Times live between the flight's first line and the next flight.
    const lo = Math.max(prev && prev.line < h.line ? prev.line + 1 : 0, Math.min(h.line, depDate.line < h.line && h.line - depDate.line <= 3 ? depDate.line : h.line, route ? route.line : h.line));
    const hi = next ? (next.line === h.line ? h.line : next.line - 1) : Math.max(h.line, route ? route.end ?? route.line : h.line, depDate.line) + 6;
    const inSpan = a => a.line >= lo && a.line <= hi && (!next || next.line !== a.line || a.col < next.col) && (a.line !== h.line || !prev || prev.line !== h.line || a.col > h.col);
    const ts = atoms.times.filter(inSpan);
    const depT = ts.find(t => t.role === 'dep') || ts.find(t => t.role !== 'arr') || null;
    const arrT = ts.find(t => t.role === 'arr' && t !== depT) || ts.find(t => t !== depT && (!depT || t.line > depT.line || t.col > depT.col)) || null;
    const arrDate = atoms.dates.find(d => inSpan(d) && d.role === 'arr') || atoms.dates.filter(inSpan).find(d => d !== depDate && d.date > depDate.date && (!arrT || d.line === arrT.line || d.line === arrT.line - 1));
    const spanText = lines.slice(lo, hi + 1).join('\n');
    let plus = arrDate && arrDate.date > depDate.date ? Math.round((Date.parse(arrDate.date) - Date.parse(depDate.date)) / 864e5) : 0;
    const pm = /\(\s*\+\s*([12])\s*(?:day|days|tag|tage|jour|jours|d[ií]as?)?\s*\)|\+\s*([12])\s*(?:day|days|tag|tage|jour|jours|d[ií]as?)\b|(?<=\d\s?(?:[ap]m)?)\+([12])\b/i.exec(spanText);
    if (!plus && pm) plus = +(pm[1] || pm[2] || pm[3]);
    const seat = [...spanText.matchAll(SEAT_RE)][0]?.[1]?.toUpperCase() || '';
    const cl = CABIN_LABEL.exec(spanText);
    return {
      dateAtom: depDate, number: h.number, date: depDate.date, from: route ? route.from.code : '', to: route ? route.to.code : '',
      dep: depT?.hm || '', arr: arrT?.hm || '', plus, seat, cabin: (cl && cabinOf(cl[1])) || cabinOf(spanText.replace(/business days?/gi, '')), pnr: ''
    };
  }).filter(Boolean);

  // Connections: a flight that shares its date heading with the one before leaves after that one lands.
  segments.forEach((s, i) => {
    const p = segments[i - 1];
    if (!p || p.dateAtom !== s.dateAtom) return;
    const pArr = new Date(Date.parse(p.date + 'T00:00:00Z') + (p.plus || 0) * 864e5).toISOString().slice(0, 10);
    let d = pArr > s.date ? pArr : s.date;
    if (d === pArr && p.arr && s.dep && s.dep < p.arr) d = new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
    s.date = d;
  });
  // Seats named with their flight ("LH 400 seat 21C"), or listed apart ("Seats: 34K / 41C"), one per flight in order.
  for (const s of segments) {
    const p = parseFlightNumber(s.number); if (!p) continue;
    const m = new RegExp(`\\b${p.iata}\\s?0*${p.digits}\\b[^\\n]{0,24}?\\b(?:seat|sitz(?:platz)?|si[eè]ge|asiento)\\s*:?\\s*(\\d{1,2}[A-K])\\b`, 'i').exec(text);
    if (m) s.seat = m[1].toUpperCase();
  }
  const list = /\bseats?\s*:?\s*((?:\d{1,2}[A-K](?:\s*[,/|]\s*|\s+))+\d{1,2}[A-K])\b/i.exec(text)?.[1].split(/[\s,/|]+/) || [];
  if (list.length === segments.length && segments.length > 1) segments.forEach((s, i) => { s.seat = list[i].toUpperCase(); });
  else if (segments.some(s => !s.seat)) {
    const all = [...text.matchAll(SEAT_RE)].map(m => m[1].toUpperCase());
    segments.forEach((s, i) => { if (!s.seat) s.seat = list[i] || (all.length === 1 && segments.length === 1 ? all[0] : ''); });
  }
  const docCabin = (() => { const cl = CABIN_LABEL.exec(text); return (cl && cabinOf(cl[1])) || ''; })();
  for (const s of segments) if (!s.cabin) s.cabin = docCabin;

  const out = [], seen = new Set();
  for (const { dateAtom, ...s } of [...fromBcbp, ...segments]) {
    const k = `${s.number}|${s.date}`; if (seen.has(k)) continue; seen.add(k); out.push(s);
  }
  return { segments: out, pnr: pnr || bcbp[0]?.pnr || '', passenger: passenger || bcbp[0]?.name || '', airline };
}

/* ---------- Apple Wallet boarding passes ---------- */

/** Flights from an Apple Wallet pass.json: the barcode (BCBP) first, then the pass's fields and semantic tags. */
export function parsePass(pass, opts = {}) {
  if (!pass || typeof pass !== 'object') return { segments: [], pnr: '', passenger: '', airline: '' };
  const bp = pass.boardingPass || {}, sem = pass.semantics || {};
  const fields = ['headerFields', 'primaryFields', 'secondaryFields', 'auxiliaryFields', 'backFields'].flatMap(k => Array.isArray(bp[k]) ? bp[k] : []);
  const field = re => { const f = fields.find(x => re.test(String(x.key || '')) || re.test(String(x.label || ''))); return f ? String(f.value ?? f.attributedValue ?? '').trim() : ''; };
  const ref = Date.parse(pass.relevantDate || sem.originalDepartureDate || sem.currentDepartureDate || '') || opts.ref || Date.now();
  const barcodes = [pass.barcode, ...(Array.isArray(pass.barcodes) ? pass.barcodes : [])].filter(Boolean).map(b => String(b.message || ''));
  const bcbp = barcodes.map(m => parseBCBP(m, ref)).find(Boolean);
  const codeIn = v => { const m = /(?<![A-Za-z])([A-Z]{3})(?![A-Za-z])/.exec(v || ''); return m && airportByIata(m[1]) ? m[1] : ''; };
  const leg = bcbp?.legs[0] || {};
  const fieldFlight = (sem.flightCode || field(/^(flight|flightnumber|flight_number|flightno|flt)$/i) || field(/flight/i) || '').replace(/\s+/g, '');
  const number = leg.number || parseFlightNumber(fieldFlight)?.number || (sem.airlineCode && sem.flightNumber ? `${sem.airlineCode}${sem.flightNumber}` : '');
  const from = leg.from || sem.departureAirportCode || codeIn(field(/^(origin|from|depart|departure|dep|departureairport|orig)$/i)) || codeIn(field(/origin|from|depart/i));
  const to = leg.to || sem.destinationAirportCode || codeIn(field(/^(destination|to|arrive|arrival|arr|arrivalairport|dest)$/i)) || codeIn(field(/destination|to|arriv/i));
  const depIso = sem.currentDepartureDate || sem.originalDepartureDate || '';
  const tz = airportByIata(from)?.tz;
  let date = leg.date || '', dep = '';
  if (depIso && isFinite(Date.parse(depIso))) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(Date.parse(depIso));
    const p = Object.fromEntries(parts.map(x => [x.type, x.value])); date = `${p.year}-${p.month}-${p.day}`; dep = `${p.hour}:${p.minute}`;
  }
  if (!dep) { const t = timesIn(field(/^(departs|departure|departuretime|depart_time|dep_time|std|etd)$/i) || field(/depart/i))[0]; dep = t?.hm || ''; }
  if (!date && pass.relevantDate && isFinite(Date.parse(pass.relevantDate))) date = new Date(Date.parse(pass.relevantDate) + (Date.parse(pass.relevantDate) && tz ? 0 : 0)).toISOString().slice(0, 10);
  const seats = Array.isArray(sem.seats) ? sem.seats : [];
  const seat = leg.seat || (seats[0] ? `${seats[0].seatRow || ''}${seats[0].seatNumber || ''}`.replace(/^(\d+)\1/, '$1') || seats[0].seatIdentifier || '' : '') || (field(/^(seat|seatnumber|seat_number|seatno)$/i) || field(/seat/i)).replace(/\s+/g, '').toUpperCase();
  const cabin = leg.cabin && leg.compartment !== 'Y' ? leg.cabin : cabinOf(field(/^(class|cabin|travelclass|fareclass)$/i) || field(/class|cabin/i)) || leg.cabin || '';
  const name = sem.passengerName ? [sem.passengerName.givenName, sem.passengerName.familyName].filter(Boolean).join(' ') : '';
  const pnr = leg.pnr || sem.confirmationNumber || field(/^(pnr|confirmation|confirmationnumber|bookingref|booking|recordlocator|reference)$/i) || field(/confirmation|booking|pnr/i);
  const segs = number || (from && to) ? [{ number, date, from, to, dep, arr: '', plus: 0, seat: /^\d{1,3}[A-K]$/.test(seat) ? seat : '', cabin, pnr: /^[A-Z0-9]{5,8}$/.test(pnr) ? pnr : '',
    gate: sem.departureGate || field(/^(gate|departuregate|dep_gate)$/i) || field(/gate/i), terminal: sem.departureTerminal || field(/^(terminal|departureterminal)$/i), depUtc: depIso && isFinite(Date.parse(depIso)) ? isoUtc(Date.parse(depIso)) : '' }] : [];
  // A barcode with more legs (a through-checked connection) adds the others.
  for (const l of (bcbp?.legs || []).slice(1)) segs.push({ number: l.number, date: l.date, from: l.from, to: l.to, dep: '', arr: '', plus: 0, seat: l.seat, cabin: l.cabin, pnr: l.pnr });
  return { segments: segs.filter(s => s.date), pnr: segs[0]?.pnr || '', passenger: bcbp?.name || cap(name), airline: parseFlightNumber(number)?.iata || '' };
}

/* ---------- drafts ---------- */

/**
 * Flight drafts (the Flight object without id) for parsed segments. `lookup(number, date)` is the lookup used by
 * /api/lookup ({candidates}); its route and times are used when they agree with the booking, and fill what the booking
 * left out. Drafts whose route is still unknown have from/to null.
 */
export async function bookingDrafts(parsed, { lookup, max = 24 } = {}) {
  const drafts = [];
  for (const s of (parsed.segments || []).slice(0, max)) {
    let cands = [];
    if (lookup && s.number && s.date) { try { cands = (await lookup(s.number, s.date))?.candidates || []; } catch { cands = []; } }
    const pf = s.from ? airportByIata(s.from) : null, pt = s.to ? airportByIata(s.to) : null;
    const match = cands.find(c => (!pf || c.from?.iata === pf.iata) && (!pt || c.to?.iata === pt.iata)) || null;
    const loose = !pf && !pt ? cands[0] : null;
    const c = match || loose;
    const from = pf || c?.from || null, to = pt || c?.to || null;
    const p = parseFlightNumber(s.number), al = p?.airlines[0];
    const d = c && c.from?.iata === from?.iata && c.to?.iata === to?.iata ? { ...c } : blankFlight({ number: p?.number || s.number || '', airline: c?.airline || (al ? { iata: al.iata, icao: al.icao, name: al.name } : null), from, to });
    d.number = p?.number || d.number || ''; d.date = s.date; d.source = 'import';
    if (!d.airline && al) d.airline = { iata: al.iata, icao: al.icao, name: al.name };
    // Times: the booking's own, unless the lookup has the same departure (then its arrival is the better one).
    let dep = s.depUtc ? Date.parse(s.depUtc) : s.dep && from ? localToUtc(s.date, s.dep, from.tz) : NaN;
    if (isFinite(dep) && !(d.sched_dep && Math.abs(Date.parse(d.sched_dep) - dep) <= 10 * 6e4)) {
      let arr = NaN;
      if (s.arr && to) {
        const base = new Date(Date.parse(s.date + 'T00:00:00Z') + (s.plus || 0) * 864e5).toISOString().slice(0, 10);
        arr = localToUtc(base, s.arr, to.tz);
        if (!s.plus) for (let k = 0; arr <= dep && k < 2; k++) arr = localToUtc(new Date(Date.parse(base + 'T00:00:00Z') + (k + 1) * 864e5).toISOString().slice(0, 10), s.arr, to.tz);
        if (!(arr > dep && arr - dep < 30 * 3600e3)) arr = NaN;
      }
      const km = distanceKm(from, to);
      if (!isFinite(arr) && km) arr = dep + Math.round(km / 800 * 60 + 30) * 6e4;
      d.sched_dep = isoUtc(dep); d.sched_arr = isFinite(arr) ? isoUtc(arr) : null;
      d.est_dep = d.est_arr = d.act_dep = d.act_arr = null;
    }
    d.distance_km = distanceKm(from, to) ?? d.distance_km ?? null;
    d.duration_min = durationMin(d.sched_dep, d.sched_arr);
    if (s.seat) d.seat = s.seat;
    if (s.cabin) d.cabin = s.cabin;
    if (s.gate) d.dep_gate = String(s.gate).slice(0, 12);
    if (s.terminal) d.dep_terminal = String(s.terminal).replace(/^terminal\s*/i, '').slice(0, 12);
    d.confirmation = s.pnr || parsed.pnr || '';
    d.status = 'scheduled';
    d.route_source = c && (!pf || !pt) ? 'lookup' : pf && pt ? 'booking' : 'none';
    drafts.push(d);
  }
  return drafts;
}
