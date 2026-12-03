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
  json({ items, next_cursor: nextCursor });

/**
 * `fetch` mock serving the servers with a fixed answer and handing every
 * `/api/v1/events…` request to `list`.
 */
function eventsFetch(list: (url: string) => Response | Promise<Response>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/events')) return Promise.resolve(list(url));
    if (url.startsWith('/api/v1/servers'))
      return Promise.resolve(json({ items: [], next_cursor: null }));
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

function mockFetch() {
  return eventsFetch(() => pageOf([]));
}

afterEach(() => {
  cleanup();
  liveHandlers.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  replaceMock.mockClear();
  mockSearchParams = new URLSearchParams();
});

describe('EventsBrowser — экспорт', () => {
  it('выгружает NDJSON с теми же фильтрами, без курсора и лимита', async () => {
    const accepts: Array<[string, string | null]> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith('/api/v1/events')) {
          const accept = new Headers(init?.headers).get('accept');
          accepts.push([url, accept]);
          return Promise.resolve(
            accept === 'application/x-ndjson'
              ? new Response('{"id":1}\n', { headers: { 'content-type': 'application/x-ndjson' } })
              : pageOf([]),
          );
        }
        return Promise.resolve(json({ items: [], next_cursor: null }));
      }),
    );
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }),
    );
    mockSearchParams = new URLSearchParams('kinds=PLAYER_DIED');
    render(<EventsBrowser />);

    fireEvent.click(await screen.findByRole('button', { name: 'Экспорт NDJSON' }));

    await waitFor(() => expect(createUrl).toHaveBeenCalledOnce());
    const exported = accepts.find(([, accept]) => accept === 'application/x-ndjson');
    expect(exported?.[0]).toBe('/api/v1/events?types=PLAYER_DIED');
  });
});

describe('EventsBrowser — заголовки', () => {
  it('не рендерит собственный <h1>: на верхнем уровне его даёт страница', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<EventsBrowser />);
    await screen.findByText('За последние 24 часа событий нет');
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

/** `EventRecord` with a numeric `id` from the label: «evt00002» → 2, «evtnew51» → 5051, «evtold02» → 6002, «pg01-00» → 70100. */
function eventItem(id: string, eventType = 'PLAYER_CONNECTED', serverId = 'srv-1') {
  return {
    server_id: serverId,
    id:
      (id.startsWith('evtnew')
        ? 5000
        : id.startsWith('evtold')
          ? 6000
          : id.startsWith('pg')
            ? 70000
            : 0) + Number(id.replace(/\D/g, '')),
    event_at: '2026-09-25T10:00:00.000123Z',
    event_type: eventType,
    match_id: null,
    payload: {
      data: {},
      ctx: {
        match_id: null,
        steam_id: null,
        eos_id: null,
        team_id: null,
        squad_id: null,
        participants: [],
        teamkill: null,
        by: null,
        backfill: false,
      },
    },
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
    await screen.findByTitle('ID события 1');
    expect(screen.queryByTitle('ID события 2')).not.toBeInTheDocument();

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['PLAYER_CONNECTED'] },
      });
    });
    expect(await screen.findByTitle('ID события 2', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByTitle('ID события 1')).toBeInTheDocument();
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
          data: { server_id: 'srv-other', kinds: ['PLAYER_CONNECTED'] },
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
    await screen.findByTitle('ID события 1');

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
            data: { server_id: 'srv-1', kinds: ['PLAYER_CONNECTED'] },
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
      expect(screen.getByTitle('ID события 2')).toBeInTheDocument();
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
});

/*
 * EVENTS-553: `loadMore`/`refreshHead` не защищены счётчиком поколений от своего старого запроса.
 */
