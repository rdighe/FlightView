// Apple Push Notification service, straight from the Worker (fetch to APNs works from deployed Workers; not from
// `wrangler dev`). Used for Live Activity updates, which the Expo push service can't send. Secrets:
//   APNS_KEY_ID, APNS_PRIVATE_KEY (an APNs auth key's .p8 text), APNS_TEAM_ID (or MAPKIT_TEAM_ID: the same team)
//   APNS_HOST (optional): api.push.apple.com (default; TestFlight and App Store builds) or api.sandbox.push.apple.com
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const text = s => b64url(new TextEncoder().encode(s));
let KEY = null, KEY_SRC = '', JWT = null;

export const apnsConfigured = env => !!(env.APNS_KEY_ID && env.APNS_PRIVATE_KEY && (env.APNS_TEAM_ID || env.MAPKIT_TEAM_ID));

async function providerToken(env, now = Date.now()) {
  // Apple wants the provider token refreshed between 20 and 60 minutes.
  if (JWT && now - JWT.at < 40 * 60 * 1000) return JWT.token;
  const pem = env.APNS_PRIVATE_KEY;
  if (!KEY || KEY_SRC !== pem) {
    const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0));
    KEY = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']); KEY_SRC = pem;
  }
  const head = text(JSON.stringify({ alg: 'ES256', kid: env.APNS_KEY_ID.trim() }));
  const body = text(JSON.stringify({ iss: (env.APNS_TEAM_ID || env.MAPKIT_TEAM_ID).trim(), iat: Math.floor(now / 1000) }));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, KEY, new TextEncoder().encode(`${head}.${body}`));
  JWT = { token: `${head}.${body}.${b64url(sig)}`, at: now };
  return JWT.token;
}

/** One push. Returns {ok, status, reason, gone} (gone: the token is dead and should be forgotten). */
export async function apnsSend(env, token, payload, { topic, pushType = 'alert', priority = 10, expiration } = {}) {
  const host = env.APNS_HOST || 'api.push.apple.com';
  const headers = { authorization: `bearer ${await providerToken(env)}`, 'apns-push-type': pushType, 'apns-topic': topic, 'apns-priority': String(priority), 'content-type': 'application/json' };
  if (expiration != null) headers['apns-expiration'] = String(expiration);
  const r = await fetch(`https://${host}/3/device/${token}`, { method: 'POST', headers, body: JSON.stringify(payload) });
  if (r.ok) return { ok: true, status: r.status };
  let reason = ''; try { reason = (await r.json()).reason || ''; } catch {}
  return { ok: false, status: r.status, reason, gone: r.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' };
}
