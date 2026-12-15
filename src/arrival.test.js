import { describe, expect, it } from 'vitest';
import { followConnection } from './connection.js';
import { arrivalStep, pickReturn, settleArrival, withDestination } from './arrival.js';

const back = { stopId: 'de:05315:3', stopName: 'Sülz', line: '13', direction: 'Sülz', platform: '', plan: '08:40', ts: 1000, legs: [{ line: '13' }] };
const trip = (extra = {}) => ({ stopId: 'de:05315:1', stopName: 'Zentrum', line: '5', direction: 'Ossendorf', plan: '08:00', ts: 500, selectedAt: 42, dest: { id: 'de:05315:3', name: 'Sülz' }, invite: ['a@x.de'], countdown: true, ...extra });
const ctx = { who: 'Quinn', dest: 'Sülz', arrTime: '17:13', followUrl: '?follow=1', hasInvited: true };

describe('settleArrival', () => {
  it('switches to the pre-picked return on arrival', () => {
    const next = settleArrival(trip({ back }), true);
    expect(next).toMatchObject({ line: '13', ret: true, selectedAt: 42, dest: { id: 'de:05315:1', name: 'Zentrum' }, invite: ['a@x.de'], countdown: true });
    expect(next.back).toBeUndefined();
  });
  it('keeps the trip before arrival', () => {
    const t = trip({ back });
    expect(settleArrival(t, false)).toBe(t);
  });
  it('keeps the trip on arrival without a pre-picked return', () => {
    const t = trip();
    expect(settleArrival(t, true)).toBe(t);
  });
  it('does not switch a return trip again', () => {
    const t = trip({ back, ret: true });
    expect(settleArrival(t, true)).toBe(t);
  });
});

describe('pickReturn', () => {
  it('stores the pick before arrival', () => {
    expect(pickReturn(trip(), back, false)).toEqual({ ...trip(), back });
  });
  it('starts the return at once after arrival', () => {
    expect(pickReturn(trip(), back, true)).toMatchObject({ line: '13', ret: true, dest: { id: 'de:05315:1' }, selectedAt: 42 });
  });
});

describe('arrivalStep', () => {
  it('sends no way-back push and keeps no return when none was picked', () => {
    const step = arrivalStep(trip(), ctx);
    expect(step.next).toBeNull();
    expect(step.pushes.filter((p) => p.to === 'owner')).toEqual([]);
    expect(step.pushes).toHaveLength(1);
    expect(step.pushes[0]).toMatchObject({ to: 'invited', msg: { title: 'Quinn ist angekommen', body: 'Sülz um 17:13' } });
  });
  it('switches silently to the picked return and tells contacts about the arrival', () => {
    const step = arrivalStep(trip({ back }), ctx);
    expect(step.next).toMatchObject({ line: '13', ret: true });
    expect(step.pushes.map((p) => p.to)).toEqual(['invited']);
    expect(step.pushes[0].msg.title).toBe('Quinn ist angekommen');
  });
  it('tells contacts the owner is back when a return trip ends', () => {
    const step = arrivalStep(trip({ ret: true }), ctx);
    expect(step.end).toBe(true);
    expect(step.pushes).toHaveLength(1);
    expect(step.pushes[0]).toMatchObject({ to: 'invited', msg: { title: 'Quinn ist zurück' } });
  });
  it('sends nothing without contacts', () => {
    expect(arrivalStep(trip(), { ...ctx, hasInvited: false }).pushes).toEqual([]);
  });
});

describe('arrival when the picked connection no longer runs', () => {
  const T = 1_800_000_000;
  const picked = { stopId: 'de:05315:1', stopName: 'Start', line: '5', plan: '08:00', ts: T, selectedAt: T, invite: [], dest: { id: 'de:05315:3', name: 'Ziel' },
    legs: [{ line: '5', direction: 'X', from: { id: 'de:05315:1', name: 'Start' }, to: { id: 'de:05315:3', name: 'Ziel' }, dep: T, arr: T + 900 }] };
  const args = (arr) => ({ who: 'Quinn', dest: 'Ziel', arrTime: arr, tag: 't', followUrl: 'u', hasInvited: true });

  it('arrives on the stored planned time and tells the contacts', () => {
    const { route, live } = followConnection([], picked);
    const end = route.legs.at(-1).stops.at(-1);
    expect(live).toBe(false);
    expect(end.rt ?? end.plan).toBe(T + 900);
    expect(arrivalStep(picked, args('08:15')).pushes[0].msg.title).toBe('Quinn ist angekommen');
  });

  it('cleans up a return trip', () => {
    expect(arrivalStep({ ...picked, ret: true }, args('08:15'))).toMatchObject({ end: true, next: null });
  });
});

describe('withDestination', () => {
  const picked = trip({ legs: [{ line: '5' }], back });

  it('drops the stored connection and the picked return when the destination changes', () => {
    const next = withDestination(picked, { id: 'de:05315:9', name: 'Neu' });
    expect(next.legs).toBeNull();
    expect(next.back).toBeNull();
    expect(next.dest).toEqual({ id: 'de:05315:9', name: 'Neu' });
  });

  it('drops them when the destination is cleared', () => {
    expect(withDestination(picked, null)).toMatchObject({ dest: null, legs: null, back: null });
  });
});
