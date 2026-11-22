import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/live-bus';
import {
  appendChatMessage,
  CHAT_LOG_CAP,
  channelMeta,
  chatHistoryPath,
  type FeedItem,
  feedItemId,
  formatChatTime,
  historyToFeed,
  historyToMessages,
  isInChannel,
  mergeHistoryWithLive,
  playerHref,
} from './chat-log';

const SERVER_A = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';
const SERVER_B = '019dbac8-ceb0-77ab-859b-bfa9a282ffff';

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'm1',
    server_id: SERVER_A,
    ts: '2026-04-23T11:30:20.485Z',
    channel: 'ChatAll',
    player_id: null,
    player_name: 'Alpha',
    steam_id64: '76561198012345678',
    eos_id: null,
    message: 'hello',
    source: 'log',
    ...overrides,
  };
}

describe('appendChatMessage', () => {
  it('appends a message for the matching server', () => {
    const next = appendChatMessage([], message({ id: 'a' }), { serverId: SERVER_A });
    expect(next.map((m) => m.id)).toEqual(['a']);
  });

  it('ignores messages for a different server', () => {
    const next = appendChatMessage([], message({ id: 'a', server_id: SERVER_B }), {
      serverId: SERVER_A,
    });
    expect(next).toEqual([]);
  });

  it('deduplicates by message id so replayed tail is not doubled on reconnect', () => {
    const first = appendChatMessage([], message({ id: 'dup' }), { serverId: SERVER_A });
    const second = appendChatMessage(first, message({ id: 'dup' }), { serverId: SERVER_A });
    expect(second).toBe(first);
    expect(second.map((m) => m.id)).toEqual(['dup']);
  });

  it('caps the list at the configured maximum, keeping the newest', () => {
    let list: ChatMessage[] = [];
    for (let i = 0; i < 5; i++) {
      list = appendChatMessage(list, message({ id: `m${i}` }), { serverId: SERVER_A, cap: 3 });
    }
    expect(list.map((m) => m.id)).toEqual(['m2', 'm3', 'm4']);
  });

  it('defaults the cap to CHAT_LOG_CAP', () => {
    let list: ChatMessage[] = [];
    for (let i = 0; i < CHAT_LOG_CAP + 10; i++) {
      list = appendChatMessage(list, message({ id: `m${i}` }), { serverId: SERVER_A });
    }
    expect(list).toHaveLength(CHAT_LOG_CAP);
    expect(list[list.length - 1]!.id).toBe(`m${CHAT_LOG_CAP + 9}`);
  });
});

describe('channelMeta', () => {
  it('maps every known channel to a Russian label and badge', () => {
    expect(channelMeta('ChatAll').label).toBe('Общий');
    expect(channelMeta('ChatTeam').label).toBe('Команда');
    expect(channelMeta('ChatSquad').label).toBe('Отряд');
    expect(channelMeta('ChatAdmin').label).toBe('Админ');
    expect(channelMeta('ChatAdmin').tone).toBe('crit');
  });
});

describe('playerHref', () => {
  it('links to the player detail page when a uuid is resolved', () => {
    expect(playerHref(message({ player_id: 'uuid-1' }))).toBe('/all-players/uuid-1');
  });

  it('falls back to a steam-scoped players search when only steam id is known', () => {
    expect(playerHref(message({ player_id: null, steam_id64: '76561198012345678' }))).toBe(
      '/all-players?q=76561198012345678',
    );
  });

  it('still links by uuid when the API withheld the Steam and EOS ids', () => {
    expect(playerHref(message({ player_id: 'uuid-1', steam_id64: null, eos_id: null }))).toBe(
      '/all-players/uuid-1',
    );
  });

  it('returns null when the player cannot be linked', () => {
    expect(playerHref(message({ player_id: null, steam_id64: null }))).toBeNull();
  });
});

describe('formatChatTime', () => {
  it('renders a stable placeholder for an invalid timestamp', () => {
    expect(formatChatTime('not-a-date')).toBe('--:--:--');
  });

  it('renders a HH:MM:SS clock for a valid timestamp', () => {
    expect(formatChatTime('2026-04-23T11:30:20.485Z')).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });
});

describe('chatHistoryPath', () => {
  it('asks for one scope when a channel is chosen', () => {
    const query = new URL(chatHistoryPath(SERVER_A, 'squad'), 'http://x').searchParams;
    expect(query.get('serverId')).toBe(SERVER_A);
    expect(query.getAll('scope')).toEqual(['squad']);
    expect(query.get('limit')).toBe('100');
  });

  it('asks for the four live scopes and broadcast when no channel is chosen', () => {
    const query = new URL(chatHistoryPath(SERVER_A, null), 'http://x').searchParams;
    expect(query.getAll('scope')).toEqual(['all', 'team', 'squad', 'admin', 'broadcast']);
  });
});

