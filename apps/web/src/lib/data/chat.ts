/** Chat domain: `GET /chat` and `GET /players/{id}/chat`. */
import type { PlayerId } from '@/lib/ids';
import type { ChatDto, Page } from './dto';
import { type CallOptions, getJson } from './transport';

/** Largest `limit` of the chat lists (`players/types.rs:139`). */
export const CHAT_MAX_LIMIT = 200;

/**
 * Query of `GET /chat` (`players/types.rs:124`). Without `from` the backend
 * reads the last 24 hours before `to` (`history/service.rs:32`); a window
 * may span at most 366 days. One server at most; no channel filter.
 */
export interface ChatListQuery {
  readonly serverId?: string;
  /** `players.id`, `SteamID64` or EOS ID — not a nickname (see `resolvePlayerRef`). */
  readonly playerRef?: string;
  /** Full-text search: every word must occur. */
  readonly q?: string;
  readonly flagged?: boolean;
  /** RFC 3339, inclusive. */
  readonly from?: string;
  /** RFC 3339, exclusive. */
  readonly to?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}

export function listChat(query: ChatListQuery = {}, options?: CallOptions): Promise<Page<ChatDto>> {
  return getJson<Page<ChatDto>>(
    '/chat',
    {
      server_id: query.serverId,
      player_id: query.playerRef,
      q: query.q?.trim(),
      flagged: query.flagged ? true : undefined,
      from: query.from,
      to: query.to,
      cursor: query.cursor,
      limit: query.limit,
    },
    options,
  );
}

/** Query of `GET /players/{id}/chat` (`players/types.rs:146`): period and page only. */
export interface PlayerChatQuery {
  readonly from?: string;
  readonly to?: string;
  readonly cursor?: string | null;
  readonly limit?: number;
}

export function listPlayerChat(
  player: PlayerId | string,
  query: PlayerChatQuery = {},
  options?: CallOptions,
): Promise<Page<ChatDto>> {
  return getJson<Page<ChatDto>>(
    `/players/${encodeURIComponent(String(player))}/chat`,
    { from: query.from, to: query.to, cursor: query.cursor, limit: query.limit },
    options,
  );
}
