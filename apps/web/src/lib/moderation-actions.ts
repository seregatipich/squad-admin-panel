/**
 * Russian labels and display rules for `ActionView` rows of
 * `GET /players/{id}/moderation-actions` (`moderation/types.rs:82`), shared by the
 * profile «Активность» and the server player card «История».
 */
import type { ActionView } from '@/lib/data/moderation';

/**
 * `moderation_actions.kind`: the bridge commands (`commands.rs` `kind_of`) plus `ban`/`unban`
 * from the bans service. Anything else falls through to the raw value rather than being
 * hidden behind a placeholder.
 */
const ACTION_LABELS: Record<string, string> = {
  warn: 'Предупреждение',
  kick: 'Кик',
  ban: 'Бан',
  unban: 'Разбан',
  player_message: 'Сообщение игроку',
  broadcast: 'Объявление',
  squad_message: 'Сообщение скваду',
  team_change: 'Смена команды',
  remove_from_squad: 'Удаление из сквада',
  disband_squad: 'Роспуск сквада',
  change_map: 'Смена карты',
  set_next_map: 'Следующая карта',
  end_match: 'Конец матча',
  restart_match: 'Рестарт матча',
  reload_config: 'Перезагрузка конфига',
};

export function moderationActionLabel(kind: string): string {
  return ACTION_LABELS[kind] ?? kind;
}

/** Design-token tone of an action kind: bans red, kicks and warnings amber, unbans green. */
export type ActionTone = 'crit' | 'warn' | 'good' | 'neutral';

const ACTION_TONES: Record<string, ActionTone> = {
  ban: 'crit',
  kick: 'warn',
  warn: 'warn',
  unban: 'good',
};

export function moderationActionTone(kind: string): ActionTone {
  return ACTION_TONES[kind] ?? 'neutral';
}

/** `result` other than `ok`: the command did not reach the game. */
export function actionResultNote(result: string): string | null {
  if (result === 'failed') return 'не выполнено';
  if (result === 'timeout') return 'сервер не ответил';
  return null;
}

/** Who issued the action; the name of a player author is looked up separately. */
export type ActionAuthor =
  | { readonly kind: 'player'; readonly id: number }
  | { readonly kind: 'service' }
  | { readonly kind: 'system' };

export function actionAuthor(
  action: Pick<ActionView, 'created_by_player_id' | 'created_by_service_account_id'>,
): ActionAuthor {
  if (action.created_by_player_id !== null) {
    return { kind: 'player', id: action.created_by_player_id };
  }
  return action.created_by_service_account_id !== null ? { kind: 'service' } : { kind: 'system' };
}

/** Text of a non-player author, or the fallback `игрок #id` while the name is unknown. */
export function actionAuthorText(author: ActionAuthor, name?: string | null): string {
  if (author.kind === 'player') return name ?? `игрок #${author.id}`;
  return author.kind === 'service' ? 'Сервис' : 'Система';
}
