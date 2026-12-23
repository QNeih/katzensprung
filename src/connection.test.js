import { describe, expect, it } from 'vitest';
import { findConnection, followConnection, legsOfRoute } from './connection.js';
import depOnly from './fixtures/connection-depOnly.json';
import gone from './fixtures/connection-gone.json';
import legsOnly from './fixtures/connection-legsOnly.json';

const T = Date.UTC(2026, 11, 15, 8, 0) / 1000;
const stop = (id, min, rt = null) => ({ id, name: `Halt ${id}`, place: 'Köln', platform: null, plan: T + min * 60, rt: rt == null ? null : T + rt * 60 });
const ride = (line, direction, ...stops) => ({ type: 'ride', line, direction, product: 'Bahn', stops });
const oneTransfer = (delay = 0) => ({
  legs: [
    ride('5', 'Ossendorf', stop('de:05315:1', 0, delay || null), stop('de:05315:2', 10, delay || null)),
    ride('13', 'Sülz', stop('de:05315:2', 14), stop('de:05315:3', 25)),
  ],
});
const twoTransfers = {
  legs: [
    ride('5', 'Ossendorf', stop('de:05315:1', 0), stop('de:05315:4', 6)),
    ride('9', 'Zoo', stop('de:05315:4', 8), stop('de:05315:5', 15)),
    ride('13', 'Sülz', stop('de:05315:5', 18), stop('de:05315:3', 30)),
  ],
};
const picked = () => ({
  stopId: 'de:05315:1', line: '5', plan: '08:00', ts: T,
  dest: { id: 'de:05315:3', name: 'Ziel' }, legs: legsOfRoute(oneTransfer()),
});

const legacy = () => ({ stopId: 'de:05315:1', line: '5', plan: hhmmBerlin(T), ts: T, dest: { id: 'de:05315:3', name: 'Ziel' } });

describe('followConnection', () => {
  it('never swaps a picked one-transfer connection for another one', () => {
    const r = followConnection([twoTransfers, oneTransfer()], picked());
    expect(r.running).toBe(true);
    expect(r.route.legs).toHaveLength(2);
    expect(r.route.legs[1].line).toBe('13');
  });

  it('follows the picked connection with live times', () => {
    const r = followConnection([oneTransfer(3)], picked());
    expect(r.running).toBe(true);
    expect(r.route.legs[0].stops[0].rt).toBe(T + 180);
  });

  it('keeps the stored connection and marks it not running when live data lacks it', () => {
    const r = followConnection([twoTransfers], picked());
    expect(r.running).toBe(false);
    expect(r.route.legs.map((l) => l.line)).toEqual(['5', '13']);
    expect(r.route.legs[1].stops.map((s) => s.id)).toEqual(['de:05315:2', 'de:05315:3']);
  });

  it('matches trips stored before legs existed by their first ride', () => {
    const r = followConnection([twoTransfers], legacy());
    expect(r).toMatchObject({ running: true, live: true });
  });

  it('lets trips without stored legs fall back to the next ride', () => {
    const other = { legs: [ride('7', 'X', stop('de:05315:1', 5), stop('de:05315:3', 14))] };
    const r = followConnection([other], legacy());
    expect(r).toMatchObject({ running: false, live: true });
    expect(r.route).toBe(other);
  });

  it('returns no route for a legs-free trip when nothing is found', () => {
    expect(followConnection([], legacy())).toEqual({ route: null, running: false, live: false });
  });

  it('never falls back for trips with stored legs', () => {
    const other = { legs: [ride('7', 'X', stop('de:05315:1', 5), stop('de:05315:3', 14))] };
    const r = followConnection([other], picked());
    expect(r).toMatchObject({ running: false, live: false });
    expect(r.route.legs.map((l) => l.line)).toEqual(['5', '13']);
  });
});

function hhmmBerlin(ts) {
  return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(ts * 1000));
}

