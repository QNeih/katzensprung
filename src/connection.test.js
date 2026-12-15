import { describe, expect, it } from 'vitest';
import { findConnection, followConnection, legsOfRoute } from './connection.js';
import arrOnly from './fixtures/connection-arrOnly.json';
import depOnly from './fixtures/connection-depOnly.json';
import gone from './fixtures/connection-gone.json';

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
  const recorded = (fx) => async ({ t, arr }) => {
    const hit = fx.queries[`${t}|${arr ? 1 : 0}`];
    if (!hit) throw new Error(`unrecorded query ${t}|${arr ? 1 : 0}`);
    return hit;
  };
  const oldSearchTs = (fx) => Number(Object.keys(fx.queries).find((k) => k.endsWith('|0') && Number(k.split('|')[0]) < fx.trip.legs[0].dep - 60 - 100).split('|')[0]);

  it('finds a picked ride that the search from five minutes before the departure did not return', async () => {
    const old = depOnly.queries[`${oldSearchTs(depOnly)}|0`];
    expect(followConnection(old, depOnly.trip).running).toBe(false);
    const r = await findConnection(recorded(depOnly), depOnly.trip, oldSearchTs(depOnly));
    expect(r.running).toBe(true);
    expect(r.live).toBe(true);
  });

  it('finds a picked multi-leg connection that only an arrive-by search returns', async () => {
    const r = await findConnection(recorded(arrOnly), arrOnly.trip, oldSearchTs(arrOnly));
    expect(r.running).toBe(true);
    expect(r.route.legs.map((l) => l.line)).toEqual(arrOnly.trip.legs.map((l) => l.line));
  });

  it('reports a connection that no search returns as gone and keeps the stored one', async () => {
    const r = await findConnection(recorded(gone), gone.trip, oldSearchTs(gone));
    expect(r.running).toBe(false);
    expect(r.live).toBe(false);
    expect(r.route.legs[0].line).toBe(gone.trip.legs[0].line);
  });

  it('uses one search for a trip without stored legs', async () => {
    const calls = [];
    const trip = { stopId: 'de:05315:1', line: '5', plan: '08:00', ts: T, dest: { id: 'de:05315:3' } };
    await findConnection(async (q) => { calls.push(q); return [oneTransfer()]; }, trip, T - 300);
    expect(calls).toEqual([{ t: T - 300, arr: false }]);
  });
});
