/* FlightView app: the map, the flight card and glass tab bar (Upcoming, Past, Analytics), flight detail, adding and importing flights,
   the passport, settings, live status and the shared-flight page. Shell helpers come from shell.js. */

/* ================= geometry ================= */
const RAD = Math.PI / 180, EARTH_KM = 6371, AROUND_KM = 40075;
const okPt = a => a && isFinite(a.lat) && isFinite(a.lon);
function gcKm(a, b) {
  const x = Math.sin((b.lat - a.lat) * RAD / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin((b.lon - a.lon) * RAD / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(x)));
}
function gcAt(a, b, f) {
  const p1 = a.lat * RAD, l1 = a.lon * RAD, p2 = b.lat * RAD, l2 = b.lon * RAD;
  const d = gcKm(a, b) / EARTH_KM; if (d < 1e-9) return [a.lat, a.lon];
  const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2), y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2), z = A * Math.sin(p1) + B * Math.sin(p2);
  return [Math.atan2(z, Math.hypot(x, y)) / RAD, Math.atan2(y, x) / RAD];
}
/* The great-circle arc as [lat, lon] points with continuous longitudes (they may run past ±180 across the antimeridian). */
const ARCS = new Map();
function arc(a, b) {
  const key = `${a.lat},${a.lon},${b.lat},${b.lon}`; if (ARCS.has(key)) return ARCS.get(key);
  const n = Math.max(12, Math.min(160, Math.round(gcKm(a, b) / 90))), pts = [];
  for (let i = 0; i <= n; i++) { const p = gcAt(a, b, i / n); if (pts.length) { const pl = pts[pts.length - 1][1]; while (p[1] - pl > 180) p[1] -= 360; while (p[1] - pl < -180) p[1] += 360; } pts.push(p); }
  ARCS.set(key, pts); return pts;
}
const bearing = (p, q) => { const y = Math.sin((q[1] - p[1]) * RAD) * Math.cos(q[0] * RAD), x = Math.cos(p[0] * RAD) * Math.sin(q[0] * RAD) - Math.sin(p[0] * RAD) * Math.cos(q[0] * RAD) * Math.cos((q[1] - p[1]) * RAD); return (Math.atan2(y, x) / RAD + 360) % 360; };

/* ================= time ================= */
const DEVICE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const T = s => (s ? Date.parse(s) : NaN);
const fin = (...v) => v.find(x => isFinite(x));
const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
const now = () => Date.now();
/* Building an Intl.DateTimeFormat is slow (much slower than using one), and the list, map and analytics format
   thousands of dates, so formatters are made once per locale and options and kept. Offsets are memoised too. */
const DTF = new Map();
const dtf = (loc, o) => { const k = loc + JSON.stringify(o); let f = DTF.get(k); if (!f) { f = new Intl.DateTimeFormat(loc, o); DTF.set(k, f); } return f; };
const TZO = new Map();
function tzOffset(ts, tz) {
  const k = tz + '|' + Math.floor(ts / 1000); let v = TZO.get(k); if (v !== undefined) return v;
  try {
    const p = Object.fromEntries(dtf('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(ts).map(x => [x.type, x.value]));
    v = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000;
  } catch { v = 0; }
  if (TZO.size > 20000) TZO.clear();
  TZO.set(k, v); return v;
}
/* Local wall time at an airport ("2026-12-03", "19:40") to a UTC timestamp. */
function zoned(date, time, tz) {
  const [y, m, d] = date.split('-').map(Number), [h, mi] = (time || '12:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - tzOffset(guess, tz || 'UTC'); const o2 = tzOffset(t, tz || 'UTC'); if (guess - o2 !== t) t = guess - o2;
  return t;
}
const iso = ms => (isFinite(ms) ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z') : null);
const localParts = (ms, tz) => { const d = new Date(ms + tzOffset(ms, tz || 'UTC')); return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) }; };
function fmtTime(ms, tz) {
  if (!isFinite(ms)) return '--:--';
  const o = { timeZone: tz || undefined, hour: PREF.clock === '12' ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: PREF.clock === '12' ? 'h12' : 'h23' };
  try { return dtf('en-US', o).format(ms).replace(/\s?([AP])M$/, (_, a) => a.toLowerCase() + 'm'); } catch { return '--:--'; }
}
const fmtDate = (ms, tz, o = { weekday: 'short', day: 'numeric', month: 'short' }) => { try { return dtf('en-GB', { timeZone: tz || undefined, ...o }).format(ms); } catch { return ''; } };
const tzName = (ms, tz) => { try { return dtf('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(ms).find(p => p.type === 'timeZoneName')?.value || ''; } catch { return ''; } };
const otherTz = (ms, tz) => tz && tz !== DEVICE_TZ && tzOffset(ms, tz) !== tzOffset(ms, DEVICE_TZ);
function dur(min, short) {
  if (!isFinite(min)) return '';
  min = Math.round(Math.abs(min)); const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  if (d >= 2 && !short) return `${d} days`;
  if (d) return `${d} d ${h} h`;
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}
const nf = new Intl.NumberFormat('en-US');
const fmtNum = n => nf.format(Math.round(n || 0));
const kmOrMi = km => (PREF.units === 'mi' ? km * 0.621371 : km);
const unit = () => PREF.units;
const fmtDist = km => (isFinite(km) && km > 0 ? `${fmtNum(kmOrMi(km))} ${unit()}` : '');

/* ================= flights ================= */
let FLIGHTS = [], CONFIG = LSJ.get('fv:c:config', { liveStatus: false }), LIVE = {}, SHARED = null;
const airlineName = f => f.airline?.name || '';
const codeOf = a => a?.iata || a?.icao || '???';
const cityOf = a => a?.city || a?.name || '';
const prettyNo = n => String(n || '').replace(/^([A-Z0-9]{2})(\d)/, '$1 $2');
const distOf = f => f.distance_km || (okPt(f.from) && okPt(f.to) ? gcKm(f.from, f.to) : 0);
const blockMin = f => (isFinite(T(f.sched_arr) - T(f.sched_dep)) ? (T(f.sched_arr) - T(f.sched_dep)) / MIN : f.duration_min || (distOf(f) ? distOf(f) / 800 * 60 + 30 : NaN));
const schedDep = f => fin(T(f.sched_dep), f.date ? zoned(f.date, '12:00', f.from?.tz) : NaN);
const depT = f => fin(T(f.act_dep), T(f.est_dep), schedDep(f));
const schedArr = f => fin(T(f.sched_arr), schedDep(f) + (blockMin(f) || 0) * MIN);
const arrT = f => fin(T(f.act_arr), T(f.est_arr), isFinite(T(f.est_dep)) || isFinite(T(f.act_dep)) ? depT(f) + (blockMin(f) || 0) * MIN : NaN, schedArr(f));
const cancelled = f => f.status === 'cancelled';
/* How long the flight is: wheels-off to wheels-on as best known (actual, estimated or scheduled), in minutes. */
const flightLen = f => { const m = (arrT(f) - depT(f)) / MIN; return isFinite(m) && m > 0 && m < 24 * 60 ? Math.round(m) : 0; };
const boardT = f => depT(f) - 40 * MIN;
function phase(f, t = now()) {
  if (cancelled(f)) return 'cancelled';
  if (/^(landed|arrived)$/.test(f.status) || isFinite(T(f.act_arr))) return 'landed';
  if (/^(departed|en-route)$/.test(f.status) && t < arrT(f) + 3 * HOUR) return 'air';
  if (t < boardT(f)) return 'before';
  if (t < depT(f)) return 'boarding';
  if (t < arrT(f)) return 'air';
  return 'landed';
}
const isUpcoming = (f, t = now()) => !cancelled(f) ? arrT(f) + HOUR > t : depT(f) > t;
const flown = f => !cancelled(f) && depT(f) <= now();
const sortFlights = () => { FLIGHTS.forEach(FlightLive.saneTimes); FLIGHTS.sort((a, b) => depT(a) - depT(b)); }; // impossible estimates dropped (server/live.js)
const depDelay = f => (isFinite(T(f.sched_dep)) ? (fin(T(f.act_dep), T(f.est_dep)) - T(f.sched_dep)) / MIN : NaN);
const arrDelay = f => (isFinite(T(f.sched_arr)) ? (fin(T(f.act_arr), T(f.est_arr)) - T(f.sched_arr)) / MIN : NaN);

/* Status pill: always words, the colour only repeats them. */
function status(f) {
  const ph = phase(f), dd = depDelay(f), ad = arrDelay(f);
  if (f.status === 'cancelled') return { k: 'bad', t: 'Cancelled' };
  if (f.status === 'diverted') return { k: 'bad', t: f.diverted_to ? `Diverted to ${codeOf(f.diverted_to)}` : 'Diverted' };
  if (ph === 'landed') return isFinite(ad) && ad >= 15 ? { k: 'late', t: `Landed ${dur(ad)} late` } : { k: 'done', t: 'Landed' };
  if (ph === 'air') return { k: 'air', t: 'In the air' };
  if (isFinite(dd) && dd >= 15) return { k: 'late', t: `Delayed ${dur(dd)}` };
  if (ph === 'boarding') return { k: 'ok', t: 'Boarding' };
  if (isFinite(T(f.est_dep)) || f.status === 'scheduled' && CONFIG.liveStatus && depT(f) - now() < DAY) return { k: 'ok', t: 'On time' };
  return { k: 'sched', t: 'Scheduled' };
}
const pill = f => { const s = status(f); return `<span class="pill ${s.k}"><i aria-hidden="true"></i>${esc(s.t)}</span>`; };

/* The live line: "Departs in 3 h 20 min", "Boarding at 14:05", "In the air · lands in 2 h 11 min", "Landed 12 min early". */
function countdown(f, t = now()) {
  const ph = phase(f, t), tz = f.from?.tz;
  if (ph === 'cancelled') return { main: 'Cancelled', sub: '' };
  if (ph === 'before') {
    const d = depT(f) - t;
    if (d > 2 * DAY) return { main: `Departs in ${Math.round(d / DAY)} days`, sub: `${fmtDate(depT(f), tz, { weekday: 'long' })} at ${fmtTime(depT(f), tz)}` };
    if (d > 20 * HOUR) return { main: `Departs tomorrow at ${fmtTime(depT(f), tz)}`, sub: `Boarding at ${fmtTime(boardT(f), tz)}` };
    return { main: `Departs in ${dur(d / MIN)}`, sub: `Boarding at ${fmtTime(boardT(f), tz)}` };
  }
  if (ph === 'boarding') return { main: `Boarding · departs in ${dur(Math.max(1, (depT(f) - t) / MIN))}`, sub: f.dep_gate ? `Gate ${f.dep_gate}` : `Departs at ${fmtTime(depT(f), tz)}` };
  if (ph === 'air') { const l = arrT(f) - t; return { main: l > 0 ? `In the air · lands in ${dur(l / MIN)}` : 'In the air · landing', sub: `Lands at ${fmtTime(arrT(f), f.to?.tz)} local` }; }
  const ad = arrDelay(f), ago = t - arrT(f);
  const main = isFinite(ad) ? (Math.abs(ad) < 5 ? 'Landed on time' : ad < 0 ? `Landed ${dur(-ad)} early` : `Landed ${dur(ad)} late`) : `Landed ${ago < DAY ? dur(ago / MIN) + ' ago' : fmtDate(arrT(f), f.to?.tz, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return { main, sub: f.baggage ? `Bags on belt ${f.baggage}` : '' };
}

/* On the pass the pill already says "In the air" or "Boarding". */
const shortCd = s => s.replace(/^In the air · l/, 'L').replace(/^Boarding · d/, 'D');

/* ================= state & boot ================= */
let TAB = LS.get('fv:tab') || 'up', DETAIL = null, MAP_READY = false;
const desktop = () => matchMedia('(min-width: 900px)').matches;
const cache = () => LSJ.set('fv:c:flights', FLIGHTS);

async function startApp() {
  const app = $('#app'); app.hidden = false;
  const me = session();
  const tbLink = $('#tbLink'); tbLink.href = HOSTED ? '/travel/tripbook/' : TB_SERVER + '/'; tbLink.onclick = e => { if (NATIVE) { e.preventDefault(); postNative({ type: 'openTripBook' }); } };
  $('#meBtn').innerHTML = `<span class="av">${esc(initials(me.name || me.email))}</span>`;
  loadTbAccount();
  FLIGHTS = LSJ.get('fv:c:flights', null) || []; sortFlights();
  const firstLoad = !LS.get('fv:c:flights');
  initMap(); initPanel();
  if (desktop() && TAB === 'passport') showGlobe();
  if (firstLoad) $('#panelBody').innerHTML = '<div class="loading" aria-live="polite"><span></span>Loading your flights…</div>';
  else render();
  apiFetch('/api/config').then(c => { CONFIG = c; LSJ.set('fv:c:config', c); }).catch(() => {});
  postNative({ type: 'push' }); // the iPhone app answers with window.fvPushToken(token) when notifications are allowed
  await loadFlights(true);
  const id = new URLSearchParams(location.search).get('flight'); if (id && FLIGHTS.some(f => f.id === id)) openDetail(id, { replace: true });
  else setTimeout(agentsIntro, 800);
  startSocial();
  setInterval(tick, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resumed(); else HIDDEN_AT = HIDDEN_AT || Date.now(); });
  tick(true);
}
async function loadFlights(fit) {
  try { FLIGHTS = (await apiFetch('/api/flights')).flights || []; sortFlights(); cache(); }
  catch (e) { if (!LS.get('fv:c:flights')) FLIGHTS = []; toast(e.message); }
  render(); if (fit) fitView(); sendReminders();
}
function render() { drawMap(); if (DETAIL) renderDetail(); else renderTab(); }

/* ================= map ================= */
let map, mapLoaded = false, MARKERS = [], HIT = new Map();
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
/* Basemap: a satellite globe in MapLibre GL. Imagery is EOX's Sentinel-2 cloudless mosaic (free, keyless, CC BY-NC-SA,
   fine for this non-commercial app); country borders and names come from OpenFreeMap's OpenStreetMap vector tiles (free,
   keyless). Everything the map fetches goes through Cache Storage ('fv-tiles') so places already seen draw offline. */
const IMAGERY = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg';
// OpenFreeMap's tile index brings its own credit (OpenFreeMap, OpenMapTiles, OpenStreetMap).
const TILE_CREDIT = '<a href="https://s2maps.eu">Sentinel-2 cloudless 2024</a> by EOX (Copernicus Sentinel data 2024)';
const cached = u => 'fvc://' + u.replace(/^https:\/\//, '');
function cacheProtocol() {
  // Tiles, fonts and the tile index load through here: tiles cache-first, the (versioned) tile index network-first.
  maplibregl.addProtocol('fvc', async (params, ctl) => {
    const url = 'https://' + params.url.slice(6), index = params.type === 'json';
    let c = null, r; try { c = await caches.open('fv-tiles'); } catch {}
    if (!index && c) r = await c.match(url).catch(() => null);
    if (!r) {
      try { r = await fetch(url, { signal: ctl.signal, referrerPolicy: 'strict-origin-when-cross-origin' }); if (r.ok && c) c.put(url, r.clone()).catch(() => {}); }
      catch (e) { r = index && c && await c.match(url).catch(() => null); if (!r) throw e; }
    }
    if (r.status === 204) return { data: new ArrayBuffer(0) };
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    if (!index) return { data: await r.arrayBuffer() };
    const j = await r.json(); if (Array.isArray(j.tiles)) j.tiles = j.tiles.map(cached);
    return { data: j };
  });
}
const SPACE = { 'sky-color': '#0b1a33', 'horizon-color': '#6f8fc0', 'fog-color': '#cfe0f5', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.5, 'fog-ground-blend': 0.85, 'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0] };
function mapStyle() {
  const label = { 'text-color': 'rgba(255,255,255,.82)', 'text-halo-color': 'rgba(0,0,0,.55)', 'text-halo-width': 1.2, 'text-halo-blur': 0.5 };
  const country = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
  const empty = { type: 'geojson', data: { type: 'FeatureCollection', features: [] } };
  return {
    version: 8, projection: { type: 'globe' }, sky: SPACE,
    glyphs: cached('tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'),
    sources: {
      sat: { type: 'raster', tiles: [cached(IMAGERY)], tileSize: 256, maxzoom: 14, attribution: TILE_CREDIT },
      osm: { type: 'vector', url: cached('tiles.openfreemap.org/planet') },
      lines: empty, aps: empty, hit: empty,
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': '#14283c' } }, // deep ocean, under tiles still loading
      { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-saturation': -0.18, 'raster-contrast': 0.06, 'raster-brightness-max': 0.9, 'raster-fade-duration': 200 } },
      { id: 'borders', type: 'line', source: 'osm', 'source-layer': 'boundary', filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1]], paint: { 'line-color': 'rgba(255,255,255,.38)', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, .5, 6, 1.1] } },
      { id: 'countries', type: 'symbol', source: 'osm', 'source-layer': 'place', minzoom: 2, maxzoom: 7, filter: ['all', ['==', ['get', 'class'], 'country'], ['<=', ['get', 'rank'], ['step', ['zoom'], 1, 3, 2, 4, 4]]],
        layout: { 'text-field': country, 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 2, 10, 6, 14], 'text-transform': 'uppercase', 'text-letter-spacing': 0.14, 'text-max-width': 7 }, paint: { ...label, 'text-color': 'rgba(255,255,255,.62)' } },
      { id: 'cities', type: 'symbol', source: 'osm', 'source-layer': 'place', minzoom: 5, filter: ['==', ['get', 'class'], 'city'],
        layout: { 'text-field': country, 'text-font': ['Noto Sans Regular'], 'text-size': 11.5, 'text-max-width': 8 }, paint: label },
      // Flights: one layer per line style, each feature carrying its colour, width and opacity.
      ...['solid', 'dot', 'dash'].map(k => ({ id: 'l-' + k, type: 'line', source: 'lines', filter: ['==', ['get', 'k'], k],
        layout: { 'line-cap': k === 'dash' ? 'butt' : 'round', 'line-join': 'round', 'line-sort-key': ['get', 'z'] },
        paint: { 'line-color': ['get', 'c'], 'line-width': ['get', 'w'], 'line-opacity': ['get', 'o'], ...(k === 'dot' ? { 'line-dasharray': [0, 2.6] } : k === 'dash' ? { 'line-dasharray': [2.4, 2.4] } : {}) } })),
      { id: 'aps', type: 'circle', source: 'aps', paint: { 'circle-radius': ['get', 'r'], 'circle-color': ['get', 'f'], 'circle-stroke-color': ['get', 'c'], 'circle-stroke-width': ['get', 'w'], 'circle-stroke-opacity': ['get', 'o'], 'circle-pitch-alignment': 'map' } },
      { id: 'hit', type: 'line', source: 'hit', layout: { 'line-cap': 'round' }, paint: { 'line-width': 18, 'line-color': '#000', 'line-opacity': 0.001 } },
    ],
  };
}
/* iOS can take a map's WebGL drawing surface away while the app is in the background. Apple Maps and the globe both
   draw with WebGL; a surface that is lost leaves a map that no longer draws or answers, so it is noted here (the event
   doesn't bubble, so the listener captures it on its way down to whichever canvas it is for) and resumed() rebuilds
   the map. */
let MAP_LOST = false;
function watchMapSurface() {
  if (watchMapSurface.on) return; watchMapSurface.on = true;
  $('#map').addEventListener('webglcontextlost', () => { MAP_LOST = true; }, true);
}
function initMap() {
  watchMapSurface();
  if (map || MK || MK_STATE === 'loading') return;
  if (mapPref() === 'apple' && !new URLSearchParams(location.search).get('share')) return initAppleMap();
  initGlobe();
}
function initGlobe() {
  if (map) return;
  if (typeof maplibregl === 'undefined') { $('#map').innerHTML = '<p class="map-off">The map needs one online visit first.</p>'; return; }
  cacheProtocol();
  map = new maplibregl.Map({ container: 'map', style: mapStyle(), center: [10, 28], zoom: desktop() ? 1.6 : 1.1, minZoom: -1, maxZoom: 12, maxPitch: 0,
    attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, touchPitch: false, fadeDuration: 150, renderWorldCopies: false });
  map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
  // iOS can drop the map's WebGL context while the app is in the background, which leaves a blank map on return.
  // Let MapLibre restore it, and if it is still lost when the page is visible again, build the map afresh.
  map.getCanvas().addEventListener('webglcontextlost', e => e.preventDefault());
  if (!initGlobe.watching) { initGlobe.watching = true; document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !map) return;
    const c = map.getCanvas(), gl = c.getContext('webgl2') || c.getContext('webgl');
    if (gl?.isContextLost()) switchMap();
  }); }
  map.on('load', () => { mapLoaded = true; drawMap(); fitView(false); $('#map .maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); });
  map.on('click', 'hit', e => { e.preventDefault(); const id = e.features?.[0]?.properties?.id; if (id) openDetail(id); });
  map.on('click', e => { if (!e.defaultPrevented && !SHARED) showGlobe(); });
  map.on('mouseenter', 'hit', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'hit', () => { map.getCanvas().style.cursor = ''; });
  MAP_READY = true;
  window.onThemeChange = () => drawMap();
}
/* ================= Apple Maps (MapKit JS) =================
   Settings > Map picks Apple Maps (the default) or the satellite globe. Apple Maps needs a token from our server
   (/api/mapkit-token, signed with a MapKit key); until the server has one, or if MapKit can't load, the globe is
   used instead and Settings says why. The drawing pass (D) is the same for both; only the hand-over differs. */
let MK = null, MK_STATE = '', MK_SEL = 0, MK_AUTH = false;
const mapPref = () => LS.get('fv:map') || 'apple';
function loadMapKit() {
  if (window.mapkit?.Map) return Promise.resolve();
  return new Promise((res, rej) => {
    window.__fvMapKit = () => res();
    const s = document.createElement('script');
    s.src = 'https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js'; s.crossOrigin = 'anonymous';
    s.dataset.libraries = 'map,annotations,overlays'; s.dataset.callback = '__fvMapKit';
    s.onerror = () => rej(new Error('MapKit did not load'));
    document.head.appendChild(s);
  });
}
async function initAppleMap() {
  MK_STATE = 'loading';
  const fail = why => { if (MK_STATE === 'failed') return; MK_STATE = 'failed'; MK_WHY = why; try { MK?.destroy(); } catch {} MK = null; $('#map').innerHTML = ''; initGlobe(); };
  try {
    // Neither the token nor Apple's script may hang the map: a phone just back from the background can take a while to
    // get its network back, and a request that never ends would leave the map loading for good. After 12 s the globe
    // takes over; the next return to the app tries Apple Maps again (resumed).
    const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('unavailable')), ms))]);
    const tok = await timeout(apiFetch('/api/mapkit-token', { noSignOut: true }).catch(e => { throw new Error(e.status === 404 ? 'not set up' : 'unavailable'); }), 12000);
    await timeout(loadMapKit(), 12000);
    if (!initAppleMap.done) {
      initAppleMap.done = true;
      mapkit.init({ authorizationCallback: done => { if (tok.token && !initAppleMap.used) { initAppleMap.used = true; return done(tok.token); } apiFetch('/api/mapkit-token', { noSignOut: true }).then(r => done(r.token)).catch(() => done('')); } });
      // Until Apple accepts the key, any MapKit error means falling back to the globe.
      mapkit.addEventListener('configuration-change', e => { if (e.status === 'Initialized' || e.status === 'Refreshed') MK_AUTH = true; });
      mapkit.addEventListener('error', e => { console.warn('MapKit', e.status); if (!MK_AUTH) fail(e.status === 'Unauthorized' ? 'key rejected' : 'unavailable'); });
    }
    if (MK_STATE === 'failed') return;
    MK = new mapkit.Map($('#map'), {
      mapType: mapkit.Map.MapTypes.Hybrid, showsCompass: mapkit.FeatureVisibility.Hidden, showsScale: mapkit.FeatureVisibility.Hidden,
      showsZoomControl: false, showsMapTypeControl: false, showsUserLocationControl: false, isRotationEnabled: false, showsPointsOfInterest: false,
      region: new mapkit.CoordinateRegion(new mapkit.Coordinate(28, 10), new mapkit.CoordinateSpan(140, 300)),
    });
    MK.addEventListener('select', e => {
      MK_SEL = performance.now();
      const d = e.overlay?.data || e.annotation?.data;
      if (e.overlay) MK.selectedOverlay = null; if (e.annotation) MK.selectedAnnotation = null;
      if (d?.id) openDetail(d.id); else d?.onClick?.();
    });
    // A tap on the map itself (not on a route or a marker) puts the cards away, as with the globe.
    MK.addEventListener('single-tap', () => setTimeout(() => { if (performance.now() - MK_SEL > 300 && !SHARED) showGlobe(); }, 60));
    MK_STATE = 'ready'; mapLoaded = true; MAP_READY = true;
    drawMap(); fitView(false);
  } catch (e) { fail(e.message); }
}
let MK_WHY = '';
const wrapLon = l => ((l + 540) % 360) - 180;
/* Lines arrive with continuous longitudes (they may run past ±180); MapKit wants them split at the date line. */
function mkSegments(coords) {
  const out = []; let cur = [];
  coords.forEach(([lo, la], i) => {
    if (i && Math.abs(wrapLon(lo) - wrapLon(coords[i - 1][0])) > 180) { out.push(cur); cur = []; }
    cur.push(new mapkit.Coordinate(la, wrapLon(lo)));
  });
  if (cur.length) out.push(cur);
  return out.filter(s => s.length > 1);
}
function mkDraw(d) {
  MK.removeOverlays(MK.overlays); MK.removeAnnotations(MK.annotations);
  const ov = [], an = [];
  // Routes are tapped on their own line (MapKit draws even near-transparent "hit" lines), matched by their points.
  const key = c => c.length ? `${c[0]}|${c.at(-1)}` : '', ids = new Map(d.hit.map(f => [key(f.geometry.coordinates), f.properties.id]));
  for (const f of d.lines) {
    const p = f.properties, dash = p.k === 'dot' ? [0.01, p.w * 2.6] : p.k === 'dash' ? [p.w * 2.4, p.w * 2.4] : [], id = ids.get(key(f.geometry.coordinates));
    const style = new mapkit.Style({ strokeColor: p.c, strokeOpacity: p.o, lineWidth: p.w, lineCap: p.k === 'dash' ? 'butt' : 'round', lineJoin: 'round', lineDash: dash });
    mkSegments(f.geometry.coordinates).forEach(s => ov.push(new mapkit.PolylineOverlay(s, id ? { style, data: { id }, selectedStyle: style } : { style, enabled: false })));
  }
  // Annotations are placed by their bottom centre, so each is a 0 × 0 anchor with its content centred on it.
  const anchor = inner => { const a = document.createElement('div'); a.style.cssText = 'position:relative;width:0;height:0;overflow:visible'; inner.style.position = 'absolute'; inner.style.left = '0'; inner.style.top = '0'; inner.style.transform = 'translate(-50%,-50%)'; a.appendChild(inner); return a; };
  const opts = { calloutEnabled: false, enabled: false, displayPriority: mapkit.Annotation.DisplayPriority.Required, collisionMode: mapkit.Annotation.CollisionMode.None };
  for (const f of d.aps) {
    const p = f.properties, size = Math.round((p.r + p.w) * 2), el = document.createElement('div');
    el.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;box-sizing:border-box;background:${p.f};border:${p.w}px solid ${p.c};opacity:${p.o}`;
    an.push(new mapkit.Annotation(new mapkit.Coordinate(f.geometry.coordinates[1], wrapLon(f.geometry.coordinates[0])), () => anchor(el), opts));
  }
  for (const m of d.markers) {
    if (m.onClick) m.el.addEventListener('click', () => { MK_SEL = performance.now(); });
    an.push(new mapkit.Annotation(new mapkit.Coordinate(m.lat, wrapLon(m.lon)), () => anchor(m.el), { ...opts, title: m.title || '' }));
  }
  MK.addOverlays(ov); MK.addAnnotations(an);
}
/* Fit the points (continuous longitudes) in the space the card leaves. */
function mkFit(pts, padding, animate, sel) {
  MK.padding = new mapkit.Padding(padding.top, padding.right, padding.bottom, padding.left);
  if (!pts.length) return MK.setRegionAnimated(new mapkit.CoordinateRegion(new mapkit.Coordinate(28, 10), new mapkit.CoordinateSpan(140, 300)), animate);
  const la = pts.map(p => p[0]), lo = pts.map(p => p[1]);
  const n = Math.max(...la), s = Math.min(...la), e = Math.max(...lo), w = Math.min(...lo);
  const latSpan = Math.min(170, Math.max(sel ? 1.5 : 4, (n - s) * 1.15)), lonSpan = Math.min(360, Math.max(sel ? 1.5 : 4, (e - w) * 1.15));
  MK.setRegionAnimated(new mapkit.CoordinateRegion(new mapkit.Coordinate((n + s) / 2, wrapLon((e + w) / 2)), new mapkit.CoordinateSpan(latSpan, lonSpan)), animate);
}
/* Switch providers in place (from Settings). */
function switchMap() {
  try { MK?.destroy(); } catch {} MK = null;
  try { map?.remove(); } catch {} map = null;
  mapLoaded = false; MARKERS = []; MK_STATE = ''; MK_WHY = ''; MAP_LOST = false; $('#map').innerHTML = '';
  initMap();
}

/* A drawing pass collects lines, airport dots and HTML markers, then hands them to the map in one go. */
let D = null;
const LL = pts => pts.map(p => [p[1], p[0]]);
function line(pts, opt) { D.lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: LL(pts) }, properties: { k: opt.dashArray ? (/^0\.1/.test(opt.dashArray) ? 'dot' : 'dash') : 'solid', c: opt.color, w: opt.weight, o: opt.opacity ?? 1, z: D.lines.length } }); }
function hitLine(pts, id) { D.hit.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: LL(pts) }, properties: { id } }); }
function dot(a, o) { D.aps.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [a.lon, a.lat] }, properties: { r: o.radius, c: o.color, w: o.weight, f: o.fillColor, o: o.opacity ?? 1 } }); }
function pin(lat, lon, html, { size = 0, title, onClick, z = 0 } = {}) {
  const el = document.createElement('div'); el.style.cssText = `width:${size}px;height:${size}px;z-index:${z}`; el.innerHTML = html;
  if (title) { el.title = title; el.setAttribute('aria-label', title); }
  if (onClick) { el.style.cursor = 'pointer'; el.addEventListener('click', e => { e.stopPropagation(); onClick(); }); }
  D.markers.push({ lat, lon, el, size, title, onClick });
}
const apLabel = a => pin(a.lat, a.lon, `<span class="ap-label">${esc(codeOf(a))}</span>`, { z: 1 });
/* Where a flight in the air is: its live position when there is one, else estimated from the clock along the arc. */
function planeAt(f) {
  const live = LIVE[f.id];
  const pts = arc(f.from, f.to);
  if (live && isFinite(live.lat)) {
    let lon = live.lon; const ref = pts[Math.round(pts.length / 2)][1]; while (lon - ref > 180) lon -= 360; while (lon - ref < -180) lon += 360;
    return { lat: live.lat, lon, hdg: isFinite(live.track) ? live.track : null, live: true };
  }
  const fr = Math.max(0, Math.min(1, (now() - depT(f)) / (arrT(f) - depT(f) || 1)));
  const p = gcAt(f.from, f.to, fr), q = gcAt(f.from, f.to, Math.min(1, fr + 0.01));
  const ref = pts[Math.round(fr * (pts.length - 1))][1]; let lon = p[1]; while (lon - ref > 180) lon -= 360; while (lon - ref < -180) lon += 360;
  return { lat: p[0], lon, hdg: bearing(p, q), fr };
}
function drawMap() {
  if (!(MK || (map && mapLoaded))) return;
  D = { lines: [], aps: [], hit: [], markers: [] };
  // Over satellite imagery the "ink" lines are light, whatever the theme.
  const accent = cssVar('--accent-map') || cssVar('--accent'), ink = cssVar('--map-ink') || '#fff', ground = cssVar('--map-dot') || cssVar('--ground');
  const list = SHARED ? FLIGHTS : FLIGHTS.filter(f => okPt(f.from) && okPt(f.to));
  const sel = DETAIL && (list.find(f => f.id === DETAIL) || friendFlight(DETAIL));
  const focusUp = !sel && TAB === 'up', focusPast = !sel && TAB === 'past';
  const visits = new Map(), upAp = new Set(), nextUp = list.find(f => isUpcoming(f) && !cancelled(f));
  // Past first, so upcoming arcs sit on top.
  const order = [...list].sort((a, b) => (isUpcoming(a) - isUpcoming(b)) || depT(a) - depT(b));
  for (const f of order) {
    if (!okPt(f.from) || !okPt(f.to)) continue;
    const pts = arc(f.from, f.to), ph = phase(f), up = isUpcoming(f) && !cancelled(f), mine = sel && sel.id === f.id;
    for (const a of [f.from, f.to]) { const k = codeOf(a); const v = visits.get(k) || { a, n: 0 }; v.n++; visits.set(k, v); if ((!sel && f === nextUp) || mine) upAp.add(k); }
    if (cancelled(f) && !mine) continue;
    const dim = sel ? !mine : (focusPast && up) || (focusUp && !up && TAB === 'up' && false);
    if (ph === 'air' && !dim) {
      const pos = planeAt(f), fr = pos.fr ?? Math.max(0, Math.min(1, (now() - depT(f)) / (arrT(f) - depT(f) || 1))), cut = Math.max(1, Math.round(fr * (pts.length - 1)));
      line(pts.slice(0, cut + 1), { color: accent, weight: mine ? 3.5 : 2.5, opacity: 1 });
      line(pts.slice(cut), { color: accent, weight: mine ? 4 : 3.2, opacity: .95, dashArray: '0.1 9' });
      pin(pos.lat, pos.lon, `<div class="plane${pos.live ? ' live' : ''}" style="--hdg:${(pos.hdg ?? bearing(pts[0], pts[pts.length - 1])).toFixed(0)}deg">${ic('jet')}</div>`, { size: 34, z: 3, title: `${prettyNo(f.number) || 'Flight'} ${codeOf(f.from)} to ${codeOf(f.to)}`, onClick: () => openDetail(f.id) });
    } else if (up) {
      line(pts, { color: accent, weight: mine ? 4.2 : 3.4, opacity: dim ? .3 : 1, dashArray: '0.1 9' });
    } else {
      line(pts, { color: mine ? accent : ink, weight: mine ? 3 : 1.4, opacity: mine ? 1 : dim ? .18 : focusPast ? .75 : .5 });
    }
    if (!SHARED) hitLine(pts, f.id);
  }
  // The open flight's inbound aircraft, while it is in the air: its route in thin ink and the plane in ink.
  const inb = sel && INBOUND[sel.id]?.data;
  if (inb?.state === 'known' && inb.airborne) {
    const p = inboundPos(inb);
    if (p) {
      line(p.pts, { color: ink, weight: 1.8, opacity: .75, dashArray: '0.1 7' });
      const ib = inb.inbound;
      pin(p.lat, p.lon, `<div class="plane inbound" style="--hdg:${(p.hdg ?? bearing(p.pts[0], p.pts[p.pts.length - 1])).toFixed(0)}deg">${ic('jet')}</div>`, { size: 30, z: 2, title: `Your plane: ${prettyNo(ib.number)} from ${codeOf(ib.from)}` });
      const k = codeOf(ib.from); if (!visits.has(k)) visits.set(k, { a: ib.from, n: 0 });
    }
  }
  for (const [k, v] of visits) {
    const r = 3 + Math.min(6, Math.sqrt(v.n) * 1.3), hot = upAp.has(k);
    dot(v.a, { radius: r, color: hot ? accent : ink, weight: hot ? 2 : 1.4, fillColor: ground, opacity: hot ? 1 : .8 });
    if (hot) apLabel(v.a);
  }
  if (!SHARED) drawFriends(sel);
  const fc = features => ({ type: 'FeatureCollection', features });
  if (MK) { mkDraw(D); D = null; return; }
  map.getSource('lines').setData(fc(D.lines)); map.getSource('aps').setData(fc(D.aps)); map.getSource('hit').setData(fc(D.hit));
  MARKERS.forEach(m => m.remove()); MARKERS = D.markers.map(m => new maplibregl.Marker({ element: m.el, anchor: 'center' }).setLngLat([m.lon, m.lat]).addTo(map));
  D = null;
}
/* Fit the map to what the panel is about, leaving room for the panel. */
function fitView(animate = true) {
  if (!map && !MK) return;
  const sel = DETAIL && flightById(DETAIL);
  let fl = sel ? [sel] : TAB === 'up' ? [...FLIGHTS, ...FFLIGHTS].filter(f => isUpcoming(f) && !cancelled(f)) : TAB === 'past' ? FLIGHTS.filter(f => !isUpcoming(f)) : FLIGHTS;
  if (!fl.length) fl = FLIGHTS;
  const pts = fl.filter(f => okPt(f.from) && okPt(f.to)).flatMap(f => arc(f.from, f.to));
  const inb = sel && INBOUND[sel.id]?.data; if (inb?.state === 'known' && inb.airborne && okPt(inb.inbound.from)) pts.push([inb.inbound.from.lat, inb.inbound.from.lon]);
  if (map) map.resize();
  const padding = desktop() ? { left: (GLOBE ? $('#seg').getBoundingClientRect().right : $('#panel').getBoundingClientRect().right) + 40, top: 90, right: 80, bottom: 50 }
    : { left: 28, top: 80 + safeTop(), right: 28, bottom: panelShown() + 28 };
  if (MK) return mkFit(pts, padding, animate, sel);
  const opts = { padding, duration: animate ? 900 : 0, essential: true };
  if (!pts.length) return map.easeTo({ center: [10, 28], zoom: desktop() ? 1.6 : 1.1, ...opts });
  // Centre on the points' middle on the sphere and size the globe so the farthest point fits the space beside the
  // panel: a point θ from the centre sits R·sin θ from it on screen (the whole globe once θ passes 90°). MapLibre's
  // globe radius is worldSize / 2π, scaled by 1 / cos(centre latitude) to match Mercator, which the zoom undoes.
  let x = 0, y = 0, z = 0;
  const v = pts.map(([la, lo]) => { const p = la * RAD, l = lo * RAD, q = [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)]; x += q[0]; y += q[1]; z += q[2]; return q; });
  const len = Math.hypot(x, y, z) || 1, c = [x / len, y / len, z / len];
  const th = Math.max(...v.map(q => Math.acos(Math.max(-1, Math.min(1, q[0] * c[0] + q[1] * c[1] + q[2] * c[2])))));
  const clon = Math.atan2(c[1], c[0]) / RAD, clat = Math.asin(c[2]) / RAD;
  const W = map.getContainer().clientWidth - padding.left - padding.right, H = map.getContainer().clientHeight - padding.top - padding.bottom;
  const R = Math.max(40, Math.min(W, H) / 2 * 0.9) / (th >= Math.PI / 2 ? 1 : Math.max(Math.sin(th), 1e-3));
  const zoom = Math.log2(R * 2 * Math.PI * Math.cos(clat * RAD) / 512);
  map.flyTo({ center: [clon, clat], zoom: Math.max(-1, Math.min(sel ? 7 : 6, zoom)), ...opts });
}
const safeTop = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0;

