// IATA Bar Coded Boarding Pass (BCBP, Resolution 792), the string inside a boarding pass's barcode:
//
//   M1DOE/JOHN MR         EABC123 SFOLHRBA 0286 337Y034K0123 177>5180 ...
//   | |                   ||      |  |  |  |    |  ||   |    | |
//   | name (20)           |PNR(7) |  to |  flight(5) |seat(4)| size of the variable part (2, hex)
//   format, legs          e-ticket from carrier(3)   date: day of the year (3), compartment (1); sequence (5), status (1)
//
// Each further leg repeats the 37-character mandatory block (PNR to status) and its own variable part.

const CABIN = { F: 'first', A: 'first', P: 'first', R: 'first', J: 'business', C: 'business', D: 'business', I: 'business', Z: 'business',
  W: 'premium', E: 'premium' };

/** "DOE/JOHN MR" -> "John Doe" */
export function bcbpName(raw) {
  const s = String(raw || '').trim().replace(/\s+(MR|MRS|MS|MISS|MSTR|DR|PROF|CHD|INF)$/i, '');
  const [last, first = ''] = s.split('/');
  const cap = w => w.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, c => c.toUpperCase());
  const given = first.replace(/(MR|MRS|MS|MISS|MSTR|DR)$/, '').trim();
  return cap([given, last].filter(Boolean).join(' ').trim());
}

/** The calendar date of a BCBP day of the year, the one nearest `ref` (a date or ms): passes are for the coming days. */
export function julianDate(doy, ref = Date.now()) {
  const n = +doy; if (!(n >= 1 && n <= 366)) return '';
  const r = new Date(ref), y = r.getUTCFullYear();
  let best = '', bestD = Infinity;
  for (const yy of [y - 1, y, y + 1]) {
    const t = Date.UTC(yy, 0, 1) + (n - 1) * 864e5;
    if (new Date(t).getUTCFullYear() !== yy) continue; // day 366 in a short year
    const d = t - r.getTime(), score = d < -45 * 864e5 ? Math.abs(d) * 3 : Math.abs(d); // prefer the future
    if (score < bestD) { bestD = score; best = new Date(t).toISOString().slice(0, 10); }
  }
  return best;
}

/** Parse a BCBP string. Returns {name, pnr, legs: [{pnr, from, to, carrier, number, date, cabin, seat, sequence}]} or null. */
export function parseBCBP(input, ref = Date.now()) {
  const s = String(input || '').replace(/^\s+/, '').replace(/[\r\n]+/g, '');
  if (!/^M[1-9]/.test(s) || s.length < 58) return null;
  const legs = +s[1], name = s.slice(2, 22);
  const out = { name: bcbpName(name), pnr: '', legs: [] };
  let pos = 23;
  for (let i = 0; i < legs && pos + 37 <= s.length; i++) {
    const m = s.slice(pos, pos + 37);
    const leg = {
      pnr: m.slice(0, 7).trim(), from: m.slice(7, 10).trim(), to: m.slice(10, 13).trim(), carrier: m.slice(13, 16).trim(),
      digits: m.slice(16, 21).trim(), doy: m.slice(21, 24).trim(), compartment: m.slice(24, 25), seatRaw: m.slice(25, 29).trim(),
      sequence: m.slice(29, 34).trim(), status: m.slice(34, 35)
    };
    const size = parseInt(m.slice(35, 37), 16);
    pos += 37 + (isFinite(size) ? size : 0);
    if (!/^[A-Z]{3}$/.test(leg.from) || !/^[A-Z]{3}$/.test(leg.to) || !/^[A-Z0-9]{2,3}$/.test(leg.carrier)) continue;
    const fm = /^0*(\d{1,4})([A-Z]?)$/.exec(leg.digits);
    const seat = /^0*(\d{1,3})([A-Z])$/.exec(leg.seatRaw);
    out.legs.push({
      pnr: leg.pnr, from: leg.from, to: leg.to, carrier: leg.carrier,
      number: fm ? `${leg.carrier}${+fm[1]}${fm[2]}` : '', date: /^\d{1,3}$/.test(leg.doy) ? julianDate(leg.doy, ref) : '',
      cabin: CABIN[leg.compartment] || (/[A-Z]/.test(leg.compartment) ? 'economy' : ''), compartment: leg.compartment,
      seat: seat ? `${+seat[1]}${seat[2]}` : /^(INF|GATE|STBY)$/.test(leg.seatRaw) ? '' : leg.seatRaw.replace(/^0+/, ''),
      sequence: leg.sequence.replace(/^0+(?=\d)/, '')
    });
  }
  out.pnr = out.legs[0]?.pnr || '';
  return out.legs.length ? out : null;
}

/** Every BCBP string in a block of text (people sometimes paste a few). */
export const findBCBP = text => [...String(text || '').matchAll(/(?:^|\s)(M[1-4][A-Z\/ .'-]{20}[A-Z ][A-Z0-9 ]{7}[A-Z]{3}[A-Z]{3}[A-Z0-9 ]{3}[0-9A-Z ]{5}\d{3}[A-Z][0-9A-Z ]{4}[0-9A-Z ]{5}.[0-9A-F]{2}[^\n]*)/g)].map(m => m[1]);
