import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API_TIMEOUT_MS,
  ApiError,
  ApiResponseError,
  apiFetch,
  apiFetchWithMeta,
  apiResult,
  apiSend,
  describeHttpError,
  nullOnHttpError,
} from './api';

const originalEnv = process.env.API_URL;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (originalEnv === undefined) {
    delete process.env.API_URL;
  } else {
    process.env.API_URL = originalEnv;
  }
});

describe('apiFetch', () => {
  it('constructs URL from default API_URL', async () => {
    delete process.env.API_URL;
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/v1/me');

    expect(mockFetch).toHaveBeenCalledWith(
      'http://api:3000/api/v1/me',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('constructs URL by prepending API_URL to path', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: 42 }),
    });
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/v1/servers');

    const calledUrl: string = mockFetch.mock.calls[0]![0];
    expect(calledUrl).toMatch(/\/api\/v1\/servers$/);
  });

  it('sets accept: application/json header', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/v1/me');

    const passedHeaders: Headers = mockFetch.mock.calls[0]![1].headers;
    expect(passedHeaders.get('accept')).toBe('application/json');
  });

  it('sets cache: no-store', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/v1/me');

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('forwards cookie as header', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/v1/me', { cookie: '__Host-sid=abc123' });

    const passedHeaders: Headers = mockFetch.mock.calls[0]![1].headers;
    expect(passedHeaders.get('cookie')).toBe('__Host-sid=abc123');
  });

  it('throws with status on non-ok response', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => 'Forbidden',
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(apiFetch('/api/v1/me')).rejects.toThrow('API /api/v1/me 403: Forbidden');
  });

  it('includes 4xx status in error message', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'Unauthorized',
    });
    vi.stubGlobal('fetch', mockFetch);

    await expect(apiFetch('/api/v1/me')).rejects.toThrow('401');
  });

  it('returns parsed JSON on success', async () => {
    const payload = { steam_id64: '7656119800000001', canonical_name: 'Alice' };
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => payload,
    });
    vi.stubGlobal('fetch', mockFetch);

    const result = await apiFetch<typeof payload>('/api/v1/me');

    expect(result).toEqual(payload);
  });

  it('uses a relative URL when running in a browser context', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    vi.stubGlobal('fetch', mockFetch);
    vi.stubGlobal('window', {});

    await apiFetch('/api/v1/players/search?q=abc');

    expect(mockFetch).toHaveBeenCalledWith(
      '/api/v1/players/search?q=abc',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('sets content-type for body when not provided', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
    });
    vi.stubGlobal('fetch', mockFetch);

    await apiFetch('/api/v1/servers', { method: 'POST', body: JSON.stringify({ name: 'test' }) });

    const passedHeaders: Headers = mockFetch.mock.calls[0]![1].headers;
    expect(passedHeaders.get('content-type')).toBe('application/json');
  });
  it('rejects with an ApiError that carries the HTTP status', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    });
    vi.stubGlobal('fetch', mockFetch);

    const error = await apiFetch('/api/v1/me').catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 503, path: '/api/v1/me' });
  });

  describe('request timeout', () => {
    // #818: без ограничения зависший API держал SSR-рендер до таймаута undici.
    it('bounds every request with a default timeout signal', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
      vi.stubGlobal('fetch', mockFetch);

      await apiFetch('/api/v1/me');

      expect(timeout).toHaveBeenCalledWith(API_TIMEOUT_MS);
      expect(mockFetch.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
    });

    it('fails fast when the API does not answer in time', async () => {
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(
        AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError')),
      );
      const hungFetch = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            if (init.signal?.aborted) reject(init.signal.reason);
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
          }),
      );
      vi.stubGlobal('fetch', hungFetch);

      await expect(apiFetch('/api/v1/me')).rejects.toMatchObject({ name: 'TimeoutError' });
    });

    it('keeps a signal the caller passed instead of the default timeout', async () => {
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      const mockFetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
      vi.stubGlobal('fetch', mockFetch);
      const controller = new AbortController();

      await apiFetch('/api/v1/me', { signal: controller.signal });

      expect(timeout).not.toHaveBeenCalled();
      expect(mockFetch.mock.calls[0]![1].signal).toBe(controller.signal);
    });
  });
});

describe('apiFetch errors', () => {
  it('throws an ApiError carrying the HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 404 })));
    const error = await apiFetch('/api/v1/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
    expect((error as ApiError).message).toBe('API /api/v1/x 404: nope');
  });
});

