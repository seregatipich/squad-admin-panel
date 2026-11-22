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

import { ChatPanel } from './ChatPanel';

function archiveItem(id: number, scope: string, nickname: string, message: string, sentAt: string) {
  return {
    id,
    serverId: 'srv-1',
    scope,
    message,
    source: 'log',
    isFlagged: false,
    teamId: null,
    squadId: null,
    sentAt,
    player: { id: `p-${id}`, nickname },
  };
}

/** The archive answers newest first, as the API does. */
const ARCHIVE_ALL = [
  archiveItem(3, 'team', 'Третий', 'вторая реплика', '2026-07-01T10:02:00.000Z'),
  archiveItem(2, 'all', 'Второй', 'первая реплика', '2026-07-01T10:01:00.000Z'),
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

function stubArchive(items: unknown[] = ARCHIVE_ALL) {
  fetchMock = vi.fn(() => Promise.resolve(json({ items, next_cursor: null })));
  vi.stubGlobal('fetch', fetchMock);
}

/** Query of the last archive request, parsed so the test does not depend on parameter order. */
function lastArchiveQuery(): URLSearchParams {
  const url = String(fetchMock.mock.calls.at(-1)?.[0]);
  expect(url.startsWith('/api/v1/chat/messages?')).toBe(true);
  return new URL(url, 'http://panel.test').searchParams;
}

beforeEach(() => stubArchive());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  chatHandler = null;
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
  it('loads the server history for the four live channels, oldest line first', async () => {
    render(<ChatPanel serverId="srv-1" />);

    expect(await screen.findByText('первая реплика')).toBeInTheDocument();
    const query = lastArchiveQuery();
    expect(query.get('serverId')).toBe('srv-1');
    expect(query.getAll('scope').sort()).toEqual(['admin', 'all', 'broadcast', 'squad', 'team']);
    expect(query.get('limit')).toBe('100');

    const lines = screen.getAllByRole('listitem').map((row) => row.textContent ?? '');
    expect(lines[0]).toContain('первая реплика');
    expect(lines[1]).toContain('вторая реплика');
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
    ['Общий', 'all'],
    ['Команда', 'team'],
    ['Отряд', 'squad'],
    ['Админ', 'admin'],
  ])('«%s» asks the server for scope=%s only', async (label, scope) => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    fireEvent.click(screen.getByRole('button', { name: label }));

    await waitFor(() => expect(lastArchiveQuery().getAll('scope')).toEqual([scope]));
    expect(lastArchiveQuery().get('serverId')).toBe('srv-1');
    expect(screen.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows what the server returned for the channel and does not filter the page itself', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    stubArchive([archiveItem(9, 'all', 'Чужой', 'пришло от сервера', '2026-07-01T10:03:00.000Z')]);
    fireEvent.click(screen.getByRole('button', { name: 'Команда' }));

    expect(await screen.findByText('пришло от сервера')).toBeInTheDocument();
    expect(screen.queryByText('первая реплика')).not.toBeInTheDocument();
  });

  it('returning to «Все каналы» asks for all four live channels again', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');
    fireEvent.click(screen.getByRole('button', { name: 'Отряд' }));
    await waitFor(() => expect(lastArchiveQuery().getAll('scope')).toEqual(['squad']));

    fireEvent.click(screen.getByRole('button', { name: 'Все каналы' }));
    await waitFor(() =>
      expect(lastArchiveQuery().getAll('scope').sort()).toEqual([
        'admin',
        'all',
        'broadcast',
        'squad',
        'team',
      ]),
    );
  });

  it('says the channel is empty instead of the generic empty text', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');

    stubArchive([]);
    fireEvent.click(screen.getByRole('button', { name: 'Админ' }));

    expect(await screen.findByText(/в этом канале пока нет сообщений/i)).toBeInTheDocument();
  });

  it('appends a live line only when it belongs to the chosen channel', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');
    fireEvent.click(screen.getByRole('button', { name: 'Команда' }));
    await waitFor(() => expect(lastArchiveQuery().getAll('scope')).toEqual(['team']));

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

  it('drops the live lines of the previous channel when the channel changes', async () => {
    render(<ChatPanel serverId="srv-1" />);
    await screen.findByText('первая реплика');
    pushLive(liveMessage('ChatAll', 'live-1', 'общий чат'));
    expect(screen.getByText('общий чат')).toBeInTheDocument();

    stubArchive([]);
    fireEvent.click(screen.getByRole('button', { name: 'Команда' }));

    await screen.findByText(/в этом канале пока нет сообщений/i);
    expect(screen.queryByText('общий чат')).not.toBeInTheDocument();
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

  it('renders an archived announcement and hides the clock from the menu', async () => {
    stubArchive([
      archiveItem(8, 'broadcast', 'Админ', 'рестарт через пять минут', '2026-07-01T10:04:00.000Z'),
    ]);
    render(<ChatPanel serverId="srv-1" />);
    expect(await screen.findByText('Объявление')).toBeInTheDocument();
    expect(screen.getByText('рестарт через пять минут')).toBeInTheDocument();
    const row = screen.getByRole('listitem');
    expect(row.textContent ?? '').toMatch(/\d{2}:\d{2}:\d{2}/);

    fireEvent.click(screen.getByRole('button', { name: 'Меню чата' }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Показывать время' }));
    expect(row.textContent ?? '').not.toMatch(/\d{2}:\d{2}:\d{2}/);
  });
});
