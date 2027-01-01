import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { parseRoutes } from './worker.js';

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

const timeHtml = (min, delay) => (delay
  ? `<span class="delayed" title="verspätet">${hhmm(min + delay)}</span><span class="scheduled-time">(${hhmm(min)})</span>`
  : `<span class="punctual" title="pünktlich">${hhmm(min)}</span>`);
const stopHtml = ([n, min, delay]) => `<div class="segment"><a href="/his/haltestelle/${id(n)}"><strong>Halt ${n}</strong>, Köln</a><div class="times">${timeHtml(min, delay)}</div></div>`;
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

const ME = 'me@example.org', FRIEND = 'friend@example.org', LATE = 'late@example.org';
const PHONES = { android: 'https://push.example/', iphone: 'https://web.push.apple.com/' };

function makeWorld({ stored = null, state = {}, phone = 'android' } = {}) {
  const world = { row: stored && { owner: ME, trip: JSON.stringify(stored), state: JSON.stringify(state) }, pushedTo: [], board: null, onSearch: null, searchPage: () => new Response('', { status: 503 }) };
  const query = (sql, args) => {
    const { row } = world;
    if (sql.startsWith('SELECT c.email')) return { results: args.slice(1).map((email) => ({ email })) };
    if (sql.startsWith('SELECT 1 FROM contacts')) return { results: [{}] };
    if (sql.startsWith('SELECT id FROM monitors')) return { results: world.board ? [{ id: '0'.repeat(32) }] : [] };
    if (sql.startsWith('SELECT endpoint')) return { results: args.map((email) => ({ endpoint: PHONES[phone] + email, p256dh: pushKeys.p256dh, auth: pushKeys.auth })) };
    if (/^SELECT [^]* FROM trips/.test(sql)) return { results: row ? [{ ...row }] : [] };
    if (sql.startsWith('INSERT OR IGNORE INTO trips')) {
      if (row) return { meta: { changes: 0 } };
      world.row = { trip: args[0], state: args[1], owner: args[3] };
      return { meta: { changes: 1 } };
    }
    if (sql === 'DELETE FROM trips WHERE owner = ?') {
      world.row = null;
      return { meta: { changes: 1 } };
    }
    if (/^(UPDATE|DELETE FROM) trips/.test(sql)) {
      const [trip, saved] = args.slice(-2);
      if (!row || row.trip !== trip || row.state !== saved) return { meta: { changes: 0 } };
      world.row = sql.startsWith('DELETE') ? null : { ...row, trip: args[0], state: args[1] };
      return { meta: { changes: 1 } };
    }
    return { results: [] };
  };
  const statement = (sql, args = []) => ({
    bind: (...bound) => statement(sql, bound),
    all: async () => query(sql, args),
    first: async () => query(sql, args).results[0] || null,
    run: async () => query(sql, args),
  });
  const env = { DB: { prepare: (sql) => statement(sql) }, VAPID_PRIVATE: pushKeys.vapid, VAPID_PUBLIC: 'public', SESSION_SECRET: 'secret' };
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const u = new URL(url);
    if (Object.values(PHONES).includes(`${u.origin}/`)) { world.pushedTo.push(u.pathname.slice(1)); return new Response(''); }
    if (u.searchParams.get('eID') === 'tx_vrsinfo_departuremonitor') return new Response(JSON.stringify({ events: world.board }));
    const during = world.onSearch;
    world.onSearch = null;
    if (during) await during();
    const q = (name) => u.searchParams.get(`tx_vrsinfo_pi_connection[${name}]`);
    return world.searchPage(q('originId'), q('destinationId'), q('time'));
  }));
  const run = async (min, request) => {
    vi.setSystemTime((DEP + min * 60) * 1000);
    const from = world.pushedTo.length;
    expect((await worker.fetch(request, env, {})).status).toBe(200);
    return world.pushedTo.slice(from);
  };
  world.tick = (min) => run(min, new Request('https://monitor.example/tick', { method: 'POST' }));
  world.put = async (min, next) => run(min, new Request('https://monitor.example/trip', { method: 'PUT', headers: { Authorization: `Bearer ${await sessionFor(ME)}` }, body: JSON.stringify({ trip: next }) }));
  world.del = async (min) => run(min, new Request('https://monitor.example/trip', { method: 'DELETE', headers: { Authorization: `Bearer ${await sessionFor(ME)}` } }));
  world.get = async (min, path, email) => {
    vi.setSystemTime((DEP + min * 60) * 1000);
    const response = await worker.fetch(new Request(`https://monitor.example${path}`, { headers: { Authorization: `Bearer ${await sessionFor(email)}` } }), env, {});
    return response.json();
  };
  world.state = () => world.row && JSON.parse(world.row.state);
  world.trip = () => world.row && JSON.parse(world.row.trip);
  return world;
}

