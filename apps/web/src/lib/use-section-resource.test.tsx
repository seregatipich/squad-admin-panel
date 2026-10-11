// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSectionResource } from './use-section-resource';

afterEach(() => {
  vi.unstubAllGlobals();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('useSectionResource', () => {
  it.each([401, 403])('hides the section without an error message on %i', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('no', { status })));
    const { result } = renderHook(() => useSectionResource('/api/v1/x'));
    await settle();
    expect(result.current.hidden).toBe(true);
    expect(result.current.errorMessage).toBeNull();
  });

  it('reports another failure in Russian and recovers on refresh', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal('fetch', mockFetch);
    const { result } = renderHook(() => useSectionResource<{ ok: boolean }>('/api/v1/x'));
    await settle();
    expect(result.current.hidden).toBe(false);
    expect(result.current.errorMessage).toBe('Сервер вернул ошибку (код 500).');

    await act(async () => result.current.refresh());
    expect(result.current.data).toEqual({ ok: true });
    expect(result.current.errorMessage).toBeNull();
  });
});
