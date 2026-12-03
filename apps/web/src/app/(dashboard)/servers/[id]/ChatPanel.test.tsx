// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LiveEvent } from '@/lib/live-bus';
import { json } from '@/test-support';

const busState = vi.fn(() => 'open');
type ChatHandler = (event: Extract<LiveEvent, { type: 'chat.message' }>) => void;
let chatHandler: ChatHandler | null = null;
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (type: string, handler: ChatHandler) => {
    if (type === 'chat.message') chatHandler = handler;
  },
  useLiveBusState: () => busState(),
}));

import { clearPlayerNames } from '@/lib/data/players';
import { ChatPanel } from './ChatPanel';

/** A `GET /chat` row (`ChatDto`): no sender name, only `player_id`. */
function archiveItem(id: number, channel: string, message: string, at: string) {
  return {
    at,
    server_id: 'srv-1',
    event_id: id,
    player_id: id,
    channel,
    team_id: null,
    squad_id: null,
    message,
    is_flagged: false,
    flag_rule_ids: [],
  };
}

const NAMES: Record<string, string> = { '2': 'Второй', '3': 'Третий', '9': 'Девятый' };

/** The archive answers newest first, as the API does. */
const ARCHIVE_ALL = [
  archiveItem(3, 'team', 'вторая реплика', '2026-07-01T10:02:00.000Z'),
  archiveItem(2, 'all', 'первая реплика', '2026-07-01T10:01:00.000Z'),
];

function liveMessage(channel: ChatMessage['channel'], id: string, text: string): ChatMessage {
  return {
    id,
    server_id: 'srv-1',
    channel,
    player_name: 'Живой',
    player_id: null,
    steam_id64: null,
    eos_id: null,
    source: 'log',
    message: text,
    ts: '2026-07-01T10:05:00.000Z',
  };
}

function pushLive(message: ChatMessage) {
  act(() => {
    chatHandler?.({ type: 'chat.message', ts: message.ts, data: message });
  });
}

let fetchMock: ReturnType<typeof vi.fn>;

/** `GET /chat` answers `items`; `GET /players/{id}` gives the sender name. */
function stubArchive(items: unknown[] = ARCHIVE_ALL) {
  fetchMock = vi.fn((input: unknown) => {
    const url = new URL(String(input), 'http://panel.test');
    const player = /^\/api\/v1\/players\/(\d+)$/.exec(url.pathname);
    if (player) {
      const id = player[1] ?? '';
      return Promise.resolve(
        json({ id: Number(id), last_name: NAMES[id] ?? null, steam_id: null, eos_id: null }),
      );
    }
    return Promise.resolve(json({ items, next_cursor: null }));
  });
  vi.stubGlobal('fetch', fetchMock);
}

function archiveCalls(): URLSearchParams[] {
  return fetchMock.mock.calls
    .map((call) => new URL(String(call[0]), 'http://panel.test'))
    .filter((url) => url.pathname === '/api/v1/chat')
    .map((url) => url.searchParams);
}

beforeEach(() => stubArchive());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  chatHandler = null;
  clearPlayerNames();
  busState.mockReturnValue('open');
  localStorage.removeItem('sq-chat-show-time');
});

describe('ChatPanel', () => {
  it('is a valid React component', () => {
    expect(ChatPanel).toBeDefined();
    expect(typeof ChatPanel).toBe('object');
  });

  it('names the live-bus state in words, not only by colour', () => {
    render(<ChatPanel serverId="srv-1" />);
    expect(screen.getByRole('heading', { name: 'Чат сервера' })).toBeInTheDocument();
    expect(screen.getByText('в эфире')).toBeInTheDocument();
  });

  it('says so when the event stream is down', () => {
    busState.mockReturnValue('closed');
    render(<ChatPanel serverId="srv-1" />);
    expect(screen.getByText('нет связи')).toBeInTheDocument();
  });

  it('explains an empty chat instead of showing a blank panel', async () => {
    stubArchive([]);
    render(<ChatPanel serverId="srv-1" />);
    expect(await screen.findByText(/Сообщения появятся/)).toBeInTheDocument();
  });
});

