// FlightView server: one Cloudflare Worker that
//   - serves the FlightView website (files in the SITE KV namespace, uploaded by tools/deploy-web.mjs),
//   - stores each person's flights in D1 and looks flights up (api.js, lookup.js),
//   - signs nobody in itself: it trusts TripBook sessions through the TRIPBOOK service binding (auth.js),
//   - every 5 minutes (cron), refreshes flights that are about to leave or in the air and pushes alerts (alerts.js).
//   - reads booking confirmations forwarded to flights@foodscape.blog (Email Routing -> the email handler, inbox.js).
import { handleApi } from './api.js';
import { runAlerts } from './alerts.js';
import { handleEmail } from './inbox.js';
export { AdminAlerts } from './adminalerts.js'; // TripBook's waitlist alerts (service binding entrypoint)

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json',
  webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' };
async function serveStatic(req, env, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
  let key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  if (!key || key.endsWith('/')) key += 'index.html';
  if (key.includes('..')) return new Response('Not found', { status: 404 });
  let body = await env.SITE.get(key, 'arrayBuffer');
  if (body === null && !key.includes('.')) { key = 'index.html'; body = await env.SITE.get(key, 'arrayBuffer'); }
  if (body === null) return new Response('Not found', { status: 404, headers: { 'X-Robots-Tag': 'noindex' } });
  const ext = key.split('.').pop().toLowerCase();
  const fresh = ext === 'html' || key === 'sw.js' || ext === 'webmanifest';
  return new Response(req.method === 'HEAD' ? null : body, { headers: {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Cache-Control': fresh ? 'no-cache' : 'public, max-age=300',
    'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Content-Type-Options': 'nosniff',
    // Pages: no plugins, no <base> rewriting, and no framing by other sites (clickjacking).
    ...(ext === 'html' ? { 'Content-Security-Policy': "object-src 'none'; base-uri 'self'; frame-ancestors 'none'", 'X-Frame-Options': 'DENY' } : {})
  } });
}

/* The web app is also hosted on other sites (ALLOWED_ORIGINS, e.g. https://foodscape.blog/travel/flightview/) and calls this API from there. */
const allowedOrigin = (req, env) => { const o = req.headers.get('Origin'); return o && (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).includes(o) ? o : null; };
const apiCors = origin => ({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400', 'Vary': 'Origin' });
function withCors(res, origin) {
  if (!origin) return res;
  const r = new Response(res.body, res); for (const [k, v] of Object.entries(apiCors(origin))) r.headers.set(k, v); return r;
}
const oops = () => new Response(JSON.stringify({ error: 'Something went wrong' }), { status: 500, headers: { 'Content-Type': 'application/json' } });

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (url.pathname === '/health') return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } });
      if (url.pathname.startsWith('/api/')) {
        const origin = allowedOrigin(req, env);
        if (req.method === 'OPTIONS') return new Response(null, { status: origin ? 204 : 403, headers: origin ? apiCors(origin) : {} });
        let res; try { res = await handleApi(req, env, url); } catch (e) { console.error(e); res = oops(); }
        return withCors(res, origin);
      }
      return serveStatic(req, env, url);
    } catch (e) {
      console.error(e);
      return oops();
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAlerts(env).then(r => console.log('alerts', JSON.stringify(r))).catch(e => console.error('alerts', e)));
  },
  email: (message, env) => handleEmail(message, env)
};
