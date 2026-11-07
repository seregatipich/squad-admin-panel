import { describe, expect, it } from 'vitest';
import {
  analyticsHints,
  averageMatchesPerDay,
  decidedMatchPercent,
  findPeakHour,
  formatDurationRu,
  formatHour,
  formatHours,
  hoursPerPlayer,
  outcomeSegments,
  peakScale,
  sharePercent,
  windowDaySpan,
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

describe('findPeakHour', () => {
  it('returns the earliest hour when it is the only peak', () => {
    expect(
      findPeakHour([
        { hour: 0, peak_players: 0 },
        { hour: 3, peak_players: 4 },
        { hour: 9, peak_players: 11 },
      ]),
    ).toEqual({ hour: 9, peak_players: 11 });
  });

  it('keeps the earlier hour when two hours tie', () => {
    expect(
      findPeakHour([
        { hour: 2, peak_players: 8 },
        { hour: 18, peak_players: 8 },
      ]),
    ).toEqual({ hour: 2, peak_players: 8 });
  });

  it('returns null when nobody was online', () => {
    expect(findPeakHour([{ hour: 0, peak_players: 0 }])).toBeNull();
    expect(findPeakHour([])).toBeNull();
  });
});

describe('window and share helpers', () => {
  it('counts the days between two instants and refuses a broken window', () => {
    expect(windowDaySpan('2026-07-01T00:00:00.000Z', '2026-07-08T00:00:00.000Z')).toBe(7);
    expect(windowDaySpan(undefined, '2026-07-08T00:00:00.000Z')).toBe(1);
    expect(windowDaySpan('later', 'earlier')).toBe(1);
  });

  it('averages matches per day and hours per player', () => {
    expect(averageMatchesPerDay(10, 7)).toBe(1.4);
    expect(averageMatchesPerDay(10, 0)).toBe(0);
    expect(hoursPerPlayer(5, 2)).toBe(2.5);
    expect(hoursPerPlayer(5, 0)).toBeNull();
  });

  it('rounds a share to one decimal and treats an empty total as zero', () => {
    expect(sharePercent(1, 6)).toBe(16.7);
    expect(sharePercent(1, 0)).toBe(0);
    expect(decidedMatchPercent({ team1: 3, team2: 1, draw: 1, unknown: 1, total: 6 })).toBe(66.7);
    expect(decidedMatchPercent({ team1: 0, team2: 0, draw: 0, unknown: 0, total: 0 })).toBeNull();
  });
});

describe('analyticsHints', () => {
  const data = {
    server_id: null,
    from: '2026-07-01T00:00:00.000Z',
    to: '2026-07-08T00:00:00.000Z',
    summary: {
      total_matches: 14,
      total_online_hours: 10,
      unique_players: 4,
      avg_match_duration_seconds: 1800,
    },
    peak_by_hour: [
      { hour: 0, peak_players: 0 },
      { hour: 21, peak_players: 40 },
    ],
    match_outcomes: { team1: 8, team2: 4, draw: 2, unknown: 0, total: 14 },
    popular_maps: [],
    popular_layers: [],
  };

  it('describes the daily rate, the peak hour and the decided share', () => {
    const hints = analyticsHints(data);
    expect(hints.matchesPerDay).toBe('≈ 2 в день');
    expect(hints.hoursPerPlayer).toBe('2,5 ч на игрока');
    expect(hints.peakOnline).toBe('Пик: 40 в 21:00 UTC');
    expect(hints.countedMatches).toBe('Учтено матчей: 14');
    expect(hints.decidedMatches).toBe('С победителем: 85,7%');
  });

  it('says so when the window has no players and no peak', () => {
    const hints = analyticsHints({
      ...data,
      summary: { ...data.summary, unique_players: 0, total_matches: 0 },
      peak_by_hour: [{ hour: 0, peak_players: 0 }],
      match_outcomes: { team1: 0, team2: 0, draw: 0, unknown: 0, total: 0 },
    });
    expect(hints.hoursPerPlayer).toBe('Нет игроков за период');
    expect(hints.peakOnline).toBe('Пика за период нет');
    expect(hints.decidedMatches).toBeNull();
  });
});
