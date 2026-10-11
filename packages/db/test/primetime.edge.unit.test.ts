import { describe, expect, it } from 'vitest';
import {
  bucketSessionsByLocalHour,
  computePlayerPrimetime,
  computePrimetime,
  resolveTimezoneOffsetMinutes,
  rollingAverage,
} from '../src/presence/primetime.js';

const HOUR_MS = 3_600_000;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe('resolveTimezoneOffsetMinutes — numeric offsets', () => {
  it.each([
    ['+0530', 330],
    ['GMT-3', -180],
    ['UTC+14:00', 840],
    ['-00:30', -30],
    ['  +03:00  ', 180],
    ['+18:00', 1080],
    ['-18:59', -1139],
  ])('parses %j as %d minutes', (value, minutes) => {
    expect(resolveTimezoneOffsetMinutes(value)).toBe(minutes);
  });

  it.each(['+05:60', '+5:99'])(
    'rejects the out-of-range offset %j and falls back to UTC',
    (value) => {
      expect(resolveTimezoneOffsetMinutes(value)).toBe(0);
    },
  );
});

describe('resolveTimezoneOffsetMinutes — IANA zones', () => {
  it('follows daylight saving time through the reference instant', () => {
    expect(resolveTimezoneOffsetMinutes('America/New_York', new Date('2026-01-15T12:00:00Z'))).toBe(
      -300,
    );
    expect(resolveTimezoneOffsetMinutes('America/New_York', new Date('2026-07-15T12:00:00Z'))).toBe(
      -240,
    );
  });

  it('resolves zones with a fractional-hour offset', () => {
    expect(resolveTimezoneOffsetMinutes('Asia/Kolkata', new Date('2026-07-15T12:00:00Z'))).toBe(
      330,
    );
    expect(resolveTimezoneOffsetMinutes('Asia/Kathmandu', new Date('2026-07-15T12:00:00Z'))).toBe(
      345,
    );
  });

  it('resolves the offset correctly at the zone midnight, where some ICU builds print hour 24', () => {
    // 15:00 UTC is 00:00 the next day in Tokyo.
    expect(resolveTimezoneOffsetMinutes('Asia/Tokyo', new Date('2026-07-15T15:00:00Z'))).toBe(540);
    expect(resolveTimezoneOffsetMinutes('America/New_York', new Date('2026-07-15T04:00:00Z'))).toBe(
      -240,
    );
  });

  it('falls back to UTC for a name the runtime does not know', () => {
    expect(
      resolveTimezoneOffsetMinutes('Mars/Olympus_Mons', new Date('2026-07-15T12:00:00Z')),
    ).toBe(0);
  });
});

