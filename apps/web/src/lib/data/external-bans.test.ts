// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { externalBanStatus, listBanSources, listExternalBans } from './external-bans';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(body: unknown) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      urls.push(String(input));
      return Promise.resolve(new Response(JSON.stringify(body)));
    }),
  );
  return urls;
}

describe('external bans requests', () => {
  it('maps the query onto the keys of ExternalBansQuery', async () => {
    const urls = stubFetch({ items: [], next_cursor: null });
    await listExternalBans({ sourceId: 3, playerId: 9, active: false, cursor: 'c1', limit: 50 });
    await listExternalBans({ active: true });
    await listExternalBans();
    expect(urls).toEqual([
      '/api/v1/external-bans?source_id=3&player_id=9&active=false&cursor=c1&limit=50',
      '/api/v1/external-bans?active=true',
      '/api/v1/external-bans',
    ]);
  });

  it('unwraps the unpaged source list', async () => {
    const urls = stubFetch({ items: [{ id: 1, name: 'A' }] });
    expect(await listBanSources()).toEqual([{ id: 1, name: 'A' }]);
    expect(urls).toEqual(['/api/v1/ban-sources']);
  });

  it('tells revoked from expired', () => {
    expect(externalBanStatus({ active: true, revoked_at: null })).toBe('active');
    expect(externalBanStatus({ active: false, revoked_at: '2026-12-01T00:00:00Z' })).toBe(
      'revoked',
    );
    expect(externalBanStatus({ active: false, revoked_at: null })).toBe('expired');
  });
});