/* ================= panel: a card over the map, above a glass tab bar (phones) or beside a glass rail (desktop) =================
   The card opens compact ("card": the next flight, the latest flights, or the analytics headline) and pulls up to "full"
   to scroll through everything. A flight's detail adds a half-height stop. */
const TABS = ['up', 'past', 'passport'], TAB_NAMES = { up: 'Upcoming', past: 'Past', passport: 'Analytics' };
let detent = 'card', CARD_H = 0, HAS_MORE = false;
const panelBottom = () => parseFloat(getComputedStyle($('#panel')).bottom) || 0;
const panelTop = () => (desktop() ? $('#panel').offsetTop : 66 + safeTop());
const panelHeights = () => {
  const full = Math.max(160, innerHeight - panelTop() - (desktop() ? 16 : panelBottom()));
  return { card: Math.min(full, DETAIL ? Math.min(196, full * .4) : CARD_H || full * .45), half: Math.round(Math.min(full, innerHeight * .5)), full };
};
const detents = () => (DETAIL ? (desktop() ? ['full'] : ['card', 'half', 'full']) : HAS_MORE ? ['card', 'full'] : ['card']);
// The height the card is settling at (mid-animation, its box is still the old height).
const panelShown = () => (desktop() ? 0 : GLOBE ? (parseFloat(getComputedStyle($('#seg')).bottom) || 0) + $('#seg').offsetHeight : (parseFloat($('#panel').style.height) || $('#panel').getBoundingClientRect().height) + panelBottom());
function setDetent(d, anim = true) {
  if (!detents().includes(d)) d = detents()[0];
  if (d === 'full' && REST_FILL) flushRest();
  detent = d; const p = $('#panel'); p.dataset.detent = d;
  const h = panelHeights()[d];
  p.classList.toggle('anim', anim); p.style.height = h + 'px';
  $('#app').style.setProperty('--panel-h', (desktop() ? 0 : GLOBE ? panelShown() : h + panelBottom()) + 'px');
  const big = d === 'full', sb = $('#sizeBtn');
  sb.hidden = !!DETAIL || !HAS_MORE; sb.classList.toggle('flip', big);
  sb.setAttribute('aria-label', big ? 'Show less' : 'Show everything'); sb.setAttribute('aria-expanded', big);
  $('#grab').setAttribute('aria-expanded', big);
}
/* After the body is drawn: measure the compact card (everything above the "pull up" hint) and settle on a stop. */
function fitCard(d = detent, anim = true) {
  const body = $('#panelBody'), more = body.querySelector('.more');
  $('#panel').dataset.detent = d; // the hint is hidden while full, so measure in the stop it is going to
  HAS_MORE = !DETAIL && !!more;
  const headH = $('#panelHead').offsetHeight;
  if (!DETAIL) CARD_H = Math.ceil(headH + (more ? more.offsetTop + more.offsetHeight + 10 : body.scrollHeight + 4));
  setDetent(d, anim);
}
function snapPanel(h, vy) {
  const list = detents(), hs = panelHeights();
  // Pulled well below its lowest stop (or flung down from it): put the card away and show just the map.
  if (!SHARED && (h < hs.card - 48 || (vy > .5 && h < hs.card - 8))) { setDetent(list[0], false); return showGlobe(); }
  let best = list.reduce((a, d) => (Math.abs(hs[d] - h) < Math.abs(hs[a] - h) ? d : a), list[0]);
  if (Math.abs(vy) > .5) { const i = list.indexOf(best); best = list[Math.max(0, Math.min(list.length - 1, i + (vy < 0 ? 1 : -1)))]; }
  setDetent(best);
  if (best === 'card' && !DETAIL) $('#panelBody').scrollTop = 0;
}
function initPanel() {
  const p = $('#panel'), head = $('#panelHead'), body = $('#panelBody');
  setDetent(DETAIL && desktop() ? 'full' : 'card', false);
  addEventListener('resize', () => { if (DETAIL) setDetent(detent, false); else fitCard(detent, false); });
  $('#seg').onclick = e => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); };
  $('#seg').onkeydown = e => {
    if (!/Arrow(Left|Right|Up|Down)/.test(e.key)) return; e.preventDefault();
    const i = (TABS.indexOf(TAB) + (/Right|Down/.test(e.key) ? 1 : 2)) % 3; setTab(TABS[i]); $(`#seg [data-tab="${TABS[i]}"]`).focus();
  };
  const step = dir => { const l = detents(), i = l.indexOf(detent); setDetent(l[Math.max(0, Math.min(l.length - 1, i + dir))]); };
  $('#grab').onclick = () => { if (grab.moved) return; const l = detents(), i = l.indexOf(detent); setDetent(i === l.length - 1 ? l[0] : l[i + 1]); if (detent === 'card' && !DETAIL) body.scrollTop = 0; };
  $('#grab').onkeydown = e => { if (e.key === 'ArrowUp') { e.preventDefault(); step(1); } if (e.key === 'ArrowDown') { e.preventDefault(); step(-1); } };
  $('#sizeBtn').onclick = () => { setDetent(detent === 'full' ? 'card' : 'full'); if (detent === 'card') body.scrollTop = 0; };
  // Drag the card by its head (mouse or touch) between its stops.
  const grab = { y: 0, h: 0, on: false, moved: false, t: 0, vy: 0 };
  const dragTo = (h, dy, t0, t) => { const hs = panelHeights(); p.style.height = Math.max(hs.card * .35, Math.min(hs.full, h)) + 'px'; grab.vy = dy / Math.max(1, t - t0); };
  head.addEventListener('pointerdown', e => { if (desktop() || e.button || e.target.closest('#sizeBtn')) return; grab.on = true; grab.moved = false; grab.y = e.clientY; grab.h = p.getBoundingClientRect().height; grab.t = e.timeStamp; grab.vy = 0; });
  addEventListener('pointermove', e => {
    if (!grab.on) return; const dy = e.clientY - grab.y;
    if (!grab.moved && Math.abs(dy) < 6) return;
    if (!grab.moved) { grab.moved = true; head.setPointerCapture?.(e.pointerId); p.classList.toggle('anim', false); flushRest(); }
    dragTo(grab.h - dy, dy, grab.t, e.timeStamp);
  });
  addEventListener('pointerup', () => {
    if (!grab.on) return; grab.on = false; if (!grab.moved) return;
    snapPanel(p.getBoundingClientRect().height, grab.vy); setTimeout(() => { grab.moved = false; }, 50);
  });
  // On a phone the whole compact card pulls up, and pulling down from the top of the full list puts it back.
  const tg = { on: false, drag: false, y: 0, h: 0, t: 0, top: 0 };
  body.addEventListener('touchstart', e => {
    if (desktop() || e.touches.length > 1) { tg.on = false; return; }
    Object.assign(tg, { on: true, drag: false, y: e.touches[0].clientY, h: p.getBoundingClientRect().height, t: e.timeStamp, top: body.scrollTop });
  }, { passive: true });
  body.addEventListener('touchmove', e => {
    if (!tg.on) return; const y = e.touches[0].clientY, dy = y - tg.y;
    if (!tg.drag) {
      if (Math.abs(dy) < 6) return;
      const compact = !DETAIL && detent === 'card', pullDown = dy > 0 && tg.top <= 0 && body.scrollTop <= 0;
      if ((!compact && !pullDown) || e.target.closest('input, select, textarea')) { tg.on = false; return; }
      Object.assign(tg, { drag: true, y, t: e.timeStamp, h: p.getBoundingClientRect().height }); p.classList.toggle('anim', false); flushRest();
      e.preventDefault(); return;
    }
    e.preventDefault(); dragTo(tg.h - dy, dy, tg.t, e.timeStamp);
  }, { passive: false });
  const endTouch = () => { if (!tg.on) return; tg.on = false; if (tg.drag) snapPanel(p.getBoundingClientRect().height, grab.vy); };
  body.addEventListener('touchend', endTouch); body.addEventListener('touchcancel', endTouch);
  // With a mouse or trackpad, scrolling down on the compact card opens it up.
  body.addEventListener('wheel', e => { if (!DETAIL && detent === 'card' && HAS_MORE && e.deltaY > 2) { e.preventDefault(); setDetent('full'); } }, { passive: false });
  body.addEventListener('click', onPanelClick);
  $('#addBtn').onclick = () => addFlightSheet();
  $('#meBtn').onclick = settingsSheet;
  $('#fitBtn').onclick = () => { if (DETAIL) closeDetail(); else fitView(); };
  addEventListener('popstate', () => { const id = new URLSearchParams(location.search).get('flight'); if (id && FLIGHTS.some(f => f.id === id)) openDetail(id, { fromPop: true }); else if (DETAIL) closeDetail({ fromPop: true }); });
  syncSeg();
}
function syncSeg() {
  $$('#seg [data-tab]').forEach(b => { const on = b.dataset.tab === TAB; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  $('#seg').style.setProperty('--i', TABS.indexOf(TAB));
  $('#panelTitle').textContent = TAB_NAMES[TAB] || '';
}
/* The globe view: no card, only the map and the tab bar. A tap on the map outside the cards gets here; a tab brings
   its card back. */
let GLOBE = false;
function showGlobe() {
  if (GLOBE && !passportOpen() && !DETAIL) return;
  if (passportOpen()) closePassport({ quiet: true });
  if (DETAIL) { DETAIL = null; $('#panel').classList.remove('detail'); if (history.state?.flight) history.back(); detent = 'card'; renderTab(); drawMap(); }
  GLOBE = true; $('#app').classList.add('globe'); $('#app').style.setProperty('--panel-h', panelShown() + 'px'); // the map buttons sit just above the tab bar
  $('#panel').setAttribute('aria-hidden', 'true'); $('#panel').inert = true;
  fitView();
}
function leaveGlobe() {
  if (!GLOBE) return false;
  GLOBE = false; $('#app').classList.remove('globe'); $('#panel').removeAttribute('aria-hidden'); $('#panel').inert = false;
  return true;
}
/* After the next paint, or after a short timer if no frame comes: iOS web views can stop delivering animation frames
   after the app has been in the background, and work that waits only for a frame would never run (tabs that don't
   switch, cards that don't change). */
function afterPaint(fn, delay = 0) {
  let done = false; const go = () => { if (!done) { done = true; fn(); } };
  requestAnimationFrame(() => setTimeout(go, delay)); setTimeout(go, delay + 150);
}
setTab.job = 0;
function setTab(t) {
  const fromGlobe = leaveGlobe();
  if (t === TAB && !DETAIL) {
    if (fromGlobe && !(t === 'passport' && desktop())) { $('#panelBody').scrollTop = 0; setDetent('card'); return fitView(); }
    // Tapping the open tab again: on desktop Analytics reopens the full dashboard; elsewhere it opens or closes the card.
    if (t === 'passport' && desktop()) return openPassport();
    $('#panelBody').scrollTop = 0; return setDetent(detent === 'card' && HAS_MORE ? 'full' : 'card');
  }
  if (passportOpen()) closePassport({ quiet: true });
  TAB = t; LS.set('fv:tab', t); DETAIL = null; syncSeg(); $('#panel').classList.toggle('detail', false);
  if (history.state?.flight) history.replaceState(null, '', BASE + location.search.replace(/[?&]flight=[^&]*/, '').replace(/^&/, '?'));
  const job = ++setTab.job;
  afterPaint(() => {
    if (job !== setTab.job) return;
    $('#panelBody').scrollTop = 0; detent = 'card';
    render(); fitView();
    if (t === 'passport' && desktop()) openPassport();
  });
}
function onPanelClick(e) {
  const o = e.target.closest('[data-open]'); if (o) return openDetail(o.dataset.open);
  const a = e.target.closest('[data-act]'); if (!a) return;
  const act = a.dataset.act, f = FLIGHTS.find(x => x.id === DETAIL);
  if (SOCIAL_ACTS[act]) return SOCIAL_ACTS[act](a);
  ({ expand: () => setDetent('full'), add: () => addFlightSheet(), csv: () => importCSV(), tripbook: () => importTripBook(), passport: () => openPassport(),
    back: () => closeDetail(), refresh: () => refreshFlight(f, true), share: () => shareFlight(f), ics: () => exportICS(f),
    edit: () => flightForm(f), del: () => deleteFlight(f), unshare: () => unshareFlight(f), airport: () => airportSheet(f, a.dataset.side) })[act]?.();
}

/* ---------- boarding passes ---------- */
function routeBits(f) {
  const d = depT(f), a = arrT(f), plus = Math.round((Date.parse(localParts(a, f.to?.tz).date) - Date.parse(localParts(d, f.from?.tz).date)) / DAY);
  return { d, a, plus };
}
const plusDays = n => (n ? `<sup>${n > 0 ? '+' : '−'}${Math.abs(n)}</sup>` : '');
function heroPass(f) {
  const { d, a, plus } = routeBits(f), cd = countdown(f), mins = blockMin(f);
  const tzD = otherTz(d, f.from?.tz) ? tzName(d, f.from.tz) : '', tzA = otherTz(a, f.to?.tz) ? tzName(a, f.to.tz) : '';
  const field = (k, v) => `<div class="pf"><small>${k}</small><b>${esc(v || '—')}</b></div>`;
  const label = `${prettyNo(f.number) || 'Flight'}, ${cityOf(f.from)} to ${cityOf(f.to)}, ${fmtDate(d, f.from?.tz)}. ${cd.main}`;
  return `<div class="pass-shadow"><button class="pass hero ${phase(f)}" data-open="${esc(f.id)}" aria-label="${esc(label)}">
    <div class="pass-main">
      <div class="pass-top"><span class="pass-no">${esc(prettyNo(f.number) || 'FLIGHT')}</span><span class="pass-al">${esc(airlineName(f))}</span><span class="pass-date">${esc(fmtDate(d, f.from?.tz, { day: '2-digit', month: 'short' }).toUpperCase())}</span></div>
      <div class="pass-route">
        <div class="ap"><b>${esc(codeOf(f.from))}</b><span>${esc(cityOf(f.from))}</span></div>
        <div class="path" aria-hidden="true"><i></i>${ic('jet')}<i></i><small>${esc(dur(mins, true))}</small></div>
        <div class="ap r"><b>${esc(codeOf(f.to))}</b><span>${esc(cityOf(f.to))}</span></div>
      </div>
      <div class="pass-times">
        <div><b>${fmtTime(d, f.from?.tz)}</b><span>${esc(fmtDate(d, f.from?.tz))}${tzD ? ' · ' + esc(tzD) : ''}</span></div>
        <div class="r"><b>${fmtTime(a, f.to?.tz)}${plusDays(plus)}</b><span>${esc(fmtDate(a, f.to?.tz))}${tzA ? ' · ' + esc(tzA) : ''}</span></div>
      </div>
    </div>
    <div class="pass-stub">
      <div class="pass-live"><span class="cd" data-cd="${esc(f.id)}" data-short>${esc(shortCd(cd.main))}</span>${pill(f)}</div>
      <div class="pass-fields">${field('Seat', f.seat)}${field('Gate', f.dep_gate)}${field('Boards', phase(f) === 'before' || phase(f) === 'boarding' ? fmtTime(boardT(f), f.from?.tz) : '')}${field('Term', f.dep_terminal)}</div>
    </div>
  </button></div>`;
}
function stub(f, past) {
  const { d, a, plus } = routeBits(f), tz = f.from?.tz;
  const label = `${prettyNo(f.number) || 'Flight'}, ${cityOf(f.from)} to ${cityOf(f.to)}, ${fmtDate(d, tz, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
  const s = status(f), note = past ? (cancelled(f) ? 'Cancelled' : '') : (s.k === 'late' || s.k === 'bad' || s.k === 'air' ? s.t : '');
  return `<button class="stub ${cancelled(f) ? 'cx' : ''}" data-open="${esc(f.id)}" aria-label="${esc(label)}">
    <div class="stub-main">
      <div class="stub-route"><b>${esc(codeOf(f.from))}</b><i aria-hidden="true"></i><b>${esc(codeOf(f.to))}</b></div>
      <div class="stub-meta"><span class="mono">${esc(prettyNo(f.number) || '—')}</span>${note ? `<span class="pill ${s.k} sm"><i aria-hidden="true"></i>${esc(note)}</span>` : `<span>${fmtTime(d, tz)} – ${fmtTime(a, f.to?.tz)}${plusDays(plus)}</span>`}</div>
      <div class="stub-cities">${esc(cityOf(f.from))} to ${esc(cityOf(f.to))}${flightLen(f) ? ` · ${esc(dur(flightLen(f), true))}` : ''}</div>
    </div>
    <div class="stub-tab" aria-hidden="true"><small>${esc(fmtDate(d, tz, { month: 'short' }).toUpperCase())}</small><b>${esc(fmtDate(d, tz, { day: '2-digit' }))}</b><small>${esc(past ? fmtDate(d, tz, { year: 'numeric' }) : fmtDate(d, tz, { weekday: 'short' }).toUpperCase())}</small></div>
  </button>`;
}
function emptyState(kind) {
  if (kind === 'up') return `<div class="empty"><div class="empty-pass" aria-hidden="true"><span>— — —</span><i></i><span>— — —</span></div>
      <h3>No flights coming up</h3><p>Add a flight by its number and date. FlightView finds the route and keeps the times, gate and status up to date.</p>
      <button class="btn black wide" data-act="add">${ic('plus')}Add a flight</button>
      <div class="empty-links"><button class="link" data-act="tripbook">Import from TripBook</button><span aria-hidden="true">·</span><button class="link" data-act="csv">Import a CSV</button></div></div>`;
  return `<div class="empty"><h3>No past flights yet</h3><p>Flights move here once they land. Add the ones you've already flown, or import a Flighty export, to build your passport.</p>
      <button class="btn black wide" data-act="add">${ic('plus')}Add a past flight</button>
      <div class="empty-links"><button class="link" data-act="csv">Import a CSV</button></div></div>`;
}
/* The "pull up for more" hint under the compact card; on desktop it is a button that opens the card. */
const moreHint = text => { if (desktop()) text = text.replace(/^Pull up for/, 'Show');
  return `<button type="button" class="more" data-act="expand"><span class="more-chev" aria-hidden="true">${ic(desktop() ? 'chev-d' : 'chev-u', 'sm')}</span><span>${esc(text)}</span></button>`; };
const RECENT = 3;
/* The part of the card below the hint is out of sight until the card is pulled up, so it is built just after the
   compact card has painted (or at once, when the card opens before that). */
let REST_FILL = null;
function deferRest(fill) {
  REST_FILL = fill;
  if (detent === 'full') return flushRest();
  afterPaint(() => { if (REST_FILL === fill) flushRest(); }, 80);
}
function flushRest() { const f = REST_FILL; REST_FILL = null; if (f && $('#panelBody .rest')) f($('#panelBody .rest')); }
function renderTab() {
  const body = $('#panelBody'); $('#panel').classList.toggle('detail', false);
  const t = now(); REST_FILL = null;
  if (TAB === 'up') {
    const up = FLIGHTS.filter(f => isUpcoming(f, t)), top = requestsHTML();
    if (!up.length) { body.innerHTML = `<div class="sum">${top}${emptyState('up')}</div>${moreHint("Pull up for friends' flights")}<div class="rest"></div>`; fitCard(); return deferRest(el => { el.innerHTML = friendsSection(t); }); }
    const conn = new Map(connections().map(c => [c.a.id, c]));
    // A connection keeps its legs together: the onward leg sits right under the strip, never behind a month heading.
    const [next, ...later] = up, n = up.length, joins = (a, b) => conn.get(a?.id)?.b.id === b?.id;
    const lead = joins(next, later[0]) ? later[0] : null, rest = lead ? later.slice(1) : later;
    const hint = rest.length ? `Pull up for all ${n} upcoming flights` : "Pull up for friends' flights";
    body.innerHTML = `<div class="sum">${top}${heroPass(next)}${lead ? connStrip(conn.get(next.id)) + `<div class="stubs">${stub(lead)}${conn.has(lead.id) && !rest.length ? connStrip(conn.get(lead.id)) : ''}</div>` : ''}</div>${moreHint(hint)}<div class="rest"></div>`;
    fitCard();
    deferRest(el => {
      let html = '', month = '', prev = lead || next;
      if (lead && joins(lead, rest[0])) { month = fmtDate(depT(rest[0]), rest[0].from?.tz, { month: 'long', year: 'numeric' }); html += `<div class="stubs">${connStrip(conn.get(lead.id))}`; }
      for (const f of rest) {
        const m = fmtDate(depT(f), f.from?.tz, { month: 'long', year: 'numeric' });
        if (m !== month && !joins(prev, f)) { html += `${month ? '</div>' : ''}<h3 class="group">${esc(m)}</h3><div class="stubs">`; month = m; }
        html += stub(f) + (conn.has(f.id) ? connStrip(conn.get(f.id)) : '');
        prev = f;
      }
      if (month) html += '</div>';
      el.innerHTML = `${html}<p class="panel-foot">${n} upcoming ${n === 1 ? 'flight' : 'flights'}</p>${friendsSection(t)}`;
    });
  } else if (TAB === 'past') {
    const past = FLIGHTS.filter(f => !isUpcoming(f, t)).reverse();
    if (!past.length) { body.innerHTML = `<div class="sum">${emptyState('past')}</div>`; return fitCard(); }
    const recent = past.slice(0, RECENT), older = past.slice(RECENT), ok = past.filter(f => !cancelled(f));
    body.innerHTML = `<div class="sum"><h3 class="group"><span>Recent flights</span><small>${ok.length} flown · ${fmtDist(ok.reduce((s, f) => s + distOf(f), 0)) || '0 ' + unit()}</small></h3><div class="stubs">${recent.map(f => stub(f, true)).join('')}</div></div>
      ${older.length ? moreHint(`Pull up for all ${past.length} past flights`) : ''}<div class="rest"></div>`;
    fitCard();
    if (older.length) deferRest(el => {
      const years = new Map(); for (const f of past) { const y = localParts(depT(f), f.from?.tz).date.slice(0, 4); if (!years.has(y)) years.set(y, { all: [], shown: [] }); years.get(y).all.push(f); }
      for (const f of older) years.get(localParts(depT(f), f.from?.tz).date.slice(0, 4)).shown.push(f);
      el.innerHTML = [...years].filter(([, v]) => v.shown.length).map(([y, v]) => { const fl = v.all.filter(f => !cancelled(f)), km = fl.reduce((s, f) => s + distOf(f), 0);
        return `<section class="year"><h3 class="group"><span>${y}</span><small>${fl.length} ${fl.length === 1 ? 'flight' : 'flights'} · ${fmtDist(km) || '0 ' + unit()}</small></h3><div class="stubs">${v.shown.map(f => stub(f, true)).join('')}</div></section>`; }).join('');
    });
  } else { renderAnalyticsCard(body); fitCard(); }
}

/* ================= flight detail ================= */
function openDetail(id, { replace, fromPop } = {}) {
  leaveGlobe();
  if (passportOpen()) closePassport({ quiet: true });
  DETAIL = id; $('#panel').classList.add('detail');
  if (!fromPop && !SHARED) { const u = BASE + '?flight=' + encodeURIComponent(id); replace || history.state?.flight ? history.replaceState({ flight: id }, '', u) : history.pushState({ flight: id }, '', u); }
  renderDetail(); setDetent(desktop() ? 'full' : 'half'); drawMap(); fitView(); $('#panelBody').scrollTop = 0;
  const f = FLIGHTS.find(x => x.id === id);
  if (f && !SHARED && active(f) && now() - (LAST_REFRESH[id] || 0) > 60000) refreshFlight(f);
  if (f && !SHARED) { loadInbound(f); loadWeather(f); }
  setTimeout(() => $('#panelBody .detail-back')?.focus({ preventScroll: true }), 50);
}
function closeDetail({ fromPop } = {}) {
  DETAIL = null; $('#panel').classList.remove('detail');
  if (!fromPop && history.state?.flight) history.back();
  detent = 'card'; $('#panelBody').scrollTop = 0; renderTab(); drawMap(); fitView();
}
function timeBlock(f, side) {
  const dep = side === 'dep', ap = dep ? f.from : f.to, tz = ap?.tz;
  const sched = T(dep ? f.sched_dep : f.sched_arr), est = T(dep ? f.est_dep : f.est_arr), act = T(dep ? f.act_dep : f.act_arr);
  const best = dep ? depT(f) : arrT(f), shown = fin(act, est, best);
  const delay = isFinite(sched) && (isFinite(act) || isFinite(est)) ? Math.round((fin(act, est) - sched) / MIN) : NaN;
  const kind = isFinite(act) ? (dep ? 'Departed' : 'Arrived') : isFinite(est) ? 'Estimated' : isFinite(sched) ? 'Scheduled' : 'Estimated';
  const dl = isFinite(delay) && Math.abs(delay) >= 5 ? `<span class="delay ${delay > 0 ? 'late' : 'early'}">${delay > 0 ? '+' : '−'}${dur(Math.abs(delay))}</span>` : isFinite(delay) ? '<span class="delay ok">On time</span>' : '';
  const tzl = otherTz(shown, tz) ? tzName(shown, tz) : '';
  const cell = (k, v) => `<div class="tf"><small>${k}</small><b>${esc(v || '—')}</b></div>`;
  return `<section class="tblock" aria-label="${dep ? 'Departure' : 'Arrival'}">
    <div class="tb-head">${ic(dep ? 'takeoff' : 'landing', 'sm')}<span class="mono-cap">${dep ? 'Departure' : 'Arrival'}</span><span class="tb-ap">${esc(codeOf(ap))}</span></div>
    ${SHARED ? `<div class="tb-name">${esc(ap?.name || cityOf(ap))}</div>` : `<button class="tb-name" data-act="airport" data-side="${side}" aria-label="${esc(`${ap?.name || cityOf(ap)}: airport details`)}">${esc(ap?.name || cityOf(ap))}</button>`}
    <div class="tb-time"><b>${fmtTime(shown, tz)}</b>${dl}</div>
    <div class="tb-sub">${esc(kind)} · ${esc(fmtDate(shown, tz))}${tzl ? ' · ' + esc(tzl) : ''}${isFinite(sched) && (isFinite(act) || isFinite(est)) && Math.abs(fin(act, est) - sched) >= 60000 ? ` · <s>${fmtTime(sched, tz)}</s>` : ''}</div>
    <div class="tb-cells">${cell('Term', dep ? f.dep_terminal : f.arr_terminal)}${cell('Gate', dep ? f.dep_gate : f.arr_gate)}${dep ? cell('Boards', fmtTime(boardT(f), tz)) : cell('Belt', f.baggage)}</div>
  </section>`;
}
function progress(f) {
  const ph = phase(f), fr = ph === 'air' ? Math.max(0, Math.min(1, (now() - depT(f)) / (arrT(f) - depT(f) || 1))) : ph === 'landed' ? 1 : 0;
  const left = ph === 'air' ? `${fmtDist(distOf(f) * fr)} flown` : ph === 'landed' ? 'Arrived' : `${dur((depT(f) - now()) / MIN)} to go`;
  const right = ph === 'air' ? `${fmtDist(distOf(f) * (1 - fr))} to go` : fmtDist(distOf(f));
  return `<div class="prog ${ph}" role="img" aria-label="${esc(`${Math.round(fr * 100)}% of the route flown`)}"><div class="prog-track"><span style="width:${(fr * 100).toFixed(1)}%"></span><i style="left:clamp(11px, ${(fr * 100).toFixed(1)}%, calc(100% - 11px))">${ic('jet')}</i></div>
    <div class="prog-legend"><span>${esc(codeOf(f.from))}</span><small>${esc(ph === 'cancelled' ? 'Cancelled' : left)}</small><small>${esc(ph === 'cancelled' ? '' : right)}</small><span>${esc(codeOf(f.to))}</span></div></div>`;
}
function tzNote(f) {
  const d = depT(f), a = arrT(f); if (!f.from?.tz || !f.to?.tz) return '';
  const diff = (tzOffset(a, f.to.tz) - tzOffset(d, f.from.tz)) / HOUR, out = [];
  if (Math.abs(diff) >= 0.5) out.push(`Time zone change ${diff > 0 ? '+' : '−'}${Math.abs(diff) % 1 ? Math.abs(diff).toFixed(1) : Math.abs(diff)} h`);
  const home = SHARED ? '' : (otherTz(a, f.to.tz) ? `, ${fmtTime(a, DEVICE_TZ)} at home` : '');
  out.push(`${phase(f) === 'landed' ? 'Arrived' : f._friend ? 'Lands' : "You'll arrive"} at ${fmtTime(a, f.to.tz)} local${home}`);
  return out.join(' · ');
}
function redEye(f) {
  const d = depT(f), a = arrT(f); if (!f.from?.tz || !f.to?.tz || !isFinite(d) || !isFinite(a)) return '';
  const dh = +localParts(d, f.from.tz).time.slice(0, 2), ah = +localParts(a, f.to.tz).time.slice(0, 2), mins = (a - d) / MIN;
  if ((dh >= 20 || dh < 3) && ah >= 4 && ah < 11 && mins >= 180) return 'Red-eye: you fly overnight and land in the morning';
  if (mins >= 300 && (dh >= 18 || ah < 7)) return 'Overnight flight: much of it is in the dark';
  return '';
}
const isRedEye = f => /^Red-eye/.test(redEye(f));
function detailHTML(f, ro) {
  const fact = (k, v, sub) => (v ? `<div class="fact"><small>${k}</small><b>${esc(v)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>` : '');
  const cabin = { economy: 'Economy', premium: 'Premium economy', business: 'Business', first: 'First' }[f.cabin] || '';
  const reason = { leisure: 'Leisure', business: 'Business', other: 'Other' }[f.reason] || '';
  const re = redEye(f), tzn = tzNote(f), cd = countdown(f);
  const act = (a, i, l) => `<button class="act" data-act="${a}">${ic(i)}<span>${l}</span></button>`;
  return `<div class="detail-head">
      ${ro && SHARED ? `<span class="shared-by">${SHARED?.by ? `Shared by ${esc(SHARED.by)}` : 'Shared flight'}</span>` : `<button class="round sm detail-back" data-act="back" aria-label="Back to flights">${ic('chev-l')}</button>`}${f._friend ? `<span class="shared-by friend-by"><span class="fav">${esc(initials(f._friend.name || f._friend.email))}</span>${esc(fname(f._friend))}'s flight</span>` : ''}
      <span class="grow"></span>${pill(f)}
    </div>
    <h2 class="route-big"><span>${esc(codeOf(f.from))}</span><svg class="ic arrow" aria-hidden="true"><use href="#i-mark"/></svg><span>${esc(codeOf(f.to))}</span><span class="sr"> ${esc(cityOf(f.from))} to ${esc(cityOf(f.to))}</span></h2>
    <p class="route-sub"><b class="mono">${esc(prettyNo(f.number) || 'Flight')}</b>${airlineName(f) ? ` · ${esc(airlineName(f))}` : ''} · ${esc(fmtDate(depT(f), f.from?.tz, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</p>
    <div class="live-line"><b data-cd="${esc(f.id)}">${esc(cd.main)}</b>${cd.sub ? `<span>${esc(cd.sub)}</span>` : ''}</div>
    ${progress(f)}
    <div class="tblocks">${timeBlock(f, 'dep')}${timeBlock(f, 'arr')}</div>
    ${ro ? '' : connCards(f) + planeCard(f) + wxCard(f)}
    ${tzn || re ? `<div class="notes-line">${tzn ? `<p>${ic('tz', 'sm')}${esc(tzn)}</p>` : ''}${re ? `<p>${ic('moon', 'sm')}${esc(re)}</p>` : ''}</div>` : ''}
    <div class="facts">
      ${fact('Duration', dur(blockMin(f), true))}${fact('Distance', fmtDist(distOf(f)))}
      ${fact('Aircraft', f.aircraft?.name || f.aircraft?.code, f.aircraft?.reg ? `Registration ${f.aircraft.reg}` : '')}
      ${ro ? '' : fact('Seat', f.seat, cabin)}${ro ? '' : !f.seat ? fact('Cabin', cabin) : ''}
      ${fact('Reason', ro ? '' : reason)}${ro ? '' : fact('Confirmation', f.confirmation)}
    </div>
    ${!ro && f.notes ? `<div class="note-box"><small class="mono-cap">Notes</small><p>${esc(f.notes)}</p></div>` : ''}
    ${!CONFIG.liveStatus && !ro ? '<p class="quiet">Gates and delays need a flight-data key.</p>' : ''}
    ${ro && f._friend ? friendFoot(f) : ro ? `<p class="quiet">Times are local to each airport. <a href="${esc(BASE)}">Track your own flights with FlightView</a></p>` : `<div class="acts">
      ${act('refresh', 'refresh', 'Refresh')}${act('share', f.share_token ? 'link' : 'share', f.share_token ? 'Shared' : 'Share')}${act('ics', 'calendar', 'Calendar')}${act('edit', 'pencil', 'Edit')}${act('del', 'trash', 'Delete')}
    </div>${f.share_token ? '<p class="quiet center">Anyone with the link can see this flight, without your seat, confirmation or notes. <button class="link" data-act="unshare">Stop sharing</button></p>' : ''}`}`;
}
function renderDetail() {
  const f = flightById(DETAIL); if (!f) { DETAIL = null; return renderTab(); }
  $('#panelBody').innerHTML = `<article class="detail" aria-label="Flight details">${detailHTML(f, !!SHARED || !!f._friend)}</article>`;
}

/* ---------- actions ---------- */
const LAST_REFRESH = {}, LAST_LIVE = {};
const active = f => !cancelled(f) && depT(f) - DAY < now() && now() < arrT(f) + HOUR;
async function refreshFlight(f, manual) {
  if (!f) return; LAST_REFRESH[f.id] = now();
  const btn = manual && $('[data-act="refresh"]'); btn?.classList.add('spin');
  try {
    // Refresh by hand asks the flight-data sources again (answers at most a minute old); the automatic one keeps to the quota rules.
    const { flight } = await apiFetch(`/api/flights/${f.id}/refresh${manual ? '?manual=1' : ''}`, { method: 'POST' });
    noticeChanges(f, flight); replaceFlight(flight);
    if (manual) toast(refreshNote(flight));
  } catch (e) { if (manual) toast(e.message); }
  finally { btn?.classList.remove('spin'); }
}
/* What a refresh by hand found, in a word: where the times came from, or that the sources didn't answer. */
function refreshNote(f) {
  const c = f.checked || {}, who = { flightstats: 'FlightStats', aerodatabox: 'AeroDataBox', 'flightstats+aerodatabox': 'FlightStats and AeroDataBox' }[c.source];
  if (who) return `Updated from ${who} just now`;
  if (c.failed?.length) return 'Flight data didn’t answer; times are the last known. Try again in a minute.';
  if (!CONFIG.liveStatus) return 'Status updated from the clock';
  return depT(f) - now() > 60 * DAY ? 'Live status starts two months before the flight' : 'This flight has landed; its times are final';
}
function noticeChanges(a, b) {
  if (!a || !b) return;
  if (a.dep_gate && b.dep_gate && a.dep_gate !== b.dep_gate) toast(`${prettyNo(b.number)}: gate changed to ${b.dep_gate}`);
  else if ((depDelay(b) || 0) - (depDelay(a) || 0) >= 15) toast(`${prettyNo(b.number)}: delayed ${dur(depDelay(b))}`);
}
function replaceFlight(fl) { const i = FLIGHTS.findIndex(x => x.id === fl.id); if (i >= 0) FLIGHTS[i] = fl; else FLIGHTS.push(fl); sortFlights(); cache(); render(); sendReminders(); }
async function shareFlight(f) {
  try {
    const { url } = await apiFetch(`/api/flights/${f.id}/share`, { method: 'POST' });
    const tok = new URL(url).searchParams.get('share'); if (tok && !f.share_token) { f.share_token = tok; cache(); renderDetail(); }
    shareLink(`${prettyNo(f.number)} ${codeOf(f.from)} → ${codeOf(f.to)}`, `Follow my flight ${prettyNo(f.number) || ''} from ${cityOf(f.from)} to ${cityOf(f.to)} on FlightView`, url);
  } catch (e) { toast(e.message); }
}
async function unshareFlight(f) {
  try { await apiFetch(`/api/flights/${f.id}/share`, { method: 'DELETE' }); f.share_token = null; cache(); renderDetail(); toast('The link no longer works'); } catch (e) { toast(e.message); }
}
async function deleteFlight(f) {
  if (!(await confirmSheet('Delete this flight?', `${prettyNo(f.number) || 'This flight'} from ${cityOf(f.from)} to ${cityOf(f.to)} will be removed from your flights and your passport.`))) return;
  try { await apiFetch('/api/flights/' + f.id, { method: 'DELETE' }); FLIGHTS = FLIGHTS.filter(x => x.id !== f.id); cache(); closeDetail(); toast('Flight deleted'); sendReminders(); } catch (e) { toast(e.message); }
}
function exportICS(f) {
  const x = s => String(s ?? '').replace(/[,;\\]/g, '\\$&').replace(/\n/g, '\\n'), st = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const desc = [airlineName(f) && `${airlineName(f)} ${prettyNo(f.number)}`, f.dep_terminal && `Terminal ${f.dep_terminal}`, f.dep_gate && `Gate ${f.dep_gate}`, f.seat && `Seat ${f.seat}`, f.confirmation && `Confirmation ${f.confirmation}`, `Departs ${fmtTime(depT(f), f.from?.tz)} local, arrives ${fmtTime(arrT(f), f.to?.tz)} local`].filter(Boolean).join('\n');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FlightView//EN', 'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', `UID:${f.id}@flightview`, `DTSTAMP:${st(now())}`, `DTSTART:${st(depT(f))}`, `DTEND:${st(arrT(f))}`,
    `SUMMARY:${x(`${prettyNo(f.number) ? prettyNo(f.number) + ' ' : 'Flight '}${codeOf(f.from)} → ${codeOf(f.to)}`)}`, `LOCATION:${x(f.from?.name || cityOf(f.from))}`, `DESCRIPTION:${x(desc)}`,
    'BEGIN:VALARM', 'TRIGGER:-PT3H', 'ACTION:DISPLAY', `DESCRIPTION:${x(`${prettyNo(f.number)} departs in 3 hours`)}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  saveFile(`${(f.number || 'flight').toLowerCase()}-${f.date}.ics`, 'text/calendar', ics);
  toast(NATIVE ? 'Choose Calendar to add it' : 'Calendar file downloaded');
}

/* ================= live status ================= */
/* Coming back to the app. The iPhone app calls fvResume/fvPause from its own app state, because iOS can leave the page
   reporting "hidden" after a long absence; then live status still refreshes, and after a long absence the map is built
   afresh (its drawing surface may not survive the background). */
let HIDDEN_AT = 0, APP_ACTIVE = true;
window.fvPause = () => { APP_ACTIVE = false; HIDDEN_AT = HIDDEN_AT || Date.now(); };
window.fvResume = () => { APP_ACTIVE = true; resumed(); };
function resumed() {
  const away = HIDDEN_AT ? Date.now() - HIDDEN_AT : 0; HIDDEN_AT = 0;
  // Saved to the Home Screen from Safari, the page has no app around it to reload it after a long absence (the iPhone
  // app does that itself): start afresh, as tapping the logo would.
  const standalone = !NATIVE && (navigator.standalone || matchMedia('(display-mode: standalone)').matches);
  if (standalone && away > 10 * 60000) return location.reload();
  tick(true);
  // The map is built afresh after a long absence, or whenever its drawing surface was lost. Apple Maps also after a
  // minute away: it can come back with a frozen surface that hasn't reported itself lost (a freeze seen on iPhone),
  // and rebuilding it is quick (the script and tiles are cached). A map that failed to load gets another try.
  const stale = MAP_LOST || away > 10 * 60000 || (MK && away > 60000) || (MK_STATE === 'failed' && mapPref() === 'apple' && MK_WHY === 'unavailable' && away > 60000);
  if (stale && (map || MK || MK_STATE === 'failed')) switchMap();
  else if (map) { try { map.resize(); map.triggerRepaint(); } catch {} }
}
/* For the iPhone app's check that the page is alive (App.js checkAlive): false when the map has lost its surface. */
window.fvHealthy = () => !MAP_LOST;
async function tick(force) {
  if (document.visibilityState !== 'visible' && !(NATIVE && APP_ACTIVE)) return;
  $$('[data-cd]').forEach(el => { const f = flightById(el.dataset.cd); if (f) el.textContent = el.hasAttribute('data-short') ? shortCd(countdown(f).main) : countdown(f).main; });
  if (SHARED) return liveShared();
  sendLive(); // refreshed flights reach the widgets and Live Activities within a tick
  let redraw = false;
  for (const f of FLIGHTS.filter(active)) {
    if (now() - (LAST_REFRESH[f.id] || 0) >= 120000) refreshFlight(f);
    const ph = phase(f);
    if ((ph === 'air' || (ph === 'boarding')) && now() - (LAST_LIVE[f.id] || 0) >= 29000) {
      LAST_LIVE[f.id] = now();
      apiFetch(`/api/live/${f.id}`).then(r => { if (r.position) { LIVE[f.id] = r.position; drawMap(); } }).catch(() => {});
    }
    if (ph === 'air') redraw = true;
  }
  if (tickFriends()) redraw = true;
  if (redraw && !force) { drawMap(); if (DETAIL) { const f = flightById(DETAIL); const p = $('.prog'); if (f && p) p.outerHTML = progress(f); } }
  const open = DETAIL && FLIGHTS.find(x => x.id === DETAIL); if (open) { loadInbound(open); loadWeather(open); }
}
/* The iPhone's widgets and Live Activities: the next flights in the shared shape (server/live.js), sent whenever they
   change. The app writes them where the widgets read them, gives the widgets the session to refresh on their own, and
   starts, updates or ends Live Activities (want: within 6 h of departure until an hour after landing). */
function sendLive() {
  if (!NATIVE || SHARED) return;
  const items = FlightLive.liveFlights(FLIGHTS).map(f => ({ ...FlightLive.liveItem(f, Date.now(), liveWx(f)), want: FlightLive.wantsActivity(f) }));
  const key = JSON.stringify(items.map(({ updated, ...x }) => x));
  if (key === sendLive.last) return; sendLive.last = key;
  const s = session();
  postNative({ type: 'live', items, api: API || FV_SERVER, auth: s?.token ? 'Bearer ' + s.token : '' });
}
/* Once a flight has landed, the arrival airport's weather for the Arrived Live Activity (fetched once, then resent). */
function liveWx(f) {
  if (FlightLive.liveStatus(f) !== 'landed' || !okPt(f.to)) return null;
  const c = WX[wxKey(f.to, arrT(f))];
  if (!c) { if (!liveWx.asked?.has(f.id)) { (liveWx.asked ||= new Set()).add(f.id); loadWeather(f).then(() => sendLive()).catch(() => {}); } return null; }
  return c.w ? FlightLive.liveWeather(c.w, f.to.country) : null;
}
function sendReminders() {
  sendLive();
  if (!NATIVE) return;
  const soon = FLIGHTS.filter(f => !cancelled(f) && depT(f) > now() - HOUR && depT(f) < now() + 60 * DAY).slice(0, 25);
  // serverAlerts: the server pushes boarding, gate and delay alerts to this phone, so the app leaves those out.
  postNative({ type: 'reminders', serverAlerts: PUSH, flights: soon.map(f => ({ id: f.id, number: prettyNo(f.number), from: codeOf(f.from), to: codeOf(f.to), fromCity: cityOf(f.from), toCity: cityOf(f.to),
    dep: depT(f), sched_dep: T(f.sched_dep) || null, board: boardT(f), boardLocal: fmtTime(boardT(f), f.from?.tz), depLocal: fmtTime(depT(f), f.from?.tz), gate: f.dep_gate || '', terminal: f.dep_terminal || '', status: f.status || '' })) });
}

/* ================= connections ================= */
/* Two flights in a row where the first lands where the second leaves (or in the same city: JFK and LGA, LHR and LGW) within
   24 h. The usual minimum connection time is 45 min domestic, 75 min international and 90 min with an airport change;
   the layover uses estimated or actual times when there are any. The server's alerts use the same rules (status.js). */
const METROS = ['JFK LGA EWR', 'LHR LGW STN LTN LCY SEN', 'CDG ORY BVA', 'NRT HND', 'IAD DCA BWI', 'ORD MDW', 'SFO OAK SJC', 'LAX BUR LGB SNA ONT',
  'MXP LIN BGY', 'SVO DME VKO', 'GRU CGH VCP', 'GIG SDU', 'PVG SHA', 'PEK PKX', 'ICN GMP', 'KIX ITM UKB', 'ARN BMA NYO', 'FCO CIA', 'IAH HOU', 'DFW DAL',
  'MIA FLL', 'EZE AEP', 'IST SAW', 'YYZ YTZ', 'BKK DMK', 'KUL SZB', 'TPE TSA', 'CGK HLP', 'DXB DWC', 'BRU CRL', 'OSL TRF', 'TLV SDV', 'MEX NLU'].map(s => s.split(' '));
function connections(list = FLIGHTS) {
  const fl = list.filter(f => !cancelled(f) && okPt(f.from) && okPt(f.to)).sort((a, b) => depT(a) - depT(b)), out = [];
  for (let i = 0; i + 1 < fl.length; i++) {
    const a = fl[i], b = fl[i + 1], x = codeOf(a.to), y = codeOf(b.from);
    const change = x !== y && (METROS.some(m => m.includes(x) && m.includes(y)) || (!!a.to.city && a.to.city === b.from.city && a.to.country === b.from.country));
    if (x !== y && !change) continue;
    const gap = (depT(b) - arrT(a)) / MIN; if (gap > 24 * 60 || gap < -12 * 60) continue;
    const intl = new Set([a.from.country, a.to.country, b.from.country, b.to.country].filter(Boolean)).size > 1, mct = change ? 90 : intl ? 75 : 45;
    out.push({ a, b, gap, mct, change, intl, risk: gap < 0 ? 'missed' : gap < mct ? 'tight' : gap < mct + 30 ? 'short' : 'ok', live: [a.est_arr, a.act_arr, b.est_dep, b.act_dep].some(Boolean) });
  }
  return out;
}
const RISK = { missed: { k: 'bad', t: 'Missed' }, tight: { k: 'bad', t: 'Tight' }, short: { k: 'late', t: 'Short' }, ok: { k: 'ok', t: 'Comfortable' } };
const connKind = c => (c.change ? 'with an airport change' : c.intl ? 'for an international connection' : 'for a domestic connection');
const connWhy = c => (c.risk === 'missed' ? `You land ${dur(-c.gap)} after it leaves` : c.risk === 'ok' ? `About ${c.mct} min is usual ${connKind(c)}`
  : `${c.risk === 'tight' ? 'Under' : 'Close to'} the ${c.mct} min usual ${connKind(c)}`);
const connWhere = c => (c.change ? `${codeOf(c.a.to)}→${codeOf(c.b.from)}` : codeOf(c.a.to));
/* Between two cards in the list: a thread from one pass to the next with the layover and how risky it is. */
function connStrip(c) {
  const r = RISK[c.risk], done = phase(c.b) !== 'before' && phase(c.b) !== 'boarding';
  const label = `Connection in ${connWhere(c)}: ${c.risk === 'missed' ? 'missed' : dur(c.gap) + ' to connect'}${done ? '' : `, ${r.t.toLowerCase()}. ${connWhy(c)}`}`;
  return `<div class="conn ${c.risk}" role="note" aria-label="${esc(label)}"><span class="conn-rail" aria-hidden="true"></span>
    <span class="mono-cap">${c.change ? 'Change' : 'Connection'} · ${esc(connWhere(c))}</span>
    <b class="conn-time">${c.risk === 'missed' ? '−' + esc(dur(-c.gap)) : esc(dur(c.gap))}</b>${done ? '' : `<span class="pill ${r.k} sm"><i aria-hidden="true"></i>${r.t}</span>`}</div>`;
}
/* In flight detail: the flight before (arriving into this one) and after (leaving from where this one lands). */
function connCards(f) {
  return connections().filter(c => c.a.id === f.id || c.b.id === f.id).map(c => {
    const next = c.a.id === f.id, o = next ? c.b : c.a, r = RISK[c.risk], done = phase(c.b) !== 'before' && phase(c.b) !== 'boarding';
    const when = next ? `Leaves ${codeOf(o.from)} ${fmtTime(depT(o), o.from?.tz)}` : `Lands ${codeOf(o.to)} ${fmtTime(arrT(o), o.to?.tz)}`;
    const said = c.risk === 'missed' ? `With the ${c.live ? 'latest' : 'scheduled'} times you land ${dur(-c.gap)} after it leaves.`
      : `${dur(c.gap)} to connect${c.change ? `, changing from ${codeOf(c.a.to)} to ${codeOf(c.b.from)}` : ` in ${codeOf(c.a.to)}`}. ${connWhy(c)}${c.live && !done ? ', using the latest times' : ''}.`;
    return `<button class="conn-card ${c.risk}" data-open="${esc(o.id)}" aria-label="${esc(`${next ? 'Next flight' : 'Arriving on'} ${prettyNo(o.number)} ${codeOf(o.from)} to ${codeOf(o.to)}. ${said}`)}">
      <div class="cc-top">${ic('connect', 'sm')}<span class="mono-cap">${next ? 'Connecting to' : 'Connecting from'}</span><span class="grow"></span>${done ? '' : `<span class="pill ${r.k} sm"><i aria-hidden="true"></i>${r.t}</span>`}</div>
      <div class="cc-main"><span class="stub-route"><b>${esc(codeOf(o.from))}</b><i aria-hidden="true"></i><b>${esc(codeOf(o.to))}</b></span><span class="cc-no mono">${esc(prettyNo(o.number) || '')}</span>${ic('chev-r', 'sm')}</div>
      <p class="cc-say">${esc(said)}</p><p class="cc-when">${esc(when)}</p></button>`;
  }).join('');
}

/* ================= where's my plane ================= */
/* For a flight within 24 h: the aircraft's previous flight into this airport, when it lands, and whether that leaves the
   usual turnaround (45 min narrowbody, 75 min widebody) before this departure. GET /api/flights/:id/inbound. */
const INBOUND = {};
const inboundDue = f => CONFIG.liveStatus && !SHARED && !cancelled(f) && /^(before|boarding)$/.test(phase(f)) && depT(f) - now() < DAY;
async function loadInbound(f, force) {
  if (!f || !inboundDue(f)) return;
  const c = INBOUND[f.id]; if (c && (c.busy || (!force && now() - c.at < 5 * MIN))) return;
  INBOUND[f.id] = { ...c, busy: true };
  try { INBOUND[f.id] = { at: now(), data: await apiFetch(`/api/flights/${f.id}/inbound`) }; }
  catch (e) { INBOUND[f.id] = { at: now(), data: c?.data, error: e.message }; }
  if (DETAIL === f.id) { patch('#planeCard', planeCard(f)); drawMap(); if (!c?.data && INBOUND[f.id].data?.airborne) fitView(); }
}
function planeCard(f) {
  if (!inboundDue(f)) return '<div id="planeCard" hidden></div>';
  const c = INBOUND[f.id], d = c?.data, tz = f.from?.tz;
  const head = (reg = '') => `<div class="pc-head">${ic('plane', 'sm')}<span class="mono-cap">Your plane</span><span class="grow"></span>${reg ? `<span class="pc-reg mono">${esc(reg)}</span>` : ''}</div>`;
  const shell = (body, reg, cls = '') => `<section class="plane-card ${cls}" id="planeCard" aria-label="Your plane">${head(reg)}${body}</section>`;
  if (!d) return shell(c?.error ? `<p class="pc-quiet">Couldn't check where your plane is right now.</p>` : '<p class="pc-quiet"><span class="spinner"></span>Finding where your plane is coming from…</p>');
  if (d.state === 'unknown') return shell(d.reg ? '<p class="pc-quiet">Where this aircraft flies in from isn\'t known yet. Check again closer to departure.</p>'
    : '<p class="pc-quiet">The airline hasn\'t assigned an aircraft yet. It usually shows up on the day of the flight.</p>', d.reg);
  if (d.state === 'first') return shell(`<p class="pc-say">Your plane starts its day here: it isn't flying in from anywhere before your flight.</p>`, d.reg);
  if (d.state !== 'known') return '<div id="planeCard" hidden></div>';
  const ib = d.inbound, arr = fin(T(ib.act_arr), T(ib.est_arr), T(ib.sched_arr)), landed = isFinite(T(ib.act_arr)) || /^(landed|arrived)$/.test(ib.status);
  const late = d.arr_delay_min, lateTxt = !isFinite(late) || late === null ? '' : Math.abs(late) < 5 ? 'on time' : late > 0 ? `${dur(late)} late` : `${dur(-late)} early`;
  const where = `${esc(cityOf(ib.from))} (${esc(codeOf(ib.from))})`;
  const say = landed ? `Your plane flew in from ${where} and landed at <b class="mono">${fmtTime(arr, tz)}</b>${lateTxt ? ` <span class="delay ${late >= 5 ? 'late' : 'ok'}">${esc(lateTxt)}</span>` : ''}.`
    : `Your plane is coming from ${where}, landing <b class="mono">${fmtTime(arr, tz)}</b>${lateTxt ? ` <span class="delay ${late >= 5 ? 'late' : 'ok'}">${esc(lateTxt)}</span>` : ''}.`;
  const status = landed ? 'At the gate' : d.airborne ? 'In the air' : isFinite(T(ib.est_dep)) || isFinite(T(ib.sched_dep)) ? `Leaves ${codeOf(ib.from)} ${fmtTime(fin(T(ib.act_dep), T(ib.est_dep), T(ib.sched_dep)), ib.from?.tz)}` : '';
  // The turnaround: time on the ground before this flight leaves, against what the type usually needs.
  const turn = Math.round((depT(f) - arr) / MIN), need = d.min_turn, short = turn < need;
  const scale = Math.max(turn, need) * 1.35 || 1, w = v => `${Math.max(0, Math.min(100, v / scale * 100)).toFixed(1)}%`;
  const turnTxt = turn <= 0 ? `It lands ${dur(-turn)} after your scheduled departure` : `${dur(turn)} on the ground before you leave`;
  return shell(`<p class="pc-say">${say}</p>
    <div class="pc-facts"><span><small>Flight</small><b class="mono">${esc(prettyNo(ib.number) || '—')}</b></span><span><small>From</small><b class="mono">${esc(codeOf(ib.from))}</b></span><span><small>Now</small><b>${esc(status || '—')}</b></span></div>
    <div class="pc-turn ${short ? 'short' : ''}" role="img" aria-label="${esc(`${turnTxt}; about ${need} minutes is usual for this aircraft`)}">
      <div class="pt-track"><span style="width:${w(Math.max(0, turn))}"></span><i style="left:${w(need)}"></i></div>
      <div class="pt-legend"><b>${esc(turnTxt)}</b><small>${need} min usual for a ${d.wide ? 'widebody' : 'narrowbody'}</small></div></div>
    ${short ? `<p class="pc-warn">${ic('alert', 'sm')}<span>Short turnaround: the crew needs about ${need} min to get the plane ready, so your departure may slip${turn > 0 ? ` by around ${dur(need - turn)}` : ''}.</span></p>` : ''}
    ${d.airborne ? `<p class="pc-quiet">${ic('pin', 'sm')}Shown on the map${d.position ? '' : ', estimated from its times'}.</p>` : ''}`, d.reg, short ? 'short' : '');
}
/* Where the inbound plane is now: its reported position, else estimated along its route by the clock. */
function inboundPos(d) {
  const ib = d.inbound; if (!okPt(ib.from) || !okPt(ib.to)) return null;
  const pts = arc(ib.from, ib.to), dep = fin(T(ib.act_dep), T(ib.est_dep), T(ib.sched_dep)), arr = fin(T(ib.est_arr), T(ib.sched_arr));
  if (d.position && isFinite(d.position.lat)) { let lon = d.position.lon; const ref = pts[Math.round(pts.length / 2)][1]; while (lon - ref > 180) lon -= 360; while (lon - ref < -180) lon += 360; return { lat: d.position.lat, lon, hdg: d.position.track, pts, live: true }; }
  const fr = Math.max(0, Math.min(1, (now() - dep) / (arr - dep || 1))), p = gcAt(ib.from, ib.to, fr), q = gcAt(ib.from, ib.to, Math.min(1, fr + 0.01));
  return { lat: p[0], lon: p[1], hdg: bearing(p, q), pts, fr };
}

/* ================= weather (Open-Meteo through /api/weather) ================= */
const WX = {};
const WMO = c => (c == null ? ['cloud', 'No forecast'] : c === 0 ? ['sun', 'Clear'] : c === 1 ? ['sun', 'Mostly clear'] : c === 2 ? ['cloud-sun', 'Partly cloudy'] : c === 3 ? ['cloud', 'Overcast']
  : c <= 48 ? ['fog', 'Fog'] : c <= 57 ? ['rain', 'Drizzle'] : c <= 65 ? ['rain', c >= 65 ? 'Heavy rain' : c >= 63 ? 'Rain' : 'Light rain'] : c <= 67 ? ['rain', 'Freezing rain']
  : c <= 77 ? ['snow', c >= 75 ? 'Heavy snow' : 'Snow'] : c <= 82 ? ['rain', 'Showers'] : c <= 86 ? ['snow', 'Snow showers'] : ['storm', c >= 96 ? 'Thunderstorm, hail' : 'Thunderstorms']);
const wxIcon = w => { const [i] = WMO(w.code); return !w.is_day && (i === 'sun') ? 'moon' : !w.is_day && i === 'cloud-sun' ? 'cloud-moon' : i; };
const wxKey = (a, t) => `${(+a.lat).toFixed(1)},${(+a.lon).toFixed(1)},${Math.round(t / HOUR)}`;
const wxDue = (f, t) => !SHARED && isFinite(t) && t > now() - 3 * HOUR && t < now() + 15 * DAY && !cancelled(f);
async function loadWeather(f) {
  const jobs = [[f.from, depT(f)], [f.to, arrT(f)]].filter(([a, t]) => okPt(a) && wxDue(f, t));
  await Promise.all(jobs.map(async ([a, t]) => {
    const k = wxKey(a, t), c = WX[k]; if (c && (c.busy || now() - c.at < 30 * MIN)) return;
    WX[k] = { ...c, busy: true };
    try { WX[k] = { at: now(), w: (await apiFetch(`/api/weather?lat=${a.lat}&lon=${a.lon}&at=${iso(Math.round(t / HOUR) * HOUR)}`)).weather }; }
    catch { WX[k] = { at: now(), w: c?.w, err: true }; }
  }));
  if (jobs.length && DETAIL === f.id) patch('#wxCard', wxCard(f));
}
const temp = c => (PREF.units === 'mi' ? `${Math.round(c * 9 / 5 + 32)}°F` : `${Math.round(c)}°C`);
const wind = k => (PREF.units === 'mi' ? `${Math.round(k * 0.621371)} mph` : `${Math.round(k)} km/h`);
function wxSide(a, t, label) {
  const c = WX[wxKey(a, t)], w = c?.w;
  const head = `<span class="mono-cap">${esc(codeOf(a))} · ${label}</span>`;
  if (!w) return `<div class="wx-side">${head}<p class="wx-none">${c?.err ? 'Forecast unavailable right now' : c && !c.busy ? 'No forecast for this time yet' : 'Loading the forecast…'}</p></div>`;
  const [, words] = WMO(w.code);
  return `<div class="wx-side">${head}<div class="wx-main">${ic(wxIcon(w), 'wx-ic')}<b class="mono">${w.temp_c == null ? '—' : esc(temp(w.temp_c))}</b></div>
    <span class="wx-words">${esc(words)}</span><small>${[w.precip_prob != null ? `Rain ${Math.round(w.precip_prob)}%` : '', w.wind_kmh != null ? `Wind ${wind(w.wind_kmh)}` : ''].filter(Boolean).join(' · ')}</small>
    <small class="wx-at">${esc(fmtTime(t, a.tz))} local</small></div>`;
}
function wxCard(f) {
  const d = depT(f), a = arrT(f), dep = okPt(f.from) && wxDue(f, d) && /^(before|boarding)$/.test(phase(f)), arr = okPt(f.to) && wxDue(f, a);
  if (!dep && !arr) return '<div id="wxCard" hidden></div>';
  return `<section class="wx" id="wxCard" aria-label="Weather"><div class="wx-sides">${dep ? wxSide(f.from, d, 'Departure') : ''}${arr ? wxSide(f.to, a, 'Arrival') : ''}</div>
    <p class="wx-credit">Forecast from Open-Meteo</p></section>`;
}
function patch(sel, html) { const el = $('#panelBody ' + sel); if (el) el.outerHTML = html; }

/* ================= airport details ================= */
function airportSheet(f, side) {
  const dep = side === 'dep', ap = dep ? f.from : f.to; if (!ap) return;
  const s = stats(''), home = s.home && s.home !== codeOf(ap) ? s.apInfo.get(s.home) : null, tz = ap.tz || DEVICE_TZ, t = now();
  const off = tzOffset(t, tz) / HOUR, offTxt = `UTC${off >= 0 ? '+' : '−'}${Math.floor(Math.abs(off))}${Math.abs(off) % 1 ? ':' + String(Math.round(Math.abs(off) % 1 * 60)).padStart(2, '0') : ''}`;
  const diff = (tzOffset(t, tz) - tzOffset(t, DEVICE_TZ)) / HOUR;
  const cell = (k, v, sub = '') => `<div class="aps-f"><small>${k}</small><b>${esc(v || '—')}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>`;
  const q = encodeURIComponent(ap.name || `${codeOf(ap)} airport`);
  const mine = dep ? [cell('Terminal', f.dep_terminal), cell('Gate', f.dep_gate), cell('Departs', fmtTime(depT(f), tz))] : [cell('Terminal', f.arr_terminal), cell('Gate', f.arr_gate), cell('Belt', f.baggage)];
  const t0 = dep ? depT(f) : arrT(f), w = WX[wxKey(ap, t0)]?.w;
  openSheet({ title: codeOf(ap), left: 'Done',
    body: `<div class="aps-head"><b class="mono">${esc(codeOf(ap))}</b><div><h3>${esc(ap.name || cityOf(ap))}</h3><span>${esc([ap.city, regionName(ap.country)].filter(Boolean).join(', '))}</span></div></div>
      <div class="aps-grid">
        ${cell('Local time', fmtTime(t, tz), `${fmtDate(t, tz)}${Math.abs(diff) >= .25 ? ` · ${diff > 0 ? '+' : '−'}${Math.abs(diff) % 1 ? Math.abs(diff).toFixed(1) : Math.abs(diff)} h from you` : ' · same as you'}`)}
        ${cell('Time zone', `${tzName(t, tz)} · ${offTxt}`, tz)}
      </div>
      <h4 class="aps-sub">This flight · ${dep ? 'departure' : 'arrival'}</h4>
      <div class="aps-cells">${mine.join('')}</div>
      ${w ? `<p class="aps-wx">${ic(wxIcon(w), 'sm')}<span>${esc(WMO(w.code)[1])}${w.temp_c != null ? `, ${esc(temp(w.temp_c))}` : ''} at ${esc(fmtTime(t0, tz))}</span></p>` : ''}
      ${home && okPt(home) && okPt(ap) ? `<p class="aps-home">${ic('globe', 'sm')}<span>${esc(fmtDist(gcKm(home, ap)))} from ${esc(codeOf(home))}, your home airport</span></p>` : s.home === codeOf(ap) ? `<p class="aps-home">${ic('globe', 'sm')}<span>Your home airport: you've left from here most often</span></p>` : ''}
      <div class="menu-list">
        <a class="menu-item" href="https://maps.apple.com/?q=${q}&ll=${ap.lat},${ap.lon}" target="_blank" rel="noopener">${ic('pin')}<span>Open in Apple Maps</span>${ic('external', 'sm')}</a>
        <a class="menu-item" href="https://www.google.com/maps/search/?api=1&query=${q}" target="_blank" rel="noopener">${ic('pin')}<span>Open in Google Maps</span>${ic('external', 'sm')}</a>
      </div>` });
}

/* ================= push alerts (iPhone app) ================= */
/* The iPhone app gets an Expo push token and hands it to the page (window.fvPushToken); the page registers it with the
   server, which then pushes gate, delay, takeoff, landing, boarding and connection alerts while the app is closed. The
   app's own local reminders stay, minus the ones the server now sends. */
let PUSH = !!LS.get('fv:push');
window.fvPushToken = async token => {
  if (!token || !/^(Exponent|Expo)PushToken\[/.test(token)) return;
  try { await apiFetch('/api/push-tokens', { method: 'POST', body: JSON.stringify({ token, platform: 'ios' }) }); LS.set('fv:push', token); PUSH = true; sendReminders(); } catch {}
};
/* Live Activity push tokens from the iPhone app (FlightLive): each activity's (per flight; they rotate) and the device's
   push-to-start token. The server pushes status changes to them (server/liveactivity.js). */
window.fvLiveTokens = list => { for (const t of list || []) apiFetch('/api/live-activities', { method: 'POST', body: JSON.stringify(t) }).catch(() => {}); };
window.fvOpenFlight = async id => { if (!FLIGHTS.some(f => f.id === id)) await loadFlights(); if (FLIGHTS.some(f => f.id === id)) openDetail(id); };
const ALERTS = [['gate', 'Gate changes', 'When a known gate or terminal changes'], ['delay', 'Delays', 'Late by 15 min or more, then if it moves another 30 min'],
  ['cancel', 'Cancellations and diversions', ''], ['depart', 'Takeoff', 'When your flight leaves the ground'], ['land', 'Baggage belt', 'Once you land, when the belt is known'],
  ['boarding', 'Boarding reminder', 'About 40 min before departure, with the gate'], ['connection', 'Connections at risk', 'When a delay makes a connection tight']];
function alertsGroup() {
  return `<div class="sheet-sep"><span>Alerts</span></div>
    <div class="set-group alerts" id="alertsGroup" aria-busy="true">
      <div class="al-intro">${ic('bell')}<div><p>Alerts come to the FlightView iPhone app, even when it's closed, for flights in the next day and while you're in the air.</p><small class="al-dev" id="alertsDev">Checking your devices…</small></div></div>
      ${ALERTS.map(([k, l, sub]) => `<label class="set-row al-row"><span>${l}${sub ? `<small>${sub}</small>` : ''}</span><input type="checkbox" class="switch" data-alert="${k}" checked disabled></label>`).join('')}
    </div>`;
}
async function mountAlerts(api) {
  const g = api.el.querySelector('#alertsGroup'); if (!g) return;
  const show = r => {
    g.removeAttribute('aria-busy');
    g.querySelectorAll('[data-alert]').forEach(x => { x.checked = r.prefs?.[x.dataset.alert] !== false; x.disabled = false; });
    g.querySelector('#alertsDev').textContent = r.devices ? `Sending to ${r.devices === 1 ? (NATIVE && PUSH ? 'this iPhone' : 'your iPhone') : `${r.devices} iPhones`}.`
      : NATIVE ? 'Allow notifications for FlightView in iOS Settings to get them on this iPhone.' : 'No iPhone yet: open FlightView on your iPhone and allow notifications.';
  };
  try { show(await apiFetch('/api/alerts')); } catch { g.querySelector('#alertsDev').textContent = "Couldn't load your alert settings. Try again in a moment."; return; }
  g.addEventListener('change', async e => {
    const x = e.target.closest('[data-alert]'); if (!x) return;
    try { await apiFetch('/api/alerts', { method: 'PUT', body: JSON.stringify({ prefs: { [x.dataset.alert]: x.checked, clock: PREF.clock } }) }); }
    catch (err) { x.checked = !x.checked; toast(err.message); }
  });
}

/* ================= add / edit ================= */
const cabins = [['economy', 'Economy'], ['premium', 'Premium'], ['business', 'Business'], ['first', 'First']];
const reasons = [['leisure', 'Leisure'], ['business', 'Business'], ['other', 'Other']];
const chips = (name, opts, cur) => `<div class="chips" role="radiogroup">${opts.map(([v, l]) => `<label class="chip"><input type="radio" name="${name}" value="${v}" ${cur === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
const todayAt = tz => localParts(now(), tz || DEVICE_TZ).date;
function extrasHTML(f = {}) {
  return `<div class="form-grid"><label class="form-row"><span>Seat</span><input class="field mono" name="seat" maxlength="5" placeholder="42A" value="${esc(f.seat || '')}" autocapitalize="characters"></label>
    <label class="form-row"><span>Confirmation</span><input class="field mono" name="confirmation" maxlength="12" placeholder="ABC123" value="${esc(f.confirmation || '')}" autocapitalize="characters"></label></div>
    <div class="form-row"><span>Cabin</span>${chips('cabin', cabins, f.cabin || '')}</div>
    <div class="form-row"><span>Reason</span>${chips('reason', reasons, f.reason || '')}</div>
    <label class="form-row"><span>Notes</span><textarea class="field" name="notes" maxlength="1000" placeholder="Lounge, meal, who you're flying with">${esc(f.notes || '')}</textarea></label>`;
}
const readExtras = fd => ({ seat: (fd.get('seat') || '').trim().toUpperCase(), confirmation: (fd.get('confirmation') || '').trim().toUpperCase(), cabin: fd.get('cabin') || '', reason: fd.get('reason') || '', notes: (fd.get('notes') || '').trim() });
/* Arrival on the right day: the first arrival after departure, nearest the estimate. */
function arrivalFrom(depMs, arrTime, tz, estMs) {
  const base = localParts(depMs, tz).date; let best = NaN;
  for (let k = -1; k <= 2; k++) { const dd = new Date(Date.parse(base) + k * DAY).toISOString().slice(0, 10), t = zoned(dd, arrTime, tz); if (t > depMs && t - depMs < 30 * HOUR && (!isFinite(best) || Math.abs(t - estMs) < Math.abs(best - estMs))) best = t; }
  return best;
}
function estArr(depMs, from, to) { return depMs + ((okPt(from) && okPt(to) ? gcKm(from, to) : 800) / 800 * 60 + 30) * MIN; }

function addFlightSheet() {
  const s = openSheet({ title: 'Add a flight', left: 'Cancel', body: '', mount: api => findStep(api) });
  return s;
}
function findStep(api, prev = {}) {
  api.title('Add a flight'); api.right('');
  api.set(`<form class="find" id="findForm">
      <div class="find-row"><label class="form-row grow"><span>Flight number</span><input class="field mono big" name="number" placeholder="BA283" autocomplete="off" autocapitalize="characters" spellcheck="false" required pattern="\\s*[A-Za-z0-9]{2}\\s?\\d{1,4}[A-Za-z]?\\s*" value="${esc(prev.number || '')}" autofocus></label>
      <label class="form-row"><span>Date</span><input class="field" type="date" name="date" required value="${esc(prev.date || todayAt())}"></label></div>
      <button class="btn black wide" type="submit">${ic('search')}Find flight</button>
      <p class="form-msg" role="alert" id="findMsg"></p>
    </form>
    <button class="row-link" data-manual>${ic('pencil')}<span><b>No flight number?</b><small>Enter the airports and times yourself</small></span>${ic('chev-r', 'sm')}</button>
    <div class="sheet-sep"><span>From your bookings</span></div>
    <button class="row-link" data-paste>${ic('paste')}<span><b>Paste a confirmation</b><small>An email or itinerary from the airline or agency</small></span>${ic('chev-r', 'sm')}</button>
    <button class="row-link" data-pkpass>${ic('ticket')}<span><b>Add a boarding pass</b><small>An Apple Wallet pass (.pkpass)</small></span>${ic('chev-r', 'sm')}</button>
    <div class="inbox-slot">${inboxHTML(2)}</div>
    <div class="sheet-sep"><span>Bring your history</span></div>
    <button class="row-link" data-csv>${ic('upload')}<span><b>Import a CSV</b><small>A Flighty export, or Date, Flight, From, To</small></span>${ic('chev-r', 'sm')}</button>
    <button class="row-link" data-tb>${ic('globe')}<span><b>Import from TripBook</b><small>Flights in your TripBook trips</small></span>${ic('chev-r', 'sm')}</button>`);
  const form = api.el.querySelector('#findForm');
  form.querySelector('[name=number]').addEventListener('input', e => { const v = e.target.value.toUpperCase().replace(/\s+/g, ''); if (v !== e.target.value) e.target.value = v; });
  form.onsubmit = async e => {
    e.preventDefault(); const fd = new FormData(form), number = fd.get('number').trim().toUpperCase().replace(/\s+/g, ''), date = fd.get('date');
    const btn = form.querySelector('[type=submit]'), msg = api.el.querySelector('#findMsg'); btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>Looking up ${esc(number)}…`; msg.textContent = '';
    try {
      const r = await apiFetch(`/api/lookup?number=${encodeURIComponent(number)}&date=${encodeURIComponent(date)}`);
      const c = (r.candidates || []).map(x => ({ ...x, number: x.number || number, date: x.date || date, source: x.source || r.source }));
      if (!c.length) throw new Error('');
      if (c.length === 1) detailsStep(api, c[0], { number, date }); else pickStep(api, c, { number, date });
    } catch (err) {
      msg.innerHTML = `${esc(err.status === 404 || !err.message ? `No route found for ${number}. Check the number, or enter it by hand.` : err.message)} <button class="link" data-manual-from>Enter by hand</button>`;
      btn.disabled = false; btn.innerHTML = `${ic('search')}Find flight`;
      msg.querySelector('[data-manual-from]').onclick = () => manualStep(api, { number, date });
    }
  };
  api.el.querySelector('[data-manual]').onclick = () => { const fd = new FormData(form); manualStep(api, { number: fd.get('number').trim().toUpperCase(), date: fd.get('date') }); };
  api.el.querySelector('[data-csv]').onclick = () => { api.close(); importCSV(); };
  api.el.querySelector('[data-tb]').onclick = () => { api.close(); importTripBook(); };
  api.el.querySelector('[data-paste]').onclick = () => pasteStep(api);
  api.el.querySelector('[data-pkpass]').onclick = () => pickPass(api);
  bindCopy(api.el); refreshInbox(api.el.querySelector('.inbox-slot'), 2);
}
/* More than one match: every leg of a multi-leg number (WN1234 can be BWI → MDW → DEN → OAK) or every route the number is
   known to fly, with its times local to each airport, so the person picks the one they are on. */
function pickStep(api, cands, prev) {
  api.title('Choose your flight');
  const list = [...cands].sort((x, y) => (T(x.sched_dep) || 0) - (T(y.sched_dep) || 0));
  const timed = list.every(c => isFinite(T(c.sched_dep))), n = list.length, day = fmtDate(Date.parse(prev.date + 'T12:00:00Z'), 'UTC', { weekday: 'long', day: 'numeric', month: 'long' });
  const row = (c, i) => {
    const d = T(c.sched_dep), a = T(c.sched_arr), plus = isFinite(d) && isFinite(a) ? routeBits(c).plus : 0;
    const zones = isFinite(d) && c.from?.tz !== c.to?.tz && tzName(d, c.from?.tz) !== tzName(a, c.to?.tz);
    const times = isFinite(d) ? `${fmtTime(d, c.from?.tz)}${zones ? ` <small>${esc(tzName(d, c.from.tz))}</small>` : ''} – ${isFinite(a) ? fmtTime(a, c.to?.tz) + plusDays(plus) : '--:--'}${zones && isFinite(a) ? ` <small>${esc(tzName(a, c.to.tz))}</small>` : ''}` : 'Time to confirm';
    const extra = [isFinite(d) && isFinite(a) ? dur((a - d) / MIN, true) : '', c.aircraft?.name, c.dep_terminal && `Terminal ${c.dep_terminal}`].filter(Boolean).join(' · ');
    const label = `${timed ? `Leg ${i + 1} of ${n}` : `Route ${i + 1} of ${n}`}: ${prettyNo(c.number)} ${cityOf(c.from)} to ${cityOf(c.to)}${isFinite(d) ? `, departs ${fmtTime(d, c.from?.tz)}, arrives ${isFinite(a) ? fmtTime(a, c.to?.tz) : ''} local time` : ''}`;
    return `<button class="stub leg" data-i="${cands.indexOf(c)}" aria-label="${esc(label)}"><div class="stub-main"><div class="stub-route"><b>${esc(codeOf(c.from))}</b><i aria-hidden="true"></i><b>${esc(codeOf(c.to))}</b></div>
      <div class="stub-meta"><span class="leg-times">${times}</span></div><div class="stub-cities">${esc(cityOf(c.from))} to ${esc(cityOf(c.to))}${extra ? ` · ${esc(extra)}` : ''}</div></div>
      <div class="stub-tab" aria-hidden="true"><small>${timed ? 'LEG' : 'ROUTE'}</small><b>${i + 1}</b><small>OF ${n}</small></div></button>`;
  };
  // Between legs of one flight number: where it stops and for how long.
  const stop = (x, y) => { const g = (T(y.sched_dep) - T(x.sched_arr)) / MIN; return timed && codeOf(x.to) === codeOf(y.from) && g > 0 && g < 12 * 60
    ? `<div class="conn plain" aria-hidden="true"><span class="conn-rail"></span><span class="mono-cap">Stop · ${esc(codeOf(x.to))}</span><b class="conn-time">${esc(dur(g))}</b></div>` : ''; };
  api.set(`<p class="sheet-text">${timed ? `${esc(prettyNo(prev.number))} flies ${n} legs on ${esc(day)}. Choose the one you're on; add the others the same way.` : `${n} routes match ${esc(prettyNo(prev.number))}. Choose yours; you'll add the time next.`}</p>
    ${timed ? '<p class="form-hint">Times are local to each airport.</p>' : ''}
    <div class="stubs legs">${list.map((c, i) => (i ? stop(list[i - 1], c) : '') + row(c, i)).join('')}</div>
    <button class="btn wide" data-back style="margin-top:14px">Search again</button>`);
  api.el.querySelector('.stubs').onclick = e => { const b = e.target.closest('[data-i]'); if (b) detailsStep(api, cands[+b.dataset.i], prev); };
  api.el.querySelector('[data-back]').onclick = () => findStep(api, prev);
}
function routeCard(c) {
  return `<div class="mini-pass" aria-label="${esc(`${prettyNo(c.number)} ${cityOf(c.from)} to ${cityOf(c.to)}`)}"><div class="mp-main"><div class="mp-route"><b>${esc(codeOf(c.from))}</b>${ic('jet')}<b>${esc(codeOf(c.to))}</b></div>
    <div class="mp-sub">${esc(cityOf(c.from))} to ${esc(cityOf(c.to))}</div></div><div class="mp-stub"><b>${esc(prettyNo(c.number) || '—')}</b><small>${esc(c.airline?.name || '')}</small>${distOf(c) ? `<small>${esc(fmtDist(distOf(c)))}</small>` : ''}</div></div>`;
}
function detailsStep(api, c, prev) {
  api.title(prettyNo(c.number) || 'Your flight'); api.right('Save');
  const needTime = !c.sched_dep;
  const depL = c.sched_dep ? localParts(T(c.sched_dep), c.from?.tz) : { date: c.date || prev.date, time: '' };
  api.set(`<form id="detForm">${routeCard(c)}
    ${needTime ? `<p class="sheet-text">Found the route. Add the departure time from your booking; the arrival is estimated and you can change it.</p>
      <div class="form-grid"><label class="form-row"><span>Departs (${esc(codeOf(c.from))} time)</span><input class="field mono" type="time" name="dep" required></label>
      <label class="form-row"><span>Arrives (${esc(codeOf(c.to))} time)</span><input class="field mono" type="time" name="arr" required></label></div>`
      : `<div class="times-ok"><div><small class="mono-cap">Departs</small><b class="mono">${fmtTime(T(c.sched_dep), c.from?.tz)}</b><span>${esc(fmtDate(T(c.sched_dep), c.from?.tz))}</span></div>${ic('arrow-r')}<div><small class="mono-cap">Arrives</small><b class="mono">${fmtTime(T(c.sched_arr), c.to?.tz)}</b><span>${esc(fmtDate(T(c.sched_arr), c.to?.tz))}</span></div></div>`}
    ${c.source === 'adsbdb' ? `<p class="sheet-text">This is the route ${esc(prettyNo(c.number))} usually flies. <button type="button" class="link" data-wrong-route>Wrong route? Choose the airports</button></p>` : ''}
    ${extrasHTML()}<p class="form-msg" role="alert"></p><button hidden></button></form>`);
  const form = api.el.querySelector('form'), dep = form.querySelector('[name=dep]'), arr = form.querySelector('[name=arr]');
  const wrong = form.querySelector('[data-wrong-route]'); if (wrong) wrong.onclick = () => manualStep(api, { number: c.number || prev.number, date: c.date || prev.date });
  let arrTouched = false;
  dep?.addEventListener('input', () => { if (arrTouched || !dep.value) return; const d = zoned(depL.date, dep.value, c.from?.tz); arr.value = localParts(estArr(d, c.from, c.to), c.to?.tz).time; });
  arr?.addEventListener('input', () => { arrTouched = true; });
  const save = async () => {
    if (!form.reportValidity()) return;
    const fd = new FormData(form); const body = { ...c, ...readExtras(fd) }; delete body.id;
    if (needTime) {
      const d = zoned(depL.date, fd.get('dep'), c.from?.tz), a = arrivalFrom(d, fd.get('arr'), c.to?.tz, estArr(d, c.from, c.to));
      if (!isFinite(a)) { form.querySelector('.form-msg').textContent = 'The arrival has to be after the departure.'; return; }
      Object.assign(body, { sched_dep: iso(d), sched_arr: iso(a), duration_min: Math.round((a - d) / MIN) });
    }
    body.date = depL.date; body.status = body.status || 'scheduled';
    await saveNew(api, body);
  };
  form.onsubmit = e => { e.preventDefault(); save(); };
  api.el.querySelector('.sheet-top .r').onclick = e => { e.stopPropagation(); save(); };
  setTimeout(() => (dep || form.querySelector('[name=seat]'))?.focus(), 80);
}
async function saveNew(api, body) {
  const btn = api.el.querySelector('[data-sheet-right]'); if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try { const { flight } = await apiFetch('/api/flights', { method: 'POST', body: JSON.stringify(body) }); api.close(); replaceFlight(flight); TAB = isUpcoming(flight) ? 'up' : 'past'; syncSeg(); openDetail(flight.id); toast('Flight added'); }
  catch (e) { toast(e.message); if (btn) { btn.disabled = false; btn.textContent = 'Save'; } }
}
/* Airport search: type a code, a city or a name. */
function airportField(form, name, label, initial) {
  const wrap = form.querySelector(`[data-ap="${name}"]`); let value = initial || null, items = [], hl = -1, timer, seq = 0;
  const draw = () => {
    wrap.innerHTML = value ? `<span class="form-label">${label}</span><button type="button" class="ap-chosen" aria-label="${esc(`${label}: ${value.name}. Change`)}"><b class="mono">${esc(codeOf(value))}</b><span>${esc(value.name || '')}<small>${esc([value.city, value.country].filter(Boolean).join(', '))}</small></span>${ic('x', 'sm')}</button>`
      : `<label class="form-label" for="ap-${name}">${label}</label><div class="search">${ic('search', 'sm')}<input class="field" id="ap-${name}" placeholder="Code, city or airport" autocomplete="off" role="combobox" aria-expanded="${items.length > 0}" aria-controls="apl-${name}"></div>
        <div class="results" id="apl-${name}" role="listbox" ${items.length ? '' : 'hidden'}>${items.map((a, i) => `<button type="button" role="option" class="result ${i === hl ? 'hl' : ''}" data-i="${i}"><b class="mono">${esc(codeOf(a))}</b><span>${esc(a.name)}<small>${esc([a.city, a.country].filter(Boolean).join(', '))}</small></span></button>`).join('')}</div>`;
    if (value) wrap.querySelector('.ap-chosen').onclick = () => { value = null; items = []; draw(); wrap.querySelector('input').focus(); };
    else {
      const input = wrap.querySelector('input'); input.value = wrap.dataset.q || '';
      input.oninput = () => { wrap.dataset.q = input.value; clearTimeout(timer); const q = input.value.trim(); if (q.length < 2) { items = []; return redrawList(); } timer = setTimeout(async () => { const my = ++seq; try { const r = await apiFetch('/api/airports?q=' + encodeURIComponent(q)); if (my !== seq) return; items = (Array.isArray(r) ? r : r.airports || []).slice(0, 8); hl = items.length ? 0 : -1; redrawList(); } catch {} }, 180); };
      input.onkeydown = e => { if (e.key === 'ArrowDown') { e.preventDefault(); hl = Math.min(items.length - 1, hl + 1); redrawList(); } else if (e.key === 'ArrowUp') { e.preventDefault(); hl = Math.max(0, hl - 1); redrawList(); } else if (e.key === 'Enter' && items.length) { e.preventDefault(); pick(items[Math.max(0, hl)]); } else if (e.key === 'Escape' && items.length) { e.stopPropagation(); items = []; redrawList(); } };
      wrap.querySelector('.results').onmousedown = e => { const b = e.target.closest('[data-i]'); if (b) { e.preventDefault(); pick(items[+b.dataset.i]); } };
    }
  };
  const redrawList = () => { const r = wrap.querySelector('.results'); if (!r) return; r.hidden = !items.length; wrap.querySelector('input').setAttribute('aria-expanded', items.length > 0); r.innerHTML = items.map((a, i) => `<button type="button" role="option" class="result ${i === hl ? 'hl' : ''}" data-i="${i}"><b class="mono">${esc(codeOf(a))}</b><span>${esc(a.name)}<small>${esc([a.city, a.country].filter(Boolean).join(', '))}</small></span></button>`).join(''); };
  const pick = a => { value = a; items = []; wrap.dataset.q = ''; draw(); form.dispatchEvent(new Event('airport')); setTimeout(() => wrap.querySelector('.ap-chosen')?.focus(), 0); };
  draw();
  return { get: () => value };
}
function manualStep(api, prev = {}, edit = null) { flightForm(edit, api, prev); }
/* Manual entry and editing share one form. */
function flightForm(f, api0, prev = {}) {
  const api = api0 || openSheet({ title: 'Edit flight', left: 'Cancel', right: 'Save', body: '' });
  api.title(f ? 'Edit flight' : 'Enter a flight'); api.right('Save');
  const dl = f ? localParts(depT(f), f.from?.tz) : { date: prev.date || todayAt(), time: '' }, al = f ? localParts(arrT(f), f.to?.tz) : { time: '' };
  const tw = f && (isFinite(T(f.act_dep)) || isFinite(T(f.est_dep))) ? '<p class="quiet">You are changing the scheduled times. Live times from the airline still show when known.</p>' : '';
  api.set(`<form id="manForm">
    <div class="ap-pair"><div class="ap-field" data-ap="from"></div><div class="ap-field" data-ap="to"></div></div>
    <div class="form-grid three"><label class="form-row"><span>Date</span><input class="field" type="date" name="date" required value="${esc(f ? (localParts(schedDep(f), f.from?.tz).date) : dl.date)}"></label>
      <label class="form-row"><span>Departs</span><input class="field mono" type="time" name="dep" required value="${esc(f ? localParts(schedDep(f), f.from?.tz).time : '')}"></label>
      <label class="form-row"><span>Arrives</span><input class="field mono" type="time" name="arr" required value="${esc(f ? localParts(schedArr(f), f.to?.tz).time : al.time)}"></label></div>
    <p class="form-hint">Times are local at each airport.</p>${tw}
    <div class="form-grid"><label class="form-row"><span>Flight number <em>optional</em></span><input class="field mono" name="number" maxlength="8" placeholder="UA1" autocapitalize="characters" value="${esc(f ? f.number : prev.number || '')}"></label>
      <label class="form-row"><span>Aircraft <em>optional</em></span><input class="field" name="aircraft" maxlength="60" placeholder="Boeing 787-9" value="${esc(f?.aircraft?.name || '')}"></label></div>
    ${extrasHTML(f || {})}
    ${f ? `<div class="form-row"><span>Status</span>${chips('status', [['', 'Automatic'], ['cancelled', 'Cancelled'], ['diverted', 'Diverted']], /^(cancelled|diverted)$/.test(f.status) ? f.status : '')}</div>` : ''}
    <p class="form-msg" role="alert"></p><button hidden></button></form>`);
  const form = api.el.querySelector('form');
  const from = airportField(form, 'from', 'From', f?.from), to = airportField(form, 'to', 'To', f?.to);
  let arrTouched = !!f; const depI = form.querySelector('[name=dep]'), arrI = form.querySelector('[name=arr]');
  const guess = () => { if (arrTouched || !depI.value || !from.get() || !to.get()) return; const d = zoned(form.date.value, depI.value, from.get().tz); arrI.value = localParts(estArr(d, from.get(), to.get()), to.get().tz).time; };
  depI.oninput = guess; form.addEventListener('airport', guess); arrI.oninput = () => { arrTouched = true; };
  form.querySelector('[name=number]').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/\s+/g, ''); });
  const save = async () => {
    const msg = form.querySelector('.form-msg'); msg.textContent = '';
    if (!from.get() || !to.get()) { msg.textContent = 'Choose both airports.'; return; }
    if (!form.reportValidity()) return;
    const fd = new FormData(form), a1 = from.get(), a2 = to.get();
    const d = zoned(fd.get('date'), fd.get('dep'), a1.tz), a = arrivalFrom(d, fd.get('arr'), a2.tz, estArr(d, a1, a2));
    if (!isFinite(a)) { msg.textContent = 'The arrival has to be after the departure (within 30 hours).'; return; }
    const ac = (fd.get('aircraft') || '').trim();
    const body = { number: (fd.get('number') || '').trim(), date: fd.get('date'), from: a1, to: a2, sched_dep: iso(d), sched_arr: iso(a), duration_min: Math.round((a - d) / MIN),
      aircraft: ac ? { ...(f?.aircraft || {}), name: ac } : f?.aircraft?.code ? { ...f.aircraft, name: '' } : null, ...readExtras(fd) };
    if (f) {
      const st = fd.get('status'); body.status = st || (/^(cancelled|diverted)$/.test(f.status) ? 'scheduled' : f.status || 'scheduled');
      if (body.from.iata !== f.from?.iata || body.to.iata !== f.to?.iata) body.distance_km = Math.round(gcKm(a1, a2));
      const btn = api.el.querySelector('[data-sheet-right]'); btn.disabled = true;
      try { const { flight } = await apiFetch('/api/flights/' + f.id, { method: 'PATCH', body: JSON.stringify(body) }); api.close(); replaceFlight(flight); toast('Saved'); }
      catch (e) { btn.disabled = false; toast(e.message); }
    } else { body.source = 'manual'; body.status = 'scheduled'; body.distance_km = Math.round(gcKm(a1, a2)); await saveNew(api, body); }
  };
  form.onsubmit = e => { e.preventDefault(); save(); };
  api.el.querySelector('.sheet-top .r').onclick = e => { e.stopPropagation(); save(); };
}

/* ================= import ================= */
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true; else if (c === ',' || c === ';' && !text.slice(0, 200).includes(',')) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
function importCSV() {
  const pick = $('#csvPick'); pick.value = '';
  pick.onchange = async () => { const file = pick.files[0]; if (!file) return; csvPreview(await file.text(), file.name); };
  pick.click();
}
async function csvPreview(text, name) {
  const api = openSheet({ title: 'Import flights', left: 'Cancel', body: '<div class="loading"><span></span>Reading the file…</div>' });
  const rows = parseCSV(text); if (rows.length < 2) return api.set(`<p class="sheet-text">${esc(name)} has no flights we can read. Use a Flighty export, or columns Date, Flight, From, To.</p>`);
  const head = rows[0].map(h => h.trim().toLowerCase()), col = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } for (const n of names) { const i = head.findIndex(h => h.startsWith(n)); if (i >= 0) return i; } return -1; };
  const C = { date: col('date'), airline: col('airline'), flight: col('flight', 'flight number', 'number'), from: col('from', 'origin', 'departure airport'), to: col('to', 'destination', 'arrival airport'),
    depT: col('dep terminal', 'departure terminal'), depG: col('dep gate', 'departure gate'), arrT: col('arr terminal', 'arrival terminal'), arrG: col('arr gate', 'arrival gate'), cx: col('canceled', 'cancelled'), div: col('diverted to'),
    gds: col('gate departure (scheduled)', 'scheduled departure', 'departure time', 'dep time', 'departure'), gda: col('gate departure (actual)'), tos: col('take off (scheduled)'), toa: col('take off (actual)'),
    gas: col('gate arrival (scheduled)', 'scheduled arrival', 'arrival time', 'arr time', 'arrival'), gaa: col('gate arrival (actual)'), lds: col('landing (scheduled)'), lda: col('landing (actual)'),
    ac: col('aircraft type name', 'aircraft'), tail: col('tail number', 'registration'), pnr: col('pnr', 'confirmation'), seat: col('seat'), cabin: col('cabin class', 'cabin'), reason: col('flight reason', 'reason'), notes: col('notes') };
  if (C.from < 0 || C.to < 0 || C.date < 0) return api.set('<p class="sheet-text">This file needs at least Date, From and To columns (a Flighty export has them).</p>');
  const get = (r, k) => (C[k] >= 0 ? String(r[C[k]] ?? '').trim() : '');
  const data = rows.slice(1);
  // Look up each airport and airline code once.
  const codes = [...new Set(data.flatMap(r => [get(r, 'from'), get(r, 'to')]).map(s => s.toUpperCase()).filter(s => /^[A-Z0-9]{3,4}$/.test(s)))];
  const al = [...new Set(data.map(r => get(r, 'airline').toUpperCase()).filter(s => /^[A-Z0-9]{2,3}$/.test(s)))];
  const AP = {}, AL = {}; let done = 0;
  const step = () => api.set(`<div class="loading"><span></span>Finding airports ${done} of ${codes.length + al.length}…</div>`);
  step();
  const pool = async (list, fn) => { const q = [...list]; await Promise.all(Array.from({ length: 6 }, async () => { while (q.length) { const x = q.shift(); try { await fn(x); } catch {} done++; if (done % 5 === 0) step(); } })); };
  await pool(codes, async c => { const r = await apiFetch('/api/airports?q=' + c); const l = Array.isArray(r) ? r : r.airports || []; AP[c] = l.find(a => a.iata === c || a.icao === c) || null; });
  await pool(al, async c => { const r = await apiFetch('/api/airlines?q=' + c); const l = Array.isArray(r) ? r : r.airlines || []; AL[c] = l.find(a => a.iata === c || a.icao === c) || null; });
  const flights = [], bad = [];
  for (const r of data) {
    const a1 = AP[get(r, 'from').toUpperCase()], a2 = AP[get(r, 'to').toUpperCase()], rawDate = get(r, 'date');
    const date = (/^\d{4}-\d{2}-\d{2}/.exec(rawDate) || [])[0] || (() => { const t = Date.parse(rawDate); return isFinite(t) ? new Date(t - new Date(t).getTimezoneOffset() * MIN).toISOString().slice(0, 10) : ''; })();
    if (!a1 || !a2 || !date) { bad.push(r); continue; }
    const t = (k, tz) => { const v = get(r, k); if (!v) return null; if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(v)) return iso(Date.parse(v)); const m = /(\d{4}-\d{2}-\d{2})?[T\s]*(\d{1,2}):(\d{2})/.exec(v); if (!m) return null; return iso(zoned(m[1] || date, `${m[2].padStart(2, '0')}:${m[3]}`, tz)); };
    let num = get(r, 'flight').toUpperCase().replace(/\s+/g, ''); const alc = get(r, 'airline').toUpperCase(), airline = AL[alc] || null;
    if (/^\d{1,4}[A-Z]?$/.test(num) && (airline?.iata || /^[A-Z0-9]{2}$/.test(alc))) num = (airline?.iata || alc) + num;
    const cab = get(r, 'cabin').toLowerCase(), rea = get(r, 'reason').toLowerCase(), cx = /^(true|yes|1|y)$/i.test(get(r, 'cx'));
    const gate = t('gds', a1.tz) && t('gas', a2.tz), sd = gate ? t('gds', a1.tz) : t('tos', a1.tz) || t('gds', a1.tz), sa = gate ? t('gas', a2.tz) : t('lds', a2.tz) || t('gas', a2.tz);
    flights.push({ number: /^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.test(num) ? num : '', airline: airline ? { iata: airline.iata, icao: airline.icao, name: airline.name } : null, date, from: a1, to: a2,
      sched_dep: sd, sched_arr: sa && sd && T(sa) > T(sd) ? sa : null, act_dep: gate ? t('gda', a1.tz) || t('toa', a1.tz) : t('toa', a1.tz) || t('gda', a1.tz), act_arr: gate ? t('gaa', a2.tz) || t('lda', a2.tz) : t('lda', a2.tz) || t('gaa', a2.tz),
      dep_terminal: get(r, 'depT'), dep_gate: get(r, 'depG'), arr_terminal: get(r, 'arrT'), arr_gate: get(r, 'arrG'),
      status: cx ? 'cancelled' : get(r, 'div') ? 'diverted' : 'scheduled', aircraft: get(r, 'ac') || get(r, 'tail') ? { name: get(r, 'ac'), code: '', reg: get(r, 'tail') } : null,
      seat: get(r, 'seat').toUpperCase(), cabin: /first/.test(cab) ? 'first' : /business/.test(cab) ? 'business' : /premium/.test(cab) ? 'premium' : /economy|coach/.test(cab) ? 'economy' : '',
      reason: /leisure|personal/.test(rea) ? 'leisure' : /business/.test(rea) ? 'business' : rea ? 'other' : '', confirmation: get(r, 'pnr').toUpperCase(), notes: get(r, 'notes'), source: 'import',
      distance_km: Math.round(gcKm(a1, a2)) });
  }
  if (!flights.length) return api.set(`<p class="sheet-text">None of the ${data.length} rows had airports we recognise. Check the From and To columns hold airport codes like SFO.</p>`);
  const years = flights.map(f => f.date.slice(0, 4)).sort(), km = flights.reduce((s, f) => s + (f.distance_km || 0), 0);
  api.set(`<div class="import-sum"><b class="mono">${fmtNum(flights.length)}</b><span>flights found in ${esc(name)}</span></div>
    <p class="sheet-text">${years[0] === years[years.length - 1] ? years[0] : `${years[0]} to ${years[years.length - 1]}`} · ${esc(fmtDist(km))}${bad.length ? ` · ${bad.length} ${bad.length === 1 ? 'row' : 'rows'} skipped (airport not found)` : ''}. Flights you already have are skipped.</p>
    <div class="stubs preview">${flights.slice(0, 6).map(f => `<div class="stub static"><div class="stub-main"><div class="stub-route"><b>${esc(codeOf(f.from))}</b><i></i><b>${esc(codeOf(f.to))}</b></div><div class="stub-meta"><span class="mono">${esc(prettyNo(f.number) || '—')}</span><span>${esc(f.date)}</span></div></div></div>`).join('')}</div>
    ${flights.length > 6 ? `<p class="quiet center">and ${flights.length - 6} more</p>` : ''}
    <button class="btn black wide" data-go>Import ${fmtNum(flights.length)} ${flights.length === 1 ? 'flight' : 'flights'}</button>`);
  api.el.querySelector('[data-go]').onclick = e => runImport(api, flights, e.currentTarget);
}
async function runImport(api, flights, btn) {
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Importing…';
  try {
    let added = 0, skipped = 0;
    for (let i = 0; i < flights.length; i += 2000) { const r = await apiFetch('/api/flights/import', { method: 'POST', body: JSON.stringify({ flights: flights.slice(i, i + 2000) }) }); added += r.added || 0; skipped += r.skipped || 0; }
    api.close(); toast(`Added ${added} ${added === 1 ? 'flight' : 'flights'}${skipped ? `, skipped ${skipped} you already had` : ''}`);
    await loadFlights(true);
  } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Try again'; }
}
async function importTripBook() {
  const api = openSheet({ title: 'Import from TripBook', left: 'Cancel', body: '<div class="loading"><span></span>Looking through your TripBook trips…</div>' });
  try {
    const { drafts = [] } = await apiFetch('/api/tripbook-flights');
    const have = new Set(FLIGHTS.map(f => `${f.number}|${f.date}`)), list = drafts.map(d => ({ ...d, _have: have.has(`${d.number}|${d.date}`), _noRoute: !d.from || !d.to }));
    if (!list.length) return api.set('<p class="sheet-text">No flights found in your TripBook trips. Flights show up here when a trip has a flight stop or reservation with a flight number, like "BA 283".</p>');
    api.set(`<p class="sheet-text">${list.length} ${list.length === 1 ? 'flight' : 'flights'} in your trips. Choose the ones to add.</p>
      <form class="checklist">${list.map((d, i) => `<label class="check-row"><input type="checkbox" name="i" value="${i}" ${d._have || d._noRoute ? 'disabled' : 'checked'}><span class="stub-route sm"><b>${esc(d.from ? codeOf(d.from) : '···')}</b><i></i><b>${esc(d.to ? codeOf(d.to) : '···')}</b></span>
        <span class="cr-meta"><b class="mono">${esc(prettyNo(d.number))}</b> · ${esc(fmtDate(Date.parse(d.date + 'T12:00:00Z'), 'UTC', { day: 'numeric', month: 'short', year: 'numeric' }))}<small>${esc(d._have ? 'Already in FlightView' : d._noRoute ? 'Route not found. Add it by hand with the + button.' : d.notes || '')}</small></span></label>`).join('')}</form>
      <p class="quiet">Flights without a departure time get one estimated from the trip's day; check them after importing.</p>
      <button class="btn black wide" data-go>Add selected flights</button>`);
    api.el.querySelector('[data-go]').onclick = e => {
      const pick = [...api.el.querySelectorAll('input[name=i]:checked')].map(x => list[+x.value]).map(({ _have, _noRoute, ...d }) => ({ ...d, source: 'tripbook' }));
      if (!pick.length) return toast('Choose at least one flight');
      runImport(api, pick, e.currentTarget);
    };
  } catch (e) { api.set(`<p class="sheet-text">${esc(e.message)}</p>`); }
}

/* ================= passport ================= */
const regionName = (() => { let dn; try { dn = new Intl.DisplayNames(['en'], { type: 'region' }); } catch {} return c => { try { return (dn && c && dn.of(c.toUpperCase())) || c || ''; } catch { return c || ''; } }; })();
const hash = s => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 2166136261);
function stats(year) {
  const rows = analyticsRows().filter(r => !year || r.year === year), fl = rows.map(r => r.f);
  const count = (key, list = fl) => { const m = new Map(); for (const f of list) for (const k of [].concat(key(f))) if (k) m.set(k, (m.get(k) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]); };
  const km = rows.reduce((s, r) => s + r.km, 0), mins = rows.reduce((s, r) => s + r.minutes, 0);
  const apInfo = new Map(); fl.forEach(f => [f.from, f.to].forEach(a => apInfo.set(codeOf(a), a)));
  const airports = count(f => [codeOf(f.from), codeOf(f.to)]), airlines = count(f => airlineName(f) || f.airline?.iata), aircraft = count(f => f.aircraft?.name || f.aircraft?.code);
  const routes = count(f => [codeOf(f.from), codeOf(f.to)].sort().join(' ⇄ ')), countries = count(f => [...new Set([f.from?.country, f.to?.country])]);
  const months = count(f => localParts(depT(f), f.from?.tz).date.slice(0, 7));
  // First arrival in each country (or first departure for a country you have only left from).
  const firsts = new Map();
  for (const f of [...fl].sort((a, b) => depT(a) - depT(b))) {
    if (f.from?.country && !firsts.has(f.from.country)) firsts.set(f.from.country, { at: depT(f), ap: f.from, dep: true });
    if (f.to?.country) { const cur = firsts.get(f.to.country); if (!cur || (cur.dep && cur.at > arrT(f))) firsts.set(f.to.country, { at: arrT(f), ap: f.to }); }
  }
  const byDist = [...fl].sort((a, b) => distOf(b) - distOf(a));
  const delays = fl.map(arrDelay).filter(d => isFinite(d) && d > 0);
  const home = (() => { const deps = count(f => codeOf(f.from)); return deps[0]?.[0] || airports[0]?.[0] || ''; })();
  return { fl, km, mins, airports, airlines, aircraft, routes, countries, months, firsts, apInfo, home,
    longest: byDist[0], shortest: byDist[byDist.length - 1], first: [...fl].sort((a, b) => depT(a) - depT(b))[0], redEyes: fl.filter(isRedEye).length,
    delayMin: delays.length ? delays.reduce((s, d) => s + d, 0) : null };
}
function mrz(name, s, since) {
  const clean = x => String(x).toUpperCase().normalize('NFD').replace(/[^A-Z0-9 ]/g, '').trim().replace(/\s+/g, '<');
  const pad = x => (x + '<'.repeat(44)).slice(0, 44);
  return [pad(`P<FLV<<${clean(name || 'TRAVELLER')}`), pad(`${s.fl.length}FLT<<${Math.round(s.km)}KM<<${s.airports.length}APT<<${s.countries.length}CTY<<${since || ''}`)];
}
function identityPage(s, yr) {
  const me = SHARED ? {} : session(), name = me.name || (me.email || '').split('@')[0] || 'Traveller';
  const allFirst = FLIGHTS.filter(flown).sort((a, b) => depT(a) - depT(b))[0];
  const since = allFirst ? localParts(depT(allFirst), allFirst.from?.tz).date.slice(0, 4) : '—';
  const [l1, l2] = mrz(name, s, since === '—' ? '' : since), home = s.apInfo.get(s.home);
  const fld = (k, v, cls = '') => `<div class="idf ${cls}"><small>${k}</small><b>${esc(v)}</b></div>`;
  return `<section class="id-page" aria-label="Passport identity page">
    <svg class="guilloche" viewBox="0 0 400 240" preserveAspectRatio="none" aria-hidden="true">${Array.from({ length: 9 }, (_, i) => `<path d="M0 ${40 + i * 18} C 60 ${10 + i * 18}, 120 ${80 + i * 18}, 200 ${40 + i * 18} S 340 ${i * 18}, 400 ${40 + i * 18}"/>`).join('')}</svg>
    <div class="id-top"><span>FlightView</span><span>Passport</span><span class="mono">P&lt;FLV</span></div>
    <div class="id-body">
      <div class="id-mono" aria-hidden="true"><b>${esc(initials(name))}</b><svg class="ic"><use href="#i-mark"/></svg></div>
      <div class="id-fields">
        ${fld('Name', name, 'wide')}
        ${fld('Member since', since)}${fld('Home airport', s.home ? `${s.home}${home?.city ? ' · ' + home.city : ''}` : '—')}
        ${fld(yr ? `Flights in ${yr}` : 'Flights', fmtNum(s.fl.length))}${fld('Distance', fmtDist(s.km) || '0 ' + unit())}
      </div>
    </div>
    <div class="mrz" aria-label="Machine-readable zone"><span>${esc(l1)}</span><span>${esc(l2)}</span></div>
  </section>`;
}
function analyticsRows() { return FlightAnalytics.records(FLIGHTS.map(f => ({ ...f, distance_km: distOf(f) })), now()); }
const pct = n => n == null ? '—' : `${Math.round(n)}%`;
const analyticsValue = (s, metric) => metric === 'km' ? fmtDist(s.km) || `0 ${unit()}` : metric === 'minutes' ? dur(s.minutes, true) || '0 min' : `${fmtNum(s.count)} ${s.count === 1 ? 'flight' : 'flights'}`;
const analyticsMetric = metric => ({ count: 'Flights', km: 'Distance', minutes: 'Flight time' }[metric]);
const analyticsStat = (value, label, note = '') => `<div class="an-stat"><small>${esc(label)}</small><b>${esc(value)}</b>${note ? `<span>${esc(note)}</span>` : ''}</div>`;
let PP_YEAR = '';
const AN = { dimension: 'airline', metric: 'count', route: '', routeSort: 'count', search: '' };
function analyticsActivity(rows, year) {
  const months = FlightAnalytics.activity(rows, year), max = Math.max(1, ...months.map(m => m[AN.metric]));
  return `<section class="an-card an-activity"><div class="an-section-head"><div><h2>Your flights by day</h2></div><span class="an-caption">${year || `${months[0].key} → ${months.at(-1).key}`}</span></div>
    <div class="an-months" role="list" aria-label="Monthly ${analyticsMetric(AN.metric).toLowerCase()}">${months.map(m => `<div role="listitem" class="an-month" title="${m.key}: ${esc(analyticsValue(m, AN.metric))}" aria-label="${m.key}: ${esc(analyticsValue(m, AN.metric))}"><span class="an-month-value">${AN.metric === 'count' ? m.count || '' : ''}</span><div class="an-month-track"><i style="height:${m[AN.metric] / max * 100}%"></i></div><small>${m.yearly ? m.key : fmtDate(Date.parse(m.key + '-15T12:00:00Z'), 'UTC', { month: 'narrow' })}</small></div>`).join('')}</div><p class="an-caption">${analyticsMetric(AN.metric)} by departure ${months[0]?.yearly ? 'year' : 'month'} · airport local dates</p></section>`;
}
function analyticsBreakdown(rows) {
  const groups = FlightAnalytics.groups(rows, AN.dimension, AN.metric), total = FlightAnalytics.summarize(rows)[AN.metric];
  const label = k => AN.dimension === 'country' ? regionName(k) : k;
  return `<section class="an-card"><div class="an-section-head"><div><h2>Your flights by ${{ airline: 'airline', airport: 'departure airport', country: 'destination country', aircraft: 'aircraft', cabin: 'cabin', reason: 'reason' }[AN.dimension] || 'airline'}</h2></div></div>
    <label class="an-control"><span>Break down by</span><select id="anDimension">${[['airline', 'Airline'], ['airport', 'Departure airport'], ['country', 'Destination country'], ['aircraft', 'Aircraft'], ['cabin', 'Cabin'], ['reason', 'Reason']].map(([v, l]) => `<option value="${v}" ${AN.dimension === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <ol class="an-ranking">${groups.slice(0, 6).map(g => `<li><div><span>${esc(label(g.key))}</span><b>${esc(analyticsValue(g, AN.metric))}</b></div><div class="an-meter" aria-hidden="true"><i style="width:${total ? g[AN.metric] / total * 100 : 0}%"></i></div><small>${pct(total ? g[AN.metric] / total * 100 : 0)} of ${analyticsMetric(AN.metric).toLowerCase()}${AN.metric !== 'count' ? ` · ${g.count} flights` : ''}</small></li>`).join('')}</ol>
    ${groups.length > 6 ? `<p class="an-caption">Top 6 of ${groups.length} groups · all groups included in totals</p>` : ''}</section>`;
}
function analyticsPatterns(rows, s) {
  const max = Math.max(1, ...s.weekdays), domesticKnown = s.domestic + s.international;
  const split = (label, a, b, left, right) => `<div class="an-split"><div><b>${label}</b><span>${a + b ? pct(a / (a + b) * 100) : '—'} ${left.toLowerCase()}</span></div><div class="an-meter dual" aria-hidden="true"><i style="width:${a + b ? a / (a + b) * 100 : 0}%"></i></div><small>${left} ${a} <span>${right} ${b}</span></small></div>`;
  return `<section class="an-card"><h2>Your flying habits</h2><div class="an-week" aria-label="Flights by day of week">${s.weekdays.map((n, i) => `<div style="--level:${n / max}" aria-label="${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][i]}: ${n} flights"><small>${['M', 'T', 'W', 'T', 'F', 'S', 'S'][i]}</small><b>${n}</b></div>`).join('')}</div><p class="an-caption">Departures by local weekday</p>
    ${split('Borders crossed', s.domestic, s.international, 'Domestic', 'International')}
    ${domesticKnown < s.count ? `<p class="an-caption">${s.count - domesticKnown} flights without country data</p>` : ''}
    <div class="an-range"><span>Short haul <b>${s.short}</b><small>&lt; 1,500 km</small></span><span>Medium <b>${s.medium}</b><small>1,500–3,999 km</small></span><span>Long haul <b>${s.long}</b><small>4,000+ km</small></span></div>
    ${s.distanceKnown < s.count ? `<p class="an-caption">${s.count - s.distanceKnown} distances unknown</p>` : ''}</section>`;
}
function analyticsReliability(rows, s) {
  const measured = rows.filter(r => r.delay !== null), early = measured.filter(r => r.delay < 0).length, late = measured.filter(r => r.delay >= 15).length;
  return `<section class="an-card an-reliability"><h2>Your on-time arrival history</h2><div class="an-reliability-main"><strong>${pct(s.onTime)}</strong><div><b>arrived within 15 min</b><span>${s.measured} of ${s.count} flights have actual arrival data</span></div></div>
    <div class="an-arrival-dots" aria-label="Arrival record, oldest to newest">${rows.slice(-60).map(r => `<span class="${r.delay === null ? 'unknown' : r.delay >= 15 ? 'late' : 'ontime'}" role="img" aria-label="${esc(r.date + ' ' + prettyNo(r.f.number) + ': ' + (r.delay === null ? 'actual arrival unknown' : r.delay >= 15 ? Math.round(r.delay) + ' minutes late' : 'within 15 minutes'))}" title="${esc(r.date + ': ' + (r.delay === null ? 'No actual arrival' : Math.round(r.delay) + ' min versus schedule'))}"></span>`).join('')}</div>
    <p class="an-caption"><i class="an-dot ontime"></i> Within 15 min <i class="an-dot late"></i> 15+ min late <i class="an-dot unknown"></i> Unknown · latest ${Math.min(60, rows.length)} flights</p>
    <div class="an-mini-grid">${analyticsStat(s.medianDelay == null ? '—' : `${s.medianDelay > 0 ? '+' : ''}${Math.round(s.medianDelay)} min`, 'Median arrival', 'Signed vs schedule')}${analyticsStat(s.measured ? dur(s.delayMinutes, true) : '—', 'Total arrival delay', `${early} early · ${late} late by 15+ min`)}</div></section>`;
}
function routeDetail(route) {
  if (!route) return '<p class="an-caption">Select a route to see its story.</p>';
  const codes = [...new Set(route.key.split('~'))], rows = route.rows, first = rows[0], last = rows.at(-1);
  const directional = codes.map(from => { const r = rows.filter(r => codeOf(r.f.from) === from); return { from, to: codes.find(c => c !== from) || from, rows: r, ...FlightAnalytics.summarize(r) }; });
  const carriers = FlightAnalytics.groups(rows, 'airline'), lead = carriers[0];
  return `<div class="an-route-heading"><span class="mono-cap">Route dossier</span><h3>${esc(codes.join(' ⇄ '))}</h3><p>${esc(codes.map(c => { const f = rows.find(r => codeOf(r.f.from) === c || codeOf(r.f.to) === c)?.f; return cityOf(codeOf(f?.from) === c ? f.from : f?.to); }).join(' / '))}</p></div>
    <div class="an-mini-grid route-totals">${analyticsStat(String(route.count), 'Flights')}${analyticsStat(fmtDist(route.km) || '—', 'Total distance')}${analyticsStat(route.timed ? dur(route.minutes, true) : '—', 'Flight time')}${analyticsStat(pct(route.onTime), 'On-time arrivals', `${route.measured} recorded`)}</div>
    <div class="an-route-note">${route.count > 1 ? `<b>${pct(route.count / AN_TOTAL * 100)}</b> of flights in this period` : 'The start of a new connection'}${lead ? ` · ${esc(lead.key)} flown ${lead.count}×` : ''}</div>
    ${directional.map(d => { const times = d.rows.map(r => r.actualDuration).filter(v => v !== null), avg = FlightAnalytics.mean(times); return `<div class="an-direction"><div><b class="mono">${esc(d.from)} → ${esc(d.to)}</b><span>${d.count} flights</span></div><div class="an-meter" aria-hidden="true"><i style="width:${d.count / route.count * 100}%"></i></div><div><span>${avg === null ? 'No actual duration yet' : `${dur(avg, true)} average`}</span><span>${pct(d.onTime)} on time · ${d.measured} recorded</span></div>${times.length ? `<small>Fastest ${dur(Math.min(...times), true)} · slowest ${dur(Math.max(...times), true)} · ${times.length} recorded</small>` : ''}</div>`; }).join('')}
    ${carriers.length > 1 ? `<h4>Who you fly here</h4><div class="an-carriers"><div><span>Airline</span><span>Flights</span><span>On time</span></div>${carriers.slice(0, 5).map(c => `<div><b>${esc(c.key)}</b><span>${c.count}</span><span>${pct(c.onTime)}<small>${c.measured} recorded</small></span></div>`).join('')}</div>` : ''}
    <div class="an-route-dates"><span>First in period<b>${esc(first.date)}</b></span><span>Latest<b>${esc(last.date)}</b></span></div>
    <details class="an-log"><summary>Flight log <span>${route.count} flights</span></summary><div class="an-flight-log">${[...rows].reverse().map(r => `<button data-an-flight="${esc(r.f.id)}"><span><b>${esc(prettyNo(r.f.number) || 'Flight')}</b><small>${esc(codeOf(r.f.from))} → ${esc(codeOf(r.f.to))} · ${esc(r.date)}</small></span><span>${r.minutes ? dur(r.minutes, true) : '—'}${ic('chev-r', 'sm')}</span></button>`).join('')}</div></details>`;
}
let AN_TOTAL = 0;
function drawAnalyticsRoutes(rows) {
  const root = $('#anRouteList'), detail = $('#anRouteDetail'); if (!root || !detail) return;
  const all = FlightAnalytics.routes(rows, AN.routeSort), q = AN.search.trim().toLowerCase();
  const list = all.filter(r => !q || r.rows.some(x => [codeOf(x.f.from), codeOf(x.f.to), cityOf(x.f.from), cityOf(x.f.to)].some(v => v.toLowerCase().includes(q))));
  if (!list.some(r => r.key === AN.route)) AN.route = list[0]?.key || '';
  root.innerHTML = list.length ? list.map(r => `<button class="an-route-row" data-an-route="${esc(r.key)}" aria-pressed="${r.key === AN.route}"><span><b>${esc(r.key.split('~').join(' ⇄ '))}</b><small>${r.count} flights · ${esc(fmtDist(r.km) || 'Distance unknown')}</small></span><span>${esc(analyticsValue(r, AN.routeSort))}${ic('chev-r', 'sm')}</span></button>`).join('') : '<p class="an-caption an-no-route">No matching routes. Try an airport code or city.</p>';
  detail.innerHTML = routeDetail(list.find(r => r.key === AN.route));
}
/* The dashboard's pieces, shared by the full-screen view (desktop) and the Analytics card (phones). */
function analyticsParts(year) {
  const all = analyticsRows(), rows = all.filter(r => !year || r.year === year), s = FlightAnalytics.summarize(rows), ys = [...new Set(all.map(r => r.year))].sort().reverse();
  AN_TOTAL = s.count;
  const returning = s.count - s.routes, topRoute = FlightAnalytics.routes(rows)[0];
  const toolbar = `<div class="an-toolbar"><nav class="years" aria-label="Analytics year">${['', ...ys].map(y => `<button class="year-chip" data-year="${y}" aria-pressed="${y === year}">${y || 'All time'}</button>`).join('')}</nav><div class="an-metrics" role="group" aria-label="Chart measure">${['count', 'km', 'minutes'].map(m => `<button data-an-metric="${m}" aria-pressed="${AN.metric === m}">${analyticsMetric(m)}</button>`).join('')}</div></div>`;
  if (!s.count) return { rows, s, toolbar, hero: '', rest: '', empty: `<div class="empty an-empty"><span class="mono-cap">Your flying history</span><h2>Every flight adds perspective.</h2><p>${year ? `No completed flights in ${esc(year)}.` : 'Add a past flight or import your history to discover your travel patterns, favourite routes and arrival reliability.'}</p><button class="btn black" data-pp="add">${ic('plus')}Add a past flight</button></div>` };
  const hero = `<section class="an-hero"><div><span class="mono-cap">FlightView / ${esc(year || 'Your flying history')}</span><h2>You've flown ${fmtNum(s.routes)} ${s.routes === 1 ? 'route' : 'routes'} across ${s.countries} ${s.countries === 1 ? 'country' : 'countries'}.</h2></div><div class="an-hero-orbit" aria-hidden="true"><span>↗</span><small>${(s.km / AROUND_KM).toFixed(1)}× AROUND EARTH</small></div><div class="an-hero-stats">${analyticsStat(fmtNum(s.count), 'Flights flown')}${analyticsStat(fmtDist(s.km) || '—', 'Distance')}${analyticsStat(s.timed ? dur(s.minutes, true) : '—', 'Flight time', `${s.actualTimed} actual`)}${analyticsStat(String(s.airports), 'Airports', `${s.countries} countries · ${s.routes} routes`)}</div></section>`;
  const rest = () => `<div class="an-insights"><div><b>${pct(s.repeatShare)}</b><span>${returning} repeat ${returning === 1 ? 'journey' : 'journeys'}</span></div><div><b>${s.avgMinutes == null ? '—' : dur(s.avgMinutes, true)}</b><span>${s.avgKm == null ? 'Distance not recorded' : fmtDist(s.avgKm) + ' average distance'}</span></div><div><small>Your most-flown connection</small><b>${esc(topRoute.key.split('~').join(' ⇄ '))}</b><span>${topRoute.count} ${topRoute.count === 1 ? 'flight' : 'flights'}</span></div></div>
    <div class="an-grid">${analyticsActivity(rows, year)}${analyticsBreakdown(rows)}${analyticsPatterns(rows, s)}${analyticsReliability(rows, s)}</div>
    <section class="an-card an-explorer"><div class="an-section-head"><div><h2>Route details</h2><p class="an-caption">Choose a route to compare directions and revisit each flight.</p></div><label class="an-control"><span>Sort routes</span><select id="anRouteSort">${['count', 'km', 'minutes'].map(m => `<option value="${m}" ${AN.routeSort === m ? 'selected' : ''}>${analyticsMetric(m)}</option>`).join('')}</select></label></div><div class="an-route-layout"><div class="an-route-browser"><label class="an-control"><span>Find a route</span><input id="anRouteSearch" type="search" placeholder="Airport code or city" value="${esc(AN.search)}"></label><div id="anRouteList" class="an-route-list" aria-label="Routes"></div></div><div id="anRouteDetail" class="an-route-detail" aria-live="polite"></div></div></section>
    <details class="an-passport"><summary>${ic('passport')}Your passport <span>${s.countries} country stamps</span>${ic('chev-r', 'sm')}</summary><div class="an-passport-content">${identityPage(stats(year), year)}<div class="stamps-page"><div class="stamps">${[...stats(year).firsts].map(([c, v]) => stamp(c, v)).join('')}</div></div></div></details>
    <p class="an-method">About these numbers: completed personal flights only; cancelled, upcoming and friends’ flights are excluded. Routes combine both directions. Distance is great-circle distance. Flight time uses actual departure-to-arrival times, then scheduled or logged duration; it includes ground time. On-time means arrival less than 15 minutes late, using actual arrivals only. Missing data is excluded from averages and shown as unknown in breakdowns.</p>`;
  return { rows, s, toolbar, hero, rest, empty: '' };
}
/* Year, measure, breakdown, route and flight controls. redraw(year) draws the dashboard again in place. */
function bindAnalytics(el, year, rows, redraw, leave) {
  el.onclick = e => {
    const y = e.target.closest('[data-year]'); if (y) { redraw(y.dataset.year); el.querySelector(`[data-year="${y.dataset.year}"]`)?.focus({ preventScroll: true }); return; }
    const metric = e.target.closest('[data-an-metric]'); if (metric) { AN.metric = metric.dataset.anMetric; redraw(year); el.querySelector(`[data-an-metric="${AN.metric}"]`)?.focus({ preventScroll: true }); return; }
    const route = e.target.closest('[data-an-route]'); if (route) { AN.route = route.dataset.anRoute; drawAnalyticsRoutes(rows); el.querySelector(`[data-an-route="${CSS.escape(AN.route)}"]`)?.focus({ preventScroll: true }); if (innerWidth <= 760) $('#anRouteDetail').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    const flight = e.target.closest('[data-an-flight]'); if (flight) { leave(); openDetail(flight.dataset.anFlight); return; }
    const a = e.target.closest('[data-pp]')?.dataset.pp;
    if (a === 'close') closePassport(); if (a === 'share') sharePassport(year); if (a === 'add') { leave(); addFlightSheet(); }
  };
  el.onchange = e => { if (e.target.id === 'anDimension') { AN.dimension = e.target.value; redraw(year); $('#anDimension')?.focus({ preventScroll: true }); } if (e.target.id === 'anRouteSort') { AN.routeSort = e.target.value; drawAnalyticsRoutes(rows); } };
  el.oninput = e => { if (e.target.id === 'anRouteSearch') { AN.search = e.target.value; drawAnalyticsRoutes(rows); } };
}
/* The Analytics card: the headline up front. On phones the whole dashboard follows when the card is pulled up;
   on desktop the full-screen dashboard opens instead, and the card offers to open it again. */
function renderAnalyticsCard(body, year = PP_YEAR, eager = false) {
  PP_YEAR = year;
  const { rows, s, toolbar, hero, rest, empty } = analyticsParts(year);
  if (desktop()) {
    body.innerHTML = ''; // on desktop Analytics is the large dashboard card; there is no small card for it
    return;
  }
  body.innerHTML = `<div class="an-inline" id="anInline">${s.count ? `<div class="sum an-sum">${hero}</div>${moreHint('Pull up for all your analytics')}<div class="rest"></div>` : `<div class="sum">${toolbar}${empty}</div>`}</div>`;
  const fill = el => { el.innerHTML = `<div class="an-inline-bar">${toolbar}<button class="btn sm" data-pp="share">${ic('share', 'sm')}Share</button></div>${rest()}`; drawAnalyticsRoutes(rows); };
  bindAnalytics($('#anInline'), year, rows, y => { const top = body.scrollTop; renderAnalyticsCard(body, y, true); fitCard(); body.scrollTop = top; }, () => {});
  if (s.count) { if (eager) fill($('#anInline .rest')); else deferRest(fill); }
}
function openPassport(year = PP_YEAR) {
  PP_YEAR = year; const el = $('#passport'), modal = !desktop(); el.hidden = false; document.body.classList.add('pp-open'); $('#app').inert = modal; el.setAttribute('aria-modal', modal);
  const { rows, s, toolbar, hero, rest, empty } = analyticsParts(year);
  el.innerHTML = `<div class="pp-wrap an-wrap"><header class="pp-bar"><h1 tabindex="-1">Analytics</h1><span class="grow"></span>${s.count ? `<button class="btn sm" data-pp="share">${ic('share', 'sm')}Share</button>` : ''}</header>
    ${toolbar}${s.count ? hero + rest() : empty}</div>`;
  if (s.count) drawAnalyticsRoutes(rows);
  bindAnalytics(el, year, rows, y => openPassport(y), closePassport);
  el.onkeydown = e => {
    if (e.key === 'Escape' && !$('.sheet-bg')) showGlobe();
    if (e.key === 'Tab' && modal) { const buttons = [...el.querySelectorAll('button, select, input, summary')].filter(x => x.getClientRects().length); const first = buttons[0], last = buttons.at(-1); if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); } }
  };
  if (!openPassport.focused) { el.scrollTop = 0; el.querySelector('.pp-bar h1').focus(); openPassport.focused = true; }
}
const passportOpen = () => !$('#passport').hidden;
function closePassport({ quiet } = {}) {
  $('#passport').hidden = true; $('#app').inert = false; document.body.classList.remove('pp-open'); openPassport.focused = false;
  if (quiet) return;
  showGlobe(); $('#seg [data-tab="passport"]')?.focus();
}
/* A passport stamp per country: shape, rotation and ink vary by country code, the same way every time. */
function stamp(cc, v) {
  const h = hash(cc), shape = h % 4, rot = ((h >>> 3) % 23) - 11, inks = ['var(--accent)', 'var(--accent-deep)', 'var(--stamp-ink)'], ink = inks[(h >>> 5) % 3];
  const name = regionName(cc).toUpperCase(), code = codeOf(v.ap), date = fmtDate(v.at, v.ap?.tz, { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase();
  const nm = name.length > 18 ? name.slice(0, 17) + '.' : name, id = 'sp' + cc + h;
  const mark = (x, y, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M-23 0 h44 M13 -10 l10 10 l-10 10 M-13 -12 l14 12 l-14 12" fill="none" stroke-width="${4 / s}" stroke-linecap="round" stroke-linejoin="round"/>`;
  let svg;
  if (shape === 0) svg = `<svg viewBox="0 0 160 160"><defs><path id="${id}" d="M80 80 m-58 0 a58 58 0 1 1 116 0"/><path id="${id}b" d="M22 80 a58 58 0 0 0 116 0"/></defs>
    <circle cx="80" cy="80" r="74" fill="none" stroke-width="3.5"/><circle cx="80" cy="80" r="50" fill="none" stroke-width="1.4"/>
    <text class="st-arc" font-size="${nm.length > 12 ? 10.5 : 12.5}"><textPath href="#${id}" startOffset="50%" text-anchor="middle">${esc(nm)}</textPath></text>
    <text class="st-arc" font-size="10"><textPath href="#${id}b" startOffset="50%" text-anchor="middle" dominant-baseline="hanging">ARRIVED · ${esc(code)}</textPath></text>
    <text x="80" y="78" text-anchor="middle" class="st-code" font-size="26">${esc(code)}</text><text x="80" y="98" text-anchor="middle" class="st-date" font-size="9.5">${esc(date)}</text></svg>`;
  else if (shape === 1) svg = `<svg viewBox="0 0 190 120"><rect x="4" y="4" width="182" height="112" rx="10" fill="none" stroke-width="3.5"/><rect x="11" y="11" width="168" height="98" rx="5" fill="none" stroke-width="1.2"/>
    <text x="95" y="32" text-anchor="middle" class="st-arc" font-size="${nm.length > 14 ? 10.5 : 13}">${esc(nm)}</text><path d="M24 41 H166" stroke-width="1.2"/>
    <text x="60" y="78" text-anchor="middle" class="st-code" font-size="30">${esc(code)}</text>${mark(140, 70, .9)}<text x="95" y="99" text-anchor="middle" class="st-date" font-size="10">${esc(date)}</text></svg>`;
  else if (shape === 2) svg = `<svg viewBox="0 0 190 130"><ellipse cx="95" cy="65" rx="90" ry="60" fill="none" stroke-width="3.5"/><ellipse cx="95" cy="65" rx="80" ry="51" fill="none" stroke-width="1.2" stroke-dasharray="2 4"/>
    <text x="95" y="40" text-anchor="middle" class="st-arc" font-size="${nm.length > 14 ? 10 : 12}">${esc(nm)}</text><text x="95" y="76" text-anchor="middle" class="st-code" font-size="28">${esc(code)}</text>
    <text x="95" y="96" text-anchor="middle" class="st-date" font-size="9.5">${esc(date)}</text></svg>`;
  else { const oct = (r, c = 80) => Array.from({ length: 8 }, (_, i) => { const a = (i * 45 + 22.5) * RAD; return `${(c + r * Math.cos(a)).toFixed(1)},${(c + r * Math.sin(a)).toFixed(1)}`; }).join(' ');
    svg = `<svg viewBox="0 0 160 160"><polygon points="${oct(74)}" fill="none" stroke-width="3.5"/><polygon points="${oct(65)}" fill="none" stroke-width="1.2"/>
    <text x="80" y="52" text-anchor="middle" class="st-arc" font-size="${nm.length > 12 ? 9.5 : 11.5}">${esc(nm)}</text>${mark(80, 70, .8)}<text x="80" y="104" text-anchor="middle" class="st-code" font-size="24">${esc(code)}</text>
    <text x="80" y="121" text-anchor="middle" class="st-date" font-size="9">${esc(date)}</text></svg>`; }
  return `<figure class="stamp s${shape}" style="--rot:${rot}deg;--ink:${ink};--dx:${((h >>> 7) % 13) - 6}px;--dy:${((h >>> 11) % 11) - 5}px" aria-label="${esc(`${regionName(cc)}, first arrival ${date} at ${code}`)}">${svg}</figure>`;
}
/* "Share passport": a portrait PNG of the year's stats and routes. */
async function sharePassport(year) {
  const s = stats(year), W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
  try { await Promise.all(['700 40px "Space Mono"', '400 20px "Space Mono"', '700 80px "Bricolage Grotesque"', '600 30px "Figtree"'].map(f => document.fonts.load(f))); } catch {}
  const INK = '#1B1A17', CREAM = '#F6F1E7', CORAL = '#D9472F', DIM = 'rgba(246,241,231,.6)';
  const rr = (x, y, w, h, r) => { g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, r) : g.rect(x, y, w, h); };
  g.fillStyle = CREAM; g.fillRect(0, 0, W, H);
  rr(48, 48, W - 96, H - 96, 40); g.fillStyle = INK; g.fill();
  const notchY = 1010; g.fillStyle = CREAM; [48, W - 48].forEach(x => { g.beginPath(); g.arc(x, notchY, 30, 0, Math.PI * 2); g.fill(); });
  g.strokeStyle = 'rgba(246,241,231,.45)'; g.lineWidth = 3; g.setLineDash([12, 18]); g.beginPath(); g.moveTo(100, notchY); g.lineTo(W - 100, notchY); g.stroke(); g.setLineDash([]);
  const me = session() || {}, name = me.name || 'Traveller';
  g.fillStyle = CORAL; g.font = '700 30px "Space Mono", monospace'; g.textBaseline = 'alphabetic';
  g.fillText(`FLIGHTVIEW ANALYTICS · ${year || 'ALL TIME'}`.split('').join(String.fromCharCode(8202)), 112, 140);
  g.fillStyle = CREAM; g.font = '700 84px "Bricolage Grotesque", sans-serif'; g.fillText(name.length > 18 ? name.split(' ')[0] : name, 108, 236);
  // Routes, equirectangular, fitted to the flights.
  const box = { x: 112, y: 290, w: W - 224, h: 420 }, all = s.fl.flatMap(f => arc(f.from, f.to));
  let [minLa, maxLa, minLo, maxLo] = [Math.min(...all.map(p => p[0])), Math.max(...all.map(p => p[0])), Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[1]))];
  const padLo = Math.max(8, (maxLo - minLo) * .08), padLa = Math.max(6, (maxLa - minLa) * .1); minLo -= padLo; maxLo += padLo; minLa -= padLa; maxLa += padLa;
  const sc = Math.min(box.w / (maxLo - minLo), box.h / (maxLa - minLa)), ox = box.x + (box.w - (maxLo - minLo) * sc) / 2, oy = box.y + (box.h - (maxLa - minLa) * sc) / 2;
  const P = p => [ox + (p[1] - minLo) * sc, oy + (maxLa - p[0]) * sc];
  g.fillStyle = 'rgba(246,241,231,.13)';
  for (let la = Math.ceil(minLa / 10) * 10; la <= maxLa; la += 10) for (let lo = Math.ceil(minLo / 10) * 10; lo <= maxLo; lo += 10) { const [x, y] = P([la, lo]); g.beginPath(); g.arc(x, y, 2.2, 0, Math.PI * 2); g.fill(); }
  g.strokeStyle = CORAL; g.lineWidth = 3.2; g.lineCap = 'round'; g.globalAlpha = .9;
  for (const f of s.fl) { const p = arc(f.from, f.to).map(P); g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }
  g.globalAlpha = 1; g.fillStyle = INK; g.strokeStyle = CREAM; g.lineWidth = 3;
  for (const [, a] of s.apInfo) { const [x, y] = P([a.lat, a.lon]); g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.fill(); g.stroke(); }
  // Numbers.
  const num = (v, label, x, y, size = 92) => { g.fillStyle = CREAM; g.font = `700 ${size}px "Space Mono", monospace`; g.fillText(v, x, y); g.fillStyle = DIM; g.font = '600 28px "Figtree", sans-serif'; g.fillText(label, x, y + 44); };
  num(fmtNum(s.fl.length), s.fl.length === 1 ? 'flight' : 'flights', 112, 830); num(fmtNum(kmOrMi(s.km)), PREF.units === 'mi' ? 'miles' : 'kilometres', 470, 830);
  num(String(s.countries.length), 'countries', 112, 940, 56); num(String(s.airports.length), 'airports', 360, 940, 56); num(`${Math.round(s.mins / 60)}h`, 'flight hours', 610, 940, 56);
  g.fillStyle = DIM; g.font = '400 25px "Space Mono", monospace';
  const [l1, l2] = mrz(name, s, ''); g.fillText(l1.slice(0, 40), 112, 1110); g.fillText(l2.slice(0, 40), 112, 1150);
  g.strokeStyle = CORAL; g.lineWidth = 9; g.lineJoin = g.lineCap = 'round'; g.save(); g.translate(W - 250, 1210); g.scale(2.2, 2.2); g.beginPath();
  g.moveTo(0, 12); g.lineTo(44, 12); g.moveTo(36, 2); g.lineTo(46, 12); g.lineTo(36, 22); g.moveTo(10, 0); g.lineTo(24, 12); g.lineTo(10, 24); g.lineWidth = 4; g.stroke(); g.restore();
  g.fillStyle = CREAM; g.font = '700 26px "Space Mono", monospace'; g.fillText('FLIGHTVIEW', 112, 1222);
  const blob = await new Promise(r => c.toBlob(r, 'image/png')), fname = `flightview-analytics-${year || 'all-time'}.png`;
  if (!NATIVE && navigator.canShare?.({ files: [new File([blob], fname, { type: 'image/png' })] })) { try { await navigator.share({ files: [new File([blob], fname, { type: 'image/png' })], title: 'My FlightView analytics' }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
  saveFile(fname, 'image/png', blob); if (!NATIVE) toast('Analytics card downloaded');
}

/* ================= bookings: pasted confirmations, Wallet boarding passes, the email inbox ================= */
let INBOX = LSJ.get('fv:c:inbox', { address: 'flights@foodscape.blog', items: [] });
const CABIN_NAMES = { economy: 'Economy', premium: 'Premium economy', business: 'Business', first: 'First' };
function pasteStep(api, prev = '') {
  api.title('Paste a confirmation'); api.right('');
  api.set(`<form class="paste" id="pasteForm">
      <p class="sheet-text">Copy the whole email from the airline or travel agency, or an itinerary, and paste it here. The text of a boarding-pass barcode works too. FlightView reads the flights, dates and seats; the text itself isn't kept.</p>
      <label class="sr" for="pasteText">Confirmation text</label>
      <textarea class="field paste-box" id="pasteText" name="text" required autofocus spellcheck="false" placeholder="Flight 1 of 2  UA 857&#10;Mon, Dec 14, 2026&#10;San Francisco (SFO) → Shanghai (PVG)&#10;Departs 11:05 AM   Arrives 4:10 PM&#10;Confirmation K7Q2ZP · Seat 34K">${esc(prev)}</textarea>
      <button class="btn black wide" type="submit">${ic('search')}Find flights</button>
      <p class="form-msg" role="alert"></p>
    </form>`);
  const form = api.el.querySelector('#pasteForm');
  form.onsubmit = async e => {
    e.preventDefault();
    const text = form.text.value.trim(), btn = form.querySelector('[type=submit]'), msg = form.querySelector('.form-msg');
    if (!text) return;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Reading…'; msg.textContent = '';
    try {
      const r = await apiFetch('/api/parse', { method: 'POST', body: JSON.stringify({ text: text.slice(0, 200000) }) });
      if (!r.drafts?.length) throw new Error("No flights found in that text. Paste the part with the flight numbers and dates, or add the flight by its number.");
      draftsStep(api, r, { back: () => pasteStep(api, text) });
    } catch (err) { msg.textContent = err.message; btn.disabled = false; btn.innerHTML = `${ic('search')}Find flights`; }
  };
}
/* A checklist of flights read from a booking, like the TripBook import. */
function draftsStep(api, r, { title = 'Flights in this booking', back } = {}) {
  api.title(title);
  const have = new Set(FLIGHTS.map(f => `${f.number}|${f.date}`));
  const list = r.drafts.map(d => ({ ...d, _have: have.has(`${d.number}|${d.date}`), _noRoute: !d.from || !d.to }));
  const ok = list.filter(d => !d._have && !d._noRoute).length;
  const facts = d => [d.sched_dep && d.from ? `Departs ${fmtTime(T(d.sched_dep), d.from.tz)}` : 'Time to confirm', d.seat && `Seat ${d.seat}`, CABIN_NAMES[d.cabin]].filter(Boolean).join(' · ');
  api.set(`<div class="booking-head">
      <div class="import-sum"><b class="mono">${list.length}</b><span>${list.length === 1 ? 'flight' : 'flights'} found</span></div>
      ${r.pnr || r.passenger ? `<div class="booking-meta">${r.pnr ? `<span><small>Confirmation</small><b class="mono">${esc(r.pnr)}</b></span>` : ''}${r.passenger ? `<span><small>Passenger</small><b>${esc(r.passenger)}</b></span>` : ''}</div>` : ''}
    </div>
    <form class="checklist">${list.map((d, i) => `<label class="check-row"><input type="checkbox" name="i" value="${i}" ${d._have || d._noRoute ? 'disabled' : 'checked'}><span class="stub-route sm"><b>${esc(d.from ? codeOf(d.from) : '···')}</b><i></i><b>${esc(d.to ? codeOf(d.to) : '···')}</b></span>
      <span class="cr-meta"><b class="mono">${esc(prettyNo(d.number) || 'Flight')}</b> · ${esc(fmtDate(Date.parse(d.date + 'T12:00:00Z'), 'UTC', { day: 'numeric', month: 'short', year: 'numeric' }))}<small>${esc(d._have ? 'Already in FlightView' : d._noRoute ? 'Route not found. Add it by hand with the + button.' : facts(d))}</small></span></label>`).join('')}</form>
    ${list.some(d => !d.sched_dep && !d._have && !d._noRoute) ? '<p class="quiet">Flights without a departure time can be given one after importing (Edit).</p>' : ''}
    <button class="btn black wide" data-go ${ok ? '' : 'disabled'}>${ok ? `Add ${ok === list.length ? '' : 'selected '}${ok === 1 ? 'flight' : 'flights'}` : 'Nothing new to add'}</button>
    ${back ? '<button class="btn wide ghost-wide" data-back>Back</button>' : ''}`);
  api.el.querySelector('[data-back]')?.addEventListener('click', back);
  api.el.querySelector('[data-go]').onclick = e => {
    const pick = [...api.el.querySelectorAll('input[name=i]:checked')].map(x => list[+x.value]).map(({ _have, _noRoute, route_source, ...d }) => ({ ...d, source: 'import' }));
    if (!pick.length) return toast('Choose at least one flight');
    runImport(api, pick, e.currentTarget);
  };
}

/* Apple Wallet boarding passes: a .pkpass is a zip with pass.json inside. Read it here (no library: the zip's central
   directory, then DecompressionStream for deflated entries) and let the server read the flight from it. */
async function zipEntry(buf, name) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let end = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("That file isn't a Wallet pass");
  let p = dv.getUint32(end + 16, true);
  for (let k = dv.getUint16(end + 10, true); k > 0 && dv.getUint32(p, true) === 0x02014b50; k--) {
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    if (new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl)) === name) {
      const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), data = u8.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8 && typeof DecompressionStream !== 'undefined') return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      throw new Error("This pass can't be opened here");
    }
    p += 46 + nl + xl + cl;
  }
  return null;
}
function readPassJson(bytes) {
  const enc = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const text = new TextDecoder(enc).decode(bytes).replace(/^﻿/, '');
  try { return JSON.parse(text); } catch { return JSON.parse(text.replace(/,\s*([}\]])/g, '$1')); } // some issuers leave trailing commas
}
function pickPass(api) {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.pkpass,application/vnd.apple.pkpass'; input.hidden = true;
  document.body.appendChild(input);
  input.onchange = async () => {
    const file = input.files[0]; input.remove(); if (!file) return;
    api.title('Boarding pass'); api.right('');
    api.set('<div class="loading"><span></span>Reading the boarding pass…</div>');
    try {
      if (file.size > 10e6) throw new Error('That file is too large for a boarding pass');
      const bytes = await zipEntry(await file.arrayBuffer(), 'pass.json');
      if (!bytes) throw new Error("That file isn't a Wallet boarding pass");
      const pass = readPassJson(bytes);
      if (!pass.boardingPass) throw new Error("That Wallet pass isn't a boarding pass");
      const r = await apiFetch('/api/parse', { method: 'POST', body: JSON.stringify({ pass }) });
      if (!r.drafts?.length) throw new Error("No flight found on that pass. Add the flight by its number instead.");
      draftsStep(api, r, { title: 'Boarding pass', back: () => findStep(api) });
    } catch (err) {
      api.set(`<p class="sheet-text">${esc(err.message)}</p><button class="btn wide" data-again>Choose another file</button>`);
      api.el.querySelector('[data-again]').onclick = () => pickPass(api);
    }
  };
  input.click();
}

