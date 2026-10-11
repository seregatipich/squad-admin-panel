// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const liveHandlers: Array<() => void> = [];
const stableSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/votes',
  useSearchParams: () => stableSearchParams,
}));
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (_kind: string, handler: () => void) => {
    liveHandlers.push(handler);
  },
}));

import { VotesBrowser } from './VotesBrowser';

interface MockOptions {
  listStatus?: number;
  countStatus?: number;
  totals?: number[];
}

/** Serves votes list, count and servers; `totals` is consumed one count call at a time. */
function mockFetch(opts: MockOptions = {}) {
  const totals = [...(opts.totals ?? [7])];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: unknown) => {
      const url = String(input);
      if (url.startsWith('/api/v1/votes/count')) {
        const status = opts.countStatus ?? 200;
        return Promise.resolve(
          new Response(JSON.stringify({ total: totals.shift() ?? 0 }), { status }),
        );
      }
      if (url.startsWith('/api/v1/votes?')) {
        const status = opts.listStatus ?? 200;
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], next_cursor: null }), { status }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  liveHandlers.length = 0;
});

describe('VotesBrowser', () => {
  it('shows a Russian message for a failed list request, never a raw HTTP code', async () => {
    mockFetch({ listStatus: 500 });
    render(<VotesBrowser />);

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('HTTP 500')).not.toBeInTheDocument();
  });

  it('does not claim "всего: 0" when the count request fails', async () => {
    mockFetch({ countStatus: 500 });
    render(<VotesBrowser />);

    await screen.findByText('Голосования');
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/votes/count'),
        expect.anything(),
      ),
    );
    expect(screen.queryByText('всего: 0')).not.toBeInTheDocument();
    expect(screen.getByText('всего: …')).toBeInTheDocument();
  });

  it('refreshes the total when a vote ends', async () => {
    mockFetch({ totals: [7, 8] });
    render(<VotesBrowser />);
    expect(await screen.findByText('всего: 7')).toBeInTheDocument();

    liveHandlers.at(-1)?.();

    expect(await screen.findByText('всего: 8')).toBeInTheDocument();
  });
  it('does not present a failed list as an empty vote history', async () => {
    mockFetch({ listStatus: 500 });
    render(<VotesBrowser />);

    await screen.findByText('Сервер вернул ошибку (код 500).');
    expect(screen.queryByText('Голосований ещё не было')).not.toBeInTheDocument();
  });

  it('keeps the newest count when an older count request answers last', async () => {
    let countCalls = 0;
    let resolveOlder: (() => void) | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: unknown) => {
        const url = String(input);
        if (url.startsWith('/api/v1/votes/count')) {
          countCalls += 1;
          if (countCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveOlder = () =>
                resolve(new Response(JSON.stringify({ total: 7 }), { status: 200 }));
            });
          }
          return Promise.resolve(new Response(JSON.stringify({ total: 8 }), { status: 200 }));
        }
        if (url.startsWith('/api/v1/votes?')) {
          return Promise.resolve(
            new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
      }),
    );
    render(<VotesBrowser />);
    await waitFor(() => expect(resolveOlder).toBeDefined());

    liveHandlers.at(-1)?.();
    expect(await screen.findByText('всего: 8')).toBeInTheDocument();

    await act(async () => {
      resolveOlder?.();
    });
    expect(screen.getByText('всего: 8')).toBeInTheDocument();
    expect(screen.queryByText('всего: 7')).not.toBeInTheDocument();
  });

  it('does not retry a failed load-more on its own while the sentinel stays visible', async () => {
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
    const fetchMock = vi.fn((input: unknown) => {
      const url = String(input);
      if (url.startsWith('/api/v1/votes/count')) {
        return Promise.resolve(new Response(JSON.stringify({ total: 1 }), { status: 200 }));
      }
      if (url.startsWith('/api/v1/votes?')) {
        return url.includes('cursor=')
          ? Promise.resolve(new Response(null, { status: 500 }))
          : Promise.resolve(
              new Response(JSON.stringify({ items: [], next_cursor: 'c1' }), { status: 200 }),
            );
      }
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<VotesBrowser />);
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
