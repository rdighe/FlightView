// FlightView has no accounts of its own: it trusts TripBook's sessions. The caller's bearer token is checked by asking
// TripBook's GET /api/me over the TRIPBOOK service binding, which answers {user: {id, email, name, status}} or 401.
// status is TripBook's waitlist: only 'active' accounts may use FlightView (api.js answers 403 {waitlist} otherwise).
// Good answers are kept in memory for a minute per token (keyed by a SHA-256 of the token, never the token itself).
//
// Local testing: with ALLOW_DEV_AUTH="true" (only ever set for `wrangler dev`), "Authorization: Dev <name>" signs in as a
// stable fake user whose id is negative, so it can never collide with a real TripBook user id.

// A minute, so a TripBook "Sign out everywhere", an account deletion or a declined account reaches FlightView quickly.
const TTL = 60 * 1000, BAD_TTL = 30 * 1000;
const seen = new Map(); // sha256(token) -> {user, until}

const sha256 = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
const devId = name => { let h = 2166136261; for (const c of name.toLowerCase()) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return -((h >>> 0) % 2147483647 || 1); };

/** Sent through the service binding; the host part is ignored by the binding but must be a valid URL. */
export function tripbook(env, path, token, method = 'GET') {
  return env.TRIPBOOK.fetch(new Request(`${env.TRIPBOOK_ORIGIN || 'https://tripbook'}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }));
}

/** {id, email, name, token} for the caller, null when not signed in. Throws when TripBook can't be reached. */
export async function authenticate(req, env) {
  const [scheme, value] = (req.headers.get('Authorization') || '').split(/\s+/, 2);
  if (env.ALLOW_DEV_AUTH === 'true' && scheme === 'Dev' && /^[\w.@-]{1,64}$/.test(value || '')) {
    return { id: devId(value), email: value.includes('@') ? value : `${value}@dev.test`, name: value.split('@')[0].replace(/^./, c => c.toUpperCase()), token: null, dev: true };
  }
  if (scheme !== 'Bearer' || !value || value.length > 4096) return null;
  const key = await sha256(value), hit = seen.get(key);
  if (hit && hit.until > Date.now()) return hit.user && { ...hit.user, token: value };
  const r = await tripbook(env, '/api/me', value);
  let user = null;
  if (r.ok) { const u = (await r.json().catch(() => ({}))).user; if (u && Number.isInteger(u.id)) user = { id: u.id, email: String(u.email || ''), name: String(u.name || ''), status: u.status || 'active' }; }
  else if (r.status !== 401 && r.status !== 403) throw new Error(`TripBook /api/me: HTTP ${r.status}`);
  if (seen.size > 2000) seen.clear();
  // Someone on the waitlist is checked again soon, so an approval reaches FlightView within half a minute.
  seen.set(key, { user, until: Date.now() + (user?.status === 'active' ? TTL : BAD_TTL) });
  return user && { ...user, token: value };
}
