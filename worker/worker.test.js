import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import worker from './worker.js';

const DEP = Date.UTC(2026, 11, 22, 16, 0) / 1000;
const id = (n) => `de:05315:${n}`;
const berlin = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
const hhmm = (min) => berlin.format(new Date((DEP + min * 60) * 1000));
const ride = (line, ...stops) => ({ line, stops });
const RIDES = [
  ride('132', [1, 0], [11, 40], [2, 42]),
  ride('7', [2, 54], [12, 78], [3, 80]),
  ride('117', [3, 93], [13, 95], [4, 96]),
];
const OTHER = ride('9', [1, 5], [4, 110]);

const stopHtml = ([n, min]) => `<div class="segment"><a href="/his/haltestelle/${id(n)}"><strong>Halt ${n}</strong>, Köln</a><div class="times"><span class="punctual" title="pünktlich">${hhmm(min)}</span></div></div>`;
const rideHtml = ({ line, stops }) => `<div class="route-segments"><strong><a>Linie ${line}</a></strong> Richtung: X<br>${stops.map(stopHtml).join('')}</div>`;
const page = (r) => `<div id="route-details-0">${rideHtml(r)}</div>`;

const trip = {
  stopId: id(1), stopName: 'Halt 1', line: '132', direction: 'X', plan: hhmm(0), ts: DEP, selectedAt: DEP - 600,
  dest: { id: id(4), name: 'Halt 4' }, invite: ['friend@example.org'], countdown: true,
  legs: RIDES.map(({ line, stops }) => {
    const [from, fromMin] = stops[0], [to, toMin] = stops.at(-1);
    return { line, direction: 'X', from: { id: id(from), name: `Halt ${from}` }, to: { id: id(to), name: `Halt ${to}` }, dep: DEP + fromMin * 60, arr: DEP + toMin * 60 };
  }),
};

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
let pushKeys;

async function makePushKeys() {
  const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const device = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  return {
    vapid: JSON.stringify(await crypto.subtle.exportKey('jwk', vapid.privateKey)),
    p256dh: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', device.publicKey))),
    auth: b64u(new Uint8Array(16)),
  };
}

async function runCronAt(min, state, searchPage) {
  vi.setSystemTime((DEP + min * 60) * 1000);
  const saved = [];
  const pushedTo = [];
  const rowsFor = (sql, args) => {
    if (sql.startsWith('SELECT owner, trip')) return [{ owner: 'me@example.org', trip: JSON.stringify(trip), state: JSON.stringify(state) }];
    if (sql.startsWith('SELECT c.email')) return [{ email: 'friend@example.org' }];
    if (sql.startsWith('SELECT endpoint')) return args.map((email) => ({ endpoint: `https://push.example/${email}`, p256dh: pushKeys.p256dh, auth: pushKeys.auth }));
    return [];
  };
  const statement = (sql, args = []) => ({
    bind: (...bound) => statement(sql, bound),
    all: async () => ({ results: rowsFor(sql, args) }),
    first: async () => rowsFor(sql, args)[0] || null,
    run: async () => { if (sql.startsWith('UPDATE trips SET state')) saved.push(JSON.parse(args[0])); },
  });
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = new URL(url);
    if (u.host === 'push.example') { pushedTo.push(u.pathname.slice(1)); return new Response(''); }
    const q = (name) => u.searchParams.get(`tx_vrsinfo_pi_connection[${name}]`);
    return searchPage(q('originId'), q('destinationId'));
  }));
  const env = { DB: { prepare: (sql) => statement(sql) }, VAPID_PRIVATE: pushKeys.vapid, VAPID_PUBLIC: 'public' };
  await worker.fetch(new Request('https://monitor.example/tick', { method: 'POST' }), env, {});
  return { state: saved.at(-1), pushedTo };
}

const onlyPerLeg = (from, to) => new Response(page(RIDES.find(({ stops }) => id(stops[0][0]) === from && id(stops.at(-1)[0]) === to) || OTHER));
const failing = () => new Response('', { status: 503 });
const onTheWay = { dep: DEP, departed: true, toldDeparture: true, arrival: DEP + 96 * 60 };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  pushKeys = pushKeys || await makePushKeys();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('tells the contacts about the departure of a trip found only by its legs', async () => {
  const run = await runCronAt(1, { dep: DEP, departed: true }, onlyPerLeg);
  expect(run.pushedTo).toEqual(['friend@example.org']);
  expect(run.state).toMatchObject({ toldDeparture: true, arrival: DEP + 96 * 60 });
});

