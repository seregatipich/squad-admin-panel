import { playerActiveBansPath } from '@/lib/data/bans';
import { presenceDailyPath } from '@/lib/presence-daily';
import { cachedApiGet } from '@/lib/read-cache';

/*
 * Прогрев чтений карточки игрока. Живёт отдельно от `PlayerActionCard`: ростер
 * вызывает прогрев по наведению сразу, а сама карточка (самый тяжёлый модуль
 * страницы сервера) подгружается лениво.
 */

export const PRESENCE_DEFAULT_RANGE = '30';
/** График карточки за `range` дней; путь стабилен в пределах московских суток. */
export const presenceRangePath = (playerId: string, range: string) =>
  presenceDailyPath(playerId, Number(range), Date.now());
/** `GET /players/{id}/chat` (last 24 h): one path for the card and the prefetch. */
export const playerChatPath = (playerId: string) =>
  `/api/v1/players/${encodeURIComponent(playerId)}/chat?limit=50`;
/** `GET /players/{id}/sessions` — вкладка «Заходы» и префетч. */
export const sessionsPath = (playerId: string) =>
  `/api/v1/players/${encodeURIComponent(playerId)}/sessions?limit=50`;
/** Один путь для карточки и префетча — иначе прогретый ответ не попадёт в кэш. */
export const activeBansPath = (playerId: string) => playerActiveBansPath(playerId);

const PREFETCH_DEBOUNCE_MS = 150;
const PREFETCH_RETRY_AFTER_MS = 60_000;

const prefetchFailedAt = new Map<string, number>();
let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

function prefetchSections(playerId: string, permissions: readonly string[]): void {
  const paths: string[] = [];
  if (permissions.includes('player:view')) {
    paths.push(
      `/api/v1/players/${playerId}/dossier`,
      `/api/v1/players/${playerId}`,
      activeBansPath(playerId),
      `/api/v1/players/${playerId}/moderation-actions?limit=50`,
      `/api/v1/players/${playerId}/marks?all=true`,
      presenceRangePath(playerId, PRESENCE_DEFAULT_RANGE),
      sessionsPath(playerId),
    );
  }
  if (permissions.includes('events:view')) {
    paths.push(playerChatPath(playerId));
  }
  // Боевые вкладки не прогреваем: это три запроса на каждое наведение, а
  // открываются они реже остальных; карточка грузит их сама при открытии.
  const now = Date.now();
  for (const path of paths) {
    const failedAt = prefetchFailedAt.get(path);
    if (failedAt !== undefined && now - failedAt < PREFETCH_RETRY_AFTER_MS) continue;
    // Префетч не ждёт ответа: ошибку покажет сама секция при открытии, а здесь
    // её лишь запоминаем, чтобы не бить в тот же путь на каждом наведении.
    cachedApiGet(path).catch(() => prefetchFailedAt.set(path, Date.now()));
  }
}

/**
 * Прогревает чтения карточки через общий кэш: ростер вызывает это по наведению на имя, и к
 * клику ответы уже лежат в `cachedApiGet`.
 *
 * Запрашиваются только разделы, на которые у пользователя есть право (`player:view` — досье,
 * журнал, метки, активность; `events:view` — чат), иначе каждое наведение давало бы десяток
 * заведомых 403. Вызовы схлопываются (debounce {@link PREFETCH_DEBOUNCE_MS} мс), упавший
 * путь не повторяется {@link PREFETCH_RETRY_AFTER_MS} мс.
 *
 * @param playerId Игрок, над именем которого навели курсор.
 * @param permissions Панельные права из `GET /api/v1/me`.
 */
export function prefetchPlayerCard(playerId: string, permissions: readonly string[]): void {
  if (prefetchTimer !== null) clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    prefetchSections(playerId, permissions);
  }, PREFETCH_DEBOUNCE_MS);
}
