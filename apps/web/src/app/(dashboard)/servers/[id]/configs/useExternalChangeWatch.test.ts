// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_TIMEOUT_MS } from '@/lib/api';
import { POLL_MS } from './config-model';
import { useExternalChangeWatch } from './useExternalChangeWatch';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useExternalChangeWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  function mount(onExternalChange = vi.fn()) {
    return renderHook(() =>
      useExternalChangeWatch(
        'srv',
        'Server.cfg',
        { current: 'Server.cfg' },
        { current: 'base-sha' },
        onExternalChange,
      ),
    );
  }

  it('does not start a second request while the previous one is still in flight', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    mount();

    await vi.advanceTimersByTimeAsync(POLL_MS * 3);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bounds each poll by the API timeout on top of the effect signal', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal('fetch', fetchMock);
    mount();

    await vi.advanceTimersByTimeAsync(POLL_MS);

    expect(timeoutSpy).toHaveBeenCalledWith(API_TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a newer sha found on disk', async () => {
    const onExternalChange = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ content: 'new', sha256: 'disk-sha' }), { status: 200 }),
        ),
      ),
    );
    mount(onExternalChange);

    await vi.advanceTimersByTimeAsync(POLL_MS);

    expect(onExternalChange).toHaveBeenCalledWith({ sha: 'disk-sha', content: 'new' });
  });
});