describe('isInChannel', () => {
  it('matches a live line by its channel, and everything when no channel is chosen', () => {
    expect(isInChannel(message({ channel: 'ChatTeam' }), 'team')).toBe(true);
    expect(isInChannel(message({ channel: 'ChatAll' }), 'team')).toBe(false);
    expect(isInChannel(message({ channel: 'ChatAdmin' }), null)).toBe(true);
  });
});

describe('historyToMessages', () => {
  const item = (id: number, scope: string, sentAt: string, source = 'log') => ({
    id,
    serverId: SERVER_A,
    scope,
    message: `m${id}`,
    source,
    isFlagged: false,
    teamId: null,
    squadId: null,
    sentAt,
    player: { id: `p${id}`, nickname: `N${id}` },
  });

  it('returns the lines oldest first with the channel of their scope', () => {
    const lines = historyToMessages([
      item(2, 'team', '2026-07-01T10:02:00.000Z'),
      item(1, 'admin', '2026-07-01T10:01:00.000Z'),
    ]);
    expect(lines.map((line) => [line.message, line.channel, line.player_name])).toEqual([
      ['m1', 'ChatAdmin', 'N1'],
      ['m2', 'ChatTeam', 'N2'],
    ]);
    expect(lines[0]).toMatchObject({ player_id: 'p1', ts: '2026-07-01T10:01:00.000Z' });
  });

  it('skips scopes the live view cannot show and keeps ids distinct from live ids', () => {
    const lines = historyToMessages([
      item(3, 'broadcast', '2026-07-01T10:03:00.000Z'),
      item(4, 'direct', '2026-07-01T10:04:00.000Z'),
      item(5, 'all', '2026-07-01T10:05:00.000Z', 'panel'),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: 'db:5', source: 'panel' });
  });
});

describe('historyToFeed', () => {
  const item = (id: number, scope: string, sentAt: string) => ({
    id,
    serverId: SERVER_A,
    scope,
    message: `m${id}`,
    source: 'panel',
    isFlagged: false,
    teamId: null,
    squadId: null,
    sentAt,
    player: { id: `p${id}`, nickname: `N${id}` },
  });

  it('turns a broadcast into an announcement and skips a direct message', () => {
    const feed = historyToFeed([
      item(5, 'all', '2026-07-01T10:05:00.000Z'),
      item(4, 'direct', '2026-07-01T10:04:00.000Z'),
      item(3, 'broadcast', '2026-07-01T10:03:00.000Z'),
    ]);
    expect(feed.map((row) => row.kind)).toEqual(['broadcast', 'chat']);
    expect(feed[0]).toMatchObject({
      kind: 'broadcast',
      id: 'db:3',
      author: 'N3',
      message: 'm3',
    });
  });
});

describe('mergeHistoryWithLive', () => {
  const at = (ts: string, id: string): FeedItem => ({ kind: 'chat', message: message({ id, ts }) });

  it('appends only live lines newer than the history', () => {
    const history = [at('2026-07-01T10:01:00.000Z', 'h1'), at('2026-07-01T10:02:00.000Z', 'h2')];
    const live = [at('2026-07-01T10:02:00.000Z', 'l1'), at('2026-07-01T10:03:00.000Z', 'l2')];
    expect(mergeHistoryWithLive(history, live).map(feedItemId)).toEqual(['h1', 'h2', 'l2']);
  });

  it('keeps every live line when the history is empty', () => {
    const live = [at('2026-07-01T10:03:00.000Z', 'l1')];
    expect(mergeHistoryWithLive([], live)).toBe(live);
  });

  it('keeps a local announcement newer than the archive and drops one the archive already covers', () => {
    const history = [at('2026-07-01T10:02:00.000Z', 'h2')];
    const live: FeedItem[] = [
      {
        kind: 'broadcast',
        id: 'local:old',
        ts: '2026-07-01T10:02:00.000Z',
        author: 'Админ',
        message: 'старое',
      },
      {
        kind: 'broadcast',
        id: 'local:new',
        ts: '2026-07-01T10:03:00.000Z',
        author: 'Админ',
        message: 'рестарт',
      },
    ];
    expect(mergeHistoryWithLive(history, live).map(feedItemId)).toEqual(['h2', 'local:new']);
  });
});
