/* FlightView shell: shared helpers, where the app lives, the session (TripBook's), the API, appearance, sheets and sign-in.
   FlightView has no accounts of its own: the TripBook server signs people in, and the session in
   localStorage['tb:session'] is shared with TripBook on the same origin (foodscape.blog/travel/). */
const NATIVE = !!window.ReactNativeWebView;
// In the iPhone app the page itself never zooms: a pinch that missed the map would zoom the whole page, and the web view
// keeps that zoom (the cards came back magnified). The map handles its own pinch. The website stays zoomable.
if (NATIVE) {
  const vp = document.querySelector('meta[name=viewport]');
  if (vp) vp.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  document.documentElement.style.touchAction = 'pan-x pan-y';
}
const PRIVACY_URL = 'https://foodscape.blog/travel/privacy.html';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ic = (name, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const LS = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
const LSJ = { get(k, d) { try { const v = JSON.parse(LS.get(k)); return v ?? d; } catch { return d; } }, set(k, v) { LS.set(k, JSON.stringify(v)); } };

/* Where the app lives (BASE) and where its server is (API).
   - flightview.rohandighe1.workers.dev and the iOS app: the API is the same origin.
   - foodscape.blog/travel/flightview/: the API is the FlightView Worker; sign-in is the /travel/ page.
   - localhost: the same origin (wrangler dev), or localStorage['fv:dev-api'] when the page is served separately. */
const FV_SERVER = 'https://flightview.rohandighe1.workers.dev';
const TB_SERVER = 'https://tripbook.rohandighe1.workers.dev';
const BASE = new URL(document.baseURI).pathname;
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const HOSTED = !NATIVE && /^\/travel\//.test(BASE); // foodscape.blog/travel/flightview/
const API = NATIVE || location.origin === FV_SERVER ? '' : LOCAL ? (LS.get('fv:dev-api') || '') : FV_SERVER;
function postNative(msg) { if (NATIVE) window.ReactNativeWebView.postMessage(JSON.stringify(msg)); }

/* ---------- preferences (this device) ---------- */
let SYS_CLOCK = null; // the device's 12/24-hour default, looked up once
const PREF = {
  get theme() { return LS.get('fv:theme') || 'light'; },
  get units() { return LS.get('fv:units') || (/^en-(US|LR|MM)$/.test(navigator.language) ? 'mi' : 'km'); },
  get clock() { return LS.get('fv:clock') || (SYS_CLOCK ??= new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 ? '12' : '24'); },
};
function applyTheme(pref = PREF.theme) {
  const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=color-scheme]')?.setAttribute('content', dark ? 'dark' : 'light');
  document.getElementById('themeColor')?.setAttribute('content', dark ? '#121110' : '#F6F1E7');
  postNative({ type: 'theme', dark });
  window.onThemeChange?.(dark);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => PREF.theme === 'system' && applyTheme('system'));
const isDark = () => document.documentElement.dataset.theme === 'dark';
function toast(m) { if (showWaitlist.on) return; const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2600); }

/* ---------- people ---------- */
const initials = n => String(n || '?').split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join('');
const firstName = s => String(s?.name || (s?.email || '').split('@')[0] || '').trim().split(/\s+/)[0];

/* ---------- sheets: iOS-style, Cancel/Done slots, Escape or the scrim closes ---------- */
function openSheet({ title = '', left = 'Close', right = '', body = '', wide = false, onRight, onClose, mount }) {
  const bg = document.createElement('div'); bg.className = 'sheet-bg';
  const prev = document.activeElement;
  bg.innerHTML = `<div class="sheet ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sheet-grab" aria-hidden="true"></div>
    <div class="sheet-top"><span class="l">${left ? `<button class="btn ghost" data-sheet-close>${esc(left)}</button>` : ''}</span><h2 class="t-head">${esc(title)}</h2>
      <span class="r">${right ? `<button class="btn ghost strong" data-sheet-right>${esc(right)}</button>` : ''}</span></div>
    <div class="sheet-body">${body}</div></div>`;
  const api = {
    el: bg.querySelector('.sheet'),
    close() { bg.remove(); document.removeEventListener('keydown', key); onClose?.(); prev?.focus?.(); },
    set(html) { api.el.querySelector('.sheet-body').innerHTML = html; },
    title(t) { api.el.querySelector('.t-head').textContent = t; },
    right(label) { const r = api.el.querySelector('.sheet-top .r'); r.innerHTML = label ? `<button class="btn ghost strong" data-sheet-right>${esc(label)}</button>` : ''; },
  };
  const key = e => { if (e.key === 'Escape' && document.body.lastElementChild === bg) api.close(); };
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-sheet-close]')) api.close(); else if (e.target.closest('[data-sheet-right]')) onRight?.(api); });
  document.addEventListener('keydown', key);
  sheetSwipe(bg, api.el, () => api.close());
  document.body.appendChild(bg); mount?.(api);
  setTimeout(() => (api.el.querySelector('[autofocus]') || api.el.querySelector('.sheet-top button'))?.focus(), 60);
  return api;
}
/* Swipe a sheet down to close it, as on iOS (phones only; wide screens show sheets as centred dialogs). A drag from the
   grabber or title bar always moves the sheet; one that starts in the content only does when it pulls down while the
   content is scrolled to the top, so scrolling the content still works. Let go past a third of the way (or with a
   quick flick) and it closes; otherwise it springs back. Text fields, switches and sliders never start a drag. */
