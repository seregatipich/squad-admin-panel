import type { ChatMessage } from '@/lib/live-bus';
import { playerHref } from '../chat-log';

/** What the operator can do with one player line. The same list feeds the menu and the phone sheet. */
export type ChatActionKind = 'open' | 'message' | 'copy' | 'ban';

export const CHAT_ACTION_LABEL: Record<ChatActionKind, string> = {
  open: 'Открыть игрока',
  message: 'Написать игроку',
  copy: 'Скопировать текст',
  ban: 'Забанить ник',
};

export function chatActionKinds(
  message: ChatMessage,
  options: { canBan: boolean; canChat: boolean },
): ChatActionKind[] {
  const kinds: ChatActionKind[] = [];
  if (playerHref(message)) kinds.push('open');
  if (options.canChat && message.player_id) kinds.push('message');
  kinds.push('copy');
  if (options.canBan) kinds.push('ban');
  return kinds;
}