/* The inbox: forward confirmations to flights@foodscape.blog from the address you sign in with. */
function inboxLine(it) {
  const from = it.sender || 'an airline';
  if (it.added) return `Imported ${it.added} ${it.added === 1 ? 'flight' : 'flights'} from an email from ${from}`;
  return it.skipped ? `No new flights in an email from ${from}; ${it.skipped === 1 ? 'it was' : 'they were'} already here` : `No flights found in an email from ${from}`;
}
function inboxHTML(n) {
  const me = session() || {}, items = (INBOX.items || []).slice(0, n);
  return `<div class="inbox-card"><div class="ib-main">${ic('mail')}<span><small>Forward booking emails to</small><b class="mono">${esc(INBOX.address)}</b></span></div>
      <button type="button" class="ib-tab" data-copy="${esc(INBOX.address)}" aria-label="Copy ${esc(INBOX.address)}">${ic('copy')}<small>Copy</small></button></div>
    <p class="inbox-note">Only mail sent from ${me.email ? `<b>${esc(me.email)}</b>, ` : ''}the address you sign in with, is read. Flights you already have are skipped.</p>
    ${items.length ? `<ul class="inbox-log" aria-label="Recent email imports">${items.map(it => `<li><span>${esc(inboxLine(it))}${it.flights?.length ? `<small class="mono">${esc(it.flights.map(f => `${f.from}→${f.to}`).join('  '))}</small>` : ''}</span><time>${esc(fmtDate(it.created, undefined, { day: 'numeric', month: 'short' }))}</time></li>`).join('')}</ul>` : ''}`;
}
async function refreshInbox(slot, n) {
  try { INBOX = await apiFetch('/api/inbox'); LSJ.set('fv:c:inbox', INBOX); if (slot?.isConnected) { slot.innerHTML = inboxHTML(n); bindCopy(slot); } } catch {}
}
function bindCopy(root) {
  root.querySelectorAll('[data-copy]').forEach(b => b.onclick = async e => {
    e.preventDefault(); e.stopPropagation();
    try { await navigator.clipboard.writeText(b.dataset.copy); toast('Copied'); } catch { askSheet('Copy this', { value: b.dataset.copy, readonly: true }); }
  });
}
/* Tell the person when an email added flights since they last looked. */
async function inboxNews() {
  try {
    INBOX = await apiFetch('/api/inbox'); LSJ.set('fv:c:inbox', INBOX);
    const seen = +LS.get('fv:inbox-seen') || 0, fresh = (INBOX.items || []).filter(it => it.created > seen && it.added);
    LS.set('fv:inbox-seen', String(Math.max(seen, ...(INBOX.items || []).map(it => it.created))));
    if (seen && fresh.length) { toast(fresh.length === 1 ? inboxLine(fresh[0]) : `Imported flights from ${fresh.length} emails`); await loadFlights(false); }
  } catch {}
}

