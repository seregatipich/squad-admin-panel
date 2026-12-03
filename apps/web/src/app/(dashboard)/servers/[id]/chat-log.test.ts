import type { WsEventRecord } from '@squad/api-client';
import { describe, expect, it } from 'vitest';
import type { ChatDto } from '@/lib/data/dto';
import type { ChatMessage } from '@/lib/live-bus';
import {
  appendChatMessage,
  CHAT_LOG_CAP,
  channelMeta,
  chatMessageFromWsEvent,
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

describe('isInChannel', () => {
  it('matches a live line by its channel, and everything when no channel is chosen', () => {
    expect(isInChannel(message({ channel: 'ChatTeam' }), 'team')).toBe(true);
    expect(isInChannel(message({ channel: 'ChatAll' }), 'team')).toBe(false);
    expect(isInChannel(message({ channel: 'ChatAdmin' }), null)).toBe(true);
  });
});

describe('historyToMessages', () => {
  const dto = (eventId: number, channel: string, at: string, playerId: number | null): ChatDto => ({
    at,
    server_id: SERVER_A,
    event_id: eventId,
    player_id: playerId,
    channel,
    team_id: null,
    squad_id: null,
    message: `m${eventId}`,
    is_flagged: false,
    flag_rule_ids: [],
  });
  const names = new Map<number, string | null>([[1, 'Krovlin']]);

  it('returns GET /chat rows oldest first with their live channel and the resolved name', () => {
    const lines = historyToMessages(
      [
        dto(2, 'team', '2026-07-01T10:02:00.000Z', 2),
        dto(1, 'admin', '2026-07-01T10:01:00.000Z', 1),
      ],
      names,
    );
    expect(lines.map((line) => [line.message, line.channel, line.player_name])).toEqual([
      ['m1', 'ChatAdmin', 'Krovlin'],
      ['m2', 'ChatTeam', 'Игрок #2'],
    ]);
    expect(lines[0]).toMatchObject({ id: 'db:1', player_id: '1', ts: '2026-07-01T10:01:00.000Z' });
  });

  it('narrows to the chosen channel and skips channels the view cannot show', () => {
    const rows = [
      dto(5, 'all', '2026-07-01T10:05:00.000Z', null),
      dto(4, 'direct', '2026-07-01T10:04:00.000Z', 1),
      dto(3, 'squad', '2026-07-01T10:03:00.000Z', 1),
    ];
    expect(historyToMessages(rows, names).map((line) => line.id)).toEqual(['db:3', 'db:5']);
    expect(historyToMessages(rows, names, 'squad').map((line) => line.id)).toEqual(['db:3']);
    expect(historyToFeed(rows, names, 'all').at(0)).toMatchObject({
      kind: 'chat',
      message: { player_id: null, player_name: 'Неизвестный игрок' },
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

describe('chatMessageFromWsEvent', () => {
  const event = (overrides: Partial<WsEventRecord> = {}): WsEventRecord => ({
    server_id: SERVER_A,
    id: 44,
    event_at: '2026-07-01T10:08:00.000Z',
    event_type: 'CHAT_MESSAGE',
    match_id: null,
    payload: {
      data: { channel: 'team', name: 'Alpha', message: 'hello' },
      ctx: { steam_id: '76561198012345678', eos_id: 'eos-1' },
    },
    ...overrides,
  });

  it('maps a CHAT_MESSAGE frame to a feed line with the archive id and the event nick', () => {
    expect(chatMessageFromWsEvent(event())).toEqual({
      id: 'db:44',
      server_id: SERVER_A,
      ts: '2026-07-01T10:08:00.000Z',
      channel: 'ChatTeam',
      player_id: null,
      player_name: 'Alpha',
      steam_id64: '76561198012345678',
      eos_id: 'eos-1',
      message: 'hello',
      source: 'log',
    });
  });

  it('maps every chat channel and skips an unknown or empty payload', () => {
    expect(
      chatMessageFromWsEvent(
        event({ payload: { data: { channel: 'all', name: 'A', message: 'm' }, ctx: {} } }),
      )?.channel,
    ).toBe('ChatAll');
    expect(
      chatMessageFromWsEvent(
        event({ payload: { data: { channel: 'squad', name: 'A', message: 'm' }, ctx: {} } }),
      )?.channel,
    ).toBe('ChatSquad');
    expect(
      chatMessageFromWsEvent(
        event({ payload: { data: { channel: 'admin', name: 'A', message: 'm' }, ctx: {} } }),
      )?.channel,
    ).toBe('ChatAdmin');
    expect(chatMessageFromWsEvent(event({ event_type: 'PLAYER_DIED' }))).toBeNull();
    expect(
      chatMessageFromWsEvent(
        event({ payload: { data: { channel: 'direct', name: 'A', message: 'm' }, ctx: {} } }),
      ),
    ).toBeNull();
    expect(
      chatMessageFromWsEvent(event({ payload: { data: { channel: 'all' }, ctx: {} } })),
    ).toBeNull();
  });

  it('uses a local fallback when the event nick is blank', () => {
    const line = chatMessageFromWsEvent(
      event({ payload: { data: { channel: 'all', name: '  ', message: 'hi' }, ctx: {} } }),
    );
    expect(line?.player_name).toBe('Неизвестный игрок');
  });
});
