import { describe, expect, it } from 'vitest';
import { arrivalStep, pickReturn, settleArrival } from './arrival.js';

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
