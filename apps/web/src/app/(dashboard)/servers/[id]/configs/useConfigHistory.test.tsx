// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import type { Tab } from './config-model';
import { useConfigHistory } from './useConfigHistory';

const VERSION = {
  id: 'v1',
  sha256: 'abc',
  parent_version_id: null,
  author_player_id: 'player-1',
  author_canonical_name: 'Ivan_Admin',
  author_ip: null,
  message: null,
  size: 12,
  created_at: '2026-07-01T00:00:00.000Z',
};

type Route = () => Response;

function stubApi(routes: Record<string, Route>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const path = String(input);
      calls.push(path);
      const route = routes[path];
      if (!route) return Promise.reject(new Error(`unexpected fetch: ${path}`));
      return Promise.resolve(route());
    }),
  );
  return calls;
}

const noop = () => {};

const BASE = '/api/v1/servers/srv-1/configs/Admins.cfg';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useConfigHistory', () => {
  it('loads nothing on the editor tab', async () => {
    const calls = stubApi({});

    renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'editor', noop));
    await act(async () => {});

    expect(calls).toEqual([]);
  });

  it('loads the version list when the history tab opens', async () => {
    const calls = stubApi({ [`${BASE}/history?limit=100`]: () => json({ items: [VERSION] }) });

    const { result } = renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'history', noop));

    await waitFor(() => expect(result.current.versions).toEqual([VERSION]));
    expect(result.current.versionsLoading).toBe(false);
    expect(calls).toEqual([`${BASE}/history?limit=100`]);
  });

  it('loads blame when the blame tab opens', async () => {
    const blame = { lines: [], authors: {} };
    stubApi({ [`${BASE}/blame`]: () => json(blame) });

    const { result } = renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'blame', noop));

    await waitFor(() => expect(result.current.blame).toEqual(blame));
  });

  it('does nothing without an open file', async () => {
    const calls = stubApi({});

    renderHook(() => useConfigHistory('srv-1', null, 'history', noop));
    await act(async () => {});

    expect(calls).toEqual([]);
  });

  it('loads a tab again when the operator returns to it', async () => {
    const calls = stubApi({ [`${BASE}/history?limit=100`]: () => json({ items: [VERSION] }) });
    const { rerender } = renderHook(
      ({ tab }: { tab: Tab }) => useConfigHistory('srv-1', 'Admins.cfg', tab, noop),
      { initialProps: { tab: 'history' as Tab } },
    );
    await waitFor(() => expect(calls).toHaveLength(1));

    rerender({ tab: 'editor' });
    rerender({ tab: 'history' });

    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('reports a failed history load and clears the loading flag', async () => {
    stubApi({ [`${BASE}/history?limit=100`]: () => json({ error: 'x' }, 500) });
    const onError = vi.fn();

    const { result } = renderHook(() =>
      useConfigHistory('srv-1', 'Admins.cfg', 'history', onError),
    );

    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(result.current.versionsLoading).toBe(false);
    expect(result.current.versions).toEqual([]);
  });

  it('opens and closes a version diff', async () => {
    stubApi({ [`${BASE}/versions/v1`]: () => json({ content: 'old text' }) });
    const { result } = renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'editor', noop));

    await act(() => result.current.openDiff('v1'));
    expect(result.current.diffFrom).toBe('v1');
    expect(result.current.diffFromContent).toBe('old text');

    act(() => result.current.closeDiff());
    expect(result.current.diffFrom).toBeNull();
  });

  it('decodes the version like the editor text, so a BOM or CRLF is not a difference', async () => {
    stubApi({ [`${BASE}/versions/v1`]: () => json({ content: '\uFEFF[A]\r\nB=1\r\n' }) });
    const { result } = renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'editor', noop));

    await act(() => result.current.openDiff('v1'));

    expect(result.current.diffFromContent).toBe('[A]\r\nB=1\r\n');
  });

  it('reports a failed diff load without opening it', async () => {
    stubApi({ [`${BASE}/versions/v1`]: () => json({ error: 'x' }, 404) });
    const onError = vi.fn();
    const { result } = renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'editor', onError));

    await act(() => result.current.openDiff('v1'));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(result.current.diffFrom).toBeNull();
  });

  describe('answers for a file that is no longer open (#217)', () => {
    const OTHER_BASE = '/api/v1/servers/srv-1/configs/Server.cfg';
    const OTHER_VERSION = { ...VERSION, id: 'v-other' };

    /** Fetch whose every answer stays pending until the test settles it by path. */
    function stubPending() {
      const pending: Record<string, (response: Response) => void> = {};
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (input: RequestInfo | URL) =>
            new Promise<Response>((resolve) => {
              pending[String(input)] = resolve;
            }),
        ),
      );
      return pending;
    }

    it('keeps the history of the open file when the previous file answers last', async () => {
      const pending = stubPending();
      const { result, rerender } = renderHook(
        ({ file }: { file: string }) => useConfigHistory('srv-1', file, 'history', noop),
        { initialProps: { file: 'Admins.cfg' } },
      );
      await waitFor(() => expect(pending[`${BASE}/history?limit=100`]).toBeDefined());
      rerender({ file: 'Server.cfg' });
      await waitFor(() => expect(pending[`${OTHER_BASE}/history?limit=100`]).toBeDefined());

      await act(async () => {
        pending[`${OTHER_BASE}/history?limit=100`]?.(json({ items: [OTHER_VERSION] }));
      });
      await act(async () => {
        pending[`${BASE}/history?limit=100`]?.(json({ items: [VERSION] }));
      });

      expect(result.current.versions).toEqual([OTHER_VERSION]);
      expect(result.current.versionsLoading).toBe(false);
    });

    it('does not open a diff of the previous file once another file is selected', async () => {
      const pending = stubPending();
      const { result, rerender } = renderHook(
        ({ file }: { file: string }) => useConfigHistory('srv-1', file, 'editor', noop),
        { initialProps: { file: 'Admins.cfg' } },
      );
      let opening: Promise<void> = Promise.resolve();
      act(() => {
        opening = result.current.openDiff('v1');
      });
      await waitFor(() => expect(pending[`${BASE}/versions/v1`]).toBeDefined());
      rerender({ file: 'Server.cfg' });

      await act(async () => {
        pending[`${BASE}/versions/v1`]?.(json({ content: 'old text' }));
        await opening;
      });

      expect(result.current.diffFrom).toBeNull();
      expect(result.current.diffFromContent).toBe('');
    });
  });

  it('drops everything that belongs to the previous file on reset', async () => {
    stubApi({
      [`${BASE}/history?limit=100`]: () => json({ items: [VERSION] }),
      [`${BASE}/versions/v1`]: () => json({ content: 'old text' }),
    });
    const { result } = renderHook(() => useConfigHistory('srv-1', 'Admins.cfg', 'history', noop));
    await waitFor(() => expect(result.current.versions).toHaveLength(1));
    await act(() => result.current.openDiff('v1'));

    act(() => result.current.reset());

    expect(result.current.versions).toEqual([]);
    expect(result.current.blame).toBeNull();
    expect(result.current.diffFrom).toBeNull();
    expect(result.current.diffFromContent).toBe('');
  });
});
