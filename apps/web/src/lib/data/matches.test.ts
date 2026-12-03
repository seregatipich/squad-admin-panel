// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getMatch, listLayers, listMatchCombat, listMatches, listMatchPlayers } from './matches';

function stubFetch(answer: (url: URL) => unknown) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://panel.test');
      urls.push(url.pathname + url.search);
      return Promise.resolve(new Response(JSON.stringify(answer(url))));
    }),
  );
  return urls;
}

afterEach(() => vi.unstubAllGlobals());

describe('matches requests', () => {
  it('maps the list filters onto the keys of MatchesQuery and nothing else', async () => {
    const urls = stubFetch(() => ({ items: [], next_cursor: null }));
    await listMatches({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-02T00:00:00.000Z',
      serverId: 'srv',
      layer: 'Narva_RAAS_v1',
      playerId: '7',
      cursor: 'c1',
      limit: 50,
    });
    await listMatches();
    expect(urls[0]).toBe(
      '/api/v1/matches?from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-02T00%3A00%3A00.000Z&server_id=srv&layer=Narva_RAAS_v1&player_id=7&cursor=c1&limit=50',
    );
    expect(urls[1]).toBe('/api/v1/matches');
  });

  it('reads one match, its players and its feed from the match routes', async () => {
    const urls = stubFetch(() => ({ items: [], next_cursor: null }));
    await getMatch('0a1b');
    await listMatchPlayers('0a1b');
    await listMatchCombat('0a1b', {
      playerId: '5',
      types: ['death', 'revive'],
      teamkill: true,
      cursor: 'x',
      limit: 50,
    });
    expect(urls).toEqual([
      '/api/v1/matches/0a1b',
      '/api/v1/matches/0a1b/players',
      '/api/v1/matches/0a1b/combat?player_id=5&type=death%2Crevive&teamkill=true&cursor=x&limit=50',
    ]);
  });

  it('collects every page of /layers', async () => {
    const urls = stubFetch((url) =>
      url.searchParams.get('cursor')
        ? { items: [{ code: 'B', name: 'B', map: 'B', game_mode: 'RAAS' }], next_cursor: null }
        : { items: [{ code: 'A', name: 'A', map: 'A', game_mode: 'RAAS' }], next_cursor: 'p2' },
    );
    expect((await listLayers()).map((layer) => layer.code)).toEqual(['A', 'B']);
    expect(urls).toEqual(['/api/v1/layers?limit=200', '/api/v1/layers?cursor=p2&limit=200']);
  });
});
