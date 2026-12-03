import { describe, expect, it } from 'vitest';
import {
  buildQueryString,
  defaultFilters,
  formatValue,
  leaderboardQuery,
  parseFilters,
  seasonLabel,
} from './helpers';

const SERVER = '0a1b2c3d-0000-4000-8000-000000000001';

describe('leaderboard filters', () => {
  it('defaults to kills over the week and keeps the URL clean', () => {
    expect(parseFilters(new URLSearchParams())).toEqual(defaultFilters());
    expect(buildQueryString(defaultFilters())).toBe('');
  });

  it('round-trips and falls back from values the API refuses (the old metric=online)', () => {
    const filters = parseFilters(
      new URLSearchParams(`metric=kd&period=season&season=7&server=${SERVER}`),
    );
    expect(filters).toEqual({ metric: 'kd', period: 'season', server: SERVER, season: '7' });
    expect(buildQueryString(filters)).toBe(`metric=kd&period=season&server=${SERVER}&season=7`);
    const bad = parseFilters(new URLSearchParams('metric=online&period=alltime&server=x&season=2'));
    expect(bad).toEqual(defaultFilters());
  });

  it('sends season_id only with the season period, and never period_start', () => {
    expect(leaderboardQuery({ ...defaultFilters(), season: '3' })).toEqual({
      period: 'week',
      metric: 'kills',
      serverId: undefined,
      seasonId: undefined,
    });
    expect(
      leaderboardQuery({ metric: 'points', period: 'season', server: SERVER, season: '3' }),
    ).toEqual({ period: 'season', metric: 'points', serverId: SERVER, seasonId: 3 });
  });
});

describe('formatting', () => {
  it('shows each metric in its own unit', () => {
    expect(formatValue('kd', 2.456)).toBe('2.46');
    expect(formatValue('rating', 1512.44)).toBe('1512.4');
    expect(formatValue('playtime', 7500)).toBe('2 ч 5 мин');
    expect(formatValue('playtime', 600)).toBe('10 мин');
    expect(formatValue('kills', 1234)).toMatch(/^1\s?234$/);
    expect(seasonLabel({ name: 'Зима', state: 'active' })).toBe('Зима (идёт)');
  });
});
