// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_TIMEOUT_MS } from '@/lib/api';
import { deferred, json } from '@/test-support';
import { SNAPSHOT_LIST_POLL_MS, useConfigFiles } from './useConfigFiles';

const FILES = [
  { name: 'Admins.cfg', size: 10, sha256: 'abc', behavior: 'hot_reload', exists: true },
];

const noop = () => {};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setVisibility(state: 'visible' | 'hidden') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useConfigFiles', () => {
  it('loads the file list on mount', async () => {
    const fetchMock = vi.fn((_input: string) => Promise.resolve(json({ items: FILES })));
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useConfigFiles('srv-1', noop));

    await waitFor(() => expect(result.current.files).toEqual(FILES));
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/servers/srv-1/configs');
  });

  it('reports a failed load in Russian and keeps the list empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({ error: 'boom' }, 500))),
    );
    const onError = vi.fn();

    const { result } = renderHook(() => useConfigFiles('srv-1', onError));

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(typeof onError.mock.calls[0]?.[0]).toBe('string');
    expect(result.current.files).toEqual([]);
  });

  it('reloads when the tab becomes visible again', async () => {
    const fetchMock = vi.fn((_input: string) => Promise.resolve(json({ items: FILES })));
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useConfigFiles('srv-1', noop));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    act(() => setVisibility('visible'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('ignores a tab that went to the background', async () => {
    const fetchMock = vi.fn((_input: string) => Promise.resolve(json({ items: FILES })));
    vi.stubGlobal('fetch', fetchMock);
    renderHook(() => useConfigFiles('srv-1', noop));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    act(() => setVisibility('hidden'));
    await act(async () => {});

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops refreshing on tab return after a hard failure (no such route)', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(json({ error: 'not_found' }, 404)));
    vi.stubGlobal('fetch', fetchMock);
    const onError = vi.fn();
    renderHook(() => useConfigFiles('srv-1', onError));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

    act(() => setVisibility('visible'));
    await act(async () => {});

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports an external server as unavailable, not as an error to retry', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(json({ error: 'external_server', message: 'x' }, 409)),
    );
    vi.stubGlobal('fetch', fetchMock);
    const onError = vi.fn();
    const { result } = renderHook(() => useConfigFiles('srv-1', onError));

    await waitFor(() => expect(result.current.unavailable).toBe('external'));
    act(() => setVisibility('visible'));
    await act(async () => {});

    expect(onError).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a caller without config:view as forbidden', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({ error: 'forbidden' }, 403))),
    );
    const onError = vi.fn();
    const { result } = renderHook(() => useConfigFiles('srv-1', onError));

    await waitFor(() => expect(result.current.unavailable).toBe('forbidden'));
    expect(onError).not.toHaveBeenCalled();
  });

  it('stops listening for tab returns after unmount', async () => {
    const fetchMock = vi.fn((_input: string) => Promise.resolve(json({ items: FILES })));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = renderHook(() => useConfigFiles('srv-1', noop));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    unmount();
    act(() => setVisibility('visible'));
    await act(async () => {});

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a read-only snapshot source and re-reads its list on a timer (#212)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      const fetchMock = vi.fn((_input: string) =>
        Promise.resolve(
          json({ items: FILES, read_only: true, snapshot_at: '2026-10-19T10:00:00.000Z' }),
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      const { result } = renderHook(() => useConfigFiles('srv-ext', noop));
      await waitFor(() =>
        expect(result.current.source).toEqual({
          readOnly: true,
          snapshotAt: '2026-10-19T10:00:00.000Z',
        }),
      );
      const before = fetchMock.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SNAPSHOT_LIST_POLL_MS);
      });
      expect(fetchMock.mock.calls.length).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a list without read_only as writable and does not poll it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fetchMock = vi.fn((_input: string) => Promise.resolve(json({ items: FILES })));
      vi.stubGlobal('fetch', fetchMock);
      const { result } = renderHook(() => useConfigFiles('srv-1', noop));
      await waitFor(() => expect(result.current.files).toEqual(FILES));
      expect(result.current.source).toEqual({ readOnly: false });
      const before = fetchMock.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SNAPSHOT_LIST_POLL_MS * 2);
      });
      expect(fetchMock.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the list of the new server when the old server answers last', async () => {
    const OLD_FILES = [{ ...FILES[0], name: 'Old.cfg' }];
    const slowOld = deferred<Response>();
    const fetchMock = vi.fn((input: string) =>
      input.includes('srv-old')
        ? slowOld.promise
        : Promise.resolve(json({ items: FILES, read_only: true, snapshot_at: null })),
    );
    vi.stubGlobal('fetch', fetchMock);
    const { result, rerender } = renderHook(({ id }) => useConfigFiles(id, noop), {
      initialProps: { id: 'srv-old' },
    });

    rerender({ id: 'srv-new' });
    await waitFor(() => expect(result.current.files).toEqual(FILES));
    await act(async () => slowOld.resolve(json({ items: OLD_FILES })));

    expect(result.current.files).toEqual(FILES);
    expect(result.current.source).toEqual({ readOnly: true, snapshotAt: null });
  });

  it('keeps the newer list when two refreshes of one server settle out of order', async () => {
    const slowFirst = deferred<Response>();
    const fetchMock = vi
      .fn<(input: string) => Promise<Response>>()
      .mockReturnValueOnce(slowFirst.promise)
      .mockResolvedValue(json({ items: FILES }));
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useConfigFiles('srv-1', noop));

    await act(async () => {
      await result.current.refreshFiles();
    });
    await act(async () => slowFirst.resolve(json({ items: [] })));

    expect(result.current.files).toEqual(FILES);
  });

  it('does not report the failure of a request that a newer refresh replaced', async () => {
    const slowFirst = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi
        .fn<(input: string) => Promise<Response>>()
        .mockReturnValueOnce(slowFirst.promise)
        .mockResolvedValue(json({ items: FILES })),
    );
    const onError = vi.fn();
    const { result } = renderHook(() => useConfigFiles('srv-1', onError));

    await act(async () => {
      await result.current.refreshFiles();
    });
    await act(async () => slowFirst.resolve(json({ error: 'boom' }, 500)));

    expect(onError).not.toHaveBeenCalled();
    expect(result.current.files).toEqual(FILES);
  });

  it('still fails a hung list read after the default read timeout', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const timer = new AbortController();
        setTimeout(
          () => timer.abort(new DOMException('The operation timed out.', 'TimeoutError')),
          ms,
        );
        return timer.signal;
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_input: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
            }),
        ),
      );
      const onError = vi.fn();
      renderHook(() => useConfigFiles('srv-1', onError));
      expect(onError).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS);
      });

      expect(onError).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