describe('EventsBrowser — EVENTS-553 устаревшие ответы после смены фильтра', () => {
  it('отбрасывает ответ подгрузки, начатой до смены фильтра', async () => {
    let resolveStaleLoadMore: (() => void) | undefined;
    vi.stubGlobal(
      'fetch',
      eventsFetch((url) => {
        if (url.includes('cursor=cursor-1')) {
          return new Promise<Response>((resolve) => {
            resolveStaleLoadMore = () => resolve(pageOf([eventItem('evt09001')]));
          });
        }
        if (url.includes('types=PLAYER_DISCONNECTED')) {
          return pageOf([eventItem('evt09002', 'PLAYER_DISCONNECTED')]);
        }
        return pageOf([eventItem('evt00001')], 'cursor-1');
      }),
    );

    const { rerender } = render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события 1');

    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() => expect(resolveStaleLoadMore).toBeDefined());

    mockSearchParams = new URLSearchParams('kinds=PLAYER_DISCONNECTED');
    rerender(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события 9002');

    // The stale loadMore resolves: it must not be spliced onto the filtered list.
    await act(async () => {
      resolveStaleLoadMore?.();
      await Promise.resolve();
    });

    expect(screen.queryByTitle('ID события 9001')).not.toBeInTheDocument();
    expect(screen.getByTitle('ID события 9002')).toBeInTheDocument();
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
    await screen.findByTitle('ID события 1');

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['combat_damage'] },
      });
    });

    expect(await screen.findByTitle('ID события 5051')).toBeInTheDocument();
    expect(screen.getByTitle('ID события 1')).toBeInTheDocument();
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
    await screen.findByTitle('ID события 1');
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
    expect(await screen.findByTitle('ID события 1')).toBeInTheDocument();
    expect(listUrls(fetchMock)).toHaveLength(2);
    expect(screen.queryByText('Сервер вернул ошибку (код 500).')).not.toBeInTheDocument();
  });
});

describe('EventsBrowser — смена фильтра во время подгрузки', () => {
  it('сбрасывает курсор и занятость подгрузки: следующая страница идёт с новым курсором', async () => {
    const fetchMock = eventsFetch((url) => {
      if (url.includes('cursor=cursor-1')) return new Promise<Response>(() => {});
      return url.includes('types=PLAYER_DISCONNECTED')
        ? pageOf([eventItem('evt09002', 'PLAYER_DISCONNECTED')], 'cursor-2')
        : pageOf([eventItem('evt00001')], 'cursor-1');
    });
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события 1');
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('cursor=cursor-1'))).toBe(true),
    );

    mockSearchParams = new URLSearchParams('kinds=PLAYER_DISCONNECTED');
    rerender(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события 9002');

    // The superseded load-more never settles; the new list must not stay locked.
    const button = screen.getByRole('button', { name: 'Показать ещё' });
    expect(button).not.toHaveAttribute('aria-busy');
    fireEvent.click(button);
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('cursor=cursor-2'))).toBe(true),
    );
    const afterFilter = listUrls(fetchMock).filter((u) => u.includes('types=PLAYER_DISCONNECTED'));
    expect(afterFilter[0]).not.toContain('cursor=');
  });
});

describe('EventsBrowser — живое обновление и смена фильтра', () => {
  it('не подмешивает строки старого фильтра, если отложенное обновление сработало после смены фильтра', async () => {
    let unfilteredCalls = 0;
    const fetchMock = eventsFetch((url) => {
      if (url.includes('types=PLAYER_DISCONNECTED')) {
        return pageOf([eventItem('evt09002', 'PLAYER_DISCONNECTED')]);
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
    await screen.findByTitle('ID события 1');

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
            data: { server_id: 'srv-1', kinds: ['PLAYER_CONNECTED', 'PLAYER_DISCONNECTED'] },
          });
        });

      await frame();
      await advance(1);
      expect(unfilteredCalls).toBe(2);

      // A second frame inside the throttle window schedules a refresh ~5 s out.
      await frame();
      mockSearchParams = new URLSearchParams('kinds=PLAYER_DISCONNECTED');
      rerender(<EventsBrowser lockedServerId="srv-1" />);
      await advance(1);
      expect(screen.getByTitle('ID события 9002')).toBeInTheDocument();

      await advance(6000);
      expect(unfilteredCalls).toBe(2);
      expect(screen.queryByTitle('ID события 6002')).not.toBeInTheDocument();
      expect(screen.queryByTitle('ID события 6003')).not.toBeInTheDocument();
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
        data: { server_id: 'srv-1', kinds: ['PLAYER_CONNECTED'] },
      });
    });
    expect(listCall).toBe(1);

    await act(async () => {
      resolveFirst?.();
      await Promise.resolve();
    });
    expect(await screen.findByTitle('ID события 2', {}, { timeout: 2000 })).toBeInTheDocument();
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
    await screen.findByTitle('ID события 1');

    await act(async () => {
      liveHandlers.get('server.events.appended')?.({
        type: 'server.events.appended',
        ts: '2026-09-25T10:00:01.000Z',
        data: { server_id: 'srv-1', kinds: ['PLAYER_CONNECTED'] },
      });
    });
    expect(await screen.findByTitle('ID события 70100', {}, { timeout: 3000 })).toBeInTheDocument();
    // Ten pages were walked without meeting the old head: it is dropped and paging resumes after the last fetched page.
    expect(screen.queryByTitle('ID события 1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    await waitFor(() =>
      expect(listUrls(fetchMock).some((u) => u.includes('cursor=page-11'))).toBe(true),
    );
  }, 20_000);
});

