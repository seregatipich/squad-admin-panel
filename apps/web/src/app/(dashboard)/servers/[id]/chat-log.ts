import type { BadgeTone } from '@/components/ui';
import type { ChatChannel, ChatMessage } from '@/lib/live-bus';
import { type ChatApiItem, channelToScope } from '../../chat/helpers';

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
 * The archive scopes the live bus can carry (`chat.message` channels). Announcements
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

/**
 * `GET /api/v1/chat/messages` for the panel: the server filters by `scope`, the page is never
 * narrowed client-side. `null` asks for the four live channels plus `broadcast` (announcements
 * have no live frame). A chosen channel does not request announcements.
 */
export function chatHistoryPath(serverId: string, scope: ChatFilterScope | null): string {
  const params = new URLSearchParams({ serverId });
  const requested = scope ? [scope] : [...CHAT_FILTER_SCOPES, 'broadcast'];
  for (const name of requested) params.append('scope', name);
  params.set('limit', String(CHAT_HISTORY_LIMIT));
  return `/api/v1/chat/messages?${params}`;
}

/** Whether a live line belongs to the chosen channel (`null` — all channels). */
export function isInChannel(message: ChatMessage, scope: ChatFilterScope | null): boolean {
  return scope === null || channelToScope(message.channel) === scope;
}

function historyChatMessage(item: ChatApiItem & { scope: ChatFilterScope }): ChatMessage {
  return {
    id: `db:${item.id}`,
    server_id: item.serverId,
    ts: item.sentAt,
    channel: SCOPE_CHANNEL[item.scope],
    player_id: item.player.id,
    player_name: item.player.nickname,
    steam_id64: null,
    eos_id: null,
    message: item.message,
    source: item.source === 'rcon' || item.source === 'panel' ? item.source : 'log',
  };
}

/**
 * Archive rows (newest first, as the API returns them) as feed rows, oldest first.
 * `direct` is not a line the panel shows. `broadcast` becomes an announcement row.
 */
export function historyToFeed(items: ChatApiItem[]): FeedItem[] {
  const feed: FeedItem[] = [];
  for (const item of items) {
    if (item.scope === 'broadcast') {
      feed.push({
        kind: 'broadcast',
        id: `db:${item.id}`,
        ts: item.sentAt,
        author: item.player.nickname,
        message: item.message,
      });
      continue;
    }
    if (!isFilterScope(item.scope)) continue;
    feed.push({ kind: 'chat', message: historyChatMessage({ ...item, scope: item.scope }) });
  }
  return feed.reverse();
}

/** Chat lines of {@link historyToFeed}, announcements omitted. */
export function historyToMessages(items: ChatApiItem[]): ChatMessage[] {
  return historyToFeed(items).flatMap((item) => (item.kind === 'chat' ? [item.message] : []));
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
