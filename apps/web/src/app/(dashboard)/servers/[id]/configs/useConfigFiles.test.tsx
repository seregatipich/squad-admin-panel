// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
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
});
