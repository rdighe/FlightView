// FlightView iOS app: a native shell around the bundled FlightView web app (app/web/bundle.js).
// Native extras: Google and Apple sign-in through TripBook's server (FlightView uses TripBook accounts), an optional
// Face ID lock (off by default), local notifications for flights, push alerts from the server (an Expo push token the
// web app registers), the share sheet, saving files (calendar, CSV, passport card) and opening links in the right app.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as LocalAuthentication from 'expo-local-authentication';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import * as FS from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as SplashScreen from 'expo-splash-screen';
import * as WebBrowser from 'expo-web-browser';
import * as AppleAuthentication from 'expo-apple-authentication';
import html from './web/bundle';
import FlightLive from './modules/flight-live'; // null in a binary built before the widgets existed

// The page runs at the FlightView Worker's origin so storage and the API (same origin) work. The HTML itself is
// bundled, so the app opens offline. Sign-in happens on TripBook's server.
const BASE_URL = 'https://flightview.rohandighe1.workers.dev/';
const TRIPBOOK = 'https://tripbook.rohandighe1.workers.dev';
const AUTH_RETURN = 'flightview://auth';
const LOCK_AFTER_MS = 5 * 60 * 1000; // with the lock on, ask for Face ID again after five minutes in the background
// Back after this long in the background, the page is loaded afresh (what tapping the FlightView logo does): after a
// while away, iOS can leave the web view with a map that no longer responds and cards that no longer change.
const RELOAD_AFTER_MS = 3 * 60 * 1000;
const PING_TIMEOUT_MS = 3000; // a live page answers within a frame; no answer means its web process is gone or its frames have stopped
// While the app is open the page is also checked every 10 s, not only on coming back: a page can lock up a moment after
// it returns (the map trying to recover its drawing surface), which a single check on return misses. The page gets
// longer to answer then, so a busy moment (a big import) doesn't count as a lock-up.
const WATCHDOG_EVERY_MS = 10000, WATCHDOG_TIMEOUT_MS = 8000;
const LOCK_FILE = FS.documentDirectory + 'face-id-lock';
const SEEN_FILE = FS.documentDirectory + 'flight-status.json';

SplashScreen.preventAutoHideAsync().catch(() => {});
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

const safeName = n => String(n || 'file').replace(/[^\w .()-]+/g, '').slice(0, 80) || 'file';
async function writeTemp(name, b64) {
  const uri = FS.cacheDirectory + Date.now() + '-' + safeName(name);
  await FS.writeAsStringAsync(uri, b64, { encoding: FS.EncodingType.Base64 });
  return uri;
}
async function notificationsAllowed() {
  const perm = await Notifications.getPermissionsAsync();
  if (perm.granted) return true;
  return perm.canAskAgain ? (await Notifications.requestPermissionsAsync()).granted : false;
}

// The Expo push token for server alerts (gate, delay, takeoff, landing, boarding, connections), or null. It needs the
// EAS project id, which `eas init` writes into app.json; until then there are no push alerts, only local reminders.
async function pushToken() {
  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId || !(await notificationsAllowed())) return null;
  try { return (await Notifications.getExpoPushTokenAsync({ projectId })).data; } catch { return null; }
}

