// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@/lib/live-bus';

type LiveHandler = (event: Extract<LiveEvent, { type: 'chat.message' }>) => void;
let liveHandlers: Partial<Record<string, LiveHandler>> = {};

vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: vi.fn((type: string, handler: LiveHandler) => {
    liveHandlers[type] = handler;
  }),
}));

import { ChatHistorySection } from './ChatHistorySection';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const PLAYER_ID = 'b1e2c3d4-0000-0000-0000-000000000001';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  liveHandlers = {};
});

describe('ChatHistorySection — race between loadMore() and a filter-driven load() (#433)', () => {
  it('ignores a stale loadMore() response that resolves after a newer filter load()', async () => {
    const firstPage = {
      items: [
        {
          id: 1,
          serverId: 'srv-1',
          scope: 'all',
          message: 'initial message',
          source: 'log',
          isFlagged: false,
          teamId: null,
          squadId: null,
          sentAt: '2026-07-01T10:00:00.000Z',
          player: { id: PLAYER_ID, nickname: 'Alpha' },
        },
      ],
      next_cursor: 'CURSOR_1',
    };
    const filteredPage = {
      items: [
        {
          id: 2,
          serverId: 'srv-1',
          scope: 'admin',
          message: 'admin channel message',
          source: 'log',
          isFlagged: false,
          teamId: null,
          squadId: null,
          sentAt: '2026-07-01T11:00:00.000Z',
          player: { id: PLAYER_ID, nickname: 'Alpha' },
        },
      ],
      next_cursor: null,
    };
    const countResponse = { count: 5 };

    let listCalls = 0;
    const staleLoadMore = deferred<Response>();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/chat/messages/count')) {
        return Promise.resolve(new Response(JSON.stringify(countResponse), { status: 200 }));
      }
      if (url.startsWith('/api/v1/chat/messages')) {
        listCalls += 1;
        if (listCalls === 1) {
          return Promise.resolve(new Response(JSON.stringify(firstPage), { status: 200 }));
        }
        if (listCalls === 2) {
          // loadMore(): held back deliberately to simulate it resolving late.
          return staleLoadMore.promise;
        }
        return Promise.resolve(new Response(JSON.stringify(filteredPage), { status: 200 }));
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ChatHistorySection playerId={PLAYER_ID} />);
    await screen.findByText('initial message');

    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));
    await vi.waitFor(() => expect(listCalls).toBe(2));

    // Apply a new filter while loadMore() is still in flight.
    fireEvent.click(screen.getByRole('button', { name: /применить/i }));
    await screen.findByText('admin channel message');
    expect(screen.queryByText('initial message')).not.toBeInTheDocument();

    // Now the stale loadMore() response finally arrives.
    staleLoadMore.resolve(
      new Response(
        JSON.stringify({ items: [{ ...firstPage.items[0], id: 99 }], next_cursor: 'STALE' }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 20));

    // It must not have clobbered the newer filter's result.
    expect(screen.queryByText('initial message')).not.toBeInTheDocument();
    expect(screen.getByText('admin channel message')).toBeInTheDocument();
  });
});

describe('ChatHistorySection — live chat.message events (#432, #470)', () => {
  it('renders a live message with a real uuidv7 frame id and its actual source', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/v1/chat/messages/count')) {
        return Promise.resolve(new Response(JSON.stringify({ count: 0 }), { status: 200 }));
      }
      if (url.startsWith('/api/v1/chat/messages')) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }),
        );
      }
      if (url.startsWith('/api/v1/servers')) {
        return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ChatHistorySection playerId={PLAYER_ID} />);
    await screen.findByText('Сообщений нет');

    liveHandlers['chat.message']?.({
      type: 'chat.message',
      ts: '2026-07-01T12:00:00.000Z',
      data: {
        id: '0192c1e4-9b2a-7c31-8f2e-5a1d3b6e7c90',
        server_id: 'srv-1',
        ts: '2026-07-01T12:00:00.000Z',
        channel: 'ChatAll',
        player_id: PLAYER_ID,
        player_name: 'Alpha',
        steam_id64: null,
        eos_id: null,
        message: 'live update',
        source: 'rcon',
      },
    });

    const messageCell = await screen.findByText('live update');
    const row = messageCell.closest('tr');
    expect(row).not.toBeNull();
    expect(row && within(row).getByText('Игра (RCON)')).toBeInTheDocument();
  });
});

function chatMsg(id: number, message: string) {
  return {
    id,
    serverId: 'srv-1',
    scope: 'all',
    message,
    source: 'log',
    isFlagged: false,
    teamId: null,
    squadId: null,
    sentAt: '2026-07-01T10:00:00.000Z',
    player: { id: PLAYER_ID, nickname: 'Alpha' },
  };
}