async function runCronAt(min, state, searchPage) {
  const world = makeWorld({ stored: trip, state });
  world.searchPage = searchPage;
  const pushedTo = await world.tick(min);
  return { state: world.state(), pushedTo };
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

const both = { ...trip, invite: [FRIEND, LATE] };
const back = { stopId: id(4), stopName: 'Halt 4', line: '9', direction: 'X', plan: hhmm(110), ts: DEP + 110 * 60, legs: null };
const wayBack = { ...trip, ...back, dest: { id: id(1), name: 'Halt 1' }, ret: true };
const BACK_RIDE = ride('9', [4, 110], [5, 125], [1, 130]);
const searchBothWays = (from, to) => (from === id(4) ? new Response(page(BACK_RIDE)) : onlyPerLeg(from, to));

it('counts down on Android every minute from 10 minutes', async () => {
  const world = makeWorld();
  expect(await world.put(-30, trip)).toEqual([]);
  expect(await world.tick(-11)).toEqual([]);
  expect(await world.tick(-10)).toEqual([ME]);
  expect(await world.tick(-9)).toEqual([ME]);
});

it('sends an iPhone one countdown message, at 5 minutes', async () => {
  const world = makeWorld({ phone: 'iphone' });
  await world.put(-30, trip);
  const minutes = [];
  for (let min = -12; min < 0; min++) if ((await world.tick(min)).length) minutes.push(min);
  expect(minutes).toEqual([-5]);
});

it('sends nothing to a contact invited before departure', async () => {
  expect(await makeWorld().put(-30, trip)).toEqual([]);
});

it('tells the contacts about the departure of a trip without destination', async () => {
  const open = { ...trip, dest: null, legs: null };
  const world = makeWorld({ stored: open });
  expect((await world.tick(0)).filter((to) => to !== ME)).toEqual([FRIEND]);
  expect(await world.tick(1)).toEqual([]);
});

it('tells only the contact invited during the ride, once', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  expect(await world.put(5, both)).toEqual([LATE]);
  expect(await world.put(6, both)).toEqual([]);
});

it('tells contacts once about a tram picked while already on it, without the change that is behind', async () => {
  const world = makeWorld();
  world.searchPage = onlyPerLeg;
  const picked = { ...trip, selectedAt: DEP + 60 * 60 };
  expect(await world.put(60, picked)).toEqual([]);
  expect((await world.tick(61)).filter((to) => to === FRIEND)).toEqual([FRIEND]);
  expect(world.state()).toMatchObject({ departed: true, dep: DEP, toldDeparture: true, transfers: { [`${id(2)}|0`]: true } });
  expect(await world.tick(62)).toEqual([]);
});

it('tells a contact invited while the cron is running only once', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  world.searchPage = onlyPerLeg;
  world.onSearch = () => world.put(5, both);
  expect(await world.tick(5)).toEqual([LATE]);
  expect(await world.tick(6)).toEqual([]);
});

it('keeps a destination changed while the cron is running', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  world.searchPage = onlyPerLeg;
  world.onSearch = () => world.put(5, { ...trip, dest: { id: id(9), name: 'Halt 9' }, legs: null });
  expect((await world.tick(5)).filter((to) => to === FRIEND)).toEqual([]);
  expect(world.trip().dest.id).toBe(id(9));
  expect(world.state().told).toEqual({ [FRIEND]: world.state().arrival });
});

it('starts the ride messages over after a change of destination', async () => {
  const world = makeWorld({ stored: trip, state: { ...onTheWay, soon: true, arrived: true, done: true, transfers: { x: true } } });
  await world.put(5, { ...trip, dest: { id: id(9), name: 'Halt 9' }, legs: null });
  expect(world.state()).toMatchObject({ arrival: null, transfers: {}, soon: false, arrived: false, done: false });
});

it('sends the contacts exactly three messages for a round trip', async () => {
  const world = makeWorld();
  world.searchPage = searchBothWays;
  await world.put(-30, { ...trip, back });
  const told = [];
  for (let min = -12; min <= 135; min++) for (const to of await world.tick(min)) if (to === FRIEND) told.push(min);
  expect(told).toEqual([0, 96, 130]);
  expect(world.row).toBeNull();
});

it('tells the contacts about the arrival when the app starts the return before the cron saw it', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  expect(await world.put(96, { ...wayBack, selectedAt: DEP + 96 * 60 })).toEqual([FRIEND]);
  expect(await world.put(97, { ...wayBack, selectedAt: DEP + 96 * 60 })).toEqual([]);
});

