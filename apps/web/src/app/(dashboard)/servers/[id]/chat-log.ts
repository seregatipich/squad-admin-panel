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
  ChatAll: { label: 'Все', tone: 'accent' },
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
 * The archive scopes the live bus can carry (`chat.message` channels). `broadcast` and `direct`
 * rows are not chat lines a player typed, so the panel neither requests nor offers them.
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

function isFilterScope(scope: string): scope is ChatFilterScope {
  return (CHAT_FILTER_SCOPES as readonly string[]).includes(scope);
}

/**
 * `GET /api/v1/chat/messages` for the panel: the server filters by `scope`, the page is never
 * narrowed client-side. `null` asks for every scope the panel can show.
 */
export function chatHistoryPath(serverId: string, scope: ChatFilterScope | null): string {
  const params = new URLSearchParams({ serverId });
  for (const requested of scope ? [scope] : CHAT_FILTER_SCOPES) params.append('scope', requested);
  params.set('limit', String(CHAT_HISTORY_LIMIT));
  return `/api/v1/chat/messages?${params}`;
}

/** Whether a live line belongs to the chosen channel (`null` — all channels). */
export function isInChannel(message: ChatMessage, scope: ChatFilterScope | null): boolean {
  return scope === null || channelToScope(message.channel) === scope;
}

/**
 * Archive rows (newest first, as the API returns them) as chat lines, oldest first. Rows with a
 * scope the live view cannot show are skipped.
 */
export function historyToMessages(items: ChatApiItem[]): ChatMessage[] {
  return items
    .filter((item) => isFilterScope(item.scope))
    .map(
      (item): ChatMessage => ({
        id: `db:${item.id}`,
        server_id: item.serverId,
        ts: item.sentAt,
        channel: SCOPE_CHANNEL[item.scope as ChatFilterScope],
        player_id: item.player.id,
        player_name: item.player.nickname,
        steam_id64: null,
        eos_id: null,
        message: item.message,
        source: item.source === 'rcon' || item.source === 'panel' ? item.source : 'log',
      }),
    )
    .reverse();
}

/**
 * History followed by the live lines that arrived after it. A live line not newer than the last
 * history row is that row seen twice (the archive was read after the line was stored), so it is
 * dropped.
 */
export function mergeHistoryWithLive(history: ChatMessage[], live: ChatMessage[]): ChatMessage[] {
  const newest = history.at(-1);
  if (!newest) return live;
  const cutoff = Date.parse(newest.ts);
  return [...history, ...live.filter((message) => Date.parse(message.ts) > cutoff)];
}