function liveEvent(id: string, ts: string): Extract<LiveEvent, { type: 'chat.message' }> {
  return {
    type: 'chat.message',
    ts,
    data: {
      id,
      server_id: 'srv-1',
      ts,
      channel: 'ChatAll',
      player_id: PLAYER_ID,
      player_name: 'Alpha',
      steam_id64: null,
      eos_id: null,
      message: `live ${id}`,
      source: 'rcon',
    },
  };
}

describe('ChatHistorySection — busy state, failed reloads and filters', () => {
  it('re-enables "Показать ещё" when a filter load supersedes an in-flight loadMore()', async () => {
    let listCalls = 0;
    const staleLoadMore = deferred<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/chat/messages/count')) {
          return Promise.resolve(new Response(JSON.stringify({ count: 1 }), { status: 200 }));
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        listCalls += 1;
        if (listCalls === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ items: [chatMsg(1, 'first')], next_cursor: 'C1' }), {
              status: 200,
            }),
          );
        }
        if (listCalls === 2) return staleLoadMore.promise;
        return Promise.resolve(
          new Response(JSON.stringify({ items: [chatMsg(2, 'filtered')], next_cursor: 'C2' }), {
            status: 200,
          }),
        );
      }),
    );

    render(<ChatHistorySection playerId={PLAYER_ID} />);
    await screen.findByText('first');
    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));
    await vi.waitFor(() => expect(listCalls).toBe(2));

    fireEvent.click(screen.getByRole('button', { name: /применить/i }));
    await screen.findByText('filtered');

    expect(screen.getByRole('button', { name: /показать ещё/i })).toBeEnabled();
  });

  it('drops the old rows and cursor and shows only the error when a filter reload fails', async () => {
    let listCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/chat/messages/count')) {
          return Promise.resolve(new Response(JSON.stringify({ count: 1 }), { status: 200 }));
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        listCalls += 1;
        if (listCalls === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ items: [chatMsg(1, 'first')], next_cursor: 'C1' }), {
              status: 200,
            }),
          );
        }
        return Promise.resolve(new Response('{}', { status: 500 }));
      }),
    );

    render(<ChatHistorySection playerId={PLAYER_ID} />);
    await screen.findByText('first');
    fireEvent.click(screen.getByRole('button', { name: /применить/i }));
    await screen.findByText('Сервер вернул ошибку (код 500).');

    expect(screen.queryByText('first')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /показать ещё/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Сообщений нет')).not.toBeInTheDocument();
  });

  it('commits the search text without applying unconfirmed dropdown edits', async () => {
    const listUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/chat/messages/count')) {
          return Promise.resolve(new Response(JSON.stringify({ count: 1 }), { status: 200 }));
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(
            new Response(JSON.stringify({ items: [{ id: 'srv-1', display_name: 'Alpha srv' }] }), {
              status: 200,
            }),
          );
        }
        listUrls.push(url);
        return Promise.resolve(
          new Response(JSON.stringify({ items: [chatMsg(1, 'first')], next_cursor: null }), {
            status: 200,
          }),
        );
      }),
    );

    render(<ChatHistorySection playerId={PLAYER_ID} />);
    await screen.findByText('first');
    await screen.findByRole('option', { name: 'Alpha srv' });

    await userEvent.selectOptions(screen.getByLabelText('Сервер'), 'srv-1');
    await userEvent.type(screen.getByLabelText('Поиск по сообщениям'), 'hello{Enter}');

    await waitFor(() => expect(listUrls).toHaveLength(2));
    const params = new URL(listUrls[1] ?? '', 'http://test').searchParams;
    expect(params.get('text')).toBe('hello');
    expect(params.get('serverId')).toBeNull();
  });
});

describe('ChatHistorySection — 30-day badge and live messages', () => {
  it('recounts after live messages instead of adding to the badge', async () => {
    let countCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.startsWith('/api/v1/chat/messages/count')) {
          countCalls += 1;
          // The window slid: the recount is lower than "initial + live messages".
          return Promise.resolve(
            new Response(JSON.stringify({ count: countCalls === 1 ? 10 : 8 }), { status: 200 }),
          );
        }
        if (url.startsWith('/api/v1/servers')) {
          return Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200 }),
        );
      }),
    );

    render(<ChatHistorySection playerId={PLAYER_ID} />);
    await screen.findByText('10 / 30д');

    // Only the timers are faked, and only after the initial load, so the
    // 2-second recount delay is driven by hand while fetches stay real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const ts = new Date().toISOString();
      act(() => {
        liveHandlers['chat.message']?.(liveEvent('0192c1e4-0000-7c31-8f2e-000000000001', ts));
        liveHandlers['chat.message']?.(liveEvent('0192c1e4-0000-7c31-8f2e-000000000001', ts));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1900);
      });
      expect(screen.getByText('10 / 30д')).toBeInTheDocument();
      expect(countCalls).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(screen.getByText('8 / 30д')).toBeInTheDocument();
      expect(countCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
