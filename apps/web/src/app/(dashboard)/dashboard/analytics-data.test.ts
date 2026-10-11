import { describe, expect, it } from 'vitest';
import {
  formatDurationRu,
  formatHour,
  formatHours,
  outcomeSegments,
  peakScale,
} from './analytics-data';

describe('formatHour', () => {
  it('zero-pads the hour and appends minutes', () => {
    expect(formatHour(0)).toBe('00:00');
    expect(formatHour(9)).toBe('09:00');
    expect(formatHour(23)).toBe('23:00');
  });
});

describe('peakScale', () => {
  it('returns the maximum peak value', () => {
    expect(peakScale([{ peak_players: 1 }, { peak_players: 5 }, { peak_players: 3 }])).toBe(5);
  });

  it('never returns zero so bar heights stay finite', () => {
    expect(peakScale([{ peak_players: 0 }, { peak_players: 0 }])).toBe(1);
    expect(peakScale([])).toBe(1);
  });
});

describe('outcomeSegments', () => {
  it('computes percentages against the total in fixed category order', () => {
    const segments = outcomeSegments({ team1: 3, team2: 1, draw: 1, unknown: 1, total: 6 });
    expect(segments.map((s) => s.key)).toEqual(['team1', 'team2', 'draw', 'unknown']);
    expect(segments[0]).toMatchObject({ count: 3, percent: 50 });
    expect(segments[1]).toMatchObject({ count: 1, percent: 16.7 });
    expect(segments.find((s) => s.key === 'unknown')?.percent).toBe(16.7);
  });

  it('yields zero percentages when there are no matches', () => {
    const segments = outcomeSegments({ team1: 0, team2: 0, draw: 0, unknown: 0, total: 0 });
    expect(segments.every((s) => s.percent === 0)).toBe(true);
  });
});

describe('formatDurationRu', () => {
  it('renders minutes and seconds', () => {
    expect(formatDurationRu(1860)).toBe('31 мин 00 сек');
    expect(formatDurationRu(90)).toBe('1 мин 30 сек');
  });

  it('renders seconds-only for sub-minute durations', () => {
    expect(formatDurationRu(45)).toBe('45 сек');
  });

  it('renders a dash for missing durations', () => {
    expect(formatDurationRu(null)).toBe('—');
  });
});

describe('formatHours', () => {
  it('formats hours with the ч suffix', () => {
    expect(formatHours(3.5)).toBe('3,5 ч');
    expect(formatHours(0)).toBe('0 ч');
  });
});
