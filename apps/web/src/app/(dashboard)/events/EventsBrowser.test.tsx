// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let mockSearchParams = new URLSearchParams();
const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: replaceMock })),
  usePathname: vi.fn(() => '/events'),
  useSearchParams: vi.fn(() => mockSearchParams),
}));

const liveHandlers = new Map<string, (event: unknown) => void>();
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (type: string, handler: (event: unknown) => void) => {
    liveHandlers.set(type, handler);
  },
}));

import { EventsBrowser } from './EventsBrowser';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** One events-list answer; `nextCursor` null on the last page. */
const pageOf = (items: unknown[], nextCursor: string | null = null) =>
  json({ items, next_cursor: nextCursor, limit: 50 });

/**
 * `fetch` mock serving the count (`count`, or a ready `Response`) and the
 * servers with fixed answers, and handing every other `/api/v1/events…`
 * request to `list`.
 */
function eventsFetch(
  list: (url: string) => Response | Promise<Response>,
  count: unknown = { total: 1 },
) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/events/count')) {
      return Promise.resolve(count instanceof Response ? count : json(count));
    }
    if (url.startsWith('/api/v1/events')) return Promise.resolve(list(url));
    if (url.startsWith('/api/v1/servers')) return Promise.resolve(json({ items: [] }));
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

function mockFetch() {
  return eventsFetch(() => pageOf([]), { total: 0 });
}

afterEach(() => {
  cleanup();
  liveHandlers.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  replaceMock.mockClear();
  mockSearchParams = new URLSearchParams();
});

describe('EventsBrowser — BANNAME-3 rule filter chip', () => {
  it('shows no rule chip without a ?rule param', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<EventsBrowser />);
    await screen.findByRole('link', { name: 'Экспорт CSV' });
    expect(screen.queryByText(/правило:/i)).not.toBeInTheDocument();
  });

  it('shows a removable «Правило: …» chip when ?rule is set, and clears it on click', async () => {
    mockSearchParams = new URLSearchParams('rule=22222222-2222-2222-2222-222222222222');
    vi.stubGlobal('fetch', mockFetch());
    render(<EventsBrowser />);
    const chip = await screen.findByText(/правило: 22222222/i);
    expect(chip).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /убрать фильтр по правилу/i }));
    expect(replaceMock).toHaveBeenCalledWith(expect.not.stringContaining('rule='));
  });

  it('sends ruleId on the events list/count requests when ?rule is set', async () => {
    mockSearchParams = new URLSearchParams('rule=33333333-3333-4333-8333-333333333333');
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser />);
    await screen.findByRole('link', { name: 'Экспорт CSV' });
    const calledUrls = fetchMock.mock.calls.map(([input]) =>
      typeof input === 'string' ? input : String(input),
    );
    expect(
      calledUrls.some((url) => url.includes('ruleId=33333333-3333-4333-8333-333333333333')),
    ).toBe(true);
  });
});

describe('EventsBrowser — заголовки', () => {
  it('не рендерит собственный <h1>: на верхнем уровне его даёт страница', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<EventsBrowser />);
    await screen.findByRole('link', { name: 'Экспорт CSV' });
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });

  it('во вложенном режиме сервера даёт только заголовок раздела', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<EventsBrowser lockedServerId="srv-1" />);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Журнал событий' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});

function eventItem(id: string, kind = 'player.connected', serverId = 'srv-1') {
  return {
    event_id: id,
    server_id: serverId,
    server_name: 'Server',
    server_slug: 'server',
    occurred_at: '2026-09-25T10:00:00.000Z',
    kind,
    version: 1,
    actor_kind: 'system',
    actor_id: null,
    actor_nickname: null,
    correlation_id: null,
  };
}

/** Каждый запрос списка отдаёт следующую страницу из `pages` (последняя — навсегда). */
function listFetch(pages: ReturnType<typeof eventItem>[][]) {
  let call = 0;
  return eventsFetch(() => pageOf(pages[Math.min(call++, pages.length - 1)] ?? []));
}

function listCalls(fetchMock: ReturnType<typeof listFetch>): number {
  return fetchMock.mock.calls.filter(([input]) => {
    const url = typeof input === 'string' ? input : String(input);
    return url.startsWith('/api/v1/events?');
  }).length;
}