// Reminders for each upcoming flight: 24 h and 3 h before departure, and at boarding (departure − 40 min).
// The web app sends {type: 'reminders', flights: [...], serverAlerts} whenever its flight list changes. With
// serverAlerts the server already pushes boarding, gate and delay alerts, so the app keeps only the 3 h reminder.
function remindersFor(f, serverAlerts) {
  const name = `${f.number ? f.number + ' ' : ''}${f.from} → ${f.to}`;
  const where = [f.terminal && `Terminal ${f.terminal}`, f.gate && `Gate ${f.gate}`].filter(Boolean).join(' · ');
  return [
    { id: `${f.id}:24h`, at: f.dep - 24 * 3600e3, title: name, body: `Tomorrow at ${f.depLocal} from ${f.fromCity || f.from}.` },
    { id: `${f.id}:3h`, at: f.dep - 3 * 3600e3, title: name, body: `Departs in 3 hours, at ${f.depLocal}${where ? ` · ${where}` : ''}.` },
    { id: `${f.id}:board`, at: f.board, title: `Boarding · ${name}`, body: `Boarding starts around ${f.boardLocal}${where ? ` · ${where}` : ''}.` },
  ].filter(r => !(serverAlerts && !r.id.endsWith(':3h')));
}
async function scheduleFlights(flights, serverAlerts) {
  if (!(await notificationsAllowed())) return;
  // Gate changes and delays of 15 min or more since the last list: tell now.
  const seen = JSON.parse(await FS.readAsStringAsync(SEEN_FILE).catch(() => '{}') || '{}'), next = {};
  for (const f of flights) {
    const was = seen[f.id];
    next[f.id] = { gate: f.gate, dep: f.dep };
    if (!was || serverAlerts || f.dep < Date.now() - 3600e3) continue;
    const name = `${f.number ? f.number + ' ' : ''}${f.from} → ${f.to}`;
    if (was.gate && f.gate && was.gate !== f.gate) await Notifications.scheduleNotificationAsync({ content: { title: `Gate change · ${name}`, body: `Now gate ${f.gate} (was ${was.gate}).` }, trigger: null });
    else if (f.dep - was.dep >= 15 * 60e3) await Notifications.scheduleNotificationAsync({ content: { title: `Delayed · ${name}`, body: `Now departs at ${f.depLocal}, ${Math.round((f.dep - (f.sched_dep || was.dep)) / 60e3)} min late.` }, trigger: null });
  }
  await FS.writeAsStringAsync(SEEN_FILE, JSON.stringify(next)).catch(() => {});
  await Notifications.cancelAllScheduledNotificationsAsync();
  // iOS keeps at most 64 pending notifications; schedule the soonest 60.
  const items = flights.flatMap(f => remindersFor(f, serverAlerts)).filter(r => r.at > Date.now()).sort((a, b) => a.at - b.at).slice(0, 60);
  for (const r of items) {
    await Notifications.scheduleNotificationAsync({
      identifier: r.id,
      content: { title: r.title, body: r.body },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(r.at) },
    });
  }
}

// Google: TripBook's server runs the OAuth flow in the system browser (Google blocks sign-in inside web views) and
// returns to flightview://auth#token=…. Apple: native sheet, then TripBook's server verifies the token.
async function signInGoogle() {
  const res = await WebBrowser.openAuthSessionAsync(`https://foodscape.blog/travel/signin/?redirect=${encodeURIComponent(AUTH_RETURN)}`, AUTH_RETURN);
  if (res.type !== 'success') return null;
  const p = new URLSearchParams(res.url.split('#')[1] || '');
  if (!p.get('token')) throw new Error(p.get('error') || 'Sign-in failed; try again');
  return { token: p.get('token'), email: p.get('email') || '', name: p.get('name') || '' };
}
async function signInApple() {
  let c;
  try { c = await AppleAuthentication.signInAsync({ requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL, AppleAuthentication.AppleAuthenticationScope.FULL_NAME] }); }
  catch (e) { if (e?.code === 'ERR_REQUEST_CANCELED') return null; throw e; }
  if (!c.identityToken) throw new Error('Apple sign-in failed; try again');
  const r = await fetch(`${TRIPBOOK}/api/auth/apple`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identityToken: c.identityToken, givenName: c.fullName?.givenName || '' }) });
  const b = await r.json().catch(() => null);
  if (!r.ok || !b?.token) throw new Error(b?.error || 'Apple sign-in failed; try again');
  return b;
}