/* ================= friends' flights ================= */
let FRIENDS = LSJ.get('fv:c:friends', []), FFLIGHTS = [], FRIEND_STATE = LSJ.get('fv:c:friend-state', { following: [], sharing: [], requests: [], invite: null });
const friendFlight = id => FFLIGHTS.find(f => f.id === id);
const flightById = id => FLIGHTS.find(f => f.id === id) || friendFlight(id);
const fname = u => firstName(u) || 'Your friend';
const possessive = n => `${n}'${/s$/i.test(n) ? '' : 's'}`;
function setFriends(list) {
  FRIENDS = list; LSJ.set('fv:c:friends', list);
  FFLIGHTS = list.flatMap(fr => fr.flights.map(f => FlightLive.saneTimes({ ...f, _friend: fr.user, _rel: fr.id, _alerts: fr.alerts }))).sort((a, b) => depT(a) - depT(b));
}
setFriends(FRIENDS);
async function loadFriends() {
  try {
    const [fl, st] = await Promise.all([apiFetch('/api/friends/flights'), apiFetch('/api/friends')]);
    setFriends(fl.friends || []); FRIEND_STATE = st; LSJ.set('fv:c:friend-state', st);
  } catch { return; }
  if (DETAIL && !flightById(DETAIL)) closeDetail(); else render();
}
let FRIENDS_AT = 0;
function startSocial() {
  $('#panelBody').addEventListener('change', onSocialChange);
  FRIENDS_AT = now(); loadFriends(); inboxNews();
  const q = new URLSearchParams(location.search), join = q.get('join') || (/\/join\/([a-f0-9]{8,32})\/?$/.exec(location.pathname) || [])[1];
  if (join && /^[a-f0-9]{8,32}$/.test(join)) {
    q.delete('join'); history.replaceState(null, '', BASE + (q.toString() ? '?' + q : ''));
    joinSheet(join);
  }
}
/* Friends' flights refresh every five minutes; the ones in the air also get live positions. */
function tickFriends() {
  if (now() - FRIENDS_AT > 5 * 60000) { FRIENDS_AT = now(); loadFriends(); }
  let air = false;
  for (const f of FFLIGHTS) {
    if (phase(f) !== 'air') continue;
    air = true;
    if (now() - (LAST_LIVE[f.id] || 0) >= 59000) { LAST_LIVE[f.id] = now(); apiFetch(`/api/friends/live/${f.id}`).then(r => { if (r.position) { LIVE[f.id] = r.position; drawMap(); } }).catch(() => {}); }
  }
  return air;
}
/* On the map: friends' routes in a second ink, dashed, with the friend's initials on the route (or on the plane). */
function drawFriends(sel) {
  const ink = cssVar('--friend-map') || cssVar('--friend'), all = !sel && TAB === 'up';
  for (const f of FFLIGHTS) {
    if (!okPt(f.from) || !okPt(f.to) || cancelled(f) || !isUpcoming(f)) continue;
    const mine = sel && sel.id === f.id; if (!all && !mine) continue;
    const pts = arc(f.from, f.to), ph = phase(f), who = initials(f._friend.name || f._friend.email);
    line(pts, { color: ink, weight: mine ? 3.4 : 2.4, opacity: mine ? 1 : .9, dashArray: '7 7' });
    hitLine(pts, f.id);
    if (mine) for (const ap of [f.from, f.to]) { dot(ap, { radius: 5, color: ink, weight: 2, fillColor: cssVar('--map-dot') || cssVar('--ground') }); apLabel(ap); }
    const pos = ph === 'air' ? planeAt(f) : (() => { const p = pts[Math.round(pts.length / 2)]; return { lat: p[0], lon: p[1] }; })();
    const hdg = ph === 'air' ? (pos.hdg ?? bearing(pts[0], pts[pts.length - 1])) : 0;
    pin(pos.lat, pos.lon, `<div class="fmark${ph === 'air' ? ' air' : ''}${mine ? ' on' : ''}" style="--hdg:${hdg.toFixed(0)}deg"><b>${esc(who)}</b>${ph === 'air' ? `<i>${ic('jet')}</i>` : ''}</div>`,
      { size: 32, z: 2, title: `${fname(f._friend)}: ${prettyNo(f.number) || 'Flight'} ${codeOf(f.from)} to ${codeOf(f.to)}`, onClick: () => openDetail(f.id) });
  }
}
function friendStub(f) {
  const { d, a, plus } = routeBits(f), tz = f.from?.tz, s = status(f), who = f._friend;
  const note = s.k === 'late' || s.k === 'bad' || s.k === 'air' ? s.t : '';
  const label = `${fname(who)}: ${prettyNo(f.number) || 'Flight'}, ${cityOf(f.from)} to ${cityOf(f.to)}, ${fmtDate(d, tz, { weekday: 'long', day: 'numeric', month: 'long' })}${note ? ', ' + note : ''}`;
  return `<button class="stub friend" data-open="${esc(f.id)}" aria-label="${esc(label)}">
    <div class="stub-main">
      <div class="stub-route"><b>${esc(codeOf(f.from))}</b><i aria-hidden="true"></i><b>${esc(codeOf(f.to))}</b><span class="who" aria-hidden="true"><span class="fav">${esc(initials(who.name || who.email))}</span>${esc(fname(who))}</span></div>
      <div class="stub-meta"><span class="mono">${esc(prettyNo(f.number) || '—')}</span>${note ? `<span class="pill ${s.k} sm"><i aria-hidden="true"></i>${esc(note)}</span>` : `<span>${fmtTime(d, tz)} – ${fmtTime(a, f.to?.tz)}${plusDays(plus)}</span>`}</div>
      <div class="stub-cities">${esc(cityOf(f.from))} to ${esc(cityOf(f.to))}${flightLen(f) ? ` · ${esc(dur(flightLen(f), true))}` : ''}</div>
    </div>
    <div class="stub-tab" aria-hidden="true"><small>${esc(fmtDate(d, tz, { month: 'short' }).toUpperCase())}</small><b>${esc(fmtDate(d, tz, { day: '2-digit' }))}</b><small>${esc(fmtDate(d, tz, { weekday: 'short' }).toUpperCase())}</small></div>
  </button>`;
}
function friendsSection(t = now()) {
  const st = FRIEND_STATE, fl = FFLIGHTS.filter(f => isUpcoming(f, t)), n = st.following.length;
  if (!n && !st.sharing.length) return `<div class="friends-cta"><button class="row-link" data-act="friends">${ic('people')}<span><b>Follow friends' flights</b><small>Share yours with people you choose, and see theirs here</small></span>${ic('chev-r', 'sm')}</button></div>`;
  const head = `<h3 class="group friends-head"><span>Friends</span><button class="btn sm" data-act="friends">${ic('people', 'sm')}${n ? 'Manage' : 'Add'}</button></h3>`;
  if (!fl.length) {
    const names = st.following.map(x => fname(x.user)).slice(0, 3);
    return head + `<p class="friends-none">${n ? `No upcoming flights from ${esc(names.join(', ').replace(/, ([^,]*)$/, ' or $1'))}${n > 3 ? ' and others' : ''}.` : 'Nobody shares their flights with you yet. Send them your invite link from Friends.'}</p>`;
  }
  return head + `<div class="stubs">${fl.map(friendStub).join('')}</div>`;
}
function requestsHTML() {
  return FRIEND_STATE.requests.map(r => `<div class="req-card" role="group" aria-label="${esc(`${fname(r.from)} wants to share their flights with you`)}">
      <span class="av">${esc(initials(r.from.name || r.from.email))}</span>
      <div class="req-text"><b>${esc(fname(r.from))} wants to share their flights</b><small>${esc(r.from.email)}</small></div>
      <div class="req-acts"><button class="btn sm black" data-act="req-accept" data-id="${esc(r.id)}">See their flights</button><button class="btn sm" data-act="req-decline" data-id="${esc(r.id)}">Not now</button></div>
    </div>`).join('');
}
function friendFoot(f) {
  const name = fname(f._friend);
  return `<div class="set-group friend-alerts"><label class="set-row"><span>${ic('bell')}<span>Alerts about ${esc(possessive(name))} flights<small>Delays, gate changes, take-off and landing</small></span></span><input type="checkbox" class="switch" data-falerts="${esc(f._rel)}" ${f._alerts ? 'checked' : ''}></label></div>
    <p class="quiet">${esc(name)} shares their flights with you. Their seat, confirmation and notes stay private. <button class="link" data-act="friends">Friends</button></p>`;
}
async function setAlerts(rel, on) {
  try {
    await apiFetch(`/api/friends/${rel}`, { method: 'PATCH', body: JSON.stringify({ alerts: on }) });
    FRIENDS.forEach(fr => { if (fr.id === rel) fr.alerts = on; }); setFriends(FRIENDS);
    FRIEND_STATE.following.forEach(x => { if (x.id === rel) x.alerts = on; });
    toast(on ? 'Alerts on' : 'Alerts off');
  } catch (e) { toast(e.message); }
}
function onSocialChange(e) { const t = e.target.closest('[data-falerts]'); if (t) setAlerts(t.dataset.falerts, t.checked); }
const SOCIAL_ACTS = {
  friends: () => friendsSheet(),
  'req-accept': a => { const r = FRIEND_STATE.requests.find(x => x.id === a.dataset.id); if (r) acceptSheet(r); },
  'req-decline': async a => { try { await apiFetch(`/api/friends/${a.dataset.id}`, { method: 'DELETE' }); FRIEND_STATE.requests = FRIEND_STATE.requests.filter(x => x.id !== a.dataset.id); render(); } catch (e) { toast(e.message); } }
};
const friendsSummary = () => {
  const st = FRIEND_STATE, a = st.following.length, b = st.sharing.filter(x => x.status === 'active').length;
  return a || b ? `You follow ${a} · ${b} ${b === 1 ? 'follows' : 'follow'} you` : 'Share your flights, follow theirs';
};

