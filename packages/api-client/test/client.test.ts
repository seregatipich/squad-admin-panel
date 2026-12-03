import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/client.js';
import type { AuthFailure } from '../src/errors.js';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ME = {
  kind: 'session',
  player: { id: 7, steam_id: '76561198000000001', eos_id: null, name: 'Owner' },
  session: { id: 's', login_at: '2026-12-03T06:00:00Z', dangerous_until: '2026-12-03T06:15:00Z' },
  service_account: null,
  discord: null,
};

describe('createApiClient', () => {
  it('joins the base URL and the schema path and sends the configured headers', async () => {
    const fetch = vi.fn(async (_request: Request) => json(200, ME));
    const client = createApiClient({
      baseUrl: 'http://api.test/api/v1',
      fetch,
      headers: { cookie: '__Host-sid=abc', origin: 'https://panel.test' },
    });

    const { data, error } = await client.GET('/me');

    expect(error).toBeUndefined();
    expect(data?.player?.id).toBe(7);
    const request = fetch.mock.calls[0]?.[0];
    expect(request?.url).toBe('http://api.test/api/v1/me');
    expect(request?.headers.get('cookie')).toBe('__Host-sid=abc');
    expect(request?.headers.get('origin')).toBe('https://panel.test');
  });

  it('serialises a JSON body for POST', async () => {
    const fetch = vi.fn(async (_request: Request) => new Response(null, { status: 204 }));
    const client = createApiClient({ baseUrl: 'http://api.test/api/v1', fetch });

    const { response } = await client.POST('/setup/claim-token', { body: { token: 't' } });

    expect(response.status).toBe(204);
    const request = fetch.mock.calls[0]?.[0];
    expect(request?.method).toBe('POST');
    expect(await request?.text()).toBe('{"token":"t"}');
  });

  it('reports 401 and 403 reauth_required, and still returns the parsed error', async () => {
    const failures: AuthFailure[] = [];
    const answers = [
      json(401, { code: 'unauthenticated', message: 'm', details: null, request_id: null }),
      json(403, {
        code: 'reauth_required',
        message: 'm',
        details: { permission: 'roles:manage' },
        request_id: null,
      }),
      json(403, { code: 'forbidden', message: 'm', details: null, request_id: null }),
    ];
    const client = createApiClient({
      baseUrl: 'http://api.test/api/v1',
      fetch: async () => answers.shift() ?? json(500, {}),
      onAuthFailure: (failure) => failures.push(failure),
    });

    const first = await client.GET('/me');
    await client.GET('/me');
    await client.GET('/me');

    expect(first.error?.code).toBe('unauthenticated');
    expect(failures).toEqual([{ kind: 'unauthenticated' }, { kind: 'reauth_required' }]);
  });

  it('uses globalThis.fetch looked up at call time by default', async () => {
    const client = createApiClient({ baseUrl: 'http://api.test/api/v1' });
    const patched = vi.fn(async (_request: Request) => json(200, ME));
    vi.stubGlobal('fetch', patched);
    try {
      await client.GET('/me');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(patched).toHaveBeenCalledTimes(1);
  });
});

describe('authFailureMiddleware', () => {
  it('stays silent for answers that are not auth failures', async () => {
    const failures: AuthFailure[] = [];
    const client = createApiClient({
      baseUrl: 'http://api.test/api/v1',
      fetch: async () => json(200, ME),
      onAuthFailure: (failure) => failures.push(failure),
    });

    await client.GET('/me');

    expect(failures).toEqual([]);
  });

  it('still reports a 401 whose body is not JSON', async () => {
    const failures: AuthFailure[] = [];
    const client = createApiClient({
      baseUrl: 'http://api.test/api/v1',
      fetch: async () => new Response('nope', { status: 401 }),
      onAuthFailure: (failure) => failures.push(failure),
    });

    await client.GET('/me');

    expect(failures).toEqual([{ kind: 'unauthenticated' }]);
  });
});
