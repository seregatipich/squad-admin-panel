import { describe, expect, it } from 'vitest';
import {
  buildDailyBars,
  type DailyPresencePoint,
  enumerateDays,
  liveElapsedLabel,
  maxTotalSeconds,
  niceHourMax,
  yTickHours,
} from './presence-chart';

function point(overrides: Partial<DailyPresencePoint> = {}): DailyPresencePoint {
  return {
    day: '2026-07-03',
    online_seconds: 3600,
    boost_seconds: 0,
    queue_seconds: 0,
    seed_seconds: 0,
    ...overrides,
  };
}

describe('enumerateDays', () => {
  it('produces an inclusive dense UTC day range', () => {
    expect(enumerateDays('2026-07-01', '2026-07-04')).toEqual([
      '2026-07-01',
      '2026-07-02',
      '2026-07-03',
      '2026-07-04',
    ]);
  });

  it('crosses month and year boundaries', () => {
    expect(enumerateDays('2025-12-31', '2026-01-02')).toEqual([
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
    ]);
  });

  it('returns a single day when from equals to', () => {
    expect(enumerateDays('2026-07-05', '2026-07-05')).toEqual(['2026-07-05']);
  });

  it('returns empty when the range is inverted or malformed', () => {
    expect(enumerateDays('2026-07-05', '2026-07-01')).toEqual([]);
    expect(enumerateDays('bad', '2026-07-01')).toEqual([]);
  });
});

describe('buildDailyBars', () => {
  it('fills missing days with zeros and totals each bar', () => {
    const bars = buildDailyBars(
      [point({ day: '2026-07-02', online_seconds: 3600, boost_seconds: 1800, queue_seconds: 600 })],
      '2026-07-01',
      '2026-07-03',
    );
    expect(bars).toHaveLength(3);
    expect(bars[0]).toMatchObject({ day: '2026-07-01', total_seconds: 0 });
    expect(bars[1]).toMatchObject({
      day: '2026-07-02',
      online_seconds: 3600,
      boost_seconds: 1800,
      queue_seconds: 600,
      total_seconds: 6000,
    });
    expect(bars[2]).toMatchObject({ day: '2026-07-03', total_seconds: 0 });
  });

  it('counts time played while seeding in the bar, so a seed-only day is not empty (regression)', () => {
    const [bar] = buildDailyBars(
      [point({ day: '2026-07-02', online_seconds: 0, seed_seconds: 7440 })],
      '2026-07-02',
      '2026-07-02',
    );
    expect(bar).toMatchObject({ online_seconds: 0, seed_seconds: 7440, total_seconds: 7440 });
  });
});

describe('maxTotalSeconds', () => {
  it('returns the largest bar total', () => {
    const bars = buildDailyBars(
      [
        point({ day: '2026-07-01', online_seconds: 3600 }),
        point({ day: '2026-07-02', online_seconds: 10_800 }),
      ],
      '2026-07-01',
      '2026-07-02',
    );
    expect(maxTotalSeconds(bars)).toBe(10_800);
  });

  it('returns 0 for an empty range', () => {
    expect(maxTotalSeconds([])).toBe(0);
  });
});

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

describe('liveElapsedLabel', () => {
  it('shows seconds under a minute', () => {
    expect(liveElapsedLabel(0, 45_000)).toBe('уже 45с');
  });

  it('shows minutes under an hour', () => {
    expect(liveElapsedLabel(0, 15 * 60_000)).toBe('уже 15м');
  });

  it('shows hours and minutes past an hour', () => {
    expect(liveElapsedLabel(0, (2 * 3600 + 15 * 60) * 1000)).toBe('уже 2ч 15м');
  });

  it('never returns a negative elapsed time', () => {
    expect(liveElapsedLabel(1000, 0)).toBe('уже 0с');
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
