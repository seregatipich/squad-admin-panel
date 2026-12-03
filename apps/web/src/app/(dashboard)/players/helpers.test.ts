import { describe, expect, it } from 'vitest';
import { buildPlayersViewQuery, normalizePlayersQuery, parsePlayersViewParams } from './helpers';

describe('normalizePlayersQuery', () => {
  it('trims and keeps 1–64 characters', () => {
    expect(normalizePlayersQuery('  Медведь ')).toBe('Медведь');
    expect(normalizePlayersQuery('   ')).toBe('');
    expect(normalizePlayersQuery('x'.repeat(65))).toBe('');
  });
});

describe('players view params', () => {
  it('reads q and online, ignoring the old list parameters', () => {
    const params = new URLSearchParams('q=abc&online=1&sort=nickname&dir=asc&new=1&page=3');
    expect(parsePlayersViewParams(params)).toEqual({ q: 'abc', onlyOnline: true });
  });

  it('falls back to the defaults', () => {
    expect(parsePlayersViewParams(new URLSearchParams())).toEqual({ q: '', onlyOnline: false });
  });

  it('round-trips and omits defaults', () => {
    expect(buildPlayersViewQuery({ q: '', onlyOnline: false })).toBe('');
    const query = buildPlayersViewQuery({ q: ' 7656 ', onlyOnline: true });
    expect(query).toBe('online=1&q=7656');
    expect(parsePlayersViewParams(new URLSearchParams(query))).toEqual({
      q: '7656',
      onlyOnline: true,
    });
  });
});
