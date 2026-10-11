import { afterEach, describe, expect, it, vi } from 'vitest';
import { recentCoplayWindow } from '../src/coplay/aggregate.js';

describe('recentCoplayWindow', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('spans yesterday and today in UTC', () => {
    expect(recentCoplayWindow(new Date('2026-07-10T15:30:00.000Z'))).toEqual({
      fromDay: '2026-07-09',
      toDay: '2026-07-10',
    });
  });

  it('crosses a month boundary', () => {
    expect(recentCoplayWindow(new Date('2026-03-01T08:00:00.000Z'))).toEqual({
      fromDay: '2026-02-28',
      toDay: '2026-03-01',
    });
  });

  it('crosses a leap-year month boundary', () => {
    expect(recentCoplayWindow(new Date('2028-03-01T08:00:00.000Z'))).toEqual({
      fromDay: '2028-02-29',
      toDay: '2028-03-01',
    });
  });

  it('crosses a year boundary', () => {
    expect(recentCoplayWindow(new Date('2027-01-01T00:00:00.000Z'))).toEqual({
      fromDay: '2026-12-31',
      toDay: '2027-01-01',
    });
  });

  it('treats the first and the last millisecond of a UTC day as the same day', () => {
    const first = recentCoplayWindow(new Date('2026-07-10T00:00:00.000Z'));
    const last = recentCoplayWindow(new Date('2026-07-10T23:59:59.999Z'));

    expect(first).toEqual(last);
    expect(first.toDay).toBe('2026-07-10');
  });

  it('uses the UTC day, not the local one, near midnight', () => {
    // 23:30 UTC on the 10th is already the 11th in UTC+2; the window stays on the UTC calendar.
    expect(recentCoplayWindow(new Date('2026-07-10T23:30:00.000Z')).toDay).toBe('2026-07-10');
    expect(recentCoplayWindow(new Date('2026-07-11T00:30:00.000Z')).toDay).toBe('2026-07-11');
  });

  it('defaults to the current clock', () => {
    vi.useFakeTimers({ now: new Date('2026-11-05T12:00:00.000Z'), toFake: ['Date'] });

    expect(recentCoplayWindow()).toEqual({ fromDay: '2026-11-04', toDay: '2026-11-05' });
  });
});
