// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatDto, PlayerSummary } from '@/lib/data/dto';

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn(), replace: navigation.replace })),
  usePathname: vi.fn(() => '/chat'),
  useSearchParams: vi.fn(() => navigation.searchParams),
}));

import { clearPlayerNames } from '@/lib/data/players';
import ChatPage from './page';

const S1 = '019a7c3e-5b10-7a21-9c4d-1f2e3a4b5c61';
const S2 = '019a7c3e-9d42-7b88-8e15-2a3b4c5d6e72';

function msg(eventId: number, text: string, extra: Partial<ChatDto> = {}): ChatDto {
  return {
    at: '2026-12-03T05:30:20.485123Z',
    server_id: S1,
    event_id: eventId,
    player_id: 1001,
    channel: 'all',
    team_id: 1,
    squad_id: 2,
    message: text,
    is_flagged: false,
    flag_rule_ids: [],
    ...extra,
  };
}

function summary(id: number, name: string): PlayerSummary {
  return {
    id,
    steam_id: `7656119800000${id}`,
    eos_id: null,
    last_name: name,
    steam_eos_conflict: false,
    first_seen_at: '2026-11-01T10:00:00Z',
    last_seen_at: '2026-12-02T10:00:00Z',
  };
}

interface Mock {
  pages?: ChatDto[][];
  chatStatus?: number;
  chatError?: unknown;
  /** Answer of `GET /players?q=` for nickname resolution. */
  search?: PlayerSummary[];
}

/** Holds back `GET /chat` answers while set (a request that never finishes). */
const chatGate: { hold: Promise<void> | null } = { hold: null };

const NAMES: Record<number, string> = { 1001: 'Krovlin', 1002: 'Медведь' };

/** Answers like garnison-backend: `/chat` cursor pages, `/players/{id}`, `/players?q=`, `/servers`. */
function mockFetch(mock: Mock = {}) {
  const urls: URL[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const pages = mock.pages ?? [
    [msg(2, 'гг'), msg(1, 'нужен медик', { player_id: 1002, is_flagged: true })],
  ];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://panel.test');
    urls.push(url);
    if (url.pathname === '/api/v1/chat') signals.push(init?.signal);
    const reply = (body: unknown, status = 200) =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));
    if (url.pathname === '/api/v1/chat') {
      if (mock.chatStatus) return reply(mock.chatError, mock.chatStatus);
      const index = Number(url.searchParams.get('cursor') ?? '0');
      const items = pages[index] ?? [];
      const answer = () =>
        reply({ items, next_cursor: index + 1 < pages.length ? String(index + 1) : null });
      return chatGate.hold ? chatGate.hold.then(answer) : answer();
    }
    if (url.pathname === '/api/v1/players')
      return reply({ items: mock.search ?? [], next_cursor: null });
    const profile = /^\/api\/v1\/players\/(\d+)$/.exec(url.pathname);
    if (profile) {
      const id = Number(profile[1]);
      return reply({
        ...summary(id, NAMES[id] ?? `p${id}`),
        epic_id: null,
        be_guid: null,
        names: [],
        online_servers: [],
        erased_at: null,
      });
    }
    if (url.pathname === '/api/v1/servers') {
      return reply({
        items: [
          { id: S1, name: 'Гарнизон | Narva' },
          { id: S2, name: 'Гарнизон | Gorodok' },
        ],
        next_cursor: null,
      });
    }
    if (url.pathname === '/api/v1/me') return reply({ permissions: [], squad_permissions: [] });
    return Promise.reject(new Error(`unexpected ${url.pathname}`));
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    urls,
    pages,
    signals,
    chatCalls: () => urls.filter((u) => u.pathname === '/api/v1/chat'),
  };
}

beforeEach(() => {
  clearPlayerNames();
  chatGate.hold = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigation.replace.mockReset();
  navigation.searchParams = new URLSearchParams();
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
});

