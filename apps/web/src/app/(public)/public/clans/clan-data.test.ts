import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers({ 'x-forwarded-for': '203.0.113.7' })),
}));

import { getPublicClan, getPublicClans } from './clan-data';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(): ReturnType<typeof vi.fn> {
  const fn = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(new Response('{"items":[],"next_cursor":null}', { status: 200 })),
  );
  vi.stubGlobal('fetch', fn);
  return fn;
}

function forwardedFor(fn: ReturnType<typeof vi.fn>): string | null {
  const init = fn.mock.calls[0]?.[1] as RequestInit | undefined;
  return new Headers(init?.headers).get('x-forwarded-for');
}

// #755: SSR fetches must carry the visitor's IP, otherwise every anonymous
// visitor shares the web container's per-IP rate-limit bucket on the API.
describe('public clan fetchers forward the visitor IP', () => {
  it('getPublicClans sends x-forwarded-for from the incoming request', async () => {
    const fn = stubFetch();
    await getPublicClans();
    expect(forwardedFor(fn)).toBe('203.0.113.7');
  });

  it('getPublicClan sends x-forwarded-for from the incoming request', async () => {
    const fn = stubFetch();
    await getPublicClan('1');
    expect(forwardedFor(fn)).toBe('203.0.113.7');
  });
});

describe('getPublicClans', () => {
  it('asks the first page without query keys', async () => {
    const fn = stubFetch();
    await getPublicClans();
    expect(String(fn.mock.calls[0]?.[0])).toMatch(/\/api\/v1\/public\/clans$/);
  });
});

describe('getPublicClan', () => {
  it('returns null when the API answers 404 or 400 (not a clan id)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 404 })));
    await expect(getPublicClan('missing')).resolves.toBeNull();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 400 })));
    await expect(getPublicClan('abc')).resolves.toBeNull();
  });

  it('rethrows every other API failure instead of masking it as not found', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));
    await expect(getPublicClan('1')).rejects.toThrow(/500/);
  });
});