/* Accepting: an invitation card (an ink pass with the friend's name), "share mine too", then follow. */
function followStep(api, name, accept) {
  api.title('Friends'); api.right('');
  api.set(`<div class="invite-pass" aria-hidden="true"><div class="ip-main"><small>Invitation</small><b>${esc(name)}</b><span>shares their flights with you</span></div><div class="ip-stub">${ic('people')}</div></div>
    <p class="sheet-text">${esc(name)}'s upcoming flights will show on your map and under Upcoming, with live status. Seats, confirmation codes and notes stay private.</p>
    <label class="check-row"><input type="checkbox" name="back" checked><span class="cr-meta"><b>Share my flights with ${esc(name)} too</b><small>You can stop at any time in Friends</small></span></label>
    <button class="btn black wide" data-go>Follow ${esc(possessive(name))} flights</button>`);
  api.el.querySelector('[data-go]').onclick = async e => {
    const btn = e.currentTarget; btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>Following…';
    try { await accept(api.el.querySelector('[name=back]').checked); api.close(); toast(`You'll see ${possessive(name)} flights now`); await loadFriends(); fitView(); }
    catch (err) { toast(err.message); btn.disabled = false; btn.textContent = `Follow ${possessive(name)} flights`; }
  };
}
function acceptSheet(r) {
  const api = openSheet({ title: 'Friends', left: 'Not now', body: '' });
  followStep(api, fname(r.from), shareBack => apiFetch(`/api/friends/${r.id}/accept`, { method: 'POST', body: JSON.stringify({ shareBack }) }));
}
async function joinSheet(code) {
  const api = openSheet({ title: 'Friends', left: 'Not now', body: '<div class="loading"><span></span>Opening the invitation…</div>' });
  try {
    const r = await apiFetch(`/api/friends/invite/${code}`), name = firstName(r.by) || 'Your friend';
    if (r.self) return api.set('<p class="sheet-text">This is your own invite link. Send it to the people you want to share your flights with: when they open it, they can follow them.</p>');
    if (r.following) return api.set(`<p class="sheet-text">You already follow ${esc(possessive(name))} flights. They show under Upcoming and on the map.</p>`);
    followStep(api, name, shareBack => apiFetch(`/api/friends/invite/${code}/accept`, { method: 'POST', body: JSON.stringify({ shareBack }) }));
  } catch (e) { api.set(`<p class="sheet-text">${esc(e.status === 404 ? 'This invite link has been turned off or has expired. Ask for a new one.' : e.message)}</p>`); }
}