export default function App() {
  const [locked, setLocked] = useState(false);
  const [checking, setChecking] = useState(true);
  const [lockOn, setLockOn] = useState(false);
  const [dark, setDark] = useState(false);
  const lockRef = useRef(false);
  const web = useRef(null);
  const send = (fn, arg) => web.current?.injectJavaScript(`window.${fn} && window.${fn}(${JSON.stringify(arg)}); true;`);
  const bgAt = useRef(0);
  const authing = useRef(false);

  // White screen after switching apps: iOS can kill the WebView's web content process while FlightView is in the
  // background (memory pressure; the map is heavy), leaving a blank view. Remount the WebView (key bump) to load the
  // bundled page again; it restores its session and caches from localStorage, so the user lands back in the app.
  // The Face ID lock lives here, not in the page, so a remount doesn't touch it.
  const [webKey, setWebKey] = useState(0);
  const remountedAt = useRef(0);
  const pageReady = useRef(false);
  const ping = useRef(null); // { id, timer } while waiting for the page to answer
  const remount = useCallback(() => {
    // The library also fires onContentProcessDidTerminate when a WebView is torn down, so ignore the old view's
    // event right after a remount instead of remounting in a loop.
    if (Date.now() - remountedAt.current < 3000) return;
    remountedAt.current = Date.now(); pageReady.current = false;
    if (ping.current) { clearTimeout(ping.current.timer); ping.current = null; }
    setWebKey(k => k + 1);
  }, []);
  // Back in the app: ask the page to answer. A dead or emptied page can't, so remount it.
  const checkAlive = useCallback((timeoutMs = PING_TIMEOUT_MS) => {
    if (!pageReady.current || ping.current) return;
    const id = String(Date.now());
    ping.current = { id, timer: setTimeout(() => { ping.current = null; if (AppState.currentState === 'active') remount(); }, timeoutMs) };
    // Answered from an animation frame: a page whose frames have stopped (its map frozen, its tabs not switching) can't
    // answer, and is reloaded like a dead one.
    web.current?.injectJavaScript(`requestAnimationFrame(function () { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'nativePong', id: ${JSON.stringify(id)}, alive: !!(document.body && document.body.childElementCount), healthy: !window.fvHealthy || window.fvHealthy() })); }); true;`);
  }, [remount]);
  useEffect(() => {
    const t = setInterval(() => { if (AppState.currentState === 'active' && !authing.current) checkAlive(WATCHDOG_TIMEOUT_MS); }, WATCHDOG_EVERY_MS);
    return () => clearInterval(t);
  }, [checkAlive]);

  // One Face ID prompt at a time. The prompt itself sends the app to "inactive" and back to "active", so the
  // background timer is cleared before asking; otherwise coming back from the prompt would ask again, in a loop.
  const unlock = useCallback(async () => {
    if (authing.current) return;
    authing.current = true; bgAt.current = 0;
    try {
      const ok = (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
      if (!ok) { setLocked(false); return; }
      const res = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock FlightView', fallbackLabel: 'Use passcode' });
      setLocked(!res.success);
    } finally { authing.current = false; bgAt.current = 0; }
  }, []);

  // Face ID only when turned on in Settings (off by default): on launch and after time in the background.
  useEffect(() => {
    (async () => {
      const on = (await FS.readAsStringAsync(LOCK_FILE).catch(() => '')) === '1';
      lockRef.current = on; setLockOn(on);
      if (on) { setLocked(true); await unlock(); }
      setChecking(false);
      SplashScreen.hideAsync().catch(() => {});
    })();
    const sub = AppState.addEventListener('change', s => {
      if (s === 'background' && !authing.current) bgAt.current = Date.now();
      if (s === 'background' && ping.current) { clearTimeout(ping.current.timer); ping.current = null; }
      if (s === 'background') web.current?.injectJavaScript('window.fvPause && window.fvPause(); true;');
      if (s === 'active') { checkAlive(); web.current?.injectJavaScript('window.fvResume && window.fvResume(); true;'); }
      if (s !== 'active' || authing.current) return;
      const away = bgAt.current ? Date.now() - bgAt.current : 0; bgAt.current = 0;
      if (lockRef.current && away > LOCK_AFTER_MS) { setLocked(true); unlock(); }
      if (away > RELOAD_AFTER_MS) { remount(); return; } // a fresh page; it reopens from its cache in a moment
      // Back in the app: let the page refresh live status straight away.
      web.current?.injectJavaScript('document.dispatchEvent(new Event("visibilitychange")); true;');
    });
    // Shared-flight links opened on the phone: https://flightview…/?share=<token> or flightview://share/<token>.
    const onUrl = ({ url }) => {
      const m = /(?:share=|share\/)([\w-]{6,64})/.exec(url || ''); if (m) return web.current?.injectJavaScript(`location.replace('/?share=' + ${JSON.stringify(m[1])}); true;`);
      // A widget or Live Activity tapped: flightview://flight/<id>.
      const f = /flight\/([a-f0-9]{8,32})/.exec(url || ''); if (f) web.current?.injectJavaScript(`window.fvOpenFlight && window.fvOpenFlight(${JSON.stringify(f[1])}); true;`);
    };
    Linking.getInitialURL().then(u => u && setTimeout(() => onUrl({ url: u }), 1500));
    const linkSub = Linking.addEventListener('url', onUrl);
    // Tapping a push alert opens its flight.
    const openFlight = r => {
      const data = r?.notification?.request?.content?.data || {};
      // A waitlist alert (server/adminalerts.js): open Members here (waiting for the page if the app is just starting).
      if (data.kind === 'waitlist') return web.current?.injectJavaScript('(function t(n) { if (window.fvOpenMembers) window.fvOpenMembers(); else if (n) setTimeout(function () { t(n - 1); }, 500); })(30); true;');
      const id = data.flightId; if (typeof id === 'string' && /^[a-f0-9]{8,32}$/.test(id)) web.current?.injectJavaScript(`window.fvOpenFlight && window.fvOpenFlight(${JSON.stringify(id)}); true;`); };
    try { const r = Notifications.getLastNotificationResponse(); if (r) setTimeout(() => openFlight(r), 1500); } catch {}
    const tapSub = Notifications.addNotificationResponseReceivedListener(openFlight);
    // Live Activity push tokens (each activity's, and the device's push-to-start one) go to the server through the
    // page, which has the session. Kept until the page next reports in, in case it isn't loaded yet.
    const liveSubs = FlightLive ? [
      FlightLive.addListener('onActivityToken', e => { pendingTokens.current.push({ flightId: e.flightId, token: e.token }); flushTokens(); }),
      FlightLive.addListener('onStartToken', e => { pendingTokens.current.push({ startToken: e.token }); flushTokens(); }),
    ] : [];
    return () => { sub.remove(); linkSub.remove(); tapSub.remove(); liveSubs.forEach(s => s.remove()); };
  }, [unlock, checkAlive, remount]);

  const pendingTokens = useRef([]), liveReady = useRef(false);
  const flushTokens = useCallback(() => {
    if (!liveReady.current || !pendingTokens.current.length) return;
    const list = pendingTokens.current.splice(0);
    web.current?.injectJavaScript(`window.fvLiveTokens && window.fvLiveTokens(${JSON.stringify(list)}); true;`);
  }, []);

  const onMessage = useCallback(async e => {
    let m; try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m?.type === 'nativePong') {
      if (ping.current?.id === m.id) {
        clearTimeout(ping.current.timer); ping.current = null;
        if (!m.alive) remount();
        // Alive, but its map lost its drawing surface: the page rebuilds the map itself (fvResume), no reload needed.
        else if (m.healthy === false) web.current?.injectJavaScript('window.fvResume && window.fvResume(); true;');
      }
      return;
    }
    try {
      if (m.type === 'reminders' && Array.isArray(m.flights)) await scheduleFlights(m.flights, !!m.serverAlerts);
      // Widgets and Live Activities (modules/flight-live): the next flights in the shape of server/live.js.
      if (m.type === 'live' && FlightLive && Array.isArray(m.items)) {
        const json = JSON.stringify(m.items);
        if (m.auth) { FlightLive.setWidgetData(json, String(m.api || ''), String(m.auth)); liveReady.current = true; flushTokens(); await FlightLive.sync(json); }
        else { liveReady.current = false; FlightLive.clear(); await FlightLive.endAll(); } // signed out
      }
      if (m.type === 'push') { const t = await pushToken(); if (t) send('fvPushToken', t); }
      if (m.type === 'signin') {
        try {
          const s = m.provider === 'apple' ? (Platform.OS === 'ios' ? await signInApple() : null) : await signInGoogle();
          if (s) send('tbSignedIn', s);
        } catch (err) { send('tbSignInError', String(err?.message || err)); }
      }
      if (m.type === 'lock') {
        lockRef.current = !!m.enabled; setLockOn(!!m.enabled);
        await FS.writeAsStringAsync(LOCK_FILE, m.enabled ? '1' : '0');
      }
      if (m.type === 'theme') setDark(!!m.dark);
      if (m.type === 'share') await Share.share({ message: m.message, url: m.url, title: m.title });
      if (m.type === 'save') { const uri = await writeTemp(m.name, m.b64); await Sharing.shareAsync(uri, { mimeType: m.mime, dialogTitle: m.name }); }
      if (m.type === 'openTripBook') await Linking.openURL('tripbook://').catch(() => Linking.openURL(TRIPBOOK + '/'));
    } catch (err) { console.warn('FlightView bridge', m.type, err); }
  }, [remount, flushTokens]);

  // Keep the app inside the page; send everything else (TripBook, OpenStreetMap credits, mail) to iOS.
  const onNav = useCallback(req => {
    const u = req.url || '';
    if (u.startsWith(BASE_URL) || u.startsWith('about:') || u.startsWith('blob:') || u.startsWith('data:')) return true;
    Linking.openURL(u).catch(() => {});
    return false;
  }, []);

  const bg = dark ? '#121110' : '#F6F1E7';
  return (
    <SafeAreaProvider>
      <StatusBar style={dark ? 'light' : 'dark'} />
      <View style={[styles.fill, { backgroundColor: bg }]}>
        <WebView
          key={webKey}
          ref={web}
          source={{ html, baseUrl: BASE_URL }}
          originWhitelist={['*']}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={onNav}
          injectedJavaScriptBeforeContentLoaded={`window.fvNative = { lock: ${lockOn ? 'true' : 'false'} }; true;`}
          onLoadEnd={() => { pageReady.current = true; web.current?.injectJavaScript(`window.fvNative = { lock: ${lockRef.current ? 'true' : 'false'} }; true;`); }}
          onContentProcessDidTerminate={remount}
          onRenderProcessGone={remount}
          setSupportMultipleWindows={false}
          javaScriptEnabled
          domStorageEnabled
          allowsBackForwardNavigationGestures={false}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          style={[styles.fill, { backgroundColor: bg }]}
        />
        {(locked || checking) && (
          <View style={[styles.lock, { backgroundColor: bg }]}>
            {!checking && (
              <Pressable style={styles.btn} onPress={unlock}><Text style={[styles.btnText, dark && { color: '#F3EEE4' }]}>Unlock FlightView</Text></Pressable>
            )}
          </View>
        )}
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: '#F6F1E7' },
  lock: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  btn: { backgroundColor: '#1B1A17', borderRadius: 24, paddingHorizontal: 22, paddingVertical: 13 },
  btnText: { color: '#F6F1E7', fontSize: 16, fontWeight: '700' },
});
