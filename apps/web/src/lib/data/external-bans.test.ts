// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBanSource,
  deleteBanSource,
  externalBanStatus,
  listBanSources,
  listExternalBans,
  syncBanSource,
  updateBanSource,
} from './external-bans';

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

  it('sends source mutations through the real routes', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return Promise.resolve(
          init?.method === 'DELETE' ? new Response(null, { status: 204 }) : new Response('{}'),
        );
      }),
    );
    const body = {
      name: 'A',
      url: 'https://x.test',
      format: 'csv' as const,
      trust: 'low' as const,
      reaction: 'none' as const,
      sync_interval_minutes: 15,
    };
    await createBanSource(body);
    await updateBanSource(3, body);
    await syncBanSource(3);
    await deleteBanSource(3);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'POST /api/v1/ban-sources',
      'PUT /api/v1/ban-sources/3',
      'POST /api/v1/ban-sources/3/sync',
      'DELETE /api/v1/ban-sources/3',
    ]);
    expect(calls[0]?.body).toEqual(body);
  });
});
