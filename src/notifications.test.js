import { describe, expect, it } from 'vitest';
import { arrivalStep } from './arrival.js';
import { contactStep, countdownStep, inviteStep, nextStopStep, previousTrip, stateAfterEdit } from './notifications.js';

const DEP = Date.UTC(2026, 11, 22, 16, 0) / 1000;
const at = (min) => DEP + min * 60;
const A = 'a@example.org', B = 'b@example.org';
const trip = (extra = {}) => ({
  stopId: 'de:05315:1', stopName: 'Neumarkt, Köln', line: '18', direction: 'Bonn', plan: '17:00', ts: DEP, selectedAt: at(-60),
  dest: { id: 'de:05315:4', name: 'Sülz, Köln' }, invite: [A], countdown: true, ...extra,
});
const ctx = (...contacts) => ({ who: 'Quinn', tag: 'trip-me', followUrl: '?follow=me', contacts });
const titles = (pushes) => pushes.map((p) => p.msg.title);

function countdown(checks, { state = {}, picked = trip() } = {}) {
  const sent = [];
  for (const [min, dep = DEP] of checks) {
    const step = countdownStep(picked, state, dep, dep - min * 60);
    state = step.state;
    sent.push(...step.pushes.map((p) => ({ min, only: p.only, silent: p.msg.silent })));
  }
  const on = (only) => sent.filter((p) => p.only === only).map(({ min, silent }) => [min, silent ? 'silent' : 'sound']);
  return { android: on('other'), iphone: on('apple'), state };
}
const everyMinute = (from) => Array.from({ length: from }, (_, i) => [from - i]);

describe('countdown', () => {
  it('starts silently at 10 minutes on Android and sounds only at 5', () => {
    expect(countdown(everyMinute(12)).android).toEqual([
      [10, 'silent'], [9, 'silent'], [8, 'silent'], [7, 'silent'], [6, 'silent'], [5, 'sound'], [4, 'silent'], [3, 'silent'], [2, 'silent'], [1, 'silent'],
    ]);
  });

  it('sends one message to an iPhone for a punctual trip', () => {
    expect(countdown(everyMinute(40)).iphone).toEqual([[5, 'sound']]);
  });

  it('sounds at the first check below 5 minutes when the check at 5 was missed', () => {
    const run = countdown([[6], [3], [2]]);
    expect(run.android).toEqual([[6, 'silent'], [3, 'sound'], [2, 'silent']]);
    expect(run.iphone).toEqual([[3, 'sound']]);
  });

  it('sounds once when a delay moves it from 5 to 7 and it runs down again', () => {
    const run = countdown([[5], [7, at(3)], [6, at(3)], [5, at(3)], [4, at(3)]]);
    expect(run.android.filter(([, sound]) => sound === 'sound')).toEqual([[5, 'sound']]);
    expect(run.iphone).toEqual([[5, 'sound'], [7, 'sound']]);
  });

  it('messages an iPhone about a moved departure only after the 5 minute alert and only from 2 minutes on', () => {
    expect(countdown([[9], [8, at(4)], [5, at(4)], [4, at(5)], [3, at(6)]]).iphone).toEqual([[5, 'sound'], [3, 'sound']]);
  });

  it('keeps a running countdown current when a delay lifts it above 10 minutes', () => {
    expect(countdown([[4], [13, at(10)]]).android).toEqual([[4, 'sound'], [13, 'silent']]);
  });

  it('gives a trip picked 4 minutes before departure no alert', () => {
    const picked = trip({ selectedAt: at(-4) });
    const run = countdown(everyMinute(4), { picked, state: stateAfterEdit(null, picked, null, at(-4)) });
    expect(run.android).toEqual([[4, 'silent'], [3, 'silent'], [2, 'silent'], [1, 'silent']]);
    expect(run.iphone).toEqual([]);
  });

  it('gives a trip picked exactly 5 minutes before departure no alert', () => {
    const picked = trip({ selectedAt: at(-5) });
    expect(countdown(everyMinute(5), { picked, state: stateAfterEdit(null, picked, null, at(-5)) }).iphone).toEqual([]);
  });

  it('measures a moved departure against the one at pick time when the alert was skipped', () => {
    const picked = trip({ selectedAt: at(-4) });
    const state = stateAfterEdit(null, picked, null, at(-4));
    expect(countdown([[4, at(1)]], { picked, state }).iphone).toEqual([]);
    expect(countdown([[4, at(2)]], { picked, state }).iphone).toEqual([[4, 'sound']]);
  });

  it('does not repeat the 5 minute message of a trip that was running before the update', () => {
    expect(countdown([[4], [2]], { state: { apple: [10, 5], appleDep: DEP, lastMin: 5, lastDep: '17:00' } }).iphone).toEqual([]);
  });

  it('sends nothing when the countdown is off', () => {
    const run = countdown(everyMinute(10), { picked: trip({ countdown: false }) });
    expect([...run.android, ...run.iphone]).toEqual([]);
  });
});

