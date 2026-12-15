import { describe, expect, it } from 'vitest';
import { followConnection, legsOfRoute } from './connection.js';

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

  it('matches trips stored before legs existed by their first ride, without fallback', () => {
    const old = { stopId: 'de:05315:1', line: '5', plan: hhmmBerlin(T), ts: T, dest: { id: 'de:05315:3', name: 'Ziel' } };
    expect(followConnection([twoTransfers], old).running).toBe(true);
    const gone = followConnection([{ legs: [ride('7', 'X', stop('de:05315:1', 0), stop('de:05315:3', 9))] }], old);
    expect(gone.running).toBe(false);
    expect(gone.route).toBeNull();
  });
});

function hhmmBerlin(ts) {
  return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(ts * 1000));
}
