import type { ChatDto, Page } from '@/lib/data/dto';
import { isArrayOf, isFiniteNumber, isNullableString, isRecord } from '@/lib/json-guards';

/** How far back the profile reads the chat; the backend's own default is the last 24 h. */
export const CHAT_WINDOW_DAYS = 30;

const CHANNEL_LABELS = new Map([
  ['all', 'Все'],
  ['team', 'Команда'],
  ['squad', 'Отряд'],
  ['admin', 'Админ'],
]);

/**
 * `GET /players/{id}/chat?from&limit` (`RowsQuery`) → `Page<ChatDto>`, newest first. The
 * backend filters by period only: there is no channel or text filter.
 */
export function playerChatHistoryPath(playerId: string, fromIso: string, limit: number): string {
  const params = new URLSearchParams();
  params.set('from', fromIso);
  params.set('limit', String(limit));
  return `/api/v1/players/${encodeURIComponent(playerId)}/chat?${params.toString()}`;
}

function isChatDto(value: unknown): value is ChatDto {
  return (
    isRecord(value) &&
    typeof value.at === 'string' &&
    typeof value.server_id === 'string' &&
    isFiniteNumber(value.event_id) &&
    typeof value.channel === 'string' &&
    typeof value.message === 'string'
  );
}

/** Narrows a decoded chat page; `null` on any shape mismatch. */
export function parseChatPage(json: unknown): Page<ChatDto> | null {
  if (!isRecord(json) || !isArrayOf(json.items, isChatDto) || !isNullableString(json.next_cursor)) {
    return null;
  }
  return { items: json.items, next_cursor: json.next_cursor };
}

/** `all | team | squad | admin` in Russian, unknown channels as sent. */
export function channelLabel(channel: string): string {
  return CHANNEL_LABELS.get(channel) ?? channel;
}