const ride = (line, ...stops) => ({ type: 'ride', line, direction: 'X', stops: stops.map(([name, min]) => ({ id: name, name, platform: null, plan: at(min), rt: null })) });
const nextStops = (route, state, min) => { const step = nextStopStep(state, route, at(min)); return { sent: titles(step.pushes), state: step.state }; };

describe('next stop', () => {
  const change = { legs: [ride('1', ['A', 0], ['B', 9], ['C', 10]), ride('2', ['C', 14], ['D', 20], ['E', 25])] };

  it('announces a change 2 minutes before arrival when the stop before is 1 minute away', () => {
    expect(nextStops(change, {}, 7).sent).toEqual([]);
    expect(nextStops(change, {}, 8).sent).toEqual(['Nächster Halt: C – umsteigen']);
  });

  it('announces the exit 2 minutes before arrival when the stop before is 1 minute away', () => {
    const direct = { legs: [ride('1', ['A', 0], ['B', 9], ['C', 10])] };
    expect(nextStops(direct, {}, 7).sent).toEqual([]);
    expect(nextStops(direct, {}, 8).sent).toEqual(['Nächster Halt: C – aussteigen']);
  });

  it('announces at the stop before when that is further away, and only once', () => {
    const { state } = nextStops(change, {}, 8);
    expect(nextStops(change, state, 19).sent).toEqual([]);
    const exit = nextStops(change, state, 20);
    expect(exit.sent).toEqual(['Nächster Halt: E – aussteigen']);
    expect(nextStops(change, exit.state, 21).sent).toEqual([]);
  });

  it('does not announce the end of a one-minute ride before that ride departs', () => {
    const short = { legs: [ride('1', ['A', 0], ['B', 5]), ride('2', ['B', 10], ['C', 11])] };
    const { state } = nextStops(short, {}, 3);
    expect(nextStops(short, state, 9).sent).toEqual([]);
    expect(nextStops(short, state, 10).sent).toEqual(['Nächster Halt: C – aussteigen']);
  });
});

describe('next stop of a ride with unknown stops', () => {
  const kept = { legs: [{ ...ride('1', ['A', 25], ['C', 67]), stopsUnknown: true }] };

  it('announces the exit only 2 minutes before arrival', () => {
    expect(nextStops(kept, {}, 25).sent).toEqual([]);
    expect(nextStops(kept, {}, 64).sent).toEqual([]);
    expect(nextStops(kept, {}, 65).sent).toEqual(['Nächster Halt: C – aussteigen']);
  });
});