describe('bucketSessionsByLocalHour — edge cases', () => {
  const windowStart = Date.parse('2026-07-01T00:00:00Z');
  const windowEnd = Date.parse('2026-07-08T00:00:00Z');

  it('counts a session that is still open up to the reference clock', () => {
    const connectedAt = new Date('2026-07-02T10:00:00Z');
    const histogram = bucketSessionsByLocalHour(
      [{ connectedAt, disconnectedAt: null }],
      0,
      windowStart,
      windowEnd,
      connectedAt.getTime() + 2 * HOUR_MS,
    );

    expect(histogram[10]).toBe(3600);
    expect(histogram[11]).toBe(3600);
    expect(sum(histogram)).toBe(7200);
  });

  it('stops an open session at the end of the window when the clock is past it', () => {
    const connectedAt = new Date('2026-07-07T22:00:00Z');
    const histogram = bucketSessionsByLocalHour(
      [{ connectedAt, disconnectedAt: null }],
      0,
      windowStart,
      windowEnd,
      windowEnd + 10 * HOUR_MS,
    );

    expect(sum(histogram)).toBe(2 * 3600);
  });

  it('skips sessions with an invalid timestamp instead of poisoning the buckets', () => {
    const histogram = bucketSessionsByLocalHour(
      [
        { connectedAt: new Date('not a date'), disconnectedAt: new Date('2026-07-02T10:00:00Z') },
        { connectedAt: new Date('2026-07-02T10:00:00Z'), disconnectedAt: new Date('also not') },
      ],
      0,
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(sum(histogram)).toBe(0);
    expect(histogram.some(Number.isNaN)).toBe(false);
  });

  it('ignores a session that disconnects before it connects', () => {
    const histogram = bucketSessionsByLocalHour(
      [
        {
          connectedAt: new Date('2026-07-02T12:00:00Z'),
          disconnectedAt: new Date('2026-07-02T10:00:00Z'),
        },
      ],
      0,
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(sum(histogram)).toBe(0);
  });

  it('keeps only the part of a session inside the window, on both sides', () => {
    const histogram = bucketSessionsByLocalHour(
      [
        {
          connectedAt: new Date(windowStart - 3 * HOUR_MS),
          disconnectedAt: new Date(windowStart + 2 * HOUR_MS),
        },
        {
          connectedAt: new Date(windowEnd - 2 * HOUR_MS),
          disconnectedAt: new Date(windowEnd + 3 * HOUR_MS),
        },
      ],
      0,
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(sum(histogram)).toBe(4 * 3600);
    expect(histogram[0]).toBe(3600);
    expect(histogram[1]).toBe(3600);
    expect(histogram[22]).toBe(3600);
    expect(histogram[23]).toBe(3600);
  });

  it('splits a session across local hours for a half-hour positive offset', () => {
    // 18:00-19:00 UTC is 23:30-00:30 at +05:30.
    const histogram = bucketSessionsByLocalHour(
      [
        {
          connectedAt: new Date('2026-07-02T18:00:00Z'),
          disconnectedAt: new Date('2026-07-02T19:00:00Z'),
        },
      ],
      330,
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(histogram[23]).toBe(1800);
    expect(histogram[0]).toBe(1800);
    expect(sum(histogram)).toBe(3600);
  });

  it('splits a session across local hours for a half-hour negative offset', () => {
    // 05:00-06:00 UTC is 00:30-01:30 at -04:30.
    const histogram = bucketSessionsByLocalHour(
      [
        {
          connectedAt: new Date('2026-07-02T05:00:00Z'),
          disconnectedAt: new Date('2026-07-02T06:00:00Z'),
        },
      ],
      -270,
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(histogram[0]).toBe(1800);
    expect(histogram[1]).toBe(1800);
  });

  it('drops the sub-second remainder of a segment', () => {
    const connectedAt = new Date('2026-07-02T10:00:00.000Z');
    const histogram = bucketSessionsByLocalHour(
      [{ connectedAt, disconnectedAt: new Date(connectedAt.getTime() + 1500) }],
      0,
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(histogram[10]).toBe(1);
  });

  it('samples a per-instant offset at every segment start', () => {
    // The offset steps from +60 to +120 at 10:30 UTC. The first segment (10:00-11:00 UTC) is
    // bucketed with the offset at its start (+60: local hour 11); the next one starts after the
    // step and uses +120 (local hour 13).
    const stepAtMs = Date.parse('2026-07-02T10:30:00Z');
    const histogram = bucketSessionsByLocalHour(
      [
        {
          connectedAt: new Date('2026-07-02T10:00:00Z'),
          disconnectedAt: new Date('2026-07-02T12:00:00Z'),
        },
      ],
      (atMs) => (atMs < stepAtMs ? 60 : 120),
      windowStart,
      windowEnd,
      windowEnd,
    );

    expect(sum(histogram)).toBe(2 * 3600);
    expect(histogram[11]).toBe(3600);
    expect(histogram[13]).toBe(3600);
  });

  it('returns 24 empty buckets without sessions', () => {
    expect(bucketSessionsByLocalHour([], 0, windowStart, windowEnd, windowEnd)).toEqual(
      new Array(24).fill(0),
    );
  });
});

describe('rollingAverage — edge cases', () => {
  it('wraps around midnight on both ends', () => {
    const histogram = new Array<number>(24).fill(0);
    histogram[0] = 6;
    histogram[23] = 3;

    const smoothed = rollingAverage(histogram);

    expect(smoothed[23]).toBe(3);
    expect(smoothed[0]).toBe(3);
    expect(smoothed[1]).toBe(2);
    expect(smoothed[22]).toBe(1);
  });

  it('is the identity for a window of one hour', () => {
    const histogram = Array.from({ length: 24 }, (_, hour) => hour);

    expect(rollingAverage(histogram, 1)).toEqual(histogram);
  });

  it('spreads over five hours with a five-hour window', () => {
    const histogram = new Array<number>(24).fill(0);
    histogram[12] = 5;

    const smoothed = rollingAverage(histogram, 5);

    expect(smoothed.slice(10, 15)).toEqual([1, 1, 1, 1, 1]);
    expect(smoothed[9]).toBe(0);
    expect(smoothed[15]).toBe(0);
  });

  it('keeps the total when the window is odd', () => {
    const histogram = Array.from({ length: 24 }, (_, hour) => (hour % 5) * 100);

    expect(sum(rollingAverage(histogram))).toBeCloseTo(sum(histogram), 6);
  });

  it('returns an empty list for an empty histogram', () => {
    expect(rollingAverage([])).toEqual([]);
  });
});

describe('computePrimetime — edge cases', () => {
  it('finds a range that wraps around midnight', () => {
    const histogram = new Array<number>(24).fill(0);
    for (const hour of [22, 23, 0, 1]) histogram[hour] = 30 * 3600;

    const result = computePrimetime(histogram);

    expect(result.range).toEqual({
      startHour: 21,
      endHour: 2,
      startMinutes: 21 * 60,
      endMinutes: 3 * 60,
      label: 'Праймтайм 21:00–03:00',
    });
  });

  it('reports the totals and the smoothed curve even when no range qualifies', () => {
    const histogram = new Array<number>(24).fill(0);

    const result = computePrimetime(histogram);

    expect(result).toEqual({
      histogram,
      rollingAverage: new Array(24).fill(0),
      totalSeconds: 0,
      range: null,
    });
  });

  it('gives a single busy hour a range around it', () => {
    const histogram = new Array<number>(24).fill(0);
    histogram[12] = 24 * 3600;

    const result = computePrimetime(histogram);

    expect(result.totalSeconds).toBe(24 * 3600);
    expect(result.range?.startHour).toBe(11);
    expect(result.range?.endHour).toBe(13);
    expect(result.range?.startMinutes).toBeLessThan(12 * 60);
    expect(result.range?.endMinutes).toBeGreaterThan(12 * 60);
  });

  it('keeps the range minutes inside one day', () => {
    for (let busyHour = 0; busyHour < 24; busyHour += 1) {
      const histogram = new Array<number>(24).fill(0);
      histogram[busyHour] = 10 * 3600;
      histogram[(busyHour + 1) % 24] = 10 * 3600;

      const range = computePrimetime(histogram).range;

      expect(range).not.toBeNull();
      expect(range?.startMinutes).toBeGreaterThanOrEqual(0);
      expect(range?.startMinutes).toBeLessThan(1440);
      expect(range?.endMinutes).toBeGreaterThanOrEqual(0);
      expect(range?.endMinutes).toBeLessThan(1440);
      expect(range?.label).toMatch(/^Праймтайм \d{2}:\d{2}–\d{2}:\d{2}$/);
    }
  });
});

describe('computePlayerPrimetime — edge cases', () => {
  const windowStartMs = Date.parse('2026-06-04T00:00:00Z');
  const windowEndMs = Date.parse('2026-07-04T00:00:00Z');

  it('has no range and a zero total for a player without sessions', () => {
    const result = computePlayerPrimetime({
      sessions: [],
      timezone: 'Europe/Moscow',
      windowStartMs,
      windowEndMs,
      nowMs: windowEndMs,
    });

    expect(result.range).toBeNull();
    expect(result.totalSeconds).toBe(0);
    expect(result.offsetMinutes).toBe(180);
  });

  it('falls back to UTC bucketing for an unknown timezone', () => {
    const session = {
      connectedAt: new Date('2026-06-10T18:00:00Z'),
      disconnectedAt: new Date('2026-06-10T19:00:00Z'),
    };

    const result = computePlayerPrimetime({
      sessions: [session],
      timezone: 'Nowhere/Land',
      windowStartMs,
      windowEndMs,
      nowMs: windowEndMs,
    });

    expect(result.offsetMinutes).toBe(0);
    expect(result.histogram[18]).toBe(3600);
  });

  it('counts a session that is still open up to nowMs', () => {
    const result = computePlayerPrimetime({
      sessions: [{ connectedAt: new Date('2026-07-03T20:00:00Z'), disconnectedAt: null }],
      timezone: null,
      windowStartMs,
      windowEndMs,
      nowMs: Date.parse('2026-07-03T22:00:00Z'),
    });

    expect(result.totalSeconds).toBe(2 * 3600);
  });
});
