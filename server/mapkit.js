// Apple Maps (MapKit JS) tokens for signed-in users. Configure the worker with either
//   MAPKIT_TOKEN                                    a token made in the Apple Developer site (Maps tokens), or
//   MAPKIT_TEAM_ID, MAPKIT_KEY_ID, MAPKIT_PRIVATE_KEY  a MapKit JS key (the .p8 file's text), from which short-lived
//                                                   tokens are signed here (ES256).
// The same file is in FlightView's and TripBook's servers. Without either, the apps keep their own map.
export const mapkitConfigured = env => !!(env.MAPKIT_TOKEN || (env.MAPKIT_TEAM_ID && env.MAPKIT_KEY_ID && env.MAPKIT_PRIVATE_KEY));

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = s => b64url(new TextEncoder().encode(s));
let KEY = null, KEY_SRC = '', CACHED = null;

async function signingKey(pem) {
  if (KEY && KEY_SRC === pem) return KEY;
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
  KEY = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']); KEY_SRC = pem;
  return KEY;
}

/* A token valid for about an hour, reused while it has more than ten minutes left. */
export async function mapkitToken(env, now = Date.now()) {
  if (env.MAPKIT_TOKEN) return { token: env.MAPKIT_TOKEN.trim() };
  if (CACHED && CACHED.exp * 1000 - now > 10 * 60 * 1000) return { token: CACHED.token, expires: CACHED.exp };
  const iat = Math.floor(now / 1000), exp = iat + 3600;
  const head = b64urlText(JSON.stringify({ alg: 'ES256', kid: env.MAPKIT_KEY_ID.trim(), typ: 'JWT' }));
  const body = b64urlText(JSON.stringify({ iss: env.MAPKIT_TEAM_ID.trim(), iat, exp }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await signingKey(env.MAPKIT_PRIVATE_KEY), new TextEncoder().encode(`${head}.${body}`));
  CACHED = { token: `${head}.${body}.${b64url(sig)}`, exp };
  return { token: CACHED.token, expires: exp };
}