/* The Friends sheet: requests, the invite link, share by email, who you follow, who follows you, tripmates. */
function friendsSheet() {
  let SUG = null;
  const api = openSheet({ title: 'Friends', left: 'Done', body: '<div class="loading"><span></span>Loading…</div>' });
  const person = (u, sub, right) => `<div class="person"><span class="av">${esc(initials(u.name || u.email))}</span><span class="pn"><b>${esc(u.name || u.email)}</b><small>${esc(sub)}</small></span>${right}</div>`;
  const x = (attr, label) => `<button class="round sm person-x" ${attr} aria-label="${esc(label)}">${ic('x', 'sm')}</button>`;
  const draw = () => {
    const st = FRIEND_STATE, inv = st.invite;
    api.set(`<p class="sheet-text">Share your upcoming flights with people you choose, and follow theirs. Friends see where and when you fly, never your seat, confirmation or notes.</p>
      ${st.requests.map(r => `<div class="req-card">${`<span class="av">${esc(initials(r.from.name || r.from.email))}</span>`}<div class="req-text"><b>${esc(fname(r.from))} wants to share their flights</b><small>${esc(r.from.email)}</small></div>
        <div class="req-acts"><button class="btn sm black" data-accept="${esc(r.id)}">See their flights</button><button class="btn sm" data-decline="${esc(r.id)}">Not now</button></div></div>`).join('')}
      ${inv ? `<div class="inbox-card invite-card"><div class="ib-main">${ic('link')}<span><small>Your invite link</small><b class="mono">${esc(inv.url.replace(/^https?:\/\//, ''))}</b></span></div><button type="button" class="ib-tab" data-share-invite aria-label="Share your invite link">${ic('share')}<small>Share</small></button></div>
          <p class="inbox-note">Anyone who opens it can follow your flights until ${esc(fmtDate(inv.expires, undefined, { day: 'numeric', month: 'long' }))}. <button class="link" data-invite-off>Turn it off</button></p>`
        : `<button class="btn black wide" data-invite>${ic('link')}Invite with a link</button>`}
      <form class="share-email" id="shareEmail"><label class="form-row"><span>Or share with someone's TripBook email</span><span class="share-row"><input class="field" type="email" name="email" required placeholder="name@example.com" autocomplete="email" autocapitalize="off" spellcheck="false"><button class="btn black" type="submit">Share</button></span></label><p class="form-msg" role="alert"></p></form>
      <div class="set-sec"><span>You follow</span></div>
      ${st.following.length ? `<div class="people">${st.following.map(f => person(f.user, f.user.email, `<label class="mini-switch"><input type="checkbox" class="switch" data-alerts="${esc(f.id)}" ${f.alerts ? 'checked' : ''} aria-label="Alerts about ${esc(possessive(fname(f.user)))} flights"><small>Alerts</small></label>${x(`data-unfollow="${esc(f.id)}"`, `Stop following ${fname(f.user)}`)}`)).join('')}</div>`
        : '<p class="people-empty">Nobody yet. When someone shares their flights with you, they appear here.</p>'}
      <div class="set-sec"><span>Sees your flights</span></div>
      ${st.sharing.length ? `<div class="people">${st.sharing.map(f => person(f.user.name ? f.user : { email: f.user.email }, f.status === 'active' ? (f.user.name ? f.user.email : 'Following') : 'Invited · waiting for them to accept', x(`data-unshare="${esc(f.id)}"`, `Stop sharing with ${f.user.name || f.user.email}`))).join('')}</div>`
        : '<p class="people-empty">Nobody yet. Send your invite link, or share with an email above.</p>'}
      <div class="sug-slot">${SUG === null ? '' : sugHTML()}</div>
      <p class="quiet center"><button class="link" data-paste-invite>Have an invite link? Open it here</button></p>`);
    bind();
  };
  const sugHTML = () => SUG.length ? `<div class="set-sec"><span>From your trips</span></div><div class="people">${SUG.map(s => person(s, s.trips.length ? `Tripmate on ${s.trips.join(', ')}` : s.email, `<button class="btn sm" data-suggest="${esc(s.email)}">Share</button>`)).join('')}</div>` : '';
  const shareWith = async (email, btn) => {
    const msg = api.el.querySelector('#shareEmail .form-msg'); msg.textContent = ''; if (btn) btn.disabled = true;
    try {
      await apiFetch('/api/friends', { method: 'POST', body: JSON.stringify({ email }) });
      toast(`Shared. ${email} sees a request when they open FlightView with that address`);
      await reload();
    } catch (e) { msg.textContent = e.message; if (btn) btn.disabled = false; }
  };
  const reload = async () => { try { FRIEND_STATE = await apiFetch('/api/friends'); LSJ.set('fv:c:friend-state', FRIEND_STATE); } catch (e) { toast(e.message); } if (SUG) SUG = SUG.filter(s => !FRIEND_STATE.sharing.some(f => f.user.email === s.email)); draw(); render(); };
  const bind = () => {
    const el = api.el;
    el.querySelector('#shareEmail').onsubmit = e => { e.preventDefault(); shareWith(e.target.email.value.trim(), e.target.querySelector('[type=submit]')); };
    const on = (sel, fn) => { const b = el.querySelector(sel); if (b) b.onclick = fn; };
    on('[data-invite]', async e => { e.currentTarget.disabled = true; try { FRIEND_STATE.invite = await apiFetch('/api/friends/invite', { method: 'POST' }); draw(); shareInvite(); } catch (err) { toast(err.message); } });
    on('[data-share-invite]', shareInvite);
    on('[data-invite-off]', async () => { try { await apiFetch('/api/friends/invite', { method: 'DELETE' }); FRIEND_STATE.invite = null; draw(); toast('The link no longer works'); } catch (err) { toast(err.message); } });
    el.querySelector('[data-paste-invite]').onclick = async () => { const v = await askSheet('Follow a friend', { text: 'Paste the invite link they sent you.', placeholder: 'https://…/?join=…', inputmode: 'url', ok: 'Open' }); const code = (/(?:join[=/])([a-f0-9]{8,32})/.exec(v || '') || [])[1]; if (code) { api.close(); joinSheet(code); } else if (v) toast("That isn't a FlightView invite link"); };
    el.querySelectorAll('[data-accept]').forEach(b => b.onclick = () => { const r = FRIEND_STATE.requests.find(x => x.id === b.dataset.accept); api.close(); if (r) acceptSheet(r); });
    el.querySelectorAll('[data-decline]').forEach(b => b.onclick = async () => { try { await apiFetch(`/api/friends/${b.dataset.decline}`, { method: 'DELETE' }); await reload(); } catch (err) { toast(err.message); } });
    el.querySelectorAll('[data-alerts]').forEach(b => b.onchange = () => setAlerts(b.dataset.alerts, b.checked));
    el.querySelectorAll('[data-unfollow]').forEach(b => b.onclick = async () => {
      const f = FRIEND_STATE.following.find(x => x.id === b.dataset.unfollow);
      if (!(await confirmSheet(`Stop following ${fname(f?.user)}?`, `${possessive(fname(f?.user))} flights leave your map. They can share with you again later.`, 'Stop following'))) return;
      try { await apiFetch(`/api/friends/${b.dataset.unfollow}`, { method: 'DELETE' }); await reload(); loadFriends(); } catch (err) { toast(err.message); }
    });
    el.querySelectorAll('[data-unshare]').forEach(b => b.onclick = async () => {
      const f = FRIEND_STATE.sharing.find(x => x.id === b.dataset.unshare), who = f?.user.name || f?.user.email || 'them';
      if (!(await confirmSheet(`Stop sharing with ${who}?`, `${who} won't see your flights any more.`, 'Stop sharing'))) return;
      try { await apiFetch(`/api/friends/${b.dataset.unshare}`, { method: 'DELETE' }); await reload(); } catch (err) { toast(err.message); }
    });
    el.querySelectorAll('[data-suggest]').forEach(b => b.onclick = () => shareWith(b.dataset.suggest, b));
  };
  const shareInvite = () => { const inv = FRIEND_STATE.invite; if (inv) shareLink('Follow my flights', `Follow my flights on FlightView`, inv.url); };
  draw(); reload();
  apiFetch('/api/friends/suggestions').then(r => { SUG = (r.suggestions || []).filter(s => !FRIEND_STATE.sharing.some(f => f.user.email === s.email)); const slot = api.el.querySelector('.sug-slot'); if (slot) { slot.innerHTML = sugHTML(); bind(); } }).catch(() => {});
}

/* ================= settings ================= */
function settingsSheet() {
  const me = session() || {};
  const seg = (name, opts, cur) => `<div class="seg-mini" role="radiogroup" aria-label="${name}">${opts.map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}" ${cur === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
  const row = (attr, icon, label, sub = '', cls = '') => `<button class="menu-item ${cls}" ${attr}>${ic(icon)}<span>${label}${sub ? `<small>${sub}</small>` : ''}</span></button>`;
  const lockOn = !!window.fvNative?.lock;
  openSheet({ title: 'Settings', left: 'Done',
    body: `<div class="acct"><span class="av lg">${esc(initials(me.name || me.email))}</span><div><b>${esc(me.name || 'Signed in')}</b><small>${esc(me.email || '')}</small><small class="faint">TripBook account</small></div></div>
      <div class="menu-list">${row('data-x="agents"', 'connect', 'Connect your AI assistant', 'Use your flights and trips from Claude or ChatGPT')}</div>
      <div class="set-group"><div class="set-row"><span>Appearance</span>${seg('theme', [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], PREF.theme)}</div>
        <div class="set-row"><span>Distance</span>${seg('units', [['km', 'km'], ['mi', 'mi']], PREF.units)}</div>
        <div class="set-row"><span>Clock</span>${seg('clock', [['24', '24 h'], ['12', '12 h']], PREF.clock)}</div>
        <div class="set-row"><span>Map</span>${seg('mapsrc', [['apple', 'Apple Maps'], ['globe', 'Globe']], mapPref())}</div>
        <p class="set-note" id="mapNote"${mapPref() === 'apple' && MK_STATE === 'failed' ? '' : ' hidden'}>Showing the globe: Apple Maps is ${MK_WHY === 'not set up' ? 'not set up on the server yet' : MK_WHY === 'key rejected' ? 'set up, but Apple rejected its key' : 'unavailable right now'}.</p>
        ${NATIVE ? `<label class="set-row"><span>Lock with Face ID</span><input type="checkbox" class="switch" name="lock" ${lockOn ? 'checked' : ''}></label>` : ''}</div>
      ${alertsGroup()}
      <div class="menu-list">${row('data-x="friends"', 'people', 'Friends', friendsSummary())}
        ${TB_ACCOUNT?.admin ? row('data-x="members"', 'people', 'Members', TB_WAITING ? `${TB_WAITING} waiting for approval` : 'Who can use FlightView and TripBook') : ''}</div>
      <div class="set-sec"><span>Import by email</span></div><div class="inbox-slot">${inboxHTML(3)}</div>
      <div class="menu-list">${row('data-x="csv"', 'download', 'Export all flights', 'A CSV file, in the same columns as a Flighty export')}
        ${row('data-x="tb"', 'external', 'Open TripBook', 'Plan trips with the same account')}
        ${row('data-x="out"', 'signout', 'Sign out', HOSTED ? 'Signs you out of TripBook on this site too' : '')}
        ${row('data-x="del"', 'trash', 'Delete FlightView data', 'Removes all your flights. Your TripBook account stays.', 'danger')}
        ${row('data-x="delacct"', 'trash', 'Delete account', 'Removes your flights and your TripBook account, including trips only you are on', 'danger')}</div>
      <p class="quiet center"><a href="${PRIVACY_URL}" target="_blank" rel="noopener">Privacy policy</a></p>
      <p class="quiet center">Flight times and positions are for personal planning only, not for operational or safety use.</p>
      <p class="quiet center">Satellite imagery: Sentinel-2 cloudless by EOX IT Services (contains modified Copernicus Sentinel data). Map data © OpenStreetMap contributors, vector tiles by OpenFreeMap. Routes from adsbdb, positions from adsb.lol, weather from Open-Meteo, airports from mwgg/Airports, airlines from OpenFlights.</p>`,
    mount: api => {
      mountAlerts(api);
      bindCopy(api.el); refreshInbox(api.el.querySelector('.inbox-slot'), 3);
      api.el.addEventListener('change', e => {
        const t = e.target; if (t.name === 'theme') { LS.set('fv:theme', t.value); applyTheme(t.value); }
        if (t.name === 'units') { LS.set('fv:units', t.value); render(); }
        if (t.name === 'mapsrc') { LS.set('fv:map', t.value); $('#mapNote', api.el)?.setAttribute('hidden', ''); switchMap(); }
        if (t.name === 'clock') { LS.set('fv:clock', t.value); render(); apiFetch('/api/alerts', { method: 'PUT', body: JSON.stringify({ prefs: { clock: t.value } }) }).catch(() => {}); }
        if (t.name === 'lock') { postNative({ type: 'lock', enabled: t.checked }); window.fvNative = { ...(window.fvNative || {}), lock: t.checked }; }
      });
      api.el.addEventListener('click', async e => {
        const x = e.target.closest('[data-x]')?.dataset.x; if (!x) return;
        if (x === 'csv') exportCSV();
        if (x === 'friends') { api.close(); friendsSheet(); }
        if (x === 'agents') { api.close(); agentsSheet(); }
        if (x === 'members') { api.close(); membersSheet(); }
        if (x === 'tb') { if (NATIVE) postNative({ type: 'openTripBook' }); else location.href = HOSTED ? '/travel/tripbook/' : TB_SERVER + '/'; }
        if (x === 'out') signOut();
        if (x === 'delacct') {
          if (!(await confirmSheet('Delete your account?', 'Your flights, share links and friend connections are deleted, and so is your TripBook account. Trips only you are on are deleted too; trips you share stay with your tripmates. This cannot be undone.', 'Delete my account'))) return;
          try { await apiFetch('/api/me?account=1', { method: 'DELETE' }); FLIGHTS = []; cache(); api.close(); toast('Your account is deleted'); signOut(); } catch (err) { toast(err.message); }
        }
        if (x === 'del') {
          if (!(await confirmSheet('Delete all FlightView data?', `All ${FLIGHTS.length} of your flights and share links are deleted for good. Your TripBook account and trips are not affected.`, 'Delete my flights'))) return;
          try { await apiFetch('/api/me', { method: 'DELETE' }); FLIGHTS = []; cache(); api.close(); DETAIL = null; render(); fitView(); toast('Your FlightView data is deleted'); } catch (err) { toast(err.message); }
        }
      });
    } });
}
/* ================= members (the waitlist) =================
   Accounts are TripBook's, so its server keeps the waitlist; admins approve people here or in TripBook. */
let TB_ACCOUNT = null, TB_WAITING = 0;
async function tbFetch(path, opt = {}) {
  const r = await fetch(TB_SERVER + path, { ...opt, headers: { 'Content-Type': 'application/json', Authorization: authHeader(), ...(opt.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || "Couldn't reach TripBook. Try again in a moment.");
  return body;
}
async function loadTbAccount() {
  try { TB_ACCOUNT = (await tbFetch('/api/me')).user; } catch { return; }
  if (!TB_ACCOUNT?.admin) return;
  try { TB_WAITING = (await tbFetch('/api/admin/members')).members.filter(m => m.status === 'waiting').length; } catch {}
  const b = $('#meBtn'); if (b) { b.classList.toggle('has-badge', !!TB_WAITING); b.dataset.badge = TB_WAITING || ''; }
}
/* From a waitlist alert: open Members once the account is known to be an admin's. */
window.fvOpenMembers = async () => { if (!TB_ACCOUNT?.admin) await loadTbAccount(); if (TB_ACCOUNT?.admin) membersSheet(); else toast('Only admins can approve members'); };
function membersSheet() {
  let list = [];
  const when = ms => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const row = m => `<div class="mem-row"><span class="av">${esc(initials(m.name || m.email || '?'))}</span>
      <span class="mem-who"><b>${esc(m.name || m.email)}</b><small>${esc(m.email)} · joined ${when(m.created)}</small></span>
      <span class="mem-acts">${m.admin ? '<span class="pill-s">Admin</span>'
        : m.status === 'waiting' ? `<button class="btn sm black" data-mem="${m.id}" data-to="active">Approve</button><button class="btn sm" data-mem="${m.id}" data-to="denied">Decline</button>`
        : m.status === 'active' ? `<button class="btn sm" data-mem="${m.id}" data-to="denied">Remove</button>`
        : `<button class="btn sm black" data-mem="${m.id}" data-to="active">Approve</button>`}</span></div>`;
  const section = (title, ms, empty) => `<h3 class="mem-h">${title}${ms.length ? ` <span class="faint">${ms.length}</span>` : ''}</h3>${ms.length ? ms.map(row).join('') : `<p class="faint mem-empty">${empty}</p>`}`;
  const html = () => section('Waiting for approval', list.filter(m => m.status === 'waiting'), 'Nobody is waiting.')
    + section('Members', list.filter(m => m.status === 'active'), 'No members yet.')
    + (list.some(m => m.status === 'denied') ? section('Declined', list.filter(m => m.status === 'denied'), '') : '');
  openSheet({ title: 'Members', left: 'Done', body: '<div id="memList"><p class="faint">Loading…</p></div>', mount: async api => {
    const box = api.el.querySelector('#memList');
    const load = async () => {
      try { list = (await tbFetch('/api/admin/members')).members; box.innerHTML = html(); TB_WAITING = list.filter(m => m.status === 'waiting').length; const b = $('#meBtn'); if (b) { b.classList.toggle('has-badge', !!TB_WAITING); b.dataset.badge = TB_WAITING || ''; } }
      catch (e) { box.innerHTML = `<p class="faint">${esc(e.message)}</p>`; }
    };
    box.addEventListener('click', async e => {
      const b = e.target.closest('[data-mem]'); if (!b) return;
      const m = list.find(x => String(x.id) === b.dataset.mem), to = b.dataset.to;
      if (to === 'denied' && m.status === 'active' && !(await confirmSheet(`Remove ${m.name || m.email}?`, 'Their flights and trips stay, but they can’t open the apps until you approve them again.', 'Remove'))) return;
      b.disabled = true;
      try { await tbFetch(`/api/admin/members/${m.id}`, { method: 'POST', body: JSON.stringify({ status: to }) }); toast(to === 'active' ? `${m.name || m.email} can use FlightView and TripBook` : 'Access removed'); }
      catch (err) { toast(err.message); }
      await load();
    });
    await load();
  } });
}
/* ================= AI agents (TripBook's MCP server, server/mcp/ there) =================
   One connection reads and adds to both TripBook and FlightView. Claude takes an install link that opens its "Add custom
   connector" with the name and address filled in; ChatGPT has no such link, so its button opens Apps & Connectors. */
const MCP_URL = 'https://mcp.foodscape.blog/mcp';
const CLAUDE_ADD = u => `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent('TripBook & FlightView')}&connectorUrl=${encodeURIComponent(u)}`;
const CHATGPT_ADD = 'https://chatgpt.com/#settings/Connectors';
const CLAUDE_APP = u => 'claude://' + CLAUDE_ADD(u).slice('https://'.length);
/* Open Claude or ChatGPT in its installed app when there is one.
   - Phones and tablets, and the iPhone apps' web views: an ordinary tap on the https link. Claude's app claims
     claude.ai/customize/connectors?modal=add-custom-connector as a universal link, so iOS opens the app when it's
     installed and the browser when it isn't. ChatGPT creates custom connectors on its website only, so its link
     isn't one its app claims and opens in the browser.
   - Computers: Claude Desktop answers claude:// links (claude://claude.ai/<path> opens that claude.ai page in the
     app). Try it first; if the page hasn't lost focus to the app's prompt or the app within 1.5 s, there's no app, so
     open claude.ai instead. Not in Safari, which shows an error page for a link no app answers. */
const TOUCH_DEVICE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const DESKTOP_SAFARI = !TOUCH_DEVICE && /Safari\//.test(navigator.userAgent) && !/Chrome\/|Chromium\/|Edg\/|Firefox\/|OPR\//.test(navigator.userAgent);
/* A new tab, without a handle back to this page; this page itself when a new tab can't open. */
const openTab = u => { const w = window.open(u, '_blank'); if (w) w.opener = null; else location.assign(u); };
function openAgentLink(e, a) {
  e.preventDefault();
  if (NATIVE || TOUCH_DEVICE) { location.href = a.href; return; }
  if (!a.dataset.app || DESKTOP_SAFARI) { openTab(a.href); return; }
  let left = false;
  const gone = () => { left = true; };
  addEventListener('blur', gone); document.addEventListener('visibilitychange', gone);
  location.href = a.dataset.app;
  setTimeout(() => {
    removeEventListener('blur', gone); document.removeEventListener('visibilitychange', gone);
    if (!left) openTab(a.href);
  }, 1500);
}
function agentHowTo(url = MCP_URL) {
  return `<p class="set-note" style="margin:0 2px 14px">Ask Claude or ChatGPT about your flights (“when does my Lisbon flight land?”), or forward it a booking email and have it add the flights here and the bookings to your TripBook trip.</p>
    <div style="display:grid;gap:10px;margin:0 0 14px">
      <a class="btn black" data-ext data-app="${esc(CLAUDE_APP(url))}" href="${esc(CLAUDE_ADD(url))}" target="_blank" rel="noopener">Add to Claude</a>
      <a class="btn" data-ext href="${CHATGPT_ADD}" target="_blank" rel="noopener">Add to ChatGPT</a>
    </div>
    <ol class="set-note" style="margin:0 0 14px;padding-left:22px;display:grid;gap:6px">
      <li><b>Claude:</b> the button opens Claude’s “Add custom connector” with everything filled in. Tap Add, then Connect.</li>
      <li><b>ChatGPT:</b> in Apps &amp; Connectors, turn on Developer mode under Advanced settings, choose Create, and paste the address below (authentication: OAuth).</li>
      <li><b>Any other AI app</b> that connects to MCP servers: add a custom connector with this address.</li>
      <li>Sign in with your TripBook account and choose what it may do: read, add, and change and delete.</li>
    </ol>
    <div style="display:flex;gap:8px;align-items:center;margin:0 0 14px"><input class="field" readonly value="${esc(url)}" style="flex:1;min-width:0"><button type="button" class="btn" data-copy="${esc(url)}">${ic('copy')}Copy</button></div>
    <p class="quiet" style="margin:0 2px 16px">An agent changes or deletes things only when you ask it to, and only if you let it when connecting. What it adds or changes shows as done by your agent in the trip’s activity.</p>`;
}
function bindAgentLinks(root) {
  bindCopy(root);
  root.querySelectorAll('[data-ext]').forEach(a => a.onclick = e => openAgentLink(e, a));
}
function agentsSheet() {
  const when = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  openSheet({ title: 'Connect your AI assistant', left: 'Done', body: agentHowTo() + '<div class="agent-list"><p class="quiet">Loading connected agents…</p></div>', mount: api => {
    bindAgentLinks(api.el);
    const box = api.el.querySelector('.agent-list');
    const load = async () => {
      let r; try { r = await tbFetch('/api/me/agents'); } catch (e) { box.innerHTML = `<p class="quiet">${esc(e.message)}</p>`; return; }
      box.innerHTML = `<div class="set-sec"><span>Connected</span></div>${r.agents.length ? `<div class="menu-list">${r.agents.map(g => `<div class="menu-item" style="cursor:default">${ic('connect')}<span>${esc(g.name)}<small>${g.canEdit ? 'Can read, add and change' : g.canAdd ? 'Can read and add' : 'Can read'} · connected ${esc(when(g.connected))}</small></span><button type="button" class="btn" style="color:var(--accent-deep);min-height:36px" data-agent-off="${esc(g.id)}" data-agent-name="${esc(g.name)}">Disconnect</button></div>`).join('')}</div>` : '<p class="quiet">No agents connected yet.</p>'}`;
    };
    box.addEventListener('click', async e => {
      const off = e.target.closest('[data-agent-off]'); if (!off) return; e.stopPropagation();
      if (!(await confirmSheet(`Disconnect ${off.dataset.agentName}?`, 'It can no longer read or add to your trips and flights. What it added stays.', 'Disconnect'))) return;
      try { await tbFetch(`/api/me/agents/${encodeURIComponent(off.dataset.agentOff)}`, { method: 'DELETE' }); toast('Disconnected'); } catch (err) { toast(err.message); }
      load();
    });
    load();
  } });
}
/* Shown once, the first time someone signed in opens FlightView on this device (kept when they sign out). */
function agentsIntro() {
  if (LS.get('fv:agents-intro') || SHARED) return;
  LS.set('fv:agents-intro', '1');
  openSheet({ title: 'New: use FlightView from your AI', left: 'Not now', body: agentHowTo(), mount: api => bindAgentLinks(api.el) });
}
function exportCSV() {
  const head = ['Date', 'Airline', 'Flight', 'From', 'To', 'Dep Terminal', 'Dep Gate', 'Arr Terminal', 'Arr Gate', 'Canceled', 'Diverted To', 'Gate Departure (Scheduled)', 'Gate Departure (Actual)', 'Gate Arrival (Scheduled)', 'Gate Arrival (Actual)', 'Aircraft Type Name', 'Tail Number', 'PNR', 'Seat', 'Cabin Class', 'Flight Reason', 'Notes', 'Distance (km)'];
  const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lt = (s, tz) => (s ? (p => `${p.date}T${p.time}`)(localParts(T(s), tz)) : '');
  const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : '');
  const rows = FLIGHTS.map(f => [f.date, f.airline?.icao || f.airline?.iata || '', (f.number || '').replace(/^[A-Z0-9]{2}(?=\d)/, ''), codeOf(f.from), codeOf(f.to), f.dep_terminal, f.dep_gate, f.arr_terminal, f.arr_gate, cancelled(f) ? 'true' : 'false', '',
    lt(f.sched_dep, f.from?.tz), lt(f.act_dep, f.from?.tz), lt(f.sched_arr, f.to?.tz), lt(f.act_arr, f.to?.tz), f.aircraft?.name || f.aircraft?.code || '', f.aircraft?.reg || '', f.confirmation, f.seat, f.cabin === 'premium' ? 'Premium Economy' : cap(f.cabin), cap(f.reason), f.notes, Math.round(distOf(f))].map(q).join(','));
  saveFile('flightview-flights.csv', 'text/csv', [head.join(','), ...rows].join('\n'));
  if (!NATIVE) toast(`Exported ${FLIGHTS.length} flights`);
}

/* ================= shared flight (?share=…) ================= */
async function startShared(token) {
  $('#app').hidden = false; document.body.classList.add('shared');
  $('#meBtn').hidden = true; $('#tbLink').hidden = true; $('.map-ctrls').hidden = true; $('#seg').hidden = true; $('#app').classList.add('no-tabs');
  initMap(); initPanel();
  $('#panelBody').innerHTML = '<div class="loading"><span></span>Opening the shared flight…</div>';
  try {
    const r = await apiFetch('/api/shared/' + encodeURIComponent(token), { headers: { Authorization: '' }, noSignOut: true });
    SHARED = { token, by: r.by }; FLIGHTS = [FlightLive.saneTimes(r.flight)]; DETAIL = r.flight.id;
    document.title = `${prettyNo(r.flight.number) || 'Flight'} ${codeOf(r.flight.from)} → ${codeOf(r.flight.to)} · FlightView`;
    $('#panel').classList.add('detail'); render(); setDetent(desktop() ? 'full' : 'half', false); fitView(false);
    setInterval(tick, 30000);
  } catch (e) { $('#panelBody').innerHTML = `<div class="empty"><h3>This flight isn't shared any more</h3><p>${esc(e.status === 404 ? 'The link was turned off, or the flight was deleted.' : e.message)}</p><a class="btn black" href="${esc(BASE)}">Open FlightView</a></div>`; }
}
async function liveShared() {
  const f = FLIGHTS[0]; if (!f) return;
  try { const r = await apiFetch('/api/shared/' + encodeURIComponent(SHARED.token), { headers: { Authorization: '' }, noSignOut: true }); FLIGHTS = [FlightLive.saneTimes(r.flight)]; render(); } catch {}
}