describe('apiFetch response validation (#819)', () => {
  const requireName = (body: unknown): { name: string } => {
    if (
      typeof body !== 'object' ||
      body === null ||
      typeof (body as { name?: unknown }).name !== 'string'
    ) {
      throw new Error('name must be a string');
    }
    return body as { name: string };
  };

  it('returns the body the parse check accepted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ name: 'a' })));
    await expect(apiFetch('/api/v1/x', { parse: requireName })).resolves.toEqual({ name: 'a' });
  });

  it('rejects a body that fails the parse check with ApiResponseError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ other: 1 })));
    const error = await apiFetch('/api/v1/x', { parse: requireName }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiResponseError);
    expect((error as Error).message).toBe(
      'API /api/v1/x returned an unexpected body: name must be a string',
    );
  });

  it('reports a non-JSON 2xx body as ApiResponseError instead of a SyntaxError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })));
    await expect(apiFetch('/api/v1/x')).rejects.toBeInstanceOf(ApiResponseError);
  });

  it('answers a 204 with undefined and hands undefined to parse', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
    await expect(apiFetch('/api/v1/x')).resolves.toBeUndefined();
    await expect(apiFetch('/api/v1/x', { parse: requireName })).rejects.toBeInstanceOf(
      ApiResponseError,
    );
  });

  it('does not pass parse to fetch', async () => {
    const mockFetch = vi.fn().mockResolvedValue(Response.json({ name: 'a' }));
    vi.stubGlobal('fetch', mockFetch);
    await apiFetch('/api/v1/x', { parse: requireName });
    expect(mockFetch.mock.calls[0]?.[1]).not.toHaveProperty('parse');
  });
});

describe('apiFetch request building', () => {
  it('sends credentials include by default and lets the caller override it', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', mockFetch);
    await apiFetch('/api/v1/x');
    await apiFetch('/api/v1/x', { credentials: 'omit' });
    expect(mockFetch.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(mockFetch.mock.calls[1]?.[1]).toEqual(expect.objectContaining({ credentials: 'omit' }));
  });

  it('serialises `json` into the body and marks it as JSON', async () => {
    const mockFetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', mockFetch);
    await apiFetch('/api/v1/x', { method: 'POST', json: { a: 1 } });
    const init = mockFetch.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"a":1}');
    expect((init.headers as Headers).get('content-type')).toBe('application/json');
    expect(init).not.toHaveProperty('json');
  });

  it('serialises an empty-object `json` body the way pages sent JSON.stringify({})', async () => {
    const mockFetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', mockFetch);
    await apiFetch('/api/v1/x', { method: 'POST', json: {} });
    expect((mockFetch.mock.calls[0]?.[1] as RequestInit).body).toBe('{}');
  });

  it('applies a custom timeoutMs and drops the timeout with timeoutMs: null', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', mockFetch);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await apiFetch('/api/v1/x', { timeoutMs: 123 });
    expect(timeout).toHaveBeenCalledWith(123);
    timeout.mockClear();
    await apiFetch('/api/v1/x', { timeoutMs: null });
    expect(timeout).not.toHaveBeenCalled();
    expect((mockFetch.mock.calls[1]?.[1] as RequestInit).signal).toBeUndefined();
  });

  it('leaves a mutation unbounded by default and bounds a read', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', mockFetch);
    await apiFetch('/api/v1/x', { method: 'POST', json: {} });
    await apiFetch('/api/v1/x', { method: 'get' });
    expect((mockFetch.mock.calls[0]?.[1] as RequestInit).signal).toBeUndefined();
    expect((mockFetch.mock.calls[1]?.[1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('combines the caller signal with an explicit timeoutMs', async () => {
    const mockFetch = vi.fn().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', mockFetch);
    const caller = new AbortController();
    await apiFetch('/api/v1/x', { signal: caller.signal, timeoutMs: 5000 });
    const sent = (mockFetch.mock.calls[0]?.[1] as RequestInit).signal as AbortSignal;
    expect(sent).not.toBe(caller.signal);
    expect(sent.aborted).toBe(false);
    caller.abort();
    expect(sent.aborted).toBe(true);
  });

  it('keeps the full response text on ApiError while the message stays truncated', async () => {
    const long = 'x'.repeat(500);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(long, { status: 500 })));
    const error = (await apiFetch('/api/v1/x').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.responseText).toBe(long);
    expect(error.message).toBe(`API /api/v1/x 500: ${'x'.repeat(200)}`);
  });

  it('still reports the status when the error body cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }));
    const error = (await apiFetch('/api/v1/x').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(502);
    expect(error.responseText).toBe('');
  });
});

