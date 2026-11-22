// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const stableSearchParams = new URLSearchParams();
let currentSearchParams = stableSearchParams;

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
  usePathname: vi.fn(() => '/chat'),
  useSearchParams: vi.fn(() => currentSearchParams),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

import type { ChatMessage } from '@/lib/live-bus';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { deferred } from '@/test-support';
import { ChatArchive } from './ChatArchive';

const MESSAGES_RESPONSE = {
  items: [
    {
      id: 1,
      serverId: 'srv-1',
      scope: 'all',
      message: 'hello everyone',
      source: 'chat',
      isFlagged: false,
      teamId: null,
      squadId: null,
      sentAt: '2026-04-23T11:30:20.485Z',
      player: { id: 'player-1', nickname: 'Alpha' },
    },
  ],
  next_cursor: null,
};

/**
 * `meRead` is settled once the component has read the body of the `/api/v1/me` answer, so a test
 * that expects a hidden button can wait for the permissions to arrive: before that, `me === null`
 * hides the button too and the check would pass for the wrong reason.
 */
function mockFetch(opts: {
  canBan: boolean;
  permissions?: string[];
  meRead?: { resolve: () => void };
}) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/chat/messages')) {
      return Promise.resolve(new Response(JSON.stringify(MESSAGES_RESPONSE), { status: 200 }));
    }
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
    }
    if (url === '/api/v1/me') {
      const res = new Response(
        JSON.stringify({
          squad_permissions: opts.canBan ? ['ban'] : [],
          permissions: opts.permissions ?? (opts.canBan ? ['mod:ban_perm'] : []),
        }),
        { status: 200 },
      );
      const readJson = res.json.bind(res);
      res.json = async () => {
        const body = await readJson();
        opts.meRead?.resolve();
        return body;
      };
      return Promise.resolve(res);
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

/** Waits until the `/api/v1/me` body was read and React rendered what followed. */
async function waitForMe(meRead: Promise<void>) {
  await act(async () => {
    await meRead;
  });
  await act(async () => {});
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  currentSearchParams = stableSearchParams;
});