describe('EventsBrowser — запись события', () => {
  it('показывает запись строки без отдельного запроса (GET /events/{id} нет)', async () => {
    const fetchMock = eventsFetch(() => pageOf([eventItem('evt00001')]));
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser lockedServerId="srv-1" />);
    await screen.findByTitle('ID события 1');
    fireEvent.click(screen.getByTitle('Показать событие #1'));
    expect(await screen.findByText(/"event_type": "PLAYER_CONNECTED"/)).toBeInTheDocument();
    expect(listUrls(fetchMock)).toHaveLength(1);
  });
});

describe('EventsBrowser — запрос garnison-backend', () => {
  it('без периода не шлёт from/to (бэкенд берёт 24 часа), типы — через запятую, один сервер', async () => {
    mockSearchParams = new URLSearchParams(
      'kinds=PLAYER_DIED,player.connected,CHAT_MESSAGE&servers=11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222&order=asc&rule=x',
    );
    const fetchMock = mockFetch();
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser />);
    await screen.findByText('Ничего не нашлось');
    const url = new URL(listUrls(fetchMock)[0] ?? '', 'http://panel.test');
    expect(url.searchParams.get('types')).toBe('PLAYER_DIED,CHAT_MESSAGE');
    expect(url.searchParams.get('server_id')).toBe('11111111-1111-4111-8111-111111111111');
    expect(url.searchParams.has('from')).toBe(false);
    expect(url.searchParams.has('order')).toBe(false);
    expect(url.searchParams.get('limit')).toBe('50');
    expect(screen.queryByRole('link', { name: /Экспорт/ })).not.toBeInTheDocument();
  });

  it('сводит SteamID64 к players.id через профиль, прежде чем читать журнал', async () => {
    mockSearchParams = new URLSearchParams('q=76561198000733103');
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/players/76561198000733103')) {
        return Promise.resolve(
          json({ id: 1001, last_name: 'Krovlin', steam_id: '76561198000733103', eos_id: null }),
        );
      }
      if (url.startsWith('/api/v1/events')) return Promise.resolve(pageOf([eventItem('evt00007')]));
      if (url.startsWith('/api/v1/servers'))
        return Promise.resolve(json({ items: [], next_cursor: null }));
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser />);
    await screen.findByTitle('ID события 7');
    const urls = listUrls(fetchMock);
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0] ?? '', 'http://panel.test').searchParams.get('player_id')).toBe('1001');
  });

  it('просит выбрать игрока, если ник подошёл нескольким, и не читает журнал', async () => {
    mockSearchParams = new URLSearchParams('q=Kro');
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/players?')) {
        return Promise.resolve(
          json({
            items: [
              { id: 1001, last_name: 'Krovlin', steam_id: null, eos_id: null },
              { id: 1005, last_name: 'Kronos', steam_id: null, eos_id: null },
            ],
            next_cursor: null,
          }),
        );
      }
      if (url.startsWith('/api/v1/servers'))
        return Promise.resolve(json({ items: [], next_cursor: null }));
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<EventsBrowser />);
    expect(await screen.findByText('Под «Kro» подходят несколько игроков')).toBeInTheDocument();
    expect(listUrls(fetchMock)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Kronos' }));
    expect(replaceMock).toHaveBeenCalledWith('/events?q=1005');
  });

  it('называет недостающее право на 403', async () => {
    vi.stubGlobal(
      'fetch',
      eventsFetch(() =>
        json(
          {
            code: 'forbidden',
            message: 'missing permission',
            details: { permission: 'history:read' },
            request_id: null,
          },
          403,
        ),
      ),
    );
    render(<EventsBrowser />);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.getByText(/history:read/)).toBeInTheDocument();
  });
});