describe('ChatPanel — канал', () => {
  it('loads the last 24 h of GET /chat for the server, oldest line first, with sender names', async () => {
    render(<ChatPanel serverId="srv-1" />);

    expect(await screen.findByText('первая реплика')).toBeInTheDocument();
    const [query] = archiveCalls();
    expect(query?.get('server_id')).toBe('srv-1');
    expect(query?.get('limit')).toBe('100');
    expect(query?.has('scope')).toBe(false);

    const lines = screen.getAllByRole('listitem').map((row) => row.textContent ?? '');
    expect(lines[0]).toContain('первая реплика');
    expect(lines[1]).toContain('вторая реплика');
    await waitFor(() => expect(screen.getByText('Второй')).toBeInTheDocument());
  });

  it('offers the channels as a named group with «Все каналы» selected first', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    const group = screen.getByRole('group', { name: 'Канал чата' });
    const names = within(group)
      .getAllByRole('button')
      .map((tab) => tab.textContent);
    expect(names).toEqual(['Все каналы', 'Общий', 'Команда', 'Отряд', 'Админ']);
    expect(screen.getByRole('button', { name: 'Все каналы' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it.each([
    ['Общий', 'первая реплика', 'вторая реплика'],
    ['Команда', 'вторая реплика', 'первая реплика'],
  ])('«%s» narrows the loaded page without a new request', async (label, shown, hidden) => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    fireEvent.click(screen.getByRole('button', { name: label }));

    expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(hidden)).not.toBeInTheDocument();
    expect(archiveCalls()).toHaveLength(1);
  });

  it('returning to «Все каналы» shows every channel again', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');
    fireEvent.click(screen.getByRole('button', { name: 'Отряд' }));
    expect(screen.queryByText('первая реплика')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Все каналы' }));
    expect(screen.getByText('первая реплика')).toBeInTheDocument();
    expect(screen.getByText('вторая реплика')).toBeInTheDocument();
  });

  it('says the channel is empty instead of the generic empty text', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    fireEvent.click(screen.getByRole('button', { name: 'Админ' }));

    expect(await screen.findByText(/в этом канале пока нет сообщений/i)).toBeInTheDocument();
  });

  it('appends a live line only when it belongs to the chosen channel', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');
    fireEvent.click(screen.getByRole('button', { name: 'Команда' }));

    pushLive(liveMessage('ChatAll', 'live-1', 'общий чат'));
    pushLive(liveMessage('ChatTeam', 'live-2', 'командный чат'));

    expect(screen.queryByText('общий чат')).not.toBeInTheDocument();
    expect(screen.getByText('командный чат')).toBeInTheDocument();
  });

  it('shows every live channel under «Все каналы»', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    pushLive(liveMessage('ChatAdmin', 'live-1', 'админский чат'));
    pushLive(liveMessage('ChatSquad', 'live-2', 'чат отряда'));

    expect(screen.getByText('админский чат')).toBeInTheDocument();
    expect(screen.getByText('чат отряда')).toBeInTheDocument();
  });

  it('keeps live lines across a channel switch and shows only the chosen channel', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');
    pushLive(liveMessage('ChatAll', 'live-1', 'общий чат'));
    expect(screen.getByText('общий чат')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Команда' }));
    expect(screen.queryByText('общий чат')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Общий' }));
    expect(screen.getByText('общий чат')).toBeInTheDocument();
  });

  it('does not repeat a live line the history already holds', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    pushLive({
      ...liveMessage('ChatTeam', 'live-old', 'вторая реплика'),
      ts: '2026-07-01T10:02:00.000Z',
    });

    expect(screen.getAllByText('вторая реплика')).toHaveLength(1);
  });

  it('reports a failed history load with a retry and keeps the live feed working', async () => {
    fetchMock = vi.fn(() => Promise.resolve(json({ error: 'boom' }, 500)));
    vi.stubGlobal('fetch', fetchMock);
    render(<ChatPanel serverId="srv-1" />);

    expect(await screen.findByText('Не удалось загрузить историю чата')).toBeInTheDocument();
    pushLive(liveMessage('ChatAll', 'live-1', 'пока историю не загрузить'));
    expect(screen.getByText('пока историю не загрузить')).toBeInTheDocument();

    stubArchive();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('первая реплика')).toBeInTheDocument();
    expect(screen.queryByText('Не удалось загрузить историю чата')).not.toBeInTheDocument();
  });

  it('на узкой ленте открывает сообщение тапом и сообщает о живой строке', async () => {
    const onSelect = vi.fn();
    const onLive = vi.fn();
    render(
      <ChatPanel
        serverId="srv-1"
        variant="stream"
        onSelectMessage={onSelect}
        onLiveMessage={onLive}
      />,
    );
    const row = await screen.findByRole('button', { name: /первая реплика/ });
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ message: 'первая реплика' }));
    pushLive(liveMessage('ChatAll', 'live-9', 'свежая строка'));
    expect(onLive).toHaveBeenCalledOnce();
  });

  it('hides the clock from the menu', async () => {
    stubArchive([archiveItem(8, 'all', 'рестарт через пять минут', '2026-07-01T10:04:00.000Z')]);
    render(<ChatPanel serverId="srv-1" />);
    expect(await screen.findByText('рестарт через пять минут')).toBeInTheDocument();
    const row = screen.getByRole('listitem');
    expect(row.textContent ?? '').toMatch(/\d{2}:\d{2}:\d{2}/);

    fireEvent.click(screen.getByRole('button', { name: 'Меню чата' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Показывать время' }));
    expect(row.textContent ?? '').not.toMatch(/\d{2}:\d{2}:\d{2}/);
  });
});
