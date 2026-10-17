import { ApiError } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

const DAY_MS = 86_400_000;

/** Сутки активности из `GET /api/v1/players/:id/presence/daily` (день — UTC). */
export interface PresenceDay {
  day: string;
  online_seconds: number;
  boost_seconds: number;
}

/**
 * Дополняет серию активности нулевыми днями: ровно `dayCount` суток, заканчивая
 * сегодняшними. Ключи дней — UTC, как у API (`YYYY-MM-DD`): локальные
 * `setDate`/`toISOString` сдвигали бы день у восточных часовых поясов.
 *
 * @param series Строки, которые вернул API; отсутствующие дни считаются нулевыми.
 * @param dayCount Сколько суток показывает график.
 * @param now Момент «сегодня»; параметр нужен тестам.
 * @returns Серия от самого раннего дня к сегодняшнему.
 */
export function fillPresenceDays(
  series: readonly PresenceDay[],
  dayCount: number,
  now: Date = new Date(),
): PresenceDay[] {
  const byDay = new Map(series.map((entry) => [entry.day, entry]));
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days: PresenceDay[] = [];
  for (let offset = dayCount - 1; offset >= 0; offset--) {
    const key = new Date(todayUtc - offset * DAY_MS).toISOString().slice(0, 10);
    const row = byDay.get(key);
    days.push({
      day: key,
      online_seconds: row?.online_seconds ?? 0,
      boost_seconds: row?.boost_seconds ?? 0,
    });
  }
  return days;
}

/**
 * K/D для плашки. При нуле смертей API отдаёт `kd = kills`
 * (`packages/db/src/leaderboard/aggregate.ts`), и «12.00» выглядело бы как
 * настоящее отношение, поэтому без смертей показываем «—».
 *
 * @param kd Значение из досье; `null`, когда его нет.
 * @param deaths Смерти из того же досье.
 */
export function formatKd(kd: number | null, deaths: number): string {
  if (kd === null || deaths === 0) return '—';
  return kd.toFixed(2);
}

export interface ModerationActionRow {
  id: string;
  action_type: string;
  reason: string | null;
  server: { id: string; name: string } | null;
}

export interface ActiveBan {
  id: string;
  action_type: string;
  reason: string | null;
  server_name: string | null;
}

/**
 * Выбирает бан для разбана из ответа `?active_bans=true`: бан сервера, с
 * ростера которого открыта карточка, иначе самый свежий из остальных.
 *
 * @param actions Действующие баны игрока, новые первыми.
 * @param serverId Сервер открытой страницы.
 * @returns Бан или `null`, когда действующих банов нет.
 */
export function pickActiveBan(
  actions: readonly ModerationActionRow[] | undefined,
  serverId: string,
): ActiveBan | null {
  const bans = actions ?? [];
  const ban = bans.find((action) => action.server?.id === serverId) ?? bans[0];
  if (!ban) return null;
  return {
    id: ban.id,
    action_type: ban.action_type,
    reason: ban.reason,
    server_name: ban.server?.name ?? null,
  };
}

/** Код ответа API (`{ error }`) либо `null`, когда ошибка не от API. */
function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const code = error.codeOrStatus();
  return typeof code === 'string' ? code : null;
}

const UNBAN_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав для разбана.',
  moderation_action_not_found: 'Запись о бане не найдена.',
  not_a_ban_action: 'Эта запись не является баном.',
  already_reverted: 'Бан уже снят.',
  server_missing: 'Сервер этого бана удалён — снять бан через панель нельзя.',
  player_not_found: 'Игрок не найден.',
  bans_cfg_conflict: 'Файл банов изменяется параллельно. Повторите разбан.',
  bans_cfg_unavailable: 'Не удалось прочитать файл банов на сервере. Повторите позже.',
  ban_line_not_found:
    'В файле банов сервера нет строки этого игрока: бан мог быть снят вручную, лежать в удалённом списке или в другом инструменте. Проверьте Bans.cfg и списки банов; запись в журнале панели не изменена.',
  external_server_unban_unsupported:
    'Это внешний сервер: панель не имеет доступа к его файлу банов и не может снять бан. Удалите строку игрока из Bans.cfg на самом сервере.',
};

/**
 * Русский текст ошибки разбана: сырое `API /path 403: {...}` оператору не
 * показываем.
 *
 * @param error Значение из `catch` вокруг `POST /api/v1/moderation-actions/:id/revert`.
 */
export function describeUnbanError(error: unknown): string {
  const code = apiErrorCode(error);
  return (code && UNBAN_ERROR_TEXT[code]) || describeLoadError(error);
}

const MARK_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав для изменения меток.',
  player_not_found: 'Игрок не найден.',
  mark_type_not_found: 'Такого типа метки больше нет.',
  mark_not_found: 'Метка не найдена.',
  mark_already_active: 'Такая метка уже стоит — список обновлён.',
  mark_already_cleared: 'Метка уже снята — список обновлён.',
};

/**
 * Русский текст ошибки постановки или снятия метки.
 *
 * @param error Значение из `catch` вокруг `POST`/`DELETE` меток игрока.
 */
export function describeMarkError(error: unknown): string {
  const code = apiErrorCode(error);
  return (code && MARK_ERROR_TEXT[code]) || describeLoadError(error);
}

/**
 * Ошибка метки, после которой список на экране устарел: её причина — рассинхрон
 * с сервером, поэтому метки нужно перечитать.
 */
export function isStaleMarkError(error: unknown): boolean {
  const code = apiErrorCode(error);
  return code === 'mark_already_active' || code === 'mark_already_cleared';
}
