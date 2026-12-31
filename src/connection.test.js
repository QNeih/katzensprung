import { describe, expect, it } from 'vitest';
import { findConnection, followConnection, inTurn, legsOfRoute, mergeSeen, sightAtPick, sightDeparture } from './connection.js';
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

describe('findConnection with a very late ride', () => {
  const at = (min) => T + min * 60;
  const halt = (id, min, delay) => ({ id, name: id, plan: at(min), rt: delay == null ? null : at(min + delay) });
  const late = (delay) => ({ legs: [{ type: 'ride', line: '132', direction: 'X', stops: [halt('A', 0, delay), halt('M', 20, delay), halt('B', 42, delay)] }] });
  const trip = { stopId: 'A', line: '132', plan: hhmmBerlin(T), ts: T, dest: { id: 'B' }, legs: legsOfRoute(late(null)) };
  const seenAt = async (min, delay) => (await findConnection(async () => [late(delay)], trip, T - 300, { now: at(min) })).seen;
  const calls = [];
  const lacking = async (q) => { calls.push(q.t); return []; };
  const onlyAround = (min, route) => async (q) => { calls.push(q.t); return q.t === at(min) - 60 ? [route] : []; };
  const check = (search, seen, min) => { calls.length = 0; return findConnection(search, trip, T - 300, { seen, now: at(min) }); };
  const timesOf = (found) => found.route.legs[0].stops.map((s) => s.rt);

  it('keeps it running on the last known delay with one extra search', async () => {
    const seen = await seenAt(10, 25);
    const found = await check(lacking, seen, 69);
    expect(found).toMatchObject({ running: true, live: true, gone: false, seen });
    expect(timesOf(found)).toEqual([at(25), at(45), at(67)]);
    expect(calls).toEqual([at(0) - 60, at(0) - 60, at(25) - 60]);
  });

  it('counts it as gone 60 minutes after it was last seen', async () => {
    const found = await check(lacking, await seenAt(10, 25), 70);
    expect(found).toMatchObject({ running: false, live: false, gone: true });
  });

  it('uses the live times when the extra search finds it', async () => {
    const found = await check(onlyAround(25, late(31)), await seenAt(10, 25), 80);
    expect(found).toMatchObject({ running: true, live: true, gone: false });
    expect(timesOf(found)).toEqual([at(31), at(51), at(73)]);
    expect(found.seen[0].at).toBe(at(80));
  });

  it('counts a ride last seen on time as gone at once, without an extra search', async () => {
    const seen = await seenAt(10, 9);
    expect(seen).toBeUndefined();
    const found = await check(lacking, seen, 11);
    expect(found.gone).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('forgets the delay when the ride is seen less than 10 minutes late again', async () => {
    const found = await check(async () => [late(5)], await seenAt(10, 25), 20);
    expect(found.seen).toBeUndefined();
  });

  it('keeps the last known delay when the ride is seen without a live time', async () => {
    const seen = await seenAt(10, 25);
    const without = await check(async () => [late(null)], seen, 40);
    expect(without.seen[0].at).toBe(at(40));
    expect(seen[0].at).toBe(at(10));
    expect(timesOf(await check(lacking, without.seen, 99))).toEqual([at(25), at(45), at(67)]);
  });

  it('keeps it running when the extra search fails', async () => {
    let n = 0;
    const search = async () => { if (++n === 3) throw new Error('timeout'); return []; };
    expect(await check(search, await seenAt(10, 25), 30)).toMatchObject({ running: true, gone: false });
  });

  it('stays unclear without an extra search when the first search of the leg fails', async () => {
    const seen = await seenAt(10, 25);
    let n = 0;
    const found = await check(async () => { n++; throw new Error('timeout'); }, seen, 30);
    expect(found).toMatchObject({ running: false, live: false, gone: false, seen });
    expect(n).toBe(2);
  });

  it('never uses the delay of another destination', async () => {
    const elsewhere = { ...trip, dest: { id: 'M' }, legs: [{ ...trip.legs[0], to: { id: 'M', name: 'M' }, arr: at(20) }] };
    const found = await findConnection(lacking, elsewhere, T - 300, { seen: await seenAt(10, 25), now: at(20) });
    expect(found).toMatchObject({ gone: true, seen: undefined });
  });

  it('fills the missing live times with the last known delay when the whole search finds it without any', async () => {
    const walk = { type: 'walk', minutes: 3, stops: [] };
    const found = await check(async () => [{ legs: [walk, ...late(null).legs] }], await seenAt(10, 25), 40);
    expect(found.route.legs[0]).toEqual(walk);
    expect(found.route.legs[1].stops.map((s) => s.rt)).toEqual([at(25), at(45), at(67)]);
  });

  it('fills the missing live times with the last known delay when the search of its leg finds it without any', async () => {
    const found = await check(onlyAround(25, late(null)), await seenAt(10, 25), 40);
    expect(timesOf(found)).toEqual([at(25), at(45), at(67)]);
  });

  it('fills stops without a live time with the delay the ride shows now', async () => {
    const partly = { legs: [{ ...late(31).legs[0], stops: [halt('A', 0, 31), halt('M', 20), halt('B', 42)] }] };
    expect(timesOf(await check(async () => [partly], await seenAt(10, 25), 40))).toEqual([at(31), at(51), at(73)]);
  });

  it('adds no live times to a ride without a record', async () => {
    expect(timesOf(await check(async () => [late(null)], undefined, 40))).toEqual([null, null, null]);
  });

  it('keeps an earlier leg after its 60 minutes once its last known arrival has passed, but not before', async () => {
    const onward = { legs: [{ type: 'ride', line: '7', direction: 'X', stops: [halt('B', 80, 0), halt('C', 140, 0)] }] };
    const both = { ...trip, dest: { id: 'C' }, legs: legsOfRoute({ legs: [...late(null).legs, ...onward.legs] }) };
    const search = async ({ from }) => (from === 'B' ? [onward] : []);
    const checkBoth = async (seenMin, min) => findConnection(search, both, T - 300, { seen: await seenAt(seenMin, 25), now: at(min) });
    expect(await checkBoth(30, 138)).toMatchObject({ running: true, gone: false });
    expect(await checkBoth(5, 66)).toMatchObject({ running: false, gone: true });
  });

  it('keeps a first sighting from the departure time of a very late ride only', async () => {
    const seen = sightDeparture(undefined, trip, at(25), at(10));
    expect(timesOf(await check(lacking, seen, 30))).toEqual([at(25), at(67)]);
    expect(sightDeparture(seen, trip, at(9), at(12))).toBeUndefined();
    expect(sightDeparture(seen, { ...trip, legs: null }, at(9), at(12))).toBe(seen);
  });

  it('takes the departure at pick time as the first sighting', () => {
    const picked = { ...trip, ts: at(25), selectedAt: at(10) };
    expect(sightAtPick(picked)).toEqual(sightDeparture(undefined, picked, at(25), at(10)));
  });
});

describe('mergeSeen', () => {
  const trip = { selectedAt: T, dest: { id: 'B' } };
  const own = { 0: { at: 10, ride: 'own' }, 1: { at: 30, ride: 'own' } };
  const seen = { 0: { at: 20, ride: 'worker' }, 1: { at: 20, ride: 'worker' }, 2: { at: 5, ride: 'worker' } };

  it('takes the later record per leg', () => {
    expect(mergeSeen(own, trip, { trip, state: { seen } })).toEqual({ 0: seen[0], 1: own[1], 2: seen[2] });
  });

  it('works when only one side has records', () => {
    expect(mergeSeen(undefined, trip, { trip, state: { seen } })).toEqual(seen);
    expect(mergeSeen(own, trip, { trip, state: {} })).toEqual(own);
    expect(mergeSeen(undefined, trip, { trip, state: {} })).toBeUndefined();
  });

  it('ignores the records of another trip or destination, and a missing answer', () => {
    expect(mergeSeen(own, trip, { trip: { ...trip, selectedAt: T + 1 }, state: { seen } })).toBe(own);
    expect(mergeSeen(own, trip, { trip: { ...trip, dest: null }, state: { seen } })).toBe(own);
    expect(mergeSeen(own, trip, { trip: null, state: null })).toBe(own);
    expect(mergeSeen(own, trip, null)).toBe(own);
  });
});

describe('inTurn', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const heldCheck = (log, name) => {
    let end;
    const held = new Promise((resolve, reject) => { end = { resolve, reject }; });
    return { check: () => { log.push(name); return held; }, ...end };
  };

  it('starts a check only after the one before it ended, and only the newest of those that waited', async () => {
    const log = [], run = inTurn(), first = heldCheck(log, 'first');
    run(first.check);
    run(async () => log.push('second'));
    run(async () => log.push('third'));
    await settle();
    expect(log).toEqual(['first']);
    first.resolve();
    await settle();
    expect(log).toEqual(['first', 'third']);
  });

  it('goes on after a check that failed', async () => {
    const log = [], run = inTurn(), first = heldCheck(log, 'first');
    const failed = expect(run(first.check)).rejects.toThrow('timeout');
    run(async () => log.push('second'));
    first.reject(new Error('timeout'));
    await failed;
    await settle();
    expect(log).toEqual(['first', 'second']);
  });
});
