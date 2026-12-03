// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiResult } from './api';
import { AUTH_FAILURE_EVENT } from './auth-failure';

const body = (code: string) =>
  JSON.stringify({ code, message: 'm', details: null, request_id: null });

function listen() {
  const seen: unknown[] = [];
  const handler = (event: Event) => seen.push((event as CustomEvent).detail);
  window.addEventListener(AUTH_FAILURE_EVENT, handler);
  return { seen, stop: () => window.removeEventListener(AUTH_FAILURE_EVENT, handler) };
}

afterEach(() => vi.unstubAllGlobals());

describe('apiFetch in the browser', () => {
  it.each([
    [401, 'unauthenticated', [{ kind: 'unauthenticated' }]],
    [403, 'reauth_required', [{ kind: 'reauth_required' }]],
    [403, 'forbidden', []],
    [404, 'route_not_found', []],
  ])('announces auth failures only (%i %s)', async (status, code, expected) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body(code), { status })));
    const { seen, stop } = listen();
    const result = await apiResult('/api/v1/roles');
    stop();
    expect(result.ok).toBe(false);
    expect(seen).toEqual(expected);
  });
});
