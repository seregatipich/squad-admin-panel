import { describe, expect, it } from 'vitest';
import {
  buildQueryString,
  defaultFilters,
  durationSeconds,
  endReasonLabel,
  formatDuration,
  hasActiveFilters,
  isRunning,
  matchesQuery,
  parseFilters,
  safeBackHref,
  winnerLabel,
} from './helpers';

const SERVER = '0a1b2c3d-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-03T12:00:00Z');

describe('filters', () => {
  it('round-trips through the URL and drops what the API would refuse', () => {
    const filters = parseFilters(
      new URLSearchParams(`server=${SERVER}&layer=Narva_RAAS_v1&q=7656119800000000&preset=week`),
    );
    expect(filters).toMatchObject({ server: SERVER, layer: 'Narva_RAAS_v1', preset: 'week' });
    expect(buildQueryString(filters)).toBe(
      `server=${SERVER}&layer=Narva_RAAS_v1&q=7656119800000000&preset=week`,
    );
    expect(parseFilters(new URLSearchParams('server=not-a-uuid&preset=all')).server).toBe('');
    expect(parseFilters(new URLSearchParams('preset=all')).preset).toBe('24h');
    expect(parseFilters(new URLSearchParams('hideSeeding=true&sort=layer'))).toEqual(
      defaultFilters(),
    );
  });

  it('sends no from/to for the default 24 h window and real ISO bounds otherwise', () => {
    expect(matchesQuery(defaultFilters(), { now: NOW })).toEqual({
      from: undefined,
      to: undefined,
      serverId: undefined,
      layer: undefined,
      playerId: undefined,
      cursor: null,
      limit: 50,
    });
    const query = matchesQuery(
      {
        ...defaultFilters(),
        preset: 'custom',
        from: '2026-12-01',
        to: '2026-12-02',
        server: SERVER,
      },
      { now: NOW, cursor: 'c', playerId: '7' },
    );
    expect(query.from).toMatch(/^2026-1[12]-\d\dT/);
    expect(query).toMatchObject({ serverId: SERVER, playerId: '7', cursor: 'c' });
  });

  it('knows when a filter is on', () => {
    expect(hasActiveFilters(defaultFilters())).toBe(false);
    expect(hasActiveFilters({ ...defaultFilters(), layer: 'x' })).toBe(true);
  });
});

describe('match facts', () => {
  const base = { started_at: '2026-12-03T10:00:00Z', ended_at: '2026-12-03T11:05:30Z' };

  it('measures a finished match and calls a running one running', () => {
    expect(durationSeconds(base)).toBe(3930);
    expect(formatDuration(3930)).toBe('1ч 5м');
    expect(formatDuration(95)).toBe('1м 35с');
    expect(durationSeconds({ ...base, ended_at: null })).toBeNull();
    expect(isRunning({ ...base, ended_at: null })).toBe(true);
    expect(isRunning({ started_at: null, ended_at: null })).toBe(false);
  });

  it('names the winner without inventing one', () => {
    const done = { ended_at: base.ended_at, ended_normally: true, rns: null };
    expect(winnerLabel({ ...done, winner_team: 2 })).toBe('Команда 2');
    expect(winnerLabel({ ...done, winner_team: null })).toBe('Ничья');
    expect(winnerLabel({ ...done, winner_team: null, ended_normally: false })).toBe('—');
    expect(
      winnerLabel({ ...done, winner_team: null, rns: { winner_team: 1, tickets: [3, 0] } }),
    ).toBe('Команда 1');
    expect(winnerLabel({ ...done, ended_at: null, winner_team: 1 })).toBe('—');
    expect(endReasonLabel('bridge_gap')).toBe('Пропуск в потоке логов');
  });

  it('accepts only in-app list links as the way back', () => {
    expect(safeBackHref('/matches?server=x')).toBe('/matches?server=x');
    expect(safeBackHref('https://evil.test')).toBe('/matches');
    expect(safeBackHref('//evil.test')).toBe('/matches');
    expect(safeBackHref(undefined)).toBe('/matches');
  });
});