describe('contacts: start of the trip', () => {
  const invited = trip({ invite: [A, B] });

  it('sends nothing for an invite before departure, then only "losgefahren"', () => {
    const invite = inviteStep(trip(), {}, ctx(A));
    expect(invite.pushes).toEqual([]);
    const departure = contactStep(trip(), { ...invite.state, dep: DEP }, at(30), at(0), ctx(A));
    expect(departure.pushes).toMatchObject([{ to: [A], msg: { title: 'Quinn ist losgefahren', body: '18 → Bonn, Ankunft Sülz um 17:30' } }]);
    expect(inviteStep(trip(), departure.state, ctx(A)).pushes).toEqual([]);
    expect(contactStep(trip(), departure.state, at(30), at(1), ctx(A)).pushes).toEqual([]);
  });

  it('sends "ist unterwegs" with the arrival time to a contact invited during the ride, and nothing to the others', () => {
    const { state } = contactStep(trip(), { dep: DEP }, at(30), at(0), ctx(A));
    const invite = inviteStep(invited, stateAfterEdit(trip(), invited, state, at(5)), ctx(A, B));
    expect(invite.pushes).toMatchObject([{ to: [B], msg: { title: 'Quinn ist unterwegs', body: '18 → Bonn ab Neumarkt um 17:00, Ankunft Sülz um 17:30' } }]);
    expect(contactStep(invited, invite.state, at(30), at(6), ctx(A, B)).pushes).toEqual([]);
  });

  it('leaves the invite to "losgefahren" while that has not gone out, even after the departure time', () => {
    const invite = inviteStep(trip(), { dep: DEP, departed: true }, ctx(A));
    expect(invite.pushes).toEqual([]);
    expect(titles(contactStep(trip(), invite.state, at(30), at(2), ctx(A)).pushes)).toEqual(['Quinn ist losgefahren']);
  });

  it('sends no second start message to a contact who is removed and invited again', () => {
    const alone = trip({ invite: [] });
    const { state } = contactStep(trip(), { dep: DEP }, at(30), at(0), ctx(A));
    const removed = stateAfterEdit(trip(), alone, state, at(3));
    expect(inviteStep(trip(), stateAfterEdit(alone, trip(), removed, at(4)), ctx(A)).pushes).toEqual([]);
  });

  it('names no arrival without a destination', () => {
    const open = trip({ dest: null, invite: [A, B] });
    const departure = contactStep(open, { dep: DEP }, null, at(0), ctx(A));
    expect(departure.pushes[0].msg.body).toBe('18 → Bonn ab Neumarkt um 17:00');
    expect(inviteStep(open, departure.state, ctx(A, B)).pushes).toMatchObject([{ to: [B], msg: { title: 'Quinn ist unterwegs', body: '18 → Bonn ab Neumarkt um 17:00' } }]);
  });

  it('names the destination without a time while the arrival is unknown', () => {
    expect(inviteStep(trip(), { dep: DEP, toldDeparture: true, told: {}, arrival: null }, ctx(A)).pushes[0].msg.body).toBe('18 → Bonn ab Neumarkt um 17:00, nach Sülz');
  });

  it('sends nothing to a contact invited after the arrival', () => {
    expect(inviteStep(trip(), { dep: DEP, toldDeparture: true, told: {}, arrived: true }, ctx(A)).pushes).toEqual([]);
  });
});

describe('picked while already on the tram', () => {
  const leg = (to, dep, arr) => ({ line: '18', direction: 'X', from: { id: 'x', name: 'X' }, to: { id: to, name: to }, dep: at(dep), arr: at(arr) });
  const onBoard = (extra) => trip({ selectedAt: at(12), ...extra });

  it('tells contacts "ist unterwegs", not "losgefahren"', () => {
    const { pushes } = contactStep(onBoard(), { dep: DEP }, at(30), at(12), ctx(A));
    expect(titles(pushes)).toEqual(['Quinn ist unterwegs']);
    expect(pushes[0].msg.body).toContain('17:30');
  });

  it('counts a change that is already behind as announced, but not the next one', () => {
    const legs = [leg('a', 0, 8), leg('b', 10, 20), leg('c', 22, 30)];
    expect(stateAfterEdit(null, onBoard({ legs }), null, at(12)).transfers).toEqual({ 'a|0': true });
  });

  it('still announces the change on a late tram that is past its planned arrival only', () => {
    const late = onBoard({ ts: at(5), legs: [leg('a', 0, 8), leg('b', 14, 20)] });
    expect(stateAfterEdit(null, late, null, at(12)).transfers).toEqual({});
  });
});

describe('a very late tram at pick time', () => {
  const leg = { line: '18', direction: 'Bonn', from: { id: 'de:05315:1', name: 'Neumarkt' }, to: { id: 'de:05315:4', name: 'Sülz' }, dep: at(0), arr: at(30) };

  it('counts as seen when it is picked 25 minutes late', () => {
    const picked = trip({ ts: at(25), selectedAt: at(26), legs: [leg] });
    const { seen } = stateAfterEdit(null, picked, null, at(27));
    expect(seen[0].at).toBe(at(26));
    expect(seen[0].ride.stops.map((s) => s.rt)).toEqual([at(25), at(55)]);
  });

  it('leaves no record when it is picked less than 10 minutes late', () => {
    expect(stateAfterEdit(null, trip({ ts: at(9), legs: [leg] }), null, at(1))).not.toHaveProperty('seen');
  });
});

