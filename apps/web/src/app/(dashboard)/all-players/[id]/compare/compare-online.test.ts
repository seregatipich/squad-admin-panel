import { describe, expect, it } from 'vitest';
import {
  buildCompareWeekGrid,
  type CompareOnlineResponse,
  compareOnlinePath,
  nextWeekEndDay,
  overlapTotalSeconds,
  parseCompareOnlineResponse,
  prevWeekEndDay,
  summaryLabel,
} from './compare-online';

const WEEK_START = Date.parse('2026-06-29T00:00:00.000Z'); // week ending 2026-07-05

const interval = (from: string, to: string) => ({ server_id: 'srv-1', from, to });

const BODY: CompareOnlineResponse = {
  from: '2026-06-29T00:00:00Z',
  to: '2026-07-06T00:00:00Z',
  players: [
    {
      player_id: 1,
      minutes: 60,
      intervals: [interval('2026-06-30T10:00:00Z', '2026-06-30T11:00:00Z')],
    },
    {
      player_id: 2,
      minutes: 60,
      intervals: [interval('2026-06-30T10:30:00Z', '2026-06-30T11:30:00Z')],
    },
  ],
  overlaps: [{ ...interval('2026-06-30T10:30:00Z', '2026-06-30T11:00:00Z'), players: [1, 2] }],
};

describe('compareOnlinePath', () => {
  it('asks GET /players/compare-online with both ids and the period', () => {
    const url = new URL(compareOnlinePath(1, 2, 'F', 'T'), 'http://x');
    expect(url.pathname).toBe('/api/v1/players/compare-online');
    expect(url.searchParams.get('players')).toBe('1,2');
    expect(url.searchParams.get('from')).toBe('F');
    expect(url.searchParams.get('to')).toBe('T');
  });
});

describe('buildCompareWeekGrid', () => {
  it('produces 7 days x 24 hour cells', () => {
    const grid = buildCompareWeekGrid({ players: [], overlaps: [] }, WEEK_START);
    expect(grid.days).toHaveLength(7);
    for (const row of grid.cells) expect(row).toHaveLength(24);
  });

  it('fills each player and the overlap from the backend intervals', () => {
    const grid = buildCompareWeekGrid(BODY, WEEK_START);
    const ten = grid.cells[1]?.[10];
    const eleven = grid.cells[1]?.[11];
    expect(ten).toMatchObject({ aSeconds: 3600, bSeconds: 1800, overlapSeconds: 1800 });
    expect(eleven).toMatchObject({ aSeconds: 0, bSeconds: 1800, overlapSeconds: 0 });
  });
});

describe('overlapTotalSeconds / summaryLabel', () => {
  it('adds up the overlaps the backend returned', () => {
    expect(overlapTotalSeconds(BODY.overlaps)).toBe(1800);
    expect(overlapTotalSeconds([])).toBe(0);
  });

  it('formats the summary line', () => {
    expect(summaryLabel(90 * 60, 2)).toBe('Совместный онлайн за период: 1ч 30м · совпадений: 2');
    expect(summaryLabel(0, 0)).toBe('Совместный онлайн за период: 0м · совпадений: 0');
  });
});

describe('week navigation day-key math', () => {
  it('moves by exactly 7 days and back', () => {
    expect(prevWeekEndDay('2026-07-05')).toBe('2026-06-28');
    expect(nextWeekEndDay('2026-07-05')).toBe('2026-07-12');
    expect(nextWeekEndDay(prevWeekEndDay('2026-07-05'))).toBe('2026-07-05');
  });
});

describe('parseCompareOnlineResponse', () => {
  it('accepts a well-formed body', () => {
    expect(parseCompareOnlineResponse(BODY)).toEqual(BODY);
  });

  it('rejects a body with fewer than two players', () => {
    expect(parseCompareOnlineResponse({ ...BODY, players: [BODY.players[0]] })).toBeNull();
  });

  it('rejects malformed players, overlaps or period', () => {
    expect(
      parseCompareOnlineResponse({ ...BODY, players: [{ player_id: '1' }, BODY.players[1]] }),
    ).toBeNull();
    expect(parseCompareOnlineResponse({ ...BODY, overlaps: [{ from: 'x' }] })).toBeNull();
    expect(parseCompareOnlineResponse({ ...BODY, from: null })).toBeNull();
    expect(parseCompareOnlineResponse(null)).toBeNull();
  });
});
