import { describe, expect, it } from 'vitest';
import { isUnderWay, lastDepartedFirst, onBoardSearchTimes, sinceDeparture } from './onboard.js';

const NOW = Date.UTC(2026, 11, 23, 16, 0) / 1000;
const at = (min) => NOW + min * 60;
const ride = (dep, arr, rt = null) => ({ type: 'ride', stops: [{ plan: at(dep), rt: rt === null ? null : at(rt) }, { plan: at(arr), rt: null }] });
const route = (...legs) => ({ legs });

describe('trams that already left', () => {
  it('searches the last 30 minutes in several steps, because one search returns only about five trams', () => {
    expect(onBoardSearchTimes(NOW + 0.4)).toEqual([at(-30), at(-20), at(-10), at(-5)]);
  });

  it('keeps a tram that left and has not reached the destination', () => {
    expect(isUnderWay(route(ride(-6, 10)), NOW)).toBe(true);
  });

  it('drops a tram that is still to come, already arrived, or left too long ago', () => {
    expect(isUnderWay(route(ride(2, 10)), NOW)).toBe(false);
    expect(isUnderWay(route(ride(-20, -5)), NOW)).toBe(false);
    expect(isUnderWay(route(ride(-40, 10)), NOW)).toBe(false);
  });

  it('goes by the real departure: a late tram that has not left is no tram to be on', () => {
    expect(isUnderWay(route(ride(-3, 10, 2)), NOW)).toBe(false);
  });

  it('counts the arrival at the end of the last ride', () => {
    expect(isUnderWay(route(ride(-20, -5), ride(-2, 10)), NOW)).toBe(true);
  });

  it('shows the last departed tram first', () => {
    const early = route(ride(-20, 5)), recent = route(ride(-3, 20));
    expect([early, recent].sort(lastDepartedFirst)).toEqual([recent, early]);
  });

  it('says how long ago it left', () => {
    expect(sinceDeparture(at(-6), NOW)).toEqual({ prefix: 'vor', text: '6', unit: 'min' });
    expect(sinceDeparture(NOW - 20, NOW)).toEqual({ text: 'gerade' });
  });
});