describe('apiFetchWithMeta', () => {
  it('returns the decoded body together with the response headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(Response.json([{ id: 1 }], { headers: { 'x-total-count': '1500' } })),
    );

    const { data, headers } = await apiFetchWithMeta<Array<{ id: number }>>('/api/v1/x');

    expect(data).toEqual([{ id: 1 }]);
    expect(headers.get('x-total-count')).toBe('1500');
  });

  it('shares the transport with apiFetch: URL, cookie and default read timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const mockFetch = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', mockFetch);

    await apiFetchWithMeta('/api/v1/x', { cookie: 'sid=abc' });

    expect(mockFetch.mock.calls[0]![0]).toMatch(/\/api\/v1\/x$/);
    expect(new Headers(mockFetch.mock.calls[0]![1].headers).get('cookie')).toBe('sid=abc');
    expect(timeout).toHaveBeenCalledWith(API_TIMEOUT_MS);
  });

  it('throws the same ApiError and ApiResponseError as apiFetch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('nope', { status: 404 })));
    await expect(apiFetchWithMeta('/api/v1/x')).rejects.toMatchObject({ status: 404 });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })));
    await expect(apiFetchWithMeta('/api/v1/x')).rejects.toBeInstanceOf(ApiResponseError);
  });

  it('applies the parse check to the body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ a: 1 })));
    await expect(
      apiFetchWithMeta('/api/v1/x', {
        parse: () => {
          throw new Error('bad shape');
        },
      }),
    ).rejects.toBeInstanceOf(ApiResponseError);
  });
});

describe('apiSend', () => {
  it('resolves without reading the body, so an empty or non-JSON 2xx is fine', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not json', { status: 200 })));
    await expect(apiSend('/api/v1/x', { method: 'POST', json: {} })).resolves.toBeUndefined();
  });

  it('throws ApiError with the status and body of a non-2xx answer', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));
    const error = (await apiSend('/api/v1/x').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(500);
    expect(error.responseText).toBe('boom');
  });

  it('propagates a network failure unchanged', async () => {
    const failure = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(apiSend('/api/v1/x')).rejects.toBe(failure);
  });
});

describe('ApiError.jsonBody', () => {
  it('decodes a JSON error body', () => {
    const error = new ApiError('/api/v1/x', 409, '{"error":"busy","message":"Занят"}');
    expect(error.jsonBody<{ message: string }>()?.message).toBe('Занят');
  });

  it('returns null for an empty or non-JSON body', () => {
    expect(new ApiError('/api/v1/x', 500, '').jsonBody()).toBeNull();
    expect(new ApiError('/api/v1/x', 502, '<html>').jsonBody()).toBeNull();
  });
});

describe('ApiError.codeOrStatus', () => {
  it('prefers the API error code and falls back to the status', () => {
    expect(new ApiError('/x', 409, '{"error":"name_taken"}').codeOrStatus()).toBe('name_taken');
    expect(new ApiError('/x', 500, '{"message":"boom"}').codeOrStatus()).toBe(500);
    expect(new ApiError('/x', 502, '<html>').codeOrStatus()).toBe(502);
    expect(new ApiError('/x', 503, 'null').codeOrStatus()).toBe(503);
    expect(new ApiError('/x', 400, '{"error":{"nested":1}}').codeOrStatus()).toBe(400);
  });
});

describe('apiResult', () => {
  it('wraps a decoded body as ok', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ a: 1 })));
    await expect(apiResult('/api/v1/x')).resolves.toEqual({ ok: true, data: { a: 1 } });
  });

  it('returns an error status as a value carrying the ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{"error":"nope"}', { status: 422 })),
    );
    const result = await apiResult('/api/v1/x');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBeInstanceOf(ApiError);
    expect(result.error.status).toBe(422);
    expect(result.error.jsonBody()).toEqual({ error: 'nope' });
  });

  it('with discardBody accepts an empty or non-JSON 2xx answer and strips the option from fetch', async () => {
    const mockFetch = vi.fn().mockResolvedValue(new Response('not json', { status: 200 }));
    vi.stubGlobal('fetch', mockFetch);
    await expect(apiResult('/api/v1/x', { method: 'DELETE', discardBody: true })).resolves.toEqual({
      ok: true,
      data: undefined,
    });
    expect(mockFetch.mock.calls[0]?.[1]).not.toHaveProperty('discardBody');
  });

  it('still throws a network failure, an abort and a malformed 2xx body', async () => {
    const failure = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(apiResult('/api/v1/x')).rejects.toBe(failure);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })));
    await expect(apiResult('/api/v1/x')).rejects.toBeInstanceOf(ApiResponseError);
  });
});

