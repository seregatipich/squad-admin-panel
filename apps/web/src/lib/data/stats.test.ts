// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLeaderboard, listSeasons } from './stats';

afterEach(() => vi.unstubAllGlobals());

describe('stats requests', () => {
  it('maps the leaderboard query onto the keys of LeaderboardQuery', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        urls.push(String(input));
        return Promise.resolve(new Response(JSON.stringify({ items: [], next_cursor: null })));
      }),
    );
    await getLeaderboard({ period: 'season', metric: 'kd', serverId: 's', seasonId: 4 });
    await getLeaderboard({ period: 'day', metric: 'kills', periodStart: '2026-12-01T00:00:00Z' });
    await listSeasons();
    expect(urls).toEqual([
      '/api/v1/leaderboards?period=season&metric=kd&server_id=s&season_id=4',
      '/api/v1/leaderboards?period=day&metric=kills&period_start=2026-12-01T00%3A00%3A00Z',
      '/api/v1/seasons?limit=200',
    ]);
  });
});
