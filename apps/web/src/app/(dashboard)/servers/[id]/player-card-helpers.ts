import { ApiError, apiFetch } from '@/lib/api';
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

/** Что карточка читает об игроке: плоский `PlayerProfile` плюс Steam и онлайн из `Dossier`. */
export interface ProfilePlayer {
  steam_id64: string | null;
  eos_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
  /** Онлайн за всё время (`Dossier.presence.play_minutes`); `null`, пока досье не пришло. */
  total_time_played_seconds: number | null;
  avatar_url: string | null;
  /** `null` — Steam-профиль ещё не запрашивался бэкендом. */
  vac_banned: boolean | null;
  vac_ban_count: number | null;
  game_ban_count: number | null;
  /** Минуты в Squad по данным Steam. */
  steam_playtime_minutes: number | null;
}

/** `GET /players/{id}` — поля, которые читает карточка. */
export interface PlayerProfileBody {
  steam_id: string | null;
  eos_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

/** `GET /players/{id}/dossier` — секции, которые читает карточка. */
export interface DossierBody {
  steam: {
    avatar_url: string;
    vac_bans: number;
    game_bans: number;
    squad_minutes: number | null;
  } | null;
  combat?: { matches: number; kills: number; deaths: number; kd: number; teamkills: number };
  presence?: { play_minutes: number };
}

/** Сводка для плашки боя. */
export type CombatTotals = NonNullable<DossierBody['combat']>;

/**
 * Склеивает `PlayerProfile` и досье. Профиль приходит быстрее и сам по себе даёт ID и даты,
 * поэтому без досье карточка показывает их, а Steam и часы остаются пустыми.
 */
export function toProfilePlayer(
  profile: PlayerProfileBody | undefined,
  dossier: DossierBody | undefined,
): ProfilePlayer | null {
  if (!profile) return null;
  const steam = dossier?.steam ?? null;
  return {
    steam_id64: profile.steam_id,
    eos_id: profile.eos_id,
    first_seen_at: profile.first_seen_at,
    last_seen_at: profile.last_seen_at,
    total_time_played_seconds: dossier?.presence ? dossier.presence.play_minutes * 60 : null,
    avatar_url: steam?.avatar_url ?? null,
    vac_banned: steam ? steam.vac_bans > 0 : null,
    vac_ban_count: steam?.vac_bans ?? null,
    game_ban_count: steam?.game_bans ?? null,
    steam_playtime_minutes: steam?.squad_minutes ?? null,
  };
}

/** «2077ч 50м» — компактная запись часов для плашек статистики. */
export function formatPlayedHours(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return m > 0 ? `${h}ч ${m}м` : `${h}ч`;
}

/**
 * Диапазоны графика активности; «год» — 365 дней. Набор совпадает с тем,
 * что принимает `GET /api/v1/players/:id/presence/daily` (`30 | 90 | 365`):
 * любое другое значение API отвергает с 400.
 */
export const PRESENCE_RANGES = [
  { value: '30', label: '30д' },
  { value: '90', label: '90д' },
  { value: '365', label: 'Год' },
] as const;
export type PresenceRange = (typeof PRESENCE_RANGES)[number]['value'];

export function markToneClass(severity: number): string {
  if (severity >= 3) return 'border-l-crit text-crit-ink';
  if (severity === 2) return 'border-l-warn text-warn-ink';
  return 'border-l-accent text-ink';
}

export interface ModerationActionRow {
  id: string;
  action_type: string;
  reason: string | null;
  server: { id: string; name: string } | null;
  /** Бан ещё действует (не отменён и не истёк); `null` у не-банов, нет ключа у старого API. */
  in_force?: boolean | null;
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
 * @param actions Баны игрока из `?active_bans=true`, новые первыми; истёкшие (`in_force: false`)
 *   пропускаются.
 * @param serverId Сервер открытой страницы.
 * @returns Бан или `null`, когда действующих банов нет.
 */
export function pickActiveBan(
  actions: readonly ModerationActionRow[] | undefined,
  serverId: string,
): ActiveBan | null {
  // Истёкший временный бан остаётся без `reverted_at`; новый API помечает его `in_force: false`.
  const bans = (actions ?? []).filter((action) => action.in_force !== false);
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
    'В файле банов сервера нет строки этого игрока: бан мог быть снят вручную, лежать в удалённом списке или в другом инструменте. Проверьте Bans.cfg и списки банов; запись в журнале панели не изменена. Если бан действительно снят или хранится вне Bans.cfg, подтвердите это ниже.',
  external_server_unban_unsupported:
    'Это внешний сервер: панель не имеет доступа к его файлу банов и не может снять бан. Удалите строку игрока из Bans.cfg на самом сервере, затем подтвердите это ниже.',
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

/**
 * Отказ, который оператор может снять явным подтверждением: у панели нет
 * строки бана, которую она могла бы удалить (`ban_line_not_found` на сервере
 * панели, `external_server_unban_unsupported` на внешнем). После подтверждения
 * запрос уходит с `acknowledge_ledger_only: true`, и бан отмечается снятым
 * только в журнале.
 *
 * @param error Значение из `catch` вокруг `POST /api/v1/moderation-actions/:id/revert`.
 */
export function isLedgerOnlyUnbanRefusal(error: unknown): boolean {
  const code = apiErrorCode(error);
  return code === 'ban_line_not_found' || code === 'external_server_unban_unsupported';
}

/** Подпись флажка подтверждения; нажимая «Разбанить» с ним, оператор отвечает за запись в аудите. */
export const UNBAN_ACKNOWLEDGE_LABEL =
  'Подтверждаю: строка бана уже удалена вручную или бан хранится вне Bans.cfg. Отметить бан снятым только в журнале панели, без правки файла (действие попадёт в аудит).';

/** Подсказка, пока подтверждение не отмечено, а оператор жмёт «Разбанить». */
export const UNBAN_ACKNOWLEDGE_REQUIRED_TEXT =
  'Отметьте подтверждение: без него панель не может снять этот бан.';

/** Заголовок и пояснение плашки «бан снят в панели, игра применит это при старте матча». */
export const UNBAN_NOT_IN_GAME_NOTICE = {
  title: 'Бан снят в панели, игра применит это при старте матча',
  description:
    'Строка удалена из Bans.cfg, но игра читает файл только при запуске сервера и при старте каждого матча (проверено на Training): перезагрузка конфига бан не снимает. Бан действует до старта следующего матча; перезапускать сервер не нужно (проверено на Training).',
};

/** Плашка «бан снят, но игра применит это позже» после разбана. */
export interface UnbanNotice {
  title: string;
  description: string;
}

/**
 * Плашка для бана, который держался только в списке, публикуемом панелью (`Bans.cfg` не правился):
 * запись уже убрана из списка, игра загрузит список при старте следующего матча.
 */
export const UNBAN_REMOTE_LIST_NOTICE: UnbanNotice = {
  title: 'Бан убран из списка панели; игра применит это при старте матча',
  description:
    'Этот бан держался только в списке, который сервер скачивает с панели, поэтому Bans.cfg не правился. Запись уже убрана из списка; игра загрузит список при старте следующего матча и тогда снимет бан. Перезапускать сервер не нужно.',
};

/** Ответ `POST /api/v1/moderation-actions/:id/revert` в той части, что читает интерфейс. */
interface UnbanResponse {
  /**
   * `true`/`false` — строка удалена из файла (игра применит это не раньше следующего старта
   * матча, перезагрузка конфига бан не снимает); `null` — файл не правился (отмечен только журнал).
   */
  unbanned_in_game?: boolean | null;
  /** `remote_list`: бан держался только в списке панели, файл не правился. */
  ledger_only_reason?: string | null;
}

/**
 * Снимает бан через `POST /api/v1/moderation-actions/:id/revert`.
 *
 * @param actionId Запись бана в журнале.
 * @param reason Причина разбана (обязательна для API).
 * @param acknowledgeLedgerOnly Оператор подтвердил, что строки в файле нет: бан отмечается
 *   снятым только в журнале.
 * @returns плашку, если игра применит снятие не сразу и разбан нельзя показывать как обычный
 *   успех: {@link UNBAN_NOT_IN_GAME_NOTICE}, когда строка удалена из файла (`unbanned_in_game`
 *   не `null`), и {@link UNBAN_REMOTE_LIST_NOTICE}, когда бан держался только в списке панели
 *   (`ledger_only_reason: 'remote_list'`); `null`, когда отмечен только журнал.
 * @throws {ApiError} API отказал; текст — {@link describeUnbanError}.
 */
export async function sendUnban(
  actionId: string,
  reason: string,
  acknowledgeLedgerOnly: boolean,
): Promise<UnbanNotice | null> {
  const response = await apiFetch<UnbanResponse>(`/api/v1/moderation-actions/${actionId}/revert`, {
    method: 'POST',
    json: acknowledgeLedgerOnly ? { reason, acknowledge_ledger_only: true } : { reason },
  });
  if (response?.ledger_only_reason === 'remote_list') return UNBAN_REMOTE_LIST_NOTICE;
  return typeof response?.unbanned_in_game === 'boolean' ? UNBAN_NOT_IN_GAME_NOTICE : null;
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
