import type { ChatListQuery } from '@/lib/data/chat';
import type { ChatChannel as ArchiveChannel, ChatDto } from '@/lib/data/dto';
import { CHAT_CHANNELS } from '@/lib/data/dto';
import { type PlayerId, playerHref as playerPageHref } from '@/lib/ids';
import type { ChatChannel } from '@/lib/live-bus';

/** Каналы архива — ровно те, что пишет бэкенд (`ChatDto.channel`). */
export const CHAT_SCOPES = CHAT_CHANNELS;
export type ChatScope = ArchiveChannel;

export const CHAT_PAGE_LIMIT = 100;

export type ScopeIconKey = 'globe' | 'users' | 'shield' | 'wrench' | 'megaphone' | 'mail' | 'chat';

export interface ScopeMeta {
  labelRu: string;
  /** Ключ значка из `ScopeIcon` — эмодзи в подписях не используем. */
  icon: ScopeIconKey;
}

export const SCOPE_META: Record<ChatScope, ScopeMeta> = {
  all: { labelRu: 'Общий', icon: 'globe' },
  team: { labelRu: 'Команда', icon: 'users' },
  squad: { labelRu: 'Отряд', icon: 'shield' },
  admin: { labelRu: 'Админ', icon: 'wrench' },
};

const FALLBACK_SCOPE_META: ScopeMeta = { labelRu: 'Прочее', icon: 'chat' };

function isChatScope(value: string): value is ChatScope {
  return (CHAT_SCOPES as readonly string[]).includes(value);
}

export function scopeMeta(scope: string): ScopeMeta {
  return isChatScope(scope) ? SCOPE_META[scope] : FALLBACK_SCOPE_META;
}

const CHANNEL_SCOPE: Record<ChatChannel, ChatScope> = {
  ChatAll: 'all',
  ChatTeam: 'team',
  ChatSquad: 'squad',
  ChatAdmin: 'admin',
};

/** Канал живого кадра (`ChatAll`…) → канал архива. */
export function channelToScope(channel: ChatChannel): ChatScope {
  return CHANNEL_SCOPE[channel] ?? 'all';
}

/**
 * Фильтры архива в URL. Бэкенд принимает один сервер (`server_id`) и не фильтрует по
 * каналу; `serverIds` — массив ради совместимости ссылок (`?server=`), читается первый.
 */
export interface ChatFilters {
  /** Ник, `players.id`, SteamID64 или EOS ID; ник сводится к id через `resolvePlayerRef`. */
  playerQuery: string;
  text: string;
  serverIds: string[];
  /** Дни `YYYY-MM-DD` (локальные), включительно. */
  from: string;
  to: string;
  flaggedOnly: boolean;
}

export const EMPTY_FILTERS: ChatFilters = {
  playerQuery: '',
  text: '',
  serverIds: [],
  from: '',
  to: '',
  flaggedOnly: false,
};

interface ParamsLike {
  get(key: string): string | null;
  getAll(key: string): string[];
}

function normalizeDate(raw: string | null): string {
  if (!raw) return '';
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
}

export function parseFilters(params: ParamsLike): ChatFilters {
  const server = params.getAll('server').find((id) => id.length > 0);
  return {
    playerQuery: params.get('player')?.trim() ?? '',
    text: params.get('text')?.trim() ?? '',
    serverIds: server ? [server] : [],
    from: normalizeDate(params.get('from')),
    to: normalizeDate(params.get('to')),
    flaggedOnly: params.get('flagged') === '1',
  };
}

export function buildQueryString(filters: ChatFilters): string {
  const params = new URLSearchParams();
  if (filters.playerQuery) params.set('player', filters.playerQuery);
  if (filters.text) params.set('text', filters.text);
  const server = filters.serverIds[0];
  if (server) params.set('server', server);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.flaggedOnly) params.set('flagged', '1');
  return params.toString();
}

function localDay(day: string, offsetDays = 0): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const parsed = new Date(`${day}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return undefined;
  parsed.setDate(parsed.getDate() + offsetDays);
  return parsed.toISOString();
}

/**
 * Запрос `GET /chat` из фильтров. `from` — начало дня, `to` — начало следующего дня
 * (у бэкенда `to` исключающий). Без `from` бэкенд берёт сутки до `to`.
 */
export function chatListQuery(
  filters: ChatFilters,
  playerRef: string | undefined,
  cursor: string | null = null,
  limit: number = CHAT_PAGE_LIMIT,
): ChatListQuery {
  return {
    serverId: filters.serverIds[0],
    playerRef,
    q: filters.text || undefined,
    flagged: filters.flaggedOnly || undefined,
    from: localDay(filters.from),
    to: localDay(filters.to, 1),
    cursor,
    limit,
  };
}

export function hasDateFilter(filters: ChatFilters): boolean {
  return Boolean(filters.from || filters.to);
}

export function hasActiveFilters(filters: ChatFilters): boolean {
  return (
    Boolean(filters.playerQuery) ||
    Boolean(filters.text) ||
    filters.serverIds.length > 0 ||
    hasDateFilter(filters) ||
    filters.flaggedOnly
  );
}

export interface ChatRow {
  key: string;
  playerId: PlayerId | null;
  scope: ChatScope;
  message: string;
  teamId: number | null;
  serverId: string;
  sentAt: string;
  isFlagged: boolean;
}

export function dtoToRow(dto: ChatDto): ChatRow {
  return {
    key: `db:${dto.server_id}:${dto.event_id}`,
    playerId: dto.player_id,
    scope: isChatScope(dto.channel) ? dto.channel : 'all',
    message: dto.message,
    teamId: dto.team_id,
    serverId: dto.server_id,
    sentAt: dto.at,
    isFlagged: dto.is_flagged,
  };
}

/**
 * Добавляет сверху строки свежей головы архива, которых в списке ещё нет (по `key`), так что
 * курсор пагинации остаётся верным. Возвращает `current`, если нового нет.
 */
export function mergeHeadRows(current: ChatRow[], head: ChatRow[]): ChatRow[] {
  const known = new Set(current.map((row) => row.key));
  const fresh = head.filter((row) => !known.has(row.key));
  return fresh.length > 0 ? [...fresh, ...current] : current;
}

export function playerHref(row: ChatRow): string | null {
  return row.playerId === null ? null : playerPageHref(row.playerId);
}

/** Подпись автора: ник из профиля, затем `#id`; без игрока — «Сервер». */
export function rowAuthor(row: ChatRow, names: ReadonlyMap<PlayerId, string | null>): string {
  if (row.playerId === null) return 'Сервер';
  return names.get(row.playerId) ?? `#${row.playerId}`;
}

export interface TeamFlagMeta {
  label: string;
}

export function teamFlagMeta(teamId: number | null): TeamFlagMeta | null {
  if (teamId === 1) return { label: 'К1' };
  if (teamId === 2) return { label: 'К2' };
  return null;
}
