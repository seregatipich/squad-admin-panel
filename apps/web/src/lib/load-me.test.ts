import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, ApiResponseError } from './api';
import { loadMe } from './load-me';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const ME_VIEW = {
  kind: 'session',
  player: { id: 7, steam_id: '7656', eos_id: null, name: 'Owner' },
  session: null,
  service_account: null,
  discord: null,
};

afterEach(() => vi.unstubAllGlobals());

describe('loadMe', () => {
  it('reads /me then /me/permissions and maps them', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/me/permissions')
        ? json(200, {
            permissions: [{ permission: 'clans:manage', servers: null }],
            reauth_required: [],
            roles: [],
          })
        : json(200, ME_VIEW),
    );
    vi.stubGlobal('fetch', fetchMock);

    const me = await loadMe();

    expect(me.player_id).toBe('7');
    expect(me.can_manage_clans).toBe(true);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'http://api:3000/api/v1/me',
      'http://api:3000/api/v1/me/permissions',
    ]);
  });

  it('passes an old-shape /me answer through without asking for permissions', async () => {
    const fetchMock = vi.fn(async () =>
      json(200, {
        player_id: 'p',
        canonical_name: 'x',
        permissions: ['server:view'],
        squad_permissions: [],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    expect((await loadMe()).permissions).toEqual(['server:view']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects a body of neither shape and passes error statuses on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(200, ['not', 'an', 'object'])),
    );
    await expect(loadMe()).rejects.toBeInstanceOf(ApiResponseError);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(401, { code: 'unauthenticated' })),
    );
    await expect(loadMe()).rejects.toBeInstanceOf(ApiError);
  });
});
