import { dateInputToIso } from '@/lib/format';

const CHAT_SCOPE_OPTIONS = [
  { value: 'all', label: 'Все' },
  { value: 'team', label: 'Команда' },
  { value: 'squad', label: 'Отряд' },
  { value: 'admin', label: 'Админ' },
  { value: 'broadcast', label: 'Броадкаст' },
  { value: 'direct', label: 'Личка' },
] as const;

type ChatScope = (typeof CHAT_SCOPE_OPTIONS)[number]['value'];

const SCOPE_LABELS = new Map(CHAT_SCOPE_OPTIONS.map((option) => [option.value, option.label]));

const PAGE_SIZE = 50;

export interface ChatFilters {
  serverId: string;
  scope: string;
  source: string;
  text: string;
  from: string;
  to: string;
}

export const EMPTY_CHAT_FILTERS: ChatFilters = {
  serverId: '',
  scope: '',
  source: '',
  text: '',
  from: '',
  to: '',
};

interface ChatMsg {
  /** The archive row's `chat_messages.id`. */
  id: number;
  serverId: string;
  scope: string;
  message: string;
  source: string;
  isFlagged: boolean;
  teamId: number | null;
  squadId: number | null;
  sentAt: string;
  player: { id: string; nickname: string };
}

export interface ChatPage {
  items: ChatMsg[];
  next_cursor: string | null;
}

/** Narrows a decoded chat-messages page; `null` on any shape mismatch. */
export function parseChatPage(json: unknown): ChatPage | null {
  if (!json || typeof json !== 'object') return null;
  const value = json as Record<string, unknown>;
  if (!Array.isArray(value.items)) return null;
  const cursor = value.next_cursor;
  if (cursor !== null && typeof cursor !== 'string') return null;
  return { items: value.items as ChatMsg[], next_cursor: cursor };
}

export function buildChatQuery(
  playerId: string,
  filters: ChatFilters,
  cursor?: string | null,
  limit: number = PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  params.set('playerId', playerId);
  if (filters.serverId) params.set('serverId', filters.serverId);
  if (filters.scope) params.set('scope', filters.scope);
  if (filters.source) params.set('source', filters.source);
  const text = filters.text.trim();
  if (text) params.set('text', text);
  const fromIso = dateInputToIso(filters.from, false);
  if (fromIso) params.set('from', fromIso);
  const toIso = dateInputToIso(filters.to, true);
  if (toIso) params.set('to', toIso);
  params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  return `?${params.toString()}`;
}

export function scopeLabel(scope: string): string {
  return SCOPE_LABELS.get(scope as ChatScope) ?? scope;
}
