// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred, json } from '@/test-support';
import type { Me } from './dal';
import { canBanNick, MeProvider, useCan, useMe } from './me-context';

function meFixture(overrides: Partial<Me> = {}): Me {
  return {
    player_id: 'player-1',
    steam_id64: null,
    canonical_name: 'Оператор',
    avatar_url: null,
    permissions: ['server:view'],
    squad_permissions: ['chat'],
    ...overrides,
  };
}

function stubMeFetch(...answers: Me[]) {
  const fetchMock = vi.fn(async () => {
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return new Response(JSON.stringify(answer));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function wrapperFor(initialMe: Me) {
  return ({ children }: { children: ReactNode }) => (
    <MeProvider initialMe={initialMe}>{children}</MeProvider>
  );
}

function setTabVisibility(visible: boolean) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden'),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('MeProvider', () => {
  it('serves the layout session without a request', async () => {
    const fetchMock = stubMeFetch(meFixture());
    const { result } = renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });
    await act(async () => {});

    expect(result.current.me?.canonical_name).toBe('Оператор');
    expect(result.current.loading).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers useCan from the provided permissions', () => {
    const { result } = renderHook(() => [useCan('server:view'), useCan('server:delete')], {
      wrapper: wrapperFor(meFixture()),
    });
    expect(result.current).toEqual([true, false]);
  });

  it('picks up changed permissions when the window regains focus', async () => {
    const fetchMock = stubMeFetch(meFixture({ permissions: ['server:view', 'server:delete'] }));
    const { result } = renderHook(() => useCan('server:delete'), {
      wrapper: wrapperFor(meFixture()),
    });
    expect(result.current).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
      window.dispatchEvent(new Event('focus'));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(true);
  });

  it('revalidates when the tab becomes visible, but not while it is hidden', async () => {
    const fetchMock = stubMeFetch(meFixture());
    renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });

    setTabVisibility(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchMock).not.toHaveBeenCalled();

    setTabVisibility(true);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not refetch on focus more often than every 30 seconds', async () => {
    const fetchMock = stubMeFetch(meFixture());
    renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(21_000);
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the same session object when the revalidation returns equal data', async () => {
    stubMeFetch(meFixture());
    const { result } = renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });
    const before = result.current.me;

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.me).toBe(before);
  });

  it('keeps the newer session when an older revalidation answers last', async () => {
    const slowOld = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi
        .fn<() => Promise<Response>>()
        .mockReturnValueOnce(slowOld.promise)
        .mockResolvedValue(json(meFixture({ permissions: ['server:view', 'server:delete'] }))),
    );
    const { result } = renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });

    let firstRefresh: Promise<void> = Promise.resolve();
    await act(async () => {
      firstRefresh = result.current.refresh();
      await result.current.refresh();
    });
    await act(async () => {
      slowOld.resolve(json(meFixture({ permissions: ['server:view'] })));
      await firstRefresh;
    });

    expect(result.current.me?.permissions).toEqual(['server:view', 'server:delete']);
  });

  it('keeps the permissions on screen when the revalidation fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const { result } = renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.me?.permissions).toEqual(['server:view']);
  });

  it('stops listening on unmount', async () => {
    const fetchMock = stubMeFetch(meFixture());
    const { unmount } = renderHook(() => useMe(), { wrapper: wrapperFor(meFixture()) });
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
      window.dispatchEvent(new Event('focus'));
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('useMe without a provider', () => {
  it('fetches /api/v1/me itself once and exposes the answer', async () => {
    const fetchMock = stubMeFetch(meFixture());
    const { result } = renderHook(() => useMe());
    expect(result.current.me).toBeNull();
    expect(result.current.loading).toBe(true);

    await act(async () => {});

    expect(result.current.me?.player_id).toBe('player-1');
    expect(result.current.loading).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stays idle with enabled: false', async () => {
    const fetchMock = stubMeFetch(meFixture());
    const { result } = renderHook(() => useMe({ enabled: false }));
    await act(async () => {});

    expect(result.current.me).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers useCan false until the answer arrives, then from it', async () => {
    stubMeFetch(meFixture());
    const { result } = renderHook(() => useCan('server:view'));
    expect(result.current).toBe(false);

    await act(async () => {});

    expect(result.current).toBe(true);
  });

  it('shares one request between components rendered under a provider', async () => {
    const fetchMock = stubMeFetch(meFixture());
    function Probe({ name }: { name: string }) {
      return <p>{`${name}:${useCan('server:view')}`}</p>;
    }
    render(
      <MeProvider initialMe={meFixture()}>
        <Probe name="a" />
        <Probe name="b" />
      </MeProvider>,
    );

    expect(screen.getByText('a:true')).toBeInTheDocument();
    expect(screen.getByText('b:true')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('canBanNick', () => {
  it('is false before /me answers', () => {
    expect(canBanNick(null)).toBe(false);
  });

  it.each([
    { squad: ['ban'], keys: ['mod:ban_perm'], allowed: true },
    { squad: ['ban'], keys: ['mod:ban_temp'], allowed: false },
    { squad: ['kick'], keys: ['mod:ban_perm'], allowed: false },
    { squad: [], keys: [], allowed: false },
  ])(
    'needs Squad ban and mod:ban_perm: squad $squad, keys $keys -> $allowed',
    ({ squad, keys, allowed }) => {
      expect(canBanNick({ squad_permissions: squad, permissions: keys })).toBe(allowed);
    },
  );

  it('is false for an answer without squad_permissions', () => {
    const me = { permissions: ['mod:ban_perm'] } as unknown as Parameters<typeof canBanNick>[0];

    expect(canBanNick(me)).toBe(false);
  });
});