function sheetSwipe(bg, el, close) {
  const body = el.querySelector('.sheet-body'), d = { on: false, drag: false, y: 0, dy: 0, pts: [], inBody: false, top: 0 };
  const phone = () => !matchMedia('(min-width: 700px)').matches;
  el.addEventListener('touchstart', e => {
    if (!phone() || e.touches.length > 1) { d.on = false; return; }
    Object.assign(d, { on: true, drag: false, y: e.touches[0].clientY, dy: 0, pts: [], inBody: !!e.target.closest('.sheet-body'), top: body.scrollTop });
  }, { passive: true });
  el.addEventListener('touchmove', e => {
    if (!d.on) return;
    const y = e.touches[0].clientY;
    if (!d.drag) {
      const dy = y - d.y; if (Math.abs(dy) < 6) return;
      if (dy < 0 || (d.inBody && (d.top > 0 || body.scrollTop > 0)) || e.target.closest('input, select, textarea, [data-noswipe]')) { d.on = false; return; }
      Object.assign(d, { drag: true, y, pts: [[e.timeStamp, 0]] }); el.style.animation = 'none'; el.style.transition = 'none';
    }
    e.preventDefault();
    const off = Math.max(0, y - d.y); d.dy = off;
    d.pts.push([e.timeStamp, off]); while (d.pts.length > 2 && e.timeStamp - d.pts[0][0] > 100) d.pts.shift(); // the last ~0.1 s, for the flick speed
    el.style.transform = `translateY(${off}px)`;
    bg.style.backgroundColor = `color-mix(in srgb, var(--scrim) ${Math.round(100 * Math.max(0, 1 - off / el.offsetHeight))}%, transparent)`;
  }, { passive: false });
  const end = () => {
    if (!d.on) return; d.on = false; if (!d.drag) return;
    const [a, b] = [d.pts[0], d.pts[d.pts.length - 1]], vy = a && b && b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0; // px per ms
    const h = el.offsetHeight, shut = d.dy > Math.min(140, h / 3) || (vy > 0.5 && d.dy > 24);
    el.style.transition = 'transform .28s var(--ease)'; bg.style.transition = 'background-color .28s';
    if (shut) { el.style.transform = `translateY(${h + 40}px)`; bg.style.backgroundColor = 'transparent'; setTimeout(close, 240); }
    else { el.style.transform = ''; bg.style.backgroundColor = ''; }
  };
  el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
}
function actionSheet(title, items) {
  return new Promise(res => {
    let done = false;
    openSheet({ title, left: 'Cancel', body: `<div class="menu-list">${items.map((it, i) => `<button class="menu-item ${it.danger ? 'danger' : ''}" data-i="${i}">${it.icon ? ic(it.icon) : ''}<span>${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span></button>`).join('')}</div>`,
      onClose: () => { if (!done) res(null); },
      mount: api => api.el.addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) { const it = items[+b.dataset.i]; done = true; res(it.value ?? it.label); api.close(); } }) });
  });
}
/* A question with a text field, in the page: never the browser's prompt(). In the iPhone app prompt() is a native
   alert the web view has to present, and when one fails to appear the page waits for it forever (a frozen app; seen
   in TripBook). Resolves with the text, or null when cancelled. readonly shows a value to copy. */
function askSheet(title, { text = '', value = '', placeholder = '', inputmode = 'text', ok = 'Done', readonly = false } = {}) {
  return new Promise(res => {
    let answer = null;
    openSheet({ title, left: readonly ? 'Done' : 'Cancel', right: readonly ? '' : ok, onClose: () => res(answer), onRight: api => api.el.querySelector('form').requestSubmit(),
      body: `<form>${text ? `<p class="sheet-text">${esc(text)}</p>` : ''}<input class="field" name="v" value="${esc(String(value ?? ''))}" placeholder="${esc(placeholder)}" inputmode="${inputmode}" autocomplete="off" ${readonly ? 'readonly' : 'autofocus'} style="width:100%"><button hidden></button></form>`,
      mount: api => {
        const f = api.el.querySelector('form'), input = f.v;
        f.onsubmit = e => { e.preventDefault(); if (readonly) return; answer = input.value; api.close(); };
        if (readonly) setTimeout(() => { input.focus(); input.select(); }, 80);
      } });
  });
}
function confirmSheet(title, text, yes = 'Delete') {
  return new Promise(res => {
    let done = false;
    openSheet({ title, left: 'Cancel', body: `<p class="sheet-text">${esc(text)}</p><button class="btn wide danger-fill" data-yes>${esc(yes)}</button>`,
      onClose: () => { if (!done) res(false); },
      mount: api => api.el.querySelector('[data-yes]').onclick = () => { done = true; res(true); api.close(); } });
  });
}