/** «⋯» строки ленты: «Забанить ник…» — пункт меню, а не кнопка в строке (спека §1.9). */
async function openRowMenu(nick: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Действия: ${nick}` }));
  });
}

describe('ChatArchive — BANNAME-3 ban button gating + prefill', () => {
  it('hides the «Забанить ник» button without the ban squad permission', async () => {
    const meRead = deferred<void>();
    vi.stubGlobal('fetch', mockFetch({ canBan: false, meRead }));
    render(<ChatArchive />);
    await screen.findByText('Alpha');
    await waitForMe(meRead.promise);
    await openRowMenu('Alpha');
    expect(screen.queryByRole('menuitem', { name: /забанить ник/i })).not.toBeInTheDocument();
  });

  it('hides the «Забанить ник» button with Squad ban but only mod:ban_temp', async () => {
    const meRead = deferred<void>();
    vi.stubGlobal('fetch', mockFetch({ canBan: true, permissions: ['mod:ban_temp'], meRead }));
    render(<ChatArchive />);
    await screen.findByText('Alpha');
    await waitForMe(meRead.promise);
    await openRowMenu('Alpha');
    expect(screen.queryByRole('menuitem', { name: /забанить ник/i })).not.toBeInTheDocument();
  });

  it('shows a «Забанить ник» button with the ban squad permission, prefilling the modal with the row nickname', async () => {
    vi.stubGlobal('fetch', mockFetch({ canBan: true }));
    render(<ChatArchive />);
    await screen.findByText('Alpha');
    await openRowMenu('Alpha');
    fireEvent.click(await screen.findByRole('menuitem', { name: /забанить ник/i }));
    const patternInput = (await screen.findByLabelText(/паттерн/i)) as HTMLInputElement;
    expect(patternInput.value).toBe('Alpha');
  });
});

describe('ChatArchive — race between loadMore() and a filter-driven load() (#504)', () => {
  it('ignores a stale loadMore() response that resolves after a newer filter load()', async () => {
    const firstPage = {
      items: [
        {
          id: 1,
          serverId: 'srv-1',
          scope: 'all',
          message: 'page one',
          source: 'chat',
          isFlagged: false,
          teamId: null,
          squadId: null,
          sentAt: '2026-04-23T11:30:20.485Z',
          player: { id: 'player-1', nickname: 'Alpha' },
        },
      ],
      next_cursor: 'CURSOR_1',
    };
    const staleLoadMorePage = deferred<Response>();
    const newFilterPage = {
      items: [
        {
          id: 2,
          serverId: 'srv-1',
          scope: 'admin',
          message: 'new filter message',
          source: 'chat',
          isFlagged: false,
          teamId: null,
          squadId: null,
          sentAt: '2026-04-23T12:00:00.000Z',
          player: { id: 'player-2', nickname: 'Bravo' },
        },
      ],
      next_cursor: null,
    };

    let messagesCall = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/chat/messages')) {
        messagesCall += 1;
        if (messagesCall === 1) {
          return Promise.resolve(new Response(JSON.stringify(firstPage), { status: 200 }));
        }
        if (messagesCall === 2) {
          // The «Показать ещё» request: resolves only after we force it, later.
          return staleLoadMorePage.promise;
        }
        return Promise.resolve(new Response(JSON.stringify(newFilterPage), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
      }
      if (url === '/api/v1/me') {
        return Promise.resolve(
          new Response(JSON.stringify({ squad_permissions: [] }), { status: 200 }),
        );
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    currentSearchParams = new URLSearchParams();
    const { rerender } = render(<ChatArchive />);
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));
    await vi.waitFor(() => expect(messagesCall).toBe(2));

    currentSearchParams = new URLSearchParams({ scope: 'admin' });
    rerender(<ChatArchive />);
    await screen.findByText('new filter message');
    expect(screen.queryByText('page one')).not.toBeInTheDocument();

    // Now the stale loadMore() response finally arrives.
    staleLoadMorePage.resolve(
      new Response(
        JSON.stringify({ items: [{ ...firstPage.items[0], id: 99 }], next_cursor: 'STALE' }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 20));

    // It must not have clobbered the newer filter's result.
    expect(screen.queryByText('page one')).not.toBeInTheDocument();
    expect(screen.getByText('new filter message')).toBeInTheDocument();
  });
});

function chatItem(id: number, message: string) {
  return {
    id,
    serverId: 'srv-1',
    scope: 'all',
    message,
    source: 'chat',
    isFlagged: false,
    teamId: null,
    squadId: null,
    sentAt: '2026-04-23T11:30:20.485Z',
    player: { id: `player-${id}`, nickname: `Nick${id}` },
  };
}

function chatFetch(handle: (url: string) => Promise<Response>) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.startsWith('/api/v1/chat/messages')) return handle(url);
    if (url === '/api/v1/me') {
      return Promise.resolve(
        new Response(JSON.stringify({ squad_permissions: [] }), { status: 200 }),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
  });
}

function page(items: ReturnType<typeof chatItem>[], nextCursor: string | null) {
  return Promise.resolve(
    new Response(JSON.stringify({ items, next_cursor: nextCursor }), { status: 200 }),
  );
}

describe('ChatArchive — смена фильтра во время подгрузки', () => {
  it('снимает занятость «Показать ещё» и берёт курсор новой выборки', async () => {
    const fetchMock = chatFetch((url) => {
      if (url.includes('cursor=CURSOR_1')) return new Promise<Response>(() => {});
      if (url.includes('cursor=CURSOR_2')) return page([chatItem(3, 'third page')], null);
      if (url.includes('scope=admin')) return page([chatItem(2, 'admin page')], 'CURSOR_2');
      return page([chatItem(1, 'page one')], 'CURSOR_1');
    });
    vi.stubGlobal('fetch', fetchMock);
    currentSearchParams = new URLSearchParams();
    const { rerender } = render(<ChatArchive />);
    await screen.findByText('page one');

    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));
    await vi.waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('cursor=CURSOR_1'))).toBe(
        true,
      ),
    );

    currentSearchParams = new URLSearchParams({ scope: 'admin' });
    rerender(<ChatArchive />);
    await screen.findByText('admin page');

    const button = screen.getByRole('button', { name: /показать ещё/i });
    expect(button).not.toHaveAttribute('aria-busy');
    fireEvent.click(button);
    expect(await screen.findByText('third page')).toBeInTheDocument();
  });
});

describe('ChatArchive — ошибки загрузки', () => {
  it('не выдаёт ошибку за пустой архив и описывает её по-русски', async () => {
    vi.stubGlobal(
      'fetch',
      chatFetch(() => Promise.resolve(new Response(null, { status: 500 }))),
    );
    render(<ChatArchive />);

    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('Сообщений пока нет')).not.toBeInTheDocument();
    expect(screen.queryByText(/HTTP 500/)).not.toBeInTheDocument();
  });

  it('убирает баннер ошибки, когда повторная подгрузка удалась', async () => {
    let moreCalls = 0;
    vi.stubGlobal(
      'fetch',
      chatFetch((url) => {
        if (url.includes('cursor=')) {
          moreCalls += 1;
          return moreCalls === 1
            ? Promise.resolve(new Response(null, { status: 500 }))
            : page([chatItem(2, 'second page')], null);
        }
        return page([chatItem(1, 'page one')], 'CURSOR_1');
      }),
    );
    render(<ChatArchive />);
    await screen.findByText('page one');

    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));
    await screen.findByText('Сервер вернул ошибку (код 500).');
    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));

    expect(await screen.findByText('second page')).toBeInTheDocument();
    expect(screen.queryByText('Сервер вернул ошибку (код 500).')).not.toBeInTheDocument();
  });
});

function liveFrame(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'live-1',
    server_id: 'srv-1',
    ts: '2026-04-23T12:00:00.000Z',
    channel: 'ChatAll',
    player_id: 'player-1',
    player_name: 'Rambo2',
    steam_id64: '76561198000000001',
    eos_id: null,
    message: 'live hello',
    source: 'log',
    ...overrides,
  };
}

/** Delivers a `chat.message` frame to the handler ChatArchive registered most recently. */
function emitChatFrame(message: ChatMessage) {
  const calls = vi.mocked(useLiveSubscription).mock.calls;
  const handler = calls[calls.length - 1]?.[1] as (event: unknown) => void;
  act(() => handler({ type: 'chat.message', data: message }));
}

/**
 * Fakes only the timers after the first load, so the head refetch delay is a clock advance;
 * testing-library helpers wait on a real `setTimeout` and must not run until `vi.useRealTimers()`.
 */
function fakeTimersAndAdvance() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
}

function archiveCalls(fetchMock: ReturnType<typeof chatFetch>) {
  return fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/chat/messages'));
}

describe('ChatArchive — живой поток и поиск по игроку', () => {
  it('без фильтра по игроку дописывает кадр в ленту, не обращаясь к архиву', async () => {
    const fetchMock = chatFetch(() => page([chatItem(1, 'page one')], null));
    vi.stubGlobal('fetch', fetchMock);
    currentSearchParams = new URLSearchParams();
    render(<ChatArchive />);
    await screen.findByText('page one');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Живой поток' }));

    emitChatFrame(liveFrame());

    expect(await screen.findByText('live hello')).toBeInTheDocument();
    expect(archiveCalls(fetchMock)).toHaveLength(1);
  });

  it('с фильтром по игроку не сверяет кадр по нику, а подтягивает голову архива', async () => {
    let headLoaded = false;
    const fetchMock = chatFetch((url) => {
      expect(url).toContain('playerQuery=Rambo');
      return headLoaded
        ? page([chatItem(2, 'renamed player message'), chatItem(1, 'page one')], null)
        : page([chatItem(1, 'page one')], null);
    });
    vi.stubGlobal('fetch', fetchMock);
    currentSearchParams = new URLSearchParams({ player: 'Rambo' });
    render(<ChatArchive />);
    await screen.findByText('page one');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Живой поток' }));
    const advance = fakeTimersAndAdvance();

    // The frame carries a nickname without «Rambo»: the archive (past names) still returns it.
    headLoaded = true;
    emitChatFrame(liveFrame({ player_name: 'SomethingElse' }));
    emitChatFrame(liveFrame({ id: 'live-2', player_name: 'SomethingElse' }));
    expect(screen.queryByText('live hello')).not.toBeInTheDocument();

    await advance(1000);
    expect(screen.getByText('renamed player message')).toBeInTheDocument();
    expect(screen.getAllByText('page one')).toHaveLength(1);
    // Two frames inside the delay produce one refetch: the initial load plus the head.
    expect(archiveCalls(fetchMock)).toHaveLength(2);
    expect(screen.queryByText(/под прежним ником/)).not.toBeInTheDocument();
  });

  it('не подтягивает голову архива, когда кадр не проходит остальные фильтры', async () => {
    const fetchMock = chatFetch(() => page([chatItem(1, 'page one')], null));
    vi.stubGlobal('fetch', fetchMock);
    currentSearchParams = new URLSearchParams({ player: 'Rambo', scope: 'admin' });
    render(<ChatArchive />);
    await screen.findByText('page one');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Живой поток' }));
    const advance = fakeTimersAndAdvance();

    emitChatFrame(liveFrame({ channel: 'ChatAll' }));
    await advance(1300);

    expect(archiveCalls(fetchMock)).toHaveLength(1);
  });
});
