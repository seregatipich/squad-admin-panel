// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatchListItem } from './helpers';

let currentParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: vi.fn(), push: vi.fn() })),
  usePathname: vi.fn(() => '/matches'),
  useSearchParams: vi.fn(() => currentParams),
}));

const liveHandlers = new Map<string, (event: unknown) => void>();
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (type: string, handler: (event: unknown) => void) => {
    liveHandlers.set(type, handler);
  },
}));

import { MatchesBrowser } from './MatchesBrowser';

beforeEach(() => {
  // happy-dom does not implement IntersectionObserver; the infinite-scroll
  // sentinel only needs a no-op stand-in for these tests.
  class FakeIntersectionObserver {
    observe() {}
    disconnect() {}
    unobserve() {}
  }
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
});

function match(overrides: Partial<MatchListItem> = {}): MatchListItem {
  return {
    id: 'match-1',
    server_id: 'srv-1',
    server_name: 'Server One',
    server_slug: 'server-one',
    layer: 'Yehorivka_RAAS_v1',
    map: 'Yehorivka',
    game_mode: 'RAAS',
    team1_faction: 'RGF',
    team2_faction: 'USA',
    team1_tickets: 100,
    team2_tickets: 50,
    winner: 'team1',
    is_seed: false,
    started_at: '2026-07-01T10:00:00.000Z',
    ended_at: '2026-07-01T11:00:00.000Z',
    duration_seconds: 3600,
    end_reason: 'ended',
    ...overrides,
  };
}

function stubFetch(opts: { items?: MatchListItem[]; countOk?: boolean } = {}) {
  const items = opts.items ?? [match()];
  const countOk = opts.countOk ?? true;
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/v1/matches/count')) {
      return countOk
        ? Promise.resolve(new Response(JSON.stringify({ total: 3 }), { status: 200 }))
        : Promise.resolve(new Response('', { status: 500 }));
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    if (url.startsWith('/api/v1/matches')) {
      return Promise.resolve(
        new Response(JSON.stringify({ items, next_cursor: null }), { status: 200 }),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  liveHandlers.clear();
  currentParams = new URLSearchParams();
});

describe('MatchesBrowser — всего counter (#585)', () => {
  it('shows the real total once the count request succeeds', async () => {
    vi.stubGlobal('fetch', stubFetch());
    render(<MatchesBrowser />);

    await waitFor(() => expect(screen.getByText('всего: 3')).toBeInTheDocument());
  });

  it('shows the loading placeholder, not a misleading 0, when the count request fails', async () => {
    vi.stubGlobal('fetch', stubFetch({ countOk: false }));
    render(<MatchesBrowser />);

    await screen.findByText('Yehorivka_RAAS_v1');
    await waitFor(() => expect(screen.getByText('всего: …')).toBeInTheDocument());
    expect(screen.queryByText('всего: 0')).not.toBeInTheDocument();
  });
});

describe('MatchesBrowser — open match row (#584)', () => {
  it('keeps ticking the open match duration without touching the closed one', async () => {
    const startedAt = '2026-07-01T10:00:00.000Z';
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Exactly one hour after `startedAt`, so the live and the fixed duration
    // render identically at first — the open row is then the only one that
    // should move once the clock ticks.
    vi.setSystemTime(new Date('2026-07-01T11:00:00.000Z'));

    const openMatch = match({
      id: 'open-1',
      layer: 'Open_Layer',
      started_at: startedAt,
      ended_at: null,
      duration_seconds: null,
    });
    const closedMatch = match({
      id: 'closed-1',
      layer: 'Closed_Layer',
      started_at: startedAt,
      duration_seconds: 3600,
    });
    vi.stubGlobal('fetch', stubFetch({ items: [openMatch, closedMatch] }));
    render(<MatchesBrowser />);

    await vi.waitFor(() => expect(screen.getByText('Open_Layer')).toBeInTheDocument());
    expect(screen.getByText('Идёт')).toBeInTheDocument();
    expect(screen.getAllByText('1ч 0м')).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(65_000);

    // The open row's live duration keeps advancing…
    await vi.waitFor(() => expect(screen.getAllByText('1ч 0м')).toHaveLength(1));
    // …and the one instance left is the closed match's untouched, fixed duration.
    expect(screen.getByText('Closed_Layer').closest('tr')).toHaveTextContent('1ч 0м');

    vi.useRealTimers();
  });
});

function pagedFetch(handlers: {
  first?: (url: string) => Response | Promise<Response>;
  more?: (url: string) => Response | Promise<Response>;
}) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('/api/v1/matches/count')) {
      return Promise.resolve(new Response(JSON.stringify({ total: 3 }), { status: 200 }));
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    if (url.includes('cursor=')) {
      return handlers.more?.(url) ?? Promise.resolve(new Response('', { status: 500 }));
    }
    return handlers.first?.(url) ?? Promise.resolve(new Response('', { status: 500 }));
  });
}

