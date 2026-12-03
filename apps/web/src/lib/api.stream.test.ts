import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiStream } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stubFetch(response: Response) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('apiStream', () => {
  it('returns the 2xx response unread, asking for NDJSON by default', async () => {
    const fetchMock = stubFetch(
      new Response('{"id":1}\n{"id":2}\n', {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      }),
    );

    const res = await apiStream('/api/v1/events?limit=2', { cookie: '__Host-sid=s' });

    expect(res.bodyUsed).toBe(false);
    expect(await res.text()).toBe('{"id":1}\n{"id":2}\n');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toMatch(/\/api\/v1\/events\?limit=2$/);
    const headers = new Headers(init?.headers);
    expect(headers.get('accept')).toBe('application/x-ndjson');
    expect(headers.get('cookie')).toBe('__Host-sid=s');
    expect(init).not.toHaveProperty('accept');
  });

  it('does not put the read timeout on a stream unless asked', async () => {
    const fetchMock = stubFetch(new Response('', { status: 200 }));
    await apiStream('/api/v1/events');
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeUndefined();

    await apiStream('/api/v1/events', { timeoutMs: 5000, accept: 'text/csv' });
    const init = fetchMock.mock.calls[1]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get('accept')).toBe('text/csv');
  });

  it('maps a non-2xx answer to ApiError with the backend envelope', async () => {
    stubFetch(
      new Response(
        JSON.stringify({ code: 'forbidden', message: 'no', details: null, request_id: 'r1' }),
        { status: 403 },
      ),
    );
    const error = await apiStream('/api/v1/events').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(403);
    expect((error as ApiError).errorCode()).toBe('forbidden');
    expect((error as ApiError).requestId()).toBe('r1');
  });
});