/* ---------- session & API ---------- */
const session = () => LSJ.get('tb:session', null);
function authHeader() { const s = session(); return s?.token ? 'Bearer ' + s.token : s?.dev ? 'Dev ' + s.dev : ''; }
async function apiFetch(path, opt = {}) {
  let r;
  try { r = await fetch(API + path, { ...opt, headers: { 'Content-Type': 'application/json', Authorization: authHeader(), ...(opt.headers || {}) } }); }
  catch { throw new Error(navigator.onLine ? "Couldn't reach FlightView. Try again in a moment." : "You're offline. Showing what's saved on this device."); }
  if (r.status === 401 && session() && !opt.noSignOut) { signOut(); throw new Error('Please sign in again'); }
  const body = await r.json().catch(() => ({}));
  if (r.status === 403 && body.waitlist) showWaitlist(body.status);
  if (!r.ok) { const e = new Error(body.error || "Couldn't reach FlightView. Try again in a moment."); e.status = r.status; throw e; }
  return body;
}
/* TripBook's waitlist (accounts are TripBook's): until an admin approves the account, this is all FlightView shows. */
function showWaitlist(status) {
  if (showWaitlist.on) return; showWaitlist.on = true;
  const app = document.getElementById('app'); if (app) app.hidden = true;
  const el = document.getElementById('signin'); el.hidden = false;
  const me = session() || {}, denied = status === 'denied';
  el.innerHTML = `<main class="signin-card waitlist">
      <h1>${denied ? 'No access yet' : 'You’re on the waitlist'}</h1>
      <p>${denied ? 'This account hasn’t been given access to FlightView and TripBook.' : 'Thanks for signing up. FlightView and TripBook are invite-only for now: you’ll get in as soon as your account is approved.'}</p>
      <p class="faint">Signed in as ${esc(me.email || me.name || 'you')}</p>
      <button class="btn black wide" data-wl="check">Check again</button>
      <button class="btn wide" data-wl="out">Sign out</button></main>`;
  el.onclick = e => { const a = e.target.closest('[data-wl]')?.dataset.wl; if (a === 'check') location.replace(BASE + location.search); if (a === 'out') signOut(); };
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible') return;
    // Approved while away: let them in when they come back.
    try { const r = await fetch(API + '/api/flights', { headers: { Authorization: authHeader() } }); if (r.ok) location.replace(BASE + location.search); } catch {}
  });
}
function signOut() {
  // This phone stops getting push alerts for this account (best effort: the page is about to go).
  const push = LS.get('fv:push');
  if (push) { fetch(API + '/api/push-tokens', { method: 'DELETE', keepalive: true, headers: { 'Content-Type': 'application/json', Authorization: authHeader() }, body: JSON.stringify({ token: push }) }).catch(() => {}); LS.del('fv:push'); }
  postNative({ type: 'live', items: [], auth: '' }); // the iPhone app clears its widgets and ends Live Activities
  // Leave nothing personal behind on a shared computer: the session (shared with TripBook on foodscape.blog), cached
  // flights, trips and inbox, and the offline copies of tickets, files and map tiles. Only the theme choice stays.
  try { for (const k of Object.keys(localStorage)) if (/^(fv|tb):/.test(k) && !/:(theme|agents-intro)$/.test(k)) localStorage.removeItem(k); } catch {}
  const go = () => { if (HOSTED) location.replace('/travel/'); else location.replace(BASE); };
  const wipe = typeof caches === 'undefined' ? Promise.resolve() : Promise.all(['fv-tiles', 'tb-docs', 'tb-tiles'].map(c => caches.delete(c).catch(() => {})));
  Promise.race([wipe, new Promise(r => setTimeout(r, 1500))]).then(go, go);
}
async function shareLink(title, text, url) {
  if (NATIVE) return postNative({ type: 'share', title, message: `${text}\n${url}`, url });
  if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { askSheet('Copy this link', { value: url, readonly: true }); }
}
async function saveFile(name, type, data) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (NATIVE) { postNative({ type: 'save', name, mime: type, b64: b64(await blob.arrayBuffer()) }); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ---------- sign-in (own origin and the iOS app; foodscape.blog uses its /travel/ page) ---------- */
function saveSession(s) { LSJ.set('tb:session', { token: s.token, email: s.email || '', name: s.name || '' }); }
window.tbSignedIn = s => { saveSession(s); location.replace(BASE + location.search); };
window.tbSignInError = msg => { const m = $('#signinMsg'); if (m) m.textContent = msg || "Sign-in didn't finish. Try again."; };
function showSignIn() {
  const el = $('#signin'); el.hidden = false;
  el.innerHTML = `<main class="signin">
      <div class="signin-pass" aria-hidden="true">${passMark()}</div>
      <h1>Every flight,<br>on one map.</h1>
      <p class="lede">Track the next one live, keep the ones you've flown, and watch your passport fill up.</p>
      <div class="signin-btns">
        <button class="sso" id="googleBtn">${ic('google')}Continue with Google</button>
        ${NATIVE ? `<button class="sso apple" id="appleBtn">${ic('apple')}Continue with Apple</button>` : ''}
      </div>
      <p class="signin-err" id="signinMsg" role="alert"></p>
      <p class="fine">Uses your TripBook account. Your flights are private to you; you choose which ones to share. <a href="${PRIVACY_URL}" target="_blank" rel="noopener">Privacy policy</a></p>
      <details class="review-signin" style="margin-top:14px;font-size:14px"><summary style="cursor:pointer;opacity:.75">App Review sign-in</summary>
        <form id="reviewForm" style="display:grid;gap:8px;margin-top:10px">
          <input class="field" name="email" type="email" placeholder="Email" autocomplete="username" autocapitalize="none" required>
          <input class="field" name="password" type="password" placeholder="Password" autocomplete="current-password" required>
          <button class="sso" type="submit">Sign in</button></form></details>
    </main>`;
  $('#googleBtn').onclick = () => {
    if (NATIVE) return postNative({ type: 'signin', provider: 'google' });
    location.href = TB_SERVER + '/api/auth/google/start?redirect=' + encodeURIComponent(location.origin + BASE + location.search);
  };
  $('#appleBtn')?.addEventListener('click', () => postNative({ type: 'signin', provider: 'apple' }));
  $('#reviewForm').onsubmit = async e => {
    e.preventDefault(); const f = e.target, btn = f.querySelector('button'); btn.disabled = true;
    try {
      const r = await fetch(TB_SERVER + '/api/auth/review', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: f.email.value, password: f.password.value }) });
      const b = await r.json().catch(() => ({})); if (!r.ok || !b.token) throw new Error(b.error || 'Sign-in failed; try again');
      window.tbSignedIn(b);
    } catch (err) { window.tbSignInError(err.message); btn.disabled = false; }
  };
}
/* The FlightView boarding-pass mark (as in the app icon). */
const passMark = (cls = '') => `<svg class="${cls}" viewBox="0 0 340 200" role="img" aria-label="FlightView"><rect x="4" y="4" width="332" height="192" rx="16" fill="#1B1A17"/><circle cx="250" cy="4" r="12" style="fill:var(--ground)"/><circle cx="250" cy="196" r="12" style="fill:var(--ground)"/><path d="M250 24 V176" stroke="#F6F1E7" stroke-width="2" stroke-dasharray="4 6"/><text x="127" y="101" text-anchor="middle" dominant-baseline="middle" font-family="Space Mono, monospace" font-weight="700" font-size="28" letter-spacing="3" fill="#D9472F">FLIGHTVIEW</text><path d="M276 100 l44 0 M312 90 l10 10 l-10 10 M286 88 l14 12 l-14 12" fill="none" stroke="#D9472F" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

addEventListener('DOMContentLoaded', () => {
  applyTheme();
  const q = new URLSearchParams(location.search);
  // Google sign-in on the web returns here with #token=… (or #error=…).
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('token')) { saveSession({ token: h.get('token'), email: h.get('email'), name: h.get('name') }); history.replaceState(null, '', location.pathname + location.search); }
  else if (h.get('error')) { history.replaceState(null, '', location.pathname + location.search); setTimeout(() => window.tbSignInError(h.get('error')), 0); }
  // Local testing against `wrangler dev` with ALLOW_DEV_AUTH: open http://localhost:…/?dev=<name>.
  if (LOCAL && q.get('dev') && /^[\w.@-]{1,64}$/.test(q.get('dev'))) {
    const d = q.get('dev'); LSJ.set('tb:session', { dev: d, name: d.split('@')[0].replace(/^./, c => c.toUpperCase()), email: d.includes('@') ? d : d + '@dev.test' });
    q.delete('dev'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : ''));
  }
  if (!NATIVE && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register(BASE + 'sw.js', { scope: BASE }).catch(() => {});
  const share = q.get('share');
  if (share && /^[\w-]{6,64}$/.test(share)) return startShared(share);
  if (!session()) {
    if (HOSTED) return location.replace('/travel/?next=flightview');
    return showSignIn();
  }
  startApp();
});