describe('contacts: delays', () => {
  const started = () => contactStep(trip(), { dep: DEP }, at(30), at(0), ctx(A)).state;
  const check = (state, arr, min = 5) => contactStep(trip(), state, at(arr), at(min), ctx(A));

  it('stays silent at 4 minutes later and sends one message at 5', () => {
    const four = check(started(), 34);
    expect(four.pushes).toEqual([]);
    const five = check(four.state, 35);
    expect(five.pushes).toMatchObject([{ to: [A], msg: { title: 'Quinn: neue Ankunftszeit', body: 'Sülz um 17:35 (später als gemeldet)' } }]);
    expect(check(five.state, 35).pushes).toEqual([]);
    expect(check(five.state, 39).pushes).toEqual([]);
  });

  it('sends nothing for an earlier arrival and keeps comparing with the last told one', () => {
    const earlier = check(started(), 20);
    expect(earlier.pushes).toEqual([]);
    expect(check(earlier.state, 34).pushes).toEqual([]);
    expect(check(earlier.state, 35).pushes).toHaveLength(1);
  });

  it('keeps the current arrival for the bubble without a message', () => {
    expect(check(started(), 33).state.arrival).toBe(at(33));
    expect(check(started(), 20).state.arrival).toBe(at(20));
  });

  it('compares with the arrival each contact was told', () => {
    const late = check(started(), 34).state;
    const both = trip({ invite: [A, B] });
    const { state } = inviteStep(both, late, ctx(A, B));
    expect(contactStep(both, state, at(35), at(6), ctx(A, B)).pushes.map((p) => p.to)).toEqual([[A]]);
  });

  it('works after a change of destination, with the first known arrival as the new comparison', () => {
    const moved = trip({ dest: { id: 'de:05315:9', name: 'Deutz, Köln' } });
    const first = contactStep(moved, stateAfterEdit(trip(), moved, started(), at(5)), at(50), at(6), ctx(A));
    expect(first.pushes).toEqual([]);
    expect(first.state.arrival).toBe(at(50));
    expect(contactStep(moved, first.state, at(55), at(7), ctx(A)).pushes[0].msg.body).toBe('Deutz um 17:55 (später als gemeldet)');
  });

  it('sends no delay message once the arrival time has passed', () => {
    expect(check(started(), 36, 36).pushes).toEqual([]);
  });

  it('uses the stored arrival of a trip that was running before the update', () => {
    const old = { dep: DEP, departed: true, toldDeparture: true, arrival: at(30) };
    expect(check(old, 34).pushes).toEqual([]);
    expect(titles(check(old, 35).pushes)).toEqual(['Quinn: neue Ankunftszeit']);
  });
});

describe('contacts: round trip', () => {
  it('sends exactly three messages without delays, but keeps the change and exit messages of the traveller', () => {
    const back = trip({ ret: true });
    const out = contactStep(trip(), { dep: DEP }, at(30), at(0), ctx(A));
    const arrived = arrivalStep(trip(), { ...ctx(A), dest: 'Sülz', arrTime: '17:30', hasInvited: true });
    const wayBack = contactStep(back, { dep: at(40) }, at(70), at(40), ctx(A));
    const delayed = contactStep(back, wayBack.state, at(90), at(50), ctx(A));
    const home = arrivalStep(back, { ...ctx(A), dest: 'Neumarkt', arrTime: '18:30', hasInvited: true });
    expect(titles([out, arrived, wayBack, delayed, home].flatMap((s) => s.pushes))).toEqual(['Quinn ist losgefahren', 'Quinn ist angekommen', 'Quinn ist zurück']);
    expect(inviteStep(back, delayed.state, ctx(A, B)).pushes).toEqual([]);
    expect(nextStops({ legs: [ride('1', ['A', 40], ['B', 60], ['C', 70])] }, delayed.state, 60).sent).toEqual(['Nächster Halt: C – aussteigen']);
  });
});

describe('what a stored trip still counts for', () => {
  const told = { [A]: null };

  it('is nothing without a stored trip', () => {
    expect(previousTrip(null, null, trip())).toEqual({ old: null, oldState: null });
  });

  it('keeps a running trip and its state, also for another ride', () => {
    expect(previousTrip(trip(), { told }, trip({ line: '9' }))).toEqual({ old: trip(), oldState: { told } });
  });

  it('gives an ended trip its state back when the same ride is stored again', () => {
    expect(previousTrip(trip(), { told, ended: at(5) }, trip())).toEqual({ old: trip(), oldState: { told } });
  });

  it('forgets an ended trip when another ride is picked', () => {
    expect(previousTrip(trip(), { told, ended: at(5) }, trip({ selectedAt: at(6) }))).toEqual({ old: null, oldState: null });
  });
});
