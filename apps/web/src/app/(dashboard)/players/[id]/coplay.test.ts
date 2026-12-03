import { describe, expect, it } from 'vitest';
import { coplayUrl, parseCoplayPartners } from './coplay';

const partner = {
  player_id: 7,
  last_name: 'Друг',
  minutes_together: 60,
  minutes_same_team: 30,
  last_together_at: '2026-10-01T10:00:00Z',
};

describe('coplayUrl', () => {
  it('asks GET /players/{id}/coplay without a query (the backend takes none)', () => {
    expect(coplayUrl('42')).toBe('/api/v1/players/42/coplay');
    expect(coplayUrl('../x')).toBe('/api/v1/players/..%2Fx/coplay');
  });
});

describe('parseCoplayPartners', () => {
  it('returns the partners of a well-formed array', () => {
    expect(parseCoplayPartners([partner, { ...partner, last_name: null }])).toEqual([
      partner,
      { ...partner, last_name: null },
    ]);
  });

  it('rejects the old envelope and malformed rows', () => {
    expect(parseCoplayPartners({ partners: [partner] })).toBeNull();
    expect(parseCoplayPartners([{ ...partner, player_id: '7' }])).toBeNull();
    expect(parseCoplayPartners(null)).toBeNull();
  });
});
