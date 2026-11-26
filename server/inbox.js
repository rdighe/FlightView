// The email inbox: confirmations forwarded to flights@foodscape.blog (Cloudflare Email Routing sends them to this Worker's
// `email` handler). The sender is matched to a FlightView account by the address they sign in with (fv_users), the
// booking is read (parse-booking.js), each flight is looked up, and new flights are added to that account; flights
// already there are skipped. Mail from unknown senders, or that fails SPF/DMARC, is dropped without a reply.
// Each email leaves one row in fv_inbox, which the app shows ("Imported 2 flights from an email from United, 3 Dec").
import { importFlights } from './api.js';
import { forwardedFrom, mailText, parseAddress, parseMime } from './mime.js';
import { bookingDrafts, parseBooking } from './parse-booking.js';
import { lookupFlight } from './lookup.js';

const MAX_BYTES = 5 * 1024 * 1024;
const rid = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');

/* Which sender addresses can be believed. Anyone can write any From or X-Forwarded-For header, so an address only
   counts when the receiving server (Cloudflare Email Routing, which puts its own Authentication-Results header at the top
   of every message) vouches for its domain:
     - the envelope sender (Gmail's automatic forwarding writes "maya+caf_=flights=foodscape.blog@gmail.com") when SPF
       passed for that domain;
     - the From header (a hand forward) when DMARC passed for its domain, or DKIM passed with the same domain.
   Only the first Authentication-Results header is read, and only if it is the receiving server's own: a sender can add
   more of these headers further down, and they mean nothing. */
const AUTHSERV = 'mx.cloudflare.net';
const domainOf = e => String(e || '').toLowerCase().split('@').pop().replace(/[>\s]+$/, '');
/** {spf: [domains], dkim: [domains], dmarc: [domains]} that passed, from the receiving server's own result. */
export function authResults(headers = {}, authserv = AUTHSERV) {
  const first = String(headers['authentication-results'] || '').split('\n')[0].toLowerCase();
  const out = { spf: [], dkim: [], dmarc: [] };
  if (first.split(';')[0].trim().split(/\s+/)[0] !== authserv) return out;
  for (const part of first.split(';').slice(1)) {
    const m = /^\s*(spf|dkim|dmarc)\s*=\s*pass\b(.*)$/.exec(part); if (!m) continue;
    const d = m[1] === 'spf' ? /smtp\.mailfrom=("?)([^\s";]+)\1/.exec(m[2])?.[2] : m[1] === 'dkim' ? /header\.(?:d|i)=@?([^\s;]+)/.exec(m[2])?.[1] : /header\.from=([^\s;]+)/.exec(m[2])?.[1];
    if (d) out[m[1]].push(domainOf(d));
  }
  return out;
}

/** The authenticated addresses this mail can be matched to an account by (see above). */
export function senderAddresses(envelopeFrom, headers = {}, authserv = AUTHSERV) {
  const auth = authResults(headers, authserv), out = new Set();
  const add = a => {
    const e = String(a || '').trim().toLowerCase().replace(/^<|>$/g, ''); if (!/^[^\s@]+@[^\s@]+$/.test(e)) return;
    out.add(e);
    const [local, domain] = e.split('@'); if (local.includes('+')) out.add(`${local.split('+')[0]}@${domain}`);
  };
  if (envelopeFrom && auth.spf.includes(domainOf(envelopeFrom))) add(envelopeFrom);
  const from = parseAddress(headers.from).email;
  if (from && (auth.dmarc.includes(domainOf(from)) || auth.dkim.includes(domainOf(from)))) add(from);
  return [...out].slice(0, 8);
}

/** True when the receiving server says the mail failed authentication (a forged sender). */
function failedAuth(headers) {
  const ar = String(headers['authentication-results'] || '').split('\n')[0].toLowerCase();
  if (/\bdmarc=fail\b/.test(ar)) return true;
  return /\bspf=fail\b/.test(ar) && !/\bdkim=pass\b/.test(ar);
}

/** Who sent the booking originally, for the log: "United Airlines", else the airline of the first flight. */
function senderLabel(mail, text, drafts) {
  const orig = forwardedFrom(mail, text);
  const name = (orig?.name || '').replace(/["']/g, '').replace(/\s*(reservations?|e-?tickets?|no-?reply|notifications?|customer service|bookings?)$/i, '').trim();
  return (name || drafts.find(d => d.airline?.name)?.airline?.name || (orig?.email || '').split('@')[1] || '').slice(0, 80);
}

/** Read one raw message and add its flights. Returns a summary (also logged). Exported for tests. */
export async function receiveEmail(env, { from, raw }) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(await new Response(raw).arrayBuffer());
  if (bytes.length > MAX_BYTES) return { ignored: 'too large' };
  const mail = parseMime(bytes);
  if (failedAuth(mail.headers)) return { ignored: 'failed SPF/DMARC' };
  const addrs = senderAddresses(from, mail.headers, env.INBOX_AUTHSERV || AUTHSERV);
  if (!addrs.length) return { ignored: 'unauthenticated sender' };
  const user = await env.DB.prepare(`SELECT user_id, email, name FROM fv_users WHERE email IN (${addrs.map(() => '?').join(',')}) ORDER BY updated DESC LIMIT 1`).bind(...addrs).first();
  if (!user) return { ignored: 'unknown sender' };

  const text = mailText(mail), orig = forwardedFrom(mail, text);
  const parsed = parseBooking(text, { ref: mail.date || Date.now(), sender: orig || mail.from });
  const drafts = parsed.segments.length ? await bookingDrafts(parsed, { lookup: (n, d) => lookupFlight(env, n, d) }) : [];
  const usable = drafts.filter(d => d.from && d.to);
  const r = usable.length ? await importFlights(env, { id: user.user_id }, usable) : { added: 0, skipped: 0, flights: [] };
  const sender = senderLabel(mail, text, drafts);
  const summary = r.flights.map(f => ({ number: f.number, from: f.from?.iata || '', to: f.to?.iata || '', date: f.date }));
  await env.DB.prepare('INSERT INTO fv_inbox (id, user_id, sender, subject, added, skipped, flights, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(rid(8), user.user_id, sender, mail.subject.replace(/^(fwd?|wg|tr|rv)\s*:\s*/i, '').slice(0, 200), r.added, r.skipped + (drafts.length - usable.length), JSON.stringify(summary), Date.now()).run();
  return { user: user.user_id, found: drafts.length, added: r.added, skipped: r.skipped, unrouted: drafts.length - usable.length, sender };
}

/** The Worker's email() handler. */
export async function handleEmail(message, env) {
  try {
    if (message.rawSize > MAX_BYTES) { console.log('inbox: ignored (too large)'); return; }
    const res = await receiveEmail(env, { from: message.from, raw: message.raw });
    // No automatic reply: unknown senders get nothing back, and people see the result in the app.
    console.log('inbox:', JSON.stringify(res));
  } catch (e) {
    console.error('inbox: failed', e?.stack || e);
  }
}

/** GET /api/inbox: the address to forward to and this person's recent imports. */
export async function inboxItems(env, userId) {
  const { results } = await env.DB.prepare('SELECT id, sender, subject, added, skipped, flights, created FROM fv_inbox WHERE user_id = ? ORDER BY created DESC LIMIT 12').bind(userId).all();
  return results.map(r => ({ ...r, flights: JSON.parse(r.flights || '[]') }));
}
