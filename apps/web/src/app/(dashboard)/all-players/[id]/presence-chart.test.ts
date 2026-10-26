import { describe, expect, it } from 'vitest';
import { niceHourMax, yTickHours } from './presence-chart';

describe('niceHourMax', () => {
  it('never rounds below one hour', () => {
    expect(niceHourMax(0)).toBe(1);
    expect(niceHourMax(1800)).toBe(1);
  });

  it('snaps to friendly axis ceilings', () => {
    expect(niceHourMax(3 * 3600)).toBe(5);
    expect(niceHourMax(7 * 3600)).toBe(10);
    expect(niceHourMax(13 * 3600)).toBe(15);
  });
});

describe('yTickHours', () => {
  // Regression: ticks sat at quarter positions but were labelled with rounded
  // hours ("0ч, 0ч, 1ч, 1ч, 1ч" for a 1-hour axis).
  it('only returns whole hours, ending at the axis maximum', () => {
    for (const max of [1, 2, 5, 10, 15, 20, 35]) {
      const ticks = yTickHours(max);
      expect(ticks[0]).toBe(0);
      expect(ticks.at(-1)).toBe(max);
      expect(ticks.every(Number.isInteger)).toBe(true);
      expect(new Set(ticks).size).toBe(ticks.length);
    }
  });

  it('spaces the ticks evenly', () => {
    expect(yTickHours(1)).toEqual([0, 1]);
    expect(yTickHours(2)).toEqual([0, 1, 2]);
    expect(yTickHours(5)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(yTickHours(10)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(yTickHours(15)).toEqual([0, 3, 6, 9, 12, 15]);
  });
});