it('does not repeat the arrival when the cron already told it or is running', async () => {
  const told = makeWorld({ stored: trip, state: { ...onTheWay, arrived: true, done: true } });
  expect(await told.put(97, wayBack)).toEqual([]);
  const world = makeWorld({ stored: trip, state: { ...onTheWay, transfers: { [`${id(2)}|0`]: true, [`${id(3)}|1`]: true }, soon: true } });
  world.searchPage = searchBothWays;
  world.onSearch = () => world.put(96, wayBack);
  expect((await world.tick(96)).filter((to) => to === FRIEND)).toEqual([FRIEND]);
  expect(world.trip().ret).toBe(true);
  expect(world.state().done).toBeFalsy();
});

it('does not announce an arrival the app assumes before the known arrival time', async () => {
  expect(await makeWorld({ stored: trip, state: onTheWay }).put(86, wayBack)).toEqual([]);
});

it('tells the contacts about the departure only once when the end of a trip is taken back', async () => {
  const world = makeWorld();
  world.searchPage = onlyPerLeg;
  await world.put(-30, trip);
  expect((await world.tick(0)).filter((to) => to === FRIEND)).toEqual([FRIEND]);
  await world.del(1);
  expect(await world.put(1, trip)).toEqual([]);
  expect((await world.tick(2)).filter((to) => to === FRIEND)).toEqual([]);
});

it('does not repeat transfer and exit messages after the end of a trip is taken back', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  world.searchPage = onlyPerLeg;
  expect(await world.tick(40)).toEqual([ME]);
  await world.del(41);
  await world.put(41, trip);
  expect(await world.tick(42)).toEqual([]);
  expect(await world.tick(79)).toEqual([ME]);
  expect(await world.tick(95)).toEqual([ME]);
  await world.del(95);
  await world.put(95, trip);
  expect(await world.tick(95)).toEqual([]);
});

it('sends nothing for an ended trip and closes the countdown once', async () => {
  const world = makeWorld();
  world.searchPage = onlyPerLeg;
  await world.put(-30, trip);
  expect(await world.del(-9)).toEqual([ME]);
  expect(await world.del(-9)).toEqual([]);
  for (const min of [-8, -5, 0]) expect(await world.tick(min)).toEqual([]);
});

it('removes an ended trip after 10 minutes, counted from the first end', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  await world.del(5);
  await world.del(14);
  await world.tick(15);
  expect(world.row).not.toBeNull();
  await world.tick(16);
  expect(world.row).toBeNull();
});

it('sends the start message of a different trip picked after ending one', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  await world.del(5);
  expect(await world.put(6, { ...trip, plan: hhmm(10), ts: DEP + 10 * 60, selectedAt: DEP + 6 * 60, dest: null, legs: null })).toEqual([]);
  expect((await world.tick(10)).filter((to) => to === FRIEND)).toEqual([FRIEND]);
});

it('does not announce the arrival of an ended trip when the return is started', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  await world.del(95);
  expect(await world.put(96, { ...wayBack, selectedAt: DEP + 96 * 60 })).toEqual([]);
});

it('hides an ended trip from the owner and from invited contacts', async () => {
  const world = makeWorld({ stored: trip, state: onTheWay });
  world.searchPage = onlyPerLeg;
  expect((await world.get(5, '/following', FRIEND)).trips).toHaveLength(1);
  await world.del(5);
  expect((await world.get(5, '/following', FRIEND)).trips).toEqual([]);
  expect((await world.get(5, `/follow?owner=${ME}`, FRIEND)).trip).toBeNull();
  expect((await world.get(5, '/trip', ME)).trip).toBeNull();
});

it('keeps a trip ended while the cron is running', async () => {
  const world = makeWorld({ stored: trip, state: { dep: DEP, departed: true } });
  world.searchPage = onlyPerLeg;
  world.onSearch = () => world.del(5);
  expect(await world.tick(5)).toEqual([]);
  expect(world.state()).toMatchObject({ ended: DEP + 5 * 60 });
});

const direct = { ...trip, dest: { id: id(2), name: 'Halt 2' }, legs: [trip.legs[0]] };
const lacking = () => new Response(page(OTHER));
const onBoard = (delay) => ({
  line: { number: '132', direction: 'X' },
  departure: { timetable: hhmm(0), estimate: hhmm(delay), timestamp: DEP + delay * 60 },
});

async function sentByMinute(world, from, to, before = () => {}) {
  const sent = { [ME]: [], [FRIEND]: [] };
  for (let min = from; min <= to; min++) {
    before(min);
    for (const who of await world.tick(min)) sent[who].push(min);
  }
  return sent;
}

