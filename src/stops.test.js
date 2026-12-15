import { describe, it, expect } from 'vitest';
import { collapsedCount } from './stops.js';

const times = (...mins) => mins.map((m) => m * 60);

describe('collapsedCount', () => {
  it('collapses nothing before departure', () => {
    expect(collapsedCount(times(10, 12, 14), 9 * 60, false)).toBe(0);
  });
  it('folds the start stop into the group once it is passed', () => {
    expect(collapsedCount(times(10, 12, 14), 10 * 60 + 31, false)).toBe(1);
  });
  it('folds every passed stop during the ride but keeps the last one visible', () => {
    expect(collapsedCount(times(10, 12, 14), 13 * 60, false)).toBe(2);
    expect(collapsedCount(times(10, 12, 14), 20 * 60, false)).toBe(2);
  });
  it('after arrival folds everything before the destination', () => {
    expect(collapsedCount(times(10, 12, 14), 14 * 60, true)).toBe(2);
    expect(collapsedCount(times(10, 12, 14), 0, true)).toBe(2);
  });
  it('keeps a single stop visible', () => {
    expect(collapsedCount(times(10), 20 * 60, true)).toBe(0);
  });
});