describe('EventsBrowser — живая лента', () => {
  it('подтягивает новое событие сверху, как только API сообщил о вставке', async () => {
    const fetchMock = listFetch([
      [eventItem('evt00001')],
      [eventItem('evt00002'), eventItem('evt00001')],
    ]);
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');
    expect(screen.queryByTitle('ID события evt00002')).not.toBeInTheDocument();

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['player.connected'] },
      });
    });
    expect(
      await screen.findByTitle('ID события evt00002', {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(screen.getByTitle('ID события evt00001')).toBeInTheDocument();
    expect(listCalls(fetchMock)).toBe(2);
  });

  it('не перечитывает список, если событие не с этого сервера', async () => {
    const fetchMock = listFetch([[eventItem('evt00001')]]);
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await waitFor(() => expect(listCalls(fetchMock)).toBe(1));

    // Time is faked only after the first load, so the wait is a clock advance past LIVE_REFRESH_MS.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await act(async () => {
        liveHandlers.get('server.events.appended')?.({
          type: 'server.events.appended',
          ts: '2026-09-25T10:00:01.000Z',
          data: { server_id: 'srv-other', kinds: ['player.connected'] },
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(listCalls(fetchMock)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('склеивает пачку уведомлений в одно перечитывание', async () => {
    const fetchMock = listFetch([
      [eventItem('evt00001')],
      [eventItem('evt00002'), eventItem('evt00001')],
    ]);
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await waitFor(() => expect(listCalls(fetchMock)).toBe(1));

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      await act(async () => {
        for (let i = 0; i < 20; i++) {
          liveHandlers.get('server.events.appended')?.({
            type: 'server.events.appended',
            ts: '2026-09-25T10:00:01.000Z',
            data: { server_id: 'srv-1', kinds: ['combat_damage'] },
          });
        }
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(listCalls(fetchMock)).toBe(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(listCalls(fetchMock)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  /*
   * EVENTS-551: без сброса `liveTimerRef.current` в колбэке повторного таймера первый кадр «again»
   * навсегда блокирует дальнейшие живые обновления.
   */
  it('продолжает живые обновления после кадра, пришедшего во время первого перечитывания', async () => {
    let resolveFirst: (() => void) | undefined;
    let call = 0;
    vi.stubGlobal(
      'fetch',
      eventsFetch(() => {
        call += 1;
        if (call === 1) return pageOf([eventItem('evt00001')]);
        if (call === 2) {
          // The refresh triggered by the first live frame stays in flight while a second frame arrives.
          return new Promise<Response>((resolve) => {
            resolveFirst = () => resolve(pageOf([eventItem('evt00002'), eventItem('evt00001')]));
          });
        }
        return pageOf([eventItem('evt00003'), eventItem('evt00002'), eventItem('evt00001')]);
      }),
    );
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');

    const LIVE_REFRESH_MS = 5000;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const advance = (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      const frame = (ts: string) =>
        act(async () => {
          liveHandlers.get('server.events.appended')?.({
            type: 'server.events.appended',
            ts,
            data: { server_id: 'srv-1', kinds: ['player.connected'] },
          });
        });

      await frame('2026-09-25T10:00:01.000Z');
      await advance(1);
      expect(call).toBe(2);

      // Second frame while the refresh is in flight: schedules its own timer.
      await frame('2026-09-25T10:00:01.500Z');

      // Let that timer fire before the first refresh resolves: it calls refreshHead reentrantly while
      // `live.inFlight` is true, which sets `live.again = true`.
      await advance(LIVE_REFRESH_MS + 1);
      expect(call).toBe(2);

      await act(async () => {
        resolveFirst?.();
        await Promise.resolve();
      });
      expect(screen.getByTitle('ID события evt00002')).toBeInTheDocument();
      await advance(LIVE_REFRESH_MS + 1);
      expect(call).toBe(3);

      // A further frame after the retry fired must still trigger a refresh.
      await frame('2026-09-25T10:00:03.000Z');
      await advance(LIVE_REFRESH_MS + 1);
      expect(call).toBeGreaterThan(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bumps "Всего" by exactly the number of new events, not double (#555)', async () => {
    const fetchMock = listFetch([
      [eventItem('evt00001')],
      [eventItem('evt00002'), eventItem('evt00001')],
    ]);
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByText('Всего: 1');

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['player.connected'] },
      });
    });

    await screen.findByTitle('ID события evt00002');
    // One event was added on top of the reported count, never doubled by a StrictMode re-invoke.
    expect(await screen.findByText('Всего: 2')).toBeInTheDocument();
  });
});

/*
 * EVENTS-553: `loadMore`/`refreshHead` не защищены счётчиком поколений от своего старого запроса.
 */
describe('EventsBrowser — EVENTS-553 устаревшие ответы после смены фильтра', () => {
  it('отбрасывает ответ подгрузки, начатой до смены фильтра', async () => {
    let resolveStaleLoadMore: (() => void) | undefined;
    vi.stubGlobal(
      'fetch',
      eventsFetch(
        (url) => {
          if (url.includes('cursor=cursor-1')) {
            return new Promise<Response>((resolve) => {
              resolveStaleLoadMore = () => resolve(pageOf([eventItem('evtstale')]));
            });
          }
          if (url.includes('kind=player.disconnected')) {
            return pageOf([eventItem('evtfltrd', 'player.disconnected')]);
          }
          return pageOf([eventItem('evt00001')], 'cursor-1');
        },
        { total: 2 },
      ),
    );

    const { rerender } = render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() => expect(resolveStaleLoadMore).toBeDefined());

    mockSearchParams = new URLSearchParams('kinds=player.disconnected');
    rerender(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evtfltrd');

    // The stale loadMore resolves: it must not be spliced onto the filtered list.
    await act(async () => {
      resolveStaleLoadMore?.();
      await Promise.resolve();
    });

    expect(screen.queryByTitle('ID события evtstale')).not.toBeInTheDocument();
    expect(screen.getByTitle('ID события evtfltrd')).toBeInTheDocument();
  });
});

/*
 * EVENTS-1336: живое перечитывание запрашивает только первую страницу (PAGE_LIMIT=50); больше 50
 * новых событий между обновлениями пропадали.
 */
describe('EventsBrowser — EVENTS-1336 догонка более одной страницы', () => {
  it('запрашивает следующую страницу, если первая страница не пересекается с уже известными строками', async () => {
    let firstPageCalls = 0;
    const fetchMock = eventsFetch((url) => {
      if (url.includes('cursor=page-2')) {
        return pageOf([eventItem('evtnew51'), eventItem('evt00001')]);
      }
      // No cursor: the initial mount, then every refreshHead call. The first seeds one known row; later
      // ones return a page of brand-new rows without it, forcing a second (cursor=page-2) page.
      firstPageCalls += 1;
      if (firstPageCalls === 1) return pageOf([eventItem('evt00001')]);
      return pageOf(
        Array.from({ length: 50 }, (_, i) => eventItem(`evtnew${String(i).padStart(2, '0')}`)),
        'page-2',
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['combat_damage'] },
      });
    });

    expect(await screen.findByTitle('ID события evtnew51')).toBeInTheDocument();
    expect(screen.getByTitle('ID события evt00001')).toBeInTheDocument();
  });
});

/*
 * EVENTS-552: `loadMore` держал `loadingMore` в своих зависимостях, и каждое переключение пересоздавало
 * его и IntersectionObserver, а видимый sentinel сразу перезапускал упавший `loadMore` без паузы.
 */
describe('EventsBrowser — EVENTS-552 без бесконечного авто-повтора после ошибки', () => {
  it('не переустанавливает наблюдатель при каждом переключении loadingMore и не повторяет провалившуюся подгрузку сама', async () => {
    let observerCtorCalls = 0;
    let latestCallback: IntersectionObserverCallback | undefined;
    class FakeIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        observerCtorCalls += 1;
        latestCallback = callback;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);

    let loadMoreCalls = 0;
    vi.stubGlobal(
      'fetch',
      eventsFetch((url) => {
        if (!url.includes('cursor=')) return pageOf([eventItem('evt00001')], 'cur1');
        loadMoreCalls += 1;
        return new Response(null, { status: 500 });
      }),
    );
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');
    // The observer is created in a passive effect that may run after the item is in the DOM, so wait for it.
    await waitFor(() => expect(observerCtorCalls).toBe(1));

    await act(async () => {
      latestCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
      await Promise.resolve();
    });
    await waitFor(() => expect(loadMoreCalls).toBe(1));
    expect(observerCtorCalls).toBe(1);

    // The sentinel is still visible: without the fix the recreated observer would fire again at once;
    // the failed-load flag must block this until the visible «Показать ещё» button is used.
    await act(async () => {
      latestCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as never);
      await Promise.resolve();
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(loadMoreCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() => expect(loadMoreCalls).toBe(2));
  });
});

describe('EventsBrowser — счётчик событий', () => {
  function countFetch(count: { total: number | null; estimated?: boolean }) {
    return eventsFetch(() => pageOf([]), count);
  }

  it('показывает точное число, когда API посчитал события', async () => {
    vi.stubGlobal('fetch', countFetch({ total: 42, estimated: false }));
    render(<EventsBrowser />);
    expect(await screen.findByText('Всего: 42')).toBeInTheDocument();
  });

  it('показывает «…», когда API не уложился в лимит времени подсчёта (total: null)', async () => {
    vi.stubGlobal('fetch', countFetch({ total: null, estimated: false }));
    render(<EventsBrowser />);
    expect(await screen.findByText('Всего: …')).toBeInTheDocument();
    expect(screen.queryByText('Всего: 0')).not.toBeInTheDocument();
  });

  it('помечает оценку планировщика знаком «≈»', async () => {
    vi.stubGlobal('fetch', countFetch({ total: 12345678, estimated: true }));
    render(<EventsBrowser />);
    expect(await screen.findByText('Всего: ≈12345678')).toBeInTheDocument();
  });

  it('предупреждает, что выгрузка обрежется, когда событий больше лимита API', async () => {
    vi.stubGlobal('fetch', countFetch({ total: 60_000, estimated: false }));
    render(<EventsBrowser />);
    expect(await screen.findByText(/попадут первые 50\s000 событий/)).toBeInTheDocument();
  });

  it('не предупреждает о выгрузке, пока событий не больше лимита API', async () => {
    vi.stubGlobal('fetch', countFetch({ total: 50_000, estimated: false }));
    render(<EventsBrowser />);
    await screen.findByText('Всего: 50000');
    expect(screen.queryByText(/попадут первые/)).not.toBeInTheDocument();
  });

  it('shows an unknown state instead of zero when /events/count fails (#555)', async () => {
    vi.stubGlobal(
      'fetch',
      eventsFetch(() => pageOf([]), new Response('fail', { status: 500 })),
    );
    render(<EventsBrowser />);
    expect(await screen.findByText('Всего: …')).toBeInTheDocument();
    expect(screen.queryByText('Всего: 0')).not.toBeInTheDocument();
  });
});

function listUrls(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls
    .map(([input]) => (typeof input === 'string' ? input : String(input)))
    .filter((url) => url.startsWith('/api/v1/events?'));
}

describe('EventsBrowser — ошибка первой страницы', () => {
  function failingThenOkFetch() {
    let listCall = 0;
    return eventsFetch(() => {
      listCall += 1;
      return listCall === 1 ? new Response(null, { status: 500 }) : pageOf([eventItem('evt00001')]);
    });
  }

  it('показывает русское описание ошибки и не выдаёт её за пустой журнал', async () => {
    vi.stubGlobal('fetch', failingThenOkFetch());
    render(<EventsBrowser lockedServerId="srv-1" />);
    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('Событий пока нет')).not.toBeInTheDocument();
    expect(screen.queryByText(/HTTP 500/)).not.toBeInTheDocument();
  });

  it('«Повторить» заново запрашивает первую страницу', async () => {
    const fetchMock = failingThenOkFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    expect(await screen.findByTitle('ID события evt00001')).toBeInTheDocument();
    expect(listUrls(fetchMock)).toHaveLength(2);
    expect(screen.queryByText('Сервер вернул ошибку (код 500).')).not.toBeInTheDocument();
  });
});

describe('EventsBrowser — смена фильтра во время подгрузки', () => {
  it('сбрасывает курсор и занятость подгрузки: следующая страница идёт с новым курсором', async () => {
    const fetchMock = eventsFetch(
      (url) => {
        if (url.includes('cursor=cursor-1')) return new Promise<Response>(() => {});
        return url.includes('kind=player.disconnected')
          ? pageOf([eventItem('evtfltrd', 'player.disconnected')], 'cursor-2')
          : pageOf([eventItem('evt00001')], 'cursor-1');
      },
      { total: 2 },
    );
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('cursor=cursor-1'))).toBe(true),
    );

    mockSearchParams = new URLSearchParams('kinds=player.disconnected');
    rerender(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evtfltrd');

    // The superseded load-more never settles; the new list must not stay locked.
    const button = screen.getByRole('button', { name: 'Показать ещё' });
    expect(button).not.toHaveAttribute('aria-busy');
    fireEvent.click(button);
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('cursor=cursor-2'))).toBe(true),
    );
    const afterFilter = listUrls(fetchMock).filter((u) => u.includes('kind=player.disconnected'));
    expect(afterFilter[0]).not.toContain('cursor=');
  });
});

