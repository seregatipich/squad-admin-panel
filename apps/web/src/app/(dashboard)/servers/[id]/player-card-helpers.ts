import { ApiError, apiFetch } from '@/lib/api';
import { type BanView, revokeBanPath } from '@/lib/data/bans';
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

/** Действующий бан, который карточка показывает и снимает. */
export interface ActiveBan {
  id: number;
  reason: string;
  /** `null` — бан на всех серверах. */
  server_id: string | null;
  expires_at: string | null;
}

/**
 * Выбирает бан для разбана из `GET /bans?player_id=&active=true`: бан сервера, с ростера
 * которого открыта карточка, затем глобальный, иначе первый из остальных.
 *
 * @param bans Действующие баны игрока; `undefined`, пока не загружены.
 * @param serverId Сервер открытой страницы.
 * @returns Бан или `null`, когда действующих банов нет.
 */
export function pickActiveBan(
  bans: readonly BanView[] | undefined,
  serverId: string,
): ActiveBan | null {
  const list = bans ?? [];
  const ban =
    list.find((b) => b.server_id === serverId) ?? list.find((b) => b.server_id === null) ?? list[0];
  if (!ban) return null;
  return { id: ban.id, reason: ban.reason, server_id: ban.server_id, expires_at: ban.expires_at };
}

/** Где действует бан — относительно сервера открытой страницы. */
export function banScopeText(ban: Pick<ActiveBan, 'server_id'>, serverId: string): string {
  if (ban.server_id === null) return 'на всех серверах';
  return ban.server_id === serverId ? 'на этом сервере' : 'на другом сервере';
}

/** Код ответа API (`{ error }`) либо `null`, когда ошибка не от API. */
function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  const code = error.codeOrStatus();
  return typeof code === 'string' ? code : null;
}

const UNBAN_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав для разбана.',
  not_found: 'Бан не найден — список обновлён.',
  ban_revoked: 'Бан уже снят — список обновлён.',
  // Коды старого `POST /moderation-actions/:id/revert`, которые ещё читает
  // `settings/EffectiveBansSection` (Dev A); уйдут вместе с ним с `/servers/{id}/bans/*`.
  already_reverted: 'Бан уже снят.',
  external_server_unban_unsupported:
    'Это внешний сервер: панель не имеет доступа к его файлу банов и не может снять бан. Удалите строку игрока из Bans.cfg на самом сервере.',
};

/**
 * Русский текст ошибки разбана: сырое `API /path 403: {...}` оператору не
 * показываем.
 *
 * @param error Значение из `catch` вокруг `DELETE /api/v1/bans/:id`.
 */
export function describeUnbanError(error: unknown): string {
  const code = apiErrorCode(error);
  return (code && UNBAN_ERROR_TEXT[code]) || describeLoadError(error);
}

/**
 * Снимает бан через `DELETE /api/v1/bans/:id` (`RevokeBan { reason }`); запись бана остаётся.
 *
 * @param banId Бан из `GET /bans`.
 * @param reason Причина разбана (обязательна для API, 1–500 символов).
 * @throws {ApiError} API отказал; текст — {@link describeUnbanError}.
 */
export async function sendUnban(banId: number, reason: string): Promise<void> {
  await apiFetch(revokeBanPath(banId), { method: 'DELETE', json: { reason } });
}

const MARK_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав для изменения меток.',
  unknown_mark_type: 'Такого типа метки больше нет.',
  not_found: 'Метка уже снята или игрок не найден — список обновлён.',
  mark_exists: 'Такая метка уже стоит — список обновлён.',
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
  return code === 'mark_exists' || code === 'not_found';
}
