import { useEffect, useRef, useState, useCallback } from 'react';
import { hhmm } from './connection.js';

export const API = 'https://monitor.qneih.workers.dev';

// --- Uhr ---------------------------------------------------------------------------------------
// Der Worker schickt seine Uhrzeit mit (`now`); damit gleichen wir eine falsch gehende Handyuhr aus.
let skew = 0;
export const nowS = () => Date.now() / 1000 + skew;

export const GOOGLE_CLIENT_ID = '831637996840-c5j3gr7dnrerbguae5dl1pf8c72df47b.apps.googleusercontent.com';

// Anmeldung: Sitzungstoken des Workers (180 Tage) im Gerät.
export const getAuth = () => { try { return JSON.parse(localStorage.getItem('auth')); } catch { return null; } };
export const setAuth = (a) => { try { a ? localStorage.setItem('auth', JSON.stringify(a)) : localStorage.removeItem('auth'); } catch {} window.dispatchEvent(new Event('auth')); };

export async function api(path, params = {}, { method = 'GET', body, timeout } = {}) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  const t0 = Date.now();
  const headers = {};
  const a = getAuth();
  if (a?.token) headers.Authorization = `Bearer ${a.token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(u, { cache: 'no-store', method, headers, body: body ? JSON.stringify(body) : undefined, signal: timeout ? AbortSignal.timeout(timeout) : undefined });
  if (r.status === 401 && a?.token) setAuth(null);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  if (d.now) skew = d.now + (Date.now() - t0) / 2000 - Date.now() / 1000;
  return d;
}

const dayFmt = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', day: '2-digit', month: '2-digit' });
// Uhrzeit abgeschnitten auf die Minute (wie die Tafel); der Countdown rechnet sekundengenau mit derselben Zahl.
export { hhmm };
export const day = (ts) => dayFmt.format(new Date(ts * 1000));

// Countdown bis ts: mit Sekunden (m:ss) nur für die nächste Abfahrt, sonst ganze Minuten.
export function countdown(ts, now, seconds = true) {
  const s = Math.round(ts - now);
  if (s <= 0) return { text: 'jetzt', past: true };
  if (s >= 3600) return { text: `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`, unit: 'min' };
  if (!seconds) return { text: s < 60 ? '<1' : String(Math.floor(s / 60)), unit: 'min' };
  return { text: `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`, unit: 'min' };
}

// Rendert jede Sekunde neu (für Countdowns).
export function useNow(ms = 1000) {
  const [n, set] = useState(nowS);
  useEffect(() => {
    let t;
    const tick = () => { set(nowS()); t = setTimeout(tick, ms - (Date.now() % ms)); };
    tick();
    return () => clearTimeout(t);
  }, [ms]);
  return n;
}

// --- Speicher ----------------------------------------------------------------------------------

export const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
export const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export function useStored(key, init) {
  const [v, setV] = useState(() => read(key, init));
  const set = useCallback((next) => setV((old) => { const n = typeof next === 'function' ? next(old) : next; write(key, n); return n; }), [key]);
  return [v, set];
}

// --- Abfragen im Takt --------------------------------------------------------------------------
// Ruft `load` zu festen Sekunden der Minute auf (wie bisher :01 und :31), sofort beim Start,
// und beim Zurückkehren aus dem Hintergrund, wenn die Daten älter als `stale` Sekunden sind.
export function usePoll(load, deps, { at = [1, 31], stale = 30 } = {}) {
  const last = useRef(0);
  const fn = useRef(load);
  fn.current = load;
  useEffect(() => {
    let t, dead = false;
    const run = () => { if (dead) return; last.current = Date.now(); fn.current(); };
    const schedule = () => {
      const d = new Date(), s = d.getSeconds() + d.getMilliseconds() / 1000;
      const next = at.find((x) => x > s) ?? at[0] + 60;
      t = setTimeout(() => { if (!document.hidden) run(); schedule(); }, (next - s) * 1000);
    };
    const vis = () => { if (!document.hidden && Date.now() - last.current > stale * 1000) run(); };
    run();
    schedule();
    document.addEventListener('visibilitychange', vis);
    return () => { dead = true; clearTimeout(t); document.removeEventListener('visibilitychange', vis); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

// --- Abfahrten ---------------------------------------------------------------------------------
// VRS liefert abwechselnd zwei leicht verschiedene Datenstände. Eine einmal gesehene Echtzeit
// verschwindet deshalb nicht wieder, wenn der nächste Stand keine hat.
const seenRt = new Map();

export function normalize(events) {
  return events.map((e) => {
    const dep = e.departure || {}, line = e.line || {};
    const key = `${line.number}|${line.direction}|${dep.day || 0}|${dep.timetable}|${e.stopPoint?.ifopt || ''}`;
    let rt = dep.estimate ? dep.timestamp : null;
    if (rt) seenRt.set(key, rt); else if (seenRt.has(key)) rt = seenRt.get(key);
    const ts = rt ?? dep.timestamp;
    return {
      key,
      line: line.number,
      direction: line.direction,
      product: line.product,
      platform: (e.stopPoint?.name || '').replace(/^.*\((Gleis [^)]+)\).*$/, '$1'),
      plan: dep.timetable,
      ts,
      rt: !!rt,
      delayed: !!rt && hhmm(ts) !== dep.timetable,
    };
  });
}

export { short as shortName } from './notifications.js';

export function useAuth() {
  const [a, set] = useState(getAuth);
  useEffect(() => { const f = () => set(getAuth()); window.addEventListener('auth', f); return () => window.removeEventListener('auth', f); }, []);
  return a;
}

// --- Push --------------------------------------------------------------------------------------

const VAPID = 'BEPM96CDxwUZTivXrMAjDQgb2yzs2DqGc5utaOlTLoJ7lPAlu_nw3cdqSyFP3kNS08M9VFxpvWPFqaq5Tja7XIc';
const key = (b64) => Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await currentSubscription();
  return sub ? 'on' : 'off';
}

async function currentSubscription() {
  const sw = navigator.serviceWorker;
  let timer;
  const reg = (await sw.getRegistration()) || (await Promise.race([sw.ready, new Promise((r) => { timer = setTimeout(r, 4000); })]));
  clearTimeout(timer);
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function enablePush() {
  if (!pushSupported()) throw new Error('Dieses Gerät kann keine Web-Push-Nachrichten (iPhone: erst „Zum Home-Bildschirm“).');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Benachrichtigungen nicht erlaubt.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(VAPID) }));
  await api('/push', {}, { method: 'POST', body: { subscription: sub.toJSON() } });
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/push', {}, { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}

export async function registerExistingPush() {
  if (!getAuth()?.token || !pushSupported()) return;
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/push', {}, { method: 'POST', body: { subscription: sub.toJSON() } }).catch(() => {});
}

export async function signOut() {
  if (pushSupported()) {
    const sub = await currentSubscription().catch(() => null);
    if (sub) await api('/push', {}, { method: 'DELETE', body: { endpoint: sub.endpoint } });
  }
  setAuth(null);
}

const TRIP_TIMEOUT = 10000;
const openTripRequests = new Set();
let newestWish = 0;
function sendTrip(method, body) {
  const request = api('/trip', {}, { method, body, timeout: TRIP_TIMEOUT }).catch(() => {});
  openTripRequests.add(request);
  request.then(() => openTripRequests.delete(request));
}

// Laufenden Sprung an den Worker melden (für die Benachrichtigungen). Ohne Anmeldung: nichts.
export function syncTrip(trip) {
  if (!getAuth()?.token) return;
  const wish = ++newestWish;
  const busy = openTripRequests.size > 0;
  const sendOnceSettled = (method, body) => Promise.all(openTripRequests).then(() => { if (wish === newestWish) sendTrip(method, body); });
  if (trip) {
    sendOnceSettled('PUT', { trip });
    return;
  }
  if (busy) sendOnceSettled('DELETE');
  sendTrip('DELETE');
}

// --- Verbindungen ------------------------------------------------------------------------------

export const tOf = (s) => s.rt ?? s.plan;
export const ridesOf = (r) => r.legs.filter((l) => l.type === 'ride');
export const routeDep = (r) => tOf(ridesOf(r)[0].stops[0]);
export const routeArr = (r) => tOf(ridesOf(r).at(-1).stops.at(-1));
const stopName = (s) => (s.place ? `${s.name}, ${s.place}` : s.name);

// Sprung aus der ersten Fahrt einer Verbindung (gleiches Format wie beim Antippen einer Bahn im Haus).
export function tripFromLeg(l, dest, extra = {}) {
  const s = l.stops[0];
  return {
    stopId: s.id, stopName: stopName(s), line: l.line, direction: l.direction, platform: s.platform ? `Gleis ${s.platform}` : '',
    plan: hhmm(s.plan), ts: tOf(s), selectedAt: Math.floor(nowS()), dest, countdown: true, invite: [], ...extra,
  };
}

// "HH:MM" (Köln) → nächster solcher Zeitpunkt ab jetzt (heute oder morgen), Unix-Sekunden.
const berlinClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export function nextAt(hm, now = nowS()) {
  const [h, m, s] = berlinClock.format(new Date(now * 1000)).split(':').map(Number);
  const [th, tm] = hm.split(':').map(Number);
  let ts = Math.floor(now) - (h * 3600 + m * 60 + s) + th * 3600 + tm * 60;
  if (ts <= now - 60) ts += 86400; // laufende Minute zählt als jetzt
  return ts;
}

// --- Update ------------------------------------------------------------------------------------
// Neue Version online? version.json (vom Build) mit der eigenen Version vergleichen: beim Start,
// beim Zurückkehren in die App und alle 15 min. Im Entwicklungsmodus (keine version.json) nie.
export function useUpdate() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const check = () => fetch('version.json', { cache: 'no-store' }).then((r) => r.json()).then((d) => { if (d.v && d.v !== __BUILD__) setReady(true); }).catch(() => {});
    const vis = () => { if (!document.hidden) check(); };
    check();
    const i = setInterval(check, 15 * 60000);
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(i); document.removeEventListener('visibilitychange', vis); };
  }, []);
  return ready;
}

export async function applyUpdate() {
  try { await (await navigator.serviceWorker?.getRegistration())?.update(); } catch {}
  location.reload();
}

// --- Häufige Ziele -----------------------------------------------------------------------------
// Je Ziel ein Wert, der mit jeder Fahrt um 1 steigt und mit 14 Tagen Halbwertszeit verfällt
// (häufig und kürzlich zählt; alte Gewohnheiten verschwinden von selbst). Nur im Gerät.
const HALF = 14 * 86400;
const decayed = (e, now) => e.score * 0.5 ** ((now - e.at) / HALF);
export function recordDest(dest) {
  const m = read('destStats', {}), n = nowS(), e = m[dest.id];
  m[dest.id] = { name: dest.name, score: (e ? decayed(e, n) : 0) + 1, at: n };
  write('destStats', m);
}
export function topDests(k, exclude = []) {
  const m = read('destStats', {}), n = nowS();
  return Object.entries(m).filter(([id]) => !exclude.includes(id))
    .map(([id, e]) => ({ id, name: e.name, s: decayed(e, n) })).sort((a, b) => b.s - a.s).slice(0, k);
}