it('keeps a ride last seen 25 minutes late on the departure board running when every search lacks it', async () => {
  const world = makeWorld({ stored: direct });
  world.searchPage = lacking;
  const sent = await sentByMinute(world, -5, 66, (min) => { world.board = min < 20 ? [onBoard(25)] : []; });
  expect(sent[FRIEND]).toEqual([25]);
  expect(sent[ME].filter((min) => min > 25)).toEqual([65]);
  expect(world.state()).toMatchObject({ toldDeparture: true, arrival: DEP + 67 * 60, soon: true });
});

it('keeps a ride last seen late in the connection search running for the contacts and the exit message', async () => {
  const world = makeWorld({ stored: direct });
  const delayed = () => new Response(page(ride('132', [1, 0, 25], [11, 40, 25], [2, 42, 25])));
  const sent = await sentByMinute(world, 1, 68, (min) => { world.searchPage = min <= 30 ? delayed : lacking; });
  expect(sent).toEqual({ [ME]: [1, 65], [FRIEND]: [1, 67] });
  expect(world.state()).toMatchObject({ arrived: true, done: true });
});

it('sends the exit message of the next leg after the very late first leg was unseen for over 60 minutes', async () => {
  const onward = ride('7', [2, 80], [12, 138], [3, 140]);
  const leg = { ...trip.legs[1], dep: DEP + 80 * 60, arr: DEP + 140 * 60 };
  const world = makeWorld({ stored: { ...trip, dest: { id: id(3), name: 'Halt 3' }, legs: [trip.legs[0], leg] } });
  const firstLeg = page(ride('132', [1, 0, 25], [11, 40, 25], [2, 42, 25]));
  const sent = await sentByMinute(world, 1, 141, (min) => {
    world.searchPage = (from, to) => {
      if (from === id(2)) return new Response(page(onward));
      return to === id(2) && min <= 30 ? new Response(firstLeg) : lacking();
    };
  });
  expect(sent).toEqual({ [ME]: [1, 65, 138], [FRIEND]: [1, 140] });
});

it('does not tell the contacts an early arrival when a very late ride is listed again without live times', async () => {
  const world = makeWorld({ stored: direct });
  const listed = (delay, name = 'punctual') => () => new Response(page(ride('132', [1, 0, delay], [11, 40, delay], [2, 42, delay])).replaceAll('class="punctual" title="pünktlich"', `class="${name}" title=""`));
  const sent = await sentByMinute(world, 1, 68, (min) => { world.searchPage = min <= 30 ? listed(25) : listed(0, 'planned'); });
  expect(sent).toEqual({ [ME]: [1, 65], [FRIEND]: [1, 67] });
});

describe('a ride planned at 23:50 that runs 25 minutes late', () => {
  const night = 410;
  const afterMidnight = (min) => DEP + (night + min) * 60;
  const html = page(ride('132', [1, night, 25], [11, night + 40, 25], [2, night + 42, 25]));
  const expected = [0, 40, 42].map((min) => ({ plan: afterMidnight(min), rt: afterMidnight(min + 25) }));
  const timesOf = (routes) => routes[0].legs[0].stops.map(({ plan, rt }) => ({ plan, rt }));

  it('gets the right days from a search before midnight', () => {
    expect(timesOf(parseRoutes(html, '22.12.2026', afterMidnight(-1)))).toEqual(expected);
  });

  it('gets the right days from a search after midnight', () => {
    expect(timesOf(parseRoutes(html, '23.12.2026', afterMidnight(24)))).toEqual(expected);
  });

  it('keeps a stop without a live time on the day before when the stop before it shows a time after midnight', () => {
    const partly = page(ride('132', [1, night, 25], [11, night + 5], [2, night + 42, 25]));
    expect(timesOf(parseRoutes(partly, '23.12.2026', afterMidnight(24))).map(({ plan }) => plan)).toEqual([0, 5, 42].map(afterMidnight));
  });

  it('sends the exit message and arrives at the late times', async () => {
    const leg = { ...trip.legs[0], dep: afterMidnight(0), arr: afterMidnight(42) };
    const world = makeWorld({ stored: { ...direct, plan: hhmm(night), ts: leg.dep, selectedAt: leg.dep - 600, legs: [leg] } });
    const sent = await sentByMinute(world, night + 1, night + 68, (min) => {
      const listedAt = min <= night + 20 ? '23:49' : '00:14';
      world.searchPage = (from, to, time) => (time === listedAt ? new Response(html) : lacking());
    });
    expect(sent).toEqual({ [ME]: [night + 1, night + 65], [FRIEND]: [night + 1, night + 67] });
    expect(world.state()).toMatchObject({ arrival: afterMidnight(67), arrived: true, done: true });
  });
});