it('sends the transfer notification for a trip found only by its legs', async () => {
  const run = await runCronAt(40, onTheWay, onlyPerLeg);
  expect(run.pushedTo).toEqual(['me@example.org']);
  expect(run.state.transfers).toEqual({ [`${id(2)}|0`]: true });
});

it('sends the exit notification for a trip found only by its legs', async () => {
  const transfers = { [`${id(2)}|0`]: true, [`${id(3)}|1`]: true };
  const run = await runCronAt(95, { ...onTheWay, transfers }, onlyPerLeg);
  expect(run.pushedTo).toEqual(['me@example.org']);
  expect(run.state.soon).toBe(true);
});

it('sends nothing while every search fails, even after the planned arrival, and catches up on the next run', async () => {
  const failed = await runCronAt(97, onTheWay, failing);
  expect(failed.pushedTo).toEqual([]);
  expect(failed.state).toEqual(onTheWay);
  const next = await runCronAt(98, failed.state, onlyPerLeg);
  expect(next.pushedTo).toContain('friend@example.org');
  expect(next.state).toMatchObject({ arrived: true, done: true });
});

async function sessionFor(email) {
  const payload = b64u(new TextEncoder().encode(JSON.stringify({ e: email, x: DEP + 86400 })));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('secret'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${payload}.${b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))))}`;
}

async function putTripAt(min, next, stored) {
  vi.setSystemTime((DEP + min * 60) * 1000);
  const pushedTo = [];
  let saved = null;
  const statement = (sql, args = []) => ({
    bind: (...bound) => statement(sql, bound),
    all: async () => ({ results: sql.startsWith('SELECT c.email') ? args.slice(1).map((email) => ({ email }))
      : sql.startsWith('SELECT endpoint') ? args.map((email) => ({ endpoint: `https://push.example/${email}`, p256dh: pushKeys.p256dh, auth: pushKeys.auth })) : [] }),
    first: async () => (sql.startsWith('SELECT trip, state') && stored ? { trip: JSON.stringify(stored.trip), state: JSON.stringify(stored.state) } : null),
    run: async () => { if (sql.startsWith('INSERT OR REPLACE INTO trips')) saved = { trip: JSON.parse(args[1]), state: JSON.parse(args[2]) }; },
  });
  vi.stubGlobal('fetch', vi.fn(async (url) => { pushedTo.push(new URL(url).pathname.slice(1)); return new Response(''); }));
  const env = { DB: { prepare: (sql) => statement(sql) }, VAPID_PRIVATE: pushKeys.vapid, VAPID_PUBLIC: 'public', SESSION_SECRET: 'secret' };
  const request = new Request('https://monitor.example/trip', { method: 'PUT', headers: { Authorization: `Bearer ${await sessionFor('me@example.org')}` }, body: JSON.stringify({ trip: next }) });
  expect((await worker.fetch(request, env, {})).status).toBe(200);
  return { ...saved, pushedTo };
}

it('sends nothing to a contact invited before departure', async () => {
  expect((await putTripAt(-10, trip)).pushedTo).toEqual([]);
});

it('tells only the contact invited during the ride, once', async () => {
  const both = { ...trip, invite: ['friend@example.org', 'late@example.org'] };
  const first = await putTripAt(5, both, { trip, state: onTheWay });
  expect(first.pushedTo).toEqual(['late@example.org']);
  expect((await putTripAt(6, both, first)).pushedTo).toEqual([]);
});

it('tells the contacts about the arrival when the app starts the return before the cron saw it', async () => {
  const back = { ...trip, stopId: id(4), line: '9', plan: hhmm(110), ts: DEP + 110 * 60, dest: { id: id(1), name: 'Halt 1' }, ret: true, legs: null };
  const started = await putTripAt(96, back, { trip, state: onTheWay });
  expect(started.pushedTo).toEqual(['friend@example.org']);
  expect((await putTripAt(97, back, started)).pushedTo).toEqual([]);
  expect((await putTripAt(97, back, { trip, state: { ...onTheWay, arrived: true, done: true } })).pushedTo).toEqual([]);
});