describe('ChatArchive on GET /chat', () => {
  it('reads the last 24 hours by default and names authors from their profiles', async () => {
    const api = mockFetch();
    render(<ChatPage />);

    expect(await screen.findByText('Krovlin')).toBeTruthy();
    expect(screen.getByText('Медведь')).toBeTruthy();
    const [first] = api.chatCalls();
    expect(first?.searchParams.get('limit')).toBe('100');
    expect(first?.searchParams.has('from')).toBe(false);
    expect(first?.searchParams.has('to')).toBe(false);
    expect(screen.getByText('Период: последние 24 ч')).toBeTruthy();
    expect(screen.getByText(/Это все сообщения за последние 24 часа/)).toBeTruthy();
    expect(screen.getByText('флаг')).toBeTruthy();
  });

  it('maps URL filters onto the backend query: one server, q, flagged, day bounds', async () => {
    navigation.searchParams = new URLSearchParams(
      `server=${S2}&server=${S1}&text=медик&flagged=1&from=2026-12-01&to=2026-12-02`,
    );
    const api = mockFetch();
    render(<ChatPage />);
    await screen.findByText('Krovlin');

    const query = api.chatCalls()[0]?.searchParams;
    expect(query?.get('server_id')).toBe(S2);
    expect(query?.get('q')).toBe('медик');
    expect(query?.get('flagged')).toBe('true');
    expect(query?.get('from')).toBe(new Date('2026-12-01T00:00:00').toISOString());
    expect(query?.get('to')).toBe(new Date('2026-12-03T00:00:00').toISOString());
    expect(screen.queryByText(/Это все сообщения за последние 24 часа/)).toBeNull();
  });

  it('pages with the cursor through «Показать ещё»', async () => {
    const api = mockFetch({ pages: [[msg(3, 'первая')], [msg(2, 'вторая')]] });
    render(<ChatPage />);
    await screen.findByText('первая');
    await userEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    expect(await screen.findByText('вторая')).toBeTruthy();
    expect(api.chatCalls().at(-1)?.searchParams.get('cursor')).toBe('1');
  });

  it('passes a SteamID64 as player_id without a lookup', async () => {
    navigation.searchParams = new URLSearchParams('player=76561198000733103');
    const api = mockFetch();
    render(<ChatPage />);
    await screen.findByText('Krovlin');
    expect(api.chatCalls()[0]?.searchParams.get('player_id')).toBe('76561198000733103');
    expect(api.urls.some((u) => u.pathname === '/api/v1/players')).toBe(false);
  });

  it('resolves a unique nickname to players.id before reading the chat', async () => {
    navigation.searchParams = new URLSearchParams('player=Krovlin');
    const api = mockFetch({ search: [summary(1001, 'Krovlin')] });
    render(<ChatPage />);
    await screen.findByText('гг');
    expect(api.chatCalls().every((u) => u.searchParams.get('player_id') === '1001')).toBe(true);
  });

  it('asks which player is meant when a nickname matches several, without reading anyone’s chat', async () => {
    navigation.searchParams = new URLSearchParams('player=Kro');
    const api = mockFetch({ search: [summary(1001, 'Krovlin'), summary(1005, 'Kronos')] });
    render(<ChatPage />);

    expect(await screen.findByText('Под «Kro» подходят несколько игроков')).toBeTruthy();
    expect(api.chatCalls()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Kronos' }));
    expect(navigation.replace).toHaveBeenCalledWith('/chat?player=1005');
  });

  it('says so when no player matches the nickname', async () => {
    navigation.searchParams = new URLSearchParams('player=Nobody');
    const api = mockFetch({ search: [] });
    render(<ChatPage />);
    expect(await screen.findByText('Игрок не найден')).toBeTruthy();
    expect(api.chatCalls()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Убрать игрока' }));
    expect(navigation.replace).toHaveBeenCalledWith('/chat');
  });

  it('shows the 24-hour empty state with a hint to pick a period', async () => {
    mockFetch({ pages: [[]] });
    render(<ChatPage />);
    expect(await screen.findByText('За последние 24 часа сообщений нет')).toBeTruthy();
    expect(screen.getByText(/Более ранние сообщения — через «Период»/)).toBeTruthy();
  });

  it('names the missing permission on 403', async () => {
    mockFetch({
      chatStatus: 403,
      chatError: {
        code: 'forbidden',
        message: 'missing permission',
        details: { permission: 'chat:read' },
        request_id: null,
      },
    });
    render(<ChatPage />);
    expect(await screen.findByText('Нет доступа')).toBeTruthy();
    expect(screen.getByText(/chat:read/)).toBeTruthy();
  });

  it('explains a period longer than 366 days', async () => {
    navigation.searchParams = new URLSearchParams('from=2025-01-01&to=2026-12-01');
    mockFetch({
      chatStatus: 400,
      chatError: {
        code: 'date_range_too_long',
        message: 'too long',
        details: { max_days: 366 },
        request_id: null,
      },
    });
    render(<ChatPage />);
    expect(await screen.findByText(/366/)).toBeTruthy();
  });

  describe('live feed (poll of the head page)', () => {
    async function liveOn() {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await userEvent
        .setup({ advanceTimers: () => {} })
        .click(screen.getAllByLabelText('Живой поток')[0] as HTMLElement);
    }

    it('re-reads GET /chat every 3 s and puts only new lines on top, without repeats', async () => {
      const api = mockFetch();
      render(<ChatPage />);
      await screen.findByText('Krovlin');
      await liveOn();
      await waitFor(() => expect(api.chatCalls()).toHaveLength(2));

      api.pages[0] = [msg(3, 'свежее сообщение'), ...(api.pages[0] ?? [])];
      vi.advanceTimersByTime(3000);
      expect(await screen.findByText('свежее сообщение')).toBeTruthy();
      expect(screen.getAllByText('гг')).toHaveLength(1);
      expect(screen.getAllByRole('listitem')[0]?.textContent).toContain('свежее сообщение');
      expect(api.chatCalls()[2]?.searchParams.get('cursor')).toBeNull();
    });

    it('does not start a request while the previous one is unfinished', async () => {
      const api = mockFetch();
      render(<ChatPage />);
      await screen.findByText('Krovlin');
      let release: () => void = () => {};
      chatGate.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      await liveOn();
      await waitFor(() => expect(api.chatCalls()).toHaveLength(2));
      vi.advanceTimersByTime(9000);
      expect(api.chatCalls()).toHaveLength(2);
      chatGate.hold = null;
      release();
      await waitFor(() => expect(api.chatCalls()).toHaveLength(2));
      vi.advanceTimersByTime(3000);
      await waitFor(() => expect(api.chatCalls()).toHaveLength(3));
    });

    it('waits while the tab is hidden and reads at once when it is visible again', async () => {
      const api = mockFetch();
      render(<ChatPage />);
      await screen.findByText('Krovlin');
      await liveOn();
      await waitFor(() => expect(api.chatCalls()).toHaveLength(2));

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      vi.advanceTimersByTime(9000);
      expect(api.chatCalls()).toHaveLength(2);

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      await waitFor(() => expect(api.chatCalls()).toHaveLength(3));
    });

    it('stops polling and aborts the request on unmount', async () => {
      const api = mockFetch();
      const view = render(<ChatPage />);
      await screen.findByText('Krovlin');
      chatGate.hold = new Promise<void>(() => {});
      await liveOn();
      await waitFor(() => expect(api.chatCalls()).toHaveLength(2));
      view.unmount();
      expect(api.signals.at(-1)?.aborted).toBe(true);
      vi.advanceTimersByTime(9000);
      expect(api.chatCalls()).toHaveLength(2);
    });

    it('does not poll while the live feed is off', async () => {
      const api = mockFetch();
      render(<ChatPage />);
      await screen.findByText('Krovlin');
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      vi.advanceTimersByTime(9000);
      expect(api.chatCalls()).toHaveLength(1);
    });
  });

  it('labels server-wide lines without a player as «Сервер» and offers no profile link', async () => {
    mockFetch({
      pages: [[msg(9, 'рестарт через 5 минут', { player_id: null, channel: 'admin' })]],
    });
    render(<ChatPage />);
    const line = (await screen.findByText('рестарт через 5 минут')).closest('li') as HTMLElement;
    expect(within(line).getByText('Сервер')).toBeTruthy();
    expect(within(line).queryByRole('link')).toBeNull();
    await waitFor(() => expect(screen.queryByText('#null')).toBeNull());
  });
});