function pageResponse(items: MatchListItem[], nextCursor: string | null): Response {
  return new Response(JSON.stringify({ items, next_cursor: nextCursor }), { status: 200 });
}

describe('MatchesBrowser — saved scroll position is only for Back/Forward returns', () => {
  it('ignores and drops a stale snapshot on a fresh visit', async () => {
    const key = `squad:matches:list-scroll:${encodeURIComponent('/matches')}`;
    window.sessionStorage.setItem(
      key,
      JSON.stringify({
        href: '/matches',
        matchId: 'match-1',
        savedAt: Date.now(),
        scrollY: 100000,
      }),
    );
    const fetchMock = pagedFetch({ first: () => pageResponse([match()], 'c1') });
    vi.stubGlobal('fetch', fetchMock);

    render(<MatchesBrowser />);

    await screen.findByText('Yehorivka_RAAS_v1');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const pageTwoCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('cursor='));
    expect(pageTwoCalls).toHaveLength(0);
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });
});

describe('MatchesBrowser — ошибки загрузки списка', () => {
  it('не выдаёт ошибку за пустой список матчей', async () => {
    vi.stubGlobal('fetch', pagedFetch({}));
    render(<MatchesBrowser />);

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('Матчей ещё не было')).not.toBeInTheDocument();
  });

  it('объясняет нехватку права вместо «HTTP 403» и пустого списка', async () => {
    vi.stubGlobal(
      'fetch',
      pagedFetch({ first: () => new Response('{"error":"forbidden"}', { status: 403 }) }),
    );
    render(<MatchesBrowser />);

    expect(await screen.findByText('Недостаточно прав для просмотра матчей')).toBeInTheDocument();
    expect(screen.queryByText(/HTTP 403/)).not.toBeInTheDocument();
    expect(screen.queryByText('Матчей ещё не было')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
  });
});

describe('MatchesBrowser — смена фильтра', () => {
  it('убирает строки прежнего фильтра и снимает занятость подгрузки', async () => {
    const fetchMock = pagedFetch({
      first: (url) =>
        url.includes('layer=Narva')
          ? pageResponse([match({ id: 'match-2', layer: 'Narva_AAS_v1' })], 'c2')
          : pageResponse([match()], 'c1'),
      more: (url) =>
        url.includes('cursor=c1') ? new Promise<Response>(() => {}) : pageResponse([], null),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<MatchesBrowser />);
    await screen.findByText('Yehorivka_RAAS_v1');

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('cursor=c1'))).toBe(true),
    );

    currentParams = new URLSearchParams('layer=Narva');
    rerender(<MatchesBrowser />);
    await screen.findByText('Narva_AAS_v1');

    expect(screen.queryByText('Yehorivka_RAAS_v1')).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Показать ещё' });
    expect(button).not.toHaveAttribute('aria-busy');
    fireEvent.click(button);
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('cursor=c2'))).toBe(true),
    );
  });
});

describe('MatchesBrowser — бесконечная прокрутка после ошибки', () => {
  it('не повторяет провалившуюся подгрузку сама, пока не нажата «Показать ещё»', async () => {
    let observerCallback: IntersectionObserverCallback | undefined;
    class CapturingIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCallback = callback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal('IntersectionObserver', CapturingIntersectionObserver);
    const fetchMock = pagedFetch({ first: () => pageResponse([match()], 'c1') });
    vi.stubGlobal('fetch', fetchMock);
    render(<MatchesBrowser />);
    await screen.findByText('Yehorivka_RAAS_v1');
    await waitFor(() => expect(observerCallback).toBeDefined());
    const moreCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes('cursor=')).length;

    await act(async () => {
      observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
    });
    await waitFor(() => expect(moreCalls()).toBe(1));
    await screen.findByText('Сервер вернул ошибку (код 500).');

    await act(async () => {
      observerCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(moreCalls()).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() => expect(moreCalls()).toBe(2));
  });
});

describe('MatchesBrowser — scroll restore with a failing page (#586)', () => {
  it('requests the failing next page once instead of retrying up to 20 times', async () => {
    currentParams = new URLSearchParams();
    window.sessionStorage.setItem(
      `squad:matches:list-scroll:${encodeURIComponent('/matches')}`,
      JSON.stringify({
        href: '/matches',
        matchId: 'match-1',
        savedAt: Date.now(),
        scrollY: 100000,
      }),
    );
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/matches/count')) {
        return Promise.resolve(new Response(JSON.stringify({ total: 3 }), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
      }
      if (url.includes('cursor=')) return Promise.resolve(new Response('', { status: 500 }));
      return Promise.resolve(
        new Response(JSON.stringify({ items: [match()], next_cursor: 'c1' }), { status: 200 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    // The browser's Back button brought the operator here from a match card.
    window.dispatchEvent(new PopStateEvent('popstate'));
    render(<MatchesBrowser />);

    await screen.findByText('Сервер вернул ошибку (код 500).');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const pageTwoCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('cursor='));
    expect(pageTwoCalls).toHaveLength(1);
    window.sessionStorage.clear();
  });
});