describe('findConnection with recorded VRS answers', () => {
  const recorded = (fx) => async ({ from = fx.trip.stopId, to = fx.trip.dest.id, t }) => {
    const key = `${from}|${to}|${t}`;
    if (!fx.queries[key]) throw new Error(`unrecorded query ${key}`);
    return fx.queries[key];
  };
  const fiveMinutesBefore = (fx) => fx.trip.legs[0].dep - 300;

  it('finds a picked ride that the search from five minutes before the departure did not return', async () => {
    const old = await recorded(depOnly)({ t: fiveMinutesBefore(depOnly) });
    expect(followConnection(old, depOnly.trip).running).toBe(false);
    const r = await findConnection(recorded(depOnly), depOnly.trip, fiveMinutesBefore(depOnly));
    expect(r).toMatchObject({ running: true, live: true, gone: false });
  });

  it('finds a picked multi-leg connection by its legs when the whole search does not return it', async () => {
    const whole = await recorded(legsOnly)({ t: legsOnly.trip.legs[0].dep - 60 });
    expect(followConnection(whole, legsOnly.trip).running).toBe(false);
    const r = await findConnection(recorded(legsOnly), legsOnly.trip, fiveMinutesBefore(legsOnly));
    expect(r).toMatchObject({ running: true, live: true, gone: false });
    expect(legsOfRoute(r.route)).toEqual(legsOnly.trip.legs);
  });

  it('reports a ride that its own search does not return as gone and keeps the stored one', async () => {
    const r = await findConnection(recorded(gone), gone.trip, fiveMinutesBefore(gone));
    expect(r).toMatchObject({ running: false, live: false, gone: true });
    expect(legsOfRoute(r.route)).toEqual(gone.trip.legs);
  });

  it('uses one search for a trip without stored legs', async () => {
    const calls = [];
    const trip = { stopId: 'de:05315:1', line: '5', plan: '08:00', ts: T, dest: { id: 'de:05315:3' } };
    await findConnection(async (q) => { calls.push(q); return [oneTransfer()]; }, trip, T - 300);
    expect(calls).toEqual([{ t: T - 300 }]);
  });
});

describe('findConnection by legs', () => {
  const at = (id, min) => ({ id, name: id, plan: T + min * 60, rt: null });
  const leg = (line, from, to, dep, arr) => ({ type: 'ride', line, direction: 'X', stops: [at(from, dep), at(to, arr)] });
  const threeLegs = { legs: [leg('132', 'A', 'B', 0, 42), leg('7', 'B', 'C', 54, 80), leg('117', 'C', 'D', 93, 96)] };
  const other = { legs: [leg('9', 'A', 'D', 5, 110)] };
  const trip = { stopId: 'A', line: '132', plan: hhmmBerlin(T), ts: T, dest: { id: 'D' }, legs: legsOfRoute(threeLegs) };
  const legSearch = (legs) => async ({ from = 'A', to = 'D' }) => {
    const found = legs.find((l) => l.stops[0].id === from && l.stops.at(-1).id === to);
    return found ? [{ legs: [found] }] : [other];
  };
  const linesOf = (found) => found.route.legs.map((l) => l.line);

  it('keeps a three-leg trip running when only the searches per leg return its rides', async () => {
    const found = await findConnection(legSearch(threeLegs.legs), trip, T - 300);
    expect(found).toMatchObject({ running: true, live: true, gone: false });
    expect(linesOf(found)).toEqual(['132', '7', '117']);
  });

  it('reports a trip as gone when every search answers and one leg is missing', async () => {
    const found = await findConnection(legSearch(threeLegs.legs.slice(0, 2)), trip, T - 300);
    expect(found).toMatchObject({ running: false, live: false, gone: true });
    expect(linesOf(found)).toEqual(['132', '7', '117']);
  });

  it('does not report a trip as gone when a search failed', async () => {
    let calls = 0;
    const search = async () => { if (calls++) throw new Error('timeout'); return [other]; };
    const found = await findConnection(search, trip, T - 300);
    expect(found).toMatchObject({ running: false, live: false, gone: false });
    expect(linesOf(found)).toEqual(['132', '7', '117']);
  });

  it('finds the trip by its legs when the search for the whole connection failed', async () => {
    const byLeg = legSearch(threeLegs.legs);
    const search = async (q) => { if (!q.from) throw new Error('timeout'); return byLeg(q); };
    expect(await findConnection(search, trip, T - 300)).toMatchObject({ running: true, live: true, gone: false });
  });

  it('reports a trip as gone when one leg is missing and the search for another failed', async () => {
    const byLeg = legSearch(threeLegs.legs.slice(0, 2));
    const search = async (q) => { if (q.from === 'B') throw new Error('timeout'); return byLeg(q); };
    expect(await findConnection(search, trip, T - 300)).toMatchObject({ running: false, gone: true });
  });

  it('needs at most four searches for three legs and one when the whole search returns the trip', async () => {
    const calls = [];
    const counted = (search) => async (q) => { calls.push(q); return search(q); };
    await findConnection(counted(legSearch(threeLegs.legs)), trip, T - 300);
    expect(calls).toHaveLength(4);
    calls.length = 0;
    await findConnection(counted(async () => [threeLegs]), trip, T - 300);
    expect(calls).toHaveLength(1);
  });
});
