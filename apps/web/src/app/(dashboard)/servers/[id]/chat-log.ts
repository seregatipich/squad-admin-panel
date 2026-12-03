import type { WsEventRecord } from '@squad/api-client';
import type { BadgeTone } from '@/components/ui';
import type { ChatDto } from '@/lib/data/dto';
import type { PlayerId } from '@/lib/ids';
import type { ChatChannel, ChatMessage } from '@/lib/live-bus';
import { channelToScope } from '../../chat/helpers';

export const CHAT_LOG_CAP = 200;

export function appendChatMessage(
  current: ChatMessage[],
  incoming: ChatMessage,
  options: { serverId: string; cap?: number },
): ChatMessage[] {
  if (incoming.server_id !== options.serverId) return current;
  if (current.some((message) => message.id === incoming.id)) return current;
  const cap = options.cap ?? CHAT_LOG_CAP;
  const next = [...current, incoming];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

interface ChannelMeta {
  label: string;
  /** Тон метки: канал — это категория, а не состояние системы (§5). */
  tone: BadgeTone;
}

const CHANNEL_META: Record<ChatChannel, ChannelMeta> = {
  ChatAll: { label: 'Общий', tone: 'accent' },
  ChatTeam: { label: 'Команда', tone: 'good' },
  ChatSquad: { label: 'Отряд', tone: 'warn' },
  ChatAdmin: { label: 'Админ', tone: 'crit' },
};

export function channelMeta(channel: ChatChannel): ChannelMeta {
  return CHANNEL_META[channel] ?? { label: channel, tone: 'neutral' };
}

export function playerHref(message: ChatMessage): string | null {
  if (message.player_id) return `/all-players/${message.player_id}`;
  if (message.steam_id64) return `/all-players?q=${message.steam_id64}`;
  return null;
}

export function formatChatTime(ts: string): string {
  const parsed = new Date(ts);
  if (Number.isNaN(parsed.getTime())) return '--:--:--';
  return parsed.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * The archive scopes the live bus can carry (channels of `GET /ws` channel `chat`). Announcements
 * (`broadcast`) are loaded only for the unfiltered feed; `direct` is never requested.
 */
export const CHAT_FILTER_SCOPES = ['all', 'team', 'squad', 'admin'] as const;
export type ChatFilterScope = (typeof CHAT_FILTER_SCOPES)[number];

const SCOPE_CHANNEL: Record<ChatFilterScope, ChatChannel> = {
  all: 'ChatAll',
  team: 'ChatTeam',
  squad: 'ChatSquad',
  admin: 'ChatAdmin',
};

export const CHAT_HISTORY_LIMIT = 100;

/** A player line or a panel announcement, oldest first in the feed. */
export type FeedItem =
  | { kind: 'chat'; message: ChatMessage }
  | { kind: 'broadcast'; id: string; ts: string; author: string; message: string };

export function feedItemId(item: FeedItem): string {
  return item.kind === 'chat' ? item.message.id : item.id;
}

export function feedItemTs(item: FeedItem): string {
  return item.kind === 'chat' ? item.message.ts : item.ts;
}

/** Live buffer append: drop another server, a repeated id, and rows past the cap. */
export function appendFeedItem(
  current: FeedItem[],
  incoming: FeedItem,
  options: { serverId: string; cap?: number },
): FeedItem[] {
  if (incoming.kind === 'chat' && incoming.message.server_id !== options.serverId) return current;
  if (current.some((item) => feedItemId(item) === feedItemId(incoming))) return current;
  const cap = options.cap ?? CHAT_LOG_CAP;
  const next = [...current, incoming];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

function isFilterScope(scope: string): scope is ChatFilterScope {
  return (CHAT_FILTER_SCOPES as readonly string[]).includes(scope);
}

/** Whether a live line belongs to the chosen channel (`null` — all channels). */
export function isInChannel(message: ChatMessage, scope: ChatFilterScope | null): boolean {
  return scope === null || channelToScope(message.channel) === scope;
}

/** Sender names for archive rows: `GET /chat` carries only `player_id`. */
export type ChatAuthorNames = ReadonlyMap<PlayerId, string | null>;

function historyChatMessage(
  item: ChatDto,
  channel: ChatChannel,
  names: ChatAuthorNames,
): ChatMessage {
  const name = item.player_id === null ? null : (names.get(item.player_id) ?? null);
  return {
    id: `db:${item.event_id}`,
    server_id: item.server_id,
    ts: item.at,
    channel,
    player_id: item.player_id === null ? null : String(item.player_id),
    player_name:
      name ?? (item.player_id === null ? 'Неизвестный игрок' : `Игрок #${item.player_id}`),
    steam_id64: null,
    eos_id: null,
    message: item.message,
    source: 'log',
  };
}

/**
 * `GET /chat` rows (newest first) as feed rows, oldest first. The backend has no channel
 * filter, so the chosen channel narrows the page here; panel announcements are not archived
 * by garnison-backend and appear only as local rows.
 */
export function historyToFeed(
  items: readonly ChatDto[],
  names: ChatAuthorNames,
  scope: ChatFilterScope | null = null,
): FeedItem[] {
  const feed: FeedItem[] = [];
  for (const item of items) {
    if (!isFilterScope(item.channel)) continue;
    if (scope !== null && item.channel !== scope) continue;
    feed.push({
      kind: 'chat',
      message: historyChatMessage(item, SCOPE_CHANNEL[item.channel], names),
    });
  }
  return feed.reverse();
}

/** Chat lines of {@link historyToFeed}. */
export function historyToMessages(
  items: readonly ChatDto[],
  names: ChatAuthorNames,
  scope: ChatFilterScope | null = null,
): ChatMessage[] {
  return historyToFeed(items, names, scope).flatMap((item) =>
    item.kind === 'chat' ? [item.message] : [],
  );
}

/**
 * History followed by the live rows that arrived after it. A live row not newer than the last
 * history row is that row seen twice (the archive was read after the line was stored), so it is
 * dropped.
 */
export function mergeHistoryWithLive(history: FeedItem[], live: FeedItem[]): FeedItem[] {
  const newest = history.at(-1);
  if (!newest) return live;
  const cutoff = Date.parse(feedItemTs(newest));
  return [...history, ...live.filter((item) => Date.parse(feedItemTs(item)) > cutoff)];
}

/** `CHAT_MESSAGE` payload `channel` (`events.rs:750`, snake_case) to the feed's live channel. */
function channelFromWs(value: unknown): ChatChannel | null {
  if (value === 'all') return 'ChatAll';
  if (value === 'team') return 'ChatTeam';
  if (value === 'squad') return 'ChatSquad';
  if (value === 'admin') return 'ChatAdmin';
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * A `GET /ws` `event` frame of type `CHAT_MESSAGE` as a feed line. The archive
 * stores the same row as `db:${event.id}`, so a later `GET /chat` does not
 * double it. `EventCtx` has no `players.id`; the in-game nick is `data.name`.
 */
export function chatMessageFromWsEvent(event: WsEventRecord): ChatMessage | null {
  if (event.event_type !== 'CHAT_MESSAGE') return null;
  if (!isRecord(event.payload)) return null;
  const data = event.payload.data;
  if (!isRecord(data)) return null;
  const channel = channelFromWs(data.channel);
  if (channel === null) return null;
  if (typeof data.message !== 'string' || typeof data.name !== 'string') return null;
  const ctx = isRecord(event.payload.ctx) ? event.payload.ctx : null;
  const steamId = ctx && typeof ctx.steam_id === 'string' ? ctx.steam_id : null;
  const eosId = ctx && typeof ctx.eos_id === 'string' ? ctx.eos_id : null;
  const playerName = data.name.trim() === '' ? 'Неизвестный игрок' : data.name;
  return {
    id: `db:${event.id}`,
    server_id: event.server_id,
    ts: event.event_at,
    channel,
    player_id: null,
    player_name: playerName,
    steam_id64: steamId,
    eos_id: eosId,
    message: data.message,
    source: 'log',
  };
}