describe('nullOnHttpError', () => {
  it('turns an API error status into null', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status: 403 })));
    await expect(apiFetch('/api/v1/x').catch(nullOnHttpError)).resolves.toBeNull();
  });

  it('rethrows a network failure and a malformed body', async () => {
    const failure = new TypeError('Failed to fetch');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(apiFetch('/api/v1/x').catch(nullOnHttpError)).rejects.toBe(failure);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>', { status: 200 })));
    await expect(apiFetch('/api/v1/x').catch(nullOnHttpError)).rejects.toBeInstanceOf(
      ApiResponseError,
    );
  });
});

describe('describeHttpError', () => {
  it('renders an API answer as HTTP <status>, with the body on request', () => {
    const error = new ApiError('/api/v1/x', 409, 'conflict');
    expect(describeHttpError(error)).toBe('HTTP 409');
    expect(describeHttpError(error, true)).toBe('HTTP 409: conflict');
  });

  it('falls back to the error message for anything else', () => {
    expect(describeHttpError(new TypeError('Failed to fetch'))).toBe('Failed to fetch');
    expect(describeHttpError('plain')).toBe('plain');
  });
});

describe('garnison-backend error envelope', () => {
  const envelope =
    '{"code":"reauth_required","message":"log in again","details":{"permission":"roles:manage"},"request_id":"01a23a9a-bcf2-75e3-8330-bd222973223f"}';

  it('reads code, details and request_id from the envelope', () => {
    const error = new ApiError('/api/v1/roles', 403, envelope);
    expect(error.errorCode()).toBe('reauth_required');
    expect(error.codeOrStatus()).toBe('reauth_required');
    expect(error.errorBody()?.details).toEqual({ permission: 'roles:manage' });
    expect(error.requestId()).toBe('01a23a9a-bcf2-75e3-8330-bd222973223f');
  });

  it('reads a string `code` from a body that is not the full envelope', () => {
    const error = new ApiError('/api/v1/x', 409, '{"code":"config_conflict","message":"stale"}');
    expect(error.errorCode()).toBe('config_conflict');
    expect(new ApiError('/api/v1/x', 400, '{"code":"x_y"}').errorCode()).toBe('x_y');
    expect(new ApiError('/api/v1/x', 400, '{"code":42}').errorCode()).toBeUndefined();
    expect(new ApiError('/api/v1/x', 400, '"code"').errorCode()).toBeUndefined();
    expect(new ApiError('/api/v1/x', 502, '<html>').errorCode()).toBeUndefined();
  });

  it('still reads the old `{error}` body', () => {
    const error = new ApiError('/api/v1/x', 409, '{"error":"conflict"}');
    expect(error.errorCode()).toBe('conflict');
    expect(error.errorBody()).toBeNull();
    expect(error.requestId()).toBeUndefined();
  });
});

describe('Origin on server-side mutations', () => {
  const originalOrigin = process.env.APP_ORIGIN;
  afterEach(() => {
    if (originalOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = originalOrigin;
  });

  function sentHeaders(mock: ReturnType<typeof vi.fn>): Headers {
    return (mock.mock.calls[0]?.[1] as RequestInit).headers as Headers;
  }

  it('sets APP_ORIGIN on a POST and leaves reads alone', async () => {
    process.env.APP_ORIGIN = 'https://panel.test';
    const post = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', post);
    await apiSend('/api/v1/auth/logout', { method: 'POST' });
    expect(sentHeaders(post).get('origin')).toBe('https://panel.test');

    const get = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', get);
    await apiFetch('/api/v1/me');
    expect(sentHeaders(get).has('origin')).toBe(false);
  });

  it('sends no Origin when APP_ORIGIN is unset', async () => {
    delete process.env.APP_ORIGIN;
    const post = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', post);
    await apiSend('/api/v1/auth/logout', { method: 'POST' });
    expect(sentHeaders(post).has('origin')).toBe(false);
  });
});