describe('EventsBrowser — живое обновление и смена фильтра', () => {
  it('не подмешивает строки старого фильтра, если отложенное обновление сработало после смены фильтра', async () => {
    let unfilteredCalls = 0;
    const fetchMock = eventsFetch((url) => {
      if (url.includes('kind=player.disconnected')) {
        return pageOf([eventItem('evtfltrd', 'player.disconnected')]);
      }
      unfilteredCalls += 1;
      return pageOf(
        unfilteredCalls === 1
          ? [eventItem('evt00001')]
          : [eventItem(`evtold0${unfilteredCalls}`), eventItem('evt00001')],
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const { rerender } = render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const advance = (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      const frame = () =>
        act(async () => {
          liveHandlers.get('server.events.appended')?.({
            type: 'server.events.appended',
            ts: '2026-09-25T10:00:01.000Z',
            data: { server_id: 'srv-1', kinds: ['player.connected', 'player.disconnected'] },
          });
        });

      await frame();
      await advance(1);
      expect(unfilteredCalls).toBe(2);

      // A second frame inside the throttle window schedules a refresh ~5 s out.
      await frame();
      mockSearchParams = new URLSearchParams('kinds=player.disconnected');
      rerender(<EventsBrowser lockedServerId="srv-1" />);
      await advance(1);
      expect(screen.getByTitle('ID события evtfltrd')).toBeInTheDocument();

      await advance(6000);
      expect(unfilteredCalls).toBe(2);
      expect(screen.queryByTitle('ID события evtold02')).not.toBeInTheDocument();
      expect(screen.queryByTitle('ID события evtold03')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('перечитывает начало списка, если кадр пришёл, пока грузилась первая страница', async () => {
    let listCall = 0;
    let resolveFirst: (() => void) | undefined;
    const fetchMock = eventsFetch(() => {
      listCall += 1;
      if (listCall > 1) return pageOf([eventItem('evt00002'), eventItem('evt00001')]);
      return new Promise<Response>((resolve) => {
        resolveFirst = () => resolve(pageOf([eventItem('evt00001')]));
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await waitFor(() => expect(resolveFirst).toBeDefined());

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['player.connected'] },
      });
    });
    expect(listCall).toBe(1);

    await act(async () => {
      resolveFirst?.();
      await Promise.resolve();
    });
    expect(
      await screen.findByTitle('ID события evt00002', {}, { timeout: 2000 }),
    ).toBeInTheDocument();
    expect(listCall).toBe(2);
  });

  it('заменяет список началом ленты, когда догонка не дошла до известных строк (без тихого разрыва)', async () => {
    let headCalls = 0;
    const fetchMock = eventsFetch((url) => {
      const cursorMatch = /cursor=page-(\d+)/.exec(url);
      if (!cursorMatch) headCalls += 1;
      if (!cursorMatch && headCalls === 1) return pageOf([eventItem('evt00001')]);
      const page = cursorMatch ? Number(cursorMatch[1]) : 1;
      return pageOf(
        Array.from({ length: 50 }, (_, i) =>
          eventItem(`pg${String(page).padStart(2, '0')}-${String(i).padStart(2, '0')}`),
        ),
        `page-${page + 1}`,
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['player.connected'] },
      });
    });
    expect(
      await screen.findByTitle('ID события pg01-00', {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    // Ten pages were walked without meeting the old head: it is dropped and paging resumes after the last fetched page.
    expect(screen.queryByTitle('ID события evt00001')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('cursor=page-11'))).toBe(true),
    );
  }, 20_000);
});

describe('EventsBrowser — конверт события', () => {
  it('показывает русское описание ошибки загрузки конверта', async () => {
    vi.stubGlobal(
      'fetch',
      eventsFetch((url) =>
        /^\/api\/v1\/events\/[^?]+$/.test(url)
          ? new Response(null, { status: 500 })
          : pageOf([eventItem('evt00001')]),
      ),
    );
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события evt00001');
    fireEvent.click(screen.getByTitle(/Показать конверт события/));
    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
  });
});
